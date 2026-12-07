#![allow(dead_code)]
use {
    anchor_lang::{
        prelude::Pubkey,
        solana_program::{
            instruction::{AccountMeta, Instruction},
            system_program,
        },
        AccountDeserialize, InstructionData, ToAccountMetas,
    },
    anchor_spl::{associated_token, token_2022},
    litesvm::{types::TransactionResult, LiteSVM},
    solana_keypair::Keypair,
    solana_message::{Message, VersionedMessage},
    solana_signer::Signer,
    solana_transaction::versioned::VersionedTransaction,
    wonju::{
        constants::{BLOCK_SEED, CONFIG_SEED, LOCK_SEED, RELEASE_SEED},
        instructions::mint_against_lock::attestation_message,
        state::{Config, LockReceipt, ReleaseTicket},
    },
};

pub const CAP: u64 = 10_000;
/// 시험에서 쓰는 넉넉한 만료 시각(2096년)
pub const VALID_UNTIL: i64 = 4_000_000_000;

pub struct World {
    pub svm: LiteSVM,
    pub admin: Keypair,
    pub registrar: Keypair,
    pub mint: Keypair,
    pub config: Pubkey,
}

impl World {
    pub fn send(&mut self, ixs: &[Instruction], payer: &Keypair, extra: &[&Keypair]) -> TransactionResult {
        send_raw(&mut self.svm, ixs, payer, extra)
    }
}

pub fn config_pda(mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[CONFIG_SEED, mint.as_ref()], &wonju::id()).0
}

pub fn receipt_pda(config: &Pubkey, lock_id: &[u8; 32]) -> Pubkey {
    Pubkey::find_program_address(&[LOCK_SEED, config.as_ref(), lock_id.as_ref()], &wonju::id()).0
}

pub fn block_pda(config: &Pubkey, token_account: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[BLOCK_SEED, config.as_ref(), token_account.as_ref()], &wonju::id()).0
}

pub fn ticket_pda(config: &Pubkey, release_no: u64) -> Pubkey {
    Pubkey::find_program_address(
        &[RELEASE_SEED, config.as_ref(), &release_no.to_le_bytes()],
        &wonju::id(),
    )
    .0
}

pub fn ata(wallet: &Pubkey, mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[wallet.as_ref(), token_2022::ID.as_ref(), mint.as_ref()],
        &associated_token::ID,
    )
    .0
}

pub fn lock_id(n: u8) -> [u8; 32] {
    let mut id = [0u8; 32];
    id[0] = n;
    id[31] = 0xA5;
    id
}

pub fn send_raw(svm: &mut LiteSVM, ixs: &[Instruction], payer: &Keypair, extra: &[&Keypair]) -> TransactionResult {
    svm.expire_blockhash(); // 재시도는 늘 새 블록해시로 서명한 다른 거래다
    let blockhash = svm.latest_blockhash();
    let msg = Message::new_with_blockhash(ixs, Some(&payer.pubkey()), &blockhash);
    let mut signers: Vec<&Keypair> = vec![payer];
    signers.extend_from_slice(extra);
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), &signers).unwrap();
    svm.send_transaction(tx)
}

pub fn setup() -> World {
    setup_with_cap(CAP)
}

