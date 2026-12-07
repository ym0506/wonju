#!/usr/bin/env node
// 고장 주입 실측. 중계 서버 구성 다섯 가지에 고장 여섯 가지를 넣고, 입고 한 건마다
// 체인에 실제로 몇 개가 찍혔는지 잔액으로 센다.
//
//   node sim/experiment.mjs [--n 20] [--cells naive-plain:drop,...]
//   CLUSTER=localnet(기본) 또는 devnet
import fs from 'node:fs';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { Keypair } from '@solana/web3.js';
import {
  cluster, rpcUrl, connect, loadKey, explorer, PROGRAM_ID, idl, ata, initializeIx, readConfig, readSupply, sendAndReport, ensureFunded,
  attestIx, mintAgainstLockIx, configPda, lockIdOf, inSeconds,
} from '../scripts/lib.mjs';
import { startLedger } from './ledger.mjs';
import { startProxy } from './proxy.mjs';
import { createPlainMintIxs, plainMintIxs, markerIx } from './plain.mjs';
import { SETUP_LABELS, FAULT_LABELS } from './labels.mjs';

const { values: opt } = parseArgs({ options: { n: { type: 'string', default: '20' }, cells: { type: 'string' }, tag: { type: 'string', default: '' } } });
const N = Number(opt.n);
const AMOUNT = 1_000;
const root = new URL('..', import.meta.url).pathname;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const POLL = cluster === 'devnet' ? 1000 : 300;

const SETUPS = {
  'naive-plain': { design: 'naive', target: 'plain', label: SETUP_LABELS['naive-plain'] },
  'careful-plain': { design: 'careful', target: 'plain', label: SETUP_LABELS['careful-plain'] },
  'wal-plain': { design: 'wal', target: 'plain', label: SETUP_LABELS['wal-plain'] },
  'naive-marker': { design: 'naive', target: 'marker', label: SETUP_LABELS['naive-marker'] },
  'naive-wonju': { design: 'naive', target: 'wonju', label: SETUP_LABELS['naive-wonju'] },
};
// 재시작과 대기 서버는 얼마나 늦게 다시 내느냐에 따라 결과가 갈린다. 솔라나는 글자 하나까지 같은
// 거래(같은 블록해시, 같은 내용, 같은 서명자)를 하나로 치기 때문이다. 블록해시는 약 0.4초마다 바뀐다.
const FAULTS = {
  none: { label: FAULT_LABELS.none },
  drop: { label: FAULT_LABELS.drop },
  crash0: { label: FAULT_LABELS.crash0, kind: 'crash', delayMs: 0 },
  crash2s: { label: FAULT_LABELS.crash2s, kind: 'crash', delayMs: 2000 },
  standby2s: { label: FAULT_LABELS.standby2s, kind: 'standby', delayMs: 2000 },
  // 고장이라기보다 권한 확인이다. 서버 키만 가진 쪽이 입고 없이 찍을 수 있는지 본다. 결과는 구성에서 정해진다.
  rogue: { label: FAULT_LABELS.rogue, kind: 'rogue' },
};
const wanted = opt.cells
  ? opt.cells.split(',').map((c) => c.split(':'))
  : Object.keys(SETUPS).flatMap((s) => Object.keys(FAULTS).map((f) => [s, f]));

const conn = connect();
const deployer = loadKey('deployer');
const registrar = loadKey('registrar');
const relayer = loadKey('relayer');     // 중계 서버 키. 관리자 키와 따로 둔다
await ensureFunded(conn, deployer, relayer.publicKey, 500_000_000);
const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
const tmp = `${root}runs/tmp-${stamp}`;
fs.mkdirSync(tmp, { recursive: true });

async function must(name, ixs, signers) {
  const r = await sendAndReport(conn, ixs, signers);
  if (!r.ok) throw new Error(`${name} 실패: ${JSON.stringify(r.err)}`);
  return r.signature;
}

