import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { unifiedServerPlugin } from './server/app-server';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_ENV_KEYS = [
  'SUPABASE_URL',
  'SUPABASE_PUBLISHABLE_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'STREAM_PROXY_ALLOWED_HOSTS',
  'CLIENT_SECRET',
  'COOKIE_SECURE',
  'PUBLIC_HOST',
  'RENDER_EXTERNAL_HOSTNAME',
];

export default defineConfig(({ mode }) => {
  const loaded = loadEnv(mode, process.cwd(), '');
  for (const key of SERVER_ENV_KEYS) {
    if (!process.env[key] && loaded[key]) process.env[key] = loaded[key];
  }
  const publicHost = (process.env.PUBLIC_HOST?.trim() || process.env.RENDER_EXTERNAL_HOSTNAME?.trim() || '').toLowerCase();
  const allowedHosts = ['.e2b.app', ...(publicHost ? [publicHost] : [])];

  return {
    plugins: [react(), tailwindcss(), viteSingleFile(), unifiedServerPlugin()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, 'src'),
      },
    },
    server: {
      allowedHosts,
      fs: {
        strict: true,
        deny: ['.env', '.env.*', '**/channels.json', '**/*.zip'],
      },
    },
    preview: {
      allowedHosts,
    },
  };
});
