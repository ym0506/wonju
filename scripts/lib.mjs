// 스크립트들이 같이 쓰는 것: 키, 주소 계산, 명령 만들기, 계정 읽기.
// Anchor 클라이언트 없이 IDL의 구분자와 고정 길이 인자를 직접 붙인다.
import fs from 'node:fs';
import crypto from 'node:crypto';
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction,
  Ed25519Program, SYSVAR_INSTRUCTIONS_PUBKEY,
} from '@solana/web3.js';
import { TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token';

const root = new URL('..', import.meta.url).pathname;
export const idl = JSON.parse(fs.readFileSync(root + 'idl/wonju.json', 'utf8'));
export const PROGRAM_ID = new PublicKey(idl.address);

export const CLUSTERS = {
  localnet: 'http://127.0.0.1:8899',
  devnet: 'https://api.devnet.solana.com',
};
export const cluster = process.env.CLUSTER || 'localnet';
export const rpcUrl = process.env.RPC_URL || CLUSTERS[cluster];
export const connect = (url = rpcUrl) => new Connection(url, 'confirmed');

export const loadKey = (name) =>
  Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(`${root}.keys/${name}.json`, 'utf8'))));

export const explorer = (kind, id) =>
  cluster === 'devnet' ? `https://explorer.solana.com/${kind}/${id}?cluster=devnet` : `(${cluster}) ${id}`;

const disc = (name) => Buffer.from(idl.instructions.find((i) => i.name === name).discriminator);
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const i64 = (n) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };

/** 지금부터 seconds초 뒤의 유닉스 시각. 입고 확인 서명의 만료 시각으로 쓴다. */
export const inSeconds = (seconds) => Math.floor(Date.now() / 1000) + seconds;

export const configPda = (mint) =>
  PublicKey.findProgramAddressSync([Buffer.from('config'), mint.toBuffer()], PROGRAM_ID)[0];
export const receiptPda = (config, lockId) =>
  PublicKey.findProgramAddressSync([Buffer.from('lock'), config.toBuffer(), lockId], PROGRAM_ID)[0];
export const ticketPda = (config, releaseNo) =>
  PublicKey.findProgramAddressSync([Buffer.from('release'), config.toBuffer(), u64(releaseNo)], PROGRAM_ID)[0];
export const blockPda = (config, tokenAccount) =>
  PublicKey.findProgramAddressSync([Buffer.from('block'), config.toBuffer(), tokenAccount.toBuffer()], PROGRAM_ID)[0];
export const ata = (wallet, mint) => getAssociatedTokenAddressSync(mint, wallet, true, TOKEN_2022_PROGRAM_ID);

/** 국내 장부의 입고 번호(글자)를 체인에서 쓰는 32바이트 값으로. 코드에서는 lock이라고 부른다 */
export const lockIdOf = (text) => crypto.createHash('sha256').update(text).digest();

/** 원주보관기관이 서명하는 128바이트 글. 프로그램의 attestation_message와 같아야 한다. */
export function attestationMessage(config, lockId, recipient, amount, validUntil) {
  const domain = Buffer.alloc(16);
  domain.write('WONJU_LOCK_V2');
  return Buffer.concat([domain, config.toBuffer(), lockId, recipient.toBuffer(), u64(amount), i64(validUntil)]);
}

/** 원주보관기관 역할: 입고를 확인했다는 서명 확인 명령을 만든다. */
export function attestIx(registrar, config, lockId, recipient, amount, validUntil) {
  return Ed25519Program.createInstructionWithPrivateKey({
    privateKey: registrar.secretKey,
    message: attestationMessage(config, lockId, recipient, amount, validUntil),
  });
}

export function initializeIx({ admin, mint, registrar, cap }) {
  const config = configPda(mint);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: admin, isSigner: true, isWritable: true },
      { pubkey: config, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: true, isWritable: true },
      { pubkey: TOKEN_2022_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([disc('initialize'), registrar.toBuffer(), u64(cap)]),
  });
}

export function mintAgainstLockIx({ submitter, mint, lockId, recipient, amount, validUntil }) {
  const config = configPda(mint);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: submitter, isSigner: true, isWritable: true },
      { pubkey: config, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: receiptPda(config, lockId), isSigner: false, isWritable: true },
      { pubkey: recipient, isSigner: false, isWritable: false },
      { pubkey: ata(recipient, mint), isSigner: false, isWritable: true },
      { pubkey: blockPda(config, ata(recipient, mint)), isSigner: false, isWritable: false },
      { pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([disc('mint_against_lock'), lockId, u64(amount), i64(validUntil)]),
  });
}

