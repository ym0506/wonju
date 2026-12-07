#!/usr/bin/env node
// 대사 화면 서버. 같은 입고를 두 가지 발행 방식으로 나란히 처리하고,
// 국내 장부의 입고 수량과 체인의 유통량을 맞춰 본다. http://localhost:8710
//
//   CLUSTER=localnet(기본) 또는 devnet,  node sim/desk.mjs [--fresh]
import fs from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { Keypair, PublicKey, SystemProgram, Ed25519Program } from '@solana/web3.js';
import { TOKEN_2022_PROGRAM_ID, createBurnInstruction } from '@solana/spl-token';
import {
  cluster, rpcUrl, connect, loadKey, PROGRAM_ID, configPda, receiptPda, ticketPda, lockIdOf, ata,
  attestationMessage, attestIx, initializeIx, mintAgainstLockIx, burnForReleaseIx, ackReleaseIx,
  readConfig, readSupply, sendAndReport, ensureFunded, readLogs, refusalCode, inSeconds,
} from '../scripts/lib.mjs';
import { startLedger } from './ledger.mjs';
import { startProxy } from './proxy.mjs';
import { createPlainMintIxs, plainMintIxs } from './plain.mjs';
import { SETUP_LABELS, FAULT_LABELS } from './labels.mjs';

const PORT = Number(process.env.PORT ?? 8710);
const root = new URL('..', import.meta.url).pathname;
const dir = `${root}runs/desk-${cluster}`;
if (process.argv.includes('--fresh')) fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CAP = 30_000;      // 발행사가 정한 해외 발행 한도(가상 예시)
const LOT = 1_000;       // 입고 한 건의 수량(좌)
const ISSUE = '선박 탈황장치 리스채권 기초 수익증권(가상 예시)';
const conn = connect();
const deployer = loadKey('deployer');
const registrar = loadKey('registrar');
const relayer = loadKey('relayer');     // 중계 서버 키. 관리자 키, 원주보관기관 키와 따로 둔다
await ensureFunded(conn, deployer, relayer.publicKey, 300_000_000);

const WHY = {
  MissingAttestation: '원주보관기관의 입고 확인 서명이 없음',
  WrongAttestationSigner: '서명한 키가 원주보관기관 키가 아님',
  AttestationMismatch: '서명된 내용과 요청한 내용이 다름',
  AttestationExpired: '입고 확인 서명의 유효 시간이 지남',
  LockAlreadyMinted: '이 입고 번호로 이미 발행함',
  CapExceeded: '발행 한도를 넘음',
  Paused: '발행 정지 상태',
  AccountInUse: '이미 있는 계정',
};
const reason = (logs) => { const code = refusalCode(logs); return code ? (WHY[code] ?? code) : '사유를 읽지 못함'; };
const link = (kind, id) => (cluster === 'devnet' ? `https://explorer.solana.com/${kind}/${id}?cluster=devnet` : null);

