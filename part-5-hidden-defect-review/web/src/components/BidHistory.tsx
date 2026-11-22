import { formatCurrency, type BidHistoryEntry } from '../catalog';

export function BidHistory({ bids }: { bids: BidHistoryEntry[] }) {
  return <section className="bid-history" aria-labelledby="bid-history-title">
    <div className="bid-history-heading">
      <div>
        <p className="eyebrow">Auction activity</p>
        <h2 id="bid-history-title">Bid history</h2>
      </div>
      <span>{bids.length} {bids.length === 1 ? 'bid' : 'bids'}</span>
    </div>
    {bids.length ? <ol>
      {bids.map((bid) => <li key={bid.id}>
        <div><strong>{bid.bidderName}</strong><time dateTime={bid.createdAt}>{new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(bid.createdAt))}</time></div>
        <strong>{formatCurrency(bid.amountCents / 100)}</strong>
      </li>)}
    </ol> : <p className="bid-history-empty">No bids yet. The first bid must meet the starting price.</p>}
  </section>;
}
