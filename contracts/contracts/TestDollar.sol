// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice TEST TOKEN. No value. Anyone can mint, capped per call.
contract TestDollar is ERC20 {
    uint256 public constant MAX_MINT = 10_000e6;

    error MintTooLarge();

    constructor() ERC20("Tuckdial Test Dollar (no value)", "tdTEST") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        if (amount > MAX_MINT) revert MintTooLarge();
        _mint(to, amount);
    }
}
