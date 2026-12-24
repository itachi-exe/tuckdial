// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {ERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice Confidential (ERC-7984) wrapper of the test dollar. TEST TOKEN.
contract ConfidentialTestDollar is ZamaBscConfig, ERC7984ERC20Wrapper {
    constructor(IERC20 testDollar)
        ERC7984("Confidential Tuckdial Test Dollar", "ctdTEST", "")
        ERC7984ERC20Wrapper(testDollar)
    {}
}
