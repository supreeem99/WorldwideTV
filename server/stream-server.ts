import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { publicChannel, type ServerChannel } from './types';

const BOOTSTRAP_PATH = '/api/client/bootstrap';
const PLAY_PATH = '/api/client/play';
const RESOURCE_PATH = '/api/client/resource';
const MAX_REDIRECTS = 5;
const MAX_MANIFEST_BYTES = 5 * 1024 * 1024;
const UPSTREAM_HEADER_TIMEOUT_MS = 20000;
const TRANSCODE_START_TIMEOUT_MS = 45000;
const TOKEN_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_CONCURRENT_TRANSCODES = 2;
const ffmpegInstaller = createRequire(import.meta.url)('@ffmpeg-installer/ffmpeg') as { path?: string };
const ffmpegPath = ffmpegInstaller.path ?? null;
const transcoderAvailable = Boolean(ffmpegPath && existsSync(ffmpegPath));
let activeTranscodes = 0;

type AllowedHosts = {
  entries: Set<string>;
  allowAll: boolean;
};

export type StreamHandlerOptions = {
  channels: ServerChannel[];
  allowedHostsValue?: string;
  clientSecret?: string;
};

class ProxyError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function parseAllowedHosts(value: string | undefined): AllowedHosts {
  const entries = new Set((value ?? '').split(',').map((entry) => entry.trim().toLowerCase()).filter(Boolean));
  return { entries, allowAll: entries.has('*') };
}

function assertAllowed(url: URL, allowed: AllowedHosts): void {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ProxyError(400, 'Only HTTP(S) resources are supported.');
  if (url.username || url.password) throw new ProxyError(400, 'Embedded credentials are not accepted.');
  if (!allowed.allowAll && !allowed.entries.has(url.hostname.toLowerCase()) && !allowed.entries.has(url.host.toLowerCase())) {
    throw new ProxyError(403, 'This resource host is not allowlisted.');
  }
}

function createTokenCipher(secretValue: string | undefined) {
  if (secretValue && secretValue.length < 16) throw new Error('CLIENT_SECRET must contain at least 16 characters.');
  const key = secretValue ? createHash('sha256').update(secretValue).digest() : randomBytes(32);

  return {
    encrypt(target: URL): string {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const payload = Buffer.from(JSON.stringify({ url: target.href, expires: Date.now() + TOKEN_TTL_MS }));
      const encrypted = Buffer.concat([cipher.update(payload), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
    },
    decrypt(token: string): URL {
      try {
        const data = Buffer.from(token, 'base64url');
        if (data.length < 45) throw new Error('Invalid token length');
        const iv = data.subarray(0, 12);
        const tag = data.subarray(12, 28);
        const encrypted = data.subarray(28);
        const decipher = createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(tag);
        const payload = JSON.parse(Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')) as { url?: unknown; expires?: unknown };
        if (typeof payload.url !== 'string' || typeof payload.expires !== 'number' || payload.expires <= Date.now()) {
          throw new Error('Expired or invalid token payload');
        }
        return new URL(payload.url);
      } catch {
        throw new ProxyError(403, 'This playback token is invalid or has expired. Retry the channel.');
      }
    },
  };
}

type TokenCipher = ReturnType<typeof createTokenCipher>;

function resourceUrl(target: URL, cipher: TokenCipher): string {
  return `${RESOURCE_PATH}?token=${encodeURIComponent(cipher.encrypt(target))}`;
}

function rewriteClientManifest(manifest: string, baseUrl: URL, cipher: TokenCipher): string {
  const rewriteReference = (reference: string): string => {
    try {
      const target = new URL(reference, baseUrl);
      if (target.protocol === 'http:' || target.protocol === 'https:') return resourceUrl(target, cipher);
    } catch {
      // Preserve variable-based references for the player to report.
    }
    return reference;
  };

  return manifest.split('\n').map((rawLine) => {
    const carriageReturn = rawLine.endsWith('\r') ? '\r' : '';
    const line = carriageReturn ? rawLine.slice(0, -1) : rawLine;
    if (!line.trim()) return rawLine;
    if (line.trimStart().startsWith('#')) {
      const rewritten = line.replace(/(\b(?:URI|SERVER-URI)\s*=\s*")([^"]*)(")/gi, (_match, prefix: string, reference: string, suffix: string) => {
        return `${prefix}${rewriteReference(reference)}${suffix}`;
      });
      return `${rewritten}${carriageReturn}`;
    }
    const match = line.match(/^(\s*)(\S+)(\s*)$/);
    if (!match) return rawLine;
    return `${match[1]}${rewriteReference(match[2])}${match[3]}${carriageReturn}`;
  }).join('\n');
}

async function fetchUpstream(target: URL, request: IncomingMessage, allowed: AllowedHosts, controller: AbortController) {
  let current = target;
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_HEADER_TIMEOUT_MS);
  try {
    for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
      assertAllowed(current, allowed);
      const headers = new Headers();
      headers.set('accept', request.headers.accept || '*/*');
      headers.set('accept-encoding', 'identity');
      headers.set('user-agent', request.headers['user-agent'] || 'WorldStreamTV-Client/1.0');
      if (request.headers.range) headers.set('range', request.headers.range);
      const response = await fetch(current, {
        method: request.method === 'HEAD' ? 'HEAD' : 'GET',
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });
      if (![301, 302, 303, 307, 308].includes(response.status)) return { response, finalUrl: current };
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) return { response, finalUrl: current };
      if (redirectCount === MAX_REDIRECTS) throw new ProxyError(508, 'Too many upstream redirects.');
      current = new URL(location, current);
    }
  } catch (error) {
    controller.abort();
    if (error instanceof ProxyError) throw error;
    throw new ProxyError(502, 'The channel provider could not be reached.');
  } finally {
    clearTimeout(timeout);
  }
  throw new ProxyError(508, 'Too many upstream redirects.');
}

