import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import { createClient } from '@supabase/supabase-js';
import ws from 'ws';

if (process.env.RUN_SUPABASE_INTEGRATION !== '1') {
  throw new Error('Set RUN_SUPABASE_INTEGRATION=1 only when intentionally creating and removing temporary Supabase test accounts.');
}
for (const name of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_PUBLISHABLE_KEY']) {
  assert(process.env[name], `Missing ${name}`);
}

const origin = (process.env.APP_ORIGIN ?? 'http://127.0.0.1:5175').replace(/\/$/, '');
const userPrefix = 'worldstream-test-';
const channelPrefix = 'WorldStream Integration Test';
const service = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
  realtime: { transport: ws },
});
const serviceHeaders = {
  apikey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
  'Content-Type': 'application/json',
};
let fixture;
const createdUserIds = new Set();
const createdUserEmails = new Set();

async function listTestUsers() {
  const response = await fetch(`${process.env.SUPABASE_URL}/auth/v1/admin/users?page=1&per_page=1000`, { headers: serviceHeaders });
  assert.equal(response.status, 200, 'Could not list temporary Auth users');
  const data = await response.json();
  const users = Array.isArray(data) ? data : data.users;
  return (users ?? []).filter((user) => createdUserIds.has(user.id)
    || (typeof user.email === 'string' && (user.email.startsWith(userPrefix) || createdUserEmails.has(user.email.toLowerCase()))));
}

async function cleanup() {
  const users = await listTestUsers();
  const userIds = users.map((user) => user.id);
  const channels = new Map();
  const byName = await service.from('channels').select('id,icon_path').ilike('name', `${channelPrefix}%`);
  assert(!byName.error, 'Could not find temporary channels by name');
  for (const channel of byName.data ?? []) channels.set(channel.id, channel);
  if (userIds.length) {
    const byCreator = await service.from('channels').select('id,icon_path').in('created_by', userIds);
    assert(!byCreator.error, 'Could not find temporary channels by creator');
    for (const channel of byCreator.data ?? []) channels.set(channel.id, channel);
  }
  const rows = [...channels.values()];
  const iconPaths = rows.map((channel) => channel.icon_path).filter(Boolean);
  if (iconPaths.length) {
    const { error } = await service.storage.from('channel-icons').remove(iconPaths);
    assert(!error, 'Could not remove temporary icons');
  }
  if (rows.length) {
    const { error } = await service.from('channels').delete().in('id', rows.map((channel) => channel.id));
    assert(!error, 'Could not delete temporary channels');
  }
  for (const user of users) {
    const response = await fetch(`${process.env.SUPABASE_URL}/auth/v1/admin/users/${user.id}`, { method: 'DELETE', headers: serviceHeaders });
    assert([200, 204, 404].includes(response.status), `Could not delete temporary user (${response.status})`);
  }
}

function updatedCookies(response, current = '') {
  const values = new Map();
  for (const part of current.split(';')) {
    const index = part.indexOf('=');
    if (index > 0) values.set(part.slice(0, index).trim(), part.slice(index + 1).trim());
  }
  const setCookies = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : (response.headers.get('set-cookie') ? [response.headers.get('set-cookie')] : []);
  for (const setCookie of setCookies) {
    const pair = setCookie.split(';')[0];
    const index = pair.indexOf('=');
    if (index < 0) continue;
    const name = pair.slice(0, index);
    if (/Max-Age=0/i.test(setCookie)) values.delete(name);
    else values.set(name, pair.slice(index + 1));
  }
  return [...values].map(([name, value]) => `${name}=${value}`).join('; ');
}

async function api(path, { method = 'GET', cookie = '', json, form } = {}) {
  const headers = { Origin: origin, Accept: 'application/json' };
  if (cookie) headers.Cookie = cookie;
  let body;
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  } else if (form) {
    body = form;
  }
  return fetch(`${origin}${path}`, { method, headers, body });
}

async function json(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    assert.fail(`Expected JSON, received HTTP ${response.status}`);
  }
}

