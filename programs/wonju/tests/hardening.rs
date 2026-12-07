// 독립 검토에서 나온 지적을 시험으로 고정한다.
mod common;
use {
    anchor_lang::{
        prelude::Pubkey,
        solana_program::instruction::{AccountMeta, Instruction},
        InstructionData,
    },
    anchor_spl::token_2022,
    common::*,
    solana_keypair::Keypair,
    solana_signer::Signer,
};

fn minted_world(cap: u64, amount: u64) -> (World, Keypair) {
    let mut w = setup_with_cap(cap);
    let investor = funded(&mut w.svm);
    let ixs = attested_mint(&w, &investor.pubkey(), &lock_id(1), &investor.pubkey(), amount);
    w.send(&ixs, &investor, &[]).expect("mint");
    (w, investor)
}

/// 프로그램을 거치지 않고 토큰 프로그램에 바로 내는 소각 명령
fn direct_burn_ix(w: &World, holder: &Pubkey, amount: u64) -> Instruction {
    let mut data = vec![8u8];
    data.extend_from_slice(&amount.to_le_bytes());
    Instruction {
        program_id: token_2022::ID,
        accounts: vec![
            AccountMeta::new(ata(holder, &w.mint.pubkey()), false),
            AccountMeta::new(w.mint.pubkey(), false),
            AccountMeta::new_readonly(*holder, true),
        ],
        data,
    }
}

#[test]
fn a_direct_burn_leaves_supply_below_the_ledger_and_never_above() {
    let (mut w, investor) = minted_world(1_000, 1_000);
    w.send(&[direct_burn_ix(&w, &investor.pubkey(), 400)], &investor, &[]).expect("direct burn");
    let c = config(&w);
    // 장부는 모른다. 체인 유통량이 장부보다 적어질 뿐 많아지지는 않는다.
    assert_eq!(supply(&w), 600);
    assert_eq!(c.minted - c.burned, 1_000);
    assert_eq!(c.release_count, 0);
    // 요청서 없이 태운 만큼의 한도는 돌아오지 않는다.
    let res = w.send(&attested_mint(&w, &investor.pubkey(), &lock_id(2), &investor.pubkey(), 1), &investor, &[]);
    assert!(failed_with(&res, "CapExceeded"), "{res:?}");
}

#[test]
fn sending_lamports_to_the_receipt_address_first_does_not_block_the_mint() {
    let mut w = setup();
    let investor = funded(&mut w.svm);
    w.svm.airdrop(&receipt_pda(&w.config, &lock_id(1)), 5_000_000).unwrap();
    w.send(&attested_mint(&w, &investor.pubkey(), &lock_id(1), &investor.pubkey(), 1_000), &investor, &[]).expect("mint");
    assert_eq!(supply(&w), 1_000);
    assert!(receipt(&w, &lock_id(1)).is_some());
    let again = w.send(&attested_mint(&w, &investor.pubkey(), &lock_id(1), &investor.pubkey(), 1_000), &investor, &[]);
    assert!(failed_with(&again, "LockAlreadyMinted"), "{again:?}");
    assert_eq!(supply(&w), 1_000);
}

#[test]
fn sending_lamports_to_the_next_ticket_address_first_does_not_block_the_burn() {
    let (mut w, investor) = minted_world(CAP, 1_000);
    w.svm.airdrop(&ticket_pda(&w.config, 0), 5_000_000).unwrap();
    w.send(&[burn_ix(&w, &investor.pubkey(), 0, 300)], &investor, &[]).expect("burn");
    assert_eq!(ticket(&w, 0).amount, 300);
}

#[test]
fn only_the_admin_can_change_the_cap() {
    let mut w = setup();
    let stranger = funded(&mut w.svm);
    let ix = admin_ix(&w, &stranger.pubkey(), wonju::instruction::SetCap { cap: u64::MAX }.data());
    let res = w.send(&[ix], &stranger, &[]);
    assert!(failed_with(&res, "NotAdmin"), "{res:?}");
    assert_eq!(config(&w).cap, CAP);
}

