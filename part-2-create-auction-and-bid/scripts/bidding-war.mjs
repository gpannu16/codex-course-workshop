import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import pg from 'pg';

const baseUrl = process.env.BIDDING_WAR_BASE_URL ?? 'http://localhost:5102';
const databaseUrl = process.env.DATABASE_URL ?? 'postgres://auction:auction@localhost:55432/auction_part_2';
const holdMs = Number(process.env.BIDDING_WAR_HOLD_MS ?? 30_000);
const edgePath = process.env.EDGE_PATH ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const positions = [[0, 0], [960, 0], [0, 540], [960, 540]];
const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 1500 });
const browsers = [];
let auctionId;
let triggerName;
let functionName;
let succeeded = false;

function log(message) {
  process.stdout.write(`[Bidding War] ${message}\n`);
}

async function waitForServices() {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch { /* wait for the app */ }
    await delay(400);
  }
  throw new Error(`Auction House is not reachable at ${baseUrl}. Start it with npm run dev.`);
}

async function openEdge(position) {
  const browser = await chromium.launch({
    headless: false,
    executablePath: edgePath,
    args: [`--window-size=960,540`, `--window-position=${position[0]},${position[1]}`],
  });
  browsers.push(browser);
  const context = await browser.newContext({ viewport: { width: 940, height: 470 } });
  return context.newPage();
}

async function selectUser(page, displayName) {
  const userPicker = page.locator('#demo-user');
  await userPicker.waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const picker = document.querySelector('#demo-user');
    return picker instanceof HTMLSelectElement && !picker.disabled && picker.options.length > 1;
  });
  await userPicker.selectOption({ label: displayName });
}

async function coordinateBids(pages, slug, amount, label) {
  let arrivals = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const responses = pages.map((page) => page.waitForResponse((response) =>
    response.url().includes(`/api/auctions/${slug}/bids`) && response.request().method() === 'POST'));

  await Promise.all(pages.map((page) => page.route(`**/api/auctions/${slug}/bids`, async (route) => {
    arrivals += 1;
    log(`${label}: ${arrivals}/3 bidders are waiting at the request barrier`);
    if (arrivals === 3) release();
    await gate;
    await route.continue();
  }, { times: 1 })));

  await Promise.all(pages.map(async (page) => {
    await page.locator('#bid').fill(amount.toFixed(2));
    await page.getByRole('button', { name: 'Place bid' }).click();
  }));
  const results = await Promise.all(responses);
  await Promise.all(pages.map((page) => page.unroute(`**/api/auctions/${slug}/bids`)));
  const statuses = results.map((response) => response.status());
  log(`${label}: ${statuses.map((status, index) => `bidder ${index + 1} → ${status}`).join(', ')}`);
  return statuses;
}

async function refreshBidders(pages, slug) {
  await Promise.all(pages.map((page) => page.goto(`${baseUrl}/items/${slug}`)));
  await Promise.all(pages.map((page) => page.getByLabel('Your bid').waitFor({ state: 'visible' })));
}

