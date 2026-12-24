import { parseAbi } from "viem";

export const dollarAbi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);

export const tokenAbi = parseAbi([
  "function wrap(address to, uint256 amount) returns (bytes32)",
  "function confidentialBalanceOf(address account) view returns (bytes32)",
  "function confidentialTransfer(address to, bytes32 encryptedAmount, bytes inputProof) returns (bytes32)",
  "function isOperator(address holder, address spender) view returns (bool)",
  "function setOperator(address operator, uint48 until)",
  "event ConfidentialTransfer(address indexed from, address indexed to, bytes32 indexed amount)",
]);

export const escrowAbi = parseAbi([
  "function deposit(bytes32 claimId, bytes32 amount, bytes inputProof, uint64 expiry)",
  "function release(bytes32 claimId, address to)",
  "function refund(bytes32 claimId)",
  "function getClaim(bytes32 claimId) view returns ((address sender, uint64 expiry, bool closed, bytes32 amount))",
  "event Deposited(bytes32 indexed claimId, address indexed sender, bytes32 amount, uint64 expiry)",
  "event Released(bytes32 indexed claimId, address indexed to, bytes32 amount)",
  "event Refunded(bytes32 indexed claimId, address indexed sender, bytes32 amount)",
]);

export const domainAbi = parseAbi([
  "function eip712Domain() view returns (bytes1, string, string, uint256, address, bytes32, uint256[])",
]);