#[test]
fn the_registrar_key_can_be_replaced_only_while_paused_and_only_by_the_admin() {
    let mut w = setup();
    let admin = w.admin.insecure_clone();
    let investor = funded(&mut w.svm);
    let new_registrar = Keypair::new();
    let set = |w: &World, who: &Pubkey| {
        admin_ix(w, who, wonju::instruction::SetRegistrar { registrar: new_registrar.pubkey() }.data())
    };

    let res = w.send(&[set(&w, &admin.pubkey())], &admin, &[]);
    assert!(failed_with(&res, "NotPaused"), "{res:?}");

    let pause = admin_ix(&w, &admin.pubkey(), wonju::instruction::SetPaused { paused: true }.data());
    w.send(&[pause], &admin, &[]).expect("pause");
    let res = w.send(&[set(&w, &investor.pubkey())], &investor, &[]);
    assert!(failed_with(&res, "NotAdmin"), "{res:?}");
    w.send(&[set(&w, &admin.pubkey())], &admin, &[]).expect("rotate");
    let unpause = admin_ix(&w, &admin.pubkey(), wonju::instruction::SetPaused { paused: false }.data());
    w.send(&[unpause], &admin, &[]).expect("unpause");
    assert_eq!(config(&w).registrar, new_registrar.pubkey());

    // 옛 키로 서명한 증명서는 이제 통하지 않는다.
    let res = w.send(&attested_mint(&w, &investor.pubkey(), &lock_id(1), &investor.pubkey(), 100), &investor, &[]);
    assert!(failed_with(&res, "WrongAttestationSigner"), "{res:?}");
    assert_eq!(supply(&w), 0);

    // 새 키로 서명한 증명서는 통한다.
    let msg = att_msg(&w.config, &lock_id(1), &investor.pubkey(), 100);
    let ixs = [ed25519_ix(&new_registrar, &msg), mint_ix(&w, &investor.pubkey(), &lock_id(1), &investor.pubkey(), 100)];
    w.send(&ixs, &investor, &[]).expect("mint with new registrar");
    assert_eq!(supply(&w), 100);
}

#[test]
fn a_signed_message_with_extra_bytes_is_rejected() {
    let mut w = setup();
    let investor = funded(&mut w.svm);
    let mut msg = att_msg(&w.config, &lock_id(1), &investor.pubkey(), 100).to_vec();
    msg.push(0);
    let registrar = w.registrar.insecure_clone();
    let ixs = [ed25519_ix(&registrar, &msg), mint_ix(&w, &investor.pubkey(), &lock_id(1), &investor.pubkey(), 100)];
    let res = w.send(&ixs, &investor, &[]);
    assert!(failed_with(&res, "AttestationMismatch"), "{res:?}");
    assert_eq!(supply(&w), 0);
}

#[test]
fn the_older_token_program_is_not_accepted() {
    let mut w = setup();
    let investor = funded(&mut w.svm);
    let mut ixs = attested_mint(&w, &investor.pubkey(), &lock_id(1), &investor.pubkey(), 100);
    for meta in ixs[1].accounts.iter_mut() {
        if meta.pubkey == token_2022::ID {
            meta.pubkey = anchor_spl::token::ID;
        }
    }
    let res = w.send(&ixs, &investor, &[]);
    assert!(res.is_err(), "{res:?}");
    assert_eq!(supply(&w), 0);
}

#[test]
fn a_security_cannot_be_registered_twice() {
    let mut w = setup();
    let attacker = funded(&mut w.svm);
    let mint = w.mint.insecure_clone();
    let ix = Instruction::new_with_bytes(
        wonju::id(),
        &wonju::instruction::Initialize { registrar: attacker.pubkey(), cap: u64::MAX }.data(),
        anchor_lang::ToAccountMetas::to_account_metas(
            &wonju::accounts::Initialize {
                admin: attacker.pubkey(),
                config: w.config,
                mint: mint.pubkey(),
                token_program: token_2022::ID,
                system_program: anchor_lang::solana_program::system_program::ID,
            },
            None,
        ),
    );
    let res = w.send(&[ix], &attacker, &[&mint]);
    assert!(res.is_err(), "{res:?}");
    let c = config(&w);
    assert_eq!((c.registrar, c.cap), (w.registrar.pubkey(), CAP));
}

#[test]
fn burning_still_works_while_issuance_is_paused() {
    let (mut w, investor) = minted_world(CAP, 1_000);
    let admin = w.admin.insecure_clone();
    let pause = admin_ix(&w, &admin.pubkey(), wonju::instruction::SetPaused { paused: true }.data());
    w.send(&[pause], &admin, &[]).expect("pause");
    w.send(&[burn_ix(&w, &investor.pubkey(), 0, 250)], &investor, &[]).expect("burn while paused");
    assert_eq!(supply(&w), 750);
}

#[test]
fn an_expired_attestation_is_rejected() {
    let mut w = setup();
    let investor = funded(&mut w.svm);
    let now = w.svm.get_sysvar::<anchor_lang::solana_program::clock::Clock>().unix_timestamp;
    let past = now - 1;
    let msg = wonju::instructions::mint_against_lock::attestation_message(&w.config, &lock_id(1), &investor.pubkey(), 100, past);
    let registrar = w.registrar.insecure_clone();
    let ixs = [ed25519_ix(&registrar, &msg), mint_ix_until(&w, &investor.pubkey(), &lock_id(1), &investor.pubkey(), 100, past)];
    let res = w.send(&ixs, &investor, &[]);
    assert!(failed_with(&res, "AttestationExpired"), "{res:?}");
    assert_eq!(supply(&w), 0);
}