pub fn setup_with_cap(cap: u64) -> World {
    let mut svm = LiteSVM::new();
    let bytes = include_bytes!(concat!(env!("CARGO_TARGET_TMPDIR"), "/../deploy/wonju.so"));
    svm.add_program(wonju::id(), bytes).unwrap();
    let admin = Keypair::new();
    let registrar = Keypair::new();
    let mint = Keypair::new();
    svm.airdrop(&admin.pubkey(), 10_000_000_000).unwrap();
    svm.airdrop(&registrar.pubkey(), 1_000_000_000).unwrap();
    let config = config_pda(&mint.pubkey());
    let ix = Instruction::new_with_bytes(
        wonju::id(),
        &wonju::instruction::Initialize { registrar: registrar.pubkey(), cap }.data(),
        wonju::accounts::Initialize {
            admin: admin.pubkey(),
            config,
            mint: mint.pubkey(),
            token_program: token_2022::ID,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );
    send_raw(&mut svm, &[ix], &admin, &[&mint]).expect("initialize");
    World { svm, admin, registrar, mint, config }
}

/// Ed25519 프로그램에 넘길 서명 확인 명령. 서명·공개키·글이 모두 이 명령 데이터 안에 있다.
pub fn ed25519_ix(signer: &Keypair, message: &[u8]) -> Instruction {
    ed25519_ix_with_index(signer, message, u16::MAX)
}

pub fn ed25519_ix_with_index(signer: &Keypair, message: &[u8], ix_index: u16) -> Instruction {
    let sig = signer.sign_message(message);
    let pk = signer.pubkey();
    let sig_offset: u16 = 16;
    let pk_offset: u16 = sig_offset + 64;
    let msg_offset: u16 = pk_offset + 32;
    let mut data = vec![1u8, 0u8];
    for v in [sig_offset, ix_index, pk_offset, ix_index, msg_offset, message.len() as u16, ix_index] {
        data.extend_from_slice(&v.to_le_bytes());
    }
    data.extend_from_slice(sig.as_ref());
    data.extend_from_slice(pk.as_ref());
    data.extend_from_slice(message);
    Instruction { program_id: solana_sdk_ids::ed25519_program::ID, accounts: Vec::<AccountMeta>::new(), data }
}

pub fn mint_ix(w: &World, submitter: &Pubkey, id: &[u8; 32], recipient: &Pubkey, amount: u64) -> Instruction {
    mint_ix_until(w, submitter, id, recipient, amount, VALID_UNTIL)
}

pub fn mint_ix_until(w: &World, submitter: &Pubkey, id: &[u8; 32], recipient: &Pubkey, amount: u64, valid_until: i64) -> Instruction {
    Instruction::new_with_bytes(
        wonju::id(),
        &wonju::instruction::MintAgainstLock { lock_id: *id, amount, valid_until }.data(),
        wonju::accounts::MintAgainstLock {
            submitter: *submitter,
            config: w.config,
            mint: w.mint.pubkey(),
            lock_receipt: receipt_pda(&w.config, id),
            recipient: *recipient,
            recipient_token: ata(recipient, &w.mint.pubkey()),
            holder_block: block_pda(&w.config, &ata(recipient, &w.mint.pubkey())),
            instructions: solana_sdk_ids::sysvar::instructions::ID,
            token_program: token_2022::ID,
            associated_token_program: associated_token::ID,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    )
}

/// 넉넉한 만료 시각으로 만든 증명서 글
pub fn att_msg(config: &Pubkey, id: &[u8; 32], recipient: &Pubkey, amount: u64) -> [u8; wonju::constants::ATTESTATION_LEN] {
    attestation_message(config, id, recipient, amount, VALID_UNTIL)
}

/// 원주보관기관이 정상으로 서명한 입고 확인과 발행 명령 한 쌍
pub fn attested_mint(w: &World, submitter: &Pubkey, id: &[u8; 32], recipient: &Pubkey, amount: u64) -> [Instruction; 2] {
    let msg = att_msg(&w.config, id, recipient, amount);
    [ed25519_ix(&w.registrar, &msg), mint_ix(w, submitter, id, recipient, amount)]
}

pub fn burn_ix(w: &World, holder: &Pubkey, release_no: u64, amount: u64) -> Instruction {
    Instruction::new_with_bytes(
        wonju::id(),
        &wonju::instruction::BurnForRelease { amount, domestic_ref: [7u8; 32] }.data(),
        wonju::accounts::BurnForRelease {
            holder: *holder,
            config: w.config,
            mint: w.mint.pubkey(),
            holder_token: ata(holder, &w.mint.pubkey()),
            release_ticket: ticket_pda(&w.config, release_no),
            token_program: token_2022::ID,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    )
}

pub fn ack_ix(w: &World, registrar: &Pubkey, release_no: u64) -> Instruction {
    Instruction::new_with_bytes(
        wonju::id(),
        &wonju::instruction::AckRelease {}.data(),
        wonju::accounts::AckRelease {
            registrar: *registrar,
            config: w.config,
            release_ticket: ticket_pda(&w.config, release_no),
        }
        .to_account_metas(None),
    )
}

pub fn holder_frozen_ix(w: &World, admin: &Pubkey, wallet: &Pubkey, frozen: bool) -> Instruction {
    Instruction::new_with_bytes(
        wonju::id(),
        &wonju::instruction::SetHolderFrozen { frozen }.data(),
        wonju::accounts::SetHolderFrozen {
            admin: *admin,
            config: w.config,
            mint: w.mint.pubkey(),
            holder_token: ata(wallet, &w.mint.pubkey()),
            holder_block: block_pda(&w.config, &ata(wallet, &w.mint.pubkey())),
            token_program: token_2022::ID,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    )
}

/// 지갑의 토큰 계좌를 만든다(이미 있으면 그대로). 이 종목의 새 계좌는 동결 상태로 태어난다.
pub fn create_ata_ix(w: &World, payer: &Pubkey, wallet: &Pubkey) -> Instruction {
    Instruction {
        program_id: associated_token::ID,
        accounts: vec![
            AccountMeta::new(*payer, true),
            AccountMeta::new(ata(wallet, &w.mint.pubkey()), false),
            AccountMeta::new_readonly(*wallet, false),
            AccountMeta::new_readonly(w.mint.pubkey(), false),
            AccountMeta::new_readonly(system_program::ID, false),
            AccountMeta::new_readonly(token_2022::ID, false),
        ],
        data: vec![1],
    }
}

/// 토큰 프로그램에 바로 내는 이체 명령
pub fn transfer_ix(w: &World, from: &Pubkey, to: &Pubkey, amount: u64) -> Instruction {
    let mut data = vec![12u8];
    data.extend_from_slice(&amount.to_le_bytes());
    data.push(0);
    Instruction {
        program_id: token_2022::ID,
        accounts: vec![
            AccountMeta::new(ata(from, &w.mint.pubkey()), false),
            AccountMeta::new_readonly(w.mint.pubkey(), false),
            AccountMeta::new(ata(to, &w.mint.pubkey()), false),
            AccountMeta::new_readonly(*from, true),
        ],
        data,
    }
}

pub fn admin_ix(w: &World, admin: &Pubkey, data: Vec<u8>) -> Instruction {
    Instruction::new_with_bytes(
        wonju::id(),
        &data,
        wonju::accounts::AdminOnly { admin: *admin, config: w.config }.to_account_metas(None),
    )
}

pub fn config(w: &World) -> Config {
    let acc = w.svm.get_account(&w.config).unwrap();
    Config::try_deserialize(&mut &acc.data[..]).unwrap()
}

pub fn receipt(w: &World, id: &[u8; 32]) -> Option<LockReceipt> {
    let acc = w.svm.get_account(&receipt_pda(&w.config, id))?;
    if acc.data.is_empty() { return None; }
    LockReceipt::try_deserialize(&mut &acc.data[..]).ok()
}

pub fn ticket(w: &World, release_no: u64) -> ReleaseTicket {
    let acc = w.svm.get_account(&ticket_pda(&w.config, release_no)).unwrap();
    ReleaseTicket::try_deserialize(&mut &acc.data[..]).unwrap()
}

pub fn supply(w: &World) -> u64 {
    let acc = w.svm.get_account(&w.mint.pubkey()).unwrap();
    anchor_spl::token_interface::Mint::try_deserialize(&mut &acc.data[..]).unwrap().supply
}

pub fn balance(w: &World, wallet: &Pubkey) -> u64 {
    match w.svm.get_account(&ata(wallet, &w.mint.pubkey())) {
        Some(acc) if !acc.data.is_empty() => {
            anchor_spl::token_interface::TokenAccount::try_deserialize(&mut &acc.data[..]).unwrap().amount
        }
        _ => 0,
    }
}

/// 실패한 거래의 로그에 이 오류 이름이 있는지
pub fn failed_with(res: &TransactionResult, name: &str) -> bool {
    match res {
        Ok(_) => false,
        Err(e) => e.meta.logs.iter().any(|l| l.contains(name)),
    }
}

pub fn funded(svm: &mut LiteSVM) -> Keypair {
    let k = Keypair::new();
    svm.airdrop(&k.pubkey(), 1_000_000_000).unwrap();
    k
}
