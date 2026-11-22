import { useCallback, useEffect, useState } from 'react';

import { formatCurrency } from '../catalog';
import { getAuctionPurchase, startAuctionCheckout, type AuctionPurchase } from '../auctions';

export function WinnerCheckoutPanel({ slug, userId, paymentResult }: {
  slug: string;
  userId: number;
  paymentResult: string | null;
}) {
  const [purchase, setPurchase] = useState<AuctionPurchase | null>(null);
  const [loading, setLoading] = useState(true);
  const [openingCheckout, setOpeningCheckout] = useState(false);
  const [error, setError] = useState('');

  const refreshPurchase = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      setPurchase(await getAuctionPurchase(slug, userId));
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Purchase status could not be loaded.');
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [slug, userId]);

  useEffect(() => {
    void refreshPurchase();
  }, [refreshPurchase]);

  useEffect(() => {
    if (loading || purchase) return;
    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      if (attempts > 15) {
        window.clearInterval(timer);
        return;
      }
      void refreshPurchase(true);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [loading, purchase, refreshPurchase]);

  useEffect(() => {
    if (paymentResult !== 'success' || purchase?.status !== 'pending') return;
    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      if (attempts > 15) {
        window.clearInterval(timer);
        return;
      }
      void refreshPurchase(true);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [paymentResult, purchase?.status, refreshPurchase]);

  async function openCheckout() {
    setOpeningCheckout(true);
    setError('');
    try {
      const checkoutUrl = await startAuctionCheckout(slug, userId);
      window.location.assign(checkoutUrl);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Checkout could not be opened. Please try again.');
      setOpeningCheckout(false);
    }
  }

  return <section className="winner-checkout" aria-labelledby="winner-checkout-title">
    <div className="winner-checkout-heading">
      <p className="eyebrow">Winner checkout</p>
      <h2 id="winner-checkout-title">Complete your purchase</h2>
    </div>
    {loading && <p role="status">Loading your purchase…</p>}
    {!loading && purchase?.status === 'paid' && <div className="checkout-confirmed" role="status">
      <span className="checkout-check" aria-hidden="true">✓</span>
      <div><strong>Payment confirmed</strong><span>{formatCurrency(purchase.amountCents / 100)} paid</span></div>
    </div>}
    {!loading && purchase?.status === 'pending' && <>
      {paymentResult === 'cancelled' && <p className="checkout-hint" role="status">Checkout was canceled. Your purchase is still pending, so you can try again.</p>}
      {paymentResult === 'success' && <p className="checkout-hint" role="status">We’re confirming your payment. This usually takes a moment.</p>}
      <p className="checkout-total"><span>Winning bid</span><strong>{formatCurrency(purchase.amountCents / 100)}</strong></p>
      <button className="checkout-action" type="button" disabled={openingCheckout} onClick={() => void openCheckout()}>
        {openingCheckout ? 'Opening secure checkout…' : 'Continue to secure checkout'}
      </button>
    </>}
    {!loading && !purchase && <p className="checkout-hint" role="status">Your winning purchase is being finalized. Refresh this page shortly.</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <p className="checkout-footnote">Payments are handled on the hosted test checkout. Card details are not stored here.</p>
  </section>;
}
