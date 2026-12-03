// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @dev Stand-in for a Textile reactor, used only to rehearse examples/payout.ts locally.
contract MockSwap {
    IERC20 public immutable sell;
    IERC20 public immutable buy;

    constructor(IERC20 sell_, IERC20 buy_) {
        sell = sell_;
        buy = buy_;
    }

    function swap(uint256 sellAmount, uint256 buyAmount) external {
        require(sell.transferFrom(msg.sender, address(this), sellAmount), "pull");
        require(buy.transfer(msg.sender, buyAmount), "push");
    }
}
