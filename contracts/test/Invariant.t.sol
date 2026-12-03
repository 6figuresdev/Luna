// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test, console2} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {Base} from "./Base.t.sol";
import {LunaAgreement} from "../src/LunaAgreement.sol";
import {MockUSD} from "./mocks/MockTokens.sol";

/// @dev Drives a funded agreement through random action sequences. Actions pick a milestone that is in the
///      right state when one exists, so far more calls land than with blind fuzzing, and wrong-role /
///      wrong-time calls are still mixed in via the role and warp actions.
contract Handler is Test {
    LunaAgreement public a;
    address buyer;
    address provider;
    address arb;

    mapping(bytes32 => uint256) public ok;

    constructor(LunaAgreement a_, address buyer_, address provider_, address arb_) {
        a = a_;
        buyer = buyer_;
        provider = provider_;
        arb = arb_;
    }

    function _pick(uint256 seed, LunaAgreement.MStatus want) internal view returns (bool found, uint256 idx) {
        for (uint256 k; k < 3; ++k) {
            uint256 i = (seed + k) % 3;
            if (a.milestone(i).status == want) return (true, i);
        }
    }

    function submit(uint256 seed) external {
        (bool f, uint256 i) = _pick(seed, LunaAgreement.MStatus.Pending);
        if (!f) return;
        vm.prank(provider);
        try a.submit(i, keccak256(abi.encode(seed)), "ipfs://e") {
            ok["submit"]++;
        } catch {}
    }

    function approve(uint256 seed) external {
        (bool f, uint256 i) = _pick(seed, LunaAgreement.MStatus.Submitted);
        if (!f) return;
        vm.prank(buyer);
        try a.approve(i) {
            ok["approve"]++;
        } catch {}
    }

    function challenge(uint256 seed) external {
        (bool f, uint256 i) = _pick(seed, LunaAgreement.MStatus.Submitted);
        if (!f) return;
        vm.prank(buyer);
        try a.challenge(i, keccak256("r"), "r") {
            ok["challenge"]++;
        } catch {}
    }

    function propose(uint256 seed, uint128 amt, bool byBuyer) external {
        (bool f, uint256 i) = _pick(seed, LunaAgreement.MStatus.Disputed);
        if (!f) return;
        amt = uint128(bound(amt, 0, a.milestone(i).amount));
        vm.prank(byBuyer ? buyer : provider);
        try a.proposeSettlement(i, amt) {
            ok["propose"]++;
        } catch {}
    }

    function acceptSettlement(uint256 seed, bool byBuyer) external {
        (bool f, uint256 i) = _pick(seed, LunaAgreement.MStatus.Disputed);
        if (!f) return;
        vm.prank(byBuyer ? buyer : provider);
        try a.acceptSettlement(i) {
            ok["acceptSettlement"]++;
        } catch {}
    }

    function resolve(uint256 seed, uint128 amt) external {
        (bool f, uint256 i) = _pick(seed, LunaAgreement.MStatus.Disputed);
        if (!f) return;
        amt = uint128(bound(amt, 0, a.milestone(i).amount));
        vm.prank(arb);
        try a.resolveDispute(i, amt) {
            ok["resolve"]++;
        } catch {}
    }

    function resolveExpired(uint256 seed) external {
        (bool f, uint256 i) = _pick(seed, LunaAgreement.MStatus.Disputed);
        if (!f) return;
        try a.resolveExpired(i) {
            ok["resolveExpired"]++;
        } catch {}
    }

    function autoRelease(uint256 seed) external {
        (bool f, uint256 i) = _pick(seed, LunaAgreement.MStatus.Submitted);
        if (!f) return;
        try a.autoRelease(i) {
            ok["autoRelease"]++;
        } catch {}
    }

    function claimExpired(uint256 seed) external {
        (bool f, uint256 i) = _pick(seed, LunaAgreement.MStatus.Pending);
        if (!f) return;
        try a.claimExpired(i) {
            ok["claimExpired"]++;
        } catch {}
    }

    function cancelByProvider() external {
        vm.prank(provider);
        try a.cancelByProvider() {
            ok["cancelByProvider"]++;
        } catch {}
    }

    /// @dev hostile calls: wrong caller must never succeed
    function hostile(uint256 seed, address who) external {
        vm.assume(who != buyer && who != provider && who != arb);
        vm.startPrank(who);
        try a.approve(seed % 3) {
            revert("stranger approved");
        } catch {}
        try a.resolveDispute(seed % 3, 1) {
            revert("stranger resolved");
        } catch {}
        try a.cancelByProvider() {
            revert("stranger cancelled");
        } catch {}
        vm.stopPrank();
    }

    function warp(uint32 secs) external {
        vm.warp(block.timestamp + (secs % 2 days));
    }
}