/** 네트워크가 끊겨 못 읽은 것과 계좌가 아직 없는 것을 가른다. 못 읽었으면 0으로 치지 않고 다시 묻는다. */
async function balance(owner, mint) {
  for (let i = 0; ; i++) {
    try {
      const info = await conn.getAccountInfo(ata(owner, mint));
      return info ? Number(info.data.readBigUInt64LE(64)) : 0; // 토큰 계좌의 수량은 64번째 바이트부터 8바이트
    } catch (e) {
      if (i >= 9) throw e;
      await sleep(3000);
    }
  }
}

/** 서버 키만으로 낸 발행 트랜잭션 하나. 국내 장부에는 없는 입고 번호를 지어낸다. */
async function rogueMint(setup, mint, investor, i) {
  const made = `ROGUE-${i}`;
  let ixs;
  if (setup.target === 'wonju') {
    const config = configPda(mint);
    const validUntil = inSeconds(600);
    ixs = [
      attestIx(relayer, config, lockIdOf(made), investor, AMOUNT, validUntil), // 서명한 키가 원주보관기관 키가 아니다
      mintAgainstLockIx({ submitter: relayer.publicKey, mint, lockId: lockIdOf(made), recipient: investor, amount: AMOUNT, validUntil }),
    ];
  } else {
    ixs = plainMintIxs({ authority: relayer.publicKey, mint, recipient: investor, amount: AMOUNT });
    if (setup.target === 'marker') {
      const lamports = await conn.getMinimumBalanceForRentExemption(0);
      ixs.unshift(await markerIx({ authority: relayer.publicKey, mint, lockNo: made, lamports }));
    }
  }
  return (await sendAndReport(conn, ixs, [relayer])).signature;
}

function runRelayer(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--no-deprecation', `${root}sim/relayer.mjs`, ...args], { cwd: root });
    let out = ''; let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code, signal) => {
      const events = out.split('\n').filter(Boolean).map((l) => JSON.parse(l));
      resolve({ code, signal, events, err: err.slice(0, 400) });
    });
  });
}

/** 체인이 돌려준 오류를 사람이 읽는 이름으로. 이 프로그램의 오류는 IDL에서 이름을 찾는다. */
function reasonOf(err, target) {
  const custom = err?.InstructionError?.[1]?.Custom;
  const at = err?.InstructionError?.[0];
  if (custom === undefined) return JSON.stringify(err);
  if (target === 'wonju') return idl.errors.find((e) => e.code === custom)?.name ?? `Custom(${custom})`;
  if (target === 'marker' && at === 0 && custom === 0) return 'AccountAlreadyInUse(표식 계정)';
  return `Custom(${custom})@${at}`;
}

/** 낸 거래가 모두 결론이 날 때까지 기다린 뒤 성공과 실패를 가른다. */
async function settle(signatures, target) {
  const until = Date.now() + (cluster === 'devnet' ? 90_000 : 20_000);
  const result = Object.fromEntries(signatures.map((s) => [s, 'unknown']));
  const reason = {};
  while (Date.now() < until) {
    const pending = signatures.filter((s) => result[s] === 'unknown');
    if (pending.length === 0) break;
    const st = (await conn.getSignatureStatuses(pending, { searchTransactionHistory: true })).value;
    st.forEach((s, i) => {
      if (!s || s.confirmationStatus === 'processed') return;
      result[pending[i]] = s.err ? 'refused' : 'landed';
      if (s.err) reason[pending[i]] = reasonOf(s.err, target);
    });
    await sleep(POLL);
  }
  return { result, reason };
}

