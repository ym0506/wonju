mod common;
use {anchor_lang::InstructionData, common::*, solana_keypair::Keypair, solana_signer::Signer};

#[test]
fn mint_authority_is_the_config_pda_from_the_start() {
    let w = setup();
    let acc = w.svm.get_account(&w.mint.pubkey()).unwrap();
    let mint = <anchor_spl::token_interface::Mint as anchor_lang::AccountDeserialize>::try_deserialize(&mut &acc.data[..]).unwrap();
    assert_eq!(Option::<anchor_lang::prelude::Pubkey>::from(mint.mint_authority), Some(w.config));
    assert_eq!(Option::<anchor_lang::prelude::Pubkey>::from(mint.freeze_authority), Some(w.config));
    assert_eq!(mint.supply, 0);
    assert_eq!(config(&w).cap, CAP);
}

#[test]
fn a_valid_attestation_mints_exactly_the_locked_amount() {
    let mut w = setup();
    let relay = funded(&mut w.svm);
    let investor = Keypair::new().pubkey();
    let ixs = attested_mint(&w, &relay.pubkey(), &lock_id(1), &investor, 1_000);
    w.send(&ixs, &relay, &[]).expect("mint");
    assert_eq!(supply(&w), 1_000);
    assert_eq!(balance(&w, &investor), 1_000);
    let c = config(&w);
    assert_eq!((c.minted, c.burned, c.lock_count), (1_000, 0, 1));
    let r = receipt(&w, &lock_id(1)).unwrap();
    assert_eq!((r.amount, r.recipient, r.submitter), (1_000, investor, relay.pubkey()));
}

#[test]
fn the_same_lock_cannot_mint_twice_even_as_a_new_transaction() {
    let mut w = setup();
    let relay = funded(&mut w.svm);
    let investor = Keypair::new().pubkey();
    let ixs = attested_mint(&w, &relay.pubkey(), &lock_id(1), &investor, 1_000);
    w.send(&ixs, &relay, &[]).expect("first");
    // 응답을 못 받은 중계 서버가 새 블록해시로 다시 서명해 보낸 경우
    let again = w.send(&ixs, &relay, &[]);
    assert!(failed_with(&again, "LockAlreadyMinted"), "{again:?}");
    assert_eq!(supply(&w), 1_000);
    assert_eq!(config(&w).lock_count, 1);
}

#[test]
fn a_different_submitter_cannot_reuse_the_attestation_either() {
    let mut w = setup();
    let relay = funded(&mut w.svm);
    let other = funded(&mut w.svm);
    let investor = Keypair::new().pubkey();
    w.send(&attested_mint(&w, &relay.pubkey(), &lock_id(1), &investor, 1_000), &relay, &[]).expect("first");
    let again = w.send(&attested_mint(&w, &other.pubkey(), &lock_id(1), &investor, 1_000), &other, &[]);
    assert!(failed_with(&again, "LockAlreadyMinted"), "{again:?}");
    assert_eq!(supply(&w), 1_000);
}

#[test]
fn two_different_locks_both_mint() {
    let mut w = setup();
    let relay = funded(&mut w.svm);
    let investor = Keypair::new().pubkey();
    w.send(&attested_mint(&w, &relay.pubkey(), &lock_id(1), &investor, 1_000), &relay, &[]).expect("1");
    w.send(&attested_mint(&w, &relay.pubkey(), &lock_id(2), &investor, 250), &relay, &[]).expect("2");
    assert_eq!(supply(&w), 1_250);
    assert_eq!(balance(&w, &investor), 1_250);
}

#[test]
fn no_attestation_no_mint() {
    let mut w = setup();
    let relay = funded(&mut w.svm);
    let investor = Keypair::new().pubkey();
    let res = w.send(&[mint_ix(&w, &relay.pubkey(), &lock_id(1), &investor, 1_000)], &relay, &[]);
    assert!(failed_with(&res, "MissingAttestation"), "{res:?}");
    assert_eq!(supply(&w), 0);
}

#[test]
fn an_attestation_signed_by_someone_else_is_rejected() {
    let mut w = setup();
    let relay = funded(&mut w.svm);
    let investor = Keypair::new().pubkey();
    let msg = att_msg(&w.config, &lock_id(1), &investor, 1_000);
    // 중계 서버 키가 털려 자기 키로 증명서를 만든 경우
    let ixs = [ed25519_ix(&relay, &msg), mint_ix(&w, &relay.pubkey(), &lock_id(1), &investor, 1_000)];
    let res = w.send(&ixs, &relay, &[]);
    assert!(failed_with(&res, "WrongAttestationSigner"), "{res:?}");
    assert_eq!(supply(&w), 0);
}

#[test]
fn a_bigger_amount_than_attested_is_rejected() {
    let mut w = setup();
    let relay = funded(&mut w.svm);
    let investor = Keypair::new().pubkey();
    let msg = att_msg(&w.config, &lock_id(1), &investor, 1_000);
    let ixs = [ed25519_ix(&w.registrar, &msg), mint_ix(&w, &relay.pubkey(), &lock_id(1), &investor, 1_000_000)];
    let res = w.send(&ixs, &relay, &[]);
    assert!(failed_with(&res, "AttestationMismatch"), "{res:?}");
    assert_eq!(supply(&w), 0);
}

