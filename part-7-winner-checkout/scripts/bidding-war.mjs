import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import pg from 'pg';

const baseUrl = process.env.BIDDING_WAR_BASE_URL ?? 'http://localhost:5107';
const databaseUrl = process.env.DATABASE_URL ?? 'postgres://auction:auction@localhost:55432/auction_part_7';
const holdMs = Number(process.env.BIDDING_WAR_HOLD_MS ?? 30_000);
const keepOpen = process.env.BIDDING_WAR_KEEP_OPEN === '1';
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
  const bodies = await Promise.all(results.map((response) => response.json()));
  const codes = bodies.map((body) => body.code ?? null);
  log(`${label}: ${statuses.map((status, index) => `bidder ${index + 1} → ${status}${codes[index] ? ` (${codes[index]})` : ''}`).join(', ')}`);
  const winningSnapshot = bodies[statuses.indexOf(201)]?.auction;
  return { statuses, codes, winningSnapshot };
}

async function assertOneWinnerAndStaleLosers(result, pages, amount, label) {
  assert.equal(result.statuses.filter((status) => status === 201).length, 1, `${label}: exactly one bid should be accepted`);
  assert.equal(result.statuses.filter((status) => status === 409).length, 2, `${label}: two bids should be rejected`);
  assert.equal(result.codes.filter((code) => code === 'STALE_BID').length, 2, `${label}: both losing bids should be identified as stale`);
  const stalePages = pages.filter((_, index) => result.codes[index] === 'STALE_BID');
  await Promise.all(stalePages.map((page) => page.getByRole('alert').filter({ hasText: 'Another bid was accepted first.' }).waitFor({ state: 'visible' })));
  for (const page of stalePages) {
    assert.equal(await page.locator('#bid').inputValue(), amount.toFixed(2), `${label}: keep the bidder's entered amount after the stale response`);
  }
}

async function waitForAuctionSnapshot(page, snapshot, label) {
  const priceText = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
    .format(snapshot.currentBidCents / 100);
  await page.waitForFunction(({ expectedPrice, expectedBidder, expectedBidCount }) => {
    const price = document.querySelector('.current-price strong')?.textContent;
    const bidder = document.querySelector('.bidder strong')?.textContent;
    const bidHistoryCount = document.querySelectorAll('.bid-history ol li').length;
    return price === expectedPrice && bidder === expectedBidder && bidHistoryCount === expectedBidCount;
  }, {
    expectedPrice: priceText,
    expectedBidder: snapshot.currentBidder,
    expectedBidCount: snapshot.bidCount,
  }, { timeout: 10_000 });
  log(`${label}: ${snapshot.currentBidder} at ${priceText}, ${snapshot.bidCount} bid(s)`);
}

async function waitForPublishedClosure(auctionId) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const result = await pool.query(
      `SELECT c.final_bid_cents, c.winning_bidder_user_id, c.bid_count, o.published_at
       FROM auction_closures c
       LEFT JOIN outbox_events o ON o.aggregate_id = c.auction_id AND o.event_type = 'auction.closed'
       WHERE c.auction_id = $1`,
      [auctionId],
    );
    if (result.rows[0]?.published_at) return result.rows[0];
    await delay(250);
  }
  throw new Error(`Auction ${auctionId} did not get a recorded closure and published outbox event.`);
}

async function assertOtherWindowsUpdated(pages, biddingPage, snapshot, label) {
  const otherPages = pages.filter((page) => page !== biddingPage);
  await Promise.all(otherPages.map((page) => waitForAuctionSnapshot(page, snapshot, label)));
}