// ── 준비: 처음 켤 때 종목 두 개(서버 키 발행 토큰, 원주만큼만)와 투자자 지갑을 만든다 ──
const metaFile = `${dir}/meta.json`;
let meta = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, 'utf8')) : null;
if (meta && !(await conn.getAccountInfo(new PublicKey(meta.wonjuMint)))) meta = null; // 체인을 새로 띄웠으면 다시 만든다
if (!meta) {
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const plain = Keypair.generate(); const wonju = Keypair.generate(); const investor = Keypair.generate();
  const ok = async (name, ixs, signers) => { const r = await sendAndReport(conn, ixs, signers); if (!r.ok) throw new Error(`${name} 실패 ${JSON.stringify(r.err)}`); };
  await ok('서버 키 발행 토큰', await createPlainMintIxs(conn, deployer.publicKey, plain.publicKey, relayer.publicKey), [deployer, plain]);
  await ok('종목 등록', [initializeIx({ admin: deployer.publicKey, mint: wonju.publicKey, registrar: registrar.publicKey, cap: CAP })], [deployer, wonju]);
  await ok('투자자 지갑 수수료', [SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: investor.publicKey, lamports: 20_000_000 })], [deployer]);
  meta = { plainMint: plain.publicKey.toBase58(), wonjuMint: wonju.publicKey.toBase58(), investorSecret: [...investor.secretKey], createdAt: new Date().toISOString() };
  fs.writeFileSync(metaFile, JSON.stringify(meta));
}
const investor = Keypair.fromSecretKey(Uint8Array.from(meta.investorSecret));
const tracks = {};
for (const [name, target, mintStr] of [['plain', 'plain', meta.plainMint], ['wonju', 'wonju', meta.wonjuMint]]) {
  const mint = new PublicKey(mintStr);
  tracks[name] = {
    name, target, mint, config: configPda(mint),
    ledger: await startLedger({ registrar, mint, registeredTotal: CAP, issueName: ISSUE, file: `${dir}/ledger-${name}.json` }),
    proxy: await startProxy({ upstream: rpcUrl }),
    journal: `${dir}/journal-${name}.json`,
  };
}

const logs = fs.existsSync(`${dir}/log.json`) ? JSON.parse(fs.readFileSync(`${dir}/log.json`, 'utf8')) : [];
const say = (track, text, extra = {}) => {
  logs.push({ at: new Date().toISOString(), track, text, ...extra });
  if (logs.length > 300) logs.shift();
  fs.writeFileSync(`${dir}/log.json`, JSON.stringify(logs));
};
let busy = null;
// 입고 번호별로 이 화면이 본, 체인에 들어간 발행 트랜잭션 수
const landedFile = `${dir}/landed.json`;
const landed = fs.existsSync(landedFile) ? JSON.parse(fs.readFileSync(landedFile, 'utf8')) : { plain: {}, wonju: {} };

function runRelayer(t, extra = []) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--no-deprecation', `${root}sim/relayer.mjs`, '--design', 'naive', '--target', t.target,
      '--ledger', t.ledger.url, '--rpc', t.proxy.url, '--mint', t.mint.toBase58(), '--journal', t.journal, '--poll', cluster === 'devnet' ? '1000' : '300', ...extra], { cwd: root });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', (code, signal) => resolve({ signal, events: out.split('\n').filter(Boolean).map((l) => JSON.parse(l)) }));
  });
}

async function outcomes(signatures) {
  const res = {};
  for (let i = 0; i < 40 && signatures.some((s) => !res[s]); i++) {
    const st = (await conn.getSignatureStatuses(signatures, { searchTransactionHistory: true })).value;
    st.forEach((s, k) => { if (s && s.confirmationStatus !== 'processed') res[signatures[k]] = s.err ? 'refused' : 'landed'; });
    if (signatures.some((s) => !res[s])) await sleep(cluster === 'devnet' ? 1200 : 500);
  }
  return res;
}

