use anchor_lang::prelude::*;

use crate::{
    constants::*,
    error::ErrorCode,
    events::ReleaseAcknowledged,
    state::{Config, ReleaseTicket},
};

#[derive(Accounts)]
pub struct AckRelease<'info> {
    pub registrar: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED, config.mint.as_ref()],
        bump = config.bump,
        has_one = registrar @ ErrorCode::NotRegistrar
    )]
    pub config: Account<'info, Config>,
    #[account(
        mut,
        seeds = [RELEASE_SEED, config.key().as_ref(), &release_ticket.release_no.to_le_bytes()],
        bump = release_ticket.bump,
        has_one = config
    )]
    pub release_ticket: Account<'info, ReleaseTicket>,
}

/// 국내 장부에서 원주를 내준 뒤 원주보관기관이 남기는 확인. 한 요청서에 한 번만 된다.
pub fn handle_ack_release(ctx: Context<AckRelease>) -> Result<()> {
    let ticket = &mut ctx.accounts.release_ticket;
    require!(!ticket.acknowledged, ErrorCode::AlreadyAcknowledged);
    ticket.acknowledged = true;
    ticket.acknowledged_slot = Clock::get()?.slot;

    let config = &mut ctx.accounts.config;
    config.released = config
        .released
        .checked_add(ticket.amount)
        .ok_or(ErrorCode::Overflow)?;
    emit!(ReleaseAcknowledged {
        config: config.key(),
        release_no: ticket.release_no,
        amount: ticket.amount,
    });
    Ok(())
}
