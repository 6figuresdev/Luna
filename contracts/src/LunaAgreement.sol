// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

interface ILunaFactory {
    function paused() external view returns (bool);
    function feeRecipient() external view returns (address);
}

/// @title LunaAgreement
/// @notice One escrowed commercial engagement between a buyer and a provider (human or AI agent).
/// @dev Deployed as an EIP-1167 clone by LunaFactory.
///
/// Design rules:
///  - AI recommends, evidence supports, this contract enforces. No off-chain actor can move funds
///    except through the role-gated state transitions below.
///  - Terms are IMMUTABLE once funded (amendments are a roadmap item); nobody can change scope or
///    budget unilaterally.
///  - Pause (on the factory) only blocks NEW funding. It can never trap funds already escrowed.
///  - Every milestone settles exactly once (terminal status checked before any transfer).
contract LunaAgreement is ReentrancyGuard {
    using SafeERC20 for IERC20;

    /*//////////////////////////////////////////////////////////////
                                 TYPES
    //////////////////////////////////////////////////////////////*/

    enum Status {
        None,
        Proposed, // buyer created, waiting for provider
        Accepted, // provider accepted, waiting for buyer funding
        Active, // funded, work in progress
        Completed, // every milestone settled
        Cancelled // provider cancelled or declined / buyer withdrew before funding
    }

    enum MStatus {
        Pending,
        Submitted,
        Released, // paid in full to provider (approved or auto-released)
        Disputed,
        Refunded, // returned to buyer (expiry or provider cancel)
        Resolved // settled after dispute (arbitrator, mutual or default)
    }

    struct MilestoneInput {
        uint128 amount;
        uint64 deadline;
        bytes32 criteriaHash; // hash of the off-chain acceptance criteria / evidence requirements
    }

    struct Terms {
        address provider;
        address payout; // where provider proceeds go (address(0) => provider)
        address arbitrator; // address(0) => factory default
        address token;
        uint32 acceptancePeriod; // buyer review window after a submission
        uint32 arbitrationPeriod; // time the arbitrator has before the default outcome applies
        uint16 disputeDefaultProviderBps; // provider share if the arbitrator never rules
        bytes32 termsHash; // hash of the full off-chain agreement document (scope, SLAs, etc.)
    }

    struct Milestone {
        uint128 amount;
        uint64 deadline;
        bytes32 criteriaHash;
        bytes32 evidenceHash;
        uint64 submittedAt;
        uint64 disputedAt;
        MStatus status;
    }

    struct SettlementProposal {
        address proposer;
        uint128 providerAmount;
    }

    /*//////////////////////////////////////////////////////////////
                               CONSTANTS
    //////////////////////////////////////////////////////////////*/

    uint8 public constant AGREEMENT_VERSION = 1;
    uint256 public constant MAX_MILESTONES = 20;
    uint32 public constant MIN_PERIOD = 5 minutes;
    uint32 public constant MAX_PERIOD = 90 days;
    uint16 internal constant BPS = 10_000;

    /*//////////////////////////////////////////////////////////////
                                STORAGE
    //////////////////////////////////////////////////////////////*/

    ILunaFactory public factory;
    IERC20 public token;
    address public buyer;
    address public provider;
    address public payout;
    address public arbitrator;

    uint32 public acceptancePeriod;
    uint32 public arbitrationPeriod;
    uint16 public disputeDefaultProviderBps;
    uint16 public feeBps; // snapshotted from factory at creation
    bytes32 public termsHash;

    Status public status;
    bool public cancelledByProvider;
    uint128 public totalAmount;
    uint128 public outstanding; // escrowed funds not yet settled; must equal token balance
    uint8 public openMilestones;

    Milestone[] internal _milestones;
    mapping(uint256 => SettlementProposal) public settlementProposals;

    bool private _initialized;

    /*//////////////////////////////////////////////////////////////
                                 EVENTS
    //////////////////////////////////////////////////////////////*/

    event Accepted(address indexed provider);
    event Declined(address indexed provider);
    event ProposalWithdrawn(address indexed buyer);
    event Funded(address indexed buyer, uint256 amount);
    event PayoutChanged(address indexed payout);
    event MilestoneSubmitted(uint256 indexed index, bytes32 evidenceHash, string evidenceURI);
    event MilestoneChallenged(uint256 indexed index, bytes32 reasonHash, string reasonURI);
    event DisputeResponse(uint256 indexed index, bytes32 evidenceHash, string evidenceURI);
    event SettlementProposed(uint256 indexed index, address indexed proposer, uint256 providerAmount);
    event MilestoneSettled(
        uint256 indexed index, MStatus outcome, uint256 providerNet, uint256 fee, uint256 buyerRefund
    );
    event ProviderCancelled(uint256 refunded);
    event AgreementClosed(Status finalStatus);

    /*//////////////////////////////////////////////////////////////
                                 ERRORS
    //////////////////////////////////////////////////////////////*/

    error AlreadyInitialized();
    error NotBuyer();
    error NotProvider();
    error NotArbitrator();
    error NotParty();
    error BadStatus();
    error BadMilestone();
    error BadMilestoneStatus();
    error InvalidTerms();
    error DeadlinePassed();
    error DeadlineNotPassed();
    error WindowOpen();
    error WindowClosed();
    error Paused();
    error AmountTooHigh();
    error UnexpectedBalance();
    error NoProposal();

    /*//////////////////////////////////////////////////////////////
                              INITIALISATION
    //////////////////////////////////////////////////////////////*/

    constructor() {
        _initialized = true; // lock the implementation contract itself
    }

    /// @dev Called exactly once by the factory right after cloning.
    function initialize(address buyer_, Terms memory t, MilestoneInput[] memory ms, uint16 feeBps_) external {
        if (_initialized) revert AlreadyInitialized();
        _initialized = true;

        if (
            t.provider == address(0) || t.provider == buyer_ || t.arbitrator == address(0) || t.arbitrator == buyer_
                || t.arbitrator == t.provider || t.token == address(0) || buyer_ == address(0)
        ) revert InvalidTerms();
        if (t.acceptancePeriod < MIN_PERIOD || t.acceptancePeriod > MAX_PERIOD) revert InvalidTerms();
        if (t.arbitrationPeriod < MIN_PERIOD || t.arbitrationPeriod > MAX_PERIOD) revert InvalidTerms();
        if (t.disputeDefaultProviderBps > BPS || feeBps_ > BPS) revert InvalidTerms();
        if (ms.length == 0 || ms.length > MAX_MILESTONES) revert InvalidTerms();

        uint256 total;
        for (uint256 i; i < ms.length; ++i) {
            if (ms[i].amount == 0 || ms[i].deadline <= block.timestamp) revert InvalidTerms();
            total += ms[i].amount;
            _milestones.push(
                Milestone({
                    amount: ms[i].amount,
                    deadline: ms[i].deadline,
                    criteriaHash: ms[i].criteriaHash,
                    evidenceHash: bytes32(0),
                    submittedAt: 0,
                    disputedAt: 0,
                    status: MStatus.Pending
                })
            );
        }
        if (total > type(uint128).max) revert InvalidTerms();

        factory = ILunaFactory(msg.sender);
        buyer = buyer_;
        provider = t.provider;
        payout = t.payout == address(0) ? t.provider : t.payout;
        arbitrator = t.arbitrator;
        token = IERC20(t.token);
        acceptancePeriod = t.acceptancePeriod;
        arbitrationPeriod = t.arbitrationPeriod;
        disputeDefaultProviderBps = t.disputeDefaultProviderBps;
        feeBps = feeBps_;
        termsHash = t.termsHash;
        totalAmount = uint128(total);
        openMilestones = uint8(ms.length);
        status = Status.Proposed;
    }

    /*//////////////////////////////////////////////////////////////
                               MODIFIERS
    //////////////////////////////////////////////////////////////*/

    modifier onlyBuyer() {
        if (msg.sender != buyer) revert NotBuyer();
        _;
    }

    modifier onlyProvider() {
        if (msg.sender != provider) revert NotProvider();
        _;
    }

    modifier onlyArbitrator() {
        if (msg.sender != arbitrator) revert NotArbitrator();
        _;
    }

    modifier whenActive() {
        if (status != Status.Active) revert BadStatus();
        _;
    }

    /*//////////////////////////////////////////////////////////////
                         PRE-FUNDING LIFECYCLE
    //////////////////////////////////////////////////////////////*/

    /// @notice Provider accepts the proposed terms.
    function accept() external onlyProvider {
        if (status != Status.Proposed) revert BadStatus();
        status = Status.Accepted;
        emit Accepted(msg.sender);
    }

    /// @notice Provider declines before funding.
    function decline() external onlyProvider {
        if (status != Status.Proposed && status != Status.Accepted) revert BadStatus();
        status = Status.Cancelled;
        emit Declined(msg.sender);
        emit AgreementClosed(Status.Cancelled);
    }

    /// @notice Buyer withdraws the proposal before anything is funded.
    function withdrawProposal() external onlyBuyer {
        if (status != Status.Proposed && status != Status.Accepted) revert BadStatus();
        status = Status.Cancelled;
        emit ProposalWithdrawn(msg.sender);
        emit AgreementClosed(Status.Cancelled);
    }

    /// @notice Buyer deposits the full budget. Funds must be in escrow before work begins.
    function fund() external onlyBuyer nonReentrant {
        if (status != Status.Accepted) revert BadStatus();
        if (factory.paused()) revert Paused();

        uint256 n = _milestones.length;
        for (uint256 i; i < n; ++i) {
            if (_milestones[i].deadline <= block.timestamp) revert DeadlinePassed();
        }

        status = Status.Active;
        outstanding = totalAmount;

        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(buyer, address(this), totalAmount);
        // Rejects fee-on-transfer / rebasing / deflationary tokens.
        if (token.balanceOf(address(this)) - before != totalAmount) revert UnexpectedBalance();

        emit Funded(buyer, totalAmount);
    }

    /// @notice Provider can redirect future proceeds (e.g. to a payout wallet or a clean address).
    function setPayout(address newPayout) external onlyProvider {
        if (newPayout == address(0)) revert InvalidTerms();
        payout = newPayout;
        emit PayoutChanged(newPayout);
    }

    /*//////////////////////////////////////////////////////////////
                        DELIVERY AND ACCEPTANCE
    //////////////////////////////////////////////////////////////*/

    /// @notice Provider submits a deliverable. Large files live off-chain; only the hash is binding.
    function submit(uint256 index, bytes32 evidenceHash, string calldata evidenceURI) external onlyProvider whenActive {
        if (cancelledByProvider) revert BadStatus();
        Milestone storage m = _m(index);
        if (m.status != MStatus.Pending) revert BadMilestoneStatus();
        if (block.timestamp > m.deadline) revert DeadlinePassed();
        if (evidenceHash == bytes32(0)) revert InvalidTerms();

        m.status = MStatus.Submitted;
        m.submittedAt = uint64(block.timestamp);
        m.evidenceHash = evidenceHash;
        emit MilestoneSubmitted(index, evidenceHash, evidenceURI);
    }

    /// @notice Buyer (or the buyer's verification flow acting through the buyer key) accepts the work.
    function approve(uint256 index) external onlyBuyer whenActive nonReentrant {
        Milestone storage m = _m(index);
        if (m.status != MStatus.Submitted) revert BadMilestoneStatus();
        _settle(index, m, m.amount, MStatus.Released);
    }

    /// @notice Anyone can release a submitted milestone once the buyer's review window lapsed in silence.
    function autoRelease(uint256 index) external whenActive nonReentrant {
        Milestone storage m = _m(index);
        if (m.status != MStatus.Submitted) revert BadMilestoneStatus();
        if (block.timestamp <= uint256(m.submittedAt) + acceptancePeriod) revert WindowOpen();
        _settle(index, m, m.amount, MStatus.Released);
    }

    /// @notice Buyer challenges a submission inside the review window.
    function challenge(uint256 index, bytes32 reasonHash, string calldata reasonURI) external onlyBuyer whenActive {
        Milestone storage m = _m(index);
        if (m.status != MStatus.Submitted) revert BadMilestoneStatus();
        if (block.timestamp > uint256(m.submittedAt) + acceptancePeriod) revert WindowClosed();

        m.status = MStatus.Disputed;
        m.disputedAt = uint64(block.timestamp);
        emit MilestoneChallenged(index, reasonHash, reasonURI);
    }

    /// @notice Provider adds evidence to an open dispute (evidence history lives in events).
    function respondDispute(uint256 index, bytes32 evidenceHash, string calldata evidenceURI)
        external
        onlyProvider
        whenActive
    {
        Milestone storage m = _m(index);
        if (m.status != MStatus.Disputed) revert BadMilestoneStatus();
        emit DisputeResponse(index, evidenceHash, evidenceURI);
    }

    /*//////////////////////////////////////////////////////////////
                              DISPUTES
    //////////////////////////////////////////////////////////////*/

    /// @notice Either party proposes how a disputed milestone should be split.
    function proposeSettlement(uint256 index, uint128 providerAmount) external whenActive {
        if (msg.sender != buyer && msg.sender != provider) revert NotParty();
        Milestone storage m = _m(index);
        if (m.status != MStatus.Disputed) revert BadMilestoneStatus();
        if (providerAmount > m.amount) revert AmountTooHigh();

        settlementProposals[index] = SettlementProposal({proposer: msg.sender, providerAmount: providerAmount});
        emit SettlementProposed(index, msg.sender, providerAmount);
    }

    /// @notice The counterparty accepts the standing proposal; the split executes immediately.
    function acceptSettlement(uint256 index) external whenActive nonReentrant {
        if (msg.sender != buyer && msg.sender != provider) revert NotParty();
        Milestone storage m = _m(index);
        if (m.status != MStatus.Disputed) revert BadMilestoneStatus();

        SettlementProposal memory p = settlementProposals[index];
        if (p.proposer == address(0)) revert NoProposal();
        if (p.proposer == msg.sender) revert NotParty();

        _settle(index, m, p.providerAmount, MStatus.Resolved);
    }

    /// @notice The configured arbitrator rules on a disputed milestone (0..amount to the provider).
    function resolveDispute(uint256 index, uint128 providerAmount) external onlyArbitrator whenActive nonReentrant {
        Milestone storage m = _m(index);
        if (m.status != MStatus.Disputed) revert BadMilestoneStatus();
        if (providerAmount > m.amount) revert AmountTooHigh();
        _settle(index, m, providerAmount, MStatus.Resolved);
    }

    /// @notice If the arbitrator is silent past the arbitration period, the predefined split applies.
    function resolveExpired(uint256 index) external whenActive nonReentrant {
        Milestone storage m = _m(index);
        if (m.status != MStatus.Disputed) revert BadMilestoneStatus();
        if (block.timestamp <= uint256(m.disputedAt) + arbitrationPeriod) revert WindowOpen();
        uint128 providerAmount = uint128((uint256(m.amount) * disputeDefaultProviderBps) / BPS);
        _settle(index, m, providerAmount, MStatus.Resolved);
    }

    /*//////////////////////////////////////////////////////////////
                       REFUNDS, EXPIRY, CANCELLATION
    //////////////////////////////////////////////////////////////*/

    /// @notice Refund a milestone the provider never submitted before its deadline. Anyone may trigger;
    ///         funds only ever go to the buyer.
    function claimExpired(uint256 index) external whenActive nonReentrant {
        Milestone storage m = _m(index);
        if (m.status != MStatus.Pending) revert BadMilestoneStatus();
        if (block.timestamp <= m.deadline) revert DeadlineNotPassed();
        _settle(index, m, 0, MStatus.Refunded);
    }

    /// @notice Provider walks away: every milestone not yet submitted is refunded to the buyer.
    ///         Already-submitted work still runs through acceptance / dispute.
    function cancelByProvider() external onlyProvider whenActive nonReentrant {
        if (cancelledByProvider) revert BadStatus();
        cancelledByProvider = true;

        uint256 refund;
        uint256 n = _milestones.length;
        for (uint256 i; i < n; ++i) {
            Milestone storage m = _milestones[i];
            if (m.status == MStatus.Pending) {
                m.status = MStatus.Refunded;
                refund += m.amount;
                openMilestones--;
                emit MilestoneSettled(i, MStatus.Refunded, 0, 0, m.amount);
            }
        }
        outstanding -= uint128(refund);
        emit ProviderCancelled(refund);
        _closeIfDone();
        if (refund > 0) token.safeTransfer(buyer, refund);
    }

    /*//////////////////////////////////////////////////////////////
                                 VIEWS
    //////////////////////////////////////////////////////////////*/

    function milestoneCount() external view returns (uint256) {
        return _milestones.length;
    }

    function milestone(uint256 index) external view returns (Milestone memory) {
        return _m(index);
    }

    function milestones() external view returns (Milestone[] memory) {
        return _milestones;
    }

    /*//////////////////////////////////////////////////////////////
                               INTERNALS
    //////////////////////////////////////////////////////////////*/

    function _m(uint256 index) internal view returns (Milestone storage) {
        if (index >= _milestones.length) revert BadMilestone();
        return _milestones[index];
    }

    /// @dev Single exit point for money. Effects first (terminal status, accounting), then transfers.
    function _settle(uint256 index, Milestone storage m, uint128 providerAmount, MStatus outcome) private {
        uint128 amount = m.amount;
        m.status = outcome;
        outstanding -= amount;
        openMilestones--;
        delete settlementProposals[index];

        uint128 buyerAmount = amount - providerAmount;
        uint128 fee;
        address feeTo;
        if (providerAmount > 0 && feeBps > 0) {
            feeTo = factory.feeRecipient();
            if (feeTo != address(0)) fee = uint128((uint256(providerAmount) * feeBps) / BPS);
        }
        uint128 net = providerAmount - fee;

        emit MilestoneSettled(index, outcome, net, fee, buyerAmount);
        _closeIfDone();

        if (net > 0) token.safeTransfer(payout, net);
        if (fee > 0) token.safeTransfer(feeTo, fee);
        if (buyerAmount > 0) token.safeTransfer(buyer, buyerAmount);
    }

    function _closeIfDone() private {
        if (openMilestones == 0 && status == Status.Active) {
            status = cancelledByProvider ? Status.Cancelled : Status.Completed;
            emit AgreementClosed(status);
        }
    }
}
