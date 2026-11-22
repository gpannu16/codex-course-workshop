# Auction House — Part 6

- `server/` contains the Fastify API, polling auction close worker, Socket.IO notification worker, and PostgreSQL migrations.
- `web/` contains the React + Vite storefront.
- Part 6 owns its PostgreSQL database and volume plus RabbitMQ and its data volume. Docker Compose exposes PostgreSQL on `55436`, RabbitMQ on `56727`, and the management UI on `15677`. The API listens on `3106`, the notification worker on `3206`, and the web app on `5106`.
- Stable commands: `npm run db:up`, `npm run db:down`, `npm run db:reset`, `npm run migrate`, `npm run dev`, `npm start`, and `npm test`.
- Keep this part self-contained. Use Drizzle ORM for runtime database access in the API, close worker, notification worker, and TypeScript database tests; do not add direct `pg.query` calls or handwritten runtime SQL. `pg` is the node-postgres driver for Drizzle.
- `server/src/schema.ts` is the Drizzle schema source. Create schema changes with `npm run generate --workspace server`, review and commit the generated SQL in `server/drizzle/`, and apply it with `npm run migrate`. The numbered files in `server/migrations/` are pre-Drizzle history and are no longer applied by the migration command.
- Keep database changes in explicit, ordered migrations. Build the least that demonstrates the active vertical slice.
- For an approved slice, run `npm test`, `npx tsc --noEmit -p server/tsconfig.json`, `npx tsc --noEmit -p web/tsconfig.json`, `npm run test:bidding-war`, and `npm run test:auction-close`. Verify the changed flow in a browser at <http://localhost:5106>.
- `npm run test:bidding-war` opens four headed Microsoft Edge windows and checks concurrent bid protection, closure/outbox persistence, seller and winner result modals, and rejection of late bids. Set `BIDDING_WAR_KEEP_OPEN=1` to retain the windows and test auction until they are closed.
- `npm run test:auction-close` opens two headed Microsoft Edge windows and covers offline reconnect replay, connected winner delivery, the no-bid seller outcome, recipient isolation, and persisted dismissal across reloads and tabs.
