use anchor_lang::prelude::*;

use crate::error::ErrorCode;

/// 증권 한 종목의 발행 통제 장부. 민트의 발행 권한은 이 계정(PDA)만 가진다.
#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    /// 국내 장부에서 원주 입고를 확인해 주는 원주보관기관의 서명 키
    pub registrar: Pubkey,
    pub mint: Pubkey,
    /// 역외 발행 한도. 솔라나에 돌아다니는 수량은 이 값을 넘을 수 없다.
    pub cap: u64,
    pub minted: u64,
    pub burned: u64,
    /// 소각 뒤 원주 인도까지 확인된 수량
    pub released: u64,
    pub lock_count: u64,
    pub release_count: u64,
    pub paused: bool,
    pub bump: u8,
}

impl Config {
    /// 이 프로그램을 거쳐 발행되고 아직 소각되지 않은 수량
    pub fn outstanding(&self) -> Result<u64> {
        self.minted
            .checked_sub(self.burned)
            .ok_or_else(|| error!(ErrorCode::Overflow))
    }
}

/// 입고 한 건에 영수증 한 장. 같은 입고 번호로는 이 계정을 두 번 채울 수 없다.
#[account]
#[derive(InitSpace)]
pub struct LockReceipt {
    pub config: Pubkey,
    pub lock_id: [u8; 32],
    pub recipient: Pubkey,
    pub amount: u64,
    pub submitter: Pubkey,
    pub slot: u64,
    pub unix_time: i64,
    pub bump: u8,
}

/// 소각 한 건에 해지 요청서 한 장. 국내 쪽은 이 번호로 한 번만 원주를 내준다.
#[account]
#[derive(InitSpace)]
pub struct ReleaseTicket {
    pub config: Pubkey,
    pub release_no: u64,
    pub holder: Pubkey,
    pub amount: u64,
    /// 국내 계좌를 가리키는 값의 해시. 계좌번호 글자는 체인에 올리지 않지만, 번호 범위가 좁으면 해시만으로는 숨겨지지 않는다.
    pub domestic_ref: [u8; 32],
    pub burned_slot: u64,
    pub acknowledged: bool,
    pub acknowledged_slot: u64,
    pub bump: u8,
}

/// 관리자가 일부러 묶은 보유자 계좌의 표식.
/// 새 계좌가 동결 상태로 태어나는 것과 구분하려고 둔다. 표식이 켜진 계좌로는 발행되지 않는다.
#[account]
#[derive(InitSpace)]
pub struct HolderBlock {
    pub blocked: bool,
    pub bump: u8,
}
