# Tuckdial architecture

```
basic phone -> USSD / SMS -> Africa's Talking -> gateway (Hono, SQLite) -> BSC testnet (97) + Zama Protocol
web simulator ------------------------------------^
```

## Running it (mock mode, no keys)

```
cd contracts && npm install && npm run compile && npm test
npm run node                          # terminal 1: local FHEVM node, port 8545
cd gateway && npm install && npm run deploy && npm start     # terminal 2, port 8787
npm run typecheck && npm test && npm run e2e                 # these start their own node
```

Mock mode is a local Hardhat FHEVM node. Values are NOT encrypted there. API responses say `"chain": "mock"`.

## Live on BSC testnet

Running since 2026-12-24. The site is on Vercel and forwards `/api` to the gateway (set your own host in `web/vercel.json`). Addresses are in `gateway/deployments/97.json`.

1. Fund the deployer with testnet BNB and run `cd contracts && npm run compile`.
2. `cd gateway && npm run deploy -- testnet` writes `gateway/deployments/97.json`.
3. Fill `gateway/.env` from `.env.example` with `CHAIN_MODE=live`, then `npm start`.

## Contracts

| Contract | What it is |
|---|---|
| TestDollar | 6 decimal ERC-20 test token, anyone can mint up to 10,000 per call. No value. |
| ConfidentialTestDollar | OpenZeppelin `ERC7984ERC20Wrapper` of the test dollar, nothing custom. |
| TuckdialEscrow | Holds an encrypted amount under a random 32 byte claim ID until the recipient joins, or refunds the sender after expiry. |

There is no on-chain phone registry. The phone to wallet mapping lives only in the gateway.

## Gateway layout

`menu.ts` USSD and SMS logic. `payments.ts` send queue, claims, texts, history. `wallet.ts` and `crypto.ts` PIN and keys.
`chain.ts` one adapter for mock and live (Zama SDK `cleartext()` or `node()`). `messaging.ts` outbox or Africa's Talking.
`simulator.ts` the website's API. `db.ts` uses Node's built-in `node:sqlite`.

## Sending, and why the queue looks like this

A USSD session is short and chain work is slow (the first live encryption took 16 s in a smoke test). So a send is accepted, the session ends with "Sending", and the result arrives by SMS.

The queue must survive a restart without storing a PIN or an unwrapped key. So the gateway does everything that needs the key inside the running process, and persists only the signed transaction:

| Status | Stored | After a restart |
|---|---|---|
| preparing | recipient (encrypted), no amount | Marked failed, sender told it was not sent. Nothing had left the gateway. |
| signed | the signed transaction bytes | The same bytes are broadcast again. One nonce, so it can be mined only once. |
| done / failed | transaction hash and encrypted handle | Final. |
| unverified | transaction hash and encrypted handle | Mined, amount not yet confirmed. Settled when the sender next opens recent payments. |

- The signed update only applies to a row still `preparing`, so a send already reported as failed can never go out.
- A repeated webhook hits the same keyed request ID, which is unique in the database.
- One send per wallet at a time keeps nonces in order.
- The key and amount of a send in progress stay in process memory until it is verified (normally seconds; longer if the chain keeps failing). They are dropped then, and lost on restart.

## Never trusting a receipt

An ERC-7984 transfer above the balance succeeds and moves an encrypted zero. After mining, the gateway decrypts the moved amount with the sender's key and compares it to what was asked. Only then does it say "went through". If it cannot verify, it says the payment reached the chain and asks the user to check.

## Claims

Sending to a number without a wallet deposits into the escrow, with a 7 day expiry counted from chain time. The recipient is texted only after the sender's deposit is verified (if it cannot be verified, the text says a payment was started). When that number signs up, the gateway's claim signer releases to the new wallet. After expiry anyone can call `refund`, and the gateway does. A claim whose amount was never verified produces texts that promise nothing.

## Gas

New wallets hold no BNB. Before a send, the gateway wallet tops the sender up (0.001 tBNB when below 0.0006, at most 5 times per wallet). These transfers publicly link every user wallet to the gateway. BSC testnet gas was 0.1 gwei on 2026-12-23; a private payment measured about 582,700 gas, or 0.00012 tBNB at the 0.2 gwei used.
