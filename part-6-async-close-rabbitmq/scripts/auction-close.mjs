import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import pg from 'pg';

const baseUrl = process.env.AUCTION_CLOSE_BASE_URL ?? 'http://localhost:5106';
const notificationBaseUrl = process.env.NOTIFICATION_BASE_URL ?? 'http://localhost:3206';
const databaseUrl = process.env.DATABASE_URL ?? 'postgres://auction:auction@localhost:55436/auction_part_6';
const edgePath = process.env.EDGE_PATH ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 1500 });
const browsers = [];
const auctionIds = [];

function log(message) {
  process.stdout.write(`[Auction Close] ${message}\n`);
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
    args: [`--window-size=1080,760`, `--window-position=${position[0]},${position[1]}`],
  });
  browsers.push(browser);
  const context = await browser.newContext({ viewport: { width: 1060, height: 700 } });
  return context.newPage();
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
      location: 'Test lab',
      condition: 'Used · Fully tested',
      description: 'An auction created by the Part 6 close and notification scenario.',
      startingPrice: 100,
      endsAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    }),
  });
  assert.equal(response.status, 201, 'the test auction should be created');
  const { auction } = await response.json();
  auctionIds.push(auction.id);
  return auction;
}

async function closeSoon(auctionId) {
  const updated = await pool.query(
    `UPDATE auctions SET ends_at = clock_timestamp() + interval '2 seconds'
     WHERE id = $1 RETURNING ends_at`,
    [auctionId],
  );
  assert.equal(updated.rowCount, 1);
}

async function dismissNotice(page) {
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
}

async function main() {
  await waitFor(`${baseUrl}/api/health`, 'Fastify API');
  await waitFor(`${notificationBaseUrl}/health`, 'Notification worker');
  const usersResponse = await fetch(`${baseUrl}/api/users`);
  const { users } = await usersResponse.json();
  const seller = users.find((user) => user.id === 1);
  const winner = users.find((user) => user.id === 2);
  const observer = users.find((user) => user.id === 3);
  assert.ok(seller && winner && observer, 'the seeded seller, winner, and observer must exist');

  const sellerPage = await openEdge([0, 0]);
  const bidderPage = await openEdge([1080, 0]);
  const title = `Close flow ${new Date().toISOString()}`;
  const auction = await createAuction(title, seller.id);
  const slug = auction.slug;
  await Promise.all([
    sellerPage.goto(`${baseUrl}/items/${slug}`),
    bidderPage.goto(`${baseUrl}/items/${slug}`),
  ]);
  await Promise.all([selectUser(sellerPage, seller.displayName), selectUser(bidderPage, winner.displayName)]);
  await sellerPage.getByText('This is your auction. Switch demo users in the footer to place a bid.').waitFor({ state: 'visible' });
  await bidderPage.getByLabel('Your bid').waitFor({ state: 'visible' });

  await bidderPage.locator('#bid').fill('100.00');
  const bidResponse = bidderPage.waitForResponse((response) =>
    response.url().includes(`/api/auctions/${slug}/bids`) && response.request().method() === 'POST');
  await bidderPage.getByRole('button', { name: 'Place bid' }).click();
  assert.equal((await bidResponse).status(), 201, 'the winning bid should commit');
  await sellerPage.waitForFunction(() => document.querySelector('.bidder strong')?.textContent === 'Jordan Lee');
  log('Seller detail received the accepted bid through RabbitMQ and Socket.IO.');

  await sellerPage.goto('about:blank');
  log('Seller disconnected before the auction closed.');
  await closeSoon(auction.id);
  await bidderPage.getByRole('dialog').waitFor({ state: 'visible', timeout: 15_000 });
  await sellerPage.goto(`${baseUrl}/items/${slug}`);
  await Promise.all([
    sellerPage.getByRole('dialog').waitFor({ state: 'visible', timeout: 15_000 }),
    bidderPage.getByRole('dialog').waitFor({ state: 'visible', timeout: 15_000 }),
  ]);
  await Promise.all([
    sellerPage.getByRole('dialog').getByText(title).waitFor({ state: 'visible' }),
    bidderPage.getByRole('dialog').getByText(title).waitFor({ state: 'visible' }),
  ]);
  await bidderPage.getByRole('dialog').getByText('You won this auction.').waitFor({ state: 'visible' });
  await sellerPage.getByRole('dialog').getByText('Jordan Lee won this auction.').waitFor({ state: 'visible' });
  assert.match(await sellerPage.getByRole('dialog').innerText(), /\$100\.00/);
  assert.match(await bidderPage.getByRole('dialog').innerText(), /\$100\.00/);
  log('Seller and winning bidder received their result modals.');

  await Promise.all([dismissNotice(sellerPage), dismissNotice(bidderPage)]);
  await Promise.all([sellerPage.reload(), bidderPage.reload()]);
  await Promise.all([sellerPage.waitForTimeout(1200), bidderPage.waitForTimeout(1200)]);
  assert.equal(await sellerPage.getByRole('dialog').count(), 0, 'the dismissed seller notice should stay dismissed after reconnect');
  assert.equal(await bidderPage.getByRole('dialog').count(), 0, 'the dismissed winner notice should stay dismissed after reconnect');
  log('Dismissed notices stayed dismissed after both users reconnected.');

  await selectUser(bidderPage, observer.displayName);

  const noBidTitle = `No-bid flow ${new Date().toISOString()}`;
  const noBidAuction = await createAuction(noBidTitle, seller.id);
  const sellerSecondTab = await sellerPage.context().newPage();
  await Promise.all([
    sellerPage.goto(`${baseUrl}/items/${noBidAuction.slug}`),
    sellerSecondTab.goto(`${baseUrl}/items/${noBidAuction.slug}`),
  ]);
  await Promise.all([selectUser(sellerPage, seller.displayName), selectUser(sellerSecondTab, seller.displayName)]);
  await closeSoon(noBidAuction.id);
  await Promise.all([
    sellerPage.getByRole('dialog').waitFor({ state: 'visible', timeout: 15_000 }),
    sellerSecondTab.getByRole('dialog').waitFor({ state: 'visible', timeout: 15_000 }),
  ]);
  await Promise.all([
    sellerPage.getByRole('dialog').getByText('No bids were placed on this auction.').waitFor({ state: 'visible' }),
    sellerSecondTab.getByRole('dialog').getByText('No bids were placed on this auction.').waitFor({ state: 'visible' }),
  ]);
  assert.match(await sellerPage.getByRole('dialog').innerText(), /No bids/);
  await dismissNotice(sellerPage);
  await sellerSecondTab.getByRole('dialog').waitFor({ state: 'detached' });
  await sellerSecondTab.reload();
  await sellerSecondTab.waitForTimeout(1200);
  assert.equal(await sellerSecondTab.getByRole('dialog').count(), 0, 'the seller dismissal should be shared with other tabs and visits');
  log('Dismissing in one seller tab cleared the other tab and stayed dismissed after reload.');
  await bidderPage.waitForTimeout(2500);
  assert.equal(await bidderPage.getByRole('dialog').count(), 0, 'an unrelated user should not receive the no-bid seller notice');
  log('No-bid auction notified only its seller.');
}

try {
  await main();
} finally {
  await Promise.all(browsers.map((browser) => browser.close().catch(() => undefined)));
  if (auctionIds.length) await pool.query('DELETE FROM auctions WHERE id = ANY($1::integer[])', [auctionIds]).catch(() => undefined);
  await pool.end();
}
