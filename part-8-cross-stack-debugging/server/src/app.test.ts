import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import type { AuctionEvent } from './auction-events.js';
import { buildApp } from './app.js';

const publishedEvents: AuctionEvent[] = [];
let publisherUnavailable = false;
const app = buildApp({
  eventPublisher: {
    async publish(event) {
      if (publisherUnavailable) throw new Error('RabbitMQ unavailable in this test.');
      publishedEvents.push(event);
    },
    async close() {},
  },
});
const testPool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgres://auction:auction@127.0.0.1:55432/auction_part_8',
});
const testAuctionIds: number[] = [];

beforeAll(async () => {
  await app.listen({ host: '127.0.0.1', port: 0 });
});

afterAll(async () => {
  await app.close();
  if (testAuctionIds.length) {
    await testPool.query('DELETE FROM auctions WHERE id = ANY($1::integer[])', [testAuctionIds]);
  }
  await testPool.end();
});

async function createBidAuction() {
  const response = await app.inject({
    method: 'POST',
    url: '/api/auctions',
    payload: {
      sellerId: 1,
      title: `Bid test item ${Date.now()}-${Math.random()}`,
      category: 'GPUs',
      location: 'Austin, TX',
      condition: 'Used · Fully tested',
      description: 'A listing created for bid route verification.',
      startingPrice: 125.5,
      endsAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
    },
  });
  expect(response.statusCode).toBe(201);
  const auction = response.json().auction as { id: number; slug: string };
  testAuctionIds.push(auction.id);
  return auction;
}

describe('GET /api/users', () => {
  it('returns the ten seeded demo users', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/users' });
    expect(response.statusCode).toBe(200);
    expect(response.json().users).toHaveLength(10);
    expect(response.json().users[0]).toMatchObject({ id: 1, displayName: 'Alex Morgan' });
  });
});

describe('GET /api/health', () => {
  it('reports a healthy database', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/health' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ ok: true, db: 'ok' });
  });
});

describe('auction listings', () => {
  it('creates a listing in PostgreSQL and returns it from browse and detail routes', async () => {
    const suffix = `${Date.now()}`;
    const create = await app.inject({
      method: 'POST',
      url: '/api/auctions',
      payload: {
        sellerId: 1,
        title: `Bench-tested accelerator ${suffix}`,
        category: 'GPUs',
        location: 'Austin, TX',
        condition: 'Used · Fully tested',
        description: 'A tested accelerator with the original protective carrier.',
        startingPrice: 125.5,
        endsAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
      },
    });

    expect(create.statusCode).toBe(201);
    const created = create.json().auction;
    testAuctionIds.push(created.id);
    expect(created).toMatchObject({ sellerName: 'Alex Morgan', sellerUserId: 1, location: 'Austin, TX', startingPriceCents: 12550, bidCount: 0 });

    const list = await app.inject({ method: 'GET', url: '/api/auctions' });
    expect(list.statusCode).toBe(200);
    expect(list.json().auctions).toContainEqual(expect.objectContaining({ id: created.id, title: `Bench-tested accelerator ${suffix}` }));

    const detail = await app.inject({ method: 'GET', url: `/api/auctions/${created.slug}` });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().auction).toMatchObject({ id: created.id, startingPriceCents: 12550 });
  });

  it('rejects invalid listing data at the API boundary', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auctions',
      payload: { sellerId: 1, title: 'No', startingPrice: 12.345, endsAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString() },
    });
    expect(response.statusCode).toBe(400);
  });

  it('rejects a closing time less than 30 minutes away', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auctions',
      payload: {
        sellerId: 1,
        title: 'Closing too soon',
        category: 'GPUs',
        location: 'Austin, TX',
        condition: 'Used · Fully tested',
        description: 'This closing time does not meet the minimum window.',
        startingPrice: 100,
        endsAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      },
    });
    expect(response.statusCode).toBe(400);
  });
});

