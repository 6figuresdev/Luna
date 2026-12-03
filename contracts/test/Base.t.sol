// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {LunaFactory} from "../src/LunaFactory.sol";
import {LunaAgreement} from "../src/LunaAgreement.sol";
import {MockUSD} from "./mocks/MockTokens.sol";

abstract contract Base is Test {
    LunaFactory factory;
    MockUSD usd;

    address owner = makeAddr("owner");
    address feeTo = makeAddr("feeTo");
    address arb = makeAddr("arbitrator");
    address buyer = makeAddr("buyer");
    address provider = makeAddr("provider");
    address payoutWallet = makeAddr("payoutWallet");
    address rando = makeAddr("rando");

    uint16 constant FEE_BPS = 100; // 1%
    uint128 constant M0 = 100e6;
    uint128 constant M1 = 200e6;
    uint128 constant M2 = 300e6;
    uint128 constant TOTAL = M0 + M1 + M2;

    function setUp() public virtual {
        usd = new MockUSD();
        factory = new LunaFactory(owner, feeTo, FEE_BPS, arb);
        vm.prank(owner);
        factory.setToken(address(usd), true, 10_000e6);
        usd.mint(buyer, 1_000_000e6);
        vm.warp(1_800_000_000);
    }

    function _terms(address token) internal view returns (LunaAgreement.Terms memory t) {
        t = LunaAgreement.Terms({
            provider: provider,
            payout: address(0),
            arbitrator: address(0), // => factory default
            token: token,
            acceptancePeriod: 1 days,
            arbitrationPeriod: 3 days,
            disputeDefaultProviderBps: 5000,
            termsHash: keccak256("luna-terms-v1")
        });
    }

    function _milestones() internal view returns (LunaAgreement.MilestoneInput[] memory ms) {
        ms = new LunaAgreement.MilestoneInput[](3);
        ms[0] = LunaAgreement.MilestoneInput(M0, uint64(block.timestamp + 1 days), keccak256("c0"));
        ms[1] = LunaAgreement.MilestoneInput(M1, uint64(block.timestamp + 2 days), keccak256("c1"));
        ms[2] = LunaAgreement.MilestoneInput(M2, uint64(block.timestamp + 3 days), keccak256("c2"));
    }

    function _create() internal returns (LunaAgreement a) {
        vm.prank(buyer);
        a = LunaAgreement(factory.createAgreement(_terms(address(usd)), _milestones()));
    }

    function _active() internal returns (LunaAgreement a) {
        a = _create();
        vm.prank(provider);
        a.accept();
        vm.startPrank(buyer);
        usd.approve(address(a), TOTAL);
        a.fund();
        vm.stopPrank();
    }

    function _submit(LunaAgreement a, uint256 i) internal {
        vm.prank(provider);
        a.submit(i, keccak256(abi.encode("evidence", i)), "ipfs://evidence");
    }

    function _fee(uint256 amt) internal pure returns (uint256) {
        return (amt * FEE_BPS) / 10_000;
    }
}