async function runCell(setupKey, faultKey) {
  const setup = SETUPS[setupKey];
  const mint = Keypair.generate();
  await ensureFunded(conn, deployer, relayer.publicKey, 500_000_000);
  if (setup.target !== 'wonju') {
    await must('서버 키 발행 토큰 만들기', await createPlainMintIxs(conn, deployer.publicKey, mint.publicKey, relayer.publicKey), [deployer, mint]);
  } else {
    await must('종목 등록', [initializeIx({ admin: deployer.publicKey, mint: mint.publicKey, registrar: registrar.publicKey, cap: 2 * AMOUNT * N })], [deployer, mint]);
  }
  const ledger = await startLedger({ registrar, mint: mint.publicKey, registeredTotal: AMOUNT * N });
  const proxy = await startProxy({ upstream: rpcUrl });
  const investor = Keypair.generate().publicKey;
  const cellTag = mint.publicKey.toBase58().slice(0, 8);
  const trials = [];

  for (let i = 1; i <= N; i++) {
    const lock = ledger.createLock(investor.toBase58(), AMOUNT);
    const before = await balance(investor, mint.publicKey);
    const base = ['--design', setup.design, '--target', setup.target, '--ledger', ledger.url, '--rpc', proxy.url,
      '--mint', mint.publicKey.toBase58(), '--only', lock.lockNo, '--poll', String(POLL)];
    // 칸을 다시 돌릴 때 버린 시도의 서버 장부를 이어 쓰지 않도록 종목 주소를 파일 이름에 넣는다
    const j = (name) => ['--journal', `${tmp}/${setupKey}-${faultKey}-${cellTag}-${i}-${name}.json`, '--name', name];
    let runs;
    if (faultKey === 'none') runs = [await runRelayer([...base, ...j('a')])];
    if (faultKey === 'drop') { proxy.setPlan({ dropSendResponses: 1 }); runs = [await runRelayer([...base, ...j('a')])]; proxy.setPlan({}); }
    const fault = FAULTS[faultKey];
    if (fault.kind === 'crash') {
      const first = await runRelayer([...base, ...j('a'), '--crash-after-send']);
      await sleep(fault.delayMs);
      const second = await runRelayer([...base, ...j('a')]);
      runs = [first, second];
    }
    if (fault.kind === 'standby') {
      const first = runRelayer([...base, ...j('a')]);
      await sleep(fault.delayMs);
      runs = await Promise.all([first, runRelayer([...base, ...j('b')])]);
    }

    if (fault.kind === 'rogue') runs = [await runRelayer([...base, ...j('a')])];

    const events = runs.flatMap((r) => r.events);
    const signedAll = events.filter((e) => e.t === 'signed').map((e) => e.signature);
    if (fault.kind === 'rogue') signedAll.push(await rogueMint(setup, mint.publicKey, investor, i));
    const signatures = [...new Set(signedAll)];
    const { result: outcome, reason } = await settle(signatures, setup.target);
    await sleep(POLL);
    const minted = (await balance(investor, mint.publicKey)) - before;
    const trial = {
      i, at: new Date().toISOString(), lockNo: lock.lockNo, locked: AMOUNT, minted, over: minted - AMOUNT,
      submitted: signedAll.length, distinctTx: signatures.length,
      landed: signatures.filter((s) => outcome[s] === 'landed').length,
      refused: signatures.filter((s) => outcome[s] === 'refused').length,
      unknown: signatures.filter((s) => outcome[s] === 'unknown').length,
      killed: runs.some((r) => r.signal === 'SIGKILL'),
      signatures: signatures.map((s) => ({ signature: s, outcome: outcome[s], reason: reason[s] })),
      events: events.map((e) => e.t).join(','),
      stderr: runs.map((r) => r.err).filter(Boolean).join(' | ') || undefined,
    };
    trials.push(trial);
    process.stdout.write(`\r  ${setupKey} / ${faultKey}  ${i}/${N}  이번 입고 ${AMOUNT} → 발행 ${minted}      `);
  }
  const supply = await readSupply(conn, mint.publicKey);
  const cfg = setup.target === 'wonju' ? await readConfig(conn, mint.publicKey) : null;
  const summary = {
    setup: setupKey, fault: faultKey, trials: N,
    lockedTotal: ledger.summary().lockedNet, supply,
    overIssuedTrials: trials.filter((t) => t.over > 0).length,
    underIssuedTrials: trials.filter((t) => t.over < 0).length,
    secondSubmissionReachedChain: trials.filter((t) => t.landed + t.refused >= 2).length,
    identicalResendTrials: trials.filter((t) => t.submitted > t.distinctTx).length,
    refusedTx: trials.reduce((s, t) => s + t.refused, 0),
    refusedReasons: trials.flatMap((t) => t.signatures).filter((x) => x.reason).reduce((m, x) => { m[x.reason] = (m[x.reason] || 0) + 1; return m; }, {}),
    unknownTx: trials.reduce((s, t) => s + t.unknown, 0),
    mint: mint.publicKey.toBase58(), investor: investor.toBase58(),
    receipts: cfg?.lockCount,
    // 회차별로 센 발행량의 합이 체인 발행량과 같은지. 잔액 읽기가 한 번이라도 틀리면 여기서 드러난다
    supplyMatchesTrials: trials.reduce((sum, t) => sum + t.minted, 0) === supply,
  };
  process.stdout.write(`\r  ${setupKey} / ${faultKey}: 입고 ${summary.lockedTotal}, 체인 발행량 ${supply}, 초과 발행 ${summary.overIssuedTrials}/${N}, 서로 다른 둘째 거래가 체인에 닿음 ${summary.secondSubmissionReachedChain}/${N}, 똑같은 거래를 다시 냄 ${summary.identicalResendTrials}/${N}, 거부된 거래 ${summary.refusedTx}\n`);
  await ledger.close(); await proxy.close();
  return { ...summary, trialsDetail: trials };
}