/** 두 방식 모두에 같은 고장을 넣어 밀린 입고를 처리한다. */
async function relay(fault) {
  const names = { none: '정상 처리', drop: '응답 유실', crash: '강제 종료 뒤 재시작' };
  await Promise.all(Object.values(tracks).map(async (t) => {
    say(t.name, `중계 실행: ${names[fault]}`);
    let runs;
    if (fault === 'drop') { t.proxy.setPlan({ dropSendResponses: 1 }); runs = [await runRelayer(t)]; t.proxy.setPlan({}); }
    else if (fault === 'crash') { const a = await runRelayer(t, ['--crash-after-send']); say(t.name, '중계 서버가 트랜잭션을 내보낸 직후 죽음. 2초 뒤 다시 뜸'); await sleep(2000); runs = [a, await runRelayer(t)]; }
    else runs = [await runRelayer(t)];
    const events = runs.flatMap((r) => r.events);
    const sigs = [...new Set(events.filter((e) => e.t === 'signed').map((e) => e.signature))];
    const res = await outcomes(sigs);
    const why = {};
    for (const sig of sigs) if (res[sig] === 'refused') why[sig] = reason((await readLogs(conn, sig)).logs);
    const counted = new Set();
    for (const e of events) {
      if (e.t === 'signed' && res[e.signature] === 'landed' && !counted.has(e.signature)) { counted.add(e.signature); landed[t.name][e.lockNo] = (landed[t.name][e.lockNo] ?? 0) + 1; }
      if (e.t === 'no_answer') say(t.name, '보낸 트랜잭션에 답이 오지 않음. 실패로 보고 새 트랜잭션을 만듦');
      if (e.t === 'signed') {
        const o = res[e.signature];
        say(t.name, `${e.lockNo} 발행 트랜잭션 ${e.attempt > 1 ? `(${e.attempt}번째 시도) ` : ''}${o === 'landed' ? '체인에 들어감' : o === 'refused' ? `체인이 거부 (${why[e.signature]})` : '결과 모름'}`,
          { signature: e.signature, url: link('tx', e.signature), outcome: o });
      }
    }
  }));
  fs.writeFileSync(landedFile, JSON.stringify(landed));
}

/** 입고 없이 찍어 보기. kind: serverKey(서버 키만 가진 사람), registrarKey(원주보관기관 서명 키까지 가진 사람) */
async function attack(kind) {
  const p = tracks.plain; const w = tracks.wonju;
  const to = investor.publicKey;
  const fake = lockIdOf(`FAKE-${Date.now()}`);
  if (kind === 'serverKey') {
    const a = await sendAndReport(conn, plainMintIxs({ authority: relayer.publicKey, mint: p.mint, recipient: to, amount: LOT }), [relayer]);
    say('plain', `입고 없이 서버 키로 ${LOT.toLocaleString('ko-KR')}좌 발행 시도: ${a.ok ? '체인에 들어감' : '거부'}`, { signature: a.signature, url: link('tx', a.signature), outcome: a.ok ? 'landed' : 'refused' });
    const until = inSeconds(600);
    const b = await sendAndReport(conn, [attestIx(relayer, w.config, fake, to, LOT, until), mintAgainstLockIx({ submitter: relayer.publicKey, mint: w.mint, lockId: fake, recipient: to, amount: LOT, validUntil: until })], [relayer]);
    say('wonju', `입고 없이 서버 키로 ${LOT.toLocaleString('ko-KR')}좌 발행 시도: ${b.ok ? '체인에 들어감' : `거부 (${reason(b.logs)})`}`, { signature: b.signature, url: link('tx', b.signature), outcome: b.ok ? 'landed' : 'refused' });
  } else {
    const cfg = await readConfig(conn, w.mint);
    const amount = cfg.cap - (cfg.minted - cfg.burned) + 1;
    const until = inSeconds(600);
    const b = await sendAndReport(conn, [attestIx(registrar, w.config, fake, to, amount, until), mintAgainstLockIx({ submitter: relayer.publicKey, mint: w.mint, lockId: fake, recipient: to, amount, validUntil: until })], [relayer]);
    say('plain', '이 방식은 체인에 발행 한도가 없음. 한도는 서버가 지켜야 함');
    say('wonju', `원주보관기관 서명 키로 남은 한도보다 1좌 많은 ${amount.toLocaleString('ko-KR')}좌 발행 시도: ${b.ok ? '체인에 들어감' : `거부 (${reason(b.logs)})`}`, { signature: b.signature, url: link('tx', b.signature), outcome: b.ok ? 'landed' : 'refused' });
  }
}

