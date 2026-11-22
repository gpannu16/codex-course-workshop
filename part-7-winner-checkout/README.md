# Auction House — Part 7: Winner Checkout

Part 7 carries forward Part 6's auction closure, transactional outbox, notifications, and live auction updates. When a winning auction closes, its winner gets one durable purchase for the final bid. The winner can pay through the supplied hosted Stripe mock. A verified payment webhook records the outcome; the return URL alone never marks a purchase paid.

## Run locally

```sh
npm install
npm run setup:stripe
npm start
```

`setup:stripe` installs the supplied mock's declared dependencies into its ignored local `node_modules` directory; it does not change the mock's source or manifest. Open <http://localhost:5107>. `npm start` starts the shared PostgreSQL service, Part 7's Redis, RabbitMQ, and Jaeger services, applies migrations, and runs the API, close worker, notification worker, web app, and supplied Stripe mock.

Choose the winning demo user in the footer, open the closed auction detail, and select **Continue to secure checkout**. A successful test payment returns to the auction and shows **Payment confirmed** after the API reads the stored purchase status. The winner can cancel checkout or retry a decline without creating another purchase. Card details go only to the hosted mock and are not stored by Auction House.

Mock cards:

- Success: `4242 4242 4242 4242`
- Decline: `4000 0000 0000 0002`
- Expiry and CVC: any future `MM / YY` and three digit CVC accepted by the mock

The seller and winner result notices from Part 6 remain available. The seller sees a read-only payment status on a closed auction, which refreshes automatically after the winner pays. The seller cannot open checkout; unrelated demo users see no purchase status.

## Services

- Shared PostgreSQL: host port `55432`, database `auction_part_7`
- Part 7 Redis: host port `6307`
- RabbitMQ: host port `5607`
- RabbitMQ management UI: <http://localhost:15607> (credentials `auction` / `auction`)
- Jaeger UI: <http://localhost:16607>
- OTLP HTTP collector: host port `4307`
- Fastify API: port `3107`
- Notification worker and Socket.IO: port `3207`
- React/Vite web app: port `5107`
- Supplied Stripe mock: hosted checkout and API on port `7107`

`npm run db:down` drops only the Part 7 database and Part 7 local services. It leaves the shared PostgreSQL service running.

## Verify

With Docker, Microsoft Edge, and the app running, run:

```sh
npm test
npx tsc --noEmit -p server/tsconfig.json
npx tsc --noEmit -p web/tsconfig.json
npm run test:bidding-war
npm run test:auction-close
npm run test:checkout
```

The checkout browser scenario opens three headed Edge windows in a 2×2 arrangement and covers payment success, decline and retry, cancellation and resume, seller pending-to-paid status, seller read-only behavior, access by an unrelated demo user, and the no-bid case. Server tests verify seller and winner read access, winner-only checkout, signed webhook validation, amount and session matching, duplicate delivery, and session recreation after the mock loses its in-memory state.

Set `WINNER_CHECKOUT_KEEP_OPEN=1` before `npm run test:checkout` to leave the three Edge windows and their test auctions open for review. With the default setting, the scenario closes its windows and removes its test auctions.
