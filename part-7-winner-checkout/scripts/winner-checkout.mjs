import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import pg from 'pg';

const baseUrl = process.env.WINNER_CHECKOUT_BASE_URL ?? 'http://localhost:5107';
const stripeUrl = process.env.STRIPE_PUBLIC_URL ?? 'http://127.0.0.1:7107';
const databaseUrl = process.env.DATABASE_URL ?? 'postgres://auction:auction@localhost:55432/auction_part_7';
const edgePath = process.env.EDGE_PATH ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const keepOpen = process.env.WINNER_CHECKOUT_KEEP_OPEN === '1';
const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 1500 });
const browsers = [];
const auctionIds = [];

function log(message) {
  process.stdout.write(`[Winner Checkout] ${message}\n`);
}

async function waitFor(url, label) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch { /* service is still starting */ }
    await delay(300);
  }
  throw new Error(`${label} did not become available at ${url}`);
}

async function openEdge(position) {
  const browser = await chromium.launch({
    headless: false,
    executablePath: edgePath,
    args: ['--window-size=960,540', `--window-position=${position[0]},${position[1]}`],
  });
  browsers.push(browser);
  return browser.newContext({ viewport: { width: 940, height: 470 } }).then((context) => context.newPage());
}

async function selectUser(page, displayName) {
  const picker = page.locator('#demo-user');
  await picker.waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const select = document.querySelector('#demo-user');
    return select instanceof HTMLSelectElement && !select.disabled && select.options.length > 1;
  });
  await picker.selectOption({ label: displayName });
}

