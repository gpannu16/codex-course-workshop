import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';

import type { AuctionClosedEvent } from './auction-events.js';
import { createDatabase } from './db.js';
import { auctions, outboxEvents } from './schema.js';
import {
  dismissAuctionResultNotice,
  loadPendingAuctionResultNotices,
  persistAuctionResultNotices,
} from './notification-worker.js';

const { db, pool } = createDatabase();
const auctionIds: number[] = [];

afterAll(async () => {
  if (auctionIds.length) await db.delete(auctions).where(inArray(auctions.id, auctionIds));
  await pool.end();
});

async function createClosedEvent(finalBidCents: number | null): Promise<AuctionClosedEvent> {
  const title = `Notification ${Date.now()}-${Math.random()}`;
  const [auction] = await db.insert(auctions).values({
    sellerName: 'Alex Morgan',
    sellerUserId: 1,
    title,
    category: 'GPUs',
    location: 'Test lab',
    condition: 'Used · Fully tested',
    description: 'Notification worker test fixture.',
    startingPriceCents: 10000,
    endsAt: new Date(Date.now() - 1_000),
  }).returning({ id: auctions.id });
  const auctionId = auction!.id;
  auctionIds.push(auctionId);
  const eventId = randomUUID();
  const event: AuctionClosedEvent = {
    eventId,
    type: 'auction.closed',
    outcome: {
      auctionId,
      slug: `posted-${auctionId}`,
      title,
      sellerUserId: 1,
      sellerName: 'Alex Morgan',
      closedAt: new Date().toISOString(),
      finalBidCents,
      winningBidderUserId: finalBidCents === null ? null : 2,
      winningBidderName: finalBidCents === null ? null : 'Jordan Lee',
      bidCount: finalBidCents === null ? 0 : 1,
    },
  };
  await db.insert(outboxEvents).values({
    id: eventId,
    eventType: 'auction.closed',
    aggregateId: auctionId,
    payload: event,
  });
  return event;
}

describe('auction result notices', () => {
  it('creates one seller and one winner notice and handles duplicate RabbitMQ delivery idempotently', async () => {
    const event = await createClosedEvent(15000);

    const firstDelivery = await persistAuctionResultNotices(db, event);
    const repeatedDelivery = await persistAuctionResultNotices(db, event);

    expect(firstDelivery).toHaveLength(2);
    expect(firstDelivery.map((notice) => notice.role).sort()).toEqual(['seller', 'winner']);
    expect(repeatedDelivery).toEqual(firstDelivery);
    expect(firstDelivery.every((notice) => notice.finalBidCents === 15000)).toBe(true);
  });

  it('notifies only the seller when an auction closes without bids', async () => {
    const event = await createClosedEvent(null);

    const notices = await persistAuctionResultNotices(db, event);

    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ role: 'seller', recipientUserId: 1, finalBidCents: null });
  });

  it('replays pending notices and persists an idempotent dismissal for the recipient', async () => {
    const event = await createClosedEvent(15000);
    const [sellerNotice, winnerNotice] = await persistAuctionResultNotices(db, event);
    expect(sellerNotice).toBeDefined();
    expect(winnerNotice).toBeDefined();
    const pendingForSeller = await loadPendingAuctionResultNotices(db, 1);
    expect(pendingForSeller).toContainEqual(sellerNotice);

    expect(await dismissAuctionResultNotice(db, 3, sellerNotice!.id)).toBe(false);
    expect(await dismissAuctionResultNotice(db, 1, sellerNotice!.id)).toBe(true);
    expect(await dismissAuctionResultNotice(db, 1, sellerNotice!.id)).toBe(true);
    expect(await loadPendingAuctionResultNotices(db, 1)).not.toContainEqual(sellerNotice);
    expect(await loadPendingAuctionResultNotices(db, 2)).toContainEqual(winnerNotice);
  });
});
