// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Base} from "./Base.t.sol";
import {LunaAgreement} from "../src/LunaAgreement.sol";
import {LunaFactory} from "../src/LunaFactory.sol";
import {FeeOnTransferToken, ReentrantToken} from "./mocks/MockTokens.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

contract LunaAgreementTest is Base {
    /*//////////////////////////// lifecycle / happy path ////////////////////////////*/

    function test_createStoresTerms() public {
        LunaAgreement a = _create();
        assertEq(a.buyer(), buyer);
        assertEq(a.provider(), provider);
        assertEq(a.payout(), provider);
        assertEq(a.arbitrator(), arb); // default arbitrator applied
        assertEq(a.totalAmount(), TOTAL);
        assertEq(a.milestoneCount(), 3);
        assertEq(uint8(a.status()), uint8(LunaAgreement.Status.Proposed));
        assertEq(a.feeBps(), FEE_BPS);
        assertTrue(factory.isAgreement(address(a)));
    }

    function test_happyPath_fullRelease() public {
        LunaAgreement a = _active();
        assertEq(usd.balanceOf(address(a)), TOTAL);

        for (uint256 i; i < 3; ++i) {
            _submit(a, i);
            vm.prank(buyer);
            a.approve(i);
        }

        uint256 expectedFee = _fee(M0) + _fee(M1) + _fee(M2);
        assertEq(usd.balanceOf(provider), TOTAL - expectedFee);
        assertEq(usd.balanceOf(feeTo), expectedFee);
        assertEq(usd.balanceOf(address(a)), 0);
        assertEq(a.outstanding(), 0);
        assertEq(uint8(a.status()), uint8(LunaAgreement.Status.Completed));
    }

    function test_payoutAddressReceivesProceeds() public {
        LunaAgreement a = _active();
        vm.prank(provider);
        a.setPayout(payoutWallet);
        _submit(a, 0);
        vm.prank(buyer);
        a.approve(0);
        assertEq(usd.balanceOf(payoutWallet), M0 - _fee(M0));
        assertEq(usd.balanceOf(provider), 0);
    }

    function test_funding_requiresAcceptance() public {
        LunaAgreement a = _create();
        vm.startPrank(buyer);
        usd.approve(address(a), TOTAL);
        vm.expectRevert(LunaAgreement.BadStatus.selector);
        a.fund();
        vm.stopPrank();
    }

    function test_declineAndWithdrawBeforeFunding() public {
        LunaAgreement a = _create();
        vm.prank(provider);
        a.decline();
        assertEq(uint8(a.status()), uint8(LunaAgreement.Status.Cancelled));

        LunaAgreement b = _create();
        vm.prank(buyer);
        b.withdrawProposal();
        assertEq(uint8(b.status()), uint8(LunaAgreement.Status.Cancelled));
    }

    /*//////////////////////////// acceptance window ////////////////////////////*/

    function test_autoRelease_onlyAfterWindow() public {
        LunaAgreement a = _active();
        _submit(a, 0);

        vm.expectRevert(LunaAgreement.WindowOpen.selector);
        a.autoRelease(0);

        vm.warp(block.timestamp + 1 days + 1);
        vm.prank(rando);
        a.autoRelease(0);
        assertEq(usd.balanceOf(provider), M0 - _fee(M0));
    }

    function test_challenge_onlyInsideWindow() public {
        LunaAgreement a = _active();
        _submit(a, 0);
        vm.warp(block.timestamp + 1 days + 1);
        vm.prank(buyer);
        vm.expectRevert(LunaAgreement.WindowClosed.selector);
        a.challenge(0, keccak256("bad"), "ipfs://reason");
    }

    function test_submit_afterDeadlineReverts() public {
        LunaAgreement a = _active();
        vm.warp(block.timestamp + 1 days + 1);
        vm.prank(provider);
        vm.expectRevert(LunaAgreement.DeadlinePassed.selector);
        a.submit(0, keccak256("late"), "ipfs://late");
    }

    /*//////////////////////////// disputes ////////////////////////////*/

    function _disputed() internal returns (LunaAgreement a) {
        a = _active();
        _submit(a, 1);
        vm.prank(buyer);
        a.challenge(1, keccak256("incomplete"), "ipfs://reason");
    }

    function test_arbitrator_partialResolution() public {
        LunaAgreement a = _disputed();
        vm.prank(provider);
        a.respondDispute(1, keccak256("more evidence"), "ipfs://more");

        uint128 toProvider = 150e6; // 75% of 200
        uint256 buyerBefore = usd.balanceOf(buyer);
        vm.prank(arb);
        a.resolveDispute(1, toProvider);

        assertEq(usd.balanceOf(provider), toProvider - _fee(toProvider));
        assertEq(usd.balanceOf(feeTo), _fee(toProvider));
        assertEq(usd.balanceOf(buyer), buyerBefore + (M1 - toProvider));
    }

    function test_arbitrator_cannotExceedAmount() public {
        LunaAgreement a = _disputed();
        vm.prank(arb);
        vm.expectRevert(LunaAgreement.AmountTooHigh.selector);
        a.resolveDispute(1, M1 + 1);
    }

    function test_mutualSettlement() public {
        LunaAgreement a = _disputed();
        vm.prank(buyer);
        a.proposeSettlement(1, 120e6);

        // proposer cannot accept own proposal
        vm.prank(buyer);
        vm.expectRevert(LunaAgreement.NotParty.selector);
        a.acceptSettlement(1);

        vm.prank(provider);
        a.acceptSettlement(1);
        assertEq(usd.balanceOf(provider), 120e6 - _fee(120e6));
        assertEq(uint8(a.milestone(1).status), uint8(LunaAgreement.MStatus.Resolved));
    }

    function test_acceptSettlement_withoutProposalReverts() public {
        LunaAgreement a = _disputed();
        vm.prank(provider);
        vm.expectRevert(LunaAgreement.NoProposal.selector);
        a.acceptSettlement(1);
    }

    function test_silentArbitrator_defaultSplitApplies() public {
        LunaAgreement a = _disputed();
        vm.expectRevert(LunaAgreement.WindowOpen.selector);
        a.resolveExpired(1);

        vm.warp(block.timestamp + 3 days + 1);
        a.resolveExpired(1);
        // default 50/50
        assertEq(usd.balanceOf(provider), (M1 / 2) - _fee(M1 / 2));
    }

    /*//////////////////////////// refunds / cancellation ////////////////////////////*/

    function test_claimExpired_refundsBuyer() public {
        LunaAgreement a = _active();
        vm.expectRevert(LunaAgreement.DeadlineNotPassed.selector);
        a.claimExpired(0);

        uint256 before = usd.balanceOf(buyer);
        vm.warp(block.timestamp + 1 days + 1);
        a.claimExpired(0);
        assertEq(usd.balanceOf(buyer), before + M0);
        assertEq(a.outstanding(), M1 + M2);
    }

    function test_claimExpired_cannotTouchSubmittedWork() public {
        LunaAgreement a = _active();
        _submit(a, 0);
        vm.warp(block.timestamp + 1 days + 1);
        vm.expectRevert(LunaAgreement.BadMilestoneStatus.selector);
        a.claimExpired(0);
    }

    function test_providerCancel_refundsPendingOnly() public {
        LunaAgreement a = _active();
        _submit(a, 0); // submitted work stays in play
        uint256 before = usd.balanceOf(buyer);

        vm.prank(provider);
        a.cancelByProvider();
        assertEq(usd.balanceOf(buyer), before + M1 + M2);
        assertEq(a.outstanding(), M0);
        assertEq(uint8(a.status()), uint8(LunaAgreement.Status.Active)); // milestone 0 still open

        vm.prank(provider);
        vm.expectRevert(LunaAgreement.BadStatus.selector);
        a.submit(1, keccak256("x"), "x");

        vm.prank(buyer);
        a.approve(0);
        assertEq(uint8(a.status()), uint8(LunaAgreement.Status.Cancelled));
        assertEq(usd.balanceOf(address(a)), 0);
    }

    /*//////////////////////////// no double settlement ////////////////////////////*/

    function test_noDoubleSettlement() public {
        LunaAgreement a = _active();
        _submit(a, 0);
        vm.startPrank(buyer);
        a.approve(0);
        vm.expectRevert(LunaAgreement.BadMilestoneStatus.selector);
        a.approve(0);
        vm.stopPrank();

        vm.warp(block.timestamp + 10 days);
        vm.expectRevert(LunaAgreement.BadMilestoneStatus.selector);
        a.autoRelease(0);
        vm.expectRevert(LunaAgreement.BadMilestoneStatus.selector);
        a.claimExpired(0);
        vm.prank(arb);
        vm.expectRevert(LunaAgreement.BadMilestoneStatus.selector);
        a.resolveDispute(0, 1);
    }

    /*//////////////////////////// access control ////////////////////////////*/

    function test_accessControl() public {
        LunaAgreement a = _active();
        _submit(a, 0);

        vm.startPrank(rando);
        vm.expectRevert(LunaAgreement.NotBuyer.selector);
        a.approve(0);
        vm.expectRevert(LunaAgreement.NotBuyer.selector);
        a.challenge(0, bytes32(0), "");
        vm.expectRevert(LunaAgreement.NotProvider.selector);
        a.submit(1, keccak256("x"), "x");
        vm.expectRevert(LunaAgreement.NotProvider.selector);
        a.cancelByProvider();
        vm.expectRevert(LunaAgreement.NotArbitrator.selector);
        a.resolveDispute(0, 0);
        vm.expectRevert(LunaAgreement.NotParty.selector);
        a.proposeSettlement(0, 0);
        vm.stopPrank();

        // the buyer cannot submit, the provider cannot approve
        vm.prank(buyer);
        vm.expectRevert(LunaAgreement.NotProvider.selector);
        a.submit(1, keccak256("x"), "x");
        vm.prank(provider);
        vm.expectRevert(LunaAgreement.NotBuyer.selector);
        a.approve(0);
    }

    function test_cannotReinitialize() public {
        LunaAgreement a = _create();
        vm.expectRevert(LunaAgreement.AlreadyInitialized.selector);
        a.initialize(buyer, _terms(address(usd)), _milestones(), 0);

        LunaAgreement impl = LunaAgreement(factory.implementation());
        vm.expectRevert(LunaAgreement.AlreadyInitialized.selector);
        impl.initialize(buyer, _terms(address(usd)), _milestones(), 0);
    }

    function test_badMilestoneIndex() public {
        LunaAgreement a = _active();
        vm.prank(provider);
        vm.expectRevert(LunaAgreement.BadMilestone.selector);
        a.submit(3, keccak256("x"), "x");
    }

    /*//////////////////////////// malicious tokens ////////////////////////////*/

    function test_feeOnTransferTokenRejectedAtFunding() public {
        FeeOnTransferToken fot = new FeeOnTransferToken();
        vm.prank(owner);
        factory.setToken(address(fot), true, 10_000e6);
        fot.mint(buyer, 1_000e6);

        vm.prank(buyer);
        LunaAgreement a = LunaAgreement(factory.createAgreement(_terms(address(fot)), _milestones()));
        vm.prank(provider);
        a.accept();
        vm.startPrank(buyer);
        fot.approve(address(a), TOTAL);
        vm.expectRevert(LunaAgreement.UnexpectedBalance.selector);
        a.fund();
        vm.stopPrank();
    }

    function test_reentrancyDuringPayoutIsBlocked() public {
        ReentrantToken rt = new ReentrantToken();
        vm.prank(owner);
        factory.setToken(address(rt), true, 10_000e6);
        rt.mint(buyer, 1_000e6);

        vm.prank(buyer);
        LunaAgreement a = LunaAgreement(factory.createAgreement(_terms(address(rt)), _milestones()));
        vm.prank(provider);
        a.accept();
        vm.startPrank(buyer);
        rt.approve(address(a), TOTAL);
        a.fund();
        vm.stopPrank();

        _submit(a, 0);
        vm.warp(block.timestamp + 1 days + 1);

        // During the payout transfer the token tries to re-enter claimExpired on another path.
        rt.arm(address(a), abi.encodeCall(LunaAgreement.claimExpired, (1)));
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        a.autoRelease(0);

        // state is untouched after the revert
        assertEq(uint8(a.milestone(0).status), uint8(LunaAgreement.MStatus.Submitted));
        assertEq(a.outstanding(), TOTAL);
    }

    /*//////////////////////////// invalid terms ////////////////////////////*/

    function test_invalidTermsRejected() public {
        LunaAgreement.Terms memory t = _terms(address(usd));
        LunaAgreement.MilestoneInput[] memory ms = _milestones();

        t.provider = buyer; // buyer == provider
        vm.prank(buyer);
        vm.expectRevert(LunaAgreement.InvalidTerms.selector);
        factory.createAgreement(t, ms);

        t = _terms(address(usd));
        t.acceptancePeriod = 1; // below minimum
        vm.prank(buyer);
        vm.expectRevert(LunaAgreement.InvalidTerms.selector);
        factory.createAgreement(t, ms);

        t = _terms(address(usd));
        ms[0].deadline = uint64(block.timestamp); // not in the future
        vm.prank(buyer);
        vm.expectRevert(LunaAgreement.InvalidTerms.selector);
        factory.createAgreement(t, ms);

        ms = new LunaAgreement.MilestoneInput[](0);
        vm.prank(buyer);
        vm.expectRevert(LunaAgreement.InvalidTerms.selector);
        factory.createAgreement(_terms(address(usd)), ms);
    }

    /*//////////////////////////// attribution suffix ////////////////////////////*/

    /// @dev Trailing bytes (an ERC-8021 attribution suffix) must not break calls through the factory or a clone.
    function test_trailingAttributionSuffixIsIgnored() public {
        bytes memory suffix = hex"636f5f6c756e6100000000000000000021212121212121212121212121212121";

        bytes memory createCall = abi.encodeCall(LunaFactory.createAgreement, (_terms(address(usd)), _milestones()));
        vm.prank(buyer);
        (bool ok, bytes memory ret) = address(factory).call(bytes.concat(createCall, suffix));
        assertTrue(ok);
        LunaAgreement a = LunaAgreement(abi.decode(ret, (address)));

        vm.prank(provider);
        (ok,) = address(a).call(bytes.concat(abi.encodeCall(LunaAgreement.accept, ()), suffix));
        assertTrue(ok);
        assertEq(uint8(a.status()), uint8(LunaAgreement.Status.Accepted));

        vm.startPrank(buyer);
        usd.approve(address(a), TOTAL);
        (ok,) = address(a).call(bytes.concat(abi.encodeCall(LunaAgreement.fund, ()), suffix));
        assertTrue(ok);
        vm.stopPrank();
        assertEq(a.outstanding(), TOTAL);
    }

    /*//////////////////////////// fuzz ////////////////////////////*/

    /// @dev Money conservation on any dispute split: net + fee + buyer refund == milestone amount.
    function testFuzz_splitConservesFunds(uint128 amount, uint128 providerShare) public {
        amount = uint128(bound(amount, 1, 5_000e6));
        providerShare = uint128(bound(providerShare, 0, amount));

        LunaAgreement.MilestoneInput[] memory ms = new LunaAgreement.MilestoneInput[](1);
        ms[0] = LunaAgreement.MilestoneInput(amount, uint64(block.timestamp + 1 days), keccak256("c"));
        vm.prank(buyer);
        LunaAgreement a = LunaAgreement(factory.createAgreement(_terms(address(usd)), ms));
        vm.prank(provider);
        a.accept();
        vm.startPrank(buyer);
        usd.approve(address(a), amount);
        a.fund();
        vm.stopPrank();

        _submit(a, 0);
        vm.prank(buyer);
        a.challenge(0, keccak256("r"), "r");

        uint256 buyerBefore = usd.balanceOf(buyer);
        vm.prank(arb);
        a.resolveDispute(0, providerShare);

        uint256 fee = _fee(providerShare);
        assertEq(usd.balanceOf(provider), providerShare - fee);
        assertEq(usd.balanceOf(feeTo), fee);
        assertEq(usd.balanceOf(buyer) - buyerBefore, amount - providerShare);
        assertEq(usd.balanceOf(address(a)), 0);
        assertEq(a.outstanding(), 0);
    }

    /// @dev A silent buyer can never stop the provider from being paid once the window has elapsed.
    function testFuzz_autoReleaseAlwaysPays(uint64 elapsed) public {
        elapsed = uint64(bound(elapsed, 1 days + 1, 60 days));
        LunaAgreement a = _active();
        _submit(a, 0);
        vm.warp(block.timestamp + elapsed);
        a.autoRelease(0);
        assertEq(usd.balanceOf(provider), M0 - _fee(M0));
    }
}
