import { type DemoUser, type PostedAuction } from './catalog';

type AuctionListResponse = { auctions: PostedAuction[] };
type AuctionResponse = { auction: PostedAuction };
type UsersResponse = { users: DemoUser[] };

export type AuctionPurchase = {
  auctionId: number;
  status: 'pending' | 'paid';
  amountCents: number;
};

type PurchaseResponse = { purchase: AuctionPurchase };
type CheckoutResponse = { checkoutUrl: string };

export class StaleBidError extends Error {
  constructor() {
    super('Your bid was based on an older auction state.');
    this.name = 'StaleBidError';
  }
}

export class AuctionClosedError extends Error {
  constructor() {
    super('This auction has ended and is no longer accepting bids.');
    this.name = 'AuctionClosedError';
  }
}

async function readError(response: Response): Promise<string> {
  const body = await response.json().catch(() => ({})) as { error?: string };
  return body.error ?? 'Something went wrong. Please try again.';
}

export async function getAuctions(): Promise<PostedAuction[]> {
  const response = await fetch('/api/auctions');
  if (!response.ok) throw new Error(await readError(response));
  return (await response.json() as AuctionListResponse).auctions;
}

export async function getUsers(): Promise<DemoUser[]> {
  const response = await fetch('/api/users');
  if (!response.ok) throw new Error(await readError(response));
  return (await response.json() as UsersResponse).users;
}

export async function getAuction(slug: string): Promise<PostedAuction> {
  const response = await fetch(`/api/auctions/${encodeURIComponent(slug)}`);
  if (!response.ok) throw new Error(await readError(response));
  return (await response.json() as AuctionResponse).auction;
}

export async function getAuctionPurchase(slug: string, userId: number): Promise<AuctionPurchase | null> {
  const response = await fetch(`/api/auctions/${encodeURIComponent(slug)}/purchase?userId=${userId}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(await readError(response));
  return (await response.json() as PurchaseResponse).purchase;
}

export async function startAuctionCheckout(slug: string, userId: number): Promise<string> {
  const response = await fetch(`/api/auctions/${encodeURIComponent(slug)}/checkout`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userId }),
  });
  if (!response.ok) throw new Error(await readError(response));
  return (await response.json() as CheckoutResponse).checkoutUrl;
}

export async function createAuction(input: {
  sellerId: number;
  title: string;
  category: string;
  location: string;
  condition: string;
  description: string;
  startingPrice: number;
  endsAt: string;
}): Promise<PostedAuction> {
  const response = await fetch('/api/auctions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new Error(await readError(response));
  return (await response.json() as AuctionResponse).auction;
}

export async function createBid(auctionSlug: string, input: {
  bidderId: number;
  bidAmount: number;
  expectedCurrentBidCents: number;
  expectedBidCount: number;
}): Promise<PostedAuction> {
  const response = await fetch(`/api/auctions/${encodeURIComponent(auctionSlug)}/bids`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string; code?: string };
    if (response.status === 409 && body.code === 'STALE_BID') throw new StaleBidError();
    if (response.status === 409 && body.code === 'AUCTION_CLOSED') throw new AuctionClosedError();
    throw new Error(body.error ?? 'Something went wrong. Please try again.');
  }
  return (await response.json() as AuctionResponse).auction;
}
