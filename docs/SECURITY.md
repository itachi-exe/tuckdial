# Security

Testnet software with test money. Not audited.

## What is encrypted, and who can decrypt it

| Data | Where | Who can read it |
|---|---|---|
| Wallet balance | on-chain, encrypted | the wallet's key (unlocked by the user's PIN) |
| Transfer amount | on-chain, encrypted | sender and recipient |
| Escrowed amount | on-chain, encrypted | sender; the recipient after release |
| Wallet private key | database, AES-256-GCM | whoever has PIN and `GATEWAY_PEPPER` |
| Phone numbers | database, AES-256-GCM, HMAC lookup index | whoever has `GATEWAY_PEPPER` |

The contracts never grant the gateway's own addresses permission to decrypt a user's balance or payment.

## What anyone can see on-chain

That a payment happened, when, and the two addresses. The claim ID, which links a deposit to its release. Gas top-ups from the gateway wallet. **Amounts wrapped from the public test dollar are public**, so test funding shows its amount. No phone number or hash of one is on-chain.

## Keys and PINs

Wrapping key = HMAC(pepper subkey, Argon2id(PIN, per-user salt)), Argon2id at 19 MiB, 2 passes. The user record ID is the AES-GCM associated data, so a sealed key cannot be moved to another record. Changing the PIN re-wraps the same key.

PINs are 4 to 6 digits; repeated and straight sequences are refused. After 5 wrong PINs the wallet locks for 15 minutes, then 1 hour, 4 hours, 16 hours, and at most 24 hours. Counters are in the database and attempts are counted before the check.

## What the protection does and does not cover

- A stolen database without the pepper cannot unlock wallets or list customers.
- Someone with the pepper **and** the database can brute-force PINs. The operator is in that position.
- A malicious or compromised running gateway can capture a PIN, amount and recipient while handling them, and then spend. Users must trust the operator.
- Carriers, and Africa's Talking, see USSD and SMS traffic, including PINs.
- A PIN sent by SMS stays in the phone's sent messages. USSD is safer.
- Secrets are dropped after the request (or after a send is verified). JavaScript cannot guarantee memory is wiped.
- **The gateway is trusted to release claims.** The escrow cannot check that the wallet the claim signer picks belongs to the intended phone. A compromised claim signer could take any open claim.

## Logs and storage

Logs hold fixed event names, random IDs and error class names. Database rows hold no PINs, amounts, message text or readable numbers. A test runs the flows and scans the captured logs and database files. In mock mode a pending signed transaction carries its amount unencrypted; it is removed once mined.

## Webhooks and simulator

Africa's Talking does not sign callbacks, so webhook URLs carry `?key=WEBHOOK_SECRET`. A reverse proxy in front must not log query strings. Simulated phones use reserved `+1 NXX 555 01XX` numbers, are bound to a session token, and cannot pay or text real numbers.

## Known limits

- No PIN recovery, no pepper rotation, no handling of recycled phone numbers (the new owner cannot open a wallet on it, and does not know the PIN).
- Someone who can act as a number can lock that wallet with wrong PINs.
- A signed transaction that can never be mined for a reason other than a used nonce (for example a sharp gas price rise) is retried forever and leaves that wallet "busy".
- Simulator rate limits are in memory. With live chain mode, heavy abuse could still drain the gas wallet's test BNB. Set `SIMULATOR=off` to remove it.
- The escrow is approved as an operator without a practical end date. It can only move the caller's own funds, inside `deposit`.
- Run one gateway process per database.
