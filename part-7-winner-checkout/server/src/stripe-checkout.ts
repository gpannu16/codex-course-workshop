import { z } from 'zod';

export const checkoutSessionSchema = z.object({
  id: z.string().regex(/^cs_test_[a-f0-9]+$/),
  object: z.literal('checkout.session'),
  url: z.string().url(),
  status: z.enum(['open', 'complete']),
  payment_status: z.enum(['unpaid', 'paid']),
  client_reference_id: z.string().uuid(),
}).strict();

export type CheckoutSession = z.infer<typeof checkoutSessionSchema>;

const createCheckoutSessionSchema = z.object({
  mode: z.literal('payment'),
  client_reference_id: z.string().uuid(),
  line_items: z.array(z.object({
    price_data: z.object({
      currency: z.literal('usd'),
      product_data: z.object({ name: z.string().trim().min(1).max(160) }),
      unit_amount: z.number().int().positive().safe(),
    }).strict(),
    quantity: z.literal(1),
  }).strict()).length(1),
  success_url: z.string().url(),
  cancel_url: z.string().url(),
}).strict();

export type CreateCheckoutSession = z.infer<typeof createCheckoutSessionSchema>;

export const stripeCompletionEventSchema = z.object({
  eventId: z.string().uuid(),
  eventType: z.literal('checkout.session.completed'),
  occurredAt: z.string().datetime({ offset: true }),
  data: z.object({
    object: z.object({
      id: z.string().regex(/^cs_test_[a-f0-9]+$/),
      object: z.literal('checkout.session'),
      status: z.literal('complete'),
      payment_status: z.literal('paid'),
      client_reference_id: z.string().uuid(),
      amount_total: z.number().int().positive().safe(),
      currency: z.literal('usd'),
    }).strict(),
  }).strict(),
}).strict();

export type StripeCompletionEvent = z.infer<typeof stripeCompletionEventSchema>;

export interface CheckoutProvider {
  createSession(payload: CreateCheckoutSession): Promise<CheckoutSession>;
  getSession(sessionId: string): Promise<CheckoutSession | null>;
}

export class StripeServiceClient implements CheckoutProvider {
  private readonly baseUrl: URL;

  constructor(baseUrl = process.env.STRIPE_API_URL ?? 'http://127.0.0.1:7107', private readonly fetcher: typeof fetch = fetch) {
    this.baseUrl = new URL(baseUrl);
    if (this.baseUrl.protocol !== 'http:' && this.baseUrl.protocol !== 'https:') {
      throw new Error('STRIPE_API_URL must use HTTP or HTTPS.');
    }
  }

  async createSession(payload: CreateCheckoutSession): Promise<CheckoutSession> {
    const input = createCheckoutSessionSchema.parse(payload);
    const response = await this.fetcher(new URL('/v1/checkout/sessions', this.baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`Stripe mock rejected Checkout Session creation (${response.status}).`);
    return this.parseSession(await response.json());
  }

  async getSession(sessionId: string): Promise<CheckoutSession | null> {
    const response = await this.fetcher(new URL(`/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, this.baseUrl), {
      method: 'GET',
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Stripe mock could not retrieve Checkout Session (${response.status}).`);
    return this.parseSession(await response.json());
  }

  private parseSession(value: unknown): CheckoutSession {
    const session = checkoutSessionSchema.parse(value);
    if (new URL(session.url).origin !== this.baseUrl.origin) {
      throw new Error('Stripe mock returned a Checkout Session URL on an unexpected origin.');
    }
    return session;
  }
}
