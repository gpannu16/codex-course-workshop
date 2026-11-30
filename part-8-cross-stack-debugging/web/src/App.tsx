import { useCallback, useEffect, useMemo, useState } from 'react';
import { io } from 'socket.io-client';

import { getAuction, getAuctions, getUsers } from './auctions';
import { catalog, formatCurrency, toCatalogItem, type DemoUser, type PostedAuction } from './catalog';
import { ProductArt } from './components/ProductArt';
import { ProductCard } from './components/ProductCard';
import { BidForm } from './components/BidForm';
import { BidHistory } from './components/BidHistory';
import { WinnerCheckoutPanel } from './components/WinnerCheckoutPanel';
import { SellerPaymentStatusPanel } from './components/SellerPaymentStatusPanel';
import { DemoUserSwitcher } from './components/DemoUserSwitcher';
import { SellPage } from './components/SellPage';
import { SiteHeader } from './components/SiteHeader';

type AuctionResultNotice = {
  id: number;
  auctionId: number;
  recipientUserId: number;
  role: 'seller' | 'winner';
  title: string;
  slug: string;
  finalBidCents: number | null;
  winningBidderName: string | null;
};

function useLiveAuctionItems() {
  const [auctions, setAuctions] = useState<PostedAuction[]>([]);
  const [clock, setClock] = useState(Date.now());
  const [error, setError] = useState('');

  useEffect(() => { getAuctions().then(setAuctions).catch(() => setError('New listings could not be loaded right now.')); }, []);
  useEffect(() => {
    const nextEnd = auctions
      .map((auction) => Date.parse(auction.endsAt))
      .filter((end) => end > clock)
      .sort((left, right) => left - right)[0];
    if (nextEnd === undefined) return;
    const timer = window.setTimeout(() => setClock(Date.now()), nextEnd - clock + 25);
    return () => window.clearTimeout(timer);
  }, [auctions, clock]);

  return { items: auctions.map(toCatalogItem), error };
}

function HomePage() {
  const { items: posted, error } = useLiveAuctionItems();
  return <>
    <section className="hero container"><div><p className="eyebrow">Compute deserves a second life</p><h1>Serious hardware.<br />Less serious prices.</h1><p>Bid on tested server equipment from data centers and operators across the country.</p><a className="hero-action" href="/sell">Post an auction <span>→</span></a></div><div className="hero-rack" aria-hidden="true"><span className="rack-light one" /><span className="rack-light two" /><span className="rack-light three" /><div className="rack-unit"><b>GPU–08</b><i /><i /><i /><i /></div><div className="rack-unit"><b>CORE–96</b><i /><i /><i /><i /></div><div className="rack-unit"><b>MEM–1.5T</b><i /><i /><i /><i /></div></div></section>
    <section className="catalog-section container"><div className="section-heading"><div><p className="eyebrow">Ending soon</p><h2>Equipment worth watching</h2></div><a href="/search">View all auctions <span>→</span></a></div><div className="product-grid">{[...posted, ...catalog].map((item) => <ProductCard key={item.slug} item={item} />)}</div>{error && <p className="form-error" role="status">{error}</p>}</section>
  </>;
}

function SearchPage({ query }: { query: string }) {
  const { items: posted, error } = useLiveAuctionItems();
  const normalized = query.toLowerCase();
  const results = [...posted, ...catalog].filter((item) => `${item.title} ${item.category} ${item.location} ${item.kicker}`.toLowerCase().includes(normalized));
  return <main className="search-page container"><div className="breadcrumbs"><a href="/">Home</a><span>/</span><span>Search</span></div><div className="search-heading"><div><p className="eyebrow">Catalog</p><h1>{query ? `Results for “${query}”` : 'All auctions'}</h1><p>{results.length} {results.length === 1 ? 'auction' : 'auctions'}</p></div><a className="hero-action" href="/sell">Post an auction <span>→</span></a></div>{error && <p className="form-error" role="status">{error}</p>}{results.length ? <div className="product-grid search-results">{results.map((item) => <ProductCard key={item.slug} item={item} />)}</div> : <div className="empty-state"><h2>No equipment found</h2><p>Try a broader term, like “GPU” or “memory.”</p><a href="/search">View all auctions</a></div>}</main>;
}

