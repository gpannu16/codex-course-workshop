import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { and, asc, count, desc, eq, isNull, lte, or, notExists } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { createDatabase, type Database, type DatabaseSession } from './db.js';
import { auctionClosures, auctions, bids, outboxEvents, users } from './schema.js';
import {
  auctionClosedEventSchema,
  auctionEventSchema,
  RabbitAuctionEventPublisher,
  type AuctionEventPublisher,
} from './auction-events.js';

const pollIntervalMs = positiveInteger(process.env.CLOSE_POLL_INTERVAL_MS, 1000);
const batchSize = positiveInteger(process.env.CLOSE_BATCH_SIZE, 50);

type AuctionOutcome = {
  id: number;
  sellerName: string;
  sellerUserId: number | null;
  title: string;
  winningBidderUserId: number | null;
  winningBidderName: string | null;
  finalBidCents: number | null;
  bidCount: number;
  closedAt: Date;
};

type OutboxRow = { id: string; payload: unknown; attempts: number };

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export async function processExpiredAuctions(database: Database, limit = batchSize): Promise<number> {
  return database.transaction(async (tx) => {
    const due = await tx.select({ id: auctions.id })
      .from(auctions)
      .where(and(
        lte(auctions.endsAt, new Date()),
        notExists(tx.select({ id: auctionClosures.auctionId })
          .from(auctionClosures)
          .where(eq(auctionClosures.auctionId, auctions.id))),
      ))
      .orderBy(asc(auctions.endsAt), asc(auctions.id))
      .limit(limit)
      .for('update', { of: auctions, skipLocked: true });

    for (const { id: auctionId } of due) {
      const details = await loadOutcomeForUpdate(tx, auctionId);
      const event = auctionClosedEventSchema.parse({
        eventId: randomUUID(),
        type: 'auction.closed',
        outcome: {
          auctionId: details.id,
          slug: `posted-${details.id}`,
          title: details.title,
          sellerUserId: details.sellerUserId,
          sellerName: details.sellerName,
          closedAt: details.closedAt.toISOString(),
          finalBidCents: details.finalBidCents,
          winningBidderUserId: details.winningBidderUserId,
          winningBidderName: details.winningBidderName,
          bidCount: details.bidCount,
        },
      });

      await tx.insert(auctionClosures).values({
        auctionId: details.id,
        closedAt: details.closedAt,
        finalBidCents: details.finalBidCents,
        winningBidderUserId: details.winningBidderUserId,
        winningBidderName: details.winningBidderName,
        bidCount: details.bidCount,
      });
      await tx.insert(outboxEvents).values({
        id: event.eventId,
        eventType: event.type,
        aggregateId: event.outcome.auctionId,
        payload: event,
      });
    }

    return due.length;
  });
}

async function loadOutcomeForUpdate(database: DatabaseSession, auctionId: number): Promise<AuctionOutcome> {
  const seller = alias(users, 'seller');
  const [auction] = await database.select({
    id: auctions.id,
    sellerName: auctions.sellerName,
    sellerDisplayName: seller.displayName,
    sellerUserId: auctions.sellerUserId,
    title: auctions.title,
  })
    .from(auctions)
    .leftJoin(seller, eq(seller.id, auctions.sellerUserId))
    .where(eq(auctions.id, auctionId))
    .limit(1);
  if (!auction) throw new Error(`Auction ${auctionId} disappeared while being finalized.`);

  const bidder = alias(users, 'winning_bidder');
  const [winningBid] = await database.select({
    bidderUserId: bids.bidderUserId,
    bidderName: bids.bidderName,
    bidderDisplayName: bidder.displayName,
    amountCents: bids.amountCents,
  })
    .from(bids)
    .leftJoin(bidder, eq(bidder.id, bids.bidderUserId))
    .where(eq(bids.auctionId, auctionId))
    .orderBy(desc(bids.amountCents), desc(bids.id))
    .limit(1);
  const [bidTotal] = await database.select({ bidCount: count() })
    .from(bids)
    .where(eq(bids.auctionId, auctionId));

  return {
    id: auction.id,
    sellerName: auction.sellerDisplayName ?? auction.sellerName,
    sellerUserId: auction.sellerUserId,
    title: auction.title,
    winningBidderUserId: winningBid?.bidderUserId ?? null,
    winningBidderName: winningBid ? winningBid.bidderDisplayName ?? winningBid.bidderName : null,
    finalBidCents: winningBid?.amountCents ?? null,
    bidCount: bidTotal?.bidCount ?? 0,
    closedAt: new Date(),
  };
}

async function claimOutboxBatch(database: Database, limit: number): Promise<OutboxRow[]> {
  return database.transaction(async (tx) => {
    const now = new Date();
    const due = await tx.select({ id: outboxEvents.id, payload: outboxEvents.payload, attempts: outboxEvents.attempts })
      .from(outboxEvents)
      .where(and(
        isNull(outboxEvents.publishedAt),
        lte(outboxEvents.availableAt, now),
        or(isNull(outboxEvents.claimedUntil), lte(outboxEvents.claimedUntil, now)),
      ))
      .orderBy(asc(outboxEvents.createdAt), asc(outboxEvents.id))
      .limit(limit)
      .for('update', { skipLocked: true });

    const claimedUntil = new Date(now.getTime() + 30_000);
    const claimed: OutboxRow[] = [];
    for (const row of due) {
      const [updated] = await tx.update(outboxEvents)
        .set({ claimedUntil, attempts: row.attempts + 1 })
        .where(eq(outboxEvents.id, row.id))
        .returning({ id: outboxEvents.id, payload: outboxEvents.payload, attempts: outboxEvents.attempts });
      if (updated) claimed.push(updated);
    }
    return claimed;
  });
}

export async function publishPendingOutbox(
  database: Database,
  publisher: AuctionEventPublisher,
  limit = batchSize,
): Promise<number> {
  const rows = await claimOutboxBatch(database, limit);
  let publishedCount = 0;

  for (const row of rows) {
    try {
      const event = auctionEventSchema.parse(row.payload);
      if (event.eventId !== row.id || event.type !== 'auction.closed') {
        throw new Error(`Outbox event ${row.id} has an invalid event identity or type.`);
      }
      await publisher.publish(event);
      await database.update(outboxEvents)
        .set({ publishedAt: new Date(), claimedUntil: null, lastError: null })
        .where(and(eq(outboxEvents.id, row.id), isNull(outboxEvents.publishedAt)));
      publishedCount += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await database.update(outboxEvents)
        .set({
          claimedUntil: null,
          availableAt: new Date(Date.now() + 2_000),
          lastError: message.slice(0, 1000),
        })
        .where(and(eq(outboxEvents.id, row.id), isNull(outboxEvents.publishedAt)));
      console.error(`Could not publish auction closure event ${row.id} (attempt ${row.attempts}): ${message}`);
    }
  }

  return publishedCount;
}

async function main(): Promise<void> {
  const { db, pool } = createDatabase();
  const publisher = new RabbitAuctionEventPublisher();
  let running = true;
  process.once('SIGINT', () => { running = false; });
  process.once('SIGTERM', () => { running = false; });

  console.log(`Auction close worker polling every ${pollIntervalMs}ms in batches of ${batchSize}.`);
  try {
    while (running) {
      try {
        const closedCount = await processExpiredAuctions(db, batchSize);
        const publishedCount = await publishPendingOutbox(db, publisher, batchSize);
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
