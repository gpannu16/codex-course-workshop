import { eq, inArray } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';

import type { AuctionEvent } from './auction-events.js';
import { processExpiredAuctions, publishPendingOutbox } from './close-worker.js';
import { createDatabase } from './db.js';
import { auctionClosures, auctions, bids, outboxEvents } from './schema.js';

const { db, pool } = createDatabase();
const auctionIds: number[] = [];

afterAll(async () => {
  if (auctionIds.length) await db.delete(auctions).where(inArray(auctions.id, auctionIds));
  await pool.end();
});

async function createExpiredAuction(title: string): Promise<number> {
  const [inserted] = await db.insert(auctions).values({
    sellerName: 'Alex Morgan',
    sellerUserId: 1,
    title,
    category: 'GPUs',
    location: 'Test lab',
    condition: 'Used · Fully tested',
    description: 'Auction worker test fixture.',
    startingPriceCents: 10000,
    endsAt: new Date(Date.now() - 1_000),
  }).returning({ id: auctions.id });
  const id = inserted!.id;
  auctionIds.push(id);
  return id;
}

describe('auction close worker', () => {
  it('records the highest bid, uses newest ID to break ties, and writes one outbox event', async () => {
    const auctionId = await createExpiredAuction(`Tie-break ${Date.now()}`);
    await db.insert(bids).values([
      { auctionId, bidderUserId: 2, bidderName: 'Jordan Lee', amountCents: 15000 },
      { auctionId, bidderUserId: 3, bidderName: 'Riley Chen', amountCents: 15000 },
      { auctionId, bidderUserId: 4, bidderName: 'Casey Patel', amountCents: 12000 },
    ]);

    await Promise.all([processExpiredAuctions(db, 50), processExpiredAuctions(db, 50)]);

    const [closure] = await db.select({
      finalBidCents: auctionClosures.finalBidCents,
      winningBidderUserId: auctionClosures.winningBidderUserId,
      winningBidderName: auctionClosures.winningBidderName,
      bidCount: auctionClosures.bidCount,
    }).from(auctionClosures).where(eq(auctionClosures.auctionId, auctionId));
    expect(closure).toEqual({
      finalBidCents: 15000,
      winningBidderUserId: 3,
      winningBidderName: 'Riley Chen',
      bidCount: 3,
    });

    const outbox = await db.select({ eventType: outboxEvents.eventType, aggregateId: outboxEvents.aggregateId })
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, auctionId));
    expect(outbox).toEqual([{ eventType: 'auction.closed', aggregateId: auctionId }]);
  });

  it('records a no-bid close with no amount or winner', async () => {
    const auctionId = await createExpiredAuction(`No bids ${Date.now()}`);
    await processExpiredAuctions(db, 50);

    const [closure] = await db.select({
      finalBidCents: auctionClosures.finalBidCents,
      winningBidderUserId: auctionClosures.winningBidderUserId,
      winningBidderName: auctionClosures.winningBidderName,
      bidCount: auctionClosures.bidCount,
    }).from(auctionClosures).where(eq(auctionClosures.auctionId, auctionId));
    expect(closure).toEqual({
      finalBidCents: null,
      winningBidderUserId: null,
      winningBidderName: null,
      bidCount: 0,
    });
  });

  it('marks an outbox event published only after the publisher confirms it', async () => {
    const auctionId = await createExpiredAuction(`Publisher ${Date.now()}`);
    await processExpiredAuctions(db, 50);
    const captured: AuctionEvent[] = [];
    const publisher = {
      async publish(event: AuctionEvent) { captured.push(event); },
      async close() {},
    };

    const count = await publishPendingOutbox(db, publisher, 50);

    expect(count).toBeGreaterThanOrEqual(1);
    expect(captured.some((event) => event.type === 'auction.closed' && event.outcome.auctionId === auctionId)).toBe(true);
    const [row] = await db.select({ publishedAt: outboxEvents.publishedAt, attempts: outboxEvents.attempts })
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, auctionId));
    expect(row).toMatchObject({ attempts: 1 });
    expect(row!.publishedAt).toBeInstanceOf(Date);
  });

  it('releases a failed outbox claim for a later retry without marking it published', async () => {
    const auctionId = await createExpiredAuction(`Retry ${Date.now()}`);
    await processExpiredAuctions(db, 50);
    const failingPublisher = {
      async publish() { throw new Error('RabbitMQ unavailable'); },
      async close() {},
    };

    const count = await publishPendingOutbox(db, failingPublisher, 50);

    expect(count).toBe(0);
    const [row] = await db.select({
      publishedAt: outboxEvents.publishedAt,
      claimedUntil: outboxEvents.claimedUntil,
      attempts: outboxEvents.attempts,
      lastError: outboxEvents.lastError,
    }).from(outboxEvents).where(eq(outboxEvents.aggregateId, auctionId));
    expect(row).toMatchObject({ publishedAt: null, claimedUntil: null, attempts: 1, lastError: 'RabbitMQ unavailable' });
  });
});
