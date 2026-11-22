import { type DemoUser, type PostedAuction } from './catalog';

type AuctionListResponse = { auctions: PostedAuction[] };
type AuctionResponse = { auction: PostedAuction };
type UsersResponse = { users: DemoUser[] };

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

export async function createBid(auctionSlug: string, input: { bidderId: number; bidAmount: number }): Promise<PostedAuction> {
  const response = await fetch(`/api/auctions/${encodeURIComponent(auctionSlug)}/bids`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new Error(await readError(response));
  return (await response.json() as AuctionResponse).auction;
}
