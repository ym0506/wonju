pub mod constants;
pub mod error;
pub mod events;
pub mod instructions;
pub mod state;

use anchor_lang::prelude::*;

pub use constants::*;
pub use instructions::*;
pub use state::*;

declare_id!("2X9Yysee1kuBvpnmq4QRE5fFiFpduHVxZoBpefRK6k6R");

#[program]
pub mod wonju {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>, registrar: Pubkey, cap: u64) -> Result<()> {
        crate::instructions::initialize::handle_initialize(ctx, registrar, cap)
    }

    pub fn mint_against_lock(
        ctx: Context<MintAgainstLock>,
        lock_id: [u8; 32],
        amount: u64,
        valid_until: i64,
    ) -> Result<()> {
        crate::instructions::mint_against_lock::handle_mint_against_lock(
            ctx,
            lock_id,
            amount,
            valid_until,
        )
    }

    pub fn burn_for_release(
        ctx: Context<BurnForRelease>,
        amount: u64,
        domestic_ref: [u8; 32],
    ) -> Result<()> {
        crate::instructions::burn_for_release::handle_burn_for_release(ctx, amount, domestic_ref)
    }

    pub fn ack_release(ctx: Context<AckRelease>) -> Result<()> {
        crate::instructions::ack_release::handle_ack_release(ctx)
    }

    pub fn set_paused(ctx: Context<AdminOnly>, paused: bool) -> Result<()> {
        crate::instructions::set_paused::handle_set_paused(ctx, paused)
    }

    pub fn set_cap(ctx: Context<AdminOnly>, cap: u64) -> Result<()> {
        crate::instructions::set_cap::handle_set_cap(ctx, cap)
    }

    pub fn set_holder_frozen(ctx: Context<SetHolderFrozen>, frozen: bool) -> Result<()> {
        crate::instructions::set_holder_frozen::handle_set_holder_frozen(ctx, frozen)
    }

    pub fn set_registrar(ctx: Context<AdminOnly>, registrar: Pubkey) -> Result<()> {
        crate::instructions::set_registrar::handle_set_registrar(ctx, registrar)
    }
}
