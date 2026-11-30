import { createHmac, randomUUID } from 'node:crypto';

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from './app.js';
import type { CheckoutProvider, CheckoutSession, CreateCheckoutSession, StripeCompletionEvent } from './stripe-checkout.js';

const webhookSecret = 'checkout_test_secret';
const databaseUrl = process.env.DATABASE_URL ?? 'postgres://auction:auction@127.0.0.1:55432/auction_part_8';
const pool = new pg.Pool({ connectionString: databaseUrl });
const sessionStore = new Map<string, CheckoutSession>();
const sessionRequests: CreateCheckoutSession[] = [];
let sessionSequence = 0;
const stripeClient: CheckoutProvider = {
  async createSession(payload) {
    sessionRequests.push(payload);
    const existing = [...sessionStore.values()].find((session) =>
      session.client_reference_id === payload.client_reference_id && session.status === 'open');
    if (existing) return existing;
    const id = `cs_test_${(++sessionSequence).toString(16).padStart(24, '0')}`;
    const session: CheckoutSession = {
      id,
      object: 'checkout.session',
      url: `http://stripe.test/checkout/${id}`,
      status: 'open',
      payment_status: 'unpaid',
      client_reference_id: payload.client_reference_id,
    };
    sessionStore.set(id, session);
    return session;
  },
  async getSession(sessionId) {
    return sessionStore.get(sessionId) ?? null;
  },
};
const app = buildApp({
  eventPublisher: { async publish() {}, async close() {} },
  stripeClient,
  webhookSecret,
  webBaseUrl: 'http://localhost:5108',
});
const auctionIds: number[] = [];

beforeAll(async () => {
  await app.ready();
});

afterAll(async () => {
  await app.close();
  if (auctionIds.length) await pool.query('DELETE FROM auctions WHERE id = ANY($1::integer[])', [auctionIds]);
  await pool.end();
});

async function createPurchase(title: string) {
  const auctionResult = await pool.query<{ id: number }>(
    `INSERT INTO auctions
       (seller_name, seller_user_id, title, category, location, condition, description, starting_price_cents, ends_at)
     VALUES ('Alex Morgan', 1, $1, 'GPUs', 'Test lab', 'Used · Fully tested',
             'Checkout route test fixture.', 10000, clock_timestamp() + interval '1 hour')
     RETURNING id`,
    [title],
  );
  const auctionId = auctionResult.rows[0]!.id;
  auctionIds.push(auctionId);
  await pool.query(
    `INSERT INTO auction_closures
       (auction_id, closed_at, final_bid_cents, winning_bidder_user_id, winning_bidder_name, bid_count)
     VALUES ($1, clock_timestamp(), 15500, 2, 'Jordan Lee', 1)`,
    [auctionId],
  );
  const purchaseId = randomUUID();
  await pool.query(
    `INSERT INTO auction_purchases (id, auction_id, winning_bidder_user_id, amount_cents)
     VALUES ($1, $2, 2, 15500)`,
    [purchaseId, auctionId],
  );
  return { auctionId, purchaseId, slug: `posted-${auctionId}`, amountCents: 15500 };
}

function completionEvent(purchaseId: string, sessionId: string, overrides: Partial<StripeCompletionEvent['data']['object']> = {}): StripeCompletionEvent {
  return {
    eventId: randomUUID(),
    eventType: 'checkout.session.completed',
    occurredAt: new Date().toISOString(),
    data: {
      object: {
        id: sessionId,
        object: 'checkout.session',
        status: 'complete',
        payment_status: 'paid',
        client_reference_id: purchaseId,
        amount_total: 15500,
        currency: 'usd',
        ...overrides,
      },
    },
  };
}

function signedBody(event: StripeCompletionEvent) {
  const body = JSON.stringify(event);
  const signature = createHmac('sha256', webhookSecret).update(body).digest('hex');
  return { body, signature };
}