describe('auction event publication', () => {
  it('publishes the canonical snapshot for an accepted bid after commit', async () => {
    const auction = await createBidAuction();
    const eventCount = publishedEvents.length;
    const bidResponse = await app.inject({
      method: 'POST',
      url: `/api/auctions/${auction.slug}/bids`,
      payload: { bidderId: 2, bidAmount: 125.5, expectedCurrentBidCents: 12550, expectedBidCount: 0 },
    });
    expect(bidResponse.statusCode).toBe(201);

    await vi.waitFor(() => expect(publishedEvents).toHaveLength(eventCount + 1));
    expect(publishedEvents[eventCount]).toMatchObject({
      type: 'auction.updated',
      auction: {
        id: auction.id,
        bidCount: 1,
        currentBidCents: 12550,
        currentBidder: 'Jordan Lee',
        bidHistory: [expect.objectContaining({ bidderName: 'Jordan Lee', amountCents: 12550 })],
      },
    });
    const committedBidCount = await testPool.query<{ count: number }>(
      'SELECT count(*)::integer AS count FROM bids WHERE auction_id = $1', [auction.id],
    );
    expect(committedBidCount.rows[0]!.count).toBe(1);
  });

  it('keeps an accepted bid when RabbitMQ publishing fails', async () => {
    const auction = await createBidAuction();
    publisherUnavailable = true;
    try {
      const response = await app.inject({
        method: 'POST',
        url: `/api/auctions/${auction.slug}/bids`,
        payload: { bidderId: 2, bidAmount: 125.5, expectedCurrentBidCents: 12550, expectedBidCount: 0 },
      });
      expect(response.statusCode).toBe(201);
      const committed = await testPool.query<{ count: number }>(
        'SELECT count(*)::integer AS count FROM bids WHERE auction_id = $1', [auction.id],
      );
      expect(committed.rows[0]!.count).toBe(1);
    } finally {
      publisherUnavailable = false;
    }
  });
});

