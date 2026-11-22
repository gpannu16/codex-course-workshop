# Auction House — Part 2

- `server/` contains the Fastify API, Zod request schemas, and PostgreSQL migrations.
- `web/` contains the React + Vite storefront.
- PostgreSQL is shared from `../docker-compose.yml`; this part uses `auction_part_2` on
  host port 55432. The API runs on 3102 and the web app on 5102.
- Stable commands: `npm run db:up`, `npm run db:down`, `npm run db:reset`, `npm run migrate`,
  `npm run dev`, `npm start`, and `npm test`.
- Keep this part self-contained; database changes belong in ordered SQL migrations. Build
  the least that demonstrates the active vertical slice.
- Before claiming a slice complete, run `npm test`, typecheck server and web, and verify
  the changed user flow in a browser at <http://localhost:5102>.
