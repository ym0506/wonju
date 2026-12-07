use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token_2022::Token2022,
    token_interface::{self, Mint, MintTo, ThawAccount, TokenAccount},
};
use solana_instructions_sysvar::{load_current_index_checked, load_instruction_at_checked};

use crate::{
    constants::*,
    error::ErrorCode,
    events::LockMinted,
    state::{Config, HolderBlock, LockReceipt},
};

#[derive(Accounts)]
#[instruction(lock_id: [u8; 32])]
pub struct MintAgainstLock<'info> {
    // 제출은 누구나 할 수 있다. 발행을 허락하는 것은 제출자가 아니라 증명서다.
    #[account(mut)]
    pub submitter: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED, mint.key().as_ref()],
        bump = config.bump,
        has_one = mint
    )]
    pub config: Account<'info, Config>,
    #[account(mut)]
    pub mint: InterfaceAccount<'info, Mint>,
    // 입고 번호마다 영수증 계정이 하나다. 이미 채워진 영수증이면 아래 첫 줄에서 거래 전체가 실패한다.
    #[account(
        init_if_needed,
        payer = submitter,
        space = 8 + LockReceipt::INIT_SPACE,
        seeds = [LOCK_SEED, config.key().as_ref(), lock_id.as_ref()],
        bump
    )]
    pub lock_receipt: Account<'info, LockReceipt>,
    /// CHECK: 토큰을 받을 지갑. 증명서에 적힌 수령인과 같은지 아래에서 확인한다.
    pub recipient: UncheckedAccount<'info>,
    #[account(
        init_if_needed,
        payer = submitter,
        associated_token::mint = mint,
        associated_token::authority = recipient,
        associated_token::token_program = token_program
    )]
    pub recipient_token: InterfaceAccount<'info, TokenAccount>,
    /// CHECK: 관리자가 이 계좌를 일부러 묶었는지 적는 표식 자리. 없을 수도 있어 직접 읽는다.
    #[account(
        seeds = [BLOCK_SEED, config.key().as_ref(), recipient_token.key().as_ref()],
        bump
    )]
    pub holder_block: UncheckedAccount<'info>,
    /// CHECK: 주소를 instructions sysvar로 고정한다.
    #[account(address = solana_sdk_ids::sysvar::instructions::ID)]
    pub instructions: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token2022>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

pub fn handle_mint_against_lock(
    ctx: Context<MintAgainstLock>,
    lock_id: [u8; 32],
    amount: u64,
    valid_until: i64,
) -> Result<()> {
    // 0. 이 입고 번호로 이미 발행했는가. 새로 만든 영수증은 config 칸이 비어 있다.
    require_keys_eq!(
        ctx.accounts.lock_receipt.config,
        Pubkey::default(),
        ErrorCode::LockAlreadyMinted
    );

    let config_key = ctx.accounts.config.key();
    let config = &ctx.accounts.config;
    let clock = Clock::get()?;
    require!(!config.paused, ErrorCode::Paused);
    require!(amount > 0, ErrorCode::ZeroAmount);
    require!(clock.unix_timestamp <= valid_until, ErrorCode::AttestationExpired);
    require!(
        !holder_is_blocked(&ctx.accounts.holder_block.to_account_info())?,
        ErrorCode::HolderBlocked
    );

    // 1. 바로 앞 명령이 원주보관기관 키의 Ed25519 서명 확인이고 그 내용이 이 입고와 같은가
    let expected = attestation_message(
        &config_key,
        &lock_id,
        &ctx.accounts.recipient.key(),
        amount,
        valid_until,
    );
    verify_attestation(
        &ctx.accounts.instructions.to_account_info(),
        &config.registrar,
        &expected,
    )?;

    // 2. 이 발행 뒤에도 유통량이 발행 한도를 넘지 않는가
    let after = config
        .outstanding()?
        .checked_add(amount)
        .ok_or(ErrorCode::Overflow)?;
    require!(after <= config.cap, ErrorCode::CapExceeded);

    // 3. 발행. 서명자는 config PDA뿐이다.
    //    새 계좌는 동결 상태로 태어난다. 원주보관기관이 수령인으로 서명한 계좌이므로 여기서 푼다.
    let mint_key = ctx.accounts.mint.key();
    let seeds: &[&[u8]] = &[CONFIG_SEED, mint_key.as_ref(), &[config.bump]];
    if ctx.accounts.recipient_token.is_frozen() {
        token_interface::thaw_account(CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            ThawAccount {
                account: ctx.accounts.recipient_token.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
                authority: ctx.accounts.config.to_account_info(),
            },
            &[seeds],
        ))?;
    }
    token_interface::mint_to(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            MintTo {
                mint: ctx.accounts.mint.to_account_info(),
                to: ctx.accounts.recipient_token.to_account_info(),
                authority: ctx.accounts.config.to_account_info(),
            },
            &[seeds],
        ),
        amount,
    )?;

    // 4. 장부와 영수증
    let receipt = &mut ctx.accounts.lock_receipt;
    receipt.config = config_key;
    receipt.lock_id = lock_id;
    receipt.recipient = ctx.accounts.recipient.key();
    receipt.amount = amount;
    receipt.submitter = ctx.accounts.submitter.key();
    receipt.slot = clock.slot;
    receipt.unix_time = clock.unix_timestamp;
    receipt.bump = ctx.bumps.lock_receipt;

    let config = &mut ctx.accounts.config;
    config.minted = config.minted.checked_add(amount).ok_or(ErrorCode::Overflow)?;
    config.lock_count = config.lock_count.checked_add(1).ok_or(ErrorCode::Overflow)?;
    emit!(LockMinted {
        config: config_key,
        lock_id,
        recipient: ctx.accounts.recipient.key(),
        amount,
        outstanding: after,
    });
    Ok(())
}

