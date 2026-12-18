import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import installer from '@ffmpeg-installer/ffmpeg';
import { createStreamHandler } from './stream-server.ts';

const temporaryDirectory = mkdtempSync(path.join(tmpdir(), 'worldstream-client-test-'));
const fixturePath = path.join(temporaryDirectory, 'fixture.ts');
let fixture;
let app;

function streamTypes(buffer) {
  let start = 0;
  while (start + 376 < buffer.length && !(buffer[start] === 0x47 && buffer[start + 188] === 0x47)) start += 1;
  const pmtPids = new Set();
  const result = new Map();
  for (let offset = start; offset + 188 <= buffer.length; offset += 188) {
    if (buffer[offset] !== 0x47) continue;
    const pusi = Boolean(buffer[offset + 1] & 0x40);
    const pid = ((buffer[offset + 1] & 0x1f) << 8) | buffer[offset + 2];
    const adaptation = (buffer[offset + 3] >> 4) & 3;
    if (!(adaptation & 1)) continue;
    let payload = offset + 4;
    if (adaptation & 2) payload += 1 + buffer[offset + 4];
    if (payload >= offset + 188) continue;
    if (pusi) payload += 1 + buffer[payload];
    if (payload >= offset + 188) continue;
    const table = buffer.subarray(payload, offset + 188);
    if (pid === 0 && table[0] === 0) {
      const end = Math.min(table.length, 3 + (((table[1] & 15) << 8) | table[2]) - 4);
      for (let index = 8; index + 4 <= end; index += 4) {
        if (table.readUInt16BE(index) !== 0) pmtPids.add(table.readUInt16BE(index + 2) & 0x1fff);
      }
    } else if (pmtPids.has(pid) && table[0] === 2) {
      const end = Math.min(table.length, 3 + (((table[1] & 15) << 8) | table[2]) - 4);
      let index = 12 + (((table[10] & 15) << 8) | table[11]);
      while (index + 5 <= end) {
        const type = table[index];
        const elementaryPid = table.readUInt16BE(index + 1) & 0x1fff;
        result.set(`${type}-${elementaryPid}`, type);
        index += 5 + (((table[index + 3] & 15) << 8) | table[index + 4]);
      }
      if (result.size) break;
    }
  }
  return new Set(result.values());
}

async function readBuffer(response, maximum = 2 * 1024 * 1024) {
  assert(response.body, 'Expected a response body');
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  while (length < maximum) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    length += value.byteLength;
  }
  await reader.cancel();
  return Buffer.concat(chunks);
}

async function closeServer(server) {
  if (!server?.listening) return;
  await new Promise((resolve) => server.close(resolve));
}

