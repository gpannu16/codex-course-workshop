# Part 7 — Winner Checkout

- Keep application and infrastructure changes inside `part-7-winner-checkout`. Use the supplied `../stripe-service` contract; do not change the shared service unless the user asks.
- Preserve Part 6 auction close, outbox, result notification, and live update behavior. Purchase amounts come from the persisted winning bid in integer cents. Only a verified mock webhook can mark a purchase paid.
- Use Part 7's documented ports and shared PostgreSQL database in `README.md`. `npm run db:down` must not stop the shared PostgreSQL service.
- After each approved slice, run the relevant checks below and verify the browser flow. Stop after the slice handoff and wait for confirmation before starting the next slice.

Run `npm install` and `npm run setup:stripe` once, then run from this directory after starting the documented services:

```sh
npm test
npx tsc --noEmit -p server/tsconfig.json
npx tsc --noEmit -p web/tsconfig.json
npm run test:bidding-war
npm run test:auction-close
npm run test:checkout
```

The checkout Playwright scenario uses headed Microsoft Edge and places its three windows in a 2×2 layout. It verifies that sellers can follow pending-to-paid status without checkout controls and that unrelated demo users see no purchase status. If Edge or headed browser execution is unavailable, report that before running the scenario rather than switching it to headless mode.

`npm run test:bidding-war` in this directory runs Part 7's inherited regression copy against the Part 7 services on ports `3107` and `5107`. It does not run the actual Part 6 services; run the command from `part-6-async-close-rabbitmq` for that scenario.
