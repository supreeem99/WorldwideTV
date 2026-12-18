import 'dotenv/config';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import installer from '@ffmpeg-installer/ffmpeg';
import { chromium } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import ws from 'ws';

if (process.env.RUN_SUPABASE_INTEGRATION !== '1') throw new Error('Set RUN_SUPABASE_INTEGRATION=1 to run the temporary-account browser test.');
const origin = (process.env.APP_ORIGIN ?? 'http://127.0.0.1:5175').replace(/\/$/, '');
const prefix = 'worldstream-ui-test-';
const channelPrefix = 'WorldStream UI Test';
const artifacts = process.env.UI_ARTIFACTS_DIR ?? path.join(tmpdir(), 'worldstream-ui');
const temporary = mkdtempSync(path.join(tmpdir(), 'worldstream-ui-test-'));
const service = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
  realtime: { transport: ws },
});
const serviceHeaders = { apikey: process.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}` };
let browser;
let fixture;
const createdUserIds = new Set();
const createdUserEmails = new Set();

async function testUsers() {
  const response = await fetch(`${process.env.SUPABASE_URL}/auth/v1/admin/users?page=1&per_page=1000`, { headers: serviceHeaders });
  assert.equal(response.status, 200);
  const data = await response.json();
  return (data.users ?? data ?? []).filter((user) => createdUserIds.has(user.id)
    || (typeof user.email === 'string' && (user.email.startsWith(prefix) || createdUserEmails.has(user.email.toLowerCase()))));
}

async function cleanup() {
  const users = await testUsers();
  const ids = users.map((user) => user.id);
  const channels = new Map();
  const byName = await service.from('channels').select('id,icon_path').ilike('name', `${channelPrefix}%`);
  assert(!byName.error);
  for (const channel of byName.data ?? []) channels.set(channel.id, channel);
  if (ids.length) {
    const byCreator = await service.from('channels').select('id,icon_path').in('created_by', ids);
    assert(!byCreator.error);
    for (const channel of byCreator.data ?? []) channels.set(channel.id, channel);
  }
  const rows = [...channels.values()];
  const icons = rows.map((channel) => channel.icon_path).filter(Boolean);
  if (icons.length) assert(!(await service.storage.from('channel-icons').remove(icons)).error);
  if (rows.length) assert(!(await service.from('channels').delete().in('id', rows.map((channel) => channel.id))).error);
  for (const user of users) {
    const response = await fetch(`${process.env.SUPABASE_URL}/auth/v1/admin/users/${user.id}`, { method: 'DELETE', headers: serviceHeaders });
    assert([200, 204, 404].includes(response.status));
  }
}

await mkdir(artifacts, { recursive: true });
await cleanup();
const existing = await service.from('app_users').select('id');
assert.equal(existing.data.length, 0, 'UI test requires an empty user table to protect real accounts.');
const policy = await service.from('app_settings').select('value').eq('key', 'admin_email').single();
assert(!policy.error && typeof policy.data.value === 'string', 'Admin signup policy is not configured');
const adminEmail = policy.data.value.trim().toLowerCase();

try {
  const fixturePath = path.join(temporary, 'fixture.ts');
  const generated = spawnSync(installer.path, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=duration=1:size=128x96:rate=10',
    '-f', 'lavfi', '-i', 'sine=frequency=1000:duration=1:sample_rate=48000',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-f', 'mpegts', '-y', fixturePath,
  ], { timeout: 30000 });
  assert.equal(generated.status, 0, 'Could not generate browser fixture');
  const fixtureBytes = readFileSync(fixturePath);
  fixture = http.createServer((request, response) => {
    if (new URL(request.url ?? '/', 'http://fixture.local').pathname === '/live.ts') {
      response.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': fixtureBytes.length });
      response.end(fixtureBytes);
      return;
    }
    response.writeHead(404);
    response.end();
  });
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  const address = fixture.address();
  assert(address && typeof address === 'object');
  const fixtureOrigin = `http://127.0.0.1:${address.port}`;

  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const pageErrors = [];
  const requests = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('request', (request) => requests.push(request.url()));
  let responsePromise = page.waitForResponse((response) => response.url().endsWith('/api/client/bootstrap') && response.status() === 200);
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await responsePromise;
  await page.waitForFunction(() => document.querySelectorAll('.channel-row').length === 200);
  assert.equal(await page.getByRole('button', { name: 'Add channel', exact: true }).count(), 0, 'Logged-out page showed Add channel');
  assert.equal(await page.locator('.account-banner').count(), 0);
  await page.screenshot({ path: path.join(artifacts, 'watch-desktop.png'), fullPage: true });

  await page.getByRole('button', { name: 'Sign up', exact: true }).click();
  const signupDialog = page.getByRole('dialog');
  await signupDialog.waitFor();
  assert((await signupDialog.textContent()).includes('Registration is restricted to the authorized Admin email'));
  await page.screenshot({ path: path.join(artifacts, 'signup-dialog.png'), fullPage: true });
  await signupDialog.getByRole('button', { name: 'Close', exact: true }).click();

  const suffix = randomUUID();
  const password = `Browser-${randomUUID()}-Password!`;
  const signup = await fetch(`${origin}/api/auth/signup`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: adminEmail, password }),
  });
  if (signup.status === 201) createdUserEmails.add(adminEmail);
  const signupBody = await signup.json();
  assert.equal(signup.status, 201, 'Could not create temporary browser Admin');
  createdUserIds.add(signupBody.user.id);
  createdUserEmails.add(signupBody.user.email.toLowerCase());

  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  const loginDialog = page.getByRole('dialog');
  await loginDialog.locator('input[type=email]').fill(adminEmail);
  await loginDialog.locator('input[type=password]').fill(password);
  responsePromise = page.waitForResponse((response) => response.url().endsWith('/api/auth/login') && response.status() === 200);
  await loginDialog.getByRole('button', { name: 'Log in', exact: true }).click();
  await responsePromise;
  await page.locator('.account-banner--admin').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Add channel', exact: true }).count(), 1, 'Admin controls did not render');
  await page.screenshot({ path: path.join(artifacts, 'admin-desktop.png'), fullPage: true });

  const channelName = `${channelPrefix} ${suffix}`;
  await page.getByRole('button', { name: 'Add channel', exact: true }).click();
  const manager = page.getByRole('dialog');
  const inputs = manager.locator('input');
  await inputs.nth(0).fill(channelName);
  await inputs.nth(1).fill(`${fixtureOrigin}/live.ts`);
  await inputs.nth(2).fill('Browser Test');
  await inputs.nth(3).fill('Local');
  await manager.locator('select').selectOption('');
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="14" fill="#7c5ce7"/><path d="M25 18l22 14-22 14z" fill="#fff"/></svg>');
  await manager.locator('input[type=file]').setInputFiles({ name: 'icon.svg', mimeType: 'image/svg+xml', buffer: svg });
  responsePromise = page.waitForResponse((response) => response.url().endsWith('/api/admin/channels') && response.request().method() === 'POST' && response.status() === 201);
  await manager.getByRole('button', { name: 'Add channel', exact: true }).click();
  await responsePromise;
  await manager.waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.querySelectorAll('.channel-row').length === 1);
  const icon = page.locator('.channel-row__main img');
  await icon.waitFor();
  await page.waitForFunction(() => {
    const image = document.querySelector('.channel-row__main img');
    return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0;
  });
  assert(!(await page.content()).includes(fixtureOrigin), 'Private fixture URL appeared in browser DOM');

  page.once('dialog', (dialog) => void dialog.accept());
  responsePromise = page.waitForResponse((response) => response.url().includes('/api/admin/channels/') && response.request().method() === 'DELETE' && response.status() === 200);
  await page.getByRole('button', { name: `Delete ${channelName}`, exact: true }).click();
  await responsePromise;
  await page.getByRole('button', { name: 'Clear search', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.channel-row').length === 200);

  responsePromise = page.waitForResponse((response) => response.url().endsWith('/api/auth/logout') && response.status() === 200);
  await page.getByRole('button', { name: 'Log out', exact: true }).click();
  await responsePromise;
  await page.getByRole('button', { name: 'Log in', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Add channel', exact: true }).count(), 0);

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
  mobile.on('pageerror', (error) => pageErrors.push(error.message));
  responsePromise = mobile.waitForResponse((response) => response.url().endsWith('/api/client/bootstrap') && response.status() === 200);
  await mobile.goto(origin, { waitUntil: 'domcontentloaded' });
  await responsePromise;
  await mobile.waitForFunction(() => document.querySelectorAll('.channel-row').length === 200);
  assert(await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Mobile page has horizontal overflow');
  await mobile.screenshot({ path: path.join(artifacts, 'watch-mobile.png'), fullPage: true });
  await mobile.getByRole('button', { name: 'Open channel lineup', exact: true }).click();
  await mobile.locator('.sidebar--open').waitFor();
  await mobile.locator('.sidebar__close').click();
  await mobile.close();

  assert.deepEqual(pageErrors, [], `Browser runtime errors: ${pageErrors.join('; ')}`);
  const allowedExternal = ['https://fonts.googleapis.com', 'https://fonts.gstatic.com'];
  assert(requests.every((url) => url.startsWith(origin) || url.startsWith('blob:') || url.startsWith('data:') || allowedExternal.some((prefix) => url.startsWith(prefix))), 'Browser made an unexpected direct external request');
  console.log(`Browser UI passed: 200-channel render, signup dialog, Admin login, role-based controls, channel + icon add, icon display, delete, logout, and mobile layout. Screenshots: ${artifacts}`);
} finally {
  if (browser) await browser.close();
  if (fixture?.listening) await new Promise((resolve) => fixture.close(resolve));
  await cleanup();
  rmSync(temporary, { recursive: true, force: true });
  const remaining = await service.from('app_users').select('id');
  const channels = await service.from('channels').select('id', { count: 'exact', head: true });
  console.log(`Browser test data removed. Accounts: ${remaining.data.length}; channels: ${channels.count}.${remaining.data.length === 0 ? ' The authorized Admin signup remains available.' : ''}`);
}
