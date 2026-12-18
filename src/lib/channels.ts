export type StreamFormat = 'HLS' | 'MPEG-TS' | 'Video';

export type ClientChannel = {
  id: string;
  name: string;
  category: string;
  country: string;
  format: StreamFormat;
  iconUrl: string | null;
};

export type ClientBootstrap = {
  channels: ClientChannel[];
  transcoderAvailable: boolean;
};

export function clientPlaybackUrl(channelId: string, compatibility = false): string {
  const id = encodeURIComponent(channelId);
  return `/api/client/play?id=${id}${compatibility ? '&mode=compat' : ''}`;
}

export function parseClientChannel(value: unknown): ClientChannel {
  if (!value || typeof value !== 'object') throw new Error('The server returned an invalid channel.');
  const entry = value as Record<string, unknown>;
  if (typeof entry.id !== 'string' || typeof entry.name !== 'string') throw new Error('The server returned an invalid channel.');
  const format = entry.format === 'HLS' || entry.format === 'Video' ? entry.format : 'MPEG-TS';
  const iconUrl = typeof entry.iconUrl === 'string' && entry.iconUrl.startsWith('/api/icons/') ? entry.iconUrl : null;
  return {
    id: entry.id,
    name: entry.name,
    category: typeof entry.category === 'string' ? entry.category : '',
    country: typeof entry.country === 'string' ? entry.country : '',
    format,
    iconUrl,
  };
}

export async function fetchClientBootstrap(signal?: AbortSignal): Promise<ClientBootstrap> {
  const response = await fetch('/api/client/bootstrap', {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    credentials: 'same-origin',
    signal,
  });
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('The channel server is unavailable. Start the included Node server and try again.');
  }
  const data: unknown = await response.json();
  if (!data || typeof data !== 'object' || !('channels' in data) || !Array.isArray(data.channels)) {
    throw new Error('The server returned an invalid channel lineup.');
  }
  return {
    channels: data.channels.map(parseClientChannel),
    transcoderAvailable: 'transcoderAvailable' in data && data.transcoderAvailable === true,
  };
}