async function submitBid(page, amount, bidderLabel) {
  await page.locator('#bid').fill(amount.toFixed(2));
  const responseWait = page.waitForResponse((response) => response.url().includes('/bids') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Place bid' }).click();
  const response = await responseWait;
  log(`${bidderLabel} places ${amount.toFixed(2)} → ${response.status()}`);
  assert.equal(response.status(), 201, `${bidderLabel}'s bid should be accepted`);
}

async function main() {
  await waitForServices();
  const usersResponse = await fetch(`${baseUrl}/api/users`);
  const { users } = await usersResponse.json();
  assert.ok(users.length >= 4, 'Bidding War needs one seller and three demo bidders');
  const [seller, ...bidders] = users;
  const pages = await Promise.all(positions.map(openEdge));
  const [sellerPage, ...bidderPages] = pages;
  const title = `Bidding War ${new Date().toISOString().replace(/[:.]/g, '-')}`;

  log(`Opening four isolated Edge windows for seller ${seller.displayName} and bidders ${bidders.slice(0, 3).map((user) => user.displayName).join(', ')}`);
  await sellerPage.goto(`${baseUrl}/sell`);
  await selectUser(sellerPage, seller.displayName);
  await sellerPage.getByLabel('Auction title').fill(title);
  await sellerPage.locator('select[name="category"]').selectOption({ label: 'GPUs' });
  await sellerPage.getByLabel('Condition').selectOption({ label: 'Used · Fully tested' });
  await sellerPage.getByLabel('Location').fill('Test lab');
  await sellerPage.getByLabel('Description').fill('A bidding war test item with a controlled closing time.');
  await sellerPage.locator('input[name="startingPrice"]').fill('100.00');
  const endsInput = sellerPage.getByLabel('Closing time');
  const future = new Date(Date.now() + 35 * 60_000);
  const localFuture = new Date(future.getTime() - future.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  await endsInput.fill(localFuture);
  await sellerPage.getByRole('button', { name: 'Post auction' }).click();
  await sellerPage.waitForURL(/\/items\/posted-\d+$/);
  const slug = new URL(sellerPage.url()).pathname.split('/').at(-1);
  auctionId = Number(slug.slice('posted-'.length));
  assert.ok(Number.isSafeInteger(auctionId) && auctionId > 0);

  // The UI/API enforce a 30-minute minimum. Shorten only this new row for the scenario.
  const timing = await pool.query("UPDATE auctions SET ends_at = now() + interval '20 seconds' WHERE id = $1 RETURNING ends_at", [auctionId]);
  assert.equal(timing.rowCount, 1);
  const deadline = new Date(timing.rows[0].ends_at).getTime();
  log(`Seller created “${title}”; test timing sets this auction to close in about 20 seconds.`);

  for (let index = 0; index < 3; index += 1) {
    await bidderPages[index].goto(`${baseUrl}/items/${slug}`);
    await selectUser(bidderPages[index], bidders[index].displayName);
    await bidderPages[index].getByLabel('Your bid').waitFor({ state: 'visible' });
  }
  await selectUser(sellerPage, seller.displayName);

  triggerName = `bidding_war_pause_${auctionId}`;
  functionName = `bidding_war_delay_${auctionId}`;
  await pool.query(`CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.auction_id = ${auctionId} THEN PERFORM pg_sleep(1.25); END IF; RETURN NEW; END $$`);
  await pool.query(`CREATE TRIGGER ${triggerName} BEFORE INSERT ON bids FOR EACH ROW EXECUTE FUNCTION ${functionName}()`);
  log(`Test-only trigger installed for auction ${auctionId}: inserts pause 1.25 seconds after validation.`);

  const simultaneous = await coordinateBids(bidderPages, slug, 100, 'Simultaneous opening bids at $100.00');
  assert.deepEqual(simultaneous, [201, 201, 201], 'all three same-price bids should be accepted by the race');
  await refreshBidders(bidderPages, slug);

  await submitBid(bidderPages[0], 101, bidders[0].displayName);
  await bidderPages[1].reload();
  await submitBid(bidderPages[1], 102, bidders[1].displayName);
  await bidderPages[2].reload();
  await submitBid(bidderPages[2], 103, bidders[2].displayName);

  await refreshBidders(bidderPages, slug);
  const nearDeadlineAt = deadline - 4_000;
  const beforeNearDeadline = nearDeadlineAt - Date.now();
  if (beforeNearDeadline > 0) {
    log(`Staggered bids are in history. Waiting ${Math.ceil(beforeNearDeadline / 1000)} seconds for the closing stretch.`);
    await delay(beforeNearDeadline);
  }
  const nearDeadline = await coordinateBids(bidderPages, slug, 104, 'Near-deadline bids at $104.00');
  assert.deepEqual(nearDeadline, [201, 201, 201], 'the three requests started near the deadline should be accepted');

  const duplicates = await pool.query(
    `SELECT amount_cents, count(*)::integer AS bid_count FROM bids WHERE auction_id = $1
     GROUP BY amount_cents HAVING count(*) > 1 ORDER BY amount_cents`,
    [auctionId],
  );
  log(`Accepted bid history: ${(await pool.query('SELECT bidder_user_id, amount_cents FROM bids WHERE auction_id = $1 ORDER BY id', [auctionId])).rows.map((row) => `${row.bidder_user_id}:${(row.amount_cents / 100).toFixed(2)}`).join(' · ')}`);
  log(`Duplicate accepted amounts: ${duplicates.rows.map((row) => `$${(row.amount_cents / 100).toFixed(2)} × ${row.bid_count}`).join(', ') || 'none'}`);
  assert.ok(duplicates.rowCount > 0, 'the test must reproduce duplicate accepted bid amounts');

  const remaining = deadline - Date.now();
  if (remaining > 0) await delay(remaining + 150);
  await Promise.all(pages.map((page) => page.reload()));
  await Promise.all(pages.map((page) => page.getByText('Ended', { exact: true }).first().waitFor({ state: 'visible' })));
  await Promise.all(pages.map((page) => page.getByRole('heading', { name: 'Bid history' }).waitFor({ state: 'visible' })));
  await Promise.all(bidderPages.map((page) => page.locator('#bid-history-title').scrollIntoViewIfNeeded()));
  log('Seller window shows ENDED; bidder windows show the completed bid history. Concurrency defect reproduced.');

}

try {
  await main();
  succeeded = true;
} catch (error) {
  log(`FAILED: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  if (auctionId) {
    await pool.query(`DROP TRIGGER IF EXISTS ${triggerName ?? `bidding_war_pause_${auctionId}`} ON bids`).catch(() => undefined);
    await pool.query(`DROP FUNCTION IF EXISTS ${functionName ?? `bidding_war_delay_${auctionId}`}()`).catch(() => undefined);
    await pool.query('DELETE FROM auctions WHERE id = $1', [auctionId]).catch((error) => log(`Could not delete test auction ${auctionId}: ${error.message}`));
  }
  await pool.end();
  if (succeeded && holdMs > 0) {
    log(`Cleanup complete. Holding the four headed Edge windows open for ${holdMs} ms (BIDDING_WAR_HOLD_MS).`);
    await delay(holdMs);
  }
  await Promise.all(browsers.map((browser) => browser.close().catch(() => undefined)));
}
