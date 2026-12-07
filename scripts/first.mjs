// 첫 확인: 입고 한 건으로 발행한 뒤, 같은 입고 번호를 새 거래로 다시 내면 거부되는가.
// CLUSTER=localnet(기본) 또는 devnet.
import fs from 'node:fs';
import { Keypair } from '@solana/web3.js';
import {
  cluster, connect, loadKey, explorer, PROGRAM_ID, configPda, receiptPda, lockIdOf,
  attestIx, initializeIx, mintAgainstLockIx, readConfig, readSupply, sendAndReport, refusalCode, inSeconds,
} from './lib.mjs';

const conn = connect();
const deployer = loadKey('deployer');   // 수수료를 내고 제출하는 쪽(중계 서버 역할)
const registrar = loadKey('registrar'); // 원주 입고를 확인해 주는 쪽(원주보관기관 역할)
const mint = Keypair.generate();
const investor = Keypair.generate().publicKey;
const CAP = 30_000;       // 발행 한도(예시)
const AMOUNT = 1_000;     // 이번에 입고된 수량
const lockText = `LOCK-${new Date().toISOString().slice(0, 10)}-000001`;
const lockId = lockIdOf(lockText);
const config = configPda(mint.publicKey);

const out = { cluster, program: PROGRAM_ID.toBase58(), mint: mint.publicKey.toBase58(), config: config.toBase58(), lockText, steps: [] };
const step = async (name, ixs, signers, expectOk) => {
  const r = await sendAndReport(conn, ixs, signers);
  const supply = await readSupply(conn, mint.publicKey).catch(() => null);
  const why = [refusalCode(r.logs)].filter(Boolean);
  out.steps.push({ name, signature: r.signature, ok: r.ok, err: r.err, supply, why, computeUnits: r.units });
  console.log(`${r.ok ? '성공' : '거부'}  ${name}`);
  console.log(`      거래 ${explorer('tx', r.signature)}`);
  if (!r.ok) console.log(`      이유 ${why.join(' / ')}`);
  console.log(`      발행량 ${supply}, 연산량 ${r.units}`);
  if (r.ok !== expectOk) { console.error('예상과 다른 결과'); fs.writeFileSync(`runs/first-${cluster}.json`, JSON.stringify(out, null, 2)); process.exit(1); }
  return r;
};

console.log(`클러스터 ${cluster}, 프로그램 ${PROGRAM_ID.toBase58()}`);
await step('종목 등록(발행 권한은 프로그램 계정)', [initializeIx({ admin: deployer.publicKey, mint: mint.publicKey, registrar: registrar.publicKey, cap: CAP })], [deployer, mint], true);

const validUntil = inSeconds(600);
const pair = () => [
  attestIx(registrar, config, lockId, investor, AMOUNT, validUntil),
  mintAgainstLockIx({ submitter: deployer.publicKey, mint: mint.publicKey, lockId, recipient: investor, amount: AMOUNT, validUntil }),
];
await step(`입고 ${lockText}로 ${AMOUNT}좌 발행`, pair(), [deployer], true);
await step('같은 입고 번호를 새 거래로 다시 제출', pair(), [deployer], false);

out.config_after = await readConfig(conn, mint.publicKey);
out.receipt = receiptPda(config, lockId).toBase58();
console.log(`체인: 발행 한도 ${out.config_after.cap}, 발행 ${out.config_after.minted}, 소각 ${out.config_after.burned}, 영수증 ${out.config_after.lockCount}장`);
console.log(`종목 ${explorer('address', mint.publicKey.toBase58())}`);
fs.writeFileSync(`runs/first-${cluster}.json`, JSON.stringify(out, null, 2));
