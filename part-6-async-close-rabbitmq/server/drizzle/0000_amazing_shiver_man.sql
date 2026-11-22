CREATE TABLE IF NOT EXISTS "auction_closures" (
	"auction_id" integer PRIMARY KEY NOT NULL,
	"closed_at" timestamp with time zone NOT NULL,
	"final_bid_cents" integer,
	"winning_bidder_user_id" integer,
	"winning_bidder_name" varchar(40),
	"bid_count" integer NOT NULL,
	CONSTRAINT "auction_closures_final_bid_cents_check" CHECK ("auction_closures"."final_bid_cents" is null or "auction_closures"."final_bid_cents" > 0),
	CONSTRAINT "auction_closures_bid_count_check" CHECK ("auction_closures"."bid_count" >= 0),
	CONSTRAINT "auction_closures_check" CHECK ("auction_closures"."final_bid_cents" is not null or ("auction_closures"."winning_bidder_user_id" is null and "auction_closures"."winning_bidder_name" is null and "auction_closures"."bid_count" = 0)),
	CONSTRAINT "auction_closures_check1" CHECK ("auction_closures"."final_bid_cents" is null or "auction_closures"."bid_count" > 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "auction_result_notifications" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "auction_result_notifications_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"event_id" uuid NOT NULL,
	"auction_id" integer NOT NULL,
	"recipient_user_id" integer NOT NULL,
	"notice_kind" varchar(16) NOT NULL,
	"title" varchar(120) NOT NULL,
	"slug" varchar(80) NOT NULL,
	"final_bid_cents" integer,
	"winning_bidder_name" varchar(40),
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"dismissed_at" timestamp with time zone,
	CONSTRAINT "auction_result_notifications_auction_id_recipient_user_id_notice_kind_unique" UNIQUE("auction_id","recipient_user_id","notice_kind"),
	CONSTRAINT "auction_result_notifications_event_id_recipient_user_id_notice_kind_unique" UNIQUE("event_id","recipient_user_id","notice_kind"),
	CONSTRAINT "auction_result_notifications_notice_kind_check" CHECK ("auction_result_notifications"."notice_kind" in ('seller', 'winner')),
	CONSTRAINT "auction_result_notifications_final_bid_cents_check" CHECK ("auction_result_notifications"."final_bid_cents" is null or "auction_result_notifications"."final_bid_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "auctions" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "auctions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"seller_name" varchar(40) NOT NULL,
	"seller_user_id" integer,
	"title" varchar(120) NOT NULL,
	"category" varchar(40) NOT NULL,
	"location" varchar(120) NOT NULL,
	"condition" varchar(80) NOT NULL,
	"description" text NOT NULL,
	"starting_price_cents" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	CONSTRAINT "auctions_seller_name_check" CHECK (length(btrim("auctions"."seller_name")) between 1 and 40),
	CONSTRAINT "auctions_title_check" CHECK (length(btrim("auctions"."title")) between 3 and 120),
	CONSTRAINT "auctions_category_check" CHECK (length(btrim("auctions"."category")) between 1 and 40),
	CONSTRAINT "auctions_condition_check" CHECK (length(btrim("auctions"."condition")) between 1 and 80),
	CONSTRAINT "auctions_description_check" CHECK (length(btrim("auctions"."description")) between 10 and 2000),
	CONSTRAINT "auctions_starting_price_cents_check" CHECK ("auctions"."starting_price_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bids" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bids_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"auction_id" integer NOT NULL,
	"bidder_user_id" integer,
	"bidder_name" varchar(40) NOT NULL,
	"amount_cents" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bids_bidder_name_check" CHECK (length(btrim("bids"."bidder_name")) between 1 and 40),
	CONSTRAINT "bids_amount_cents_check" CHECK ("bids"."amount_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "outbox_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"event_type" varchar(80) NOT NULL,
	"aggregate_id" integer NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"available_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"claimed_until" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"published_at" timestamp with time zone,
	"last_error" varchar(1000),
	CONSTRAINT "outbox_events_event_type_check" CHECK ("outbox_events"."event_type" = 'auction.closed'),
	CONSTRAINT "outbox_events_attempts_check" CHECK ("outbox_events"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "users" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "users_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"display_name" varchar(40) NOT NULL,
	CONSTRAINT "users_display_name_key" UNIQUE("display_name"),
	CONSTRAINT "users_display_name_check" CHECK (length(btrim("users"."display_name")) between 1 and 40)
);
--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'auction_closures'::regclass AND conname IN ('auction_closures_auction_id_fkey', 'auction_closures_auction_id_auctions_id_fk')) THEN
  ALTER TABLE "auction_closures" ADD CONSTRAINT "auction_closures_auction_id_auctions_id_fk" FOREIGN KEY ("auction_id") REFERENCES "public"."auctions"("id") ON DELETE cascade ON UPDATE no action;
 END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'auction_closures'::regclass AND conname IN ('auction_closures_winning_bidder_user_id_fkey', 'auction_closures_winning_bidder_user_id_users_id_fk')) THEN
  ALTER TABLE "auction_closures" ADD CONSTRAINT "auction_closures_winning_bidder_user_id_users_id_fk" FOREIGN KEY ("winning_bidder_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
 END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'auction_result_notifications'::regclass AND conname IN ('auction_result_notifications_event_id_fkey', 'auction_result_notifications_event_id_outbox_events_id_fk')) THEN
  ALTER TABLE "auction_result_notifications" ADD CONSTRAINT "auction_result_notifications_event_id_outbox_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."outbox_events"("id") ON DELETE cascade ON UPDATE no action;
 END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'auction_result_notifications'::regclass AND conname IN ('auction_result_notifications_auction_id_fkey', 'auction_result_notifications_auction_id_auctions_id_fk')) THEN
  ALTER TABLE "auction_result_notifications" ADD CONSTRAINT "auction_result_notifications_auction_id_auctions_id_fk" FOREIGN KEY ("auction_id") REFERENCES "public"."auctions"("id") ON DELETE cascade ON UPDATE no action;
 END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'auction_result_notifications'::regclass AND conname IN ('auction_result_notifications_recipient_user_id_fkey', 'auction_result_notifications_recipient_user_id_users_id_fk')) THEN
  ALTER TABLE "auction_result_notifications" ADD CONSTRAINT "auction_result_notifications_recipient_user_id_users_id_fk" FOREIGN KEY ("recipient_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
 END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'auctions'::regclass AND conname IN ('auctions_seller_user_id_fkey', 'auctions_seller_user_id_users_id_fk')) THEN
  ALTER TABLE "auctions" ADD CONSTRAINT "auctions_seller_user_id_users_id_fk" FOREIGN KEY ("seller_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
 END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'bids'::regclass AND conname IN ('bids_auction_id_fkey', 'bids_auction_id_auctions_id_fk')) THEN
  ALTER TABLE "bids" ADD CONSTRAINT "bids_auction_id_auctions_id_fk" FOREIGN KEY ("auction_id") REFERENCES "public"."auctions"("id") ON DELETE cascade ON UPDATE no action;
 END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'bids'::regclass AND conname IN ('bids_bidder_user_id_fkey', 'bids_bidder_user_id_users_id_fk')) THEN
  ALTER TABLE "bids" ADD CONSTRAINT "bids_bidder_user_id_users_id_fk" FOREIGN KEY ("bidder_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
 END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'outbox_events'::regclass AND conname IN ('outbox_events_aggregate_id_fkey', 'outbox_events_aggregate_id_auctions_id_fk')) THEN
  ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_aggregate_id_auctions_id_fk" FOREIGN KEY ("aggregate_id") REFERENCES "public"."auctions"("id") ON DELETE cascade ON UPDATE no action;
 END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "auction_result_notifications_pending_idx" ON "auction_result_notifications" USING btree ("recipient_user_id","created_at") WHERE "auction_result_notifications"."dismissed_at" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "auctions_created_at_idx" ON "auctions" USING btree ("created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "auctions_seller_user_id_idx" ON "auctions" USING btree ("seller_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bids_auction_amount_idx" ON "bids" USING btree ("auction_id","amount_cents" DESC NULLS LAST,"created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bids_bidder_user_id_idx" ON "bids" USING btree ("bidder_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outbox_events_pending_idx" ON "outbox_events" USING btree ("available_at","created_at") WHERE "outbox_events"."published_at" is null;
--> statement-breakpoint
INSERT INTO "users" ("display_name") VALUES
	('Alex Morgan'),
	('Jordan Lee'),
	('Riley Chen'),
	('Casey Patel'),
	('Taylor Brooks'),
	('Avery Kim'),
	('Morgan Diaz'),
	('Quinn Rivera'),
	('Jamie Park'),
	('Skyler Reed')
ON CONFLICT ("display_name") DO NOTHING;