function sendError(response: ServerResponse, status: number, message: string): void {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.statusCode = status;
  response.setHeader('Content-Type', 'text/plain; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(message);
}

function sendJson(response: ServerResponse, value: unknown): void {
  response.statusCode = 200;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(JSON.stringify(value));
}

function copyUpstreamHeaders(upstream: Response, response: ServerResponse): void {
  for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
    const value = upstream.headers.get(name);
    if (value) response.setHeader(name, value);
  }
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
}

function contentTypeFor(url: URL): string {
  const pathname = url.pathname.toLowerCase();
  if (pathname.endsWith('.m3u8')) return 'application/vnd.apple.mpegurl';
  if (pathname.endsWith('.ts')) return 'video/mp2t';
  if (pathname.endsWith('.mp4') || pathname.endsWith('.m4s')) return 'video/mp4';
  if (pathname.endsWith('.aac')) return 'audio/aac';
  if (pathname.endsWith('.mp3')) return 'audio/mpeg';
  return 'application/octet-stream';
}

async function handleResource(
  request: IncomingMessage,
  response: ServerResponse,
  target: URL,
  allowed: AllowedHosts,
  cipher: TokenCipher,
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD');
    sendError(response, 405, 'Only GET and HEAD are supported.');
    return;
  }

  const controller = new AbortController();
  response.on('close', () => {
    if (!response.writableEnded) controller.abort();
  });

  try {
    assertAllowed(target, allowed);
    const { response: upstream, finalUrl } = await fetchUpstream(target, request, allowed, controller);
    if (!upstream.ok) {
      await upstream.body?.cancel();
      sendError(response, upstream.status, `The channel provider returned HTTP ${upstream.status}.`);
      return;
    }

    const contentType = upstream.headers.get('content-type') ?? '';
    const isManifest = finalUrl.pathname.toLowerCase().endsWith('.m3u8') || /mpegurl/i.test(contentType);
    if (isManifest && request.method !== 'HEAD') {
      const declaredLength = Number(upstream.headers.get('content-length') ?? 0);
      if (declaredLength > MAX_MANIFEST_BYTES) {
        await upstream.body?.cancel();
        sendError(response, 413, 'The HLS manifest is too large.');
        return;
      }
      const buffer = Buffer.from(await upstream.arrayBuffer());
      if (buffer.byteLength > MAX_MANIFEST_BYTES) {
        sendError(response, 413, 'The HLS manifest is too large.');
        return;
      }
      const manifest = buffer.toString('utf8');
      if (!manifest.trimStart().startsWith('#EXTM3U')) {
        sendError(response, 502, 'The provider returned an invalid HLS manifest.');
        return;
      }
      const rewritten = Buffer.from(rewriteClientManifest(manifest, finalUrl, cipher));
      response.statusCode = upstream.status;
      copyUpstreamHeaders(upstream, response);
      response.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      response.setHeader('Content-Length', rewritten.byteLength);
      response.end(rewritten);
      return;
    }

    response.statusCode = upstream.status;
    copyUpstreamHeaders(upstream, response);
    if (!response.hasHeader('Content-Type')) response.setHeader('Content-Type', contentTypeFor(finalUrl));
    if (request.method === 'HEAD' || !upstream.body) {
      response.end();
      return;
    }
    response.flushHeaders();
    const body = Readable.fromWeb(upstream.body as NodeReadableStream);
    body.on('error', () => response.destroy());
    body.pipe(response);
  } catch (error) {
    if (error instanceof ProxyError) sendError(response, error.status, error.message);
    else if (!response.destroyed) sendError(response, 502, 'The channel could not be loaded.');
  }
}

