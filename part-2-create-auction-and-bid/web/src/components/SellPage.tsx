import { type FormEvent, useState } from 'react';

import { createAuction } from '../auctions';
import { type DemoUser } from '../catalog';

function asLocalDateTimeInput(date: Date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export function SellPage({ activeUser }: { activeUser: DemoUser | undefined }) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    const form = new FormData(event.currentTarget);
    try {
      if (!activeUser) throw new Error('Select a demo user in the footer first.');
      const auction = await createAuction({
        sellerId: activeUser.id,
        title: String(form.get('title') ?? ''),
        category: String(form.get('category') ?? ''),
        location: String(form.get('location') ?? ''),
        condition: String(form.get('condition') ?? ''),
        description: String(form.get('description') ?? ''),
        startingPrice: Number(form.get('startingPrice')),
        endsAt: new Date(String(form.get('endsAt') ?? '')).toISOString(),
      });
      window.location.assign(`/items/${auction.slug}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not post your auction. Please try again.');
      setSubmitting(false);
    }
  }

  return <main className="sell-page container">
    <div className="breadcrumbs"><a href="/">Home</a><span>/</span><span>Post an auction</span></div>
    <div className="sell-heading"><p className="eyebrow">Seller desk</p><h1>Give great equipment its next chapter.</h1><p>Share the details, choose a starting price, and set how long your auction runs.</p></div>
    <form className="sell-form" onSubmit={submit}>
      <div className="sell-form-title"><span>01</span><div><h2>Listing details</h2><p>Tell buyers what you’re offering.</p></div></div>
      <div className="demo-identity-banner"><span>Posting as</span><strong>{activeUser?.displayName ?? 'Loading demo users…'}</strong><small>Change the demo user from the footer switcher.</small></div>
      <label>Auction title<input name="title" minLength={3} maxLength={120} required placeholder="e.g. NVIDIA RTX A6000 48GB" /></label>
      <div className="sell-form-row"><label>Category<select name="category" required defaultValue=""><option value="" disabled>Select a category</option><option>GPUs</option><option>CPUs</option><option>Memory</option><option>Chassis</option><option>Networking</option><option>Cooling</option><option>Other</option></select></label><label>Condition<select name="condition" required defaultValue=""><option value="" disabled>Select condition</option><option>New</option><option>Open box</option><option>Used · Fully tested</option><option>Used · Good</option><option>For parts or repair</option></select></label></div>
      <label>Location<input name="location" minLength={1} maxLength={120} required placeholder="e.g. Austin, TX" /></label>
      <label>Description<textarea name="description" minLength={10} maxLength={2000} required rows={5} placeholder="Describe the item, what’s included, and any useful details." /></label>
      <div className="sell-form-row"><label>Starting price<span className="input-with-prefix"><span>$</span><input name="startingPrice" type="number" min="0.01" step="0.01" required placeholder="250.00" /></span></label><label>Closing time<input name="endsAt" type="datetime-local" min={asLocalDateTimeInput(new Date(Date.now() + 30 * 60_000))} defaultValue={asLocalDateTimeInput(new Date(Date.now() + 60 * 60_000))} required /><small>Must be at least 30 minutes from now.</small></label></div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="sell-submit-row"><p>Your listing will appear in the auction catalog after it’s posted.</p><button className="hero-action" type="submit" disabled={submitting || !activeUser}>{submitting ? 'Posting…' : 'Post auction'} <span>→</span></button></div>
    </form>
  </main>;
}
