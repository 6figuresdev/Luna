// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {LunaFactory} from "../src/LunaFactory.sol";

/// @notice Deploys LunaFactory (which deploys the LunaAgreement implementation) and allowlists USD₮ with a
///         small per-agreement cap, suitable for a first mainnet run with real but limited funds.
///
/// Required env:   PRIVATE_KEY, LUNA_FEE_RECIPIENT, LUNA_ARBITRATOR
/// Optional env:   LUNA_FEE_BPS (default 100 = 1%), LUNA_MAX_TOTAL (base units, default 25e6 = 25 USD₮ at
///                 6 decimals), LUNA_NEW_OWNER (starts a 2-step ownership transfer, e.g. to a multisig)
///
/// Confirm the token's decimals on-chain BEFORE choosing LUNA_MAX_TOTAL:
///   cast call 0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e "decimals()(uint8)" --rpc-url $CELO_RPC_URL
contract Deploy is Script {
    // USD₮ on Celo mainnet (from the hackathon token list)
    address constant USDT = 0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e;

    function run() external returns (LunaFactory factory) {
        require(block.chainid == 42220 || block.chainid == 31337, "Luna: unexpected chain");

        uint256 pk = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(pk);
        address feeRecipient = vm.envAddress("LUNA_FEE_RECIPIENT");
        address arbitrator = vm.envAddress("LUNA_ARBITRATOR");
        uint16 feeBps = uint16(vm.envOr("LUNA_FEE_BPS", uint256(100)));
        uint128 maxTotal = uint128(vm.envOr("LUNA_MAX_TOTAL", uint256(25e6)));
        address newOwner = vm.envOr("LUNA_NEW_OWNER", address(0));

        vm.startBroadcast(pk);
        factory = new LunaFactory(deployer, feeRecipient, feeBps, arbitrator);
        factory.setToken(USDT, true, maxTotal);
        if (newOwner != address(0) && newOwner != deployer) factory.transferOwnership(newOwner); // newOwner must accept
        vm.stopBroadcast();

        console2.log("LunaFactory:        ", address(factory));
        console2.log("Agreement impl:     ", factory.implementation());
        console2.log("Allowlisted token:  ", USDT);
        console2.log("Per-agreement cap:  ", uint256(maxTotal));
        console2.log("Fee bps:            ", uint256(feeBps));
    }
}
