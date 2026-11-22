# Transactional Outbox for Auction Closure Events

**Status:** Accepted

The auction close worker must persist a final outcome in PostgreSQL and notify the separate notification worker through RabbitMQ. Writing the outcome and publishing directly to RabbitMQ cannot be one atomic transaction: publishing after commit can lose the event if the worker crashes, while publishing before commit can announce an outcome that later rolls back.

The close worker writes the immutable auction closure and an outbox event in the same PostgreSQL transaction. A publisher sends pending outbox events as mandatory, persistent messages to a durable RabbitMQ exchange, waits for publisher confirms, and treats unroutable returns as failures before marking events published. Consumers acknowledge only after durable handling and deduplicate with the stable event ID. This provides at-least-once delivery; a crash between broker confirmation and the published marker can produce a duplicate, which consumers must handle idempotently.

Accepted-bid updates follow Part 4's existing best-effort behavior: the API publishes them after the bid transaction commits, and a reconnecting client recovers current state from a fresh database snapshot. The outbox is used for closure events because losing a closure notice after recording the final outcome would leave participants unaware of the result.

## Consequences

- RabbitMQ downtime delays closure notifications without losing the recorded closure event; the publisher can retry pending outbox rows.
- Consumers must tolerate duplicate messages. The design does not claim end-to-end exactly-once delivery.
- The outbox adds a migration and publisher lifecycle to the close worker.

## Considered options

- **Publish directly after commit:** rejected because a process failure after the database commit and before publication loses the closure event.
- **Publish before the database commit:** rejected because the notification could describe an outcome whose transaction rolls back.
- **Exactly-once delivery:** not claimed; the system uses durable at-least-once delivery and idempotent consumers instead.
