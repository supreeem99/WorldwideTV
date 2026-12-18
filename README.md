# WorldStream TV — Unified Website

One React + Node website for public watching and private Admin channel management. It uses Supabase for Auth, Postgres, and private icon storage while keeping all Supabase credentials and original stream URLs off the browser.

## Included features

- Public channel list and playback—no viewer account required.
- Email signup, password login, logout, session refresh, and HTTP-only cookies.
- Signup is restricted to **one configured Admin email**. Every other email is rejected by both the app and a database trigger, including direct Supabase signup attempts.
- Server-verified Admin role checks for every management endpoint.
- Admin channel list, add, edit, delete, category, country, and format controls.
- PNG, JPG, WebP, and SVG icon uploads up to 2 MB. Images are validated, resized, converted to PNG, stored in a **private** Supabase bucket, and served same-origin.
- Existing stream URLs are never returned to the browser. Leaving URL blank during an edit preserves the current private URL.
- MPEG-TS, HLS, and direct-video playback through same-origin server routes.
- Encrypted, expiring HLS resource tokens and optional H.264/AAC compatibility conversion.
- No browser localStorage API usage and no direct browser-to-Supabase requests.

## Important Admin signup restriction

Registration is limited to the email stored in the private `app_settings` table under `admin_email`. The app checks this address before signup, and the Auth database trigger independently rejects every other address. This prevents attackers from bypassing the website and registering directly through Supabase.

The current connected project is restricted to the owner’s configured email and has no accounts yet, so the authorized Admin signup is still available. Public watching remains open. A fresh project securely rejects all signups until its Admin email is configured.

## Run in this configured workspace

Requirements: Node.js 20.19+ or 22.12+.

```bash
npm install
npm run dev -- --host 0.0.0.0 --port 5175
```

The included local `.env` is intentionally **not** included in the deployment ZIP. Do not commit or distribute it.

## Set up a new Supabase project

1. Create a Supabase project.
2. In the Supabase SQL editor, run both migrations in order:
   - `supabase/migrations/20261218190000_create_worldstream_tv.sql`
   - `supabase/migrations/20261218210000_restrict_admin_signup.sql`
3. Configure the **only email allowed to register** (replace the example address):

   ```sql
   insert into public.app_settings (key, value, updated_at)
   values ('admin_email', 'you@example.com', now())
   on conflict (key) do update set value = excluded.value, updated_at = now();
   ```

4. In Authentication → Providers, enable **Email**. For immediate password signup without an email step, disable **Confirm email**. Alternatively, configure SMTP and keep email confirmation enabled; the app displays a confirmation message when required.
5. Set the Auth Site URL and allowed redirect URLs to the website’s real HTTP(S) origin.
6. Copy `.env.example` to `.env` and fill in:

   ```bash
   SUPABASE_URL=https://your-project-ref.supabase.co
   SUPABASE_PUBLISHABLE_KEY=your-publishable-key
   SUPABASE_SERVICE_ROLE_KEY=your-server-only-service-role-key
   CLIENT_SECRET=replace-with-a-long-random-secret
   STREAM_PROXY_ALLOWED_HOSTS=
   COOKIE_SECURE=false
   ```

   `SUPABASE_SERVICE_ROLE_KEY` is highly privileged. Keep it only on the server, never give it a `VITE_` prefix, and never include it in browser code or a client ZIP. This architecture does not send either Supabase key to the browser.

7. Install and start:

   ```bash
   npm install
   npm run dev -- --host 0.0.0.0 --port 5175
   ```

8. Sign up using the exact configured Admin email and your own password. Verify that the account banner says **Admin mode**. Every other email will be rejected.

## Optional channel import

The ZIP does not contain a private channel registry. To import an owner-held JSON file:

```bash
npm run import:channels -- /secure/path/channels.json
```

The file must be an array with unique IDs and HTTP(S) URLs:

```json
[
  {
    "id": "news-1",
    "name": "News Channel 1",
    "url": "https://example.com/live/news.m3u8",
    "category": "News",
    "country": "USA",
    "format": "HLS"
  }
]
```

`format` can be `HLS`, `MPEG-TS`, or `Video`. The importer upserts by ID in batches and prints counts only—not stream URLs. Back up the database before reimporting over existing IDs.

## Use Admin

