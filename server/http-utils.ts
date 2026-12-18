import type { IncomingMessage, ServerResponse } from 'node:http';

export class HttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function sendJson(response: ServerResponse, value: unknown, status = 200): void {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(JSON.stringify(value));
}

export function sendError(response: ServerResponse, status: number, message: string): void {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.statusCode = status;
  response.setHeader('Content-Type', 'text/plain; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(message);
}

export async function readJsonBody(request: IncomingMessage, maximumBytes = 16384): Promise<Record<string, unknown>> {
  const contentType = request.headers['content-type'] ?? '';
  if (!contentType.toLowerCase().includes('application/json')) throw new HttpError(415, 'Use a JSON request.');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.byteLength;
    if (size > maximumBytes) throw new HttpError(413, 'The request is too large.');
    chunks.push(buffer);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid body');
    return value as Record<string, unknown>;
  } catch {
    throw new HttpError(400, 'The JSON request is invalid.');
  }
}

export function assertSameOrigin(request: IncomingMessage): void {
  const origin = request.headers.origin;
  if (!origin) return;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const expectedHost = String(request.headers['x-forwarded-host'] ?? request.headers.host ?? '').toLowerCase();
    if (!expectedHost || originHost !== expectedHost) throw new Error('Mismatch');
  } catch {
    throw new HttpError(403, 'Cross-origin requests are not allowed.');
  }
}

export function appendSetCookie(response: ServerResponse, cookie: string): void {
  const current = response.getHeader('Set-Cookie');
  const values = Array.isArray(current) ? current.map(String) : current !== undefined ? [String(current)] : [];
  response.setHeader('Set-Cookie', [...values, cookie]);
}
