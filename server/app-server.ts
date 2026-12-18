import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Connect, Plugin } from 'vite';
import { handleAdminRequest } from './admin-server';
import { handleAuthRequest } from './auth-server';
import { HttpError, sendError } from './http-utils';
import { handleIconRequest } from './icon-server';
import { createStreamHandler } from './stream-server';
import { loadChannels } from './supabase-store';

export async function registerMiddleware(middlewares: Connect.Server): Promise<void> {
  const channels = await loadChannels();
  const stream = createStreamHandler({
    channels,
    allowedHostsValue: process.env.STREAM_PROXY_ALLOWED_HOSTS,
    clientSecret: process.env.CLIENT_SECRET,
  });

  middlewares.use((request: IncomingMessage, response: ServerResponse, next: () => void) => {
    void (async () => {
      response.setHeader('Referrer-Policy', 'no-referrer');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      if (await handleAuthRequest(request, response)) return;
      if (await handleAdminRequest(request, response, {
        channels,
        onChannelsChanged: stream.refreshAllowedHosts,
      })) return;
      if (await handleIconRequest(request, response, channels)) return;
      if (stream.handleRequest(request, response)) return;
      next();
    })().catch((error: unknown) => {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      if (error instanceof HttpError) {
        sendError(response, error.status, error.message);
        return;
      }
      const detail = error instanceof Error ? error.message.replace(/https?:\/\/\S+/gi, '[hidden]').slice(0, 300) : 'Unknown error';
      console.error(`WorldStream request failed: ${detail}`);
      sendError(response, 500, 'The request could not be completed. Please try again.');
    });
  });
}

export function unifiedServerPlugin(): Plugin {
  return {
    name: 'worldstream-unified-server',
    async configureServer(server) {
      await registerMiddleware(server.middlewares);
    },
    async configurePreviewServer(server) {
      await registerMiddleware(server.middlewares);
    },
  };
}
