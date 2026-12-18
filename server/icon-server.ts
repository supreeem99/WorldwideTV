import type { IncomingMessage, ServerResponse } from 'node:http';
import { sendError } from './http-utils';
import { downloadIcon } from './supabase-store';
import type { ServerChannel } from './types';

export async function handleIconRequest(
  request: IncomingMessage,
  response: ServerResponse,
  channels: ServerChannel[],
): Promise<boolean> {
  const pathname = new URL(request.url ?? '/', 'http://worldstream.local').pathname;
  const match = pathname.match(/^\/api\/icons\/([^/]+)$/);
  if (!match) return false;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD');
    sendError(response, 405, 'Only GET and HEAD are supported.');
    return true;
  }
  let id: string;
  try {
    id = decodeURIComponent(match[1]);
  } catch {
    sendError(response, 400, 'Invalid channel ID.');
    return true;
  }
  const channel = channels.find((item) => item.id === id);
  if (!channel?.iconPath) {
    sendError(response, 404, 'Icon not found.');
    return true;
  }
  const png = await downloadIcon(channel.iconPath);
  response.statusCode = 200;
  response.setHeader('Content-Type', 'image/png');
  response.setHeader('Content-Length', png.byteLength);
  response.setHeader('Cache-Control', 'public, max-age=3600');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  response.end(request.method === 'HEAD' ? undefined : png);
  return true;
}
