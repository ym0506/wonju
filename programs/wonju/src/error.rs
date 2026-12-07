use anchor_lang::prelude::*;

#[error_code]
pub enum ErrorCode {
    #[msg("Only the admin can do this")]
    NotAdmin,
    #[msg("Only the registrar can do this")]
    NotRegistrar,
    #[msg("Issuance is paused")]
    Paused,
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("The instruction before this one must be an Ed25519 signature check")]
    MissingAttestation,
    #[msg("The Ed25519 instruction has an unexpected layout")]
    MalformedAttestation,
    #[msg("The attestation was not signed by the registrar")]
    WrongAttestationSigner,
    #[msg("The attestation does not match this deposit, recipient or amount")]
    AttestationMismatch,
    #[msg("Minting this amount would exceed the issuance cap")]
    CapExceeded,
    #[msg("This release ticket was already acknowledged")]
    AlreadyAcknowledged,
    #[msg("New cap is below the amount currently outstanding")]
    CapBelowOutstanding,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("Pause issuance before changing the registrar")]
    NotPaused,
    #[msg("This deposit was already minted")]
    LockAlreadyMinted,
    #[msg("The attestation has expired")]
    AttestationExpired,
    #[msg("The admin has blocked this holder account")]
    HolderBlocked,
}