contract InvariantTest is StdInvariant, Base {
    LunaAgreement a;
    Handler handler;
    uint256 buyerAfterFunding;

    function setUp() public override {
        super.setUp();
        a = _active();
        buyerAfterFunding = usd.balanceOf(buyer);
        handler = new Handler(a, buyer, provider, arb);
        targetContract(address(handler));
    }

    function afterInvariant() public view {
        console2.log("submit", handler.ok("submit"));
        console2.log("approve", handler.ok("approve"));
        console2.log("challenge", handler.ok("challenge"));
        console2.log("propose", handler.ok("propose"));
        console2.log("acceptSettlement", handler.ok("acceptSettlement"));
        console2.log("resolve", handler.ok("resolve"));
        console2.log("resolveExpired", handler.ok("resolveExpired"));
        console2.log("autoRelease", handler.ok("autoRelease"));
        console2.log("claimExpired", handler.ok("claimExpired"));
        console2.log("cancelByProvider", handler.ok("cancelByProvider"));
    }

    /// escrow token balance always equals tracked outstanding funds
    function invariant_balanceEqualsOutstanding() public view {
        assertEq(usd.balanceOf(address(a)), a.outstanding());
    }

    /// outstanding == sum of milestones that have not reached a terminal status
    function invariant_outstandingMatchesOpenMilestones() public view {
        uint256 open;
        uint256 openCount;
        LunaAgreement.Milestone[] memory ms = a.milestones();
        for (uint256 i; i < ms.length; ++i) {
            LunaAgreement.MStatus s = ms[i].status;
            if (s == LunaAgreement.MStatus.Pending || s == LunaAgreement.MStatus.Submitted || s == LunaAgreement.MStatus.Disputed) {
                open += ms[i].amount;
                openCount++;
            }
        }
        assertEq(a.outstanding(), open);
        assertEq(a.openMilestones(), openCount);
    }

    /// nothing is created or destroyed: provider + fee + buyer refunds + still-escrowed == original deposit
    function invariant_conservationOfFunds() public view {
        uint256 paidOut = usd.balanceOf(provider) + usd.balanceOf(feeTo) + (usd.balanceOf(buyer) - buyerAfterFunding);
        assertEq(paidOut + a.outstanding(), TOTAL);
    }

    /// fee never exceeds the configured rate of what the provider side received
    function invariant_feeBounded() public view {
        uint256 providerSide = usd.balanceOf(provider) + usd.balanceOf(feeTo);
        assertLe(usd.balanceOf(feeTo), (providerSide * FEE_BPS) / 10_000 + 3); // rounding slack: 3 milestones
    }

    /// a closed agreement holds nothing
    function invariant_closedHoldsNothing() public view {
        LunaAgreement.Status s = a.status();
        if (s == LunaAgreement.Status.Completed || s == LunaAgreement.Status.Cancelled) {
            assertEq(a.outstanding(), 0);
            assertEq(usd.balanceOf(address(a)), 0);
        }
    }
}
