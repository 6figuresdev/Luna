#!/usr/bin/env bash
# Installs pinned dependencies and runs the test suite. Requires Foundry (https://getfoundry.sh).
set -euo pipefail
forge install OpenZeppelin/openzeppelin-contracts@v5.1.0 foundry-rs/forge-std@v1.10.0 --no-git 2>/dev/null \
  || forge install OpenZeppelin/openzeppelin-contracts@v5.1.0 foundry-rs/forge-std@v1.10.0
forge build
forge test
