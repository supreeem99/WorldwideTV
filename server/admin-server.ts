import Busboy from 'busboy';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import sharp from 'sharp';
import { assertSameOrigin, HttpError, sendError, sendJson } from './http-utils';
import { requireAdmin } from './auth-server';
import {
  deleteChannel,
  deleteIcon,
  insertChannel,
  updateChannel,
  uploadIcon,
} from './supabase-store';
import { detectStreamFormat, publicChannel, type ChannelFields, type ServerChannel, type StreamFormat } from './types';

const MAX_ICON_BYTES = 2 * 1024 * 1024;

type AdminOptions = {
  channels: ServerChannel[];
  onChannelsChanged: () => void;
};

type ParsedForm = {
  fields: Record<string, string>;
  icon: Buffer | null;
};

function parseForm(request: IncomingMessage): Promise<ParsedForm> {
  return new Promise((resolve, reject) => {
    const contentType = request.headers['content-type'] ?? '';
    if (!contentType.toLowerCase().includes('multipart/form-data')) {
      reject(new HttpError(415, 'Use a multipart form request.'));
      return;
    }
    let parser: ReturnType<typeof Busboy>;
    try {
      parser = Busboy({
        headers: request.headers,
        limits: { fields: 12, fieldSize: 8192, files: 1, fileSize: MAX_ICON_BYTES },
      });
    } catch {
      reject(new HttpError(400, 'The multipart request is invalid.'));
      return;
    }
    const fields: Record<string, string> = {};
    const chunks: Buffer[] = [];
    let icon: Buffer | null = null;
    let failed = false;
    const fail = (error: HttpError) => {
      if (failed) return;
      failed = true;
      reject(error);
    };
    parser.on('field', (name, value, info) => {
      if (info.valueTruncated || info.nameTruncated) fail(new HttpError(400, 'A form field is too long.'));
      if (/^[A-Za-z][A-Za-z0-9_]{0,30}$/.test(name)) fields[name] = value;
    });
    parser.on('file', (name, stream, info) => {
      if (name !== 'icon') {
        stream.resume();
        fail(new HttpError(400, 'Only the icon file field is accepted.'));
        return;
      }
      if (info.filename && !/\.(png|jpe?g|webp|svg)$/i.test(info.filename)) {
        stream.resume();
        fail(new HttpError(415, 'Icon must be a PNG, JPG, WebP, or SVG image.'));
        return;
      }
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('limit', () => fail(new HttpError(413, 'Icon must be no larger than 2 MB.')));
      stream.on('error', () => fail(new HttpError(400, 'The icon upload could not be read.')));
      stream.on('end', () => {
        if (chunks.length) icon = Buffer.concat(chunks);
      });
    });
    parser.on('filesLimit', () => fail(new HttpError(400, 'Upload only one icon.')));
    parser.on('fieldsLimit', () => fail(new HttpError(400, 'Too many form fields.')));
    parser.on('error', () => fail(new HttpError(400, 'The multipart request is invalid.')));
    parser.on('finish', () => {
      if (!failed) resolve({ fields, icon });
    });
    request.on('aborted', () => fail(new HttpError(400, 'The upload was interrupted.')));
    request.on('error', () => fail(new HttpError(400, 'The upload could not be read.')));
    request.pipe(parser);
  });
}

async function normalizeIcon(input: Buffer): Promise<Buffer> {
  if (!input.byteLength) throw new HttpError(400, 'The icon file is empty.');
  try {
    const source = sharp(input, { animated: false, density: 96, limitInputPixels: 16_000_000 });
    const metadata = await source.metadata();
    if (!metadata.format || !['png', 'jpeg', 'webp', 'svg'].includes(metadata.format)) {
      throw new HttpError(415, 'Icon content must be a PNG, JPG, WebP, or SVG image.');
    }
    const output = await sharp(input, { animated: false, density: 96, limitInputPixels: 16_000_000 })
      .rotate()
      .resize(256, 256, { fit: 'inside', withoutEnlargement: true })
      .png({ compressionLevel: 9 })
      .toBuffer();
    if (output.byteLength > MAX_ICON_BYTES) throw new HttpError(413, 'The normalized icon is too large.');
    return output;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(415, 'The icon is invalid or damaged. Choose another image.');
  }
}

function optionalText(fields: Record<string, string>, name: string, maximum: number): string | undefined {
  const value = fields[name];
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed.length > maximum) throw new HttpError(400, `${name} must be no longer than ${maximum} characters.`);
  return trimmed;
}

