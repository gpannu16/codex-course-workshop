import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: integer('id').generatedAlwaysAsIdentity().primaryKey(),
  displayName: varchar('display_name', { length: 40 }).notNull(),
}, (table) => [
  unique('users_display_name_key').on(table.displayName),
  check('users_display_name_check', sql`length(btrim(${table.displayName})) between 1 and 40`),
]);

export const auctions = pgTable('auctions', {
  id: integer('id').generatedAlwaysAsIdentity().primaryKey(),
  sellerName: varchar('seller_name', { length: 40 }).notNull(),
  sellerUserId: integer('seller_user_id').references(() => users.id),
  title: varchar('title', { length: 120 }).notNull(),
  category: varchar('category', { length: 40 }).notNull(),
  location: varchar('location', { length: 120 }).notNull(),
  condition: varchar('condition', { length: 80 }).notNull(),
  description: text('description').notNull(),
  startingPriceCents: integer('starting_price_cents').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
}, (table) => [
  check('auctions_seller_name_check', sql`length(btrim(${table.sellerName})) between 1 and 40`),
  check('auctions_title_check', sql`length(btrim(${table.title})) between 3 and 120`),
  check('auctions_category_check', sql`length(btrim(${table.category})) between 1 and 40`),
  check('auctions_condition_check', sql`length(btrim(${table.condition})) between 1 and 80`),
  check('auctions_description_check', sql`length(btrim(${table.description})) between 10 and 2000`),
  check('auctions_starting_price_cents_check', sql`${table.startingPriceCents} > 0`),
  index('auctions_created_at_idx').on(table.createdAt.desc(), table.id.desc()),
  index('auctions_seller_user_id_idx').on(table.sellerUserId),
]);

export const bids = pgTable('bids', {
  id: integer('id').generatedAlwaysAsIdentity().primaryKey(),
  auctionId: integer('auction_id').notNull().references(() => auctions.id, { onDelete: 'cascade' }),
  bidderUserId: integer('bidder_user_id').references(() => users.id),
  bidderName: varchar('bidder_name', { length: 40 }).notNull(),
  amountCents: integer('amount_cents').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  check('bids_bidder_name_check', sql`length(btrim(${table.bidderName})) between 1 and 40`),
  check('bids_amount_cents_check', sql`${table.amountCents} > 0`),
  index('bids_auction_amount_idx').on(
    table.auctionId,
    table.amountCents.desc(),
    table.createdAt.desc(),
    table.id.desc(),
  ),
  index('bids_bidder_user_id_idx').on(table.bidderUserId),
]);

export const auctionClosures = pgTable('auction_closures', {
  auctionId: integer('auction_id').primaryKey().references(() => auctions.id, { onDelete: 'cascade' }),
  closedAt: timestamp('closed_at', { withTimezone: true }).notNull(),
  finalBidCents: integer('final_bid_cents'),
  winningBidderUserId: integer('winning_bidder_user_id').references(() => users.id),
  winningBidderName: varchar('winning_bidder_name', { length: 40 }),
  bidCount: integer('bid_count').notNull(),
}, (table) => [
  check('auction_closures_final_bid_cents_check', sql`${table.finalBidCents} is null or ${table.finalBidCents} > 0`),
  check('auction_closures_bid_count_check', sql`${table.bidCount} >= 0`),
  check(
    'auction_closures_check',
    sql`${table.finalBidCents} is not null or (${table.winningBidderUserId} is null and ${table.winningBidderName} is null and ${table.bidCount} = 0)`,
  ),
  check('auction_closures_check1', sql`${table.finalBidCents} is null or ${table.bidCount} > 0`),
]);

export const outboxEvents = pgTable('outbox_events', {
  id: uuid('id').primaryKey(),
  eventType: varchar('event_type', { length: 80 }).$type<'auction.closed'>().notNull(),
  aggregateId: integer('aggregate_id').notNull().references(() => auctions.id, { onDelete: 'cascade' }),
  payload: jsonb('payload').$type<unknown>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  availableAt: timestamp('available_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  claimedUntil: timestamp('claimed_until', { withTimezone: true }),
  attempts: integer('attempts').notNull().default(0),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  lastError: varchar('last_error', { length: 1000 }),
}, (table) => [
  check('outbox_events_event_type_check', sql`${table.eventType} = 'auction.closed'`),
  check('outbox_events_attempts_check', sql`${table.attempts} >= 0`),
  index('outbox_events_pending_idx')
    .on(table.availableAt, table.createdAt)
    .where(sql`${table.publishedAt} is null`),
]);

export const auctionResultNotifications = pgTable('auction_result_notifications', {
  id: integer('id').generatedAlwaysAsIdentity().primaryKey(),
  eventId: uuid('event_id').notNull().references(() => outboxEvents.id, { onDelete: 'cascade' }),
  auctionId: integer('auction_id').notNull().references(() => auctions.id, { onDelete: 'cascade' }),
  recipientUserId: integer('recipient_user_id').notNull().references(() => users.id),
  noticeKind: varchar('notice_kind', { length: 16 }).$type<'seller' | 'winner'>().notNull(),
  title: varchar('title', { length: 120 }).notNull(),
  slug: varchar('slug', { length: 80 }).notNull(),
  finalBidCents: integer('final_bid_cents'),
  winningBidderName: varchar('winning_bidder_name', { length: 40 }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  dismissedAt: timestamp('dismissed_at', { withTimezone: true }),
}, (table) => [
  check('auction_result_notifications_notice_kind_check', sql`${table.noticeKind} in ('seller', 'winner')`),
  check(
    'auction_result_notifications_final_bid_cents_check',
    sql`${table.finalBidCents} is null or ${table.finalBidCents} > 0`,
  ),
  unique().on(table.auctionId, table.recipientUserId, table.noticeKind),
  unique().on(table.eventId, table.recipientUserId, table.noticeKind),
  index('auction_result_notifications_pending_idx')
    .on(table.recipientUserId, table.createdAt)
    .where(sql`${table.dismissedAt} is null`),
]);
