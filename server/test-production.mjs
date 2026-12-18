import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reservation = net.createServer();
reservation.listen(0, '127.0.0.1');
await once(reservation, 'listening');
const address = reservation.address();
assert(address && typeof address === 'object');
const port = address.port;
await new Promise((resolve) => reservation.close(resolve));
const origin = `http://127.0.0.1:${port}`;

const child = spawn(process.execPath, ['--import', 'tsx', 'server/production-server.ts'], {
  cwd: root,
  env: {
    ...process.env,
    PORT: String(port),
    PUBLIC_HOST: 'watch.example.com',
    RENDER_EXTERNAL_HOSTNAME: '',
    COOKIE_SECURE: 'true',
    NODE_ENV: 'production',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '';
child.stdout.on('data', (chunk) => { logs += chunk.toString(); });
child.stderr.on('data', (chunk) => { logs += chunk.toString(); });
const exited = once(child, 'exit');

async function statusWithHost(requestPath, host) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: '127.0.0.1',
      port,
      path: requestPath,
      headers: { Host: host },
      timeout: 10000,
    }, (response) => {
      response.resume();
      response.once('end', () => resolve(response.statusCode));
    });
    request.once('timeout', () => request.destroy(new Error('Host-check request timed out')));
    request.once('error', reject);
    request.end();
  });
}

try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null || child.signalCode !== null) break;
    try {
      const response = await fetch(`${origin}/`, { signal: AbortSignal.timeout(1000) });
      if (response.status === 200) {
        await response.arrayBuffer();
        ready = true;
        break;
      }
      await response.arrayBuffer();
    } catch {
      // The listener may not have started yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert(ready, `Production server did not become ready. ${logs.slice(-1200)}`);

  const page = await fetch(`${origin}/`);
  assert.equal(page.status, 200);
  assert(page.headers.get('content-type')?.includes('text/html'));
  assert((await page.text()).includes('Registration is restricted to the authorized Admin email'));
  const head = await fetch(`${origin}/`, { method: 'HEAD' });
  assert.equal(head.status, 200); await head.arrayBuffer();
  const spa = await fetch(`${origin}/watch`);
  assert.equal(spa.status, 200); await spa.arrayBuffer();
  const wrongMethod = await fetch(`${origin}/`, { method: 'POST' });
  assert.equal(wrongMethod.status, 405); await wrongMethod.arrayBuffer();

  const image = await fetch(`${origin}/images/world-horizon.png`);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  const imageBytes = Buffer.from(await image.arrayBuffer());
  assert.equal(imageBytes.subarray(1, 4).toString(), 'PNG');

  const bootstrapResponse = await fetch(`${origin}/api/client/bootstrap`);
  assert.equal(bootstrapResponse.status, 200);
  const bootstrap = await bootstrapResponse.json();
  assert.equal(bootstrap.channels.length, 200);
  assert(bootstrap.channels.every((channel) => Object.keys(channel).sort().join(',') === 'category,country,format,iconUrl,id,name'));

  const session = await fetch(`${origin}/api/auth/session`);
  assert.equal(session.status, 200); assert.equal((await session.json()).user, null);
  const admin = await fetch(`${origin}/api/admin/channels`);
  assert.equal(admin.status, 401); await admin.arrayBuffer();

  for (const privatePath of [
    '/.env', '/.env.example', '/render.yaml', '/package.json', '/vite.config.ts',
    '/server/production-server.ts', '/src/App.tsx', '/dist/index.html',
    '/server/channels.json', '/uploads/Iptv200.txt', '/WorldStream-TV-unified.zip',
    '/@fs/home/user/worldstream-app/.env', '/missing.js',
  ]) {
    const response = await fetch(`${origin}${privatePath}`);
    assert.equal(response.status, 404, `Private/missing route returned ${response.status}: ${privatePath}`);
    await response.arrayBuffer();
  }

  assert.equal(await statusWithHost('/', 'attacker.example'), 403);
  assert.equal(await statusWithHost('/api/client/bootstrap', 'attacker.example'), 403);
  assert.equal(await statusWithHost('/', 'watch.example.com'), 200);
  assert.equal(await statusWithHost('/', 'watch.example.com:443'), 200);

  const cookieSession = await fetch(`${origin}/api/auth/session`, { headers: { Cookie: 'ws_access=invalid' } });
  assert.equal(cookieSession.status, 200); await cookieSession.arrayBuffer();
  const setCookie = cookieSession.headers.get('set-cookie') ?? '';
  assert(setCookie.includes('Secure') && setCookie.includes('HttpOnly') && setCookie.includes('SameSite=Lax'));

  const sample = bootstrap.channels.find((channel) => channel.format === 'MPEG-TS') ?? bootstrap.channels[0];
  const playback = await fetch(`${origin}/api/client/play?id=${encodeURIComponent(sample.id)}`, { signal: AbortSignal.timeout(30000) });
  assert.equal(playback.status, 200);
  const reader = playback.body.getReader();
  const first = await reader.read();
  assert(!first.done && first.value.byteLength > 0, 'Production playback returned no media data');
  await reader.cancel();

  console.log('Production server passed: built page, public image, exact 200-channel bootstrap, session/Admin guards, private-path 404s, Host validation, Secure cookies, and bounded playback.');
} finally {
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  await exited;
}
