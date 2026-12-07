use anchor_lang::prelude::*;

use crate::{error::ErrorCode, instructions::set_paused::AdminOnly};

/// 발행 한도가 바뀌었을 때 맞춘다. 이미 돌아다니는 수량보다 낮게는 못 내린다.
pub fn handle_set_cap(ctx: Context<AdminOnly>, cap: u64) -> Result<()> {
    let config = &mut ctx.accounts.config;
    require!(cap >= config.outstanding()?, ErrorCode::CapBelowOutstanding);
    config.cap = cap;
    Ok(())
}
