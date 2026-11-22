import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import pg from 'pg';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverDir = path.join(projectRoot, 'server');
const webDir = path.join(projectRoot, 'web');
const edgePath = process.env.EDGE_PATH ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const primaryWebUrl = process.env.REALTIME_PRIMARY_WEB_URL ?? 'http://localhost:5105';
const secondaryApiPort = Number(process.env.REALTIME_SECONDARY_API_PORT ?? 3109);
const secondaryWebPort = Number(process.env.REALTIME_SECONDARY_WEB_PORT ?? 5109);
const keepOpen = process.env.REALTIME_KEEP_OPEN === '1';
const databaseUrl = process.env.DATABASE_URL ?? 'postgres://auction:auction@localhost:55435/auction_part_5';
const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:56381';
const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 1500 });
const children = [];
const browsers = [];
let auctionId;
let verificationPassed = false;

function log(message) {
  process.stdout.write(`[Realtime Redis] ${message}\n`);
}

function startNode(label, scriptPath, args, cwd, env) {
  const child = spawn(process.execPath, [scriptPath, ...args], {
    cwd,
    env: { ...process.env, ...env },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  child.stdout.on('data', (chunk) => process.stdout.write(`[${label}] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[${label}] ${chunk}`));
  child.on('error', (error) => log(`${label} failed to start: ${error.message}`));
  return child;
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
    args: [`--window-size=960,540`, `--window-position=${position[0]},${position[1]}`],
  });
  browsers.push(browser);
  const context = await browser.newContext({ viewport: { width: 940, height: 470 } });
  return context.newPage();
}

async function selectBidder(page) {
  const picker = page.locator('#demo-user');
  await picker.waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const select = document.querySelector('#demo-user');
    return select instanceof HTMLSelectElement && !select.disabled && select.options.length > 1;
  });
  await picker.selectOption({ label: 'Jordan Lee' });
  await page.getByLabel('Your bid').waitFor({ state: 'visible' });
}

async function stopChildren() {
  for (const child of children) {
    if (child.exitCode === null) child.kill();
  }
  await Promise.all(children.map((child) => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once('exit', resolve);
    setTimeout(() => resolve(), 3000).unref();
  })));
}

async function closeBrowsers() {
  await Promise.all(browsers.map((browser) => browser.close().catch(() => undefined)));
}

async function main() {
  await waitFor(`${primaryWebUrl}/api/health`, 'Primary API');

  const secondaryApiScript = path.join(projectRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  startNode('API 3109', secondaryApiScript, ['src/index.ts'], serverDir, {
    API_PORT: String(secondaryApiPort),
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    OTEL_SDK_DISABLED: 'true',
  });
  const viteScript = path.join(projectRoot, 'node_modules', 'vite', 'bin', 'vite.js');
  startNode('Web 5109', viteScript, ['--host', '127.0.0.1'], webDir, {
    API_PORT: String(secondaryApiPort),
    WEB_PORT: String(secondaryWebPort),
  });
  await waitFor(`http://localhost:${secondaryApiPort}/api/health`, 'Secondary API');
  await waitFor(`http://localhost:${secondaryWebPort}/`, 'Secondary web app');

  const usersResponse = await fetch(`${primaryWebUrl}/api/users`);
  assert.equal(usersResponse.status, 200);
  const { users } = await usersResponse.json();
  const seller = users.find((user) => user.id === 1);
  assert.ok(seller, 'the seeded seller must exist');

  const title = `Realtime Redis ${new Date().toISOString()}`;
  const created = await fetch(`${primaryWebUrl}/api/auctions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sellerId: seller.id,
      title,
      category: 'GPUs',
      location: 'Test lab',
      condition: 'Used · Fully tested',
      description: 'A test auction for cross-instance real-time updates.',
      startingPrice: 100,
      endsAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
    }),
  });
  assert.equal(created.status, 201, 'the test auction should be created');
  const { auction } = await created.json();
  auctionId = auction.id;
  log(`Created ${auction.slug} for two Edge windows routed to separate API instances.`);

  const [firstPage, secondPage] = await Promise.all([openEdge([0, 0]), openEdge([960, 0])]);
  await Promise.all([
    firstPage.goto(`${primaryWebUrl}/items/${auction.slug}`),
    secondPage.goto(`http://localhost:${secondaryWebPort}/items/${auction.slug}`),
  ]);
  await Promise.all([selectBidder(firstPage), selectBidder(secondPage)]);
  await delay(750);

  await firstPage.locator('#bid').fill('100.00');
  const bidResponsePromise = firstPage.waitForResponse((response) =>
    response.url().includes(`/api/auctions/${auction.slug}/bids`) && response.request().method() === 'POST');
  await firstPage.getByRole('button', { name: 'Place bid' }).click();
  const bidResponse = await bidResponsePromise;
  assert.equal(bidResponse.status(), 201, 'the first browser bid should commit successfully');

  await secondPage.waitForFunction(() => {
    const price = document.querySelector('.current-price strong')?.textContent;
    const bidder = document.querySelector('.bidder strong')?.textContent;
    const history = document.querySelector('.bid-history ol')?.textContent;
    return price === '$100.00' && bidder === 'Jordan Lee' && history?.includes('Jordan Lee');
  }, undefined, { timeout: 10_000 });
  log('Second Edge window received the committed price, bidder, and history through Redis fanout.');
  verificationPassed = true;

  if (keepOpen) {
    log('Both Edge windows are left open for review; close them to stop the test services.');
    await Promise.all(browsers.map((browser) => new Promise((resolve) => browser.once('disconnected', resolve))));
  }
}

try {
  await main();
} finally {
  if (!keepOpen || !verificationPassed) await closeBrowsers();
  if (auctionId !== undefined) {
    await pool.query('DELETE FROM auctions WHERE id = $1', [auctionId]).catch((error) => {
      log(`Could not delete test auction ${auctionId}: ${error.message}`);
    });
  }
  await stopChildren();
  await pool.end();
}
