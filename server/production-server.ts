import 'dotenv/config';
import connect, { type NextHandleFunction } from 'connect';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { registerMiddleware } from './app-server';
import { sendError } from './http-utils';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDirectory = path.resolve(__dirname, '../dist');
const imageDirectory = path.join(distDirectory, 'images');
const port = Number(process.env.PORT ?? '5175');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a valid TCP port.');

function hostname(value: string): string {
  const host = value.split(',')[0].trim().toLowerCase();
  if (host.startsWith('[')) {
    const closingBracket = host.indexOf(']');
    return closingBracket > 0 ? host.slice(1, closingBracket) : '';
  }
  return host.replace(/:\d+$/, '');
}

const configuredHost = process.env.PUBLIC_HOST?.trim() || process.env.RENDER_EXTERNAL_HOSTNAME?.trim() || '';
if (configuredHost.includes(',')) throw new Error('PUBLIC_HOST must contain one exact hostname.');
const publicHost = hostname(configuredHost);
if (configuredHost && (!publicHost || !/^[a-z0-9.-]+$/.test(publicHost))) {
  throw new Error('PUBLIC_HOST must be a hostname without https:// or a path.');
}
const exactHosts = new Set(['localhost', '127.0.0.1', '::1', ...(publicHost ? [publicHost] : [])]);

const validateHost: NextHandleFunction = (request, response, next) => {
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  const requestHost = hostname(request.headers.host ?? '');
  if (exactHosts.has(requestHost) || requestHost.endsWith('.e2b.app')) {
    next();
    return;
  }
  sendError(response, 403, 'Invalid host header.');
};

let indexHtml: Buffer;
try {
  indexHtml = await readFile(path.join(distDirectory, 'index.html'));
} catch {
  throw new Error('The production build is missing. Run npm run build before npm start.');
}

const imageTypes: Record<string, string> = {
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

function sendIndex(request: IncomingMessage, response: ServerResponse): void {
  response.statusCode = 200;
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.setHeader('Content-Length', indexHtml.length);
  response.setHeader('Cache-Control', 'no-cache');
  response.end(request.method === 'HEAD' ? undefined : indexHtml);
}

const serveProductionFiles: NextHandleFunction = (request, response) => {
  void (async () => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.setHeader('Allow', 'GET, HEAD');
      sendError(response, 405, 'Method not allowed.');
      return;
    }

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(new URL(request.url ?? '/', 'http://production.local').pathname);
    } catch {
      sendError(response, 400, 'Invalid request path.');
      return;
    }
    const normalizedPath = path.posix.normalize(decodedPath.replace(/\\/g, '/')).toLowerCase();
    const privateFile = normalizedPath.includes('\0')
      || normalizedPath === '/server'
      || normalizedPath.startsWith('/server/')
      || normalizedPath.startsWith('/src/')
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
    if (privateFile) {
      sendError(response, 404, 'File not found.');
      return;
    }

    if (normalizedPath === '/' || normalizedPath === '/index.html' || !path.posix.extname(normalizedPath)) {
      sendIndex(request, response);
      return;
    }
    if (!normalizedPath.startsWith('/images/')) {
      sendError(response, 404, 'File not found.');
      return;
    }

    const extension = path.posix.extname(normalizedPath);
    const contentType = imageTypes[extension];
    const relativePath = decodedPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const filePath = path.resolve(distDirectory, relativePath);
    if (!contentType || !filePath.startsWith(`${imageDirectory}${path.sep}`)) {
      sendError(response, 404, 'File not found.');
      return;
    }

    let fileStat;
    try {
      fileStat = await stat(filePath);
    } catch {
      sendError(response, 404, 'File not found.');
      return;
    }
    if (!fileStat.isFile()) {
      sendError(response, 404, 'File not found.');
      return;
    }
    response.statusCode = 200;
    response.setHeader('Content-Type', contentType);
    response.setHeader('Content-Length', fileStat.size);
    response.setHeader('Cache-Control', 'public, max-age=3600');
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    await pipeline(createReadStream(filePath), response);
  })().catch(() => {
    if (response.headersSent) response.destroy();
    else sendError(response, 500, 'The file could not be served.');
  });
};

const app = connect();
app.use(validateHost);
await registerMiddleware(app);
app.use(serveProductionFiles);

const server = http.createServer(app);
server.listen(port, '0.0.0.0', () => {
  console.log(`WorldStream TV production server listening on 0.0.0.0:${port}`);
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`WorldStream TV production server stopping (${signal}).`);
  server.close(() => process.exit(0));
  server.closeIdleConnections();
  const forceTimer = setTimeout(() => {
    server.closeAllConnections();
    process.exit(1);
  }, 10000);
  forceTimer.unref();
}
process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
