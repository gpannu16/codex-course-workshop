import { type FormEvent, useEffect, useState } from 'react';

import { createBid } from '../auctions';
import { formatCurrency, type DemoUser, type PostedAuction } from '../catalog';

export function BidForm({ auction, activeUser, onBidPlaced }: {
  auction: PostedAuction;
  activeUser: DemoUser | undefined;
  onBidPlaced: (auction: PostedAuction) => void;
}) {
  const [bidAmount, setBidAmount] = useState((auction.minimumBidCents / 100).toFixed(2));
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => setBidAmount((auction.minimumBidCents / 100).toFixed(2)), [auction.minimumBidCents]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      if (!activeUser) throw new Error('Select a demo user in the footer first.');
      const updated = await createBid(auction.slug, { bidderId: activeUser.id, bidAmount: Number(bidAmount) });
      onBidPlaced(updated);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not place your bid. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return <form className="bid-form" onSubmit={submit}>
    <p className="bid-user">Bidding as <strong>{activeUser?.displayName ?? 'Loading demo users…'}</strong></p>
    <label htmlFor="bid">Your bid <span>Minimum {formatCurrency(auction.minimumBidCents / 100)}</span></label>
    <div><span>$</span><input id="bid" name="bidAmount" type="number" inputMode="decimal" min={(auction.minimumBidCents / 100).toFixed(2)} max="21474836.47" step="0.01" required value={bidAmount} onChange={(event) => setBidAmount(event.target.value)} /><button type="submit" disabled={submitting || !activeUser}>{submitting ? 'Placing…' : 'Place bid'}</button></div>
    {error && <p className="bid-error" role="alert">{error}</p>}
  </form>;
}
