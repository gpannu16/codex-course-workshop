import { useEffect, useState } from 'react';

import { formatCurrency } from '../catalog';
import { getAuctionPurchase, type AuctionPurchase } from '../auctions';

export function SellerPaymentStatusPanel({ slug, userId }: { slug: string; userId: number }) {
  const [purchase, setPurchase] = useState<AuctionPurchase | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    async function refresh() {
      try {
        const current = await getAuctionPurchase(slug, userId);
        if (!active) return;
        setPurchase(current);
        setError('');
      } catch (reason) {
        if (!active) return;
        setError(reason instanceof Error ? reason.message : 'Payment status could not be loaded.');
      } finally {
        if (active) setLoading(false);
      }
    }

    void refresh();
    const interval = window.setInterval(() => void refresh(), 5000);
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
    };
  }, [slug, userId]);

  return <section className="seller-payment-status" aria-labelledby="seller-payment-status-title">
    <div className="seller-payment-heading">
      <p className="eyebrow">Seller update</p>
      <h2 id="seller-payment-status-title">Payment status</h2>
    </div>
    {loading && <p role="status">Loading payment status…</p>}
    {!loading && purchase?.status === 'pending' && <div className="seller-payment-state pending" role="status">
      <strong>Payment pending</strong>
      <span>The winning bidder has not completed payment yet.</span>
      <small>Winning bid · {formatCurrency(purchase.amountCents / 100)}</small>
    </div>}
    {!loading && purchase?.status === 'paid' && <div className="seller-payment-state paid" role="status">
      <strong>Payment received</strong>
      <span>The winning bidder’s payment is confirmed.</span>
      <small>Winning bid · {formatCurrency(purchase.amountCents / 100)}</small>
    </div>}
    {!loading && !purchase && <p className="seller-payment-hint" role="status">The winner’s purchase is being finalized.</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <p className="seller-payment-footnote">This status updates automatically and does not require action from you.</p>
  </section>;
}
