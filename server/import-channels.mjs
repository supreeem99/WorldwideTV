import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import ws from 'ws';

const inputPath = process.argv[2];
if (!inputPath) {
  console.error('Usage: npm run import:channels -- /secure/path/channels.json');
  process.exit(1);
}
for (const name of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) {
  if (!process.env[name]) {
    console.error(`Missing required environment variable: ${name}`);
    process.exit(1);
  }
}

let rows;
try {
  rows = JSON.parse(await readFile(path.resolve(inputPath), 'utf8'));
} catch {
  console.error('The import file could not be read as JSON.');
  process.exit(1);
}
if (!Array.isArray(rows) || rows.length > 5000) {
  console.error('The import file must contain an array of at most 5,000 channels.');
  process.exit(1);
}

const ids = new Set();
const channels = rows.map((row, index) => {
  const label = `Entry ${index + 1}`;
  if (!row || typeof row !== 'object') throw new Error(`${label} is not an object.`);
  if (typeof row.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(row.id) || ids.has(row.id)) {
    throw new Error(`${label} has a missing, invalid, or duplicate ID.`);
  }
  ids.add(row.id);
  if (typeof row.name !== 'string' || !row.name.trim() || row.name.length > 120) throw new Error(`${label} has an invalid name.`);
  let url;
  try {
    url = new URL(row.url);
  } catch {
    throw new Error(`${label} has an invalid URL.`);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error(`${label} has an unsupported URL.`);
  const format = row.format ?? 'MPEG-TS';
  if (!['HLS', 'MPEG-TS', 'Video'].includes(format)) throw new Error(`${label} has an invalid format.`);
  return {
    id: row.id,
    name: row.name.trim(),
    url: url.href,
    category: typeof row.category === 'string' ? row.category.trim().slice(0, 60) : '',
    country: typeof row.country === 'string' ? row.country.trim().slice(0, 60) : '',
    format,
    icon_path: null,
    created_by: null,
  };
});

const client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
  realtime: { transport: ws },
});
try {
  for (let index = 0; index < channels.length; index += 50) {
    const { error } = await client.from('channels').upsert(channels.slice(index, index + 50), { onConflict: 'id' });
    if (error) {
      console.error(`Import failed in batch ${Math.floor(index / 50) + 1} (${error.code ?? 'Supabase error'}).`);
      process.exit(1);
    }
  }
  const { count, error } = await client.from('channels').select('id', { count: 'exact', head: true });
  if (error) throw error;
  console.log(`Imported ${channels.length} channels. The database now contains ${count ?? 0} channels. No stream URLs were printed.`);
} catch (error) {
  console.error(`Import verification failed (${error?.code ?? 'Supabase error'}).`);
  process.exit(1);
}
