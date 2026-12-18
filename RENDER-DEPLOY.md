# Publish WorldStream TV permanently with Render

This guide creates a permanent `https://….onrender.com` website using the included `render.yaml`. The website uses the **existing WorldStream TV Supabase project**, so its 200 channels, private icons, and Admin email restriction remain in place. Do not import the channel registry again.

## What you need

- A Render account at [render.com](https://render.com/).
- A GitHub, GitLab, or Bitbucket account and a repository for this app. A **private repository is recommended**.
- Access to the existing Supabase project dashboard so you can copy its API values directly into Render.

Do not paste passwords, API keys, or other secrets into this chat. Enter them only in the Render dashboard. Render prompts for `sync: false` values during the initial Blueprint creation and can generate `CLIENT_SECRET` automatically ([Render Blueprint documentation](https://render.com/docs/blueprint-spec)).

## 1. Put the clean app in a Git repository

1. Download and extract the clean `WorldStream-TV-unified.zip`.
2. Create a new repository named `worldstream-tv` with your Git provider.
3. Upload the **extracted files** to the repository root, including `render.yaml`, `package.json`, `package-lock.json`, `.nvmrc`, `.gitignore`, and `.env.example`.
4. Commit the files to the `main` branch.

Never upload `.env`, `node_modules`, `dist`, ZIP files, `channels.json`, private channel registries, or original stream lists. The included `.gitignore` excludes these local files. The clean ZIP already excludes them.

## 2. Create the Render Blueprint

1. Sign in to Render and choose **New → Blueprint**.
2. Connect your Git provider if requested, then select the `worldstream-tv` repository and its `main` branch.
3. Render should detect `render.yaml` and show one Node web service named `worldstream-tv`.
4. When Render prompts for environment values, enter these directly from **Supabase Project Settings → API / API Keys**:

   | Render variable | Where to copy it in Supabase |
   |---|---|
   | `SUPABASE_URL` | Project URL, normally `https://your-project-ref.supabase.co` |
   | `SUPABASE_PUBLISHABLE_KEY` | Publishable API key |
   | `SUPABASE_SERVICE_ROLE_KEY` | Service-role **secret** key—not the publishable key |

   `CLIENT_SECRET` is generated automatically by Render. `PUBLIC_HOST` is automatically mapped from Render’s `RENDER_EXTERNAL_HOSTNAME`; you do not need to guess the permanent hostname. `PORT`, `COOKIE_SECURE`, and the Node version are already configured.
5. Review the plan and choose **Apply/Approve** to deploy.

The included Blueprint selects Render’s **free** plan to avoid unexpected charges. Free web services spin down after 15 minutes without traffic and can take about a minute to wake. Free plans also have monthly instance-hour and outbound-traffic limitations. For an always-on public TV website, upgrade the web service to a paid instance; paid instances do not spin down ([Render free-plan limitations](https://render.com/docs/free)).

The build command is:

```bash
npm ci --include=dev && npm run build && npm prune --omit=dev
```

The start command is `npm start`. A successful log ends with `WorldStream TV production server listening on 0.0.0.0:10000`.

## 3. Add the permanent URL to Supabase Auth

1. Copy the new permanent website origin, for example `https://worldstream-tv.onrender.com` (your actual hostname may differ).
2. In Supabase, open **Authentication → URL Configuration** (the exact dashboard label can vary).
3. Set **Site URL** to that HTTPS origin.
4. Add the origin to **Redirect URLs**. If your dashboard requires a pattern, also add `https://your-actual-host.onrender.com/**`.
5. Keep the Email provider enabled. The current project uses automatic email confirmation for immediate password signup; if you disable automatic confirmation, configure SMTP and the confirmation email flow first.

The app makes Auth requests from its Node server, but correct Site URL and redirect settings are still required for email links and other Auth flows.

## 4. Verify before sharing

1. Open the permanent HTTPS URL. Confirm that all **200 channels** appear and that a logged-out visitor does **not** see **Add channel**.
2. If your Admin account does not exist yet, select **Sign up** and register **d.karaj222@gmail.com** with your own password. Do this before sending the link to anyone.
3. Confirm that the account banner says **Admin mode**. Test login, logout, and a temporary channel/icon add followed by deletion.
4. Log out and confirm that public watching still works.
5. Confirm that another email cannot register. The restriction is enforced both by the app and the Supabase Auth trigger.

Only after these checks, share the permanent website URL. Do not share the Git repository, clean ZIP, `.env`, or Supabase secret keys with viewers.

## Updates and custom domains

- Push approved changes to the linked Git branch; Render can build and deploy them automatically.
- Manage secrets in **Render → Service → Environment**. Use **Save, rebuild, and deploy** when changing values.
- If you add a custom domain, set `PUBLIC_HOST` to that exact hostname (without `https://` or a path), update `render.yaml` so a later Blueprint sync does not overwrite it, update Supabase Auth URLs, and redeploy.
- Render’s filesystem is ephemeral. This app is designed for that: channels, accounts, and private icons are stored in Supabase, not on Render’s local disk.

## Troubleshooting

- **Build fails:** open the Render deploy log. Confirm Node `20.20.2`, the exact build command above, and that `package-lock.json` is in the repository root.
- **403 `Invalid host header`:** `PUBLIC_HOST` must exactly match the permanent hostname, without `https://`, a port, or a path. For a manually created Render web service, copy Render’s `RENDER_EXTERNAL_HOSTNAME` value into `PUBLIC_HOST` and redeploy.
- **Server will not start:** verify all three Supabase variables and `CLIENT_SECRET` in Render Environment, then redeploy. Check that the values belong to the WorldStream TV project.
- **Auth links fail:** recheck Supabase Site URL and Redirect URLs against the permanent HTTPS origin.
- **The channel count is not 200:** confirm that Render is using the existing WorldStream TV Supabase project. Do not overwrite the lineup with an old registry.
- **Playback fails:** check the Render logs and whether the original stream is online. The host must allow outbound HTTP/HTTPS. Also review the host’s bandwidth limits; television streaming can use substantial outbound traffic.
- **The free site is slow after inactivity:** this is expected free-plan sleep behavior. The first request wakes it; use a paid instance for always-on sharing.

## Local production verification

With the server-only `.env` present locally:

```bash
npm ci --include=dev
npm run typecheck
npm test
npm run test:production
npm audit
npm start
```

`npm run test:production` rebuilds the frontend, starts an isolated production server, and checks the built page, 200-channel public bootstrap, private-path blocking, Host validation, Secure cookies, and bounded playback. It does not create accounts. Do not run the optional live account-creation tests after a real Admin account exists.
