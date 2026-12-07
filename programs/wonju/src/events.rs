use anchor_lang::prelude::*;

// 체인 밖에서 대사할 때 계정을 하나씩 읽지 않고 거래 기록만 따라가도 되게 남기는 기록.

#[event]
pub struct LockMinted {
    pub config: Pubkey,
    pub lock_id: [u8; 32],
    pub recipient: Pubkey,
    pub amount: u64,
    /// 이 발행 뒤의 유통량(발행 누계 - 소각 누계)
    pub outstanding: u64,
}

#[event]
pub struct ReleaseRequested {
    pub config: Pubkey,
    pub release_no: u64,
    pub holder: Pubkey,
    pub amount: u64,
}

#[event]
pub struct ReleaseAcknowledged {
    pub config: Pubkey,
    pub release_no: u64,
    pub amount: u64,
}

#[event]
pub struct HolderFrozenSet {
    pub config: Pubkey,
    pub token_account: Pubkey,
    pub frozen: bool,
}
