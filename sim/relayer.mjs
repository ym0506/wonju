#!/usr/bin/env node
// 중계 서버. 국내 장부에서 입고(잠금)를 읽어 솔라나에 발행 거래를 낸다. 한 번 돌고 끝난다.
//
//   --design naive    보내고 답이 없으면 실패로 보고 새 거래를 만들어 다시 보낸다.
//                     처리 기록은 확정을 본 뒤에 적는다.
//   --design careful  같은 서명의 거래만 다시 보낸다. 그 거래가 더는 들어갈 수 없게 된 뒤에만 새로 만든다.
//                     처리 기록은 확정을 본 뒤에 적는다.
//   --design wal      careful과 같되, 서명한 거래를 보내기 전에 자기 장부에 먼저 적는다.
//                     죽었다 살아나면 적어 둔 그 거래를 이어서 보낸다.
//
//   --target plain    발행 권한이 이 서버 키에 있는 토큰.
//   --target marker   plain과 같되, 발행 트랜잭션에 입고 번호로 주소가 정해지는 표식 계정 만들기를 같이 넣는다.
//   --target wonju    발행 권한이 프로그램에 있고, 입고 번호 하나에 한 번만 찍힌다.
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import bs58 from 'bs58';
import { Connection, PublicKey, Transaction, Ed25519Program } from '@solana/web3.js';
import { loadKey, configPda, receiptPda, lockIdOf, mintAgainstLockIx } from '../scripts/lib.mjs';
import { plainMintIxs, markerIx, markerAddress } from './plain.mjs';

const { values: a } = parseArgs({ options: {
  design: { type: 'string' }, target: { type: 'string' }, ledger: { type: 'string' }, rpc: { type: 'string' },
  mint: { type: 'string' }, journal: { type: 'string' }, only: { type: 'string' }, name: { type: 'string', default: 'r1' },
  'crash-after-send': { type: 'boolean', default: false }, poll: { type: 'string', default: '300' }, wait: { type: 'string', default: '20000' },
} });

const conn = new Connection(a.rpc, { commitment: 'confirmed' });
const key = loadKey('relayer');
const mint = new PublicKey(a.mint);
const config = configPda(mint);
const POLL = Number(a.poll);
const WAIT = Number(a.wait);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const emit = (o) => fs.writeSync(1, JSON.stringify({ relayer: a.name, ...o }) + '\n');

// 이 서버의 장부. done은 끝난 입고 번호, pending은 보내기 전에 적어 둔 거래(wal 설계만 쓴다).
const journal = fs.existsSync(a.journal) ? JSON.parse(fs.readFileSync(a.journal, 'utf8')) : { done: [], pending: {} };
const save = () => fs.writeFileSync(a.journal, JSON.stringify(journal));
const record = (lockNo) => { journal.done.push(lockNo); delete journal.pending[lockNo]; save(); };

let markerRent;
async function build(lock) {
  const recipient = new PublicKey(lock.investor);
  let ixs;
  if (a.target === 'plain') {
    ixs = plainMintIxs({ authority: key.publicKey, mint, recipient, amount: lock.amount });
  } else if (a.target === 'marker') {
    markerRent ??= await conn.getMinimumBalanceForRentExemption(0);
    ixs = [
      await markerIx({ authority: key.publicKey, mint, lockNo: lock.lockNo, lamports: markerRent }),
      ...plainMintIxs({ authority: key.publicKey, mint, recipient, amount: lock.amount }),
    ];
  } else {
    // 입고 확인 서명은 원주보관기관(국내 장부)에서 받아 온다. 이 서버는 서명 키가 없다.
    const att = await (await fetch(`${a.ledger}/locks/${encodeURIComponent(lock.lockNo)}/attestation`)).json();
    ixs = [
      Ed25519Program.createInstructionWithPublicKey({
        publicKey: new PublicKey(att.publicKey).toBytes(),
        message: Buffer.from(att.message, 'hex'),
        signature: Buffer.from(att.signature, 'hex'),
      }),
      mintAgainstLockIx({ submitter: key.publicKey, mint, lockId: lockIdOf(lock.lockNo), recipient, amount: lock.amount, validUntil: att.validUntil }),
    ];
  }
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash();
  const tx = new Transaction({ feePayer: key.publicKey, blockhash, lastValidBlockHeight }).add(...ixs);
  tx.sign(key);
  return { raw: tx.serialize(), signature: bs58.encode(tx.signature), lastValidBlockHeight };
}

