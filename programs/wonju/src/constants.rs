use anchor_lang::prelude::*;

#[constant]
pub const CONFIG_SEED: &[u8] = b"config";

#[constant]
pub const LOCK_SEED: &[u8] = b"lock";

#[constant]
pub const RELEASE_SEED: &[u8] = b"release";

#[constant]
pub const BLOCK_SEED: &[u8] = b"block";

/// 입고 확인 서명 맨 앞에 붙는 꼬리표. 다른 용도로 한 서명을 여기에 끼워 넣지 못하게 한다.
pub const ATTESTATION_DOMAIN: &[u8; 16] = b"WONJU_LOCK_V2\0\0\0";

/// 꼬리표 16 + config 32 + lock_id 32 + recipient 32 + amount 8 + valid_until 8
pub const ATTESTATION_LEN: usize = 16 + 32 + 32 + 32 + 8 + 8;