#[test]
fn the_expiry_cannot_be_pushed_back_by_the_submitter() {
    let mut w = setup();
    let investor = funded(&mut w.svm);
    let msg = att_msg(&w.config, &lock_id(1), &investor.pubkey(), 100);
    let registrar = w.registrar.insecure_clone();
    let ixs = [ed25519_ix(&registrar, &msg), mint_ix_until(&w, &investor.pubkey(), &lock_id(1), &investor.pubkey(), 100, VALID_UNTIL + 1)];
    let res = w.send(&ixs, &investor, &[]);
    assert!(failed_with(&res, "AttestationMismatch"), "{res:?}");
    assert_eq!(supply(&w), 0);
}

#[test]
fn new_accounts_start_frozen_and_only_the_admin_can_open_them() {
    let (mut w, investor) = minted_world(CAP, 1_000);
    let buyer = funded(&mut w.svm);
    let admin = w.admin.insecure_clone();
    w.send(&[create_ata_ix(&w, &buyer.pubkey(), &buyer.pubkey())], &buyer, &[]).expect("create account");

    // 확인받지 않은 계좌로는 보낼 수 없다.
    let res = w.send(&[transfer_ix(&w, &investor.pubkey(), &buyer.pubkey(), 100)], &investor, &[]);
    assert!(res.is_err(), "{res:?}");
    assert_eq!(balance(&w, &buyer.pubkey()), 0);

    // 계좌 주인도 남도 스스로 풀 수 없다.
    let res = w.send(&[holder_frozen_ix(&w, &buyer.pubkey(), &buyer.pubkey(), false)], &buyer, &[]);
    assert!(failed_with(&res, "NotAdmin"), "{res:?}");

    // 원주보관기관 키로도 못 푼다. 이 키는 입고 확인과 해지 확인에만 쓴다.
    let registrar = w.registrar.insecure_clone();
    let res = w.send(&[holder_frozen_ix(&w, &registrar.pubkey(), &buyer.pubkey(), false)], &registrar, &[]);
    assert!(failed_with(&res, "NotAdmin"), "{res:?}");

    // 관리자가 풀어 준 뒤에는 보낼 수 있다.
    w.send(&[holder_frozen_ix(&w, &admin.pubkey(), &buyer.pubkey(), false)], &admin, &[]).expect("open");
    w.send(&[transfer_ix(&w, &investor.pubkey(), &buyer.pubkey(), 100)], &investor, &[]).expect("transfer");
    assert_eq!(balance(&w, &buyer.pubkey()), 100);
    assert_eq!(supply(&w), 1_000);
}

#[test]
fn a_frozen_holder_can_neither_transfer_nor_burn() {
    let (mut w, investor) = minted_world(CAP, 1_000);
    let admin = w.admin.insecure_clone();
    w.send(&[holder_frozen_ix(&w, &admin.pubkey(), &investor.pubkey(), true)], &admin, &[]).expect("freeze");
    let res = w.send(&[burn_ix(&w, &investor.pubkey(), 0, 100)], &investor, &[]);
    assert!(res.is_err(), "{res:?}");
    let res = w.send(&[direct_burn_ix(&w, &investor.pubkey(), 100)], &investor, &[]);
    assert!(res.is_err(), "{res:?}");
    assert_eq!(supply(&w), 1_000);
    w.send(&[holder_frozen_ix(&w, &admin.pubkey(), &investor.pubkey(), false)], &admin, &[]).expect("thaw");
    w.send(&[burn_ix(&w, &investor.pubkey(), 0, 100)], &investor, &[]).expect("burn after thaw");
    assert_eq!(supply(&w), 900);
}

#[test]
fn a_holder_frozen_by_the_admin_is_not_reopened_by_a_later_mint() {
    let (mut w, investor) = minted_world(CAP, 1_000);
    let submitter = funded(&mut w.svm);
    let admin = w.admin.insecure_clone();
    w.send(&[holder_frozen_ix(&w, &admin.pubkey(), &investor.pubkey(), true)], &admin, &[]).expect("freeze");

    // 묶인 계좌를 수령인으로 한 정상 서명이 있어도 발행되지 않고 계좌도 풀리지 않는다.
    let id = lock_id(77);
    let res = w.send(&attested_mint(&w, &submitter.pubkey(), &id, &investor.pubkey(), 500), &submitter, &[]);
    assert!(failed_with(&res, "HolderBlocked"), "{res:?}");
    assert_eq!(balance(&w, &investor.pubkey()), 1_000);
    let res = w.send(&[burn_ix(&w, &investor.pubkey(), 0, 100)], &investor, &[]);
    assert!(res.is_err(), "still frozen: {res:?}");

    // 관리자가 풀어 준 뒤에는 같은 입고가 발행된다.
    w.send(&[holder_frozen_ix(&w, &admin.pubkey(), &investor.pubkey(), false)], &admin, &[]).expect("thaw");
    w.send(&attested_mint(&w, &submitter.pubkey(), &id, &investor.pubkey(), 500), &submitter, &[]).expect("mint after thaw");
    assert_eq!(balance(&w, &investor.pubkey()), 1_500);
}
