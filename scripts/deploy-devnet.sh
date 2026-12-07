#!/bin/sh
# devnet에 프로그램을 올리고 첫 확인을 돌린다. 배포 지갑에 시험용 SOL이 1개쯤 있어야 한다.
set -e
cd "$(dirname "$0")/.."
solana balance .keys/deployer.json -u devnet
solana program deploy target/deploy/wonju.so --program-id .keys/program.json --keypair .keys/deployer.json -u devnet
CLUSTER=devnet node --no-deprecation scripts/first.mjs
