# Hosting the app on Cloudflare

Straye's app is static files: `bun run build` writes `dist/` (index.html, Vite's hashed `assets/`, and everything in
`public/`). Everything dynamic is Convex. This folder serves `dist/` from Cloudflare with
[Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/), where requests answered from the
assets are free and run no code.

| File | What it does |
|---|---|
| `wrangler.jsonc` | Serves `../../dist`. A path that isn't a file gets index.html (`not_found_handling: "single-page-application"`), so the router in the browser handles it. Only `/f/*` runs the Worker first (`run_worker_first`). |
| `share-preview.ts` | The Worker, for share links only. Serves index.html with the shared file's Open Graph tags (name, team, thumbnail) written into its head, so a link pasted into chat unfurls with the file. It asks Convex's public `sharing.preview` query, which answers only for files shared with anyone who has the link, and caches the answer for a minute. Anything else (a private file, a bad slug, Convex not answering) gets the plain index.html. |
| `../../public/_headers` | Copied into `dist/`. `X-Robots-Tag: noindex, nofollow` on everything (Straye is an internal tool), and `Cache-Control: public, max-age=31536000, immutable` on `/assets/*` (Vite hashes those names). index.html revalidates on every load, Cloudflare's default. |

## First deploy

1. A Cloudflare account, and `bunx wrangler login` (or `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`).
2. In `wrangler.jsonc`, set `vars.CONVEX_URL` to the production deployment's `https://<prod>.convex.cloud`, and add the
   domain: `"routes": [{ "pattern": "app.straye.dev", "custom_domain": true }]`.
3. Convex env (`bunx convex env set NAME value --prod`): `SITE_URL=https://app.straye.dev`,
   `PASSKEY_RP_ID=straye.dev`, and the rest from ENV.md. Give the deployment its custom domain `api.straye.dev`
   (Convex dashboard, Settings, Custom domains) so `CONVEX_SITE_URL` and the OAuth issuer read `https://api.straye.dev`.
4. Build with the production URLs (Vite bakes them in) and deploy:

   ```bash
   bunx convex deploy -y
   VITE_CONVEX_URL=https://<prod>.convex.cloud VITE_CONVEX_SITE_URL=https://api.straye.dev bun run deploy
   ```

   `bun run deploy` is `vite build && wrangler deploy -c deploy/cloudflare/wrangler.jsonc`.

`bun run deploy:staging` deploys the `staging` environment (`straye-app-staging`, its own `CONVEX_URL`) from a
`vite build --mode staging`, which reads `.env.staging` for the staging `VITE_` values. Add the staging app's origin
to the deployment it uses with `EXTRA_TRUSTED_ORIGINS`.

## Locally

```bash
bun run build
bunx wrangler dev -c deploy/cloudflare/wrangler.jsonc --port 5177 --var CONVEX_URL:http://127.0.0.1:3210
curl -s http://localhost:5177/f/<slug> | grep og:
```

`bun run test` covers `share-preview.ts` with a fake asset binding (`share-preview.test.ts`).

## Other static hosts

Nothing here is Cloudflare specific except the share previews: any host that serves `dist/` with index.html as the
fallback for unknown paths runs the app. Without the `/f/*` function, share links still open; they just unfurl as
"Straye".
