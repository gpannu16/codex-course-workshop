import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

import type { AuctionEvent } from './auction-events.js';
import { processExpiredAuctions, publishPendingOutbox } from './close-worker.js';

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgres://auction:auction@127.0.0.1:55432/auction_part_8',
});
const auctionIds: number[] = [];

afterAll(async () => {
  if (auctionIds.length) await pool.query('DELETE FROM auctions WHERE id = ANY($1::integer[])', [auctionIds]);
  await pool.end();
});

async function createExpiredAuction(title: string): Promise<number> {
  const inserted = await pool.query<{ id: number }>(
    `INSERT INTO auctions
       (seller_name, seller_user_id, title, category, location, condition, description, starting_price_cents, ends_at)
     VALUES ('Alex Morgan', 1, $1, 'GPUs', 'Test lab', 'Used · Fully tested',
             'Auction worker test fixture.', 10000, clock_timestamp() - interval '1 second')
     RETURNING id`,
    [title],
  );
  const id = inserted.rows[0]!.id;
  auctionIds.push(id);
  return id;
}

describe('auction close worker', () => {
  it('records the highest bid, uses newest ID to break ties, and writes one outbox event', async () => {
    const auctionId = await createExpiredAuction(`Tie-break ${Date.now()}`);
    await pool.query(
      `INSERT INTO bids (auction_id, bidder_user_id, bidder_name, amount_cents)
       VALUES ($1, 2, 'Jordan Lee', 15000), ($1, 3, 'Riley Chen', 15000), ($1, 4, 'Casey Patel', 12000)`,
      [auctionId],
    );

    await Promise.all([processExpiredAuctions(pool, 50), processExpiredAuctions(pool, 50)]);

    const closure = await pool.query<{
      final_bid_cents: number;
      winning_bidder_user_id: number;
      winning_bidder_name: string;
      bid_count: number;
    }>(
      'SELECT final_bid_cents, winning_bidder_user_id, winning_bidder_name, bid_count FROM auction_closures WHERE auction_id = $1',
      [auctionId],
    );
    expect(closure.rows).toEqual([{
      final_bid_cents: 15000,
      winning_bidder_user_id: 3,
      winning_bidder_name: 'Riley Chen',
      bid_count: 3,
    }]);

    const purchases = await pool.query(
      'SELECT winning_bidder_user_id, amount_cents, status FROM auction_purchases WHERE auction_id = $1', [auctionId],
    );
    expect(purchases.rows).toEqual([{ winning_bidder_user_id: 3, amount_cents: 15000, status: 'pending' }]);

    const outbox = await pool.query<{ count: number; event_type: string; auction_id: number }>(
      `SELECT count(*)::integer AS count, min(event_type) AS event_type, min(aggregate_id)::integer AS auction_id
       FROM outbox_events WHERE aggregate_id = $1`,
      [auctionId],
    );
    expect(outbox.rows[0]).toMatchObject({ count: 1, event_type: 'auction.closed', auction_id: auctionId });
  });

  it('records a no-bid close with no amount or winner', async () => {
    const auctionId = await createExpiredAuction(`No bids ${Date.now()}`);
    await processExpiredAuctions(pool, 50);

    const closure = await pool.query(
      'SELECT final_bid_cents, winning_bidder_user_id, winning_bidder_name, bid_count FROM auction_closures WHERE auction_id = $1',
      [auctionId],
    );
    expect(closure.rows).toEqual([{
      final_bid_cents: null,
      winning_bidder_user_id: null,
      winning_bidder_name: null,
      bid_count: 0,
    }]);
    const purchase = await pool.query('SELECT 1 FROM auction_purchases WHERE auction_id = $1', [auctionId]);
    expect(purchase.rowCount).toBe(0);
  });

  it('marks an outbox event published only after the publisher confirms it', async () => {
    const auctionId = await createExpiredAuction(`Publisher ${Date.now()}`);
    await processExpiredAuctions(pool, 50);
    const captured: AuctionEvent[] = [];
    const publisher = {
      async publish(event: AuctionEvent) { captured.push(event); },
      async close() {},
    };

    const count = await publishPendingOutbox(pool, publisher, 50);

    expect(count).toBeGreaterThanOrEqual(1);
    expect(captured.some((event) => event.type === 'auction.closed' && event.outcome.auctionId === auctionId)).toBe(true);
    const row = await pool.query<{ published_at: Date | null; attempts: number }>(
      'SELECT published_at, attempts FROM outbox_events WHERE aggregate_id = $1', [auctionId],
    );
    expect(row.rows[0]).toMatchObject({ attempts: 1 });
    expect(row.rows[0]!.published_at).toBeInstanceOf(Date);
  });

  it('releases a failed outbox claim for a later retry without marking it published', async () => {
    const auctionId = await createExpiredAuction(`Retry ${Date.now()}`);
    await processExpiredAuctions(pool, 50);
    const failingPublisher = {
      async publish() { throw new Error('RabbitMQ unavailable'); },
      async close() {},
    };

    const count = await publishPendingOutbox(pool, failingPublisher, 50);

    expect(count).toBe(0);
    const row = await pool.query<{ published_at: Date | null; claimed_until: Date | null; attempts: number; last_error: string }>(
      'SELECT published_at, claimed_until, attempts, last_error FROM outbox_events WHERE aggregate_id = $1',
      [auctionId],
    );
    expect(row.rows[0]).toMatchObject({ published_at: null, claimed_until: null, attempts: 1, last_error: 'RabbitMQ unavailable' });
  });
});
