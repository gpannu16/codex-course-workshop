import amqp, { type ChannelModel, type ConfirmChannel } from 'amqplib';
import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { z } from 'zod';

import { injectTraceContext } from './tracing.js';

export const auctionEventsExchange = 'auction.events';

const bidHistoryItemSchema = z.object({
  id: z.number().int().positive(),
  bidderName: z.string(),
  amountCents: z.number().int().positive(),
  createdAt: z.string().datetime({ offset: true }),
});

const auctionSnapshotSchema = z.object({
  id: z.number().int().positive(),
  slug: z.string().min(1),
  sellerName: z.string(),
  sellerUserId: z.number().int().positive().nullable(),
  title: z.string(),
  category: z.string(),
  location: z.string(),
  condition: z.string(),
  description: z.string(),
  startingPriceCents: z.number().int().positive(),
  createdAt: z.string().datetime({ offset: true }),
  endsAt: z.string().datetime({ offset: true }),
  currentBidCents: z.number().int().positive(),
  currentBidder: z.string().nullable(),
  currentBidderId: z.number().int().positive().nullable(),
  minimumBidCents: z.number().int().positive(),
  bidCount: z.number().int().nonnegative(),
  isEnded: z.boolean(),
  bidHistory: z.array(bidHistoryItemSchema).optional(),
});

export const auctionClosedEventSchema = z.object({
  eventId: z.string().uuid(),
  type: z.literal('auction.closed'),
  outcome: z.object({
    auctionId: z.number().int().positive(),
    slug: z.string().min(1),
    title: z.string().min(1),
    sellerUserId: z.number().int().positive().nullable(),
    sellerName: z.string().min(1),
    closedAt: z.string().datetime({ offset: true }),
    finalBidCents: z.number().int().positive().nullable(),
    winningBidderUserId: z.number().int().positive().nullable(),
    winningBidderName: z.string().min(1).nullable(),
    bidCount: z.number().int().nonnegative(),
    purchaseId: z.string().uuid().nullable(),
  }),
});

export const auctionUpdatedEventSchema = z.object({
  eventId: z.string().uuid(),
  type: z.literal('auction.updated'),
  auction: auctionSnapshotSchema,
});

export const auctionEventSchema = z.discriminatedUnion('type', [
  auctionClosedEventSchema,
  auctionUpdatedEventSchema,
]);

export type AuctionClosedEvent = z.infer<typeof auctionClosedEventSchema>;
export type AuctionUpdatedEvent = z.infer<typeof auctionUpdatedEventSchema>;
export type AuctionEvent = z.infer<typeof auctionEventSchema>;

export interface AuctionEventPublisher {
  publish(event: AuctionEvent): Promise<void>;
  close(): Promise<void>;
}

const messagingTracer = trace.getTracer('auction-part-8-messaging');

type RabbitSession = {
  connection: ChannelModel;
  channel: ConfirmChannel;
};

export class RabbitAuctionEventPublisher implements AuctionEventPublisher {
  private activeSession: RabbitSession | undefined;
  private pendingSession: Promise<RabbitSession> | undefined;

  constructor(private readonly url = process.env.AMQP_URL ?? 'amqp://auction:auction@127.0.0.1:5608') {}

  async publish(input: AuctionEvent): Promise<void> {
    const event = auctionEventSchema.parse(input);
    await messagingTracer.startActiveSpan('messaging.publish', {
      kind: SpanKind.PRODUCER,
      attributes: {
        'messaging.system': 'rabbitmq',
        'messaging.destination.name': auctionEventsExchange,
        'messaging.operation.type': 'publish',
        'messaging.message.id': event.eventId,
        'auction.event.type': event.type,
        'auction.id': event.type === 'auction.closed' ? event.outcome.auctionId : event.auction.id,
        ...(event.type === 'auction.closed' && event.outcome.purchaseId
          ? { 'purchase.id': event.outcome.purchaseId }
          : {}),
      },
    }, async (span) => {
      let channel: ConfirmChannel | undefined;
      let returned = false;
      const onReturn = (message: { properties: { messageId?: string } }) => {
        if (message.properties.messageId === event.eventId) returned = true;
      };
      try {
        const activeChannel = (await this.getSession()).channel;
        channel = activeChannel;
        activeChannel.on('return', onReturn);
        const carrier = injectTraceContext({});
        const accepted = activeChannel.publish(
          auctionEventsExchange,
          event.type,
          Buffer.from(JSON.stringify(event)),
          {
            contentType: 'application/json',
            headers: carrier,
            mandatory: true,
            messageId: event.eventId,
            persistent: true,
            timestamp: Date.now(),
          },
        );
        if (!accepted) {
          await new Promise<void>((resolve, reject) => {
            activeChannel.once('drain', resolve);
            activeChannel.once('error', reject);
            activeChannel.once('close', () => reject(new Error('RabbitMQ publisher channel closed before draining.')));
          });
        }
        await activeChannel.waitForConfirms();
        if (returned) throw new Error(`RabbitMQ has no queue for ${event.type}.`);
        span.setStatus({ code: SpanStatusCode.OK });
      } catch (error) {
        span.recordException(error instanceof Error ? error : String(error));
        span.setStatus({ code: SpanStatusCode.ERROR, message: 'RabbitMQ publish failed.' });
        throw error;
      } finally {
        channel?.off('return', onReturn);
        span.end();
      }
    });
  }

  async close(): Promise<void> {
    let session = this.activeSession;
    if (!session && this.pendingSession) {
      session = await this.pendingSession.catch(() => undefined);
    }
    this.activeSession = undefined;
    if (!session) return;
    await session.channel.close().catch(() => undefined);
    await session.connection.close().catch(() => undefined);
  }

  private async getSession(): Promise<RabbitSession> {
    if (this.activeSession) return this.activeSession;
    if (this.pendingSession) return this.pendingSession;

    const pending = this.createSession();
    this.pendingSession = pending;
    try {
      const session = await pending;
      this.activeSession = session;
      const clearSession = () => {
        if (this.activeSession === session) this.activeSession = undefined;
      };
      session.connection.once('close', clearSession);
      session.channel.once('close', clearSession);
      return session;
    } finally {
      if (this.pendingSession === pending) this.pendingSession = undefined;
    }
  }

  private async createSession(): Promise<RabbitSession> {
    const connection = await amqp.connect(this.url, { timeout: 2000, heartbeat: 10 });
    connection.on('error', () => undefined);
    const channel = await connection.createConfirmChannel();
    channel.on('error', () => undefined);
    await channel.assertExchange(auctionEventsExchange, 'topic', { durable: true });
    return { connection, channel };
  }
}
