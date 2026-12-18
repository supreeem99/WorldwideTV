import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import ws from 'ws';
import type { WebSocketLikeConstructor } from '@supabase/realtime-js';
import { detectStreamFormat, type ChannelFields, type ServerChannel, type StreamFormat } from './types';

const CHANNEL_COLUMNS = 'id,name,url,category,country,format,icon_path,created_at,updated_at';
const ICON_BUCKET = 'channel-icons';
let serviceClient: SupabaseClient | null = null;

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required server environment variable: ${name}.`);
  return value;
}

export function supabaseUrl(): string {
  return requiredEnv('SUPABASE_URL').replace(/\/$/, '');
}

export function supabasePublishableKey(): string {
  return requiredEnv('SUPABASE_PUBLISHABLE_KEY');
}

function service(): SupabaseClient {
  if (!serviceClient) {
    serviceClient = createClient(supabaseUrl(), requiredEnv('SUPABASE_SERVICE_ROLE_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      realtime: { transport: ws as unknown as WebSocketLikeConstructor },
    });
  }
  return serviceClient;
}

function operationError(operation: string, error: { code?: string; message?: string } | null): never {
  const code = error?.code?.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 60) || 'Supabase_error';
  throw new Error(`${operation} failed (${code}).`);
}

function mapChannel(row: unknown): ServerChannel {
  if (!row || typeof row !== 'object') throw new Error('Supabase returned an invalid channel row.');
  const value = row as Record<string, unknown>;
  if (typeof value.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value.id)) {
    throw new Error('Supabase returned a channel with an invalid ID.');
  }
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 120) {
    throw new Error(`Channel ${value.id} has an invalid name.`);
  }
  if (typeof value.url !== 'string') throw new Error(`Channel ${value.id} has no valid stream URL.`);
  let url: URL;
  try {
    url = new URL(value.url);
  } catch {
    throw new Error(`Channel ${value.id} has an invalid stream URL.`);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error(`Channel ${value.id} has an unsupported stream URL.`);
  }
  const format = value.format ?? detectStreamFormat(url);
  if (format !== 'HLS' && format !== 'MPEG-TS' && format !== 'Video') {
    throw new Error(`Channel ${value.id} has an invalid format.`);
  }
  const iconPath = value.icon_path;
  if (iconPath !== null && typeof iconPath !== 'string') throw new Error(`Channel ${value.id} has an invalid icon path.`);
  if (typeof iconPath === 'string' && (!iconPath.startsWith(`${value.id}/`) || !iconPath.endsWith('.png'))) {
    throw new Error(`Channel ${value.id} has an invalid icon path.`);
  }
  if (typeof value.created_at !== 'string' || typeof value.updated_at !== 'string') {
    throw new Error(`Channel ${value.id} has invalid timestamps.`);
  }
  return {
    id: value.id,
    name: value.name.trim(),
    url: url.href,
    category: typeof value.category === 'string' ? value.category.slice(0, 60) : '',
    country: typeof value.country === 'string' ? value.country.slice(0, 60) : '',
    format: format as StreamFormat,
    iconPath: typeof iconPath === 'string' ? iconPath : null,
    createdAt: value.created_at,
    updatedAt: value.updated_at,
  };
}

export async function loadChannels(): Promise<ServerChannel[]> {
  const { data, error } = await service().from('channels').select(CHANNEL_COLUMNS)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true });
  if (error) operationError('Channel load', error);
  if (!Array.isArray(data)) throw new Error('Channel load returned invalid data.');
  return data.map(mapChannel);
}

export async function insertChannel(fields: ChannelFields, iconPath: string | null, userId: string): Promise<ServerChannel> {
  const { data, error } = await service().from('channels').insert({
    id: fields.id,
    name: fields.name,
    url: fields.url,
    category: fields.category,
    country: fields.country,
    format: fields.format,
    icon_path: iconPath,
    created_by: userId,
  }).select(CHANNEL_COLUMNS).single();
  if (error) operationError('Channel insert', error);
  return mapChannel(data);
}

export async function updateChannel(
  id: string,
  fields: Partial<Omit<ChannelFields, 'id'>>,
  iconPath: string | null | undefined,
): Promise<ServerChannel> {
  const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (fields.name !== undefined) update.name = fields.name;
  if (fields.url !== undefined) update.url = fields.url;
  if (fields.category !== undefined) update.category = fields.category;
  if (fields.country !== undefined) update.country = fields.country;
  if (fields.format !== undefined) update.format = fields.format;
  if (iconPath !== undefined) update.icon_path = iconPath;
  const { data, error } = await service().from('channels').update(update).eq('id', id).select(CHANNEL_COLUMNS).single();
  if (error) operationError('Channel update', error);
  return mapChannel(data);
}

export async function deleteChannel(id: string): Promise<void> {
  const { error } = await service().from('channels').delete().eq('id', id);
  if (error) operationError('Channel delete', error);
}

export async function getAllowedAdminEmail(): Promise<string | null> {
  const { data, error } = await service().from('app_settings').select('value').eq('key', 'admin_email').maybeSingle();
  if (error) operationError('Signup policy lookup', error);
  if (typeof data?.value !== 'string') return null;
  const email = data.value.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

export async function getUserRole(userId: string): Promise<'admin' | 'viewer'> {
  const { data, error } = await service().from('app_users').select('role').eq('id', userId).maybeSingle();
  if (error) operationError('Role lookup', error);
  return data?.role === 'admin' ? 'admin' : 'viewer';
}

export async function uploadIcon(path: string, png: Buffer): Promise<void> {
  const { error } = await service().storage.from(ICON_BUCKET).upload(path, png, {
    contentType: 'image/png',
    upsert: false,
  });
  if (error) operationError('Icon upload', error);
}

export async function deleteIcon(path: string): Promise<void> {
  const { error } = await service().storage.from(ICON_BUCKET).remove([path]);
  if (error) operationError('Icon delete', error);
}

export async function downloadIcon(path: string): Promise<Buffer> {
  const { data, error } = await service().storage.from(ICON_BUCKET).download(path);
  if (error) operationError('Icon download', error);
  return Buffer.from(await data.arrayBuffer());
}
