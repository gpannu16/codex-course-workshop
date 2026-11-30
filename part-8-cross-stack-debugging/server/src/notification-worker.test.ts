import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

import type { AuctionClosedEvent } from './auction-events.js';
import {
  dismissAuctionResultNotice,
  emitAuctionClosed,
  loadPendingAuctionResultNotices,
  persistAuctionResultNotices,
} from './notification-worker.js';

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgres://auction:auction@127.0.0.1:55432/auction_part_8',
});
const auctionIds: number[] = [];

afterAll(async () => {
  if (auctionIds.length) await pool.query('DELETE FROM auctions WHERE id = ANY($1::integer[])', [auctionIds]);
  await pool.end();
});

async function createClosedEvent(finalBidCents: number | null): Promise<AuctionClosedEvent> {
  const title = `Notification ${Date.now()}-${Math.random()}`;
  const auction = await pool.query<{ id: number }>(
    `INSERT INTO auctions
       (seller_name, seller_user_id, title, category, location, condition, description, starting_price_cents, ends_at)
     VALUES ('Alex Morgan', 1, $1, 'GPUs', 'Test lab', 'Used · Fully tested',
             'Notification worker test fixture.', 10000, clock_timestamp() - interval '1 second')
     RETURNING id`,
    [title],
  );
  const auctionId = auction.rows[0]!.id;
  auctionIds.push(auctionId);
  if (finalBidCents !== null) {
    await pool.query(
      'INSERT INTO bids (auction_id, bidder_user_id, bidder_name, amount_cents) VALUES ($1, 2, \'Jordan Lee\', $2)',
      [auctionId, finalBidCents],
    );
  }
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
      purchaseId: finalBidCents === null ? null : randomUUID(),
    },
  };
  await pool.query(
    `INSERT INTO outbox_events (id, event_type, aggregate_id, payload)
     VALUES ($1, 'auction.closed', $2, $3::jsonb)`,
    [eventId, auctionId, JSON.stringify(event)],
  );
  return event;
}

describe('auction result notices', () => {
  it('creates one seller and one winner notice and handles duplicate RabbitMQ delivery idempotently', async () => {
    const event = await createClosedEvent(15000);

    const firstDelivery = await persistAuctionResultNotices(pool, event);
    const repeatedDelivery = await persistAuctionResultNotices(pool, event);

    expect(firstDelivery).toHaveLength(2);
    expect(firstDelivery.map((notice) => notice.role).sort()).toEqual(['seller', 'winner']);
    expect(repeatedDelivery).toEqual(firstDelivery);
    expect(firstDelivery.every((notice) => notice.finalBidCents === 15000)).toBe(true);
  });

  it('notifies only the seller when an auction closes without bids', async () => {
    const event = await createClosedEvent(null);

    const notices = await persistAuctionResultNotices(pool, event);

    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ role: 'seller', recipientUserId: 1, finalBidCents: null });
  });

  it('sends the final auction snapshot to subscribed clients when an auction closes', async () => {
    const event = await createClosedEvent(15000);
    const emissions: Array<{ room: string; event: string; payload: unknown }> = [];
    const io = {
      to(room: string) {
        return {
          emit(name: string, payload: unknown) {
            emissions.push({ room, event: name, payload });
          },
        };
      },
    };

    await emitAuctionClosed(pool, io as never, event);

    expect(emissions.find(({ room, event: name }) => room === `auction:${event.outcome.auctionId}` && name === 'auction.updated')?.payload)
      .toMatchObject({
        id: event.outcome.auctionId,
        isEnded: true,
        currentBidderId: event.outcome.winningBidderUserId,
        currentBidCents: event.outcome.finalBidCents,
      });
  });

  it('replays pending notices and persists an idempotent dismissal for the recipient', async () => {
    const event = await createClosedEvent(15000);
    const [sellerNotice, winnerNotice] = await persistAuctionResultNotices(pool, event);
    expect(sellerNotice).toBeDefined();
    expect(winnerNotice).toBeDefined();
    const pendingForSeller = await loadPendingAuctionResultNotices(pool, 1);
    expect(pendingForSeller).toContainEqual(sellerNotice);

    expect(await dismissAuctionResultNotice(pool, 3, sellerNotice!.id)).toBe(false);
    expect(await dismissAuctionResultNotice(pool, 1, sellerNotice!.id)).toBe(true);
    expect(await dismissAuctionResultNotice(pool, 1, sellerNotice!.id)).toBe(true);
    expect(await loadPendingAuctionResultNotices(pool, 1)).not.toContainEqual(sellerNotice);
    expect(await loadPendingAuctionResultNotices(pool, 2)).toContainEqual(winnerNotice);
  });
});
