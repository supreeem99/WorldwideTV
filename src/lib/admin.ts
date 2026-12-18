import { parseClientChannel, type ClientChannel } from './channels';

async function errorMessage(response: Response): Promise<string> {
  const text = await response.text();
  return text.slice(0, 300) || 'The Admin request could not be completed.';
}

export async function saveAdminChannel(form: FormData, channel?: ClientChannel): Promise<ClientChannel> {
  const response = await fetch(channel ? `/api/admin/channels/${encodeURIComponent(channel.id)}` : '/api/admin/channels', {
    method: channel ? 'PATCH' : 'POST',
    credentials: 'same-origin',
    body: form,
  });
  if (!response.ok) throw new Error(await errorMessage(response));
  const data = await response.json() as { channel?: unknown };
  return parseClientChannel(data.channel);
}

export async function deleteAdminChannel(channel: ClientChannel): Promise<void> {
  const response = await fetch(`/api/admin/channels/${encodeURIComponent(channel.id)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
  });
  if (!response.ok) throw new Error(await errorMessage(response));
}