async function status(signature, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const s = (await conn.getSignatureStatuses([signature], { searchTransactionHistory: true })).value[0];
      if (s && s.confirmationStatus !== 'processed') return { ok: !s.err };
    } catch { /* 다음 번에 다시 묻는다 */ }
    await sleep(POLL);
  }
  return null;
}

let sends = 0;
async function send(raw) {
  sends += 1;
  try { await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }); return true; }
  catch (e) { emit({ t: 'no_answer', why: String(e.message || e).slice(0, 80) }); return false; }
  finally {
    // 강제 종료 지점: 첫 거래를 내보낸 직후, 확정을 보거나 처리 기록을 적기 전
    if (a['crash-after-send'] && sends === 1) { emit({ t: 'killed' }); process.kill(process.pid, 'SIGKILL'); }
  }
}

/** 실패한 거래를 보고 나서: 이 입고 번호의 영수증(또는 표식 계정)이 이미 체인에 있으면 끝난 일이다. */
async function alreadyOnChain(lock) {
  if (a.target === 'marker') return (await conn.getAccountInfo(await markerAddress(key.publicKey, mint, lock.lockNo))) !== null;
  if (a.target !== 'wonju') return false;
  return (await conn.getAccountInfo(receiptPda(config, lockIdOf(lock.lockNo)))) !== null;
}

async function naive(lock) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const tx = await build(lock);
    emit({ t: 'signed', lockNo: lock.lockNo, attempt, signature: tx.signature });
    if (!(await send(tx.raw))) continue;
    const st = await status(tx.signature, WAIT);
    if (st?.ok) { record(lock.lockNo); return emit({ t: 'done', lockNo: lock.lockNo, attempt }); }
    if (st && await alreadyOnChain(lock)) { record(lock.lockNo); return emit({ t: 'refused_already_minted', lockNo: lock.lockNo, attempt }); }
  }
  emit({ t: 'gave_up', lockNo: lock.lockNo });
}

/** 같은 거래를 끝까지 민다. 들어갔으면 true, 체인이 거부했으면 false, 유효 기간이 끝났으면 null */
async function pushSameTx(tx) {
  for (;;) {
    await send(tx.raw);
    const st = await status(tx.signature, 2000);
    if (st) return st.ok;
    const height = await conn.getBlockHeight().catch(() => null);
    if (height !== null && height > tx.lastValidBlockHeight) return null;
  }
}

async function careful(lock, writeAhead) {
  for (let round = 1; round <= 3; round++) {
    let tx;
    const kept = writeAhead ? journal.pending[lock.lockNo] : null;
    if (kept) {
      tx = { raw: Buffer.from(kept.raw, 'base64'), signature: kept.signature, lastValidBlockHeight: kept.lastValidBlockHeight };
      emit({ t: 'resumed', lockNo: lock.lockNo, signature: tx.signature });
    } else {
      tx = await build(lock);
      if (writeAhead) { // 보내기 전에 먼저 적는다
        journal.pending[lock.lockNo] = { raw: Buffer.from(tx.raw).toString('base64'), signature: tx.signature, lastValidBlockHeight: tx.lastValidBlockHeight };
        save();
      }
    }
    emit({ t: 'signed', lockNo: lock.lockNo, attempt: round, signature: tx.signature });
    const landed = await pushSameTx(tx);
    if (landed === true) { record(lock.lockNo); return emit({ t: 'done', lockNo: lock.lockNo, attempt: round }); }
    if (landed === false && await alreadyOnChain(lock)) { record(lock.lockNo); return emit({ t: 'refused_already_minted', lockNo: lock.lockNo, attempt: round }); }
    if (writeAhead) { delete journal.pending[lock.lockNo]; save(); } // 이 거래는 끝났다. 다음 판에 새로 만든다
    if (landed === false) break;
  }
  emit({ t: 'gave_up', lockNo: lock.lockNo });
}

const locks = await (await fetch(`${a.ledger}/locks`)).json();
for (const lock of locks) {
  if (a.only && lock.lockNo !== a.only) continue;
  if (journal.done.includes(lock.lockNo)) { emit({ t: 'skip_in_journal', lockNo: lock.lockNo }); continue; }
  if (a.design === 'naive') await naive(lock);
  else await careful(lock, a.design === 'wal');
}
