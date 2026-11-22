# Auction House — Part 6: Asynchronous Auction Closure

## Status

Slices 1 and 2 are implemented and verified.

## Confirmed decisions

- Start from Part 4's real-time auction application. Do not copy Part 5. Exclude installed dependencies and generated output.
- Keep Part 6 self-contained with its own PostgreSQL database and volume, RabbitMQ instance and volume, and Compose configuration. Host ports are PostgreSQL `55436`, API `3106`, web `5106`, notification worker `3206`, RabbitMQ `56727`, and RabbitMQ management `15677`.
- An auction is eligible for closure when `ends_at` is at or before the PostgreSQL clock. The API continues to reject bids as soon as that time has passed, without waiting for the worker.
- The auction close worker polls every second in small batches and uses PostgreSQL row locks so concurrent worker instances do not finalize the same auction at once.
- Every expired auction gets a final outcome, including auctions with no bids. Store one immutable closure record per auction. The winning bid is the highest accepted bid; equal amounts are resolved by the newest bid ID. For no-bid auctions, the final amount and winner are null.
- The close worker writes the closure record and its outbox event in one PostgreSQL transaction. RabbitMQ delivery is at-least-once with durable messages, publisher confirms, stable event IDs, and idempotent consumers. See [ADR 0001](./docs/adr/0001-transactional-outbox.md).
- The notification worker is a separate process from the close worker and owns Socket.IO. It consumes RabbitMQ auction events and sends detail updates and user-specific result notices. Part 6 does not need Redis.
- Accepted-bid events are published by the API after the bid transaction commits. A RabbitMQ publish failure does not undo an accepted bid; reconnecting clients get a fresh PostgreSQL snapshot, matching Part 4's recovery behavior.
- A connected browser identifies itself with the selected demo-user ID. The server validates that ID against the users table. This preserves the existing demo flow and is not authentication.
- Changing the selected demo user reconnects Socket.IO as that user. The browser receives only notices addressed to its selected user.
- Result notices are stored idempotently per auction, recipient, and notice kind. The notification worker replays pending notices after a validated user's socket reconnects. It persists dismissals and broadcasts them across that user's connected tabs.
- A site-wide modal shows the item title, final price or “No bids,” the selected user's outcome, a link to the auction, and a dismiss action. Only the seller and winning bidder receive notices; for a no-bid auction, only the seller is notified.

## Architecture

```mermaid
flowchart LR
  web["🌐 React/Vite Web App"] -->|"Browse, create auction, place bid (HTTP)"| api["⚡ Fastify API"]
  api -->|"Read auctions; commit bids"| db["🐘 PostgreSQL"]
  close["⏱️ Auction Close Worker"] -->|"Poll due auctions; atomically store closure and outbox event"| db
  close -->|"Publish closure events from outbox"| rabbit["🐇 RabbitMQ"]
  api -->|"Publish committed bid update (best effort)"| rabbit
  rabbit -->|"auction.closed and auction.updated"| notify["🔔 Notification Worker + Socket.IO"]
  notify -->|"Read snapshots; store, replay, and dismiss result notices"| db
  web <-->|"Subscribe to details; receive live updates and replayed result popups"| notify
```

PostgreSQL remains authoritative for bids and auction outcomes. The close worker's outbox bridges its PostgreSQL commit to RabbitMQ. The notification worker keeps result notices durable so a disconnected seller or winning bidder can receive them after reconnecting.

## Proposed vertical slices

### Slice 1: Close expired auctions and notify connected participants — complete

Copy the Part 4 application into Part 6 without dependencies or generated output, isolate its runtime, and add the closure and outbox migrations. The polling close worker records the outcome and publishes a durable closure event. A separate notification worker consumes closure and committed-bid events, hosts Socket.IO, and updates auction detail views. When the seller or winning bidder is connected, a site-wide result modal shows the outcome. Include the no-bid seller flow and preserve Part 4's accepted-bid live detail updates.

**Browser review:** Verified with the headed Edge scenario `npm run test:auction-close`: live bid events update the seller's detail view, seller and winner receive their result modals, an expired no-bid auction gives only its seller a “No bids” result, and an unrelated user receives no result modal.

### Slice 2: Recover and dismiss result notices — complete

Persist recipient-specific result notices idempotently, replay pending notices when a selected demo user's socket reconnects, and persist dismissal across tabs and visits. Keep the modal behavior consistent whether the notice arrives live or during recovery.

**Browser review:** Verified with `npm run test:auction-close` in headed Edge. A seller disconnected before closure received the stored notice on reconnect while the connected winner received it live. Dismissals persisted after reload, dismissal in one seller tab cleared the other tab, no-bid results reached only the seller, and the observer received no result notice.

Verification also includes `npm test` (19 server tests), server and web TypeScript checks, and `npm run test:bidding-war`.
