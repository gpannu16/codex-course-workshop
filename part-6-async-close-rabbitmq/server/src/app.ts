import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import pg, { type PoolClient } from 'pg';
import { z } from 'zod';

import { RabbitAuctionEventPublisher, type AuctionEventPublisher } from './auction-events.js';

const connectionString = process.env.DATABASE_URL ?? 'postgres://auction:auction@localhost:55436/auction_part_6';

const priceSchema = z.number().finite().positive().max(21_474_836.47)
  .refine((value) => Number.isInteger(value * 100), 'Use a price in USD with no more than two decimal places');

const createAuctionSchema = z.object({
  sellerId: z.number().int().positive(),
  title: z.string().trim().min(3).max(120),
  category: z.string().trim().min(1).max(40),
  location: z.string().trim().min(1).max(120),
  condition: z.string().trim().min(1).max(80),
  description: z.string().trim().min(10).max(2000),
  startingPrice: priceSchema,
  endsAt: z.string().datetime({ offset: true }).refine(
    (value) => Date.parse(value) >= Date.now() + 30 * 60 * 1000,
    'Choose a closing time at least 30 minutes from now',
  ),
});

const createBidSchema = z.object({
  bidderId: z.number().int().positive(),
  bidAmount: priceSchema,
  expectedCurrentBidCents: z.number().int().nonnegative(),
  expectedBidCount: z.number().int().nonnegative(),
});

type AuctionRow = {
  id: number;
  seller_name: string;
  seller_user_id: number | null;
  title: string;
  category: string;
  location: string;
  condition: string;
  description: string;
  starting_price_cents: number;
  created_at: Date;
  ends_at: Date;
  current_bid_cents: number;
  current_bidder: string | null;
  current_bidder_id: number | null;
  bid_count: number;
  is_ended: boolean;
};

type BidHistoryRow = {
  id: number;
  bidder_name: string;
  amount_cents: number;
  created_at: Date;
};

const auctionSelect = `
  SELECT a.id, COALESCE(seller.display_name, a.seller_name) AS seller_name,
         a.seller_user_id, a.title, a.category, a.condition, a.description,
         a.location, a.starting_price_cents, a.created_at, a.ends_at,
         COALESCE(latest.amount_cents, a.starting_price_cents)::integer AS current_bid_cents,
         latest.bidder_name AS current_bidder,
         latest.bidder_user_id AS current_bidder_id,
         (SELECT count(*)::integer FROM bids b WHERE b.auction_id = a.id) AS bid_count,
         a.ends_at <= now() AS is_ended
  FROM auctions a
  LEFT JOIN users seller ON seller.id = a.seller_user_id
  LEFT JOIN LATERAL (
    SELECT b.bidder_user_id, COALESCE(u.display_name, b.bidder_name) AS bidder_name, b.amount_cents
    FROM bids b LEFT JOIN users u ON u.id = b.bidder_user_id
    WHERE b.auction_id = a.id
    ORDER BY b.amount_cents DESC, b.id DESC LIMIT 1
  ) latest ON true`;

export function serializeAuction(row: AuctionRow, bidHistory?: BidHistoryRow[]) {
  return {
    id: row.id,
    slug: `posted-${row.id}`,
    sellerName: row.seller_name,
    sellerUserId: row.seller_user_id,
    title: row.title,
    category: row.category,
    location: row.location,
    condition: row.condition,
    description: row.description,
    startingPriceCents: row.starting_price_cents,
    createdAt: row.created_at.toISOString(),
    endsAt: row.ends_at.toISOString(),
    currentBidCents: row.current_bid_cents,
    currentBidder: row.current_bidder,
    currentBidderId: row.current_bidder_id,
    minimumBidCents: row.current_bid_cents + (row.bid_count > 0 ? 100 : 0),
    bidCount: row.bid_count,
    isEnded: row.is_ended,
    ...(bidHistory ? {
      bidHistory: bidHistory.map((bid) => ({
        id: bid.id,
        bidderName: bid.bidder_name,
        amountCents: bid.amount_cents,
        createdAt: bid.created_at.toISOString(),
      })),
    } : {}),
  };
}

