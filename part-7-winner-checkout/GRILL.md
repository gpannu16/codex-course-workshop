# Auction House — Part 7: Winner Checkout

## Status

Both vertical slices are approved and implemented. The headed Edge checkout scenario passes for the winner and seller flows, including the seller's live and reload-persistent paid status. Part 7's documented startup includes a setup command for the supplied mock's declared dependencies.

## Confirmed decisions

- Start from Part 6's auction application and keep Part 7 self-contained. Use the root README's Part 7 runtime matrix: web `5107`, API `3107`, database `auction_part_7` on shared PostgreSQL `55432`, Redis `6307`, RabbitMQ `5607` (management UI `15607`), and Jaeger `16607` (OTLP HTTP `4307`). Part 6's local database and RabbitMQ ports are specific to Part 6.
- Part 6's current `server/src/otel.ts` exports spans to the console. Part 7 will export through OTLP HTTP to its Jaeger service so the accepted checkout spans can be inspected there.
- A purchase exists only for a closed auction with a winning bidder. Create one purchase per winning auction when the close worker records its final outcome. A no-bid auction creates no purchase.
- The purchase amount is the final winning bid stored by the auction close process, in integer cents. The browser never supplies the amount used to create a payment session.
- The purchase has `pending` and `paid` statuses. A card decline or checkout cancellation leaves it pending. There is no payment deadline, automatic auction reopening, refund, payout, or fulfillment flow in this part.
- Only the selected demo user who matches the stored winning bidder can start checkout or read that winner's purchase status. The seller can read the purchase's unpaid or paid status but cannot start checkout. Other demo users cannot read it. Demo-user selection is not real authentication.
- Create the hosted Stripe mock session when the winner starts checkout. Store the session ID against the purchase. If that session is missing from the mock while the purchase is still pending, create a replacement for the same purchase using the server-owned amount and save the latest session ID. A retry never creates a second purchase.
- The browser returns to the auction detail page after checkout. Redirect query parameters do not prove payment; the UI reads the stored purchase state and can show payment confirmation in progress.
- A payment changes to `paid` only after the API verifies the mock's HMAC-SHA256 signature over the exact request body and validates event type, purchase reference, session ID, amount, and currency against the stored purchase.
- Process a verified event in a database transaction. Deduplicate by event ID and by the purchase/session identity so repeated completion events, including events with new IDs for the same session, cannot create a second payment outcome. Reject mismatched or invalid events without changing the purchase.
- Keep the shared `stripe-service` unchanged. Its known limitations are documented below; Part 7 owns verification, idempotency, and recovery around its current contract.
- Retain Part 6's auction-close, outbox, notification, and live-update behavior. Preserve OpenTelemetry and add high-signal spans for checkout session creation/reuse and webhook verification/processing, correlated by purchase/session IDs. Do not put card details in logs or traces.
- Browser review covers winner payment success, decline and retry, cancellation and resumption, seller read-only status, rejection of unrelated demo users, and replay or mismatch handling. The UI remains consistent with the existing Part 6 auction detail and demo-user patterns.

## Supplied Stripe mock review

Inspected `../stripe-service/src/app.ts` and `../stripe-service/src/app.test.ts` before proposing changes. No mock or application files have been changed.

- Checkout sessions are held in a process-local `Map` and disappear when the service restarts (`app.ts:77`).
- Creation reuses only an open session with the same `client_reference_id`; it does not compare a retry's line item or amount, and a completed purchase can receive a new session (`app.ts:85–86`).
- A completed session has no attempt guard. A later successful attempt can send another `checkout.session.completed` event with a fresh event ID (`app.ts:119–138`).
- Webhook delivery is a single direct HTTP request, without a durable retry queue (`app.ts:73–75`, `:135`).
- Expiration is checked for format only, not a valid month or future date (`app.ts:20–23`).
- A rejected or failed `fetch` in the hosted form is not caught, which can leave the submit button disabled (`app.ts:59`).
- The local webhook contract is JSON signed with HMAC-SHA256 over the exact body and sent as lowercase hex in `x-stripe-signature`. It is Stripe-shaped and is not Stripe's production webhook format.

The mock's current port defaults already match Part 7: public checkout at `7107`, webhook target `3107`, and local secret `whsec_local_part_7`.

## Architecture

```mermaid
flowchart LR
  web["🌐 React/Vite Web App"] -->|"Browse, bid, start checkout, read status (HTTP)"| api["⚡ Fastify API"]
  api -->|"Read auction and purchase state; create purchase-bound session"| db["🐘 PostgreSQL"]
  close["⏱️ Auction Close Worker"] -->|"Record closure and one pending purchase for a winner"| db
  close -->|"Publish closure from outbox"| rabbit["🐇 RabbitMQ"]
  rabbit -->|"Closure and bid events"| notify["🔔 Notification Worker"]
  notify -->|"Persist/replay notices; read auction snapshots"| db
  notify -->|"Live updates and result notices"| socket["🔌 Socket.IO"]
  web <-->|"Subscribe and receive updates"| socket
  web -->|"Navigate to hosted payment page"| stripe["💳 Stripe Mock"]
  stripe -->|"Signed completion webhook"| api
  stripe -->|"Return to auction detail"| web
  api -.->|"Checkout spans"| otel["🔭 OpenTelemetry"]
  otel --> jaeger["🧭 Jaeger"]
  redis["🔴 Part 7 Redis instance"]
```

Redis remains isolated on the Part 7 runtime port defined in the root README. The purchase and checkout flow is authoritative in PostgreSQL; Redis does not determine payment status.

## Proposed vertical slices

### Slice 1: Winner can complete and resume payment

Create one pending purchase with the winning auction outcome; provide a winner-only checkout action; create or reuse the hosted Stripe mock session using the stored final bid; verify and idempotently process completion webhooks; and show the winner pending or paid status on return. Declines and cancellation leave the same purchase pending and let the winner retry. If the mock has lost a pending session, checkout creates a replacement for that purchase. Export high-signal session and webhook spans to Part 7 Jaeger. No-bid auctions have no checkout. Invalid, duplicate, mismatched, or unrelated-user requests cannot change or expose purchase state.

**Browser review:** Close an auction with bids, select the winner, pay with the mock success card, and see paid status after return and reload. Try the decline card, retry successfully, cancel and resume, switch to an unrelated demo user, and confirm a no-bid auction has no checkout. Automated API checks exercise repeated and mismatched webhooks.

### Slice 2: Seller can follow the winner's payment

Show the seller a read-only pending or paid status on the closed auction detail page, sourced from the same durable purchase as the winner flow. Keep winner controls and seller visibility separate, preserve status across reloads, and include the purchase/session identifiers in the existing high-signal checkout traces so the visible status can be followed through session creation and webhook processing in Jaeger.

**Browser review:** Open the closed auction as the seller and see pending status; complete checkout as the winner; return or reload the seller view and see paid status. Verify that the seller has no checkout action and that unrelated demo users see no purchase status. Inspect the correlated API and webhook spans in Jaeger.

## Approval gate

The user approved both slices. Slice 2 is verified and ready for browser review. Wait for confirmation before any further work.