function ffmpegDiagnostic(value: string): string {
  return value.replace(/https?:\/\/\S+/gi, '[stream URL]').replace(/url=[^\s&]+/gi, 'url=[hidden]')
    .split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(-3).join(' | ').slice(0, 500);
}

function transcodeInputUrl(request: IncomingMessage, channel: ServerChannel): string {
  const port = request.socket.localPort;
  if (!port) throw new ProxyError(500, 'The local stream port is unavailable.');
  const address = request.socket.localAddress;
  let host = '127.0.0.1';
  if (address === '::1') host = '[::1]';
  else if (address && address !== '::' && address !== '0.0.0.0') host = address.includes(':') ? `[${address}]` : address;
  return `http://${host}:${port}${PLAY_PATH}?id=${encodeURIComponent(channel.id)}`;
}

async function handleTranscode(request: IncomingMessage, response: ServerResponse, channel: ServerChannel): Promise<void> {
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    sendError(response, 405, 'Only GET is supported.');
    return;
  }
  if (!transcoderAvailable || !ffmpegPath) {
    sendError(response, 503, 'Compatibility mode is unavailable. Run npm install and restart the server.');
    return;
  }
  if (activeTranscodes >= MAX_CONCURRENT_TRANSCODES) {
    sendError(response, 503, 'Both compatibility slots are busy. Stop another converted channel and try again.');
    return;
  }

  let input: string;
  try {
    input = transcodeInputUrl(request, channel);
  } catch (error) {
    if (error instanceof ProxyError) sendError(response, error.status, error.message);
    else sendError(response, 500, 'Could not create the local transcoding input.');
    return;
  }

  activeTranscodes += 1;
  const child = spawn(ffmpegPath, [
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    '-probesize', '1000000', '-analyzeduration', '2000000',
    '-i', input,
    '-map', '0:v:0', '-map', '0:a:0?',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency',
    '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-g', '48',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2',
    '-f', 'mpegts', '-mpegts_flags', 'resend_headers', '-flush_packets', '1', 'pipe:1',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let outputStarted = false;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    activeTranscodes = Math.max(0, activeTranscodes - 1);
    clearTimeout(startupTimer);
  };
  const startupTimer = setTimeout(() => {
    child.kill('SIGKILL');
    if (!outputStarted) sendError(response, 504, 'Compatibility conversion took too long to start.');
  }, TRANSCODE_START_TIMEOUT_MS);

  let errorOutput = '';
  child.stderr.on('data', (chunk: Buffer) => {
    errorOutput = `${errorOutput}${chunk.toString()}`.slice(-6000);
  });
  child.stdout.once('data', (chunk: Buffer) => {
    outputStarted = true;
    clearTimeout(startupTimer);
    if (response.destroyed) {
      child.kill('SIGTERM');
      child.stdout.resume();
      return;
    }
    response.statusCode = 200;
    response.setHeader('Content-Type', 'video/mp2t');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.flushHeaders();
    response.write(chunk);
    child.stdout.pipe(response);
  });
  child.stdout.on('error', () => {
    if (!response.destroyed) response.destroy();
  });
  child.once('error', () => {
    finish();
    if (!outputStarted) sendError(response, 503, 'FFmpeg could not start. Reinstall dependencies and restart the server.');
  });
  child.once('close', () => {
    finish();
    if (!outputStarted && !response.writableEnded && !response.destroyed) {
      const diagnostic = ffmpegDiagnostic(errorOutput);
      sendError(response, 502, `FFmpeg could not read this channel.${diagnostic ? ` Details: ${diagnostic}` : ''}`);
    }
  });
  response.on('close', () => {
    if (response.writableEnded) return;
    child.kill('SIGTERM');
    const killTimer = setTimeout(() => child.kill('SIGKILL'), 2000);
    killTimer.unref();
  });
}

