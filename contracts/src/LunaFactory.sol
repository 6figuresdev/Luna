// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {LunaAgreement} from "./LunaAgreement.sol";

/// @title LunaFactory
/// @notice Creates Luna escrow agreements as minimal clones, and holds the protocol-level settings:
///         token allowlist (with per-agreement caps), protocol fee, default arbitrator and the pause switch.
/// @dev Pause only blocks creating and funding NEW agreements. Settlement, refunds and disputes on
///      funded agreements keep working while paused so funds can never be trapped.
contract LunaFactory is Ownable2Step, Pausable {
    uint16 public constant MAX_FEE_BPS = 300; // hard ceiling: 3%

    struct TokenConfig {
        bool allowed;
        uint128 maxTotal; // max total budget of a single agreement in this token (base units)
    }

    address public immutable implementation;

    uint16 public feeBps;
    address public feeRecipient;
    address public defaultArbitrator;

    mapping(address token => TokenConfig) public tokenConfig;
    mapping(address agreement => bool) public isAgreement;
    address[] private _agreements;

    event AgreementCreated(
        address indexed agreement,
        address indexed buyer,
        address indexed provider,
        address token,
        uint256 totalAmount,
        bytes32 termsHash
    );
    event TokenConfigured(address indexed token, bool allowed, uint128 maxTotal);
    event FeeConfigured(uint16 feeBps, address feeRecipient);
    event DefaultArbitratorChanged(address indexed arbitrator);

    error TokenNotAllowed();
    error OverCap();
    error FeeTooHigh();
    error ZeroAddress();

    constructor(address owner_, address feeRecipient_, uint16 feeBps_, address defaultArbitrator_) Ownable(owner_) {
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh();
        implementation = address(new LunaAgreement());
        feeBps = feeBps_;
        feeRecipient = feeRecipient_;
        defaultArbitrator = defaultArbitrator_;
        emit FeeConfigured(feeBps_, feeRecipient_);
        emit DefaultArbitratorChanged(defaultArbitrator_);
    }

    /*//////////////////////////////////////////////////////////////
                               CREATION
    //////////////////////////////////////////////////////////////*/

    /// @notice Create a new escrow agreement. The caller becomes the buyer.
    /// @dev Calldata may carry a trailing ERC-8021 attribution suffix; the ABI decoder ignores it.
    function createAgreement(LunaAgreement.Terms memory terms, LunaAgreement.MilestoneInput[] calldata milestones)
        external
        whenNotPaused
        returns (address agreement)
    {
        TokenConfig memory cfg = tokenConfig[terms.token];
        if (!cfg.allowed) revert TokenNotAllowed();
        if (terms.arbitrator == address(0)) terms.arbitrator = defaultArbitrator;

        agreement = Clones.clone(implementation);
        LunaAgreement(agreement).initialize(msg.sender, terms, milestones, feeBps);

        uint256 total = LunaAgreement(agreement).totalAmount();
        if (total > cfg.maxTotal) revert OverCap();

        isAgreement[agreement] = true;
        _agreements.push(agreement);
        emit AgreementCreated(agreement, msg.sender, terms.provider, terms.token, total, terms.termsHash);
    }

    function agreementsCount() external view returns (uint256) {
        return _agreements.length;
    }

    function agreementAt(uint256 i) external view returns (address) {
        return _agreements[i];
    }

    /*//////////////////////////////////////////////////////////////
                                ADMIN
    //////////////////////////////////////////////////////////////*/

    function setToken(address token, bool allowed, uint128 maxTotal) external onlyOwner {
        if (token == address(0)) revert ZeroAddress();
        tokenConfig[token] = TokenConfig({allowed: allowed, maxTotal: maxTotal});
        emit TokenConfigured(token, allowed, maxTotal);
    }

    /// @dev Changing the fee only affects agreements created afterwards (bps is snapshotted).
    function setFee(uint16 feeBps_, address feeRecipient_) external onlyOwner {
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh();
        feeBps = feeBps_;
        feeRecipient = feeRecipient_;
        emit FeeConfigured(feeBps_, feeRecipient_);
    }

    function setDefaultArbitrator(address arbitrator) external onlyOwner {
        defaultArbitrator = arbitrator;
        emit DefaultArbitratorChanged(arbitrator);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }
}
