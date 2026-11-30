import './otel.js';

import { context, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import pg, { type Pool, type PoolClient } from 'pg';

import {
  auctionClosedEventSchema,
  auctionEventSchema,
  RabbitAuctionEventPublisher,
  type AuctionEventPublisher,
} from './auction-events.js';
import { contextFromTraceparent, spanLinksFromTraceparent, traceparentFromContext } from './tracing.js';

const connectionString = process.env.DATABASE_URL ?? 'postgres://auction:auction@127.0.0.1:55432/auction_part_8';
const pollIntervalMs = positiveInteger(process.env.CLOSE_POLL_INTERVAL_MS, 1000);
const batchSize = positiveInteger(process.env.CLOSE_BATCH_SIZE, 50);
const closeTracer = trace.getTracer('auction-part-8-close');

type DueAuctionRow = { id: number };
type AuctionOutcomeRow = {
  id: number;
  seller_name: string;
  seller_user_id: number | null;
  title: string;
  winning_bidder_user_id: number | null;
  winning_bidder_name: string | null;
  winning_bid_id: number | null;
  winning_bid_traceparent: string | null;
  final_bid_cents: number | null;
  bid_count: number;
  closed_at: Date;
};
type OutboxRow = { id: string; payload: unknown; attempts: number; traceparent: string | null };

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export async function processExpiredAuctions(pool: Pool, limit = batchSize): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const due = await client.query<DueAuctionRow>(
      `SELECT a.id
       FROM auctions a
       WHERE a.ends_at <= clock_timestamp()
         AND NOT EXISTS (SELECT 1 FROM auction_closures c WHERE c.auction_id = a.id)
       ORDER BY a.ends_at, a.id
       FOR UPDATE OF a SKIP LOCKED
       LIMIT $1`,
      [limit],
    );

    for (const { id: auctionId } of due.rows) {
      const details = await loadOutcomeForUpdate(client, auctionId);
      const eventId = randomUUID();
      const purchaseId = details.winning_bidder_user_id !== null && details.final_bid_cents !== null
        ? randomUUID()
        : null;
      await closeTracer.startActiveSpan('auction.close', {
        kind: SpanKind.INTERNAL,
        links: spanLinksFromTraceparent(details.winning_bid_traceparent, 'winning_bid'),
        attributes: {
          'auction.id': details.id,
          'auction.bid_count': details.bid_count,
          'auction.outcome': purchaseId ? 'winner' : 'no_bid',
          ...(details.winning_bid_id === null ? {} : { 'bid.id': details.winning_bid_id }),
          ...(purchaseId === null ? {} : { 'purchase.id': purchaseId }),
          ...(details.final_bid_cents === null ? {} : { 'bid.amount_cents': details.final_bid_cents }),
        },
      }, async (span) => {
        try {
          const event = auctionClosedEventSchema.parse({
            eventId,
            type: 'auction.closed',
            outcome: {
              auctionId: details.id,
              slug: `posted-${details.id}`,
              title: details.title,
              sellerUserId: details.seller_user_id,
              sellerName: details.seller_name,
              closedAt: details.closed_at.toISOString(),
              finalBidCents: details.final_bid_cents,
              winningBidderUserId: details.winning_bidder_user_id,
              winningBidderName: details.winning_bidder_name,
              bidCount: details.bid_count,
              purchaseId,
            },
          });
          const traceparent = traceparentFromContext() ?? null;

          await client.query(
            `INSERT INTO auction_closures
               (auction_id, closed_at, final_bid_cents, winning_bidder_user_id, winning_bidder_name, bid_count)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [details.id, details.closed_at, details.final_bid_cents, details.winning_bidder_user_id,
              details.winning_bidder_name, details.bid_count],
          );
          if (purchaseId !== null && details.final_bid_cents !== null && details.winning_bidder_user_id !== null) {
            await client.query(
              `INSERT INTO auction_purchases (id, auction_id, winning_bidder_user_id, amount_cents, origin_traceparent)
               VALUES ($1, $2, $3, $4, $5)`,
              [purchaseId, details.id, details.winning_bidder_user_id, details.final_bid_cents, traceparent],
            );
          }
          await client.query(
            `INSERT INTO outbox_events (id, event_type, aggregate_id, payload, traceparent)
             VALUES ($1, $2, $3, $4::jsonb, $5)`,
            [event.eventId, event.type, event.outcome.auctionId, JSON.stringify(event), traceparent],
          );
          span.setStatus({ code: SpanStatusCode.OK });
        } catch (error) {
          span.recordException(error instanceof Error ? error : String(error));
          span.setStatus({ code: SpanStatusCode.ERROR, message: 'Auction close transaction failed.' });
          throw error;
        } finally {
          span.end();
        }
      });
    }

    await client.query('COMMIT');
    return due.rowCount ?? 0;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function loadOutcomeForUpdate(client: PoolClient, auctionId: number): Promise<AuctionOutcomeRow> {
  const result = await client.query<AuctionOutcomeRow>(
    `SELECT a.id, COALESCE(seller.display_name, a.seller_name) AS seller_name,
            a.seller_user_id, a.title,
            latest.id AS winning_bid_id,
            latest.traceparent AS winning_bid_traceparent,
            latest.bidder_user_id AS winning_bidder_user_id,
            latest.bidder_name AS winning_bidder_name,
            latest.amount_cents AS final_bid_cents,
            (SELECT count(*)::integer FROM bids b WHERE b.auction_id = a.id) AS bid_count,
            clock_timestamp() AS closed_at
     FROM auctions a
     LEFT JOIN users seller ON seller.id = a.seller_user_id
     LEFT JOIN LATERAL (
       SELECT b.id, b.traceparent, b.bidder_user_id,
              COALESCE(u.display_name, b.bidder_name) AS bidder_name, b.amount_cents
       FROM bids b
       LEFT JOIN users u ON u.id = b.bidder_user_id
       WHERE b.auction_id = a.id
       ORDER BY b.amount_cents DESC, b.id DESC
       LIMIT 1
     ) latest ON true
     WHERE a.id = $1`,
    [auctionId],
  );
  const outcome = result.rows[0];
  if (!outcome) throw new Error(`Auction ${auctionId} disappeared while being finalized.`);
  return outcome;
}

async function claimOutboxBatch(pool: Pool, limit: number): Promise<OutboxRow[]> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query<OutboxRow>(
      `WITH due AS (
         SELECT id
         FROM outbox_events
         WHERE published_at IS NULL
           AND available_at <= clock_timestamp()
           AND (claimed_until IS NULL OR claimed_until <= clock_timestamp())
         ORDER BY created_at, id
         FOR UPDATE SKIP LOCKED
         LIMIT $1
       )
       UPDATE outbox_events event
       SET claimed_until = clock_timestamp() + interval '30 seconds',
           attempts = event.attempts + 1
       FROM due
       WHERE event.id = due.id
       RETURNING event.id, event.payload, event.attempts, event.traceparent`,
      [limit],
    );
    await client.query('COMMIT');
    return result.rows;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function publishPendingOutbox(
  pool: Pool,
  publisher: AuctionEventPublisher,
  limit = batchSize,
): Promise<number> {
  const rows = await claimOutboxBatch(pool, limit);
  let publishedCount = 0;

  for (const row of rows) {
    try {
      const event = auctionEventSchema.parse(row.payload);
      if (event.eventId !== row.id || event.type !== 'auction.closed') {
        throw new Error(`Outbox event ${row.id} has an invalid event identity or type.`);
      }
      await context.with(contextFromTraceparent(row.traceparent), () => publisher.publish(event));
      await pool.query(
        `UPDATE outbox_events
         SET published_at = clock_timestamp(), claimed_until = NULL, last_error = NULL
         WHERE id = $1 AND published_at IS NULL`,
        [row.id],
      );
      publishedCount += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await pool.query(
        `UPDATE outbox_events
         SET claimed_until = NULL,
             available_at = clock_timestamp() + interval '2 seconds',
             last_error = $2
         WHERE id = $1 AND published_at IS NULL`,
        [row.id, message.slice(0, 1000)],
      );
      console.error(`Could not publish auction closure event ${row.id} (attempt ${row.attempts}): ${message}`);
    }
  }

  return publishedCount;
}

async function main(): Promise<void> {
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 5000 });
  const publisher = new RabbitAuctionEventPublisher();
  let running = true;
  process.once('SIGINT', () => { running = false; });
  process.once('SIGTERM', () => { running = false; });

  console.log(`Auction close worker polling every ${pollIntervalMs}ms in batches of ${batchSize}.`);
  try {
    while (running) {
      try {
        const closedCount = await processExpiredAuctions(pool, batchSize);
        const publishedCount = await publishPendingOutbox(pool, publisher, batchSize);
        if (closedCount || publishedCount) {
          console.log(`Finalized ${closedCount} auction(s); published ${publishedCount} closure event(s).`);
        }
      } catch (error) {
        console.error('Auction close worker poll failed:', error);
      }
      if (running) await delay(pollIntervalMs);
    }
  } finally {
    await publisher.close();
    await pool.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
