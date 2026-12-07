use anchor_lang::prelude::*;
use anchor_spl::{
    token_2022::Token2022,
    token_interface::{self, Burn, Mint, TokenAccount},
};

use crate::{
    constants::*,
    error::ErrorCode,
    events::ReleaseRequested,
    state::{Config, ReleaseTicket},
};

#[derive(Accounts)]
pub struct BurnForRelease<'info> {
    #[account(mut)]
    pub holder: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED, mint.key().as_ref()],
        bump = config.bump,
        has_one = mint
    )]
    pub config: Account<'info, Config>,
    #[account(mut)]
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(
        mut,
        token::mint = mint,
        token::authority = holder,
        token::token_program = token_program
    )]
    pub holder_token: InterfaceAccount<'info, TokenAccount>,
    #[account(
        init,
        payer = holder,
        space = 8 + ReleaseTicket::INIT_SPACE,
        seeds = [RELEASE_SEED, config.key().as_ref(), &config.release_count.to_le_bytes()],
        bump
    )]
    pub release_ticket: Account<'info, ReleaseTicket>,
    pub token_program: Program<'info, Token2022>,
    pub system_program: Program<'info, System>,
}

pub fn handle_burn_for_release(
    ctx: Context<BurnForRelease>,
    amount: u64,
    domestic_ref: [u8; 32],
) -> Result<()> {
    require!(amount > 0, ErrorCode::ZeroAmount);

    // 소각이 먼저다. 국내 쪽은 이 소각이 확정된 것을 본 뒤에만 원주를 내준다.
    token_interface::burn(
        CpiContext::new(
            ctx.accounts.token_program.key(),
            Burn {
                mint: ctx.accounts.mint.to_account_info(),
                from: ctx.accounts.holder_token.to_account_info(),
                authority: ctx.accounts.holder.to_account_info(),
            },
        ),
        amount,
    )?;

    let config_key = ctx.accounts.config.key();
    let release_no = ctx.accounts.config.release_count;
    let ticket = &mut ctx.accounts.release_ticket;
    ticket.config = config_key;
    ticket.release_no = release_no;
    ticket.holder = ctx.accounts.holder.key();
    ticket.amount = amount;
    ticket.domestic_ref = domestic_ref;
    ticket.burned_slot = Clock::get()?.slot;
    ticket.acknowledged = false;
    ticket.acknowledged_slot = 0;
    ticket.bump = ctx.bumps.release_ticket;

    let config = &mut ctx.accounts.config;
    config.burned = config.burned.checked_add(amount).ok_or(ErrorCode::Overflow)?;
    config.release_count = config
        .release_count
        .checked_add(1)
        .ok_or(ErrorCode::Overflow)?;
    emit!(ReleaseRequested {
        config: config_key,
        release_no,
        holder: ctx.accounts.holder.key(),
        amount,
    });
    Ok(())
}
