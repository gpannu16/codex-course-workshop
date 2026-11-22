import { useCallback, useEffect, useState } from 'react';
import { io } from 'socket.io-client';

import { getAuction, getAuctions, getUsers } from './auctions';
import { catalog, formatCurrency, toCatalogItem, type DemoUser, type PostedAuction } from './catalog';
import { ProductArt } from './components/ProductArt';
import { ProductCard } from './components/ProductCard';
import { BidForm } from './components/BidForm';
import { BidHistory } from './components/BidHistory';
import { DemoUserSwitcher } from './components/DemoUserSwitcher';
import { SellPage } from './components/SellPage';
import { SiteHeader } from './components/SiteHeader';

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

function ItemPage({ slug, activeUser }: { slug: string; activeUser: DemoUser | undefined }) {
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
    if (!isPosted) return;

    const socket = io({ path: '/socket.io' });
    const subscribe = () => socket.emit('auction.subscribe', { slug });
    socket.once('connect', subscribe);
    if (socket.connected) subscribe();
    socket.on('auction.snapshot', applyAuctionSnapshot);
    socket.on('auction.updated', applyAuctionSnapshot);
    return () => { socket.disconnect(); };
  }, [slug, isPosted, applyAuctionSnapshot]);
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
  return <main className="item-page container"><div className="breadcrumbs"><a href="/">Home</a><span>/</span><a href={`/search?q=${encodeURIComponent(item.category)}`}>{item.category}</a><span>/</span><span>{item.title}</span></div><div className="item-layout"><div className="item-gallery"><ProductArt kind={item.art} label={`Illustration of ${item.title}`} /><div className="thumbnail-row"><button className="selected"><ProductArt kind={item.art} label="Main view" /></button><button type="button"><span>+</span><small>More photos soon</small></button></div></div><section className="item-summary"><p className="product-category">{item.category} · {item.condition}</p><h1>{item.title}</h1><p className="item-kicker">{item.kicker}</p><div className="auction-panel"><div className="current-price"><span>{isEnded ? 'Final bid' : 'Current bid'}</span><strong>{formatCurrency(item.currentPrice)}</strong><small>{item.bidCount} bids</small></div><div className="bidder"><span>{isEnded ? 'Final bidder' : 'Current bidder'}</span><strong>{item.currentBidder}</strong></div><div className="ending"><span>{isEnded ? 'Auction status' : 'Time left'}</span><strong>{isEnded ? 'Ended' : item.timeLeft}</strong></div>{item.posted && posted && (isEnded ? <p className="listing-note">This auction has ended. The final bid and bidder are shown above.</p> : ownAuction ? <p className="listing-note">This is your auction. Switch demo users in the footer to place a bid.</p> : <BidForm auction={posted} activeUser={activeUser} onBidPlaced={applyAuctionSnapshot} onAuctionRefresh={refreshAuction} />)}</div><div className="seller-card"><span className="seller-avatar">{item.seller.charAt(0)}</span><div><small>Sold by</small><strong>{item.seller}</strong><span>{item.sellerRating} · {item.location}</span></div></div></section></div>{item.posted && posted && <BidHistory bids={posted.bidHistory ?? []} />}<div className="item-details-grid"><section><p className="eyebrow">About this item</p><h2>The details</h2><p>{item.description}</p></section><section className="spec-list"><p className="eyebrow">Specifications</p>{item.specs.map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}</section></div></main>;
}

export function App() {
  const path = window.location.pathname;
  const params = new URLSearchParams(window.location.search);
  const query = params.get('q') ?? '';
  const [users, setUsers] = useState<DemoUser[]>([]);
  const [usersError, setUsersError] = useState('');
  const [activeUserId, setActiveUserId] = useState<number | null>(null);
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
  useEffect(() => { document.title = path.startsWith('/items/') ? `${catalog.find((item) => path.endsWith(item.slug))?.title ?? 'Auction'} · Auction House` : path === '/sell' ? 'Post an auction · Auction House' : 'Auction House'; }, [path]);
  const activeUser = users.find((user) => user.id === activeUserId);

  function changeActiveUser(id: number) {
    if (!users.some((user) => user.id === id)) return;
    setActiveUserId(id);
    window.sessionStorage.setItem('auction-demo-user-id', String(id));
  }

  let page = <HomePage />;
  if (path === '/search') page = <SearchPage query={query} />;
  if (path === '/sell') page = <SellPage activeUser={activeUser} />;
  if (path.startsWith('/items/')) page = <ItemPage slug={decodeURIComponent(path.slice('/items/'.length))} activeUser={activeUser} />;
  return <div className="app-shell"><SiteHeader initialQuery={query} activeUser={activeUser} />{page}<footer><div className="container footer-content"><span className="footer-brand">Auction House</span><p>{usersError || 'Choose who you are for this demo. No account or sign-in required.'}</p><DemoUserSwitcher users={users} selectedUserId={activeUserId} onChange={changeActiveUser} /></div></footer></div>;
}
