# Keys needed

Mock mode needs none of these.

## Testnet BNB (done: deployed 2026-12-24)

Deployer: `0x0b82399901ADa00cD758B358026B8404970fCa54`. Balance on 2026-12-24: about 0.086 after the deploy and tests.
Its key is in `.secrets/deployer.json` (mode 600, ignored by git). Testnet only.
Send it testnet BNB from a BSC testnet faucet, then run `cd gateway && npm run deploy -- testnet` (after `npm run compile` in `contracts/`).

## Environment variables for live mode

| Name | Where to get it | Unlocks |
|---|---|---|
| GATEWAY_PEPPER | generate: `openssl rand -hex 32` | any live mode |
| GAS_WALLET_KEY | `privateKey` in `.secrets/deployer.json` | live chain: gas top-ups and test funding |
| CLAIM_SIGNER_KEY | the same key, since the deploy script uses the deployer as claim signer | live chain: claim release |
| WEBHOOK_SECRET | generate: `openssl rand -hex 24` | webhooks |
| AT_USERNAME, AT_API_KEY | Africa's Talking account (sandbox first) | real USSD and SMS |
| AT_SENDER_ID | Africa's Talking, optional | sender name on SMS |

A USSD short code and an SMS inbound number also come from Africa's Talking.
No Zama API key is configured: the SDK's testnet preset encrypted successfully without one.