function ItemPage({ slug, activeUser, socket }: { slug: string; activeUser: DemoUser | undefined; socket: ReturnType<typeof io> | null }) {
  const [posted, setPosted] = useState<PostedAuction | null>(null);
  const [error, setError] = useState('');
  const isPosted = slug.startsWith('posted-');
  const applyAuctionSnapshot = useCallback((auction: PostedAuction) => {
    if (auction.slug !== slug) return;
    setPosted((current) => !current || auction.bidCount >= current.bidCount ? auction : current);
  }, [slug]);

  useEffect(() => {
    if (isPosted) getAuction(slug).then(applyAuctionSnapshot).catch((reason: Error) => setError(reason.message));
  }, [slug, isPosted, applyAuctionSnapshot]);
  useEffect(() => {
    if (!isPosted || !socket) return;

    const subscribe = () => socket.emit('auction.subscribe', { slug });
    socket.on('connect', subscribe);
    if (socket.connected) subscribe();
    const onSnapshot = (auction: PostedAuction) => applyAuctionSnapshot(auction);
    const onError = ({ error: message }: { error: string }) => setError(message);
    socket.on('auction.snapshot', onSnapshot);
    socket.on('auction.updated', onSnapshot);
    socket.on('auction.error', onError);
    return () => {
      if (socket.connected) socket.emit('auction.unsubscribe', { slug });
      socket.off('connect', subscribe);
      socket.off('auction.snapshot', onSnapshot);
      socket.off('auction.updated', onSnapshot);
      socket.off('auction.error', onError);
    };
  }, [slug, isPosted, applyAuctionSnapshot, socket]);
  useEffect(() => {
    if (!posted || posted.isEnded) return;
    const remaining = Date.parse(posted.endsAt) - Date.now();
    if (remaining <= 0) {
      setPosted((current) => current ? { ...current, isEnded: true } : current);
      return;
    }
    const timer = window.setTimeout(() => setPosted((current) => current ? { ...current, isEnded: true } : current), remaining + 25);
    return () => window.clearTimeout(timer);
  }, [posted?.endsAt, posted?.isEnded]);
  if (isPosted && !posted) return <main className="container item-page">{error ? <div className="empty-state"><h1>Auction unavailable</h1><p>{error}</p><a href="/">Back to auctions</a></div> : <p role="status">Loading auction…</p>}</main>;
  const item = isPosted ? (posted ? toCatalogItem(posted) : undefined) : catalog.find((candidate) => candidate.slug === slug);
  if (!item) return <main className="container empty-state"><h1>Auction not found</h1><a href="/">Back to Auction House</a></main>;
  const isEnded = Boolean(posted && (posted.isEnded || Date.parse(posted.endsAt) <= Date.now()));
  const ownAuction = Boolean(posted && activeUser && (posted.sellerUserId === activeUser.id || (posted.sellerUserId === null && posted.sellerName.toLowerCase() === activeUser.displayName.toLowerCase())));
  async function refreshAuction() {
    applyAuctionSnapshot(await getAuction(slug));
  }
  return <main className="item-page container"><div className="breadcrumbs"><a href="/">Home</a><span>/</span><a href={`/search?q=${encodeURIComponent(item.category)}`}>{item.category}</a><span>/</span><span>{item.title}</span></div><div className="item-layout"><div className="item-gallery"><ProductArt kind={item.art} label={`Illustration of ${item.title}`} /><div className="thumbnail-row"><button className="selected"><ProductArt kind={item.art} label="Main view" /></button><button type="button"><span>+</span><small>More photos soon</small></button></div></div><section className="item-summary"><p className="product-category">{item.category} · {item.condition}</p><h1>{item.title}</h1><p className="item-kicker">{item.kicker}</p><div className="auction-panel"><div className="current-price"><span>{isEnded ? 'Final bid' : 'Current bid'}</span><strong>{formatCurrency(item.currentPrice)}</strong><small>{item.bidCount} bids</small></div><div className="bidder"><span>{isEnded ? 'Final bidder' : 'Current bidder'}</span><strong>{item.currentBidder}</strong></div><div className="ending"><span>{isEnded ? 'Auction status' : 'Time left'}</span><strong>{isEnded ? 'Ended' : item.timeLeft}</strong></div>{item.posted && posted && (isEnded ? <p className="listing-note">This auction has ended. The final bid and bidder are shown above.</p> : ownAuction ? <p className="listing-note">This is your auction. Switch demo users in the footer to place a bid.</p> : <BidForm auction={posted} activeUser={activeUser} onBidPlaced={applyAuctionSnapshot} onAuctionRefresh={refreshAuction} />)}</div>{item.posted && posted && isEnded && activeUser && posted.currentBidderId === activeUser.id && <WinnerCheckoutPanel slug={slug} userId={activeUser.id} paymentResult={new URLSearchParams(window.location.search).get('payment')} />}{item.posted && posted && isEnded && activeUser && posted.currentBidderId !== null && posted.currentBidderId !== activeUser.id && ownAuction && <SellerPaymentStatusPanel slug={slug} userId={activeUser.id} />}<div className="seller-card"><span className="seller-avatar">{item.seller.charAt(0)}</span><div><small>Sold by</small><strong>{item.seller}</strong><span>{item.sellerRating} · {item.location}</span></div></div></section></div>{item.posted && posted && <BidHistory bids={posted.bidHistory ?? []} />}<div className="item-details-grid"><section><p className="eyebrow">About this item</p><h2>The details</h2><p>{item.description}</p></section><section className="spec-list"><p className="eyebrow">Specifications</p>{item.specs.map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}</section></div></main>;
}