function routeRequest(request: IncomingMessage, response: ServerResponse, options: StreamHandlerOptions, allowed: AllowedHosts, cipher: TokenCipher): boolean {
  const requestUrl = new URL(request.url ?? '/', 'http://client.local');
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(requestUrl.pathname);
  } catch {
    sendError(response, 400, 'Invalid request path.');
    return true;
  }
  const normalizedPath = path.posix.normalize(decodedPath.replace(/\\/g, '/')).toLowerCase();
  const privateFile = normalizedPath === '/server'
    || normalizedPath.startsWith('/server/')
    || normalizedPath.startsWith('/client-app/')
    || normalizedPath.startsWith('/worldstream-app/')
    || normalizedPath.startsWith('/uploads/')
    || normalizedPath.startsWith('/@fs/')
    || normalizedPath.startsWith('/.git/')
    || normalizedPath === '/.env'
    || normalizedPath.startsWith('/.env.')
    || normalizedPath.endsWith('.zip')
    || normalizedPath.endsWith('/channels.json')
    || normalizedPath.endsWith('/channels.example.json')
    || normalizedPath === '/package.json'
    || normalizedPath === '/package-lock.json'
    || normalizedPath === '/vite.config.ts'
    || normalizedPath === '/vite.config.js'
    || normalizedPath === '/render.yaml';
  if (normalizedPath.includes('\0') || privateFile) {
    sendError(response, 404, 'File not found.');
    return true;
  }
  if (requestUrl.pathname === BOOTSTRAP_PATH) {
    sendJson(response, {
      channels: options.channels.map(publicChannel),
      transcoderAvailable,
      transcoder: 'client-h264-aac-v1',
    });
    return true;
  }
  if (requestUrl.pathname === PLAY_PATH) {
    const id = requestUrl.searchParams.get('id') ?? '';
    const channel = options.channels.find((item) => item.id === id);
    if (!channel) {
      sendError(response, 404, 'Channel not found.');
      return true;
    }
    const mode = requestUrl.searchParams.get('mode') ?? 'original';
    if (mode === 'compat') {
      void handleTranscode(request, response, channel).catch(() => sendError(response, 500, 'Unexpected compatibility error.'));
    } else if (mode === 'original') {
      void handleResource(request, response, new URL(channel.url), allowed, cipher).catch(() => sendError(response, 500, 'Unexpected playback error.'));
    } else {
      sendError(response, 400, 'Invalid playback mode.');
    }
    return true;
  }
  if (requestUrl.pathname === RESOURCE_PATH) {
    try {
      const token = requestUrl.searchParams.get('token') ?? '';
      const target = cipher.decrypt(token);
      void handleResource(request, response, target, allowed, cipher).catch(() => sendError(response, 500, 'Unexpected playback error.'));
    } catch (error) {
      if (error instanceof ProxyError) sendError(response, error.status, error.message);
      else sendError(response, 403, 'Invalid playback token.');
    }
    return true;
  }
  if (requestUrl.pathname.startsWith('/api/')) {
    sendError(response, 404, 'API route not found.');
    return true;
  }
  return false;
}

export function createStreamHandler(options: StreamHandlerOptions) {
  const allowed = parseAllowedHosts('');
  const cipher = createTokenCipher(options.clientSecret);
  const refreshAllowedHosts = () => {
    const channelHosts = options.channels.map((channel) => new URL(channel.url).host);
    const refreshed = parseAllowedHosts([...channelHosts, ...(options.allowedHostsValue ?? '').split(',')].join(','));
    allowed.entries = refreshed.entries;
    allowed.allowAll = refreshed.allowAll;
  };
  refreshAllowedHosts();
  return {
    refreshAllowedHosts,
    handleRequest(request: IncomingMessage, response: ServerResponse): boolean {
      return routeRequest(request, response, options, allowed, cipher);
    },
  };
}
