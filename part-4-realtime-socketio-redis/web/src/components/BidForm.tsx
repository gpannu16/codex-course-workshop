import { type FormEvent, useEffect, useRef, useState } from 'react';

import { AuctionClosedError, createBid, StaleBidError } from '../auctions';
import { formatCurrency, type DemoUser, type PostedAuction } from '../catalog';

export function BidForm({ auction, activeUser, onBidPlaced, onAuctionRefresh }: {
  auction: PostedAuction;
  activeUser: DemoUser | undefined;
  onBidPlaced: (auction: PostedAuction) => void;
  onAuctionRefresh: () => Promise<void>;
}) {
  const [bidAmount, setBidAmount] = useState((auction.minimumBidCents / 100).toFixed(2));
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const bidAmountEdited = useRef(false);
  const preserveAmountAfterRefresh = useRef(false);

  useEffect(() => {
    if (preserveAmountAfterRefresh.current) {
      preserveAmountAfterRefresh.current = false;
      return;
    }
    if (!bidAmountEdited.current) setBidAmount((auction.minimumBidCents / 100).toFixed(2));
  }, [auction.minimumBidCents]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      if (!activeUser) throw new Error('Select a demo user in the footer first.');
      const updated = await createBid(auction.slug, {
        bidderId: activeUser.id,
        bidAmount: Number(bidAmount),
        expectedCurrentBidCents: auction.currentBidCents,
        expectedBidCount: auction.bidCount,
      });
      bidAmountEdited.current = false;
      setBidAmount((updated.minimumBidCents / 100).toFixed(2));
      onBidPlaced(updated);
    } catch (reason) {
      if (reason instanceof AuctionClosedError) {
        try {
          await onAuctionRefresh();
        } catch {
          setError('This auction has ended. Reload the page to see its final bid and history.');
        }
        return;
      }
      if (reason instanceof StaleBidError) {
        preserveAmountAfterRefresh.current = true;
        try {
          await onAuctionRefresh();
          setError('Another bid was accepted first. Auction details have been refreshed. Review the latest minimum and your amount before bidding again.');
        } catch {
          preserveAmountAfterRefresh.current = false;
          setError('Another bid was accepted first, but the auction could not be refreshed. Reload this page before bidding again.');
        }
        return;
      }
      setError(reason instanceof Error ? reason.message : 'Could not place your bid. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return <form className="bid-form" onSubmit={submit}>
    <p className="bid-user">Bidding as <strong>{activeUser?.displayName ?? 'Loading demo users…'}</strong></p>
    <label htmlFor="bid">Your bid <span>Minimum {formatCurrency(auction.minimumBidCents / 100)}</span></label>
    <div><span>$</span><input id="bid" name="bidAmount" type="number" inputMode="decimal" min={(auction.minimumBidCents / 100).toFixed(2)} max="21474836.47" step="0.01" required value={bidAmount} onFocus={() => { bidAmountEdited.current = true; }} onChange={(event) => { bidAmountEdited.current = true; setBidAmount(event.target.value); }} /><button type="submit" disabled={submitting || !activeUser}>{submitting ? 'Placing…' : 'Place bid'}</button></div>
    {error && <p className="bid-error" role="alert">{error}</p>}
  </form>;
}