async function createAuction(title, sellerId) {
  const response = await fetch(`${baseUrl}/api/auctions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sellerId,
      title,
      category: 'GPUs',
      location: 'Checkout test lab',
      condition: 'Used · Fully tested',
      description: 'A listing created by the Part 7 winner checkout browser scenario.',
      startingPrice: 100,
      endsAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    }),
  });
  assert.equal(response.status, 201, 'the test auction should be created');
  const { auction } = await response.json();
  auctionIds.push(auction.id);
  return auction;
}

async function placeBid(page, auction) {
  await page.locator('#bid').fill('100.00');
  const response = page.waitForResponse((candidate) =>
    candidate.url().includes(`/api/auctions/${auction.slug}/bids`) && candidate.request().method() === 'POST');
  await page.getByRole('button', { name: 'Place bid' }).click();
  assert.equal((await response).status(), 201, 'the winning bid should be accepted');
}

async function closeSoon(auctionId) {
  const result = await pool.query(
    `UPDATE auctions SET ends_at = clock_timestamp() + interval '2 seconds'
     WHERE id = $1 RETURNING id`,
    [auctionId],
  );
  assert.equal(result.rowCount, 1);
}

async function dismissResult(page) {
  const dialog = page.getByRole('dialog');
  await dialog.waitFor({ state: 'visible', timeout: 15_000 });
  await dialog.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
}

async function checkoutWithCard(page, cardNumber) {
  await page.getByLabel('Card number').fill(cardNumber);
  await page.getByLabel('Expiration').fill('12 / 40');
  await page.getByLabel('CVC').fill('123');
  await page.getByRole('button', { name: /^Pay / }).click();
}

async function finishWinningAuction({ sellerPage, winnerPage, observerPage, winner, title, cancelFirst }) {
  const auction = await createAuction(title, 1);
  await Promise.all([
    sellerPage.goto(`${baseUrl}/items/${auction.slug}`),
    winnerPage.goto(`${baseUrl}/items/${auction.slug}`),
    observerPage.goto(`${baseUrl}/items/${auction.slug}`),
  ]);
  await Promise.all([
    selectUser(sellerPage, 'Alex Morgan'),
    selectUser(winnerPage, winner),
    selectUser(observerPage, 'Riley Chen'),
  ]);
  await placeBid(winnerPage, auction);
  await closeSoon(auction.id);

  await Promise.all([dismissResult(sellerPage), dismissResult(winnerPage)]);
  await winnerPage.getByRole('heading', { name: 'Complete your purchase' }).waitFor({ state: 'visible' });
  await sellerPage.getByRole('heading', { name: 'Payment status' }).waitFor({ state: 'visible' });
  await sellerPage.locator('.seller-payment-state.pending').getByText('Payment pending', { exact: true }).waitFor({ state: 'visible' });
  assert.equal(await sellerPage.getByRole('button', { name: 'Continue to secure checkout' }).count(), 0,
    'the seller should see payment status without winner checkout controls');
  await observerPage.waitForTimeout(1000);
  assert.equal(await observerPage.getByRole('heading', { name: 'Complete your purchase' }).count(), 0,
    'an unrelated demo user should not see the winner checkout panel');
  assert.equal(await observerPage.getByRole('heading', { name: 'Payment status' }).count(), 0,
    'an unrelated demo user should not see seller payment status');
  assert.match(await winnerPage.locator('.checkout-total').innerText(), /\$100\.00/);

  if (cancelFirst) {
    await winnerPage.getByRole('button', { name: 'Continue to secure checkout' }).click();
    await winnerPage.waitForURL((url) => url.origin === new URL(stripeUrl).origin && url.pathname.startsWith('/checkout/cs_test_'));
    await winnerPage.getByRole('link', { name: 'Cancel' }).click();
    await winnerPage.waitForURL((url) => url.pathname === `/items/${auction.slug}` && url.searchParams.get('payment') === 'cancelled');
    await winnerPage.getByText('Checkout was canceled. Your purchase is still pending', { exact: false }).waitFor({ state: 'visible' });
    log('Cancel returned to the auction with the same purchase ready to resume.');
  }

  await winnerPage.getByRole('button', { name: 'Continue to secure checkout' }).click();
  await winnerPage.waitForURL((url) => url.origin === new URL(stripeUrl).origin && url.pathname.startsWith('/checkout/cs_test_'));
  await checkoutWithCard(winnerPage, '4000 0000 0000 0002');
  await winnerPage.getByRole('alert').getByText('Your card was declined. Use a different card and try again.').waitFor({ state: 'visible' });
  assert.match(winnerPage.url(), /^http:\/\/127\.0\.0\.1:7107\/checkout\/cs_test_/);
  log('Declined payment stayed on the hosted checkout for a retry.');

  await checkoutWithCard(winnerPage, '4242 4242 4242 4242');
  await winnerPage.waitForURL((url) =>
    url.pathname === `/items/${auction.slug}` && url.searchParams.get('payment') === 'success', { timeout: 15_000 });
  await winnerPage.getByRole('status').getByText('Payment confirmed').waitFor({ state: 'visible', timeout: 15_000 });
  assert.match(await winnerPage.locator('.checkout-confirmed').innerText(), /\$100\.00/);
  await sellerPage.locator('.seller-payment-state.paid').getByText('Payment received', { exact: true }).waitFor({ state: 'visible', timeout: 15_000 });
  await sellerPage.reload();
  await sellerPage.locator('.seller-payment-state.paid').getByText('Payment received', { exact: true }).waitFor({ state: 'visible', timeout: 15_000 });
  log(`${winner} completed payment and saw durable paid status after returning from the mock.`);
  log('The seller saw pending change to paid without checkout controls, then reloaded and still saw paid.');
  return auction;
}

async function main() {
  await waitFor(`${baseUrl}/api/health`, 'Fastify API');
  await waitFor('http://localhost:3207/health', 'Notification worker');
  await waitFor(`${stripeUrl}/health`, 'Stripe mock');
  const usersResponse = await fetch(`${baseUrl}/api/users`);
  const { users } = await usersResponse.json();
  assert.ok(users.some((user) => user.displayName === 'Jordan Lee'));
  assert.ok(users.some((user) => user.displayName === 'Casey Patel'));

  const sellerPage = await openEdge([0, 0]);
  const jordanPage = await openEdge([960, 0]);
  const caseyPage = await openEdge([0, 540]);
  await finishWinningAuction({
    sellerPage,
    winnerPage: jordanPage,
    observerPage: caseyPage,
    winner: 'Jordan Lee',
    title: `Winner checkout ${new Date().toISOString()}`,
    cancelFirst: false,
  });
  const paidSellerAuction = await finishWinningAuction({
    sellerPage,
    winnerPage: caseyPage,
    observerPage: jordanPage,
    winner: 'Casey Patel',
    title: `Resume checkout ${new Date().toISOString()}`,
    cancelFirst: true,
  });

  const noBidAuction = await createAuction(`No bid checkout ${new Date().toISOString()}`, 1);
  await Promise.all([
    sellerPage.goto(`${baseUrl}/items/${noBidAuction.slug}`),
    jordanPage.goto(`${baseUrl}/items/${noBidAuction.slug}`),
  ]);
  await Promise.all([selectUser(sellerPage, 'Alex Morgan'), selectUser(jordanPage, 'Jordan Lee')]);
  await closeSoon(noBidAuction.id);
  await dismissResult(sellerPage);
  await sellerPage.waitForTimeout(300);
  assert.equal(await sellerPage.getByRole('heading', { name: 'Complete your purchase' }).count(), 0,
    'a no-bid auction should not show winner checkout');
  assert.equal(await sellerPage.getByRole('heading', { name: 'Payment status' }).count(), 0,
    'a no-bid auction should not show seller payment status');
  assert.equal(await pool.query('SELECT count(*)::integer FROM auction_purchases WHERE auction_id = $1', [noBidAuction.id])
    .then((result) => result.rows[0]?.count), 0, 'a no-bid auction should not create a purchase');
  log('The no-bid auction produced no checkout or purchase.');

  if (keepOpen) {
    await sellerPage.goto(`${baseUrl}/items/${paidSellerAuction.slug}`);
    await selectUser(sellerPage, 'Alex Morgan');
    await sellerPage.locator('.seller-payment-state.paid').getByText('Payment received', { exact: true }).waitFor({ state: 'visible' });
    log('Seller and winner windows are left on the paid purchase for review.');
  }
}

let succeeded = false;
try {
  await main();
  succeeded = true;
} finally {
  if (keepOpen && succeeded) {
    await pool.end();
    log('WINNER_CHECKOUT_KEEP_OPEN=1; leaving headed Edge windows and test auctions open for review.');
  } else {
    await Promise.all(browsers.map((browser) => browser.close().catch(() => undefined)));
    if (auctionIds.length) await pool.query('DELETE FROM auctions WHERE id = ANY($1::integer[])', [auctionIds]).catch(() => undefined);
    await pool.end();
  }
}
