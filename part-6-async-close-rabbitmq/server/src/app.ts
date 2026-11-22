import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import { and, count, desc, eq, max, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';

import { createDatabase, type DatabaseSession } from './db.js';
import { auctions, bids, users } from './schema.js';
import { RabbitAuctionEventPublisher, type AuctionEventPublisher } from './auction-events.js';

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

export type AuctionRow = {
  id: number;
  sellerName: string;
  sellerUserId: number | null;
  title: string;
  category: string;
  location: string;
  condition: string;
  description: string;
  startingPriceCents: number;
  createdAt: Date;
  endsAt: Date;
  currentBidCents: number;
  currentBidder: string | null;
  currentBidderId: number | null;
  bidCount: number;
  isEnded: boolean;
};

export type BidHistoryRow = {
  id: number;
  bidderName: string;
  amountCents: number;
  createdAt: Date;
};

async function loadAuctionRows(database: DatabaseSession, filter?: SQL<unknown>): Promise<AuctionRow[]> {
  const seller = alias(users, 'seller');
  const bidder = alias(users, 'latest_bidder');
  const latestBids = database.selectDistinctOn([bids.auctionId], {
    auctionId: bids.auctionId,
    amountCents: bids.amountCents,
    bidderName: bids.bidderName,
    bidderUserId: bids.bidderUserId,
    displayName: bidder.displayName,
  })
    .from(bids)
    .leftJoin(bidder, eq(bidder.id, bids.bidderUserId))
    .orderBy(bids.auctionId, desc(bids.amountCents), desc(bids.id))
    .as('latest_bids');
  const bidCounts = database.select({ auctionId: bids.auctionId, bidCount: count().as('bid_count') })
    .from(bids)
    .groupBy(bids.auctionId)
    .as('bid_counts');

  const rows = await database.select({
    id: auctions.id,
    sellerName: auctions.sellerName,
    sellerDisplayName: seller.displayName,
    sellerUserId: auctions.sellerUserId,
    title: auctions.title,
    category: auctions.category,
    location: auctions.location,
    condition: auctions.condition,
    description: auctions.description,
    startingPriceCents: auctions.startingPriceCents,
    createdAt: auctions.createdAt,
    endsAt: auctions.endsAt,
    latestBidCents: latestBids.amountCents,
    latestBidderName: latestBids.bidderName,
    latestBidderDisplayName: latestBids.displayName,
    latestBidderId: latestBids.bidderUserId,
    bidCount: bidCounts.bidCount,
  })
    .from(auctions)
    .leftJoin(seller, eq(seller.id, auctions.sellerUserId))
    .leftJoin(latestBids, eq(latestBids.auctionId, auctions.id))
    .leftJoin(bidCounts, eq(bidCounts.auctionId, auctions.id))
    .where(filter)
    .orderBy(desc(auctions.createdAt), desc(auctions.id));

  const now = new Date();
  return rows.map((row) => ({
    id: row.id,
    sellerName: row.sellerDisplayName ?? row.sellerName,
    sellerUserId: row.sellerUserId,
    title: row.title,
    category: row.category,
    location: row.location,
    condition: row.condition,
    description: row.description,
    startingPriceCents: row.startingPriceCents,
    createdAt: row.createdAt,
    endsAt: row.endsAt,
    currentBidCents: row.latestBidCents ?? row.startingPriceCents,
    currentBidder: row.latestBidderDisplayName ?? row.latestBidderName,
    currentBidderId: row.latestBidderId,
    bidCount: row.bidCount ?? 0,
    isEnded: row.endsAt <= now,
  }));
}

export async function loadAuction(database: DatabaseSession, id: number): Promise<AuctionRow | undefined> {
  const rows = await loadAuctionRows(database, eq(auctions.id, id));
  return rows[0];
}

export async function loadBidHistory(database: DatabaseSession, auctionId: number): Promise<BidHistoryRow[]> {
  const bidder = alias(users, 'bidder');
  const rows = await database.select({
    id: bids.id,
    bidderName: bids.bidderName,
    bidderDisplayName: bidder.displayName,
    amountCents: bids.amountCents,
    createdAt: bids.createdAt,
  })
    .from(bids)
    .leftJoin(bidder, eq(bidder.id, bids.bidderUserId))
    .where(eq(bids.auctionId, auctionId))
    .orderBy(desc(bids.createdAt), desc(bids.id));

  return rows.map((row) => ({
    id: row.id,
    bidderName: row.bidderDisplayName ?? row.bidderName,
    amountCents: row.amountCents,
    createdAt: row.createdAt,
  }));
}

export type AuctionDetailSnapshot = ReturnType<typeof serializeAuction>;

export function serializeAuction(row: AuctionRow, bidHistory?: BidHistoryRow[]) {
  return {
    id: row.id,
    slug: `posted-${row.id}`,
    sellerName: row.sellerName,
    sellerUserId: row.sellerUserId,
    title: row.title,
    category: row.category,
    location: row.location,
    condition: row.condition,
    description: row.description,
    startingPriceCents: row.startingPriceCents,
    createdAt: row.createdAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    currentBidCents: row.currentBidCents,
    currentBidder: row.currentBidder,
    currentBidderId: row.currentBidderId,
    minimumBidCents: row.currentBidCents + (row.bidCount > 0 ? 100 : 0),
    bidCount: row.bidCount,
    isEnded: row.isEnded,
    ...(bidHistory ? {
      bidHistory: bidHistory.map((bid) => ({
        id: bid.id,
        bidderName: bid.bidderName,
        amountCents: bid.amountCents,
        createdAt: bid.createdAt.toISOString(),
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

export function buildApp(options: { eventPublisher?: AuctionEventPublisher } = {}) {
  const app = Fastify({ logger: true, requestIdHeader: 'x-request-id' });
  const { db, pool } = createDatabase();
  const eventPublisher = options.eventPublisher ?? new RabbitAuctionEventPublisher();

  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  app.get('/api/health', async (request, reply) => {
    try {
      await db.select({ id: users.id }).from(users).limit(1);
      return { ok: true, db: 'ok', requestId: request.id };
    } catch (error) {
      request.log.error({ err: error }, 'database health check failed');
      return reply.code(503).send({ ok: false, db: 'down', requestId: request.id });
    }
  });

  app.get('/api/users', async (request, reply) => {
    try {
      const result = await db.select({ id: users.id, displayName: users.displayName })
        .from(users)
        .orderBy(users.id);
      return { users: result };
    } catch (error) {
      request.log.error({ err: error }, 'demo users list failed');
      return reply.code(503).send({ error: 'Demo users are temporarily unavailable.' });
    }
  });

  app.get('/api/auctions', async (request, reply) => {
    try {
      const rows = await loadAuctionRows(db);
      return { auctions: rows.map((row) => serializeAuction(row)) };
    } catch (error) {
      request.log.error({ err: error }, 'auction list failed');
      return reply.code(503).send({ error: 'Auctions are temporarily unavailable.' });
    }
  });

  app.get<{ Params: { slug: string } }>('/api/auctions/:slug', async (request, reply) => {
    const id = auctionIdFromSlug(request.params.slug);
    if (id === null) return reply.code(404).send({ error: 'Auction not found.' });

    try {
      const auction = await loadAuction(db, id);
      if (!auction) return reply.code(404).send({ error: 'Auction not found.' });
      const bidHistory = await loadBidHistory(db, id);
      return { auction: serializeAuction(auction, bidHistory) };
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
      const [owner] = await db.select({ displayName: users.displayName })
        .from(users)
        .where(eq(users.id, auction.sellerId))
        .limit(1);
      if (!owner) return reply.code(400).send({ error: 'Choose one of the available demo users.' });

      const [createdId] = await db.insert(auctions).values({
        sellerName: owner.displayName,
        sellerUserId: auction.sellerId,
        title: auction.title,
        category: auction.category,
        location: auction.location,
        condition: auction.condition,
        description: auction.description,
        startingPriceCents: Math.round(auction.startingPrice * 100),
        endsAt: new Date(auction.endsAt),
      }).returning({ id: auctions.id });
      if (!createdId) throw new Error('Auction insert returned no ID.');

      const created = await loadAuction(db, createdId.id);
      if (!created) throw new Error('Created auction could not be loaded.');
      return reply.code(201).send({ auction: serializeAuction(created) });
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
    try {
      const decision = await db.transaction(async (tx) => {
        const [auction] = await tx.select({
          sellerName: auctions.sellerName,
          sellerUserId: auctions.sellerUserId,
          startingPriceCents: auctions.startingPriceCents,
          endsAt: auctions.endsAt,
        })
          .from(auctions)
          .where(eq(auctions.id, id))
          .limit(1)
          .for('update');
        if (!auction) return { kind: 'rejected', status: 404, body: { error: 'Auction not found.' } } as const;

        const [bidder] = await tx.select({ displayName: users.displayName })
          .from(users)
          .where(eq(users.id, bid.bidderId))
          .limit(1);
        if (!bidder) {
          return { kind: 'rejected', status: 400, body: { error: 'Choose one of the available demo users.' } } as const;
        }
        if (auction.sellerUserId === bid.bidderId || (!auction.sellerUserId
          && auction.sellerName.toLocaleLowerCase() === bidder.displayName.toLocaleLowerCase())) {
          return { kind: 'rejected', status: 409, body: { error: 'You cannot bid on your own auction.' } } as const;
        }
        if (auction.endsAt <= new Date()) {
          return {
            kind: 'rejected',
            status: 409,
            body: {
              code: 'AUCTION_CLOSED',
              error: 'This auction has ended and is no longer accepting bids.',
            },
          } as const;
        }

        const [current] = await tx.select({ currentCents: max(bids.amountCents), bidCount: count() })
          .from(bids)
          .where(eq(bids.auctionId, id));
        const currentCents = current?.currentCents ?? auction.startingPriceCents;
        const currentBidCount = current?.bidCount ?? 0;
        if (bid.expectedCurrentBidCents !== currentCents || bid.expectedBidCount !== currentBidCount) {
          return {
            kind: 'rejected',
            status: 409,
            body: { code: 'STALE_BID', error: 'Your bid was based on an older auction state.' },
          } as const;
        }

        const minimumCents = currentCents + (currentBidCount > 0 ? 100 : 0);
        if (amountCents < minimumCents) {
          const minimum = (minimumCents / 100).toFixed(2);
          return { kind: 'rejected', status: 409, body: { error: `Your bid must be at least $${minimum}.` } } as const;
        }

        await tx.insert(bids).values({
          auctionId: id,
          bidderUserId: bid.bidderId,
          bidderName: bidder.displayName,
          amountCents,
        });
        const updated = await loadAuction(tx, id);
        if (!updated) throw new Error('Auction disappeared after a bid was inserted.');
        const bidHistory = await loadBidHistory(tx, id);
        return { kind: 'accepted', auctionSnapshot: serializeAuction(updated, bidHistory) } as const;
      });

      if (decision.kind === 'rejected') {
        return reply.code(decision.status).send(decision.body);
      }

      const auctionSnapshot = decision.auctionSnapshot;
      void eventPublisher.publish({ eventId: randomUUID(), type: 'auction.updated', auction: auctionSnapshot })
        .catch((error: unknown) => request.log.warn({ err: error, auctionId: id }, 'accepted bid update could not be published'));
      return reply.code(201).send({ auction: auctionSnapshot });
    } catch (error) {
      request.log.error({ err: error }, 'bid placement failed');
      return reply.code(503).send({ error: 'Could not place your bid. Please try again.' });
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