export function auctionIdFromSlug(slug: string): number | null {
  const match = /^posted-(\d+)$/.exec(slug);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export async function loadAuction(client: Pick<PoolClient, 'query'>, id: number) {
  const result = await client.query<AuctionRow>(`${auctionSelect} WHERE a.id = $1`, [id]);
  return result.rows[0];
}

export async function loadBidHistory(client: Pick<PoolClient, 'query'>, auctionId: number) {
  const result = await client.query<BidHistoryRow>(
    `SELECT b.id, COALESCE(u.display_name, b.bidder_name) AS bidder_name,
            b.amount_cents, b.created_at
     FROM bids b
     LEFT JOIN users u ON u.id = b.bidder_user_id
     WHERE b.auction_id = $1
     ORDER BY b.created_at DESC, b.id DESC`,
    [auctionId],
  );
  return result.rows;
}

export type AuctionDetailSnapshot = ReturnType<typeof serializeAuction>;

export function buildApp(options: { eventPublisher?: AuctionEventPublisher } = {}) {
  const app = Fastify({ logger: true, requestIdHeader: 'x-request-id' });
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 1000 });
  const eventPublisher = options.eventPublisher ?? new RabbitAuctionEventPublisher();

  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  app.get('/api/health', async (request, reply) => {
    try {
      await pool.query('SELECT 1');
      return { ok: true, db: 'ok', requestId: request.id };
    } catch (error) {
      request.log.error({ err: error }, 'database health check failed');
      return reply.code(503).send({ ok: false, db: 'down', requestId: request.id });
    }
  });

  app.get('/api/users', async (request, reply) => {
    try {
      const result = await pool.query<{ id: number; display_name: string }>(
        'SELECT id, display_name FROM users ORDER BY id',
      );
      return { users: result.rows.map((user) => ({ id: user.id, displayName: user.display_name })) };
    } catch (error) {
      request.log.error({ err: error }, 'demo users list failed');
      return reply.code(503).send({ error: 'Demo users are temporarily unavailable.' });
    }
  });

  app.get('/api/auctions', async (request, reply) => {
    try {
      const result = await pool.query<AuctionRow>(`${auctionSelect} ORDER BY a.created_at DESC, a.id DESC`);
      return { auctions: result.rows.map((row) => serializeAuction(row)) };
    } catch (error) {
      request.log.error({ err: error }, 'auction list failed');
      return reply.code(503).send({ error: 'Auctions are temporarily unavailable.' });
    }
  });

  app.get<{ Params: { slug: string } }>('/api/auctions/:slug', async (request, reply) => {
    const id = auctionIdFromSlug(request.params.slug);
    if (id === null) return reply.code(404).send({ error: 'Auction not found.' });

    try {
      const result = await pool.query<AuctionRow>(`${auctionSelect} WHERE a.id = $1`, [id]);
      if (!result.rowCount) return reply.code(404).send({ error: 'Auction not found.' });
      const bidHistory = await loadBidHistory(pool, id);
      return { auction: serializeAuction(result.rows[0]!, bidHistory) };
    } catch (error) {
      request.log.error({ err: error }, 'auction detail failed');
      return reply.code(503).send({ error: 'Auction is temporarily unavailable.' });
    }
  });

  app.post('/api/auctions', async (request, reply) => {
    const parsed = createAuctionSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Check the listing details and try again.', issues: parsed.error.issues });
    }

    const auction = parsed.data;
    try {
      const owner = await pool.query<{ display_name: string }>('SELECT display_name FROM users WHERE id = $1', [auction.sellerId]);
      if (!owner.rowCount) return reply.code(400).send({ error: 'Choose one of the available demo users.' });
      const result = await pool.query<{ id: number }>(
        `INSERT INTO auctions
          (seller_name, seller_user_id, title, category, location, condition, description, starting_price_cents, ends_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz)
         RETURNING id`,
        [owner.rows[0]!.display_name, auction.sellerId, auction.title, auction.category, auction.location,
          auction.condition, auction.description, Math.round(auction.startingPrice * 100), auction.endsAt],
      );
      const created = await pool.query<AuctionRow>(`${auctionSelect} WHERE a.id = $1`, [result.rows[0]!.id]);
      return reply.code(201).send({ auction: serializeAuction(created.rows[0]!) });
    } catch (error) {
      request.log.error({ err: error }, 'auction creation failed');
      return reply.code(503).send({ error: 'Could not save the listing. Please try again.' });
    }
  });

  app.post<{ Params: { slug: string } }>('/api/auctions/:slug/bids', async (request, reply) => {
    const id = auctionIdFromSlug(request.params.slug);
    if (id === null) return reply.code(404).send({ error: 'Auction not found.' });
    const parsed = createBidSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Enter your name and a bid with no more than two decimal places.', issues: parsed.error.issues });
    }

    const bid = parsed.data;
    const amountCents = Math.round(bid.bidAmount * 100);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const auctionResult = await client.query<{
        seller_name: string;
        seller_user_id: number | null;
        starting_price_cents: number;
        ends_at: Date;
      }>('SELECT seller_name, seller_user_id, starting_price_cents, ends_at FROM auctions WHERE id = $1 FOR UPDATE', [id]);

      if (!auctionResult.rowCount) {
        await client.query('ROLLBACK');
        return reply.code(404).send({ error: 'Auction not found.' });
      }

      const auction = auctionResult.rows[0]!;
      const bidderResult = await client.query<{ display_name: string }>('SELECT display_name FROM users WHERE id = $1', [bid.bidderId]);
      if (!bidderResult.rowCount) {
        await client.query('ROLLBACK');
        return reply.code(400).send({ error: 'Choose one of the available demo users.' });
      }
      const bidderName = bidderResult.rows[0]!.display_name;
      if (auction.seller_user_id === bid.bidderId || (!auction.seller_user_id && auction.seller_name.toLocaleLowerCase() === bidderName.toLocaleLowerCase())) {
        await client.query('ROLLBACK');
        return reply.code(409).send({ error: 'You cannot bid on your own auction.' });
      }
      const closeCheck = await client.query<{ is_ended: boolean }>(
        'SELECT $1::timestamptz <= clock_timestamp() AS is_ended',
        [auction.ends_at],
      );
      if (closeCheck.rows[0]!.is_ended) {
        await client.query('ROLLBACK');
        return reply.code(409).send({
          code: 'AUCTION_CLOSED',
          error: 'This auction has ended and is no longer accepting bids.',
        });
      }

      const currentResult = await client.query<{ amount_cents: number | null; bid_count: number }>(
        `SELECT (SELECT amount_cents FROM bids WHERE auction_id = $1 ORDER BY amount_cents DESC, id DESC LIMIT 1)::integer AS amount_cents,
                (SELECT count(*)::integer FROM bids WHERE auction_id = $1) AS bid_count`,
        [id],
      );
      const currentCents = currentResult.rows[0]?.amount_cents ?? auction.starting_price_cents;
      const currentBidCount = currentResult.rows[0]?.bid_count ?? 0;
      if (bid.expectedCurrentBidCents !== currentCents || bid.expectedBidCount !== currentBidCount) {
        await client.query('ROLLBACK');
        return reply.code(409).send({
          code: 'STALE_BID',
          error: 'Your bid was based on an older auction state.',
        });
      }

      const minimumCents = currentCents + (currentBidCount > 0 ? 100 : 0);
      if (amountCents < minimumCents) {
        await client.query('ROLLBACK');
        const minimum = (minimumCents / 100).toFixed(2);
        return reply.code(409).send({ error: `Your bid must be at least $${minimum}.` });
      }

      await client.query(
        'INSERT INTO bids (auction_id, bidder_user_id, bidder_name, amount_cents) VALUES ($1, $2, $3, $4)',
        [id, bid.bidderId, bidderName, amountCents],
      );
      const updated = await loadAuction(client, id);
      const bidHistory = await loadBidHistory(client, id);
      await client.query('COMMIT');
      const auctionSnapshot = serializeAuction(updated!, bidHistory);
      void eventPublisher.publish({ eventId: randomUUID(), type: 'auction.updated', auction: auctionSnapshot })
        .catch((error: unknown) => request.log.warn({ err: error, auctionId: id }, 'accepted bid update could not be published'));
      return reply.code(201).send({ auction: auctionSnapshot });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      request.log.error({ err: error }, 'bid placement failed');
      return reply.code(503).send({ error: 'Could not place your bid. Please try again.' });
    } finally {
      client.release();
    }
  });

  app.addHook('onClose', async () => {
    await Promise.all([
      eventPublisher.close().catch(() => undefined),
      pool.end(),
    ]);
  });
  return app;
}