/// 원주보관기관이 서명하는 글. 길이가 고정이라 칸이 밀려 다른 뜻으로 읽힐 일이 없다.
pub fn attestation_message(
    config: &Pubkey,
    lock_id: &[u8; 32],
    recipient: &Pubkey,
    amount: u64,
    valid_until: i64,
) -> [u8; ATTESTATION_LEN] {
    let mut m = [0u8; ATTESTATION_LEN];
    m[0..16].copy_from_slice(ATTESTATION_DOMAIN);
    m[16..48].copy_from_slice(config.as_ref());
    m[48..80].copy_from_slice(lock_id);
    m[80..112].copy_from_slice(recipient.as_ref());
    m[112..120].copy_from_slice(&amount.to_le_bytes());
    m[120..128].copy_from_slice(&valid_until.to_le_bytes());
    m
}

/// 이 명령 바로 앞에 Ed25519 서명 확인 명령이 있고, 서명자와 글이 기대한 것과 같은지 본다.
/// 서명 자체의 수학적 검증은 솔라나의 Ed25519 프로그램이 한다. 그 명령이 실패하면 거래 전체가 실패한다.
fn verify_attestation(
    instructions: &AccountInfo,
    registrar: &Pubkey,
    expected_message: &[u8],
) -> Result<()> {
    let current = load_current_index_checked(instructions)
        .map_err(|_| error!(ErrorCode::MissingAttestation))? as usize;
    require!(current > 0, ErrorCode::MissingAttestation);
    let ix = load_instruction_at_checked(current - 1, instructions)
        .map_err(|_| error!(ErrorCode::MissingAttestation))?;
    require_keys_eq!(
        ix.program_id,
        solana_sdk_ids::ed25519_program::ID,
        ErrorCode::MissingAttestation
    );
    require!(ix.accounts.is_empty(), ErrorCode::MalformedAttestation);

    // 머리 2바이트(서명 개수, 채움) + 위치표 14바이트
    let d = &ix.data;
    require!(d.len() >= 16, ErrorCode::MalformedAttestation);
    require!(d[0] == 1, ErrorCode::MalformedAttestation);
    let u16_at = |i: usize| u16::from_le_bytes([d[i], d[i + 1]]);
    let sig_offset = u16_at(2) as usize;
    let sig_ix = u16_at(4);
    let pk_offset = u16_at(6) as usize;
    let pk_ix = u16_at(8);
    let msg_offset = u16_at(10) as usize;
    let msg_size = u16_at(12) as usize;
    let msg_ix = u16_at(14);

    // 서명·공개키·글이 모두 이 Ed25519 명령 안에 들어 있어야 한다.
    // 다른 명령의 데이터를 가리키게 두면 확인한 글과 우리가 읽는 글이 달라질 수 있다.
    require!(
        sig_ix == u16::MAX && pk_ix == u16::MAX && msg_ix == u16::MAX,
        ErrorCode::MalformedAttestation
    );
    require!(
        sig_offset.checked_add(64).map_or(false, |e| e <= d.len())
            && pk_offset.checked_add(32).map_or(false, |e| e <= d.len())
            && msg_offset.checked_add(msg_size).map_or(false, |e| e <= d.len()),
        ErrorCode::MalformedAttestation
    );

    require!(
        &d[pk_offset..pk_offset + 32] == registrar.as_ref(),
        ErrorCode::WrongAttestationSigner
    );
    require!(
        &d[msg_offset..msg_offset + msg_size] == expected_message,
        ErrorCode::AttestationMismatch
    );
    Ok(())
}

/// 표식 계정이 이 프로그램 것이고 켜져 있으면 true. 계정이 아직 없으면 묶인 적이 없는 것이다.
fn holder_is_blocked(info: &AccountInfo) -> Result<bool> {
    if info.owner != &crate::ID {
        return Ok(false);
    }
    let data = info.try_borrow_data()?;
    let block = HolderBlock::try_deserialize(&mut &data[..])?;
    Ok(block.blocked)
}