function channelUrl(value: string | undefined, required: boolean): string | undefined {
  if (!value) {
    if (required) throw new HttpError(400, 'Stream URL is required.');
    return undefined;
  }
  if (value.length > 2048) throw new HttpError(400, 'Stream URL is too long.');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new HttpError(400, 'Enter a valid HTTP(S) stream URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new HttpError(400, 'Stream URL must use HTTP(S) without embedded credentials.');
  }
  return url.href;
}

function channelFormat(value: string | undefined): StreamFormat | undefined {
  if (!value) return undefined;
  if (value !== 'HLS' && value !== 'MPEG-TS' && value !== 'Video') throw new HttpError(400, 'Invalid stream format.');
  return value;
}

function channelId(pathname: string): string {
  const match = pathname.match(/^\/api\/admin\/channels\/([^/]+)$/);
  if (!match) throw new HttpError(404, 'Admin route not found.');
  let id: string;
  try {
    id = decodeURIComponent(match[1]);
  } catch {
    throw new HttpError(400, 'Invalid channel ID.');
  }
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new HttpError(400, 'Invalid channel ID.');
  return id;
}

async function removeIconBestEffort(path: string | null): Promise<void> {
  if (!path) return;
  try {
    await deleteIcon(path);
  } catch {
    // The channel no longer references the object, so it cannot be served publicly.
  }
}

export async function handleAdminRequest(
  request: IncomingMessage,
  response: ServerResponse,
  options: AdminOptions,
): Promise<boolean> {
  const pathname = new URL(request.url ?? '/', 'http://worldstream.local').pathname;
  if (!pathname.startsWith('/api/admin/')) return false;
  assertSameOrigin(request);
  const user = await requireAdmin(request, response);
  if (!user) return true;
  const method = request.method ?? 'GET';

  if (pathname === '/api/admin/channels' && method === 'GET') {
    sendJson(response, { channels: options.channels.map(publicChannel) });
    return true;
  }

  if (pathname === '/api/admin/channels' && method === 'POST') {
    const { fields, icon } = await parseForm(request);
    const name = optionalText(fields, 'name', 120);
    if (!name) throw new HttpError(400, 'Channel name is required.');
    const url = channelUrl(optionalText(fields, 'url', 2048), true)!;
    const id = `channel-${randomUUID()}`;
    const format = channelFormat(fields.format) ?? detectStreamFormat(new URL(url));
    const png = icon ? await normalizeIcon(icon) : null;
    const iconPath = png ? `${id}/icon-${randomUUID()}.png` : null;
    if (png && iconPath) {
      await uploadIcon(iconPath, png);
    }
    let saved: ServerChannel;
    try {
      const input: ChannelFields = {
        id,
        name,
        url,
        category: optionalText(fields, 'category', 60) ?? '',
        country: optionalText(fields, 'country', 60) ?? '',
        format,
      };
      saved = await insertChannel(input, iconPath, user.id);
    } catch (error) {
      await removeIconBestEffort(iconPath);
      throw error;
    }
    options.channels.push(saved);
    options.onChannelsChanged();
    sendJson(response, { channel: publicChannel(saved) }, 201);
    return true;
  }

  const id = channelId(pathname);
  const index = options.channels.findIndex((channel) => channel.id === id);
  if (index < 0) {
    sendError(response, 404, 'Channel not found.');
    return true;
  }
  const existing = options.channels[index];

  if (method === 'PATCH') {
    const { fields, icon } = await parseForm(request);
    const name = optionalText(fields, 'name', 120);
    if (name !== undefined && !name) throw new HttpError(400, 'Channel name cannot be empty.');
    const url = channelUrl(optionalText(fields, 'url', 2048), false);
    const format = fields.format ? channelFormat(fields.format) : url ? detectStreamFormat(new URL(url)) : undefined;
    const png = icon ? await normalizeIcon(icon) : null;
    const newIconPath = png ? `${id}/icon-${randomUUID()}.png` : undefined;
    if (png && newIconPath) await uploadIcon(newIconPath, png);
    let saved: ServerChannel;
    try {
      saved = await updateChannel(id, { name, url, category: optionalText(fields, 'category', 60), country: optionalText(fields, 'country', 60), format }, newIconPath);
    } catch (error) {
      if (newIconPath) await removeIconBestEffort(newIconPath);
      throw error;
    }
    options.channels[index] = saved;
    options.onChannelsChanged();
    if (newIconPath && existing.iconPath !== saved.iconPath) await removeIconBestEffort(existing.iconPath);
    sendJson(response, { channel: publicChannel(saved) });
    return true;
  }

  if (method === 'DELETE') {
    await deleteChannel(id);
    options.channels.splice(index, 1);
    options.onChannelsChanged();
    await removeIconBestEffort(existing.iconPath);
    sendJson(response, { ok: true });
    return true;
  }

  sendError(response, 404, 'Admin route not found.');
  return true;
}
