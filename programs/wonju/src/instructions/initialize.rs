use anchor_lang::{
    prelude::*,
    system_program::{create_account, CreateAccount},
};
use anchor_spl::{
    token_2022::{
        initialize_mint2,
        spl_token_2022::{
            extension::ExtensionType,
            state::{AccountState, Mint as MintState},
        },
        InitializeMint2, Token2022,
    },
    token_2022_extensions::default_account_state::{
        default_account_state_initialize, DefaultAccountStateInitialize,
    },
};

use crate::{constants::*, state::Config};

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        init,
        payer = admin,
        space = 8 + Config::INIT_SPACE,
        seeds = [CONFIG_SEED, mint.key().as_ref()],
        bump
    )]
    pub config: Account<'info, Config>,
    // 새 민트. 계좌 기본 상태(동결)를 붙여야 해서 아래에서 직접 만든다.
    #[account(mut)]
    pub mint: Signer<'info>,
    pub token_program: Program<'info, Token2022>,
    pub system_program: Program<'info, System>,
}

pub fn handle_initialize(ctx: Context<Initialize>, registrar: Pubkey, cap: u64) -> Result<()> {
    // 1. 민트 계정 자리. 새 토큰 계좌는 모두 동결 상태로 태어난다(DefaultAccountState = Frozen).
    let space =
        ExtensionType::try_calculate_account_len::<MintState>(&[ExtensionType::DefaultAccountState])?;
    create_account(
        CpiContext::new(
            ctx.accounts.system_program.key(),
            CreateAccount {
                from: ctx.accounts.admin.to_account_info(),
                to: ctx.accounts.mint.to_account_info(),
            },
        ),
        Rent::get()?.minimum_balance(space),
        space as u64,
        &ctx.accounts.token_program.key(),
    )?;
    default_account_state_initialize(
        CpiContext::new(
            ctx.accounts.token_program.key(),
            DefaultAccountStateInitialize {
                token_program_id: ctx.accounts.token_program.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
            },
        ),
        &AccountState::Frozen,
    )?;

    // 2. 발행 권한과 동결 권한을 처음부터 config(PDA)에 준다. 사람 키는 이 권한을 가진 적이 없다.
    let config_key = ctx.accounts.config.key();
    initialize_mint2(
        CpiContext::new(
            ctx.accounts.token_program.key(),
            InitializeMint2 { mint: ctx.accounts.mint.to_account_info() },
        ),
        0,
        &config_key,
        Some(&config_key),
    )?;

    let config = &mut ctx.accounts.config;
    config.admin = ctx.accounts.admin.key();
    config.registrar = registrar;
    config.mint = ctx.accounts.mint.key();
    config.cap = cap;
    config.minted = 0;
    config.burned = 0;
    config.released = 0;
    config.lock_count = 0;
    config.release_count = 0;
    config.paused = false;
    config.bump = ctx.bumps.config;
    Ok(())
}
