// 비교 대상: 서버 키 발행. 발행 권한을 중계 서버의 키가 갖고, 몇 좌를 찍을지는 서버가 정한다.
// 체인은 서명만 맞으면 찍어 준다.
import crypto from 'node:crypto';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import {
  TOKEN_2022_PROGRAM_ID, MINT_SIZE, createInitializeMint2Instruction,
  createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction,
} from '@solana/spl-token';
import { ata } from '../scripts/lib.mjs';

export async function createPlainMintIxs(conn, payer, mint, authority) {
  const lamports = await conn.getMinimumBalanceForRentExemption(MINT_SIZE);
  return [
    SystemProgram.createAccount({ fromPubkey: payer, newAccountPubkey: mint, space: MINT_SIZE, lamports, programId: TOKEN_2022_PROGRAM_ID }),
    createInitializeMint2Instruction(mint, 0, authority, authority, TOKEN_2022_PROGRAM_ID),
  ];
}

export function plainMintIxs({ authority, mint, recipient, amount }) {
  const dest = ata(recipient, mint);
  return [
    createAssociatedTokenAccountIdempotentInstruction(authority, dest, recipient, mint, TOKEN_2022_PROGRAM_ID),
    createMintToInstruction(mint, dest, authority, amount, [], TOKEN_2022_PROGRAM_ID),
  ];
}

// 비교 대상 하나 더: 프로그램 없이 멱등하게 만드는 흔한 방법. 발행과 같은 트랜잭션에서
// 입고 번호로 주소가 정해지는 빈 계정(표식)을 만든다. 같은 입고로 두 번째 트랜잭션이 오면
// 계정이 이미 있어서 트랜잭션 전체가 실패한다. 발행 권한은 여전히 서버 키에 있다.
export const markerSeed = (mint, lockNo) =>
  crypto.createHash('sha256').update(mint.toBase58() + lockNo).digest('hex').slice(0, 32);

export const markerAddress = (authority, mint, lockNo) =>
  PublicKey.createWithSeed(authority, markerSeed(mint, lockNo), SystemProgram.programId);

export async function markerIx({ authority, mint, lockNo, lamports }) {
  return SystemProgram.createAccountWithSeed({
    fromPubkey: authority,
    basePubkey: authority,
    seed: markerSeed(mint, lockNo),
    newAccountPubkey: await markerAddress(authority, mint, lockNo),
    lamports,
    space: 0,
    programId: SystemProgram.programId,
  });
}