async function submitBid(page, amount, bidderLabel) {
  await page.locator('#bid').fill(amount.toFixed(2));
  const responseWait = page.waitForResponse((response) => response.url().includes('/bids') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Place bid' }).click();
  const response = await responseWait;
  log(`${bidderLabel} places ${amount.toFixed(2)} → ${response.status()}`);
  assert.equal(response.status(), 201, `${bidderLabel}'s bid should be accepted`);
  return (await response.json()).auction;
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
  triggerName = `bidding_war_pause_${auctionId}`;
  functionName = `bidding_war_delay_${auctionId}`;
  await pool.query(`CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.auction_id = ${auctionId} THEN PERFORM pg_sleep(1.25); END IF; RETURN NEW; END $$`);
  await pool.query(`CREATE TRIGGER ${triggerName} BEFORE INSERT ON bids FOR EACH ROW EXECUTE FUNCTION ${functionName}()`);
  log(`Test-only trigger installed for auction ${auctionId}: inserts pause 1.25 seconds after validation.`);

  const simultaneous = await coordinateBids(bidderPages, slug, 100, 'Simultaneous opening bids at $100.00');
  await assertOneWinnerAndStaleLosers(simultaneous, bidderPages, 100, 'Simultaneous opening bids');
  await waitForAuctionSnapshot(sellerPage, simultaneous.winningSnapshot, 'Seller window received the opening bid over Socket.IO without a reload');

  const firstStaggered = await submitBid(bidderPages[0], 101, bidders[0].displayName);
  await assertOtherWindowsUpdated(pages, bidderPages[0], firstStaggered, 'Other windows received the first staggered bid over Socket.IO without reloading');
  const secondStaggered = await submitBid(bidderPages[1], 102, bidders[1].displayName);
  await assertOtherWindowsUpdated(pages, bidderPages[1], secondStaggered, 'Other windows received the second staggered bid over Socket.IO without reloading');
  const thirdStaggered = await submitBid(bidderPages[2], 103, bidders[2].displayName);
  await assertOtherWindowsUpdated(pages, bidderPages[2], thirdStaggered, 'Other windows received the third staggered bid over Socket.IO without reloading');

  const reviewRace = await coordinateBids(bidderPages, slug, 104, 'Final review bids at $104.00');
  await assertOneWinnerAndStaleLosers(reviewRace, bidderPages, 104, 'Final review bids');
  await waitForAuctionSnapshot(sellerPage, reviewRace.winningSnapshot, 'Seller window received the final-review bid over Socket.IO without a reload');

  const nearDeadlineAt = deadline - 4_000;
  const beforeNearDeadline = nearDeadlineAt - Date.now();
  if (beforeNearDeadline > 0) {
    log(`Staggered bids are in history. Waiting ${Math.ceil(beforeNearDeadline / 1000)} seconds for the closing stretch.`);
    await delay(beforeNearDeadline);
  }
  const nearDeadline = await coordinateBids(bidderPages, slug, 105, 'Near-deadline bids at $105.00');
  await assertOneWinnerAndStaleLosers(nearDeadline, bidderPages, 105, 'Near-deadline bids');
  await waitForAuctionSnapshot(sellerPage, nearDeadline.winningSnapshot, 'Seller window received the near-deadline bid over Socket.IO without a reload');

  const duplicates = await pool.query(
    `SELECT amount_cents, count(*)::integer AS bid_count FROM bids WHERE auction_id = $1
     GROUP BY amount_cents HAVING count(*) > 1 ORDER BY amount_cents`,
    [auctionId],
  );
  log(`Accepted bid history: ${(await pool.query('SELECT bidder_user_id, amount_cents FROM bids WHERE auction_id = $1 ORDER BY id', [auctionId])).rows.map((row) => `${row.bidder_user_id}:${(row.amount_cents / 100).toFixed(2)}`).join(' · ')}`);
  log(`Duplicate accepted amounts: ${duplicates.rows.map((row) => `$${(row.amount_cents / 100).toFixed(2)} × ${row.bid_count}`).join(', ') || 'none'}`);
  assert.equal(duplicates.rowCount, 0, 'concurrent requests must not create duplicate accepted bid amounts');
  const finalBidCount = await pool.query('SELECT count(*)::integer AS bid_count FROM bids WHERE auction_id = $1', [auctionId]);
  assert.equal(finalBidCount.rows[0].bid_count, 6, 'opening, final-review, and near-deadline races should each accept one bid, alongside three staggered bids');
  const staleReviewPages = bidderPages.filter((_, index) => nearDeadline.codes[index] === 'STALE_BID');
  await Promise.all(staleReviewPages.map((page) => page.locator('.bid-error').scrollIntoViewIfNeeded()));
  log('The bidder windows retain the stale-bid explanation and entered amount for review; only one bid won each concurrent batch.');

  await pool.query("UPDATE auctions SET ends_at = clock_timestamp() - interval '1 second' WHERE id = $1", [auctionId]);
  await bidderPages[0].locator('#bid').fill('106.00');
  const lateBidResponse = bidderPages[0].waitForResponse((response) =>
    response.url().includes(`/api/auctions/${slug}/bids`) && response.request().method() === 'POST');
  await bidderPages[0].getByRole('button', { name: 'Place bid' }).click();
  const lateBid = await lateBidResponse;
  assert.equal(lateBid.status(), 409, 'late bids should be rejected by the API');
  assert.equal((await lateBid.json()).code, 'AUCTION_CLOSED');
  await bidderPages[0].getByText('This auction has ended. The final bid and bidder are shown above.').waitFor({ state: 'visible' });
  assert.equal(await bidderPages[0].locator('#bid').count(), 0, 'a closed response should refresh the page and remove its bid form');

  await Promise.all(pages.map((page) => page.getByText('Ended', { exact: true }).first().waitFor({ state: 'visible' })));
  await Promise.all(pages.map((page) => page.getByText('This auction has ended. The final bid and bidder are shown above.').waitFor({ state: 'visible' })));
  for (const page of bidderPages) {
    assert.equal(await page.locator('#bid').count(), 0, 'closed auctions must not show a bid form');
  }
  const closedBidCount = await pool.query('SELECT count(*)::integer AS bid_count FROM bids WHERE auction_id = $1', [auctionId]);
  assert.equal(closedBidCount.rows[0].bid_count, 6, 'a late bid must not change the closed auction');
  log('All four Edge windows show the closed auction and no bid form; the API rejects late bids.');

  const closure = await waitForPublishedClosure(auctionId);
  const expectedWinner = await pool.query(
    `SELECT bidder_user_id, amount_cents FROM bids
     WHERE auction_id = $1 ORDER BY amount_cents DESC, id DESC LIMIT 1`,
    [auctionId],
  );
  assert.equal(closure.final_bid_cents, expectedWinner.rows[0].amount_cents, 'the closure should record the highest accepted bid');
  assert.equal(closure.winning_bidder_user_id, expectedWinner.rows[0].bidder_user_id, 'the closure should record that bid’s bidder');
  assert.equal(closure.bid_count, 6, 'the closure should record all six accepted bids');
  log(`Recorded auction outcome: $${(closure.final_bid_cents / 100).toFixed(2)}, winner ${closure.winning_bidder_user_id}, ${closure.bid_count} bids; outbox event published.`);

  const winnerIndex = bidders.findIndex((user) => user.id === closure.winning_bidder_user_id);
  assert.ok(winnerIndex >= 0, 'the recorded winner must be one of the bidding users');
  const winnerPage = bidderPages[winnerIndex];
  const winnerName = bidders[winnerIndex].displayName;
  await Promise.all([
    sellerPage.getByRole('dialog').waitFor({ state: 'visible', timeout: 15_000 }),
    winnerPage.getByRole('dialog').waitFor({ state: 'visible', timeout: 15_000 }),
  ]);
  await Promise.all([
    sellerPage.getByRole('dialog').getByText(title).waitFor({ state: 'visible' }),
    winnerPage.getByRole('dialog').getByText(title).waitFor({ state: 'visible' }),
    sellerPage.getByRole('dialog').getByText(`${winnerName} won this auction.`).waitFor({ state: 'visible' }),
    winnerPage.getByRole('dialog').getByText('You won this auction.').waitFor({ state: 'visible' }),
  ]);
  assert.match(await sellerPage.getByRole('dialog').innerText(), /\$105\.00/, 'seller modal should show the final amount');
  assert.match(await winnerPage.getByRole('dialog').innerText(), /\$105\.00/, 'winner modal should show the final amount');
  for (const [index, page] of bidderPages.entries()) {
    if (index !== winnerIndex) assert.equal(await page.getByRole('dialog').count(), 0, 'only the winning bidder should receive a result modal');
  }
  log(`Seller received the auction-closed modal; ${winnerName} received the congratulations modal. Other bidders received no result modal.`);

}

try {
  await main();
  succeeded = true;
} catch (error) {
  log(`FAILED: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  const retainForReview = succeeded && (keepOpen || holdMs > 0);
  if (auctionId) {
    await pool.query(`DROP TRIGGER IF EXISTS ${triggerName ?? `bidding_war_pause_${auctionId}`} ON bids`).catch(() => undefined);
    await pool.query(`DROP FUNCTION IF EXISTS ${functionName ?? `bidding_war_delay_${auctionId}`}()`).catch(() => undefined);
    if (!retainForReview) {
      await pool.query('DELETE FROM auctions WHERE id = $1', [auctionId]).catch((error) => log(`Could not delete test auction ${auctionId}: ${error.message}`));
    }
  }
  await pool.end();
  if (retainForReview && auctionId) {
    if (keepOpen) {
      log(`Test trigger cleaned up. Keeping auction ${auctionId} and the four headed Edge windows available until all windows close.`);
      await Promise.all(browsers.map((browser) => browser.isConnected()
        ? new Promise((resolve) => browser.once('disconnected', resolve))
        : Promise.resolve()));
    } else {
      log(`Test trigger cleaned up. Keeping auction ${auctionId} available with the four headed Edge windows for ${holdMs} ms (BIDDING_WAR_HOLD_MS).`);
      await delay(holdMs);
    }
    const cleanupPool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 1500 });
    await cleanupPool.query('DELETE FROM auctions WHERE id = $1', [auctionId]).catch((error) => log(`Could not delete review auction ${auctionId}: ${error.message}`));
    await cleanupPool.end();
  }
  await Promise.all(browsers.map((browser) => browser.close().catch(() => undefined)));
}