try {
  const generated = spawnSync(installer.path, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=duration=2:size=128x96:rate=10',
    '-f', 'lavfi', '-i', 'sine=frequency=1000:duration=2:sample_rate=48000',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'mp2', '-strict', '-2',
    '-f', 'mpegts', '-y', fixturePath,
  ], { timeout: 30000 });
  assert.equal(generated.status, 0, generated.stderr?.toString() || 'Could not generate fixture');
  const fixtureBytes = readFileSync(fixturePath);
  assert(streamTypes(fixtureBytes).has(0x03), 'Fixture must contain MPEG Layer II audio');

  fixture = http.createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://fixture.local').pathname;
    if (pathname === '/fixture.ts') {
      response.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': fixtureBytes.length });
      response.end(fixtureBytes);
      return;
    }
    if (pathname === '/live.m3u8') {
      const manifest = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nfixture.ts\n#EXT-X-ENDLIST\n';
      response.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': Buffer.byteLength(manifest) });
      response.end(manifest);
      return;
    }
    response.writeHead(404);
    response.end();
  });
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  const fixtureAddress = fixture.address();
  assert(fixtureAddress && typeof fixtureAddress === 'object');
  const fixtureOrigin = `http://127.0.0.1:${fixtureAddress.port}`;

  const registryPath = path.join(temporaryDirectory, 'channels.json');
  writeFileSync(registryPath, '[]');
  const timestamp = new Date().toISOString();
  const channels = [
    { id: 'test-ts', name: 'Test TS', url: `${fixtureOrigin}/fixture.ts`, category: 'Test', country: 'Local', format: 'MPEG-TS', iconPath: null, createdAt: timestamp, updatedAt: timestamp },
    { id: 'test-hls', name: 'Test HLS', url: `${fixtureOrigin}/live.m3u8`, category: 'Test', country: 'Local', format: 'HLS', iconPath: null, createdAt: timestamp, updatedAt: timestamp },
  ];
  const stream = createStreamHandler({
    channels,
    clientSecret: 'test-secret-with-at-least-16-characters',
    allowedHostsValue: '',
  });

  app = http.createServer((request, response) => {
    if (!stream.handleRequest(request, response)) {
      response.writeHead(404);
      response.end();
    }
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const appAddress = app.address();
  assert(appAddress && typeof appAddress === 'object');
  const appOrigin = `http://127.0.0.1:${appAddress.port}`;

  const bootstrapResponse = await fetch(`${appOrigin}/api/client/bootstrap`);
  assert.equal(bootstrapResponse.status, 200);
  const bootstrap = await bootstrapResponse.json();
  assert.equal(bootstrap.channels.length, 2);
  assert.equal(bootstrap.transcoderAvailable, true);
  const publicJson = JSON.stringify(bootstrap);
  assert(!publicJson.includes('"url"'), 'Bootstrap exposed a url property');
  assert(!publicJson.includes(fixtureOrigin), 'Bootstrap exposed the fixture origin');
  assert(!publicJson.includes('fixture.ts'), 'Bootstrap exposed a stream path');

  const originalResponse = await fetch(`${appOrigin}/api/client/play?id=test-ts`);
  assert.equal(originalResponse.status, 200);
  assert.match(originalResponse.headers.get('content-type') ?? '', /video\/mp2t/);
  assert.deepEqual(await readBuffer(originalResponse), fixtureBytes);
  assert(!JSON.stringify([...originalResponse.headers]).includes(fixtureOrigin), 'Playback headers exposed the origin');

  const manifestResponse = await fetch(`${appOrigin}/api/client/play?id=test-hls`);
  assert.equal(manifestResponse.status, 200);
  const manifest = await manifestResponse.text();
  assert.match(manifest, /^#EXTM3U/);
  assert.match(manifest, /\/api\/client\/resource\?token=/);
  assert(!manifest.includes(fixtureOrigin), 'Manifest exposed the fixture origin');
  assert(!manifest.includes('fixture.ts'), 'Manifest exposed the segment path');
  assert(!manifest.includes('http://') && !manifest.includes('https://'), 'Manifest exposed a raw URL');

  const resourceReference = manifest.split('\n').find((line) => line.startsWith('/api/client/resource?token='));
  assert(resourceReference, 'Encrypted segment reference missing');
  const resourceResponse = await fetch(new URL(resourceReference, appOrigin));
  assert.equal(resourceResponse.status, 200);
  assert.deepEqual(await readBuffer(resourceResponse), fixtureBytes);

  const token = new URL(resourceReference, appOrigin).searchParams.get('token') ?? '';
  assert(token.length > 32, 'Encrypted playback token is unexpectedly short');
  const tampered = `${token.startsWith('A') ? 'B' : 'A'}${token.slice(1)}`;
  const tamperedResponse = await fetch(`${appOrigin}/api/client/resource?token=${encodeURIComponent(tampered)}`);
  assert.equal(tamperedResponse.status, 403, 'Tampered playback token was accepted');

  const genericProxy = await fetch(`${appOrigin}/api/stream?url=${encodeURIComponent(`${fixtureOrigin}/fixture.ts`)}`);
  assert.equal(genericProxy.status, 404, 'Generic raw-URL proxy should not exist in the client');

  const privatePaths = [
    '/server/channels.json',
    '/server/%63hannels.json',
    '/server/channels.example.json',
    '/server/%63hannels.example.json',
    '/server/stream-server.ts',
    '/server/app-server.ts',
    '/server/auth-server.ts',
    '/uploads/Iptv200.txt',
    '/uploads/%49ptv200.txt',
    '/WorldStream-TV-client.zip',
    '/package.json',
    '/.env.example',
    '/vite.config.ts',
    '/render.yaml',
    `/@fs${registryPath}`,
    `/%40fs${registryPath}`,
  ];
  for (const privatePath of privatePaths) {
    const privateResponse = await fetch(`${appOrigin}${privatePath}`);
    assert.equal(privateResponse.status, 404, `Private file route was accessible: ${privatePath}`);
  }

  for (const id of ['test-ts', 'test-hls']) {
    const converted = await fetch(`${appOrigin}/api/client/play?id=${id}&mode=compat`, { signal: AbortSignal.timeout(60000) });
    if (converted.status !== 200) assert.fail(`Compatibility failed for ${id}: HTTP ${converted.status} ${await converted.text()}`);
    assert.match(converted.headers.get('content-type') ?? '', /video\/mp2t/);
    const output = await readBuffer(converted);
    const types = streamTypes(output);
    assert(types.has(0x1b), `${id} compatibility output lacks H.264`);
    assert(types.has(0x0f), `${id} compatibility output lacks AAC`);
    assert(!types.has(0x03), `${id} compatibility output retained MPEG Layer II`);
  }

  console.log('Unified stream tests passed: private bootstrap, ID playback, encrypted HLS resources, tamper rejection, no raw-URL proxy, private-file blocking, and TS/HLS compatibility conversion.');
} finally {
  await closeServer(app);
  await closeServer(fixture);
  rmSync(temporaryDirectory, { recursive: true, force: true });
}
