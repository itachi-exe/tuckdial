// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice Holds an encrypted amount for a recipient who has no wallet yet.
/// Claims are keyed by a random ID. No phone number, or hash of one, is on-chain.
/// TRUST: `claimSigner` (the gateway) chooses which wallet receives a claim. The
/// contract cannot check that the wallet belongs to the intended phone.
contract TuckdialEscrow is ZamaBscConfig, ReentrancyGuard {
    struct Claim {
        address sender;
        uint64 expiry;
        bool closed;
        euint64 amount; // what actually arrived, which may be an encrypted zero
    }

    IERC7984 public immutable token;
    address public immutable claimSigner;
    mapping(bytes32 claimId => Claim) private _claims;

    event Deposited(bytes32 indexed claimId, address indexed sender, euint64 amount, uint64 expiry);
    event Released(bytes32 indexed claimId, address indexed to, euint64 amount);
    event Refunded(bytes32 indexed claimId, address indexed sender, euint64 amount);

    error ClaimExists();
    error ClaimNotOpen();
    error NotClaimSigner();
    error BadExpiry();
    error Expired();
    error NotExpired();
    error BadRecipient();

    constructor(IERC7984 token_, address claimSigner_) {
        token = token_;
        claimSigner = claimSigner_;
    }

    /// @notice Sender must first call `token.setOperator(escrow, until)`.
    function deposit(bytes32 claimId, externalEuint64 amount, bytes calldata inputProof, uint64 expiry)
        external
        nonReentrant
    {
        if (_claims[claimId].sender != address(0)) revert ClaimExists();
        if (expiry <= block.timestamp) revert BadExpiry();
        _claims[claimId].sender = msg.sender;
        _claims[claimId].expiry = expiry;

        euint64 requested = FHE.fromExternal(amount, inputProof);
        FHE.allowTransient(requested, address(token));
        euint64 received = token.confidentialTransferFrom(msg.sender, address(this), requested);

        _claims[claimId].amount = received;
        FHE.allowThis(received);
        FHE.allow(received, msg.sender);
        emit Deposited(claimId, msg.sender, received, expiry);
    }

    function release(bytes32 claimId, address to) external nonReentrant {
        if (msg.sender != claimSigner) revert NotClaimSigner();
        if (to == address(0) || to == address(this)) revert BadRecipient();
        Claim storage claim = _open(claimId);
        if (block.timestamp >= claim.expiry) revert Expired();
        claim.closed = true;
        emit Released(claimId, to, _pay(to, claim.amount));
    }

    /// @notice Anyone may trigger this after expiry. Money only goes to the sender.
    function refund(bytes32 claimId) external nonReentrant {
        Claim storage claim = _open(claimId);
        if (block.timestamp < claim.expiry) revert NotExpired();
        claim.closed = true;
        emit Refunded(claimId, claim.sender, _pay(claim.sender, claim.amount));
    }

    function getClaim(bytes32 claimId) external view returns (Claim memory) {
        return _claims[claimId];
    }

    function _open(bytes32 claimId) private view returns (Claim storage claim) {
        claim = _claims[claimId];
        if (claim.sender == address(0) || claim.closed) revert ClaimNotOpen();
    }

    function _pay(address to, euint64 amount) private returns (euint64) {
        FHE.allowTransient(amount, address(token));
        return token.confidentialTransfer(to, amount);
    }
}