describe('winner checkout', () => {
  it('lets the winner and seller read status while keeping checkout winner-only', async () => {
    const purchase = await createPurchase(`Checkout amount ${Date.now()}`);
    const baselineRequests = sessionRequests.length;

    const forbiddenStatus = await app.inject({
      method: 'GET',
      url: `/api/auctions/${purchase.slug}/purchase?userId=3`,
    });
    expect(forbiddenStatus.statusCode).toBe(403);
    const forbiddenCheckout = await app.inject({
      method: 'POST',
      url: `/api/auctions/${purchase.slug}/checkout`,
      payload: { userId: 3 },
    });
    expect(forbiddenCheckout.statusCode).toBe(403);
    expect(sessionRequests).toHaveLength(baselineRequests);

    const sellerStatus = await app.inject({
      method: 'GET',
      url: `/api/auctions/${purchase.slug}/purchase?userId=1`,
    });
    expect(sellerStatus.statusCode).toBe(200);
    expect(sellerStatus.json()).toEqual({ purchase: { auctionId: purchase.auctionId, status: 'pending', amountCents: 15500 } });
    const sellerCheckout = await app.inject({
      method: 'POST',
      url: `/api/auctions/${purchase.slug}/checkout`,
      payload: { userId: 1 },
    });
    expect(sellerCheckout.statusCode).toBe(403);
    expect(sessionRequests).toHaveLength(baselineRequests);

    const alteredAmount = await app.inject({
      method: 'POST',
      url: `/api/auctions/${purchase.slug}/checkout`,
      payload: { userId: 2, amountCents: 1 },
    });
    expect(alteredAmount.statusCode).toBe(400);
    expect(sessionRequests).toHaveLength(baselineRequests);

    const status = await app.inject({
      method: 'GET',
      url: `/api/auctions/${purchase.slug}/purchase?userId=2`,
    });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toEqual({ purchase: { auctionId: purchase.auctionId, status: 'pending', amountCents: 15500 } });

    const checkout = await app.inject({
      method: 'POST',
      url: `/api/auctions/${purchase.slug}/checkout`,
      payload: { userId: 2 },
    });
    expect(checkout.statusCode).toBe(200);
    expect(checkout.json().checkoutUrl).toMatch(/^http:\/\/stripe\.test\/checkout\/cs_test_/);
    expect(sessionRequests.at(-1)).toMatchObject({
      client_reference_id: purchase.purchaseId,
      line_items: [{ price_data: { product_data: { name: expect.stringContaining('Checkout amount') }, unit_amount: 15500 } }],
    });
    expect(sessionRequests.at(-1)?.success_url).toContain('session_id={CHECKOUT_SESSION_ID}');

    const repeated = await app.inject({
      method: 'POST',
      url: `/api/auctions/${purchase.slug}/checkout`,
      payload: { userId: 2 },
    });
    expect(repeated.json()).toEqual(checkout.json());
    expect(sessionRequests).toHaveLength(baselineRequests + 1);
  });

  it('replaces a mock session lost on restart without creating another purchase', async () => {
    const purchase = await createPurchase(`Session recovery ${Date.now()}`);
    const first = await app.inject({
      method: 'POST',
      url: `/api/auctions/${purchase.slug}/checkout`,
      payload: { userId: 2 },
    });
    const firstSessionId = [...sessionStore.values()].find((session) => session.client_reference_id === purchase.purchaseId)?.id;
    expect(firstSessionId).toBeDefined();

    sessionStore.clear();
    const recovered = await app.inject({
      method: 'POST',
      url: `/api/auctions/${purchase.slug}/checkout`,
      payload: { userId: 2 },
    });
    const secondSession = [...sessionStore.values()].find((session) => session.client_reference_id === purchase.purchaseId);
    expect(recovered.statusCode).toBe(200);
    expect(secondSession?.id).not.toBe(firstSessionId);
    expect(await pool.query('SELECT count(*)::integer FROM auction_purchases WHERE auction_id = $1', [purchase.auctionId]))
      .toMatchObject({ rows: [{ count: 1 }] });
    expect(await pool.query('SELECT stripe_session_id FROM auction_purchases WHERE id = $1', [purchase.purchaseId]))
      .toMatchObject({ rows: [{ stripe_session_id: secondSession?.id }] });
    expect(first.json().checkoutUrl).not.toBe(recovered.json().checkoutUrl);
  });

  it('verifies the webhook signature and purchase terms, then acknowledges replay safely', async () => {
    const purchase = await createPurchase(`Webhook verification ${Date.now()}`);
    await app.inject({ method: 'POST', url: `/api/auctions/${purchase.slug}/checkout`, payload: { userId: 2 } });
    const session = [...sessionStore.values()].find((item) => item.client_reference_id === purchase.purchaseId)!;

    const invalidSignatureEvent = completionEvent(purchase.purchaseId, session.id);
    const invalidSignature = await app.inject({
      method: 'POST',
      url: '/api/webhooks/stripe',
      payload: JSON.stringify(invalidSignatureEvent),
      headers: { 'content-type': 'application/json', 'x-stripe-signature': '0'.repeat(64) },
    });
    expect(invalidSignature.statusCode).toBe(400);

    const mismatchedEvent = completionEvent(purchase.purchaseId, session.id, { amount_total: 1 });
    const mismatchedBody = signedBody(mismatchedEvent);
    const mismatched = await app.inject({
      method: 'POST',
      url: '/api/webhooks/stripe',
      payload: mismatchedBody.body,
      headers: { 'content-type': 'application/json', 'x-stripe-signature': mismatchedBody.signature },
    });
    expect(mismatched.statusCode).toBe(409);

    const event = completionEvent(purchase.purchaseId, session.id);
    const signed = signedBody(event);
    const processed = await app.inject({
      method: 'POST',
      url: '/api/webhooks/stripe',
      payload: signed.body,
      headers: { 'content-type': 'application/json', 'x-stripe-signature': signed.signature },
    });
    expect(processed.statusCode).toBe(200);

    const sellerStatus = await app.inject({
      method: 'GET',
      url: `/api/auctions/${purchase.slug}/purchase?userId=1`,
    });
    expect(sellerStatus.statusCode).toBe(200);
    expect(sellerStatus.json()).toEqual({ purchase: { auctionId: purchase.auctionId, status: 'paid', amountCents: 15500 } });
    expect(processed.json()).toEqual({ received: true, duplicate: false });

    const replay = await app.inject({
      method: 'POST',
      url: '/api/webhooks/stripe',
      payload: signed.body,
      headers: { 'content-type': 'application/json', 'x-stripe-signature': signed.signature },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual({ received: true, duplicate: true });

    const newEventForSameSession = completionEvent(purchase.purchaseId, session.id);
    const newEventBody = signedBody(newEventForSameSession);
    const newEventReplay = await app.inject({
      method: 'POST',
      url: '/api/webhooks/stripe',
      payload: newEventBody.body,
      headers: { 'content-type': 'application/json', 'x-stripe-signature': newEventBody.signature },
    });
    expect(newEventReplay.statusCode).toBe(200);
    expect(newEventReplay.json()).toEqual({ received: true, duplicate: true });

    expect(await pool.query('SELECT status FROM auction_purchases WHERE id = $1', [purchase.purchaseId]))
      .toMatchObject({ rows: [{ status: 'paid' }] });
    expect(await pool.query('SELECT count(*)::integer FROM stripe_webhook_receipts WHERE purchase_id = $1', [purchase.purchaseId]))
      .toMatchObject({ rows: [{ count: 1 }] });
  });

  it('rejects event-ID reuse across purchases', async () => {
    const firstPurchase = await createPurchase(`Event identity one ${Date.now()}`);
    const secondPurchase = await createPurchase(`Event identity two ${Date.now()}`);
    await Promise.all([firstPurchase, secondPurchase].map((purchase) => app.inject({
      method: 'POST',
      url: `/api/auctions/${purchase.slug}/checkout`,
      payload: { userId: 2 },
    })));
    const firstSession = [...sessionStore.values()].find((session) => session.client_reference_id === firstPurchase.purchaseId)!;
    const secondSession = [...sessionStore.values()].find((session) => session.client_reference_id === secondPurchase.purchaseId)!;
    const firstEvent = completionEvent(firstPurchase.purchaseId, firstSession.id);
    const firstSigned = signedBody(firstEvent);
    expect((await app.inject({
      method: 'POST', url: '/api/webhooks/stripe', payload: firstSigned.body,
      headers: { 'content-type': 'application/json', 'x-stripe-signature': firstSigned.signature },
    })).statusCode).toBe(200);

    const reusedIdEvent = { ...completionEvent(secondPurchase.purchaseId, secondSession.id), eventId: firstEvent.eventId };
    const reusedIdSigned = signedBody(reusedIdEvent);
    const rejected = await app.inject({
      method: 'POST', url: '/api/webhooks/stripe', payload: reusedIdSigned.body,
      headers: { 'content-type': 'application/json', 'x-stripe-signature': reusedIdSigned.signature },
    });
    expect(rejected.statusCode).toBe(409);
    expect(await pool.query('SELECT status FROM auction_purchases WHERE id = $1', [secondPurchase.purchaseId]))
      .toMatchObject({ rows: [{ status: 'pending' }] });
  });
});