/** 투자자가 체인에서 태우고 해지를 신청한다. 국내 장부가 요청서를 보고 원주를 돌려준 뒤 체인에 확인을 남긴다. */
async function release(amount) {
  const w = tracks.wonju;
  const cfg = await readConfig(conn, w.mint);
  const releaseNo = cfg.releaseCount;
  const domesticRef = crypto.createHash('sha256').update('국내 계좌 예시 001-23-456789').digest();
  const a = await sendAndReport(conn, [burnForReleaseIx({ holder: investor.publicKey, mint: w.mint, releaseNo, amount, domesticRef })], [investor]);
  say('wonju', `투자자가 ${amount}좌를 태우고 해지 요청서 ${releaseNo}번을 남김: ${a.ok ? '체인에 들어감' : `거부 (${reason(a.logs)})`}`, { signature: a.signature, url: link('tx', a.signature), outcome: a.ok ? 'landed' : 'refused' });
  if (!a.ok) return;
  const ticket = await conn.getAccountInfo(ticketPda(w.config, releaseNo));
  const burned = Number(ticket.data.readBigUInt64LE(8 + 32 + 8 + 32));
  if (w.ledger.recordRelease(releaseNo, burned, investor.publicKey.toBase58())) say('wonju', `국내 장부: 요청서 ${releaseNo}번을 보고 원주 ${burned}좌를 신청인 계좌로 돌려줌`);
  const b = await sendAndReport(conn, [ackReleaseIx({ registrar: registrar.publicKey, mint: w.mint, releaseNo })], [deployer, registrar]);
  say('wonju', `원주보관기관이 요청서 ${releaseNo}번의 원주 인도 확인을 체인에 남김: ${b.ok ? '체인에 들어감' : `거부 (${reason(b.logs)})`}`, { signature: b.signature, url: link('tx', b.signature), outcome: b.ok ? 'landed' : 'refused' });
  // 비교 쪽도 같은 수량을 태우고 장부를 맞춘다(체인에는 요청서가 남지 않는다).
  const p = tracks.plain;
  const c = await sendAndReport(conn, [createBurnInstruction(ata(investor.publicKey, p.mint), p.mint, investor.publicKey, amount, [], TOKEN_2022_PROGRAM_ID)], [investor]);
  if (c.ok) { p.ledger.recordRelease(p.ledger.state.releases.length, amount, investor.publicKey.toBase58()); say('plain', `투자자가 ${amount}좌를 태움. 서버가 보고 국내 장부에서 ${amount}좌를 돌려줌`, { signature: c.signature, url: link('tx', c.signature), outcome: 'landed' }); }
  else say('plain', `투자자가 ${amount}좌를 태우려 했으나 거부`, { signature: c.signature, url: link('tx', c.signature), outcome: 'refused' });
}

// 공개 devnet RPC는 같은 호출을 짧은 시간에 여러 번 하면 429를 준다. 화면은 1.2초마다 묻지만
// devnet에서는 체인을 4초에 한 번만 읽고 그 사이에는 읽어 둔 값을 준다. 작업이 끝나면 바로 새로 읽는다.
const CHAIN_TTL = cluster === 'devnet' ? 4000 : 0;
const chainCache = {};
function chainOf(t) {
  const hit = chainCache[t.name];
  if (hit && Date.now() - hit.at < CHAIN_TTL) return hit.promise;
  const promise = (async () => {
    const supply = await readSupply(conn, t.mint);
    const cfg = t.target === 'wonju' ? await readConfig(conn, t.mint) : null;
    let receipts = null;
    if (cfg) {
      const infos = await conn.getMultipleAccountsInfo(t.ledger.state.locks.map((l) => receiptPda(t.config, lockIdOf(l.lockNo))));
      receipts = infos.map((x) => x !== null);
    }
    return { supply, cfg, receipts };
  })();
  chainCache[t.name] = { at: Date.now(), promise };
  promise.catch(() => { delete chainCache[t.name]; });
  return promise;
}

