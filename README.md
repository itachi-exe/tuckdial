<div align="center">

<img src="web/public/og.png" alt="Tuckdial: send money from a basic phone, keep the amount private" width="640">

# Tuckdial

**Send money from a basic phone. Keep the amount private.**

[Live demo](https://tuckdial.vercel.app) · [Security](docs/SECURITY.md) · [Path to mainnet](docs/MAINNET.md) · [Architecture](docs/ARCHITECTURE.md)

</div>

Tuckdial is a money menu for phones with no internet. Dial a code, pick from a menu, enter a PIN. Balances and amounts are encrypted on BNB Smart Chain testnet with the Zama Protocol, so anyone watching the chain sees that a payment happened and not how much it was.

Testnet software with test money. Not audited. The phones and texts on the site are simulated. The payments are real BSC testnet transactions.

## The problem

A lot of people keep a phone with buttons as a backup. It still has battery when the smartphone is dead, stolen or offline, it works without data, and it has no app store to install a fake wallet from. For others it is the only phone they have. Two things stop it from holding digital money. Crypto wallets expect a smartphone and data. And on a public chain, one payment is enough for a shopkeeper, a neighbour or a thief to look up the wallet and read everything it holds.

A person with a basic phone has no way to manage that risk. They cannot rotate addresses or use a mixer. The privacy has to be there by default.

## Why it needs encryption

Make the amounts public and the product stops being safe to use. A wallet belongs to one person and stays with them, so paying one shop once would show that shop every balance from then on. With the Zama Protocol the contract adds and subtracts values it cannot read, so the chain still enforces the balance without showing it.

## Try it in two minutes

1. Open [tuckdial.vercel.app](https://tuckdial.vercel.app) and press **Call** on Phone A. Set a PIN.
2. Press **Add 100.00 test dollars**, then dial again and check the balance.
3. Set up Phone B and pay it. A payment takes about 30 to 40 seconds, and the result arrives as a text.
4. Pay Phone C before it has a wallet. The money waits in escrow. Open a wallet on Phone C and it arrives.

The green card shows what the owner sees. Below it is what the public sees, with links to BscScan.

## A tour of every part

Taken from the live site at 1440 wide by `web/test/readme-shots.mjs`, with real testnet payments.

### 1. Landing page

![Landing page with a red keypad phone in a stitched pocket](docs/screenshots/landing.png)

### 2. Opening a wallet

Dialling the code from a new number starts sign-up. The person picks a PIN of 4 to 6 digits. There is no seed phrase, app or account.

![Phone asking for a new PIN](docs/screenshots/open-wallet.png)

### 3. Checking a balance

The PIN unlocks the wallet's key, and that key decrypts the balance. The menu shows a normal number.

![Balance of 100.00 on the phone](docs/screenshots/balance.png)

### 4. Sending money

The menu repeats the amount and the number before asking for the PIN.

![Confirm screen for 12.50](docs/screenshots/confirm.png)

### 5. Two views of one payment

The owner sees 87.50 left and 12.50 sent. The public sees two addresses and an encrypted value.

![Owner view next to public view](docs/screenshots/paid.png)

### 6. Paying a number with no wallet

The money goes to an escrow contract, still encrypted, and the person gets a text. If nobody claims it in 7 days, it goes back to the sender.

![Invitation text on Phone C](docs/screenshots/invite.png)

### 7. Receiving it

Phone C opens a wallet and the escrow releases the money to it.

![Phone C showing a balance of 20.00](docs/screenshots/claimed.png)

### 8. Who sees what

The site says what is hidden, what is public and what the gateway can see.

![Who can see what](docs/screenshots/who-sees-what.png)

## Who can read what

| Data | On chain | Who can read it |
|---|---|---|
| Wallet balance | encrypted | the wallet's key, unlocked by the user's PIN |
| Amount sent | encrypted | sender and recipient |
| Amount held for a new number | encrypted | sender, and the recipient after release |
| Wallet addresses, time, claim ID | public | anyone |
| Test dollars being wrapped (funding) | public | anyone |
| Phone number | never on chain | the gateway |

## What the gateway can and cannot see

A basic phone cannot encrypt, so the gateway does. While it handles a command it sees the PIN, the amount and the recipient. A dishonest or compromised gateway could capture them and spend, and it is trusted to release claims to the right wallet. Carriers and the messaging provider can read USSD and SMS traffic, PINs included.

What stored data alone does not give away: wallet keys are sealed with the PIN plus a server secret, so a stolen database without the secret cannot unlock a wallet or list customers. Someone holding both can guess PINs. The contracts never grant the gateway's own addresses permission to decrypt a balance or payment.

Full detail and known limits: [docs/SECURITY.md](docs/SECURITY.md).

## Architecture

```
basic phone -> USSD / SMS -> Africa's Talking -> gateway (Hono, SQLite) -> BNB Smart Chain testnet + Zama Protocol
web simulator ------------------------------------^
```

| Folder | What it is |
|---|---|
| `contracts/` | Test dollar, confidential ERC-7984 wrapper, escrow for numbers that have not joined |
| `gateway/` | USSD and SMS menus, wallets, payment queue, simulator API |
| `web/` | Landing page and phone simulator (Vite, TypeScript, no framework) |

More in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/API.md](docs/API.md).

## Contracts

| Contract | BSC testnet address |
|---|---|
| TestDollar | [`0x67709ce9bc21cf914eca45fdf2b580f74cae36da`](https://testnet.bscscan.com/address/0x67709ce9bc21cf914eca45fdf2b580f74cae36da) |
| ConfidentialTestDollar | [`0x2f3c37a22133126709958679e255a38151038fd1`](https://testnet.bscscan.com/address/0x2f3c37a22133126709958679e255a38151038fd1) |
| TuckdialEscrow | [`0x79cde8cf57b79dc78f24e1e87c5246ec4d10a8d2`](https://testnet.bscscan.com/address/0x79cde8cf57b79dc78f24e1e87c5246ec4d10a8d2) |

Example transactions:

| What | Transaction |
|---|---|
| Private payment | [`0xc67ebd72…`](https://testnet.bscscan.com/tx/0xc67ebd7278c1d8ece5f7fce29154f5da0519a68f8362f6304a2bb312dff892bc) |
| Money held for a number with no wallet | [`0x7e59c62e…`](https://testnet.bscscan.com/tx/0x7e59c62e7835a313c3877873af5e0d65d43ec865e985e1a68de5ca86568211ec) |
| Released once that number joined | [`0x940c42a4…`](https://testnet.bscscan.com/tx/0x940c42a4c7ac0c4f1b01d1a59eb50587208d7e74af9aad33ac196c42f10d29cf) |

## Run it yourself

```
./demo.sh
```

Open http://127.0.0.1:4173. It needs Node 22.22 or newer and no keys. This runs a local test chain with stand-in encryption: values are not encrypted there, and the site says so on screen. To run against BSC testnet, fill `gateway/.env` using [KEYS-NEEDED.md](KEYS-NEEDED.md).

## Tests

9 contract tests and 49 gateway tests. They cover double sends, restarts in the middle of a payment, unreliable network nodes, PIN guessing, unclaimed money, and a scan of logs and database files for PINs, amounts and phone numbers.

```
cd contracts && npm ci && npm test
cd gateway && npm ci && npm run typecheck && npm test
cd web && npm ci && npm run build
./demo.sh                                 # terminal 1
cd web && npm run e2e                     # terminal 2, or WIDTH=390 for phone size
cd web && SITE_URL=https://tuckdial.vercel.app node test/live.mjs    # the live site, real testnet payments
```

The browser tests need Chromium: `npx playwright-core install chromium`, or set `CHROME` to a binary. They have been run in Chromium only.

## Credit

Inspired by cellfi, shown at ETHGlobal Taipei 2025 (USDC by SMS). No code was taken from it.

MIT licensed.
