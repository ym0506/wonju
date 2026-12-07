mod common;
use {anchor_lang::InstructionData, common::*, solana_keypair::Keypair, solana_signer::Signer};

fn minted_world(amount: u64) -> (World, Keypair) {
    let mut w = setup();
    let investor = funded(&mut w.svm);
    let ixs = attested_mint(&w, &investor.pubkey(), &lock_id(1), &investor.pubkey(), amount);
    w.send(&ixs, &investor, &[]).expect("mint");
    (w, investor)
}

#[test]
fn burning_lowers_supply_and_leaves_a_ticket() {
    let (mut w, investor) = minted_world(1_000);
    w.send(&[burn_ix(&w, &investor.pubkey(), 0, 400)], &investor, &[]).expect("burn");
    assert_eq!(supply(&w), 600);
    assert_eq!(balance(&w, &investor.pubkey()), 600);
    let c = config(&w);
    assert_eq!((c.minted, c.burned, c.released, c.release_count), (1_000, 400, 0, 1));
    let t = ticket(&w, 0);
    assert_eq!((t.amount, t.holder, t.acknowledged), (400, investor.pubkey(), false));
}

#[test]
fn cannot_burn_more_than_held() {
    let (mut w, investor) = minted_world(1_000);
    let res = w.send(&[burn_ix(&w, &investor.pubkey(), 0, 1_001)], &investor, &[]);
    assert!(res.is_err());
    assert_eq!(supply(&w), 1_000);
    assert_eq!(config(&w).release_count, 0);
}

#[test]
fn a_release_is_acknowledged_once_and_only_by_the_registrar() {
    let (mut w, investor) = minted_world(1_000);
    w.send(&[burn_ix(&w, &investor.pubkey(), 0, 400)], &investor, &[]).expect("burn");

    let res = w.send(&[ack_ix(&w, &investor.pubkey(), 0)], &investor, &[]);
    assert!(failed_with(&res, "NotRegistrar"), "{res:?}");

    let registrar = w.registrar.insecure_clone();
    w.send(&[ack_ix(&w, &registrar.pubkey(), 0)], &registrar, &[]).expect("ack");
    assert_eq!(config(&w).released, 400);
    assert!(ticket(&w, 0).acknowledged);

    let res = w.send(&[ack_ix(&w, &registrar.pubkey(), 0)], &registrar, &[]);
    assert!(failed_with(&res, "AlreadyAcknowledged"), "{res:?}");
    assert_eq!(config(&w).released, 400);
}

#[test]
fn burned_amount_frees_room_under_the_cap() {
    let mut w = setup_with_cap(1_000);
    let investor = funded(&mut w.svm);
    w.send(&attested_mint(&w, &investor.pubkey(), &lock_id(1), &investor.pubkey(), 1_000), &investor, &[]).expect("mint");
    let res = w.send(&attested_mint(&w, &investor.pubkey(), &lock_id(2), &investor.pubkey(), 300), &investor, &[]);
    assert!(failed_with(&res, "CapExceeded"), "{res:?}");
    w.send(&[burn_ix(&w, &investor.pubkey(), 0, 300)], &investor, &[]).expect("burn");
    w.send(&attested_mint(&w, &investor.pubkey(), &lock_id(2), &investor.pubkey(), 300), &investor, &[]).expect("mint again");
    assert_eq!(supply(&w), 1_000);
    let c = config(&w);
    assert_eq!(c.minted - c.burned, supply(&w));
}

#[test]
fn cap_cannot_be_set_below_what_is_outstanding() {
    let (mut w, _investor) = minted_world(1_000);
    let admin = w.admin.insecure_clone();
    let low = admin_ix(&w, &admin.pubkey(), wonju::instruction::SetCap { cap: 999 }.data());
    let res = w.send(&[low], &admin, &[]);
    assert!(failed_with(&res, "CapBelowOutstanding"), "{res:?}");
    let ok = admin_ix(&w, &admin.pubkey(), wonju::instruction::SetCap { cap: 1_000 }.data());
    w.send(&[ok], &admin, &[]).expect("set cap");
    assert_eq!(config(&w).cap, 1_000);
}

#[test]
fn through_the_program_supply_equals_minted_minus_burned() {
    let mut w = setup();
    let investor = funded(&mut w.svm);
    let mut release_no = 0u64;
    for n in 1..=20u8 {
        let amount = 37 * n as u64;
        w.send(&attested_mint(&w, &investor.pubkey(), &lock_id(n), &investor.pubkey(), amount), &investor, &[]).expect("mint");
        // 같은 입고 번호로 한 번 더 시도
        let again = w.send(&attested_mint(&w, &investor.pubkey(), &lock_id(n), &investor.pubkey(), amount), &investor, &[]);
        assert!(failed_with(&again, "LockAlreadyMinted"), "{again:?}");
        if n % 3 == 0 {
            w.send(&[burn_ix(&w, &investor.pubkey(), release_no, 11 * n as u64)], &investor, &[]).expect("burn");
            release_no += 1;
        }
        let c = config(&w);
        assert_eq!(supply(&w), c.minted - c.burned);
        assert!(supply(&w) <= c.cap);
    }
    assert_eq!(config(&w).lock_count, 20);
}
