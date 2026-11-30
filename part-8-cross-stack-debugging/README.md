# Auction House — Part 8: Cross Stack Debugging

Part 8 carries forward Part 7's auction close, notifications, winner checkout, and verified mock payment. It adds OpenTelemetry tracing across the winning bid, close worker, RabbitMQ, notification worker, checkout, local Stripe mock, webhook, and paid purchase. The local Stripe mock is copied into this directory so its instrumentation and runtime stay isolated from Part 7 and the shared mock.

## Run locally

```sh
npm install
npm run setup:stripe
npm start
```

Open <http://localhost:5108>. `npm start` starts the shared PostgreSQL service, Part 8's Redis, RabbitMQ, and Jaeger services, applies migrations, and runs the API, close worker, notification worker, web app, and Part 8's Stripe mock.

## Services

- Shared PostgreSQL: host port `55432`, database `auction_part_8`
- Part 8 Redis: host port `6308`
- Part 8 RabbitMQ: host port `5608`
- RabbitMQ management UI: <http://localhost:15608> (credentials `auction` / `auction`)
- Jaeger UI: <http://127.0.0.1:16608>
- Jaeger OTLP HTTP receiver: host port `4308`
- Fastify API: port `3108`
- Notification worker and Socket.IO: port `3208`
- React/Vite web app: port `5108`
- Part 8 Stripe mock checkout and API: port `7108`

`npm run db:down` stops only Part 8 Redis, RabbitMQ, and Jaeger, then drops `auction_part_8`. It leaves the shared PostgreSQL service and Part 7 services running.

## Trace shape

```mermaid
flowchart LR
  subgraph Bid["Winning bid trace"]
    Web["🌐 React/Vite Web App"] --> API["⚡ Fastify API"]
    API --> DB["🐘 PostgreSQL"]
  end
  subgraph Close["Close and notification trace"]
    Worker["⏱️ Auction Close Worker"] --> DB
    Worker --> MQ["🐇 RabbitMQ"]
    MQ --> Notify["🔔 Notification Worker"]
    Notify --> DB
  end
  subgraph Payment["Checkout trace"]
    API --> Stripe["Mock Stripe"]
    Stripe --> Webhook["⚡ Webhook API"]
    Webhook --> DB
  end
  Bid -. "winning bid span link" .-> Close
  Close -. "purchase origin span link" .-> Payment
  Stripe -. "checkout session span link" .-> Payment
  API -. "OTLP spans" .-> Collector["🔭 OpenTelemetry SDK / OTLP"]
  Worker -. "OTLP spans" .-> Collector
  Notify -. "OTLP spans" .-> Collector
  Stripe -. "OTLP spans" .-> Collector
  Collector --> Jaeger["🧭 Jaeger"]
```

The trace keeps request and worker spans bounded while preserving the causal path. The accepted bid stores its W3C `traceparent`; the close span links to the selected winning bid. The close span's context is saved with the purchase and transactional outbox. The publisher injects it into RabbitMQ headers, and the notification worker extracts it. Checkout links to the purchase's close trace. The mock stores the checkout request context with its in-memory session; its payment attempt links back to that context and propagates the active payment trace to the webhook. Only a verified webhook marks the purchase paid, as in Part 7.

OpenTelemetry auto instrumentation captures HTTP, PostgreSQL, and supported messaging calls. Named spans call out bid acceptance, auction closure, message publish and process, notification delivery, checkout session creation or reuse, mock payment attempts, webhook delivery and processing, and purchase payment application. Local sampling is 100%; export problems do not affect application behavior.

Spans use correlation identifiers such as `auction.id`, `bid.id`, `purchase.id`, `messaging.message.id`, `stripe.session.id`, event IDs, and outcomes. Amounts are recorded in integer cents. Card details, secrets, names, and raw webhook bodies are not recorded. Jaeger uses its local in-memory storage; traces are available while the Jaeger service is running.

## Browser walkthrough for the golden trace

Start the application, then run the headed browser scenario from this directory:

```powershell
$env:WINNER_CHECKOUT_KEEP_OPEN = '1'
npm run test:checkout
```

The scenario arranges three Microsoft Edge windows in a 2×2 layout. In the winner window, place a winning bid, wait for the auction to close, open the hosted checkout, submit the decline test card, then retry with the success test card. The seller window shows the pending-to-paid change; the third window checks that an unrelated demo user cannot see purchase details. The windows and a paid review auction stay open when `WINNER_CHECKOUT_KEEP_OPEN=1`.

The test prints the golden auction and purchase IDs after Jaeger confirms all expected spans. Open <http://127.0.0.1:16608>, search the `auction-part-8-api`, `auction-part-8-close-worker`, `auction-part-8-notification-worker`, and `auction-part-8-mock-stripe` services with the tag `auction.id=<printed auction ID>`, and inspect the matching traces. The browser scenario checks that Jaeger contains bid acceptance, close, publish, consume, notification delivery, checkout, mock Stripe, webhook, and payment-application operations for that auction and purchase.

Without `WINNER_CHECKOUT_KEEP_OPEN=1`, the scenario closes its browser windows and removes its test auctions after the trace check.

## Verify

With Docker and Microsoft Edge available, run:

```sh
npm test
npx tsc --noEmit -p server/tsconfig.json
npx tsc --noEmit -p web/tsconfig.json
npx tsc --noEmit -p stripe-service/tsconfig.json
npm run test:bidding-war
npm run test:auction-close
npm run test:checkout
```

The checkout browser scenario verifies the browser behavior and queries Jaeger for the complete golden trace, including the decline-and-retry path. Its server tests continue to cover winner-only checkout, signed webhook validation, amount and session matching, duplicate delivery, and session recreation after mock state loss.
