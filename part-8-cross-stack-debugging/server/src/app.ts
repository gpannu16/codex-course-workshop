import Fastify from 'fastify';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import pg, { type Pool, type PoolClient } from 'pg';
import { z } from 'zod';
import { SpanStatusCode, trace } from '@opentelemetry/api';

import { RabbitAuctionEventPublisher, type AuctionEventPublisher } from './auction-events.js';
import {
  StripeServiceClient,
  stripeCompletionEventSchema,
  type CheckoutProvider,
  type StripeCompletionEvent,
} from './stripe-checkout.js';
import { spanLinksFromTraceparent, traceparentFromContext } from './tracing.js';

const connectionString = process.env.DATABASE_URL ?? 'postgres://auction:auction@127.0.0.1:55432/auction_part_8';
const checkoutTracer = trace.getTracer('auction-part-8-purchase');
const auctionTracer = trace.getTracer('auction-part-8-auction');

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: string;
  }
}

const checkoutUserSchema = z.object({ userId: z.number().int().positive() }).strict();
const purchaseQuerySchema = z.object({ userId: z.coerce.number().int().positive() }).strict();

type PurchaseRow = {
  id: string;
  auction_id: number;
  winning_bidder_user_id: number;
  seller_user_id: number | null;
  amount_cents: number;
  status: 'pending' | 'paid';
  stripe_session_id: string | null;
  origin_traceparent: string | null;
  title: string;
  slug: string;
};

type PaymentApplyResult = 'processed' | 'duplicate' | 'not_found' | 'conflict';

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

