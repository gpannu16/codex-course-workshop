import './otel.js';

import { createServer } from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import amqp, { type Channel, type ChannelModel, type ConsumeMessage } from 'amqplib';
import pg from 'pg';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import { context, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { z } from 'zod';

import {
  auctionEventsExchange,
  auctionEventSchema,
  type AuctionClosedEvent,
  type AuctionUpdatedEvent,
} from './auction-events.js';
import {
  auctionIdFromSlug,
  loadAuction,
  loadBidHistory,
  serializeAuction,
  type AuctionDetailSnapshot,
} from './app.js';
import { extractTraceContext } from './tracing.js';

const connectionString = process.env.DATABASE_URL ?? 'postgres://auction:auction@127.0.0.1:55432/auction_part_8';
const amqpUrl = process.env.AMQP_URL ?? 'amqp://auction:auction@127.0.0.1:5608';
const notificationPort = Number(process.env.NOTIFICATION_PORT ?? 3208);
const notificationQueue = 'part8.notification-worker';
const deadLetterQueue = 'part8.notification-worker.dead';
const notificationTracer = trace.getTracer('auction-part-8-notifications');

type ResultNotice = {
  id: number;
  auctionId: number;
  recipientUserId: number;
  role: 'seller' | 'winner';
  title: string;
  slug: string;
  finalBidCents: number | null;
  winningBidderName: string | null;
};

type NotificationRow = {
  id: number;
  auction_id: number;
  recipient_user_id: number;
  notice_kind: 'seller' | 'winner';
  title: string;
  slug: string;
  final_bid_cents: number | null;
  winning_bidder_name: string | null;
};

type ClientToServerEvents = {
  'auction.subscribe': (payload: unknown) => void;
  'auction.unsubscribe': (payload: unknown) => void;
  'notification.dismiss': (payload: unknown, acknowledge: (result: { ok: boolean; error?: string }) => void) => void;
};

type ServerToClientEvents = {
  'auction.snapshot': (auction: AuctionDetailSnapshot) => void;
  'auction.updated': (auction: AuctionDetailSnapshot) => void;
  'auction.error': (payload: { error: string }) => void;
  'notification.result': (notice: ResultNotice) => void;
  'notification.dismissed': (payload: { id: number }) => void;
};

type SocketData = { userId: number };
type NotificationSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;
type NotificationIo = SocketIOServer<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

const socketIdentitySchema = z.object({ userId: z.number().int().positive() });
const auctionRoomPayloadSchema = z.object({ slug: z.string().trim().min(1).max(80) });
const notificationDismissSchema = z.object({ id: z.number().int().positive() });

function userRoomName(userId: number) {
  return `user:${userId}`;
}

function auctionRoomName(auctionId: number) {
  return `auction:${auctionId}`;
}

function resultNotice(row: NotificationRow): ResultNotice {
  return {
    id: row.id,
    auctionId: row.auction_id,
    recipientUserId: row.recipient_user_id,
    role: row.notice_kind,
    title: row.title,
    slug: row.slug,
    finalBidCents: row.final_bid_cents,
    winningBidderName: row.winning_bidder_name,
  };
}

export async function persistAuctionResultNotices(pool: pg.Pool, event: AuctionClosedEvent): Promise<ResultNotice[]> {
  const { outcome } = event;
  const recipients: Array<{ userId: number; kind: 'seller' | 'winner' }> = [];
  if (outcome.sellerUserId !== null) recipients.push({ userId: outcome.sellerUserId, kind: 'seller' });
  if (outcome.winningBidderUserId !== null) recipients.push({ userId: outcome.winningBidderUserId, kind: 'winner' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const recipient of recipients) {
      await client.query(
        `INSERT INTO auction_result_notifications
           (event_id, auction_id, recipient_user_id, notice_kind, title, slug, final_bid_cents, winning_bidder_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (auction_id, recipient_user_id, notice_kind) DO NOTHING`,
        [event.eventId, outcome.auctionId, recipient.userId, recipient.kind, outcome.title, outcome.slug,
          outcome.finalBidCents, outcome.winningBidderName],
      );
    }
    const stored = await client.query<NotificationRow>(
      `SELECT id, auction_id, recipient_user_id, notice_kind, title, slug,
              final_bid_cents, winning_bidder_name
       FROM auction_result_notifications
       WHERE event_id = $1
       ORDER BY id`,
      [event.eventId],
    );
    await client.query('COMMIT');
    return stored.rows.map(resultNotice);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function loadPendingAuctionResultNotices(pool: pg.Pool, userId: number): Promise<ResultNotice[]> {
  const result = await pool.query<NotificationRow>(
    `SELECT id, auction_id, recipient_user_id, notice_kind, title, slug,
            final_bid_cents, winning_bidder_name
     FROM auction_result_notifications
     WHERE recipient_user_id = $1 AND dismissed_at IS NULL
     ORDER BY created_at, id`,
    [userId],
  );
  return result.rows.map(resultNotice);
}

export async function dismissAuctionResultNotice(pool: pg.Pool, userId: number, noticeId: number): Promise<boolean> {
  const result = await pool.query<{ id: number }>(
    `UPDATE auction_result_notifications
     SET dismissed_at = COALESCE(dismissed_at, clock_timestamp())
     WHERE id = $1 AND recipient_user_id = $2
     RETURNING id`,
    [noticeId, userId],
  );
  return result.rows.length > 0;
}

export async function emitAuctionClosed(pool: pg.Pool, io: NotificationIo, event: AuctionClosedEvent): Promise<void> {
  await notificationTracer.startActiveSpan('auction.notification.deliver', {
    attributes: {
      'auction.id': event.outcome.auctionId,
      'auction.event.id': event.eventId,
      'notification.recipient_count': Number(event.outcome.sellerUserId !== null)
        + Number(event.outcome.winningBidderUserId !== null),
      ...(event.outcome.purchaseId ? { 'purchase.id': event.outcome.purchaseId } : {}),
    },
  }, async (span) => {
    try {
      const notices = await persistAuctionResultNotices(pool, event);
      span.setAttribute('notification.notice_count', notices.length);
      for (const notice of notices) {
        io.to(userRoomName(notice.recipientUserId)).emit('notification.result', notice);
      }
      const auctionId = event.outcome.auctionId;
      const auction = await loadAuction(pool, auctionId);
      if (auction) {
        const bidHistory = await loadBidHistory(pool, auctionId);
        io.to(auctionRoomName(auctionId)).emit('auction.updated', serializeAuction(auction, bidHistory));
      }
      span.setStatus({ code: SpanStatusCode.OK });
    } catch (error) {
      span.recordException(error instanceof Error ? error : String(error));
      span.setStatus({ code: SpanStatusCode.ERROR, message: 'Auction result notification failed.' });
      throw error;
    } finally {
      span.end();
    }
  });
}

function emitAuctionUpdated(io: NotificationIo, event: AuctionUpdatedEvent): void {
  io.to(auctionRoomName(event.auction.id)).emit('auction.updated', event.auction);
}

async function handleRabbitMessage(pool: pg.Pool, io: NotificationIo, channel: Channel, message: ConsumeMessage): Promise<void> {
  const parentContext = extractTraceContext(message.properties.headers);
  await context.with(parentContext, () => notificationTracer.startActiveSpan('messaging.process', {
    kind: SpanKind.CONSUMER,
    attributes: {
      'messaging.system': 'rabbitmq',
      'messaging.destination.name': notificationQueue,
      'messaging.operation.type': 'process',
      ...(message.properties.messageId ? { 'messaging.message.id': message.properties.messageId } : {}),
    },
  }, async (span) => {
    try {
      const body = JSON.parse(message.content.toString('utf8')) as unknown;
      const event = auctionEventSchema.parse(body);
      span.setAttribute('auction.event.type', event.type);
      if (event.type === 'auction.closed') {
        span.setAttribute('auction.id', event.outcome.auctionId);
        if (event.outcome.purchaseId) span.setAttribute('purchase.id', event.outcome.purchaseId);
        await emitAuctionClosed(pool, io, event);
      } else {
        span.setAttribute('auction.id', event.auction.id);
        emitAuctionUpdated(io, event);
      }
      channel.ack(message);
      span.setStatus({ code: SpanStatusCode.OK });
    } catch (error) {
      span.recordException(error instanceof Error ? error : String(error));
      span.setStatus({ code: SpanStatusCode.ERROR, message: 'RabbitMQ event processing failed.' });
      const permanent = error instanceof z.ZodError || error instanceof SyntaxError;
      console.error(`Could not handle RabbitMQ message ${message.properties.messageId ?? '(no message ID)'}:`, error);
      channel.nack(message, false, !permanent);
    } finally {
      span.end();
    }
  }));
}

function installSocketHandlers(pool: pg.Pool, io: NotificationIo): void {
  io.use(async (socket, next) => {
    const identity = socketIdentitySchema.safeParse(socket.handshake.auth);
    if (!identity.success) {
      next(new Error('Choose a valid demo user before connecting.'));
      return;
    }

    try {
      const user = await pool.query<{ id: number }>('SELECT id FROM users WHERE id = $1', [identity.data.userId]);
      if (!user.rowCount) {
        next(new Error('Choose a valid demo user before connecting.'));
        return;
      }
      socket.data.userId = identity.data.userId;
      next();
    } catch (error) {
      console.error('Could not validate the Socket.IO demo user:', error);
      next(new Error('Demo user validation is temporarily unavailable.'));
    }
  });

  io.on('connection', (socket) => {
    void (async () => {
      await socket.join(userRoomName(socket.data.userId));
      const pending = await loadPendingAuctionResultNotices(pool, socket.data.userId);
      for (const notice of pending) socket.emit('notification.result', notice);
    })().catch((error: unknown) => {
      console.error(`Could not replay result notices for demo user ${socket.data.userId}:`, error);
    });
    socket.on('auction.subscribe', (payload) => {
      void subscribeToAuction(pool, socket, payload);
    });
    socket.on('auction.unsubscribe', (payload) => {
      const parsed = auctionRoomPayloadSchema.safeParse(payload);
      if (!parsed.success) return;
      const id = auctionIdFromSlug(parsed.data.slug);
      if (id !== null) void socket.leave(auctionRoomName(id));
    });
    socket.on('notification.dismiss', (payload, acknowledge) => {
      if (typeof acknowledge !== 'function') return;
      const parsed = notificationDismissSchema.safeParse(payload);
      if (!parsed.success) {
        acknowledge({ ok: false, error: 'Choose a valid result notice.' });
        return;
      }
      void dismissAuctionResultNotice(pool, socket.data.userId, parsed.data.id).then((dismissed) => {
        if (!dismissed) {
          acknowledge({ ok: false, error: 'Result notice not found for this demo user.' });
          return;
        }
        io.to(userRoomName(socket.data.userId)).emit('notification.dismissed', { id: parsed.data.id });
        acknowledge({ ok: true });
      }).catch((error: unknown) => {
        console.error(`Could not dismiss result notice ${parsed.data.id}:`, error);
        acknowledge({ ok: false, error: 'The result notice could not be dismissed. Please try again.' });
      });
    });
  });
}

async function subscribeToAuction(pool: pg.Pool, socket: NotificationSocket, payload: unknown): Promise<void> {
  const parsed = auctionRoomPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    socket.emit('auction.error', { error: 'Choose a valid auction to follow.' });
    return;
  }
  const auctionId = auctionIdFromSlug(parsed.data.slug);
  if (auctionId === null) {
    socket.emit('auction.error', { error: 'Auction not found.' });
    return;
  }

  try {
    const existing = await loadAuction(pool, auctionId);
    if (!existing) {
      socket.emit('auction.error', { error: 'Auction not found.' });
      return;
    }
    const room = auctionRoomName(auctionId);
    await socket.join(room);
    const current = await loadAuction(pool, auctionId);
    if (!current) {
      await socket.leave(room);
      socket.emit('auction.error', { error: 'Auction not found.' });
      return;
    }
    const bidHistory = await loadBidHistory(pool, auctionId);
    socket.emit('auction.snapshot', serializeAuction(current, bidHistory));
  } catch (error) {
    console.error(`Auction room subscription failed for ${auctionId}:`, error);
    socket.emit('auction.error', { error: 'Auction updates are temporarily unavailable.' });
  }
}

async function runRabbitConsumer(pool: pg.Pool, io: NotificationIo, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    let connection: ChannelModel | undefined;
    let channel: Channel | undefined;
    try {
      connection = await amqp.connect(amqpUrl, { timeout: 2000, heartbeat: 10 });
      connection.on('error', (error) => console.error('RabbitMQ notification connection error:', error.message));
      channel = await connection.createChannel();
      channel.on('error', (error) => console.error('RabbitMQ notification channel error:', error.message));
      await channel.assertExchange(auctionEventsExchange, 'topic', { durable: true });
      await channel.assertQueue(deadLetterQueue, { durable: true });
      await channel.assertQueue(notificationQueue, {
        durable: true,
        arguments: {
          'x-dead-letter-exchange': '',
          'x-dead-letter-routing-key': deadLetterQueue,
        },
      });
      await channel.bindQueue(notificationQueue, auctionEventsExchange, 'auction.#');
      await channel.prefetch(25);
      await channel.consume(notificationQueue, (message) => {
        if (message) void handleRabbitMessage(pool, io, channel!, message);
      }, { noAck: false });
      console.log(`Notification worker consuming ${notificationQueue}.`);

      await new Promise<void>((resolve) => {
        const onAbort = () => resolve();
        signal.addEventListener('abort', onAbort, { once: true });
        connection!.once('close', resolve);
      });
    } catch (error) {
      if (!signal.aborted) console.error('RabbitMQ notification consumer unavailable:', error);
    } finally {
      await channel?.close().catch(() => undefined);
      await connection?.close().catch(() => undefined);
    }
    if (!signal.aborted) await delay(1000);
  }
}

async function main(): Promise<void> {
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 5000 });
  const httpServer = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, worker: 'notifications' }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  const io: NotificationIo = new SocketIOServer(httpServer, { path: '/socket.io' });
  installSocketHandlers(pool, io);

  const abort = new AbortController();
  process.once('SIGINT', () => abort.abort());
  process.once('SIGTERM', () => abort.abort());
  const consumer = runRabbitConsumer(pool, io, abort.signal);
  try {
    await new Promise<void>((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(notificationPort, '127.0.0.1', resolve);
    });
    console.log(`Notification worker listening on ${notificationPort}.`);
    await new Promise<void>((resolve) => abort.signal.addEventListener('abort', () => resolve(), { once: true }));
  } finally {
    abort.abort();
    io.disconnectSockets(true);
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await consumer;
    await pool.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