async function state() {
  const out = { cluster, program: PROGRAM_ID.toBase58(), programUrl: link('address', PROGRAM_ID.toBase58()), issue: ISSUE, lot: LOT, busy, tracks: {}, logs: logs.slice(-60).reverse() };
  for (const t of Object.values(tracks)) {
    const ledger = t.ledger.summary();
    const journal = fs.existsSync(t.journal) ? JSON.parse(fs.readFileSync(t.journal, 'utf8')).done : [];
    const { supply, cfg, receipts } = await chainOf(t);
    out.tracks[t.name] = {
      mint: t.mint.toBase58(), mintUrl: link('address', t.mint.toBase58()),
      authority: t.target === 'wonju' ? t.config.toBase58() : relayer.publicKey.toBase58(),
      ledger, supply, diff: supply - ledger.lockedNet, chain: cfg,
      locks: t.ledger.state.locks.map((l, i) => ({ lockNo: l.lockNo, amount: l.amount, inJournal: journal.includes(l.lockNo), receipt: receipts ? receipts[i] ?? false : null, landed: landed[t.name][l.lockNo] ?? 0 })).reverse().slice(0, 12),
    };
  }
  return out;
}

function latestExperiment() {
  const files = fs.readdirSync(`${root}runs`).filter((f) => f.startsWith('experiment-') && f.endsWith('.json')).sort();
  const pick = files.filter((f) => f.includes('-devnet-')).pop() ?? files.pop();
  if (!pick) return null;
  const e = JSON.parse(fs.readFileSync(`${root}runs/${pick}`, 'utf8'));
  return { file: pick, cluster: e.cluster, n: e.n, startedAt: e.startedAt, finishedAt: e.finishedAt, amountPerLock: e.amountPerLock,
    setups: Object.fromEntries(Object.keys(e.setups).map((k) => [k, { label: SETUP_LABELS[k] ?? e.setups[k].label }])),
    faults: Object.fromEntries(Object.keys(e.faults).map((k) => [k, { label: FAULT_LABELS[k] ?? e.faults[k].label }])),
    cells: e.cells.map(({ trialsDetail, ...c }) => ({ ...c, mintUrl: e.cluster === 'devnet' ? `https://explorer.solana.com/address/${c.mint}?cluster=devnet` : null })) };
}

const page = () => fs.readFileSync(`${root}app/index.html`, 'utf8');
const server = http.createServer(async (req, res) => {
  const json = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
  try {
    if (req.method === 'GET' && req.url === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(page()); }
    if (req.method === 'GET' && req.url === '/api/state') return json(200, await state());
    if (req.method === 'GET' && req.url === '/api/experiment') return json(200, latestExperiment());
    if (req.method === 'POST') {
      let raw = ''; for await (const c of req) raw += c;
      const body = raw ? JSON.parse(raw) : {};
      if (busy) return json(409, { error: `처리 중: ${busy}` });
      const jobs = {
        '/api/lock': ['입고 기록', async () => { for (const t of Object.values(tracks)) { const l = t.ledger.createLock(investor.publicKey.toBase58(), LOT); say(t.name, `국내 장부: ${l.lockNo} 원주 ${LOT.toLocaleString('ko-KR')}좌 입고 기록`); } }],
        '/api/relay': ['중계 실행', () => relay(['drop', 'crash'].includes(body.fault) ? body.fault : 'none')],
        '/api/attack': ['입고 없는 발행 시도', () => attack(body.kind === 'registrarKey' ? 'registrarKey' : 'serverKey')],
        '/api/release': ['소각과 해지', () => release(500)],
      };
      const job = jobs[req.url];
      if (!job) return json(404, { error: 'not found' });
      busy = job[0];
      job[1]().catch((e) => say('wonju', `오류: ${String(e.message || e).slice(0, 160)}`)).finally(() => { busy = null; for (const k of Object.keys(chainCache)) delete chainCache[k]; });
      return json(200, { started: job[0] });
    }
    json(404, { error: 'not found' });
  } catch (e) { json(500, { error: String(e.message || e) }); }
});
server.listen(PORT, '127.0.0.1', () => console.log(`대사 화면 http://localhost:${PORT} (${cluster})`));
