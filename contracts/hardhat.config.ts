import fhevmPlugin from "@fhevm/hardhat-plugin-v3";
import hardhatToolbox from "@nomicfoundation/hardhat-toolbox-mocha-ethers";
import { defineConfig } from "hardhat/config";

export default defineConfig({
  plugins: [hardhatToolbox, fhevmPlugin],
  solidity: { version: "0.8.27", settings: { evmVersion: "cancun", optimizer: { enabled: true, runs: 800 } } },
});