#[test]
fn a_different_recipient_than_attested_is_rejected() {
    let mut w = setup();
    let relay = funded(&mut w.svm);
    let investor = Keypair::new().pubkey();
    let thief = Keypair::new().pubkey();
    let msg = att_msg(&w.config, &lock_id(1), &investor, 1_000);
    let ixs = [ed25519_ix(&w.registrar, &msg), mint_ix(&w, &relay.pubkey(), &lock_id(1), &thief, 1_000)];
    let res = w.send(&ixs, &relay, &[]);
    assert!(failed_with(&res, "AttestationMismatch"), "{res:?}");
    assert_eq!(balance(&w, &thief), 0);
}

#[test]
fn a_different_lock_id_than_attested_is_rejected() {
    let mut w = setup();
    let relay = funded(&mut w.svm);
    let investor = Keypair::new().pubkey();
    w.send(&attested_mint(&w, &relay.pubkey(), &lock_id(1), &investor, 1_000), &relay, &[]).expect("first");
    // 이미 쓴 서명에 새 입고 번호만 붙여 다시 내는 경우
    let msg = att_msg(&w.config, &lock_id(1), &investor, 1_000);
    let ixs = [ed25519_ix(&w.registrar, &msg), mint_ix(&w, &relay.pubkey(), &lock_id(2), &investor, 1_000)];
    let res = w.send(&ixs, &relay, &[]);
    assert!(failed_with(&res, "AttestationMismatch"), "{res:?}");
    assert_eq!(supply(&w), 1_000);
}

#[test]
fn an_attestation_for_another_security_is_rejected() {
    let mut w = setup();
    let relay = funded(&mut w.svm);
    let investor = Keypair::new().pubkey();
    let other_config = Keypair::new().pubkey();
    let msg = att_msg(&other_config, &lock_id(1), &investor, 1_000);
    let ixs = [ed25519_ix(&w.registrar, &msg), mint_ix(&w, &relay.pubkey(), &lock_id(1), &investor, 1_000)];
    let res = w.send(&ixs, &relay, &[]);
    assert!(failed_with(&res, "AttestationMismatch"), "{res:?}");
}

#[test]
fn an_ed25519_instruction_that_points_at_another_instruction_is_rejected() {
    let mut w = setup();
    let relay = funded(&mut w.svm);
    let investor = Keypair::new().pubkey();
    let msg = att_msg(&w.config, &lock_id(1), &investor, 1_000);
    // 서명은 진짜지만 위치표가 '이 명령 안'(0xFFFF) 대신 명령 번호를 직접 가리킨다
    let ixs = [ed25519_ix_with_index(&w.registrar, &msg, 0), mint_ix(&w, &relay.pubkey(), &lock_id(1), &investor, 1_000)];
    let res = w.send(&ixs, &relay, &[]);
    assert!(failed_with(&res, "MalformedAttestation"), "{res:?}");
    assert_eq!(supply(&w), 0);
}

#[test]
fn the_attestation_must_be_the_instruction_right_before() {
    let mut w = setup();
    let relay = funded(&mut w.svm);
    let investor = Keypair::new().pubkey();
    let msg = att_msg(&w.config, &lock_id(1), &investor, 1_000);
    let filler = admin_ix(&w, &w.admin.pubkey(), wonju::instruction::SetPaused { paused: false }.data());
    let ixs = [ed25519_ix(&w.registrar, &msg), filler, mint_ix(&w, &relay.pubkey(), &lock_id(1), &investor, 1_000)];
    let admin = w.admin.insecure_clone();
    let res = w.send(&ixs, &relay, &[&admin]);
    assert!(failed_with(&res, "MissingAttestation"), "{res:?}");
}

#[test]
fn minting_past_the_issuance_cap_is_rejected() {
    let mut w = setup_with_cap(1_500);
    let relay = funded(&mut w.svm);
    let investor = Keypair::new().pubkey();
    w.send(&attested_mint(&w, &relay.pubkey(), &lock_id(1), &investor, 1_000), &relay, &[]).expect("first");
    // 원주보관기관 키가 새서 진짜 서명이 붙어 와도 발행 한도는 못 넘는다(관리자 키가 총량을 올리지 않는 한)
    let res = w.send(&attested_mint(&w, &relay.pubkey(), &lock_id(2), &investor, 501), &relay, &[]);
    assert!(failed_with(&res, "CapExceeded"), "{res:?}");
    w.send(&attested_mint(&w, &relay.pubkey(), &lock_id(3), &investor, 500), &relay, &[]).expect("exactly to cap");
    assert_eq!(supply(&w), 1_500);
}

#[test]
fn zero_amount_is_rejected() {
    let mut w = setup();
    let relay = funded(&mut w.svm);
    let investor = Keypair::new().pubkey();
    let res = w.send(&attested_mint(&w, &relay.pubkey(), &lock_id(1), &investor, 0), &relay, &[]);
    assert!(failed_with(&res, "ZeroAmount"), "{res:?}");
}

#[test]
fn paused_blocks_minting_and_only_admin_can_pause() {
    let mut w = setup();
    let relay = funded(&mut w.svm);
    let investor = Keypair::new().pubkey();
    let not_admin = admin_ix(&w, &relay.pubkey(), wonju::instruction::SetPaused { paused: true }.data());
    let res = w.send(&[not_admin], &relay, &[]);
    assert!(failed_with(&res, "NotAdmin"), "{res:?}");

    let admin = w.admin.insecure_clone();
    let pause = admin_ix(&w, &admin.pubkey(), wonju::instruction::SetPaused { paused: true }.data());
    w.send(&[pause], &admin, &[]).expect("pause");
    let res = w.send(&attested_mint(&w, &relay.pubkey(), &lock_id(1), &investor, 1_000), &relay, &[]);
    assert!(failed_with(&res, "Paused"), "{res:?}");
    assert_eq!(supply(&w), 0);
}