export function burnForReleaseIx({ holder, mint, releaseNo, amount, domesticRef }) {
  const config = configPda(mint);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: holder, isSigner: true, isWritable: true },
      { pubkey: config, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: ata(holder, mint), isSigner: false, isWritable: true },
      { pubkey: ticketPda(config, releaseNo), isSigner: false, isWritable: true },
      { pubkey: TOKEN_2022_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([disc('burn_for_release'), u64(amount), domesticRef]),
  });
}

export function ackReleaseIx({ registrar, mint, releaseNo }) {
  const config = configPda(mint);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: registrar, isSigner: true, isWritable: false },
      { pubkey: config, isSigner: false, isWritable: true },
      { pubkey: ticketPda(config, releaseNo), isSigner: false, isWritable: true },
    ],
    data: disc('ack_release'),
  });
}

/** 관리자가 보유자 계좌를 풀거나(frozen=false) 묶는다. */
export function setHolderFrozenIx({ admin, mint, wallet, frozen }) {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: admin, isSigner: true, isWritable: true },
      { pubkey: configPda(mint), isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: ata(wallet, mint), isSigner: false, isWritable: true },
      { pubkey: blockPda(configPda(mint), ata(wallet, mint)), isSigner: false, isWritable: true },
      { pubkey: TOKEN_2022_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([disc('set_holder_frozen'), Buffer.from([frozen ? 1 : 0])]),
  });
}

export async function readConfig(conn, mint) {
  const acc = await conn.getAccountInfo(configPda(mint));
  if (!acc) return null;
  const d = acc.data;
  const key = (o) => new PublicKey(d.subarray(o, o + 32)).toBase58();
  const n = (o) => Number(d.readBigUInt64LE(o));
  return {
    admin: key(8), registrar: key(40), mint: key(72),
    cap: n(104), minted: n(112), burned: n(120), released: n(128),
    lockCount: n(136), releaseCount: n(144), paused: d[152] === 1,
  };
}

export async function readSupply(conn, mint) {
  return Number((await conn.getTokenSupply(mint)).value.amount);
}

/** to의 잔액이 target의 절반 아래면 from이 target까지 채워 준다. */
export async function ensureFunded(conn, from, to, target) {
  const have = await conn.getBalance(to);
  if (have >= target / 2) return have;
  const r = await sendAndReport(conn, [SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to, lamports: target - have })], [from]);
  if (!r.ok) throw new Error(`수수료 보내기 실패 ${JSON.stringify(r.err)}`);
  return target;
}

export const ERRORS = Object.fromEntries(idl.errors.map((e) => [e.code, e.name]));

/** 확정된 거래의 로그와 쓴 연산량을 읽는다. */
export async function readLogs(conn, signature) {
  for (let i = 0; i < 10; i++) {
    const t = await conn.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
    if (t?.meta?.logMessages?.length) return { logs: t.meta.logMessages, units: t.meta.computeUnitsConsumed ?? null };
    await new Promise((r) => setTimeout(r, 500));
  }
  return { logs: [], units: null };
}

/** 실패한 거래의 로그에서 프로그램이 댄 사유 이름을 뽑는다. */
export function refusalCode(logs) {
  const text = logs.join('\n');
  return text.match(/Error Code: (\w+)/)?.[1] ?? (text.includes('already in use') ? 'AccountInUse' : null);
}

/** 거래를 보내고 확정까지 기다린다. 실패한 거래도 체인에 남도록 사전 모의실행은 건너뛴다. */
export async function sendAndReport(conn, ixs, signers) {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash();
  const tx = new Transaction({ feePayer: signers[0].publicKey, blockhash, lastValidBlockHeight }).add(...ixs);
  tx.sign(...signers);
  const raw = tx.serialize();
  const signature = await conn.sendRawTransaction(raw, { skipPreflight: true });
  const err = await waitConfirmed(conn, signature, raw, lastValidBlockHeight);
  const { logs, units } = await readLogs(conn, signature);
  return { signature, ok: !err, err, logs, units };
}

/**
 * 확정될 때까지 상태를 직접 묻는다. web3.js의 confirmTransaction은 구독을 걸기 전에 이미 실패로
 * 확정된 거래를 만나면 체인 오류를 그대로 던져서 devnet에서 거부된 거래를 보다가 죽었다.
 * 같은 거래(같은 서명)를 2초마다 다시 보내는 건 중복이 아니다.
 */
async function waitConfirmed(conn, signature, raw, lastValidBlockHeight) {
  for (let i = 0; ; i++) {
    const s = (await conn.getSignatureStatuses([signature], { searchTransactionHistory: true }).catch(() => null))?.value[0];
    if (s && s.confirmationStatus !== 'processed') return s.err;
    if (i % 4 === 3) {
      const height = await conn.getBlockHeight().catch(() => null);
      if (height !== null && height > lastValidBlockHeight) throw new Error(`거래가 유효 기간 안에 들어가지 못했다 ${signature}`);
      await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {});
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}