function AuctionResultModal({ notice, onDismiss, dismissError }: { notice: AuctionResultNotice; onDismiss: (id: number) => void; dismissError: string }) {
  const message = notice.role === 'winner'
    ? 'You won this auction.'
    : notice.finalBidCents === null
      ? 'No bids were placed on this auction.'
      : `${notice.winningBidderName ?? 'A bidder'} won this auction.`;

  return <div className="result-modal-backdrop">
    <section className="result-modal" role="dialog" aria-modal="true" aria-labelledby="result-modal-title">
      <button className="result-modal-close" type="button" aria-label="Dismiss result notice" onClick={() => onDismiss(notice.id)}>×</button>
      <p className="eyebrow">{notice.role === 'winner' ? 'You won' : 'Auction closed'}</p>
      <h2 id="result-modal-title">{notice.title}</h2>
      <p className="result-modal-message">{message}</p>
      <div className="result-modal-price">
        <span>Final outcome</span>
        <strong>{notice.finalBidCents === null ? 'No bids' : formatCurrency(notice.finalBidCents / 100)}</strong>
      </div>
      <div className="result-modal-actions">
        <a className="hero-action" href={`/items/${encodeURIComponent(notice.slug)}`}>View auction <span>→</span></a>
        <button type="button" onClick={() => onDismiss(notice.id)}>Dismiss</button>
      </div>
      {dismissError && <p className="form-error" role="status">{dismissError}</p>}
    </section>
  </div>;
}

export function App() {
  const path = window.location.pathname;
  const params = new URLSearchParams(window.location.search);
  const query = params.get('q') ?? '';
  const [users, setUsers] = useState<DemoUser[]>([]);
  const [usersError, setUsersError] = useState('');
  const [activeUserId, setActiveUserId] = useState<number | null>(null);
  const [resultNotices, setResultNotices] = useState<AuctionResultNotice[]>([]);
  const [dismissError, setDismissError] = useState('');
  const socket = useMemo(() => activeUserId === null ? null : io({
    path: '/socket.io',
    autoConnect: false,
    auth: { userId: activeUserId },
  }), [activeUserId]);
  useEffect(() => {
    getUsers().then((available) => {
      setUsers(available);
      if (!available.length) return;
      const savedId = Number(window.sessionStorage.getItem('auction-demo-user-id'));
      const selected = available.find((user) => user.id === savedId)
        ?? available[Math.floor(Math.random() * available.length)]!;
      setActiveUserId(selected.id);
      window.sessionStorage.setItem('auction-demo-user-id', String(selected.id));
    }).catch(() => setUsersError('Demo users could not be loaded.'));
  }, []);
  useEffect(() => {
    if (!socket) return;
    const onResult = (notice: AuctionResultNotice) => {
      setDismissError('');
      setResultNotices((current) => current.some((item) => item.id === notice.id) ? current : [...current, notice]);
    };
    const onDismissed = ({ id }: { id: number }) => {
      setResultNotices((current) => current.filter((notice) => notice.id !== id));
      setDismissError('');
    };
    socket.on('notification.result', onResult);
    socket.on('notification.dismissed', onDismissed);
    socket.connect();
    return () => {
      socket.off('notification.result', onResult);
      socket.off('notification.dismissed', onDismissed);
      socket.disconnect();
    };
  }, [socket]);
  useEffect(() => { document.title = path.startsWith('/items/') ? `${catalog.find((item) => path.endsWith(item.slug))?.title ?? 'Auction'} · Auction House` : path === '/sell' ? 'Post an auction · Auction House' : 'Auction House'; }, [path]);
  const activeUser = users.find((user) => user.id === activeUserId);

  function changeActiveUser(id: number) {
    if (!users.some((user) => user.id === id)) return;
    setDismissError('');
    setActiveUserId(id);
    window.sessionStorage.setItem('auction-demo-user-id', String(id));
  }

  function dismissNotice(id: number) {
    if (!socket?.connected) {
      setDismissError('Reconnect to save this dismissal.');
      return;
    }
    setDismissError('');
    socket.emit('notification.dismiss', { id }, (result: { ok: boolean; error?: string }) => {
      if (!result.ok) setDismissError(result.error ?? 'The result notice could not be dismissed. Please try again.');
    });
  }

  let page = <HomePage />;
  if (path === '/search') page = <SearchPage query={query} />;
  if (path === '/sell') page = <SellPage activeUser={activeUser} />;
  if (path.startsWith('/items/')) page = <ItemPage slug={decodeURIComponent(path.slice('/items/'.length))} activeUser={activeUser} socket={socket} />;
  const visibleNotice = resultNotices.find((notice) => notice.recipientUserId === activeUserId);
  return <div className="app-shell"><SiteHeader initialQuery={query} activeUser={activeUser} />{page}<footer><div className="container footer-content"><span className="footer-brand">Auction House</span><p>{usersError || 'Choose who you are for this demo. No account or sign-in required.'}</p><DemoUserSwitcher users={users} selectedUserId={activeUserId} onChange={changeActiveUser} /></div></footer>{visibleNotice && <AuctionResultModal notice={visibleNotice} dismissError={dismissError} onDismiss={dismissNotice} />}</div>;
}
