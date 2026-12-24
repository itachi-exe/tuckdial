# Path to mainnet

What is ready, what is not, and the order to fix it in. Zama has announced BNB Smart Chain mainnet support for 2027, so nothing here can launch before then.

## Ready today

- The full flow runs on BSC testnet: sign up, receive, check, send, pay a number with no wallet, claim.
- A payment is signed once and only the same signed bytes are ever sent again, so a retry or restart cannot pay twice.
- After each payment the gateway decrypts what moved, using the sender's key, before saying it went through.
- 9 contract tests and 49 gateway tests.

## Measured on BSC testnet, 24 December 2026

| | |
|---|---|
| Gas for a private payment | about 582,700 |
| Cost at the 0.2 gwei used | about 0.00012 BNB |
| Time from confirming to the result text | about 30 to 40 seconds |
| Share of that spent encrypting on the demo server | about 12 seconds |

## What has to change before real money

| Gap today | Fix |
|---|---|
| The gateway sees the PIN and could spend | Run key handling in an attested enclave, add on-chain daily limits per wallet, and require a second approval above a limit |
| One claim signer picks who receives held money | Several independent signers, with a delay and a cancel option for the sender on larger amounts |
| Every wallet is topped up by one gas wallet, which links them publicly | Sponsored transactions through a shared relayer |
| Funding from the public test dollar shows its amount | Receive confidential stablecoins directly, or wrap in batches |
| 30 to 40 seconds per payment | Encrypt on faster hardware. The text reply already means nobody waits on the line |
| No PIN recovery, and recycled phone numbers are not handled | Recovery through a chosen contact plus a waiting period, and a check with the carrier for recent SIM changes |
| Simulated phones and texts | A carrier short code through Africa's Talking. The webhook code is written and tested against a stand-in, not a real carrier |
| Not audited | Outside audit of the escrow and the gateway |
| Cash in and cash out | Licensed local partners. This is a legal and business step as much as a technical one |

## Order

1. Carrier sandbox with a small group on testnet.
2. Enclave, limits and several claim signers.
3. Audit.
4. Mainnet pilot with low limits and one licensed partner.