describe('auction bids', () => {
  it('stores valid bids and returns the updated amount, bidder, and count', async () => {
    const auction = await createBidAuction();

    const first = await app.inject({
      method: 'POST', url: `/api/auctions/${auction.slug}/bids`,
      payload: { bidderId: 2, bidAmount: 125.5, expectedCurrentBidCents: 12550, expectedBidCount: 0 },
    });
    expect(first.statusCode).toBe(201);
    expect(first.json().auction).toMatchObject({ currentBidCents: 12550, currentBidder: 'Jordan Lee', minimumBidCents: 12650, currentBidderId: 2, bidCount: 1 });

    const second = await app.inject({
      method: 'POST', url: `/api/auctions/${auction.slug}/bids`,
      payload: { bidderId: 3, bidAmount: 126.5, expectedCurrentBidCents: 12550, expectedBidCount: 1 },
    });
    expect(second.statusCode).toBe(201);
    expect(second.json().auction).toMatchObject({ currentBidCents: 12650, currentBidder: 'Riley Chen', minimumBidCents: 12750, currentBidderId: 3, bidCount: 2 });
    expect(second.json().auction.bidHistory).toEqual([
      expect.objectContaining({ bidderName: 'Riley Chen', amountCents: 12650, createdAt: expect.any(String) }),
      expect.objectContaining({ bidderName: 'Jordan Lee', amountCents: 12550, createdAt: expect.any(String) }),
    ]);

    const detail = await app.inject({ method: 'GET', url: `/api/auctions/${auction.slug}` });
    expect(detail.json().auction).toMatchObject({
      currentBidCents: 12650,
      currentBidder: 'Riley Chen',
      bidCount: 2,
      bidHistory: [
        expect.objectContaining({ bidderName: 'Riley Chen', amountCents: 12650 }),
        expect.objectContaining({ bidderName: 'Jordan Lee', amountCents: 12550 }),
      ],
    });
  });

  it('serializes simultaneous bids and rejects stale auction state', async () => {
    const auction = await createBidAuction();
    const responses = await Promise.all([2, 3, 4].map((bidderId) => app.inject({
      method: 'POST',
      url: `/api/auctions/${auction.slug}/bids`,
      payload: { bidderId, bidAmount: 125.5, expectedCurrentBidCents: 12550, expectedBidCount: 0 },
    })));

    expect(responses.filter((response) => response.statusCode === 201)).toHaveLength(1);
    const stale = responses.filter((response) => response.statusCode === 409);
    expect(stale).toHaveLength(2);
    for (const response of stale) {
      expect(response.json()).toEqual({ code: 'STALE_BID', error: 'Your bid was based on an older auction state.' });
      expect(response.json()).not.toHaveProperty('minimumBidCents');
    }

    const bids = await testPool.query<{ amount_cents: number; bidder_user_id: number }>(
      'SELECT amount_cents, bidder_user_id FROM bids WHERE auction_id = $1', [auction.id],
    );
    expect(bids.rows).toHaveLength(1);
    expect(bids.rows[0]!.amount_cents).toBe(12550);
    const detail = await app.inject({ method: 'GET', url: `/api/auctions/${auction.slug}` });
    expect(detail.json().auction).toMatchObject({ bidCount: 1, currentBidCents: 12550, currentBidderId: bids.rows[0]!.bidder_user_id });
  });

  it('rejects a seller bid and bids below the starting price or minimum increment', async () => {
    const auction = await createBidAuction();
    const sellerBid = await app.inject({
      method: 'POST', url: `/api/auctions/${auction.slug}/bids`,
      payload: { bidderId: 1, bidAmount: 125.5, expectedCurrentBidCents: 12550, expectedBidCount: 0 },
    });
    expect(sellerBid.statusCode).toBe(409);

    const belowStart = await app.inject({
      method: 'POST', url: `/api/auctions/${auction.slug}/bids`,
      payload: { bidderId: 2, bidAmount: 125.49, expectedCurrentBidCents: 12550, expectedBidCount: 0 },
    });
    expect(belowStart.statusCode).toBe(409);

    const first = await app.inject({
      method: 'POST', url: `/api/auctions/${auction.slug}/bids`,
      payload: { bidderId: 2, bidAmount: 125.5, expectedCurrentBidCents: 12550, expectedBidCount: 0 },
    });
    expect(first.statusCode).toBe(201);

    const belowIncrement = await app.inject({
      method: 'POST', url: `/api/auctions/${auction.slug}/bids`,
      payload: { bidderId: 3, bidAmount: 126.49, expectedCurrentBidCents: 12550, expectedBidCount: 1 },
    });
    expect(belowIncrement.statusCode).toBe(409);
    expect(belowIncrement.json().error).toContain('$126.50');
  });

  it('rejects invalid bidder names and prices', async () => {
    const auction = await createBidAuction();
    const response = await app.inject({
      method: 'POST', url: `/api/auctions/${auction.slug}/bids`,
      payload: { bidderId: -1, bidAmount: 12.345 },
    });
    expect(response.statusCode).toBe(400);
  });

  it('shows an ended auction with its final bid and rejects further bids', async () => {
    const auction = await createBidAuction();
    const finalBid = await app.inject({
      method: 'POST', url: `/api/auctions/${auction.slug}/bids`,
      payload: { bidderId: 2, bidAmount: 125.5, expectedCurrentBidCents: 12550, expectedBidCount: 0 },
    });
    expect(finalBid.statusCode).toBe(201);

    await testPool.query("UPDATE auctions SET ends_at = now() - interval '1 second' WHERE id = $1", [auction.id]);
    const detail = await app.inject({ method: 'GET', url: `/api/auctions/${auction.slug}` });
    expect(detail.json().auction).toMatchObject({
      isEnded: true,
      currentBidCents: 12550,
      currentBidder: 'Jordan Lee',
      bidCount: 1,
      bidHistory: [expect.objectContaining({ bidderName: 'Jordan Lee', amountCents: 12550 })],
    });
    const browse = await app.inject({ method: 'GET', url: '/api/auctions' });
    expect(browse.json().auctions).toContainEqual(expect.objectContaining({ id: auction.id, slug: auction.slug, isEnded: true, bidCount: 1 }));

    const clientClock = vi.spyOn(Date, 'now').mockReturnValue(0);
    let rejected;
    try {
      rejected = await app.inject({
        method: 'POST', url: `/api/auctions/${auction.slug}/bids`,
        payload: { bidderId: 3, bidAmount: 126.5, expectedCurrentBidCents: 12550, expectedBidCount: 1 },
      });
    } finally {
      clientClock.mockRestore();
    }
    expect(rejected.statusCode).toBe(409);
    expect(rejected.json()).toMatchObject({ code: 'AUCTION_CLOSED' });
    expect(rejected.json().error).toContain('auction has ended');
  });
});
