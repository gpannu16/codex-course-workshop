# Part 4 — Real-Time Auction Details

## Confirmed decisions

- Part 4 is a self-contained copy of Part 3. Installed dependencies and generated output are excluded.
- Only accepted bids publish real-time updates. Auction creation and timer-driven closure events are outside this capability.
- An update contains the full auction detail, including current bid, bidder, count, and bid history.
- Any browser may subscribe to an existing public posted auction. Subscriptions are read-only; bids continue through the existing validated HTTP route.
- The API publishes only after the PostgreSQL bid transaction commits. PostgreSQL remains authoritative; socket delivery is best effort.
- If Redis is unavailable, committed bids are still accepted. A reconnecting detail page refreshes from HTTP to recover current state; missed socket events are not replayed.
- Redis runs in Part 4's Docker Compose stack, with its own host port and Part 4's own PostgreSQL database and volume.
- Proposed local ports: PostgreSQL `55434`, API `3104`, web `5104`, and Redis `56380`. These keep Part 4 separate from Part 3 and the repository's shared Redis port (`56379`).
- On subscription, the server validates the auction, joins its room, and sends a current database snapshot so a bid cannot be missed between the initial load and joining.
- Snapshots include `bidCount`; the browser ignores a snapshot whose count is lower than the state it already displays.
- Live updates apply only to an open posted-auction detail page. Home and search cards keep their existing load behavior.
- The browser connects through the Vite same-origin `/socket.io` proxy with WebSocket forwarding enabled.

## Architecture

```mermaid
flowchart LR
  browser["🌐 React/Vite Web App"] -->|"Subscribe to detail room"| socket["🔌 Socket.IO transport"]
  socket -->|"Room membership / initial snapshot request"| api["⚡ Fastify API"]
  api -->|"Current snapshot / committed bid updates"| socket
  socket -->|"Receive detail snapshots"| browser
  browser -->|"Load detail / place bid (HTTP)"| api
  api -->|"Read detail; commit bid"| db["🐘 PostgreSQL"]
  api -->|"Cross-instance room fanout (Redis Pub/Sub)"| redis["🔴 Redis"]
  redis -->|"Fan out snapshots"| api
```

For each accepted bid, PostgreSQL commits first. Fastify then publishes the canonical auction detail to that auction's Socket.IO room; Redis carries the room broadcast between API instances. Slice 1 covers the initial room subscription and live updates. The proposed Slice 2 adds rejoining and a fresh snapshot after a reconnect. The application does not persist a socket event log.

## Reviewable slices

### Slice 1: Live auction detail after an accepted bid — complete

The Socket.IO server, Redis adapter, Vite proxy, validated public auction-room subscription, and full snapshot emission after a committed bid are implemented. An open auction detail page updates its current bid, bidder, count, and history without a manual refresh. The headed `test:bidding-war` helper asserts concurrency outcomes, stale-bid amount retention, closed-auction rejection, and live updates in the seller spectator and non-bidding windows without page reloads. `npm test`, both TypeScript checks, the headed bidding-war scenario, and a two-window headed Edge run across separate API instances verified the behavior.

### Slice 2: Recover auction detail after reconnect — proposed; not started

On socket reconnect, rejoin the current detail room and apply a fresh PostgreSQL snapshot. Ignore stale snapshots by `bidCount`. If Redis is unavailable during an accepted bid, keep the HTTP success response and show the latest committed state after reconnection/refresh. Verify disconnect/reconnect and the recovery behavior in the browser.

Slice 1 is complete. Stop here for review before starting Slice 2.

## References

- [Socket.IO rooms](https://socket.io/docs/v4/rooms/)
- [Socket.IO Redis adapter configuration](https://socket.io/docs/v4/server-options/)
- [Socket.IO delivery guarantees](https://socket.io/docs/v4/delivery-guarantees/)
- [Handling disconnections](https://socket.io/docs/v4/tutorial/handling-disconnections)

Socket.IO rooms can broadcast across server instances with the Redis adapter. Socket.IO does not retain missed events by default, so reconnection uses an HTTP/database-backed snapshot rather than event replay.