const startedAt = new Date().toISOString();
// 입고 확인 서명의 만료 시각은 이 컴퓨터 시계로 정하고 프로그램은 체인 시각으로 본다. 둘의 차이를 적어 둔다.
const chainTime = await conn.getBlockTime(await conn.getSlot());
const clockSkewSeconds = chainTime === null ? null : chainTime - Math.floor(Date.now() / 1000);
// 어떤 빌드로 돌린 기록인지 남긴다. 로컬 노드는 이 파일을 그대로 올려서 띄운다
const soPath = `${root}target/deploy/wonju.so`;
const programSha256 = fs.existsSync(soPath) ? crypto.createHash('sha256').update(fs.readFileSync(soPath)).digest('hex') : null;
const out = { cluster, program: PROGRAM_ID.toBase58(), programSha256, startedAt, n: N, amountPerLock: AMOUNT, params: { dropHoldMs: 2500, relayerWaitMs: 20000, pollMs: POLL, restartDelayMs: 2000, standbyDelayMs: 2000, attestTtlSeconds: 600, capPerCell: 2 * AMOUNT * N, chainMinusLocalClockSeconds: clockSkewSeconds }, setups: SETUPS, faults: FAULTS, cells: [] };
const file = `${root}runs/experiment-${cluster}-${stamp}${opt.tag ? '-' + opt.tag : ''}.json`;
console.log(`클러스터 ${cluster}, 프로그램 ${PROGRAM_ID.toBase58()}, 칸마다 ${N}회, 체인 시각과 이 컴퓨터 시각의 차 ${clockSkewSeconds}초`);
// 공개 devnet은 요청 수를 제한한다. 칸을 돌리다 장치가 죽으면 그 칸을 새 종목으로 처음부터 다시 돌리고
// 버린 시도를 restartedCells에 적는다. 세 번째에도 죽으면 멈춘다.
out.restartedCells = [];
for (const [s, f] of wanted) {
  let cell;
  for (let attempt = 1; !cell; attempt++) {
    try { cell = await runCell(s, f); } catch (e) {
      out.restartedCells.push({ setup: s, fault: f, attempt, why: String(e?.message ?? JSON.stringify(e)).slice(0, 200) });
      fs.writeFileSync(file, JSON.stringify(out, null, 2));
      if (attempt >= 3) throw e;
      await sleep(20_000);
    }
  }
  out.cells.push(cell);
  out.finishedAt = new Date().toISOString();
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`기록 ${file}`);
if (cluster === 'devnet') for (const c of out.cells) console.log(`  ${c.setup}/${c.fault} ${explorer('address', c.mint)}`);
