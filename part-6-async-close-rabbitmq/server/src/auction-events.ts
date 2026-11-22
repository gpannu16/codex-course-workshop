import amqp, { type ChannelModel, type ConfirmChannel } from 'amqplib';
import { z } from 'zod';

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

type RabbitSession = {
  connection: ChannelModel;
  channel: ConfirmChannel;
};

export class RabbitAuctionEventPublisher implements AuctionEventPublisher {
  private activeSession: RabbitSession | undefined;
  private pendingSession: Promise<RabbitSession> | undefined;

  constructor(private readonly url = process.env.AMQP_URL ?? 'amqp://auction:auction@localhost:56727') {}

  async publish(input: AuctionEvent): Promise<void> {
    const event = auctionEventSchema.parse(input);
    const { channel } = await this.getSession();
    let returned = false;
    const onReturn = (message: { properties: { messageId?: string } }) => {
      if (message.properties.messageId === event.eventId) returned = true;
    };
    channel.on('return', onReturn);
    const accepted = channel.publish(
      auctionEventsExchange,
      event.type,
      Buffer.from(JSON.stringify(event)),
      {
        contentType: 'application/json',
        mandatory: true,
        messageId: event.eventId,
        persistent: true,
        timestamp: Date.now(),
      },
    );

    try {
      if (!accepted) {
        await new Promise<void>((resolve, reject) => {
          channel.once('drain', resolve);
          channel.once('error', reject);
          channel.once('close', () => reject(new Error('RabbitMQ publisher channel closed before draining.')));
        });
      }
      await channel.waitForConfirms();
      if (returned) throw new Error(`RabbitMQ has no queue for ${event.type}.`);
    } finally {
      channel.off('return', onReturn);
    }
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
