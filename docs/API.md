# HTTP API

Base URL: `http://127.0.0.1:8787` by default. Amounts in texts are test dollars. Request bodies are limited to 8 KB.
Unexpected failures return `500 {"error":"something went wrong"}`.

## Health

`GET /api/health`

```json
{"ok":true,"chain":"mock","messaging":"mock","chainId":31337,
 "contracts":{"chainId":31337,"dollar":"0x..","token":"0x..","escrow":"0x..","claimSigner":"0x..","deployer":"0x.."}}
```

## Simulator (`/api/sim`)

Browsers need their origin listed in `SIM_ORIGINS`. `SIMULATOR=off` removes these routes.

### POST /api/sim/sessions

No auth, no body.

```json
{"token":"..","phones":["+1..","+1..","+1.."],"expiresAt":1800000000000,"ussdCode":"*384*000#","chain":"mock","messaging":"mock"}
```

Tokens last 2 hours and are lost on restart. Limits: 20 per client per hour, 200 per hour in total, 1000 open. `429` when exceeded.

All routes below need `Authorization: Bearer <token>` and one of the session's phones (`phone` in the JSON body, or `?phone=` URL encoded for GET). `401` bad token, `403` not your phone, `429` over 120 requests a minute, `400` bad body.

### POST /api/sim/ussd

Start: `{"phone":"+1.."}`. Continue: `{"phone":"+1..","sessionId":"..","input":"2"}` with one entry (1 to 30 characters, no `*`).

```json
{"sessionId":"..","screen":"Tuckdial\n1 Check balance\n...","done":false,"chain":"mock"}
```

Hang up: `{"phone":"+1..","sessionId":"..","end":true}` drops the session and its entries.

`done: true` means the session ended. `410` when it has ended or is over 3 minutes old. At most 6 open per token (`429`).

### POST /api/sim/sms

`{"phone":"+1..","message":"BAL 4071"}` (1 to 160 characters) gives `{"ok":true,"chain":"mock"}`. Replies arrive in the outbox.
Commands: `BAL <pin>`, `SEND <amount> <number> <pin>`, `HELP`.

### GET /api/sim/outbox?phone=

```json
{"messages":[{"text":"Tuckdial: ...","at":1800000000000}],"messaging":"mock","chain":"mock"}
```

Poll it (once a second is within limits). Memory only, newest 2000 messages across all phones.

### POST /api/sim/fund

`{"phone":"+1.."}` mints and wraps 100.00 test dollars.

```json
{"amount":"100.00","txHash":"0x..","chain":"mock"}
```

`409` no wallet on this phone yet. `429` over 3 per phone per day or 60 per hour in total.

### GET /api/sim/public?phone=

What a chain observer sees for this phone's payments, newest 20.

```json
{"chain":"mock","chainId":31337,"explorer":null,"yourAddress":"0x..",
 "payments":[{"id":"..","kind":"claim","from":"0x..","to":"0x..","txHash":"0x..","encryptedAmount":"0x..",
              "claimId":"0x..","release":{"txHash":"0x..","to":"0x..","encryptedAmount":"0x.."}}]}
```

`kind` is `transfer` or `claim` (`to` is then the escrow). `claimId` is null for transfers, `release` is null until claimed, `encryptedAmount` is null until mined. `txHash` can appear just before the transaction is mined. `explorer` is a BscScan prefix in live mode. `yourAddress` is null without a wallet.

## Webhooks (Africa's Talking)

Both need `?key=<WEBHOOK_SECRET>`, form encoded. `401` wrong or unset secret, `400` missing fields.
With live messaging, reserved 555-01XX numbers are refused.

| Route | Fields | Response |
|---|---|---|
| POST /webhooks/ussd | `phoneNumber`, `sessionId`, `text` (entries joined by `*`) | plain text starting `CON ` or `END ` |
| POST /webhooks/sms | `from`, `text`, `id` | `ok`, the reply is sent as SMS |

The field names follow Africa's Talking's published format and have not been exercised against their service.