function validStripeSignature(rawBody: string | undefined, signature: string | undefined, secret: string): boolean {
  if (!rawBody || !signature || !/^[a-f0-9]{64}$/.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const received = Buffer.from(signature, 'hex');
  return received.length === expected.length && timingSafeEqual(received, expected);
}

async function loadPurchase(pool: Pool, auctionId: number): Promise<PurchaseRow | undefined> {
  const result = await pool.query<PurchaseRow>(
    `SELECT p.id, p.auction_id, p.winning_bidder_user_id,
            COALESCE(a.seller_user_id, (
              SELECT u.id FROM users u
              WHERE lower(u.display_name) = lower(a.seller_name)
              ORDER BY u.id LIMIT 1
            )) AS seller_user_id,
            p.amount_cents, p.status, p.stripe_session_id, p.origin_traceparent,
            a.title, 'posted-' || a.id::text AS slug
     FROM auction_purchases p
     JOIN auctions a ON a.id = p.auction_id
     WHERE p.auction_id = $1`,
    [auctionId],
  );
  return result.rows[0];
}

async function applyStripeCompletion(pool: Pool, event: StripeCompletionEvent): Promise<PaymentApplyResult> {
  const payment = event.data.object;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const purchaseResult = await client.query<Pick<PurchaseRow, 'id' | 'amount_cents' | 'status' | 'stripe_session_id'>>(
      `SELECT id, amount_cents, status, stripe_session_id
       FROM auction_purchases
       WHERE id = $1
       FOR UPDATE`,
      [payment.client_reference_id],
    );
    const purchase = purchaseResult.rows[0];
    if (!purchase) {
      await client.query('ROLLBACK');
      return 'not_found';
    }
    if (payment.amount_total !== purchase.amount_cents || payment.currency !== 'usd' || purchase.stripe_session_id !== payment.id) {
      await client.query('ROLLBACK');
      return 'conflict';
    }

    const receiptResult = await client.query<{ event_id: string; purchase_id: string; stripe_session_id: string }>(
      `SELECT event_id, purchase_id, stripe_session_id
       FROM stripe_webhook_receipts
       WHERE event_id = $1 OR purchase_id = $2 OR stripe_session_id = $3
       FOR UPDATE`,
      [event.eventId, purchase.id, payment.id],
    );
    if (receiptResult.rows.some((receipt) => receipt.purchase_id !== purchase.id || receipt.stripe_session_id !== payment.id)) {
      await client.query('ROLLBACK');
      return 'conflict';
    }

    if (purchase.status === 'paid') {
      if (receiptResult.rowCount) {
        await client.query('COMMIT');
        return 'duplicate';
      }
      await client.query('ROLLBACK');
      return 'conflict';
    }

    if (!receiptResult.rowCount) {
      await client.query(
        `INSERT INTO stripe_webhook_receipts (event_id, purchase_id, stripe_session_id)
         VALUES ($1, $2, $3)`,
        [event.eventId, purchase.id, payment.id],
      );
    }
    await client.query(
      `UPDATE auction_purchases
       SET status = 'paid', paid_at = clock_timestamp()
       WHERE id = $1 AND status = 'pending'`,
      [purchase.id],
    );
    await client.query('COMMIT');
    return 'processed';
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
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

export function buildApp(options: {
  eventPublisher?: AuctionEventPublisher;
  stripeClient?: CheckoutProvider;
  webhookSecret?: string;
  webBaseUrl?: string;
} = {}) {
  const app = Fastify({ logger: true, requestIdHeader: 'x-request-id' });
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 5000 });
  const eventPublisher = options.eventPublisher ?? new RabbitAuctionEventPublisher();
  const stripeClient = options.stripeClient ?? new StripeServiceClient();
  const webhookSecret = options.webhookSecret ?? process.env.STRIPE_WEBHOOK_SECRET ?? 'whsec_local_part_8';
  const webBaseUrl = new URL(options.webBaseUrl ?? process.env.WEB_BASE_URL ?? 'http://localhost:5108');

  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    const rawBody = Buffer.isBuffer(body) ? body.toString('utf8') : body;
    request.rawBody = rawBody;
    try {
      done(null, JSON.parse(rawBody));
    } catch (error) {
      done(error as Error);
    }
  });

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

  app.get<{ Params: { slug: string } }>('/api/auctions/:slug/purchase', async (request, reply) => {
    const auctionId = auctionIdFromSlug(request.params.slug);
    if (auctionId === null) return reply.code(404).send({ error: 'Auction not found.' });
    const parsed = purchaseQuerySchema.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: 'Select a valid demo user.' });

    try {
      const purchase = await loadPurchase(pool, auctionId);
      if (!purchase) return reply.code(404).send({ error: 'No winning purchase exists for this auction.' });
      if (purchase.winning_bidder_user_id !== parsed.data.userId && purchase.seller_user_id !== parsed.data.userId) {
        return reply.code(403).send({ error: 'Only the winning bidder or seller can view this purchase.' });
      }
      return {
        purchase: {
          auctionId: purchase.auction_id,
          status: purchase.status,
          amountCents: purchase.amount_cents,
        },
      };
    } catch (error) {
      request.log.error({ err: error, auctionId }, 'purchase status lookup failed');
      return reply.code(503).send({ error: 'Purchase status is temporarily unavailable.' });
    }
  });

  app.post<{ Params: { slug: string } }>('/api/auctions/:slug/checkout', async (request, reply) => {
    const auctionId = auctionIdFromSlug(request.params.slug);
    if (auctionId === null) return reply.code(404).send({ error: 'Auction not found.' });
    const parsed = checkoutUserSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Select a valid demo user.' });

    let purchase: PurchaseRow | undefined;
    try {
      purchase = await loadPurchase(pool, auctionId);
    } catch (error) {
      request.log.error({ err: error, auctionId }, 'checkout purchase lookup failed');
      return reply.code(503).send({ error: 'Checkout is temporarily unavailable.' });
    }
    if (!purchase) return reply.code(404).send({ error: 'No winning purchase exists for this auction.' });
    if (purchase.winning_bidder_user_id !== parsed.data.userId) {
      return reply.code(403).send({ error: 'Only the winning bidder can start checkout.' });
    }
    if (purchase.status === 'paid') {
      return reply.code(409).send({ code: 'PURCHASE_PAID', error: 'This purchase has already been paid.' });
    }

    return checkoutTracer.startActiveSpan('checkout.session.create_or_reuse', {
      links: spanLinksFromTraceparent(purchase.origin_traceparent, 'purchase_origin'),
      attributes: {
        'auction.id': auctionId,
        'purchase.id': purchase.id,
        'payment.amount_cents': purchase.amount_cents,
      },
    }, async (span) => {
      try {
        if (purchase.stripe_session_id) {
          const existing = await stripeClient.getSession(purchase.stripe_session_id);
          if (existing) {
            if (existing.client_reference_id !== purchase.id) {
              span.setStatus({ code: SpanStatusCode.ERROR, message: 'Mock Stripe returned a session for another purchase.' });
              return reply.code(502).send({ error: 'The payment provider returned an unrelated checkout session.' });
            }
            if (existing.status === 'open' && existing.payment_status === 'unpaid') {
              span.setAttribute('stripe.session.id', existing.id);
              span.setAttribute('stripe.session.reused', true);
              span.setStatus({ code: SpanStatusCode.OK });
              return { checkoutUrl: existing.url };
            }
            span.setAttribute('checkout.reconciliation_required', true);
            return reply.code(409).send({ error: 'Payment confirmation is still being reconciled. Refresh the auction shortly.' });
          }
        }

        const successUrl = new URL(`/items/${encodeURIComponent(purchase.slug)}`, webBaseUrl);
        successUrl.searchParams.set('payment', 'success');
        successUrl.searchParams.set('session_id', '{CHECKOUT_SESSION_ID}');
        const cancelUrl = new URL(`/items/${encodeURIComponent(purchase.slug)}`, webBaseUrl);
        cancelUrl.searchParams.set('payment', 'cancelled');
        const session = await stripeClient.createSession({
          mode: 'payment',
          client_reference_id: purchase.id,
          line_items: [{
            price_data: {
              currency: 'usd',
              product_data: { name: purchase.title },
              unit_amount: purchase.amount_cents,
            },
            quantity: 1,
          }],
          metadata: { auction_id: String(auctionId) },
          success_url: successUrl.toString().replace('%7BCHECKOUT_SESSION_ID%7D', '{CHECKOUT_SESSION_ID}'),
          cancel_url: cancelUrl.toString(),
        });
        if (session.client_reference_id !== purchase.id || session.status !== 'open' || session.payment_status !== 'unpaid') {
          request.log.error({ auctionId, purchaseId: purchase.id, sessionId: session.id }, 'Stripe mock returned an unexpected session');
          span.setStatus({ code: SpanStatusCode.ERROR, message: 'Mock Stripe returned an invalid checkout session.' });
          return reply.code(502).send({ error: 'The payment provider returned an invalid checkout session.' });
        }
        await pool.query(
          `UPDATE auction_purchases
           SET stripe_session_id = $1
           WHERE id = $2 AND status = 'pending'`,
          [session.id, purchase.id],
        );
        span.setAttributes({ 'stripe.session.id': session.id, 'stripe.session.reused': false });
        span.setStatus({ code: SpanStatusCode.OK });
        return { checkoutUrl: session.url };
      } catch (error) {
        span.recordException(error instanceof Error ? error : String(error));
        span.setStatus({ code: SpanStatusCode.ERROR, message: 'Checkout session could not be created or retrieved.' });
        request.log.error({ err: error, auctionId, purchaseId: purchase.id }, 'Stripe checkout session request failed');
        return reply.code(503).send({ error: 'Checkout is temporarily unavailable. Please try again.' });
      } finally {
        span.end();
      }
    });
  });

  app.post('/api/webhooks/stripe', async (request, reply) => {
    const signatureHeader = request.headers['x-stripe-signature'];
    const signature = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader;
    if (!validStripeSignature(request.rawBody, signature, webhookSecret)) {
      return reply.code(400).send({ error: 'Invalid payment webhook signature.' });
    }
    const parsed = stripeCompletionEventSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid payment completion event.' });

    const event = parsed.data;
    const payment = event.data.object;
    return checkoutTracer.startActiveSpan('stripe.webhook.process', {
      attributes: {
        'stripe.event.id': event.eventId,
        'stripe.session.id': payment.id,
        'purchase.id': payment.client_reference_id,
        ...(payment.metadata?.auction_id ? { 'auction.id': Number(payment.metadata.auction_id) } : {}),
      },
    }, async (span) => {
      try {
        const result = await checkoutTracer.startActiveSpan('purchase.payment.apply', {
          attributes: {
            'purchase.id': payment.client_reference_id,
            'stripe.session.id': payment.id,
            'payment.amount_cents': payment.amount_total,
            ...(payment.metadata?.auction_id ? { 'auction.id': Number(payment.metadata.auction_id) } : {}),
          },
        }, async (applySpan) => {
          try {
            const applied = await applyStripeCompletion(pool, event);
            applySpan.setAttribute('purchase.payment.outcome', applied);
            applySpan.setStatus({ code: applied === 'conflict' ? SpanStatusCode.ERROR : SpanStatusCode.OK });
            return applied;
          } catch (error) {
            applySpan.recordException(error instanceof Error ? error : String(error));
            applySpan.setStatus({ code: SpanStatusCode.ERROR, message: 'Payment confirmation could not be applied.' });
            throw error;
          } finally {
            applySpan.end();
          }
        });
        if (result === 'not_found') {
          span.setStatus({ code: SpanStatusCode.ERROR, message: 'No purchase matched the webhook.' });
          return reply.code(404).send({ error: 'No matching purchase exists.' });
        }
        if (result === 'conflict') {
          span.setStatus({ code: SpanStatusCode.ERROR, message: 'Webhook did not match the pending purchase.' });
          return reply.code(409).send({ error: 'Payment details do not match the pending purchase.' });
        }
        span.setAttribute('stripe.webhook.duplicate', result === 'duplicate');
        span.setStatus({ code: SpanStatusCode.OK });
        return { received: true, duplicate: result === 'duplicate' };
      } catch (error) {
        span.recordException(error instanceof Error ? error : String(error));
        span.setStatus({ code: SpanStatusCode.ERROR, message: 'Payment webhook processing failed.' });
        request.log.error({ err: error, eventId: event.eventId, purchaseId: payment.client_reference_id }, 'payment webhook processing failed');
        return reply.code(503).send({ error: 'Payment confirmation could not be saved. Retry the event.' });
      } finally {
        span.end();
      }
    });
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

      await auctionTracer.startActiveSpan('auction.bid.accept', {
        attributes: { 'auction.id': id, 'bid.amount_cents': amountCents },
      }, async (span) => {
        try {
          const inserted = await client.query<{ id: number }>(
            `INSERT INTO bids (auction_id, bidder_user_id, bidder_name, amount_cents, traceparent)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING id`,
            [id, bid.bidderId, bidderName, amountCents, traceparentFromContext() ?? null],
          );
          span.setAttribute('bid.id', inserted.rows[0]!.id);
          span.setStatus({ code: SpanStatusCode.OK });
        } catch (error) {
          span.recordException(error instanceof Error ? error : String(error));
          span.setStatus({ code: SpanStatusCode.ERROR, message: 'Bid persistence failed.' });
          throw error;
        } finally {
          span.end();
        }
      });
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
