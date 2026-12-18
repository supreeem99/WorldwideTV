export type StreamFormat = 'HLS' | 'MPEG-TS' | 'Video';

export type ServerChannel = {
  id: string;
  name: string;
  url: string;
  category: string;
  country: string;
  format: StreamFormat;
  iconPath: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ChannelFields = {
  id: string;
  name: string;
  url: string;
  category: string;
  country: string;
  format: StreamFormat;
};

export function detectStreamFormat(value: URL): StreamFormat {
  const pathname = value.pathname.toLowerCase();
  if (pathname.endsWith('.m3u8') || /(?:^|[?&])(?:format|output)=m3u8(?:&|$)/i.test(value.search)) return 'HLS';
  if (/\.(mp4|webm|ogg)$/i.test(pathname)) return 'Video';
  return 'MPEG-TS';
}

export function publicChannel(channel: ServerChannel) {
  return {
    id: channel.id,
    name: channel.name,
    category: channel.category,
    country: channel.country,
    format: channel.format,
    iconUrl: channel.iconPath
      ? `/api/icons/${encodeURIComponent(channel.id)}?v=${encodeURIComponent(channel.updatedAt)}`
      : null,
  };
}
