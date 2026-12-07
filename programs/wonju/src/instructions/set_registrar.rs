use anchor_lang::prelude::*;

use crate::{error::ErrorCode, instructions::set_paused::AdminOnly};

/// 원주보관기관 서명 키를 바꾼다. 발행을 멈춘 상태에서만 된다.
/// 키가 샜을 때의 순서: 멈춘다, 키를 바꾼다, 다시 연다. 옛 키로 서명된 증명서는 그 뒤로 통하지 않는다.
pub fn handle_set_registrar(ctx: Context<AdminOnly>, registrar: Pubkey) -> Result<()> {
    let config = &mut ctx.accounts.config;
    require!(config.paused, ErrorCode::NotPaused);
    config.registrar = registrar;
    Ok(())
}
