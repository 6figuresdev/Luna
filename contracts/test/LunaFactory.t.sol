// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Base} from "./Base.t.sol";
import {LunaAgreement} from "../src/LunaAgreement.sol";
import {LunaFactory} from "../src/LunaFactory.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {MockUSD} from "./mocks/MockTokens.sol";

contract LunaFactoryTest is Base {
    function test_tokenNotAllowedReverts() public {
        MockUSD other = new MockUSD();
        vm.prank(buyer);
        vm.expectRevert(LunaFactory.TokenNotAllowed.selector);
        factory.createAgreement(_terms(address(other)), _milestones());
    }

    function test_overCapReverts() public {
        vm.prank(owner);
        factory.setToken(address(usd), true, TOTAL - 1);
        vm.prank(buyer);
        vm.expectRevert(LunaFactory.OverCap.selector);
        factory.createAgreement(_terms(address(usd)), _milestones());
    }

    function test_onlyOwnerAdmin() public {
        vm.startPrank(rando);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, rando));
        factory.setToken(address(usd), true, 1);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, rando));
        factory.pause();
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, rando));
        factory.setFee(1, rando);
        vm.stopPrank();
    }

    function test_feeCeiling() public {
        vm.prank(owner);
        vm.expectRevert(LunaFactory.FeeTooHigh.selector);
        factory.setFee(301, feeTo);
    }

    function test_feeChangeDoesNotAffectExistingAgreements() public {
        LunaAgreement a = _active();
        vm.prank(owner);
        factory.setFee(300, feeTo);

        _submit(a, 0);
        vm.prank(buyer);
        a.approve(0);
        assertEq(usd.balanceOf(feeTo), _fee(M0)); // still 1%, snapshotted at creation
    }

    function test_pauseBlocksNewButNeverTrapsFunds() public {
        LunaAgreement funded = _active();
        _submit(funded, 0);
        LunaAgreement pending = _create();
        vm.prank(provider);
        pending.accept();

        vm.prank(owner);
        factory.pause();

        // new agreements and new funding are blocked
        vm.prank(buyer);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        factory.createAgreement(_terms(address(usd)), _milestones());
        vm.startPrank(buyer);
        usd.approve(address(pending), TOTAL);
        vm.expectRevert(LunaAgreement.Paused.selector);
        pending.fund();
        vm.stopPrank();

        // but already-funded agreements settle and refund normally
        vm.prank(buyer);
        funded.approve(0);
        assertEq(usd.balanceOf(provider), M0 - _fee(M0));

        vm.warp(block.timestamp + 2 days + 1);
        funded.claimExpired(1);
        assertEq(funded.outstanding(), M2);
    }

    function test_noFeeWhenRecipientUnset() public {
        vm.prank(owner);
        factory.setFee(100, address(0));
        LunaAgreement a = _active();
        _submit(a, 0);
        vm.prank(buyer);
        a.approve(0);
        assertEq(usd.balanceOf(provider), M0);
    }
}
