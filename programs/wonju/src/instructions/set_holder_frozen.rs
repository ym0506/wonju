use anchor_lang::prelude::*;
use anchor_spl::{
    token_2022::Token2022,
    token_interface::{self, FreezeAccount, Mint, ThawAccount, TokenAccount},
};

use crate::{
    constants::*,
    error::ErrorCode,
    events::HolderFrozenSet,
    state::{Config, HolderBlock},
};

#[derive(Accounts)]
pub struct SetHolderFrozen<'info> {
    // 표식 계정의 임대료도 관리자가 낸다.
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED, mint.key().as_ref()],
        bump = config.bump,
        has_one = mint,
        has_one = admin @ ErrorCode::NotAdmin
    )]
    pub config: Account<'info, Config>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(
        mut,
        token::mint = mint,
        token::token_program = token_program
    )]
    pub holder_token: InterfaceAccount<'info, TokenAccount>,
    #[account(
        init_if_needed,
        payer = admin,
        space = 8 + HolderBlock::INIT_SPACE,
        seeds = [BLOCK_SEED, config.key().as_ref(), holder_token.key().as_ref()],
        bump
    )]
    pub holder_block: Account<'info, HolderBlock>,
    pub token_program: Program<'info, Token2022>,
    pub system_program: Program<'info, System>,
}

/// 관리자(역외 발행 주체)가 보유자 계좌를 풀거나 묶는다. DR에서 보유자 관리는 예탁기관 일이라 이쪽에 뒀다.
/// 새 계좌는 묶인 채로 태어나므로 풀어 준 계좌끼리만 토큰이 오갈 수 있다.
pub fn handle_set_holder_frozen(ctx: Context<SetHolderFrozen>, frozen: bool) -> Result<()> {
    let mint_key = ctx.accounts.mint.key();
    let seeds: &[&[u8]] = &[CONFIG_SEED, mint_key.as_ref(), &[ctx.accounts.config.bump]];
    let now_frozen = ctx.accounts.holder_token.is_frozen();
    if frozen && !now_frozen {
        token_interface::freeze_account(CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            FreezeAccount {
                account: ctx.accounts.holder_token.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
                authority: ctx.accounts.config.to_account_info(),
            },
            &[seeds],
        ))?;
    } else if !frozen && now_frozen {
        token_interface::thaw_account(CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            ThawAccount {
                account: ctx.accounts.holder_token.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
                authority: ctx.accounts.config.to_account_info(),
            },
            &[seeds],
        ))?;
    }
    // 일부러 묶은 계좌라는 표식. 발행 명령은 이 표식이 켜진 계좌를 풀지 않는다.
    ctx.accounts.holder_block.blocked = frozen;
    ctx.accounts.holder_block.bump = ctx.bumps.holder_block;
    emit!(HolderFrozenSet {
        config: ctx.accounts.config.key(),
        token_account: ctx.accounts.holder_token.key(),
        frozen,
    });
    Ok(())
}