await cleanup();
const existing = await service.from('app_users').select('id');
assert(!existing.error, 'Could not check existing accounts');
assert.equal(existing.data.length, 0, 'Live role test requires an empty user table; aborting to protect real accounts.');
const policy = await service.from('app_settings').select('value').eq('key', 'admin_email').single();
assert(!policy.error && typeof policy.data.value === 'string', 'Admin signup policy is not configured');
const adminEmail = policy.data.value.trim().toLowerCase();

try {
  const fixtureBytes = Buffer.alloc(376);
  fixtureBytes[0] = 0x47;
  fixtureBytes[188] = 0x47;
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
  const suffix = randomUUID();
  const password = `Test-${randomUUID()}-Password!`;

  const adminSignup = await api('/api/auth/signup', {
    method: 'POST',
    json: { email: adminEmail, password },
  });
  if (adminSignup.status === 201) createdUserEmails.add(adminEmail);
  const adminBody = await json(adminSignup);
  assert.equal(adminSignup.status, 201, 'Authorized Admin signup did not succeed');
  createdUserIds.add(adminBody.user.id);
  createdUserEmails.add(adminBody.user.email.toLowerCase());
  assert.equal(adminBody.user.role, 'admin', 'Authorized signup was not Admin');
  assert(!JSON.stringify(adminBody).includes('access_token') && !JSON.stringify(adminBody).includes('refresh_token'), 'Auth tokens leaked in JSON');
  const adminSetCookies = adminSignup.headers.getSetCookie();
  assert(adminSetCookies.length >= 2 && adminSetCookies.every((cookie) => /HttpOnly/i.test(cookie) && /SameSite=Lax/i.test(cookie)), 'Session cookies are not HTTP-only SameSite cookies');
  let adminCookie = updatedCookies(adminSignup);

  const rejectedLogin = await api('/api/auth/login', {
    method: 'POST',
    json: { email: adminEmail, password: 'Wrong-Password!' },
  });
  assert.equal(rejectedLogin.status, 401, 'Incorrect password was accepted');
  const login = await api('/api/auth/login', {
    method: 'POST',
    json: { email: adminEmail, password },
  });
  const loginBody = await json(login);
  assert.equal(login.status, 200, 'Password login failed');
  assert.equal(loginBody.user.role, 'admin');
  adminCookie = updatedCookies(login);

  const refreshCookie = adminCookie.split('; ').map((part) => part.startsWith('ws_access=') ? 'ws_access=invalid' : part).join('; ');
  const refreshed = await api('/api/auth/session', { cookie: refreshCookie });
  assert.equal(refreshed.status, 200, 'Session refresh request failed');
  assert.equal((await json(refreshed)).user.role, 'admin', 'Refresh token did not restore the Admin session');
  adminCookie = updatedCookies(refreshed, refreshCookie);

  const unauthorizedEmail = `${userPrefix}unauthorized-${suffix}@example.com`;
  const rejectedSignup = await api('/api/auth/signup', {
    method: 'POST',
    json: { email: unauthorizedEmail, password },
  });
  assert.equal(rejectedSignup.status, 403, 'Website accepted an unauthorized email');
  await rejectedSignup.arrayBuffer();

  const directRejected = await fetch(`${process.env.SUPABASE_URL}/auth/v1/signup`, {
    method: 'POST',
    headers: { apikey: process.env.SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: unauthorizedEmail, password }),
  });
  assert(directRejected.status >= 400, 'Direct Supabase signup accepted an unauthorized email');
  await directRejected.arrayBuffer();
  const usersAfterRejection = await listTestUsers();
  assert(!usersAfterRejection.some((user) => user.email === unauthorizedEmail), 'Unauthorized Auth user was created');

  const adminSession = await api('/api/auth/session', { cookie: adminCookie });
  assert.equal((await json(adminSession)).user.role, 'admin');
  const anonymousAdmin = await api('/api/admin/channels');
  assert.equal(anonymousAdmin.status, 401, 'Anonymous user reached an Admin endpoint');

  const form = new FormData();
  form.set('name', `${channelPrefix} ${suffix}`);
  form.set('url', `${fixtureOrigin}/live.ts`);
  form.set('category', 'Test');
  form.set('country', 'Local');
  form.set('format', '');
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="12" fill="#6678ee"/><circle cx="32" cy="32" r="15" fill="#ffffff"/></svg>');
  form.set('icon', new Blob([svg], { type: 'image/svg+xml' }), 'icon.svg');
  const added = await api('/api/admin/channels', { method: 'POST', cookie: adminCookie, form });
  const addedBody = await json(added);
  assert.equal(added.status, 201, 'Admin channel/icon add failed');
  const channel = addedBody.channel;
  assert(channel.id && channel.iconUrl.startsWith('/api/icons/'), 'Added channel or icon metadata is missing');
  assert.equal(channel.format, 'MPEG-TS', 'Automatic format detection failed');
  assert(!('url' in channel) && !('iconPath' in channel) && !('icon_path' in channel), 'Private fields leaked in add response');

  const bootstrapResponse = await api('/api/client/bootstrap');
  const bootstrapText = await bootstrapResponse.text();
  const bootstrap = JSON.parse(bootstrapText);
  assert.equal(bootstrap.channels.length, 201);
  assert(!bootstrapText.includes(fixtureOrigin) && !bootstrapText.includes('"url"'), 'Bootstrap leaked the new private URL');

  const icon = await api(channel.iconUrl);
  assert.equal(icon.status, 200, 'Uploaded icon was not served');
  assert.equal(icon.headers.get('content-type'), 'image/png');
  const png = Buffer.from(await icon.arrayBuffer());
  assert.equal(png.subarray(1, 4).toString(), 'PNG', 'SVG was not normalized to PNG');

  const playback = await api(`/api/client/play?id=${encodeURIComponent(channel.id)}`);
  assert.equal(playback.status, 200, 'Dynamically added channel was not allowlisted for playback');
  assert.deepEqual(Buffer.from(await playback.arrayBuffer()), fixtureBytes);

  const edit = new FormData();
  edit.set('name', `${channelPrefix} Updated ${suffix}`);
  edit.set('url', '');
  edit.set('category', 'Updated');
  edit.set('country', 'Local');
  edit.set('format', 'MPEG-TS');
  const updated = await api(`/api/admin/channels/${encodeURIComponent(channel.id)}`, { method: 'PATCH', cookie: adminCookie, form: edit });
  const updatedBody = await json(updated);
  assert.equal(updated.status, 200, 'Admin channel edit failed');
  assert.equal(updatedBody.channel.name, `${channelPrefix} Updated ${suffix}`);
  const stored = await service.from('channels').select('url').eq('id', channel.id).single();
  assert(!stored.error && stored.data.url === `${fixtureOrigin}/live.ts`, 'Blank edit URL did not preserve the private URL');

  const removed = await api(`/api/admin/channels/${encodeURIComponent(channel.id)}`, { method: 'DELETE', cookie: adminCookie });
  assert.equal(removed.status, 200, 'Admin channel delete failed');
  const deletedIcon = await api(channel.iconUrl);
  assert.equal(deletedIcon.status, 404, 'Deleted channel icon remained public');
  const afterDelete = await json(await api('/api/client/bootstrap'));
  assert.equal(afterDelete.channels.length, 200);

  const loggedOut = await api('/api/auth/logout', { method: 'POST', cookie: adminCookie });
  assert.equal(loggedOut.status, 200, 'Logout failed');
  assert(loggedOut.headers.getSetCookie().filter((cookie) => cookie.startsWith('ws_')).every((cookie) => /Max-Age=0/i.test(cookie)), 'Logout did not expire both session cookies');
  assert.equal(updatedCookies(loggedOut, adminCookie), '', 'Logout cookies were not cleared');

  console.log('Live Supabase integration passed: allowlisted Admin signup, unauthorized app/direct-Supabase rejection, password login, session refresh, logout, HTTP-only sessions, Admin guards, SVG-to-PNG icon upload, private metadata, dynamic playback allowlisting, edit, and delete.');
} finally {
  await cleanup();
  if (fixture?.listening) await new Promise((resolve) => fixture.close(resolve));
  const remaining = await service.from('app_users').select('id');
  assert(!remaining.error, 'Could not verify account cleanup');
  console.log(`Temporary Auth users, channels, and icons removed. Remaining accounts: ${remaining.data.length}.${remaining.data.length === 0 ? ' The authorized Admin signup remains available.' : ''}`);
}
