# Auction House — Part 6: Asynchronous Auction Closure

Part 6 adds an auction close worker and a separate notification worker to the real-time auction application. The close worker polls PostgreSQL every second, records an immutable outcome for each expired auction, and publishes the closure event through a transactional outbox. RabbitMQ connects the API and close worker to the notification worker. The notification worker hosts Socket.IO, stores recipient notices, and sends site-wide result modals to the seller and winning bidder.

## Run locally

```sh
npm install
npm start
```

Open <http://localhost:5106>. Each browser session has a demo user selected in the footer. Use two separate browser sessions to follow an auction as the seller and winning bidder. Accepted bids continue to update open auction detail pages live.

## Data access

The API, auction close worker, notification worker, and TypeScript database tests use Drizzle ORM. The schema source is `server/src/schema.ts`; generate reviewed SQL migrations with `npm run generate --workspace server`, then apply them with `npm run migrate`. The old numbered SQL files under `server/migrations/` are kept as the pre-Drizzle history and are not replayed.

Pending result notices replay when their selected demo user reconnects. Dismissing a notice saves that choice in PostgreSQL; it remains dismissed after reloads and is cleared from the user's other connected tabs. Dismissal is scoped to the validated demo user who received the notice.

The Part 6 Compose stack is isolated from the other parts:

- PostgreSQL: host port `55436`, database `auction_part_6`
- RabbitMQ: host port `56727`
- RabbitMQ management UI: <http://localhost:15677> (credentials `auction` / `auction`)
- Fastify API: port `3106`
- Notification worker and Socket.IO: port `3206`
- React/Vite web app: port `5106`

Every auction with an elapsed closing time is finalized, including auctions with no bids. A no-bid auction has no final amount or winning bidder; its seller receives a “No bids” modal. Bids are rejected when the closing time passes, even if the close worker has not polled yet.

## Verify

With Docker available, run:

```sh
npm run db:up
npm run migrate
npm test
npx tsc --noEmit -p server/tsconfig.json
npx tsc --noEmit -p web/tsconfig.json
npm run test:bidding-war
npm run test:auction-close
```

The auction-close browser scenario opens two headed Microsoft Edge windows and verifies live bid updates, seller replay after reconnecting offline during closure, winner delivery while connected, the no-bid seller modal, recipient isolation, and dismissal persistence across reconnects and tabs.
