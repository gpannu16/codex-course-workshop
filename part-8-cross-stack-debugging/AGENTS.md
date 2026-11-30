# Part 8 — Cross Stack Debugging

- Keep all Part 8 application and infrastructure changes in this directory. The local `stripe-service/` is Part 8's owned copy of the mock contract; do not edit Part 7 or the shared `../stripe-service`.
- Part 8 carries forward Part 7's auction, notification, checkout, and verified payment behavior. Observability fields and spans must not change authorization, payment validation, retry, or purchase state transitions.
- Use Part 8's isolated database and ports from `README.md`. `npm run db:down` must leave the shared PostgreSQL service running and must not stop Part 7 services.
- Keep trace attributes useful for correlation and safe for local sharing: use auction, bid, purchase, event, and session identifiers plus outcomes and integer-cent amounts. Never record card details, secrets, bidder names, or raw webhook bodies.
- Preserve W3C trace context across the transactional outbox, RabbitMQ, the Stripe mock session, and the webhook. Use span links at the durable winning-bid, purchase, and user-payment boundaries.

From this directory, set up and run the documented services:

```sh
npm install
npm run setup:stripe
npm start
```

With Docker, Microsoft Edge, and the application running, run the relevant checks:

```sh
npm test
npx tsc --noEmit -p server/tsconfig.json
npx tsc --noEmit -p web/tsconfig.json
npx tsc --noEmit -p stripe-service/tsconfig.json
npm run test:bidding-war
npm run test:auction-close
npm run test:checkout
```

`npm run test:checkout` opens three headed Edge windows in a 2×2 layout and verifies payment success, decline and retry, cancellation and resume, seller pending-to-paid status, access isolation, and the golden trace in Jaeger. Set `WINNER_CHECKOUT_KEEP_OPEN=1` to leave the windows and review auction open. If Edge or headed browser execution is unavailable, report that before running this scenario instead of switching to headless mode.