1. Log in with the Admin account.
2. Select **Add channel**.
3. Enter the channel name and stream URL. Format is auto-detected unless you choose one explicitly.
4. Optionally choose an icon image. You can also edit a channel later just to add or replace its icon.
5. Save. The shared Supabase lineup updates immediately for viewers.
6. Use the pencil to edit or the trash icon to delete. Existing stream URLs are not populated into the edit form.

Public visitors can watch without logging in. Registration is restricted to the configured Admin email; the website does not create public viewer accounts.

## Privacy and security model

- Postgres RLS is enabled and direct `anon`/`authenticated` table privileges are revoked. Only the server’s service-role client reads private rows.
- An Auth trigger allows signup only for the private `app_settings.admin_email` value and assigns that account the Admin role. Direct signup attempts with every other email fail at the database level.
- Public bootstrap responses contain only `id`, `name`, `category`, `country`, `format`, and a same-origin `iconUrl`.
- Original URLs stay in server memory/Supabase and are used only by playback and transcoding routes.
- Playback uses `/api/client/play?id=...`; there is no generic `?url=` proxy.
- HLS playlists, segments, keys, and maps use AES-256-GCM encrypted tokens that expire after six hours.
- Auth access/refresh tokens are stored only in HTTP-only SameSite cookies. Browser JavaScript receives only account ID, email, and role.
- Admin mutations require a verified Admin session, same-origin request headers, and server-side validation.
- SVG and other image uploads are rasterized to PNG before storage; icon files are not served as active SVG documents.
- Direct requests for server files, `.env`, registries, ZIPs, package metadata, Vite config, and `/@fs/` paths are blocked.

## Production build and deployment

```bash
npm ci --include=dev
npm run typecheck
npm test
npm run build
npm start
```

`npm start` launches the standalone Node production server on `0.0.0.0:${PORT:-5175}` after loading the built `dist` directory. It serves only the built page and approved public images, enforces the configured hostname, and retains the same Auth, Admin, playback, icon, and private-path middleware as development.

**Static-only hosting is not supported.** The website needs its persistent Node server for Auth, Supabase access, playback, icon delivery, and conversion. `npm run preview` remains available for local Vite preview testing; use `npm start` for deployment.

For a permanent Render website, follow **[RENDER-DEPLOY.md](RENDER-DEPLOY.md)**. The included `render.yaml` validates against Render’s Blueprint schema, uses the existing Supabase project, generates `CLIENT_SECRET`, and maps Render’s automatic `RENDER_EXTERNAL_HOSTNAME` to `PUBLIC_HOST`.

For another public Node host:

- Use HTTPS and a reverse proxy that forwards the real host and protocol.
- Set `PUBLIC_HOST` to the exact public hostname (without `https://` or a path). Render supplies `RENDER_EXTERNAL_HOSTNAME` automatically; a nonempty `PUBLIC_HOST` takes precedence.
- Set `COOKIE_SECURE=true` if the proxy does not forward `X-Forwarded-Proto: https`.
- Keep `.env` and the service-role key on the server with restrictive file permissions; never commit them to the Git repository.
- Set Supabase Auth Site URL and redirect allowlists to the public origin.
- Add rate limiting/monitoring at the deployment proxy and keep Node/dependencies updated.
- If HLS playlists reference additional CDN hosts, add them to `STREAM_PROXY_ALLOWED_HOSTS` as a comma-separated list.
- Restart the Node server after external database edits or environment changes. Admin changes made through the website update the running server immediately.

## Checks

Local checks do not create Supabase users:

```bash
npm run typecheck
npm test
npm run test:production
npm audit
```

`npm run test:production` rebuilds and starts an isolated production server. With the local server `.env` present, it verifies the 200-channel bootstrap, private paths, Host validation, Secure cookies, and bounded playback without creating accounts.

Optional live integration tests temporarily create the configured Admin account, verify that unauthorized website and direct-Supabase signups are rejected, exercise channel/icon management, and remove the test data. **They require an empty user table and must not be run after a real account exists.** The authorized email configuration remains in place after cleanup.

```bash
RUN_SUPABASE_INTEGRATION=1 npm run test:live
npx playwright install chromium
RUN_SUPABASE_INTEGRATION=1 npm run test:ui
```

Set `APP_ORIGIN` if the server is not at `http://127.0.0.1:5175`. Browser screenshots are written to the system temporary directory unless `UI_ARTIFACTS_DIR` is set.
