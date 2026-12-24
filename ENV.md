# Environment

## Deployments

| | Convex | App |
|---|---|---|
| Dev | your dev deployment (`bunx convex dev`) | `bun run dev` on http://localhost:5174 |
| Prod | your prod deployment, its site on `https://api.straye.dev` | static files on `https://app.straye.dev` |

The app is a static single-page app: `bun run build` writes `dist/` (index.html, hashed assets and `public/`), with
no server render and no Worker for pages. `bun run dev` is Vite alone. Everything dynamic is Convex: queries over its
websocket (`VITE_CONVEX_URL`), and Better Auth, uploads and assets on its HTTP site (`VITE_CONVEX_SITE_URL`).
Hosting: `deploy/cloudflare/README.md` for the hosted app, `deploy/selfhost/README.md` to run all of it on one
machine with docker compose (the backend, Caddy and optional Chromium and mail).

| Vite env (`.env.local`, baked into the bundle at build time) | Dev | Prod |
|---|---|---|
| `VITE_CONVEX_URL` | written by `bunx convex dev` | `https://<prod>.convex.cloud` |
| `VITE_CONVEX_SITE_URL` | written by `bunx convex dev` | the prod site: `https://api.straye.dev` (a custom domain on the deployment) or `https://<prod>.convex.site`. Better Auth runs here |
| `VITE_ASSET_ORIGIN` | unset | set with `ASSET_ORIGIN` when uploads are served from a public R2 domain (Files and email) |

Since Vite bakes them in, a production build must be given the prod values explicitly:

```bash
bunx convex deploy -y
VITE_CONVEX_URL=https://<prod>.convex.cloud VITE_CONVEX_SITE_URL=https://api.straye.dev bun run deploy
```

## Convex env vars

Set with `bunx convex env set NAME value` (add `--prod` for production).

| Name | Dev | Prod | Powers |
|---|---|---|---|
| `BETTER_AUTH_SECRET` | random | random, different | Session signing |
| `ADMIN_EMAILS` | `you@example.com,teammate@example.com` | same | Who `/setup` can bootstrap as admin |
| `SITE_URL` | `http://localhost:5174` | `https://app.straye.dev` | Where the app is: the origin Better Auth trusts and answers CORS for, the passkey origin, the OAuth sign-in and consent pages, and links in emails (join, reset, mentions) |
| `PASSKEY_RP_ID` | unset (SITE_URL's hostname, `localhost`) | `straye.dev` | The passkey relying party ID: a registrable domain SITE_URL's host belongs to, so passkeys cover `app.` and `api.` alike. Changing it orphans every passkey made under the old one |
| `CONVEX_SITE_URL` | set by Convex | set by Convex (the deployment's site, or its custom domain) | Better Auth's `baseURL`: its endpoints are `<CONVEX_SITE_URL>/api/auth/*`, and the OAuth issuer is `<CONVEX_SITE_URL>/api/auth`. Not set by hand |
| `EXTRA_TRUSTED_ORIGINS` | optional | unset | More origins Better Auth trusts (comma separated), e.g. a staging app pointed at the dev deployment |
| `ROOM_TOKEN_SECRET` | random | random, different | Signs room passes (`rooms.token`) and export download links (separate HMAC labels, so neither passes as the other). Convex checks a pass on every sync, presence, version, search, upload and library call |
| `CHROMIUM_URL` | `http://127.0.0.1:9222` (a local Chromium with remote debugging) | unset, or `http://chromium:9222` when self-hosting | The self-hosted renderer for MCP screenshots, exports and server-drawn thumbnails: a Chromium reached over the DevTools protocol (puppeteer-core, Node actions). Wins over Cloudflare when both are set. See MCP server, Rendering |
| `CF_ACCOUNT_ID`, `CF_BROWSER_RENDERING_TOKEN` | unset | the Cloudflare account id and an API token with Browser Rendering edit permission | The hosted renderer: Cloudflare Browser Rendering's REST API. With neither renderer set, the tools that draw say what to set up |
| `CF_API_BASE` | unset | unset | Only for testing the REST renderer against a stand-in: the API base, default `https://api.cloudflare.com/client/v4` |
| `R2_BUCKET`, `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | unset (Convex storage) | the R2 bucket, its S3 endpoint (`https://<account>.r2.cloudflarestorage.com`) and an Object Read & Write token | Where stored blobs go. All four set: R2 (any S3-compatible store; MinIO for local testing). Unset: Convex file storage, the self-hosted default. See Files and email |
| `ASSET_ORIGIN` | unset | `https://assets.straye.dev` (the bucket's public custom domain) | Asset URLs become `<ASSET_ORIGIN>/<key>` instead of `<CONVEX_SITE_URL>/assets/<key>`. Only with R2 |
| `SMTP_URL` | unset (links print to `bunx convex logs`) | `smtp://user:pass@host:587` or `smtps://user:pass@host:465` | Sends email over SMTP (a Node action, nodemailer), when Cloudflare's API isn't configured |
| `CLOUDFLARE_EMAIL_ACCOUNT_ID`, `CLOUDFLARE_EMAIL_API_TOKEN` | unset | the account id and an API token allowed to send email | Sends email through Cloudflare Email Service's REST API; wins over `SMTP_URL` when both are set |
| `EMAIL_FROM` | unset | `Straye <hello@straye.dev>` | The sender, `Name <address>` or a bare address; `Straye <hello@straye.dev>` when unset. Must be a sender the provider accepts (a verified domain on Cloudflare) |

## Sign-in (Better Auth, cross-domain)

The app on SITE_URL and Better Auth on CONVEX_SITE_URL are different origins (`app.straye.dev` and
`api.straye.dev`), so sessions use Better Auth's cross-domain mode (`crossDomain` in `convex/auth.ts`,
`crossDomainClient` in `src/lib/auth-client.ts`):

- The browser calls `<CONVEX_SITE_URL>/api/auth/*` directly, as CORS requests without credentials. `http.ts` registers
  the routes with CORS for Better Auth's trusted origins: SITE_URL, any `EXTRA_TRUSTED_ORIGINS`, and the localhost dev
  ports on a local SITE_URL.
- Better Auth's cookies (the session, and the Convex token the convex plugin keeps beside it) are not browser cookies:
  answers carry them in `Set-Better-Auth-Cookie`, the client keeps them in SITE_URL's localStorage
  (`better-auth_cookie`), and sends them back in a `Better-Auth-Cookie` header. Signing out clears them.
- Route guards run in the browser (`beforeLoad`, `src/lib/session.ts`): no stored session means signed out at once,
  with no request; otherwise `auth.me` is asked over HTTP with the stored Convex token (or a fresh one from
  `/api/auth/convex/token`), and the same token signs in the Convex socket (`src/router.tsx`). Routes behind sign-in
  redirect to `/sign-in?redirect=<where you were>`.
- Passkeys: the ceremony runs on SITE_URL's page, so `origin` is SITE_URL and the RP ID is `PASSKEY_RP_ID` (or
  SITE_URL's hostname, `localhost` locally). Passkeys only work on SITE_URL's exact origin; password sign-in works
  on every trusted origin.
- Email links (join, reset, mentions) point at SITE_URL's pages; the reset link carries its token straight to
  `/reset-password?token=...`.
- MCP sign-in (OAuth) runs on the Convex site: see "Sign in with your Straye account (OAuth)" below.

## Static hosting and the share link function

`deploy/cloudflare/` (see its README) serves `dist/` with Workers Static Assets: every path that isn't a file gets
index.html (`not_found_handling: "single-page-application"`), `public/_headers` adds `X-Robots-Tag: noindex, nofollow`
to everything and a year's immutable cache to `/assets/*`, and no code runs for any of it. The one exception is
`/f/<slug>` (`run_worker_first`): `deploy/cloudflare/share-preview.ts` serves the same index.html with the file's
Open Graph tags (name, team, thumbnail) from the public query `sharing.preview`, which answers only for files shared
with anyone who has the link, cached for a minute. Its one var is `CONVEX_URL`.

```bash
bunx convex deploy -y
VITE_CONVEX_URL=https://<prod>.convex.cloud VITE_CONVEX_SITE_URL=https://api.straye.dev bun run deploy
# = vite build && wrangler deploy -c deploy/cloudflare/wrangler.jsonc
```

Locally, `bunx wrangler dev -c deploy/cloudflare/wrangler.jsonc --port 5177 --var CONVEX_URL:<VITE_CONVEX_URL>`
serves a build the way production does, share previews included.

## Load performance

A repeat open paints from the browser before the network answers; Convex then brings it up to date.

- **Service worker** (`scripts/service-worker.ts` writes `dist/sw.js` at build time; `src/lib/service-worker.ts`
  registers it once the first load is idle, and never in `bun run dev`, which unregisters any left on the origin).
  Hashed `/assets/*` are cache-first forever (fetched at install, except files over 1 MB, which are kept on first
  use); page loads get the cached `index.html` at once and the network copy replaces it for the next load, so a new
  deploy shows on the load after. Convex and the asset origin are not touched. `/sw.js` is served `no-cache`
  (`public/_headers`).
- **Boot before React** (`src/boot.ts`, the first import of `main.tsx`): makes the Convex client and signs its socket in
  with the Convex token Better Auth stored (`lib/stored-auth.ts`, `lib/convex-auth.ts`), so the handshake overlaps the
  rest of the bundle evaluating. `useConvexAuth` comes from `~/lib/convex-auth`, not `convex/react`.
- **Cached session**: the last `auth.me` is kept in localStorage (`straye:session`), tagged with the Better Auth
  session it was read under (`lib/session-snapshot.ts`). Route checks pass from it at once; it is verified in the
  background, and a session that is gone or changed re-runs the route checks (sign-in, or the new team).
- **Persisted queries**: the dashboard's and sidebar's Convex queries (`PERSISTED` in `lib/query-persist.ts`) are kept
  in IndexedDB (`straye-query-cache`), busted by build id + user + team, deleted on sign-out. `index.html` starts
  reading them while the bundle loads; the first render waits for them (200 ms at most).
- **Preloads**: `index.html` preconnects to `VITE_CONVEX_URL` and `VITE_CONVEX_SITE_URL`, and when a session is
  stored, modulepreloads the chunks of the page being opened (`scripts/route-preload.ts`): the dashboard's routes, or
  the file route and the editor.
- **Files**: hovering a file card warms the editor chunk, the room pass, and after 120 ms the file's shell and first
  page (`src/editor/warm-file.ts`), which the room opens from. A doc's connection loads from Convex and IndexedDB side by
  side and sends offline edits once both are in (`lib/sync/convex-connect.ts`).
- **One request, packed, and only what changed**: a doc opens with one `sync.open`, whose snapshot is gzipped
  (`convex/lib/pack.ts`; ones from before are packed by the sweep, one every two seconds). Once nothing has moved for
  6 s and nothing is unsent, the browser remembers the cursor and a fingerprint of the doc beside its IndexedDB copy
  (`lib/sync/kept.ts`). Opening again with that cursor, only the updates since come back, when the snapshot folded
  nothing newer and the copy still matches its fingerprint exactly. Any other copy (edits made offline or in another
  tab, a write that never finished) is compared with the whole doc. An open tab reads a doc again after a compaction
  only when it may have folded an update that tab never saw.
- **The design from the first frame**: a file opens on its dashboard card's picture, placed where the canvas will fit
  the page, and that picture stays under the canvas until every artboard is drawn (`canvas/page-preview.tsx`).
- Measure this over a connection, not on localhost: `perf/slow-link.ts` puts distance and a line speed in front of a
  local backend, and `perf/open-time.ts` times opening through it.

Performance marks (`performance.getEntriesByName(name, "mark")`, `src/lib/perf.ts`), each set once per page load:

| Mark | When |
|---|---|
| `straye:boot` | `src/boot.ts` starts running |
| `straye:cache-restored` | the persisted queries are back in memory (or there were none) |
| `straye:dashboard-grid-painted` | the frame Recents or Files first paints with files in it (`detail.files`: how many) |
| `straye:canvas-first-paint` | the frame the editor's canvas first paints a layer of the open page, live or in its artboard's picture |

## Files and email

Everything people upload and every email goes through Convex.

- **One blob store** (`convex/lib/blobStore.ts`): `put`, `get` (with byte ranges), `exists`, `delete` and `url`, over
  Convex file storage, or an R2 bucket through `@convex-dev/r2` when all four `R2_*` variables are set. The `blobs`
  table indexes every blob by key with its backend, so each is read and deleted from where it was written even after
  the configuration changes. Keys: `assets/<fileId>/` (images and clips), `thumbnails/<fileId>/`, `exports/<fileId>/`,
  `libraries/<fileId>/` (published library versions), `fonts/<teamId>/` and `snapshots/<fileId>/` (versions).
- **Asset URLs are absolute**, built and read by `convex/lib/assets.ts` (`assetUrl`, `assetKeyFromUrl`, shared by
  Convex and the browser): `<ASSET_ORIGIN>/<key>` when set (R2 behind a public custom domain, CDN cached;
  the browser reads `VITE_ASSET_ORIGIN`), else `<CONVEX_SITE_URL>/assets/<key>` (the browser reads
  `VITE_CONVEX_SITE_URL`). Set `ASSET_ORIGIN` and `VITE_ASSET_ORIGIN` together. The bucket's domain needs a CORS
  policy allowing GET from any origin (exports, thumbnails and `@font-face` fetch them), and should block `exports/`
  (a WAF rule), which are only meant to be read through signed links.
- **`GET <CONVEX_SITE_URL>/assets/<key>`** (`convex/http.ts`) serves uploads, thumbnails, fonts and signed exports:
  the type from the key's extension with `nosniff`, a sandbox CSP (an SVG opened on its own can't run script),
  `Access-Control-Allow-Origin: *`, a year's immutable cache and an ETag. Clips answer byte ranges (206, at most 8 MB
  per answer, since an HTTP action answers at most 20 MB); anything over 16 MB asked for whole redirects to the
  storage URL.
- **Uploads go straight from the browser** (`src/editor/uploads.ts`): `assets.uploadUrl` (room pass, editors only)
  returns a target, a Convex storage upload URL (POST) or a presigned R2 PUT under its final key; the browser sends
  the bytes there and calls `assets.finishUpload`, which checks the type the bytes were sent with (PNG, JPG, WebP,
  GIF, AVIF, SVG, MP4, WebM), the size (25 MB per image, 50 MB per clip) and a clip's container from its first bytes,
  and records it, or deletes it with the reason. Thumbnails are the same with `kind: "thumbnail"` (WebP, PNG or JPEG
  up to 2 MB): the file's `thumbnailKey` moves to the new picture and the old one is deleted (`rooms.setThumbnail`).
  The bucket needs a CORS policy allowing PUT with `Content-Type` from the app's origin.
- **Exports** (`assets.storeExport`, internal, for the MCP server): stores a file under `exports/<fileId>/` and returns
  a download link that lasts an hour: a presigned R2 GET with R2, else `<CONVEX_SITE_URL>/assets/<key>?expires&sig`,
  signed with `ROOM_TOKEN_SECRET` under its "export" label (`convex/lib/exportLinks.ts`) and refused with 403 once
  expired or tampered with. Downloads come with `Content-Disposition: attachment`. With R2, a lifecycle rule should
  delete `exports/` after 7 days: `bunx wrangler r2 bucket lifecycle add straye expire-exports exports/ --expire-days 7 -y`.
  The MCP tools call it in their own action (`storeExportFile`), so an export's size is bounded by the action's memory,
  not by function arguments.
- **Images agents pass as data: URLs** (`assets.storeDataUrl(fileId, agentKeyId, dataUrl)`, internal) are stored like
  an upload (images only, 25 MB) and come back as their asset URL; `assets.storeAsset` does the same for bytes. The MCP
  tools call the same helpers (`storeDataUrlImage`, `storeBytes`) directly.
- **Team libraries**: `libraries.publish` and `libraries.latest` (room pass), JSON blobs under `libraries/<fileId>/`.
- **Team fonts**: `fonts.uploadUrl`, `fonts.finishUpload` and `fonts.remove` (editors and admins, with the
  workspace's font uploads feature). Fonts are capability URLs like images; no font pass any more.
- **Project icons**: `GET <CONVEX_SITE_URL>/project-icon?domain=<domain>[&candidate=1|2]` redirects to the icon a
  project's website declares (`convex/lib/projectIcons.ts`): HTTPS only, every host (redirects and icon URLs too)
  checked to resolve to public addresses over DNS-over-HTTPS before it is fetched, only `text/html` read, and only up
  to `</head>` (128 KB). It never proxies the icon's bytes.
- **Email** (`convex/lib/delivery.ts`; templates in `convex/emails/`): Cloudflare Email Service's REST API
  (`POST /client/v4/accounts/<id>/email/sending/send`) when `CLOUDFLARE_EMAIL_ACCOUNT_ID` and
  `CLOUDFLARE_EMAIL_API_TOKEN` are set; else SMTP through nodemailer in a Node action (`convex/emailSmtp.ts`) when
  `SMTP_URL` is; else nothing is sent and, on a localhost `SITE_URL`, the invite, reset or mention link is written to
  `bunx convex logs`. Throttling, 5xx and SMTP 4xx replies count as worth retrying; everything else is recorded as
  failed with the provider's reason. For local testing, run Mailpit (`docker run -d -p 1025:1025 -p 8025:8025
  axllent/mailpit`) and `bunx convex env set SMTP_URL smtp://127.0.0.1:1025`; messages show at http://127.0.0.1:8025.
- **Local R2**: any S3-compatible store works. MinIO: run it on port 9000, make a bucket, then set `R2_ENDPOINT
  http://127.0.0.1:9000` (an IP address, so requests use path-style URLs), `R2_BUCKET`, `R2_ACCESS_KEY_ID` and
  `R2_SECRET_ACCESS_KEY` with `bunx convex env set`. Remove them to go back to Convex storage.
- **Purge**: deleting a file (or a team) deletes its blobs under every prefix above from whichever backend holds each
  (`convex/purge.ts`), a batch at a time, with retries; `bunx convex run purge:replay` reruns any that gave up.

## MCP server

`POST <CONVEX_SITE_URL>/mcp` (http://127.0.0.1:3211/mcp with a local anonymous backend, https://<prod>.convex.site/mcp in production; the Agents page shows `${VITE_CONVEX_SITE_URL}/mcp`) serves the core design tools, plus six component tools (Components below), boolean_nodes, three prototyping tools (Prototyping below), three breakpoint tools (Responsive breakpoints and grid below), search_icons and insert_icon (Icon library below), get_page_seo, set_page_seo, set_semantics and audit_page (SEO, semantic HTML and accessibility below), set_transform_3d (3D transforms below), set_keyframes, set_animation and list_animation_presets (Animation below), place_rive and set_embed_inputs (Rive embeds below), and place_spline (Spline embeds below): 61 in all, over Streamable HTTP, stateless, with the official MCP TypeScript SDK. It is a Convex HTTP action (`convex/http.ts`, `convex/lib/mcpHttp.ts`), with `GET` and `DELETE` (answered 405 by the stateless server) and CORS for browser-based clients (`OPTIONS`). Callers send `Authorization: Bearer <token>`: an OAuth access token from signing in with a Straye account (below), or an access key made on Team settings, Agents. Connect Claude Code with either:

```sh
# Sign in with your Straye account (then /mcp, Authenticate, in Claude Code)
claude mcp add --transport http straye https://<prod>.convex.site/mcp
# Or an access key, for CI and anything that can't open a browser
claude mcp add --transport http straye https://<prod>.convex.site/mcp --header "Authorization: Bearer <key>"
```

- A key acts as the person who made it, with the role they had then, narrowed to their current role: a viewer's key lists and runs only the read tools. Keys are stored as SHA-256 and checked on every request and every tool call, so revoking one stops it at its next call.
- The HTTP action speaks the protocol (`src/lib/server/mcp/handler.ts`) and checks the bearer (`mcp.identify`, then `mcp.begin` on every call, which also counts it). Each tool call then runs in one Node action, `mcpTools.call` (`src/lib/server/mcp/tools.ts`), which calls Convex's own functions directly: `convex/mcp.ts` for file and team data (`convex/lib/mcpOps.ts`), `docOps` ops for node, page and token tools on the file's live docs, one page at a time (`src/lib/server/paged-mcp.ts`, `src/lib/server/paged-host.ts`; changes are appended as `agent:<keyId>`, so open editors see them live), `assets.ts` for images and exports, and the renderer. Images an agent passes as data: URLs are stored with the file first and the call carries their asset URLs.
- Limits: a call times out after 60 s (an export answers with what it made and lists the rest to export again). Its arguments go to the Node action as text, at most 15 MB (Convex allows 16 MB per call); larger calls are refused with a message saying to split them. An HTTP action answers at most 20 MB; screenshots are capped at 4.5 MB of base64, and export files are links, not bytes.
- The editor reports each person's open file, page and selection to Convex (`mcp.focus`), which is "the file the user is looking at" for tools called without a `fileId`, and what `get_selection` returns. File URLs in results point at the app (`SITE_URL`).
- `scripts/mcp-call.ts` calls tools from a real MCP client for testing: `bun scripts/mcp-call.ts <key> '[["list_files",{}]]'` (`MCP_URL` defaults to `<VITE_CONVEX_SITE_URL>/mcp` from `.env.local`).

### Rendering

`get_screenshot`, `export` (PNG, JPG, WebP, PDF, video), `export_combined_pdf`, `get_fill_image`, social images (`set_page_seo` with a frame) and server-drawn thumbnails go through one renderer (`src/lib/server/render`), picked by env:

- self-hosted: `CHROMIUM_URL`, a Chromium with remote debugging (`google-chrome --headless=new --remote-debugging-port=9222 --remote-debugging-address=0.0.0.0`, or a `chromedp/headless-shell` container), reached with puppeteer-core from Node actions. A host name is resolved to an IP first, since Chromium answers `/json/version` only for an IP or localhost.
- hosted: `CF_ACCOUNT_ID` and `CF_BROWSER_RENDERING_TOKEN`, Cloudflare Browser Rendering's REST API (`POST https://api.cloudflare.com/client/v4/accounts/<id>/browser-rendering/{content,screenshot,pdf}`). There is no tab to keep, so every call sends the page's HTML with one `addScriptTag` script that replays what was done to the page so far, waits for fonts and images and marks the page done (`waitForSelector`); reads come back through `content`. Each call goes through `@convex-dev/action-retrier` (`convex/render.ts`, up to four tries with backoff, after the `Retry-After` the API asks for), so 429s and 5xx are retried; request and answer pass through file storage, since the retrier keeps arguments and results as documents. Video export needs a live tab and says so on this backend.
- neither: the tools that draw answer "Screenshots and exports need a renderer…", naming the env vars; thumbnails are skipped.

The page is the render page (`docOps` `renderHtml`, drawn from the live doc with the team's fonts) handed over as HTML, never a URL, so there is no render route or render token; its relative URLs resolve on the Convex site and uploads are absolute already. JPEG caps, the PDF print sheets and the picture-PDF fallback (`src/lib/server/mcp/pdf.ts`) work as before, in the page and the Node action.

### Sign in with your Straye account (OAuth)

MCP clients can connect without a key, per the MCP authorization spec. The authorization server is Better Auth's OAuth provider plugin (`@better-auth/oauth-provider`) inside the Convex Better Auth component, configured in `convex/auth.ts`. Its endpoints are `<CONVEX_SITE_URL>/api/auth/oauth2/*` (register, authorize, token, revoke, introspect, consent, continue) on the Convex site like the rest of Better Auth, so the issuer is `<CONVEX_SITE_URL>/api/auth` (`https://api.straye.dev/api/auth` in production). Its sign-in and consent pages are the app's, on SITE_URL (`loginPage` and `consentPage` are absolute URLs).

- Discovery: a request to `/mcp` without a valid token gets `401` with `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp", scope="canvas offline_access"` (plus `error="invalid_token"` when a token was sent, which is what makes a client refresh). The Convex site serves the protected resource metadata (RFC 9728) at `/.well-known/oauth-protected-resource/mcp` and at the root path, naming `<CONVEX_SITE_URL>/mcp` as the resource and `<CONVEX_SITE_URL>/api/auth` as the authorization server, and serves Better Auth's authorization server metadata (RFC 8414) at `/.well-known/oauth-authorization-server/api/auth` and the root path (`src/lib/server/mcp/oauth.ts`, `convex/lib/mcpHttp.ts`).
- The browser's visit to the authorize endpoint carries no session (it lives in SITE_URL's storage, not in cookies on the Convex site), so it always lands on `/sign-in` with the signed request. Signed out, signing in there continues the flow; already signed in (and without `prompt=login`), the page continues at once with `POST /oauth2/continue` and the session it holds. Either way the next stop is the consent screen, or straight back to the client when the person approved it before.
- Registration is dynamic and open (RFC 7591, public clients, no secret), PKCE with S256 is required, scopes are `canvas` and `offline_access` (refresh tokens), and the valid `resource`s (RFC 8707) are `<CONVEX_SITE_URL>/mcp` and, for clients connected before the move, `<SITE_URL>/mcp`. Access tokens last an hour, refresh tokens 30 days and rotate on every use.
- The consent screen, `/oauth/consent`, shows the app, the team, the person's role, what the agent will be able to do, the name it will show up under, and where it sends the browser back to. `src/lib/oauth-query.ts` carries the signed request through both pages.
- Tokens are opaque (`pc_at_` and `pc_rt_` prefixes) and stored in the component's `oauthAccessToken` and `oauthRefreshToken` tables as SHA-256 of the whole token, the same hash access keys use, so the MCP server hashes whatever bearer it gets and `convex/lib/keys.ts` finds it in either table. A consent (`oauthConsent`) records the team the person was on when they approved it as its `referenceId`; someone on no team can't approve anything.
- Each connection becomes an `agentGrants` row on its first MCP request: the agent's name ("Claude Code for Tamsin": the client's registered name without a trailing bracketed server name, then the person's first name), its tool call count and last use. It edits, resolves comments and shows up in presence as `agent:<agentGrantId>`, and its calls count in `mcpUsage` and "Tool calls this week".
- It acts with the person's role as it is at each call: demote them to viewer and it lists and runs only the read tools from the next request. (An access key, by contrast, never exceeds the role it was made with.)
- Revocation: Disconnect on the Agents page (your own, or anyone's for an admin), removing the member, or deleting the team deletes the tokens and the consent in the component and marks the grant revoked, so the next call gets `401`, the refresh fails, and reconnecting means approving again. Clients can also revoke their own tokens at `/api/auth/oauth2/revoke`.
- Tokens are for `<CONVEX_SITE_URL>/mcp` (the audience; `<SITE_URL>/mcp` is still accepted) and issued by `<CONVEX_SITE_URL>/api/auth`.
- No new env vars. New tables: `agentGrants` (app), and `oauthClient`, `oauthAccessToken`, `oauthRefreshToken`, `oauthConsent` in the Better Auth component. `mcpUsage` rows now carry either `keyId` or `grantId`.
- Testing: `bun scripts/mcp-oauth.ts connect` signs in with the MCP SDK's own OAuth client (as `MCP_EMAIL` with `MCP_PASSWORD`, or with `--browser` to approve in a real browser), then `call '[["list_files",{}]]'` and `refresh` use the saved session. Set `MCP_URL` (default `<VITE_CONVEX_SITE_URL>/mcp`, read from `.env.local`) and `MCP_OAUTH_STORE`.

## Live files

A file is a shell doc (pages, tokens, libraries, mains, page meta, the token rename log) plus one Yjs doc per page,
all stored in Convex (`convex/syncSchema.ts`). A doc is a generation of snapshot chunks (`docChunks`, at most 900 KB
each, located by `docHeads`) plus the updates appended after it (`docUpdates`). The browser
(`src/lib/sync/convex-connect.ts`) reads the head, the chunks and the updates after it, stays subscribed to new
updates from its cursor, and appends its own edits with `sync.push` about once a second when alone and every 100 ms
when someone else is in the file. Every call carries a room pass from the `rooms.token` action (10 minutes, fetched
again before it runs out and when the person's role changes); Convex checks it on each query and mutation, refuses
viewers' writes with a reason (the browser then throws its copy and IndexedDB away and reloads), and cuts link
visitors off the moment the link is turned off or the file is deleted, since every sync query re-runs when the file
row changes. Pushing only ever inserts, so any number of people saving never conflict. The browser also keeps each
doc in IndexedDB, so a reload paints before Convex answers.

Everything that reads and folds updates runs later, from the sweep (`convex/syncWork.ts`, a 2 s cron): it reads the
updates appended since last time and turns them into work on a workpool. A doc past 200 pending updates or 2 MB is
compacted (`docWork.compact`): its settled updates (older than 30 s) are folded into a new snapshot generation, the
head moves to it in one mutation, and the old chunks and folded updates are deleted. A page people or agents changed
is published into its shell once quiet for 1.5 s (at most 6 s after the first change): token renames it owes are
applied, its meta and mains go into the shell doc, and its rows in `nodeIndex` (each node's page, name and text, with
a search index) are brought in line, writing only rows that changed. The sweep also counts each file's edits per
person (`fileActivity`), keeps the file row's last editor for Recents (at most every 10 s) and books the autosave.

Server-side changes (MCP tools, restore, detach, clones) load the docs in a Node action (`convex/lib/docLoad.ts`),
change them with the same code the editor uses, and append exactly what changed, credited to the person or agent;
the server's own changes (publishing, catching up renames, clones) are marked `system` and quiet, so they count as
nobody's edit. Duplicating a file, Copy to organisation and MCP `create_file` with a clone schedule
`docClone.cloneFile`, which copies every doc of the original. A copy owns its images: every upload the docs point at
(`assets/<originalId>/...`, whatever base the URL has) is copied to `assets/<copyId>/` under the same name and the
copied docs point there (`convex/lib/cloneAssets.ts`), and the card picture it starts out sharing is copied to
`thumbnails/<copyId>/` (`rooms.adoptThumbnail`), so deleting the original for good leaves the copy whole.

## Presence, versions and sharing (milestones 3 and 5)

- Presence: each open tab is a member of the file's room in the presence component (`convex/live.ts`,
  `src/lib/sync/convex-presence.ts`), heartbeating every 10 s, with its awareness state (name, colour, page,
  selection, viewport) as its data; the name and id come from the room pass, not the browser. Cursors move too often
  for that and go through batched replay, about four writes a second per person moving. An agent's working indicator
  is an `agentPresence` row per agent and file (`convex/docOpsData.ts` `working`): the artboards its tools touched,
  the page touched last, and an expiry 40 s after the last touch, after which the row goes
  (`src/lib/server/mcp/working.ts`). Its edits are credited to `agent:<keyId>`, so versions and Recents name it.
- Versions: an autosave 10 minutes after the first edit since the last version, skipped when the manifest's content
  hash matches the last one, and named versions (`docOps.nameVersion`, editors, with the room pass). A version is a
  manifest of page snapshots (`src/lib/server/version-manifest.ts`), each page stored once per content, kept in Convex
  file storage under `snapshots/<fileId>/` keys (`blobs`, `convex/lib/blobStore.ts`) and listed in `versions`. The
  editor reads one through `GET <CONVEX_SITE_URL>/docs/version?key=...[&page=<pageId>]` with
  `Authorization: Bearer <room pass>` (CORS for SITE_URL's origin, and any localhost port on a local SITE_URL), and
  restores one with `docOps.restore`, which saves "Before restore" first, then gives the shell and each page the
  version's contents, one page at a time.
- Search in file is `docOpsData.search` over `nodeIndex`'s search index, with the room pass; libraries applied or
  removed detach instances on pages the browser hasn't loaded through `docOps.detach` (editors).
- Permanent delete (`files.remove`, and deleting a team) removes the file's Convex rows at once, its docs, sync state
  and version blobs a batch at a time, and queues a row in `purges`, whose action deletes the file's blobs under
  `assets/`, `thumbnails/`, `exports/` and `libraries/<fileId>/` (Files and email). `bunx convex run purge:replay`
  reruns purges that gave up.
- Thumbnails are drawn by editors' browsers after their edits and uploaded straight to storage
  (`assets.finishUpload`). After agents' edits the server draws them: the sweep sees `agent:` updates and books the
  file in `thumbnailWork` (`convex/thumbnailWork.ts`), due 8 s after the edits stop, at most a minute after the first
  and at least a minute after the last drawing; `render.drawThumbnail` (Node, in the doc work pool) draws the first
  page with the renderer when the edits touched it, stores the picture like an upload and points the card at it
  (`assets.storeThumbnail`, `rooms.setThumbnail`). A failed drawing is booked again a minute on, three times at most;
  with no renderer it is skipped. Saves never read anything for this.
- @mentions email the mentioned member through the same delivery path, batched per person over 60 seconds, with a link to `/file/<id>#comment-<threadId>`. With no email provider set (dev) the link prints to `bunx convex logs`.
- Share links are `/f/<slug>`. A file's own access (team, or anyone with the link) overrides the team default; Scratchpads default to team. Link visitors get a viewer room pass for an `anon:` id from `sharing.publicToken`. Turning a link off cuts them off at once: every sync and presence call re-checks the link.
- No new env vars or secrets.

## Workspaces and organisations

A team is a workspace. The controller team is the **controller** (`teams.kind = "controller"`; teams from before kinds
were recorded count as controllers, and `/setup` makes the first team one). Every other team is a **client**
workspace (`kind = "client"`, `managedBy` the controller), made by a controller admin from Team settings,
Organisations.

- An account belongs to any number of workspaces (one `members` row each) and works in one at a time, remembered in
  `workspaceChoices`. `lib/access.ts getAccess` reads that choice, so every query follows it and URLs don't change.
  The sidebar's workspace row switches; `/file/<id>` switches to the file's workspace itself
  (`workspaces.switchToFile`), as does a share link for a member of that workspace.
- Controllers (`getController`: admins of a controller team, wherever they're working) create, rename, pause and
  delete client workspaces, enter any of them (a `pinned` admin membership, which the client's own admins can't
  remove or demote), and manage a client's members and invites from the controller's side: `members.changeRole`,
  `members.remove`, `invites.create|resend|copyLink|revoke|list` take an optional `teamId` (lib/access.ts
  `orgAccess`).
- Paused (`suspendedAt`) or waiting for deletion (`deleteAt`): the workspace's own members get `code: "paused"`
  from every call and see the paused screen; pinned controller staff still get in. Nothing in the workspace
  changes and its sites keep serving. Deletion runs `DELETE_GRACE_MS` (30 days) after it is scheduled, through
  `organisations.purge`, which does nothing if the deletion was cancelled or rescheduled meanwhile.
- `events` records what controllers and admins did (organisation created, paused, members changed, invites sent),
  shown as Activity on the Organisations page.
- No new env vars or secrets. Existing deployments need no data step: the one team they have reads as the controller.

### Moving and copying files between workspaces

controller admins get **Move to organisation** and **Copy to organisation** in a file's menu on the dashboard
(`convex/transfers.ts`), between the controller's own workspace and any client organisation not being deleted.

- **Move** changes the file's workspace and the rows that name it: versions, comment threads, library rows and the
  site. Its docs and stored blobs are keyed by the file, so nothing in storage moves. It lands at the top of
  Files. Guest grants on it, shares of it as a Straye library, and Recents and favorites of people not on the new
  workspace are dropped. People on the old workspace keep an open socket until their room pass renews, at most ten
  minutes. Comment and history authors who aren't on the new workspace keep their names (`lib/people.ts`).
- **Copy** makes new files in the other workspace and fills them from the originals' docs (`docClone.cloneFile`),
  without comments or history; images keep pointing at the originals' uploads. A controller admin not yet on either workspace is placed there
  as controller staff first, without switching their workspace.
- Room passes (`rooms.token`) now follow membership of the file's own workspace rather than the one the person is
  working in (`lib/access.ts accessForFile`), which is what lets a copy read one workspace and write another.
- Fonts uploaded to the old workspace don't come along; libraries the file used keep working from the copy in its
  doc but stop offering updates.

### What a client workspace may do

From an organisation's "Settings and sharing" (`organisations.settings`, `setFeatures`, `setShare`):

- **Features** (`teams.features`, read through `lib/features.ts`): publishing (default off for clients), agents and
  font uploads (default on). Controllers have everything. Pinned controller staff publish and upload fonts in a client
  workspace whatever its settings; agents follow the workspace for everyone. `auth.me` returns `team.can`, which
  the app uses to hide the Agents tab and font uploads. The server refuses regardless: access keys, MCP calls
  (`lib/keys.ts`), OAuth consent and font uploads.
- **Seats** (`teams.seatLimit`): members plus live member invites, not guests or pinned staff. Checked when inviting,
  joining and making a guest a member. Absent means no limit.
- **Shared libraries and fonts** (`teamShares`): a controller library or font family shared into a client workspace
  shows in its Libraries panel and font picker, read only. `libraries.readable` lets the client's files read a
  shared library (`libraries.latest`). Deleting the library, the family's last face or either team drops the share.

### Guests

A **guest** (role `guest`, below viewer) is someone from outside a workspace who sees only what was shared with
them: a project or folder (everything in it and below it, now and later) or a single file, recorded in `grants`
with an optional end date (30 or 90 days). Editors and admins share from a folder's Share button or a file's share
dialog (`guests.share`): an address already a guest gets the grant at once, a new address gets a guest invite and
the grant when they join, a member already sees it.

- `lib/files.ts visibleFile` limits guests to their live grants and never shows them archived files or Scratchpads,
  so every function built on `requireFile` follows. Functions guests may call use `guestQuery` / `guestMutation`:
  opening a file, its comments, version history, fonts, libraries and site status. Everything else stays
  `memberQuery` and refuses them.
- Guests get a viewer room pass, have no Scratchpad, never see members' addresses (`peopleOf` with `hideEmails`,
  `members.mentionable`), can't connect agents (`lib/keys.ts`), and land on their own "Shared with you" page instead
  of the dashboard. Their comments, cursors and avatars carry a Guest badge.
- The Members page lists guests apart, with what each can see, and makes a guest a member (their grants go, since
  they now see everything) or removes them.

## Components and team libraries

Components are built on Straye's HTML and flex nodes (`packages/doc/src/components.ts`): a main component is a frame
with a `component` definition, an instance is a frame with `componentId` and an `overrides` Y.Map and no stored
children. Reads expand an instance into its main's layers live, under virtual ids `<instanceId>;<layerId>` (one more
segment per nested instance). Overrides are keyed by the main's layer ids, one Y.Map key per layer and property, so they
survive edits to the main and two people's concurrent overrides merge. Variants are mains inside a `componentSet`
frame; component properties (text, boolean, instance swap) are stored as overrides on the layers they drive.
Slots are frames in a main marked `slot`: an instance fills one with its own real nodes, stored as the instance's
children with `slotOf` set to the slot's key, so they survive main edits; reads show them under the slot's virtual id.

- Team libraries: an editor publishes from the file menu (Publish library…). The editor builds the version from its
  doc and hands it to `libraries.publish` (room pass, editors only), which stores it as a blob under
  `libraries/<fileId>/` and records it. Files add a library from Libraries (file menu or the Assets tab);
  `libraries.latest` (room pass) serves its latest version once `libraries.readable` confirms both files are on one
  team. Publish reads the file's own last version through `libraries.latest` without a library id (editors) to name
  the components the new one removes. The using file keeps a copy of
  that version in its doc (the `libraries` Y.Map), so instances render offline and only change when someone accepts
  an update from the banner; overrides are kept because a library's node ids are stable between versions.
- New Convex tables: `libraries` (a file's latest published version) and `libraryVersions` (every version), both
  deleted with the file (`purge.ts`); its blobs under `libraries/<fileId>/` go in the file's purge. Query: `libraries.list`.
- MCP tools beyond the 35 core tools: `list_components`, `create_component`, `create_instance`,
  `set_instance_overrides`, `set_slots`, `detach_instance` (`src/lib/server/mcp/component-tool-definitions.ts`). The
  core tools handle instances: get_tree_summary and get_children list their layers, update_styles and set_text_content
  on those layers write overrides, get_jsx returns React function components, and write_html into an instance is
  refused with what to do.
- Copy as JSX and Tailwind write one function component per main (a set becomes one component picking its variant
  from props), with props for what the instances override.
- No new env vars or secrets.

## Prototyping

Figma's prototyping on Straye's nodes (`packages/doc/src/prototype-model.ts`, `prototype.ts`). Every value is a plain
field on a node, stored whole like layout guides, so undo, sync, snapshots, versions, copy and paste carry it:
`interactions` (trigger: click, hover, press, afterDelay, key; actions: navigate, back, openOverlay, swapOverlay,
closeOverlay, scrollTo, openUrl, changeTo; transitions: instant, dissolve, smartAnimate, moveIn, moveOut, push,
slideIn, slideOut, with easing and duration; overlay position, background and close on outside click) on any node,
`scroll` (fixed or sticky while scrolling, overflow scrolling inside frames) on any node, and `flowStart` and
`presentation` (device, backdrop) on top-level frames. Destinations are checked against the file: frames on the same
page, scroll targets in the same frame, variants of the instance's own set. Instances inherit their main's
interactions by trigger, which is how a hover variant on a button main works in every instance; copies retarget
interactions that pointed inside what was copied.

- Editor: the inspector's Design and Prototype tabs (Alt 8, Alt 9), the interaction popover, a States section that
  wires hover and pressed to variants, noodles on the canvas, the link handle and the L tool, and the flow list.
  UI state lives in `src/editor/prototype/state.ts`, one per EditorStore.
- Present mode (Ctrl Alt Enter, or the play button in the top bar): `src/editor/prototype/player/`. It plays a fork of
  the live Y.Doc that applies every live update but keeps its own changes (variant states) local; restart drops the
  fork. Frames render through the canvas's NodeView, so shaders animate. Keys: R restarts, Left and Right step through
  flows, Esc closes an overlay and then the player, C comments (members). A misclick lights up the hotspots.
- Shared prototypes: `/proto/<slug>?page=<pageId>&frame=<frameId>` reuses the file's share slug and the same
  `sharing.resolve` and `sharing.publicToken` as `/f/<slug>`: signed out it plays read only while link sharing is on,
  and turning sharing off stops it; members play on their own room pass and can comment while presenting. Share
  dialog and player bar copy the link ("Share prototype").
- Copy as React, Tailwind and get_jsx keep what maps (`packages/doc/src/prototype-code.ts`): navigate becomes
  `<a href="/page-name">` (Home is `/`), openUrl a link, scrollTo an anchor, back an onClick, a layer holding links an
  onClick navigation, hover variants CSS hover styles (Tailwind `hover:` classes, or a generated stylesheet for inline
  styles) with their transition, fixed layers `position: sticky`. A comment at the top names what was left out. Copy
  as HTML on a whole page does the same in HTML: links, onclick handlers, hover rules in the head's stylesheet and the
  left out list as a comment; Copy as HTML on layers stays plain, since paste reads its links back as HTML sections.
- MCP tools beyond the 35 core tools: `set_interactions`, `get_interactions`, `list_flows`
  (`src/lib/server/mcp/prototype-tool-definitions.ts`, handlers in `prototype-tools.ts`).
- No new tables, env vars or secrets. New route: `/proto/$slug`.

## Figma paste

A copy made in Figma pastes as Straye layers (`src/editor/figma/`). Figma's clipboard HTML carries a base64 fig-kiwi
archive; `decode.ts` unpacks it (fflate, fzstd) and reads the kiwi Message with the archive's own schema, or with
`fig.kiwi` (open-pencil's, MIT) when the copy has none. `convert.ts` maps nodes to specs: auto layout to flex, text,
fills, strokes, effects, radius, vectors to svg from Figma's own geometry, copied mains to mains and sets, and their
instances to linked instances with overrides; an instance whose main only came along on Figma's internal canvas lands
detached. Image bytes Figma includes are uploaded through the normal upload path; the rest show as their
thumbhash colour, and the paste says so. Without a Figma payload, paste falls back to the clipboard's image, then HTML.
The decoder loads only on a Figma paste (a 47 KB chunk, plus 113 KB of schema when a copy has none).

- Fixtures in `src/editor/figma/fixtures` are built by hand from the documented format (`bun scripts/figma-fixtures.ts`),
  not copied from Figma: there is no Figma here.
- New dependencies: `kiwi-schema` (MIT), `fflate` (MIT), `fzstd` (MIT). No new env vars.

## Team fonts

Editors and admins upload WOFF2, WOFF, TTF or OTF from the font picker (up to 10 MB each). The browser reads the
family, weight and style out of the file and uploads it straight to storage, as images are:

- `fonts.uploadUrl` gives an upload target (Convex storage, or a presigned R2 PUT under `fonts/<teamId>/`); the
  browser sends the file there, then `fonts.finishUpload` checks the first bytes are a font and the size, stores it
  at `fonts/<teamId>/<random>.<ext>` and registers it. A new upload of the same family, weight and style replaces
  the old file. Everything is scoped to the caller's own team.
- `fonts.remove` (`family`, or `fontId` for one face) deletes the rows and their files.

Convex keeps one row per file in the `fonts` table (`teamId`, `family`, `weight`, `style`, `key`, `format`,
`fileName`, `size`, `uploadedBy`); `fonts.list` gives every member the list, which the editor turns into
@font-face rules, so the canvas, exports and thumbnails all draw them. Each font's URL is its asset URL.

## Google Fonts catalogue

The picker searches `src/editor/font-catalog.json`, generated from Google's public metadata (no key needed). Run
`bun scripts/google-fonts.ts` to refresh it.

## Responsive breakpoints and grid

CSS grid is a layout like flex (`packages/doc/src/grid.ts`): frames take `display: grid` with track lists (fr, px,
auto, minmax, repeat with auto-fill and auto-fit), gaps, item alignment, auto flow and dense, and named areas;
children take `grid-column`, `grid-row` and `grid-area`. Pasted HTML, `write_html`, Figma's grid auto layout
(stackMode GRID) and copy as Tailwind all carry it. On the canvas a selected grid shows its tracks with handles to
drag them, and dragging an item drops it in the cell under the pointer.

Breakpoints (`packages/doc/src/breakpoints.ts`) follow Framer's model on the component machinery. A page design (a
top-level frame, the base) can have breakpoint frames: each stores `breakpointOf` (the base's id) and an `overrides`
Y.Map keyed by the base's layer ids, exactly like an instance's, and reads expand it into the base's layers under
virtual ids `<breakpointId>;<layerId>`. Editing the base changes every breakpoint; editing a breakpoint's layer
writes an override (any style, text, visibility). Each frame has a design width (its width on the canvas) and a
range: `breakpointFrom` on the frame, the narrowest screen it applies to, running up to the next frame's from (the
narrowest frame also covers everything below). Defaults: the base applies from 1200 up (or from its own width when
narrower), presets set both (Laptop 1024 from 1024, Tablet 768 from 768, Phone 390 from 0), any other width starts
at its own width. Frames made before ranges have none stored and read as: a breakpoint from its width, the base from
1200 or its width when smaller; the base's is written down when it gets a new breakpoint. Narrower breakpoints
inherit the overrides of the ones between them and the base (wider ones inherit upwards from a mobile-first base),
the way the generated max-width queries (base styles unprefixed) and min-width queries cascade. The canvas labels
each frame with its range ("Tablet 768 to 1199"), and the inspector edits the from. Copy as HTML, React and Tailwind write a frame with breakpoints as one component with media
queries (Tailwind's `max-*` and `min-*` variants); text that differs per breakpoint becomes one element per
wording. The width preview (Preview in the Breakpoints section) is local to the browser and never stored.

- MCP tools beyond the core tools: `list_breakpoints`, `create_breakpoint` (with an optional `from`),
  `set_breakpoint_overrides` (which also sets `from`, on a breakpoint or the base)
  (`src/lib/server/mcp/breakpoint-tool-definitions.ts`), `list_breakpoints` reports each frame's width, from and
  range, and `get_jsx` takes `responsive: true` for the media query component. The core tools' `update_styles`,
  `set_text_content` and visibility on a breakpoint's layers write its overrides; `write_html` into one is refused
  with what to do.
- No new env vars, secrets or tables.

## Inspect, video fills and the icon library

- **Inspect tab.** The right panel has Design, Prototype and Inspect tabs (Alt 8, Alt 9, Alt 0; `src/editor/inspect/`).
  Inspect is read only and is where viewers and share link visitors land: a layer's CSS grouped into layout, typography, colours (with token
  names) and effects, red spacing lines to the parent or the hovered layer, code as CSS, Tailwind or React, and the
  selection's pictures, SVGs, icons and video fills to download (the original file, or redrawn at 1x, 2x or 3x).
  Everything runs in the browser, signed out included; nothing new on the server.
- **Video fills.** A node's `video` field (`packages/doc/src/video.ts`): an uploaded MP4 or WebM drawn behind the
  node's content, with fit, loop, muted, autoplay, speed, start time and a poster. Uploads take `video/mp4` and
  `video/webm` up to 50 MB (`MAX_VIDEO_BYTES`) and check the first bytes are the container claimed; the asset route
  answers byte ranges (206) for clips, which video players need to seek and loop (Files and email). The editor reads the clip with Mediabunny on upload and
  stores a poster still next to it. Image exports, SVG and PDF exports, thumbnails and the MCP render page draw the
  poster; video export decodes the clip frame by frame. The canvas keeps clips muted and pauses those off screen.
  Over MCP, `update_styles` takes a `video` key (JSON, `""` removes it), `get_computed_styles` reports it, `get_jsx`
  writes a `<video>` element, and `write_html` reads a `data-video` attribute. A video takes a place in the fill
  stack like a shader (its `position`), and instances override it per layer like shader fills (`video` overrides).
- **WebM copies for MCP video exports.** Browser Rendering's Chromium has no H.264 decoder, so on upload the editor
  also encodes an MP4 to a VP9 WebM with Mediabunny (WebCodecs, key frames every second, the source's own bitrate)
  and stores it next to the original under `assets/<fileId>/` (the fill's `webm`). The render page marks each video
  layer with that clip (`data-video-clip`), and MCP video exports step it to every frame; its CSP allows
  `media-src 'self' https: blob:` for this. WebM uploads need no copy. Storage cost: each MP4 fill is stored about
  twice (the sample 6 s 720p clip: 2.5 MB MP4 plus a 1.8 MB WebM), capped at 50 MB per file. Clips set over MCP as an
  https MP4 have no copy, so their MCP video exports show the poster.
- **Unused clips.** When a fill's clip is replaced or removed, the room (`src/lib/server/clips.ts`) deletes the old
  clip, its WebM copy and its poster from R2 once no editor is in the file (so no undo can bring the fill back), provided
  no other fill, instance or breakpoint override or library copy in the doc mentions them and no version snapshot or
  published library version does. Uploads a version keeps stay until the file is purged, like images.
- **Icon library.** Lucide (ISC) and the free Hugeicons set (MIT), from the Icons button on the tool rail
  (`src/editor/icon-library/`). The data is generated, not hand edited: `bun scripts/icon-data.ts` rebuilds
  `src/lib/icons/data/*.json` from `lucide-static` (a dev dependency) and `@hugeicons/core-free-icons`. In the
  browser a web worker loads and searches it (built as an ES module worker, `worker.format` in `vite.config.ts`, so
  each set stays a chunk of its own: Lucide 520 KB, about 140 KB gzipped; Hugeicons 3.9 MB, about 1.2 MB gzipped,
  loaded only when picked). The MCP tools in Convex bundle the same sets. Icons insert as SVG nodes with an
  `icon` field (set, name, component, size, stroke, markup hash); while unedited they copy as `lucide-react` or
  `HugeiconsIcon` components.
- New Convex table `iconPreferences` (per person: recent and favourite icons), with `icons.preferences`,
  `icons.recordUse` and `icons.toggleFavorite`.
- MCP tools beyond the core tools: `search_icons` (no file needed; query, set, limit, offset, includeSvg) and
  `insert_icon` (name, set, parentId, index, x, y, size, strokeWidth, color, layerName, fileId), in
  `src/lib/server/mcp/icon-tools.ts`.
- No new env vars or secrets.
## SEO, semantic HTML and accessibility

Layers say what they are in HTML, pages carry their head, and an audit checks both (`packages/doc` `semantics.ts`,
`seo.ts`, `audit.ts`, `contrast.ts`; editor in `src/editor/seo/` and `panels/semantics-section.tsx`).

- Semantics: any layer may store `semantics` (tag, href, target, rel, alt, decorative, loading, width and height
  hints, aria-label, role, lang, datetime). A layer with no stored tag gets one from its name and content (a text
  named Heading 1 is an h1, Title an h2, Card title an h3; a frame named Nav, Header, Footer, Main, Section or List
  is that landmark; a lone image fill is an img; children of a list are li). A div inside phrasing content (a
  button, a link, a heading) is written as a span with display: block. The canvas keeps drawing divs: tags only
  change code. Paste and `write_html` keep tags and these attributes instead of collapsing them to div. Inside an
  instance, semantics are overrides, one field per key (`<key>|h.<field>`), and component code passes them as props
  (an `as` prop for the tag).
- Page SEO lives on a top-level frame as `seo`: title, description, slug (defaults from the frame's name, Home is
  `/`, the way prototype page paths are named), canonical, robots, follow, social title, description and image,
  favicon, theme colour (tokens resolved), lang, site name, X handle and JSON-LD blocks from presets (Organization,
  WebSite, Product, Article, LocalBusiness, FAQPage). The social image can be a frame rendered in the browser at
  1200 by 630 and uploaded like any image (`assets/<fileId>/`), so the head points at a lasting URL; over MCP,
  `set_page_seo` with `socialImage: { frameId }` and no url has Browser Rendering draw it the same way and stores it
  there. A design with breakpoints is one page: its SEO and its layers' tags live on the base frame, breakpoints show
  them, and setting either on a breakpoint writes the base's.
- Code: Copy as HTML on one page is a whole document (head, tokens with dark values under prefers-color-scheme, the
  page as classes and a stylesheet with or without breakpoints, video fills as `<video>`, and shader fills as
  `canvas[data-straye-shader]` drawn by an inline script: the app's one-context renderer, `src/lib/shader-runtime.ts`,
  with each fragment shader once in `#straye-fragments`). Copy as React or Tailwind on one page can carry the head as a Next.js
  `metadata` and `viewport` export or a TanStack Start route `head` option, picked in the Export section (remembered
  per browser in `straye-copy-metadata`) or from the layer menu's Copy as. A responsive design writes its head once:
  its media queries go in the document's stylesheet, or its component is rendered by the framework's page module.
  A page module renders a `pageStyles` sheet first (the file's tokens and the HTML document's reset, wrapped in
  `:where()`) and the prototype's hover rules, so it draws like the canvas as pasted.
  Prototype links agree with tags (`prototype-code.ts`): a layer whose tag is only inferred becomes the `a`, a chosen
  button stays a button that navigates on click, a chosen heading or a list item holds the link, nothing links inside
  a link or a button, and hrefs use the destination page's slug. Inspect shows each layer's tag and attributes and a
  page's SEO. Present mode and shared prototypes set the tab's title and meta description from the playing page.
- The editor: an HTML section in the inspector, a Page SEO section on a selected page and a Page SEO dialog with a
  Google result and X, LinkedIn, Facebook and iMessage previews, and the left panel's SEO tab (Alt 4) with the
  audit, run live.
- The audit checks one h1, heading order, alt text, empty and generic links and buttons, links without href, title
  and description length, social image, sample values left in JSON-LD presets, lang, text contrast in light and dark against the composited background
  (WCAG AA errors, AAA notes; text over images, gradients or shaders is skipped), and tap targets (links, buttons
  and anything a prototype click makes clickable) on a design's breakpoints whose range reaches 480 px, or on a page
  480 px wide or less. The editor measures sizes on the canvas; MCP reads them from styles.
- MCP tools beyond the core tools (`src/lib/server/mcp/seo-tool-definitions.ts`, `seo-tools.ts`): `get_page_seo`,
  `set_page_seo` (merge, replace, addJsonLdPresets), `set_semantics` (batched `updates` of `{ nodeIds, semantics }`,
  null clears a field), and `audit_page` (findings with severity, hint and nodeId; `minSeverity`). `get_jsx` takes
  `metadata: "next" | "tanstack"` to return a page module with the head.
- No new env vars, tables or dependencies.

## 3D transforms

Layers turn, tilt and stack in 3D, and frames hold a camera, as in Figma's 3D transform and perspective
(`packages/doc` `transform.ts`; editor in `panels/transform-section.tsx`, `tools/orbit-gizmo.tsx` and
`canvas/geometry.ts`).

- Model: a layer's `transform` (rotate, rotateX, rotateY in degrees, depth in px, origin as 0 to 1 of the box,
  backface, flipX, flipY) and a frame's `scene3d` (perspective in px, perspective origin, mode flat or preserve). Both
  compile to CSS in one fixed order, `translateZ rotateX rotateY rotate scale(flip)`; perspective is never inlined.
  Transform CSS written anywhere (update_styles, write_html, paste, Figma) is parsed into the fields, flips moved to
  the end so the picture stays the same; what the fields can't say (a skew, a translate, a matrix) stays raw CSS in
  front. Opening a page moves old `rotate()` strings into the fields once, in an origin nobody undoes. Inside an
  instance each field is an override of its own (`<key>|t.<field>`, `<key>|3.<field>`).
- Keep nested 3D (mode preserve) drops what would flatten the space, on the canvas and in every export alike:
  opacity, blend, filters, clipping, fills, strokes, shadows and shader and video fills. The inspector disables or
  hides those sections with the reason as a tooltip.
- Canvas: outlines and handles follow the projected corners (each element's matrix up to its artboard, with the
  parents' perspective and flattening); layers with no 3D above them keep the plain 2D path. A 3D layer shows an
  orbit gizmo (X and Y rings, an origin crosshair); Alt dragging a rotate handle orbits; Shift snaps to 15°.
- Code and export: Tailwind writes `rotate-x-*`, `rotate-y-*`, `rotate-z-*`, `translate-z-*`, `perspective-*`,
  `perspective-origin-*`, `transform-3d`, `backface-hidden` and `origin-*`, mirroring turns past a flip so the
  classes draw what the CSS does. SVG and PDF export draw a subtree with real 3D as a high-DPI picture inside the
  vector file; flat turns stay vector. Smart animate tweens the fields function by function, so a flip turns rather
  than spins.
- MCP: `set_transform_3d` (fields, relative or absolute, and scene3d), `update_styles` with `transform` (CSS or JSON
  fields) and `scene3d` (JSON), and `get_node_info` and `get_computed_styles` report the fields.

## Animation

Layers play CSS animations on the canvas (`packages/doc` `animation.ts`, `keyframes.ts`, `animation-presets.ts`).

- Model: shared keyframes live on the shell (`keyframes`, name to `{ css }`), so every page plays the same ones. A
  layer's `animation` is a list of entries: a keyframes name or a preset id, duration, delay, easing, iterations,
  direction, fill mode, trigger (load, hover, inView, prototype) and poster time. Inside an instance the list is one
  override (`<key>|animation`); an empty list takes the main's off.
- Keyframes are sanitized wherever they are written or drawn: from, to or percentage steps, allowlisted functions,
  url() only to this deployment's assets (`ASSET_ORIGIN`, `VITE_ASSET_ORIGIN` and `<CONVEX_SITE_URL>/assets`, set
  from env in `convex/docOps.ts`) or inline raster pictures, no `@import`, other rules, escapes, comments or anything
  that could end the block or the `<style>`.
- Stills (get_screenshot, export, server thumbnails) pause every animation at its poster time, its end state unless
  set, through the DevTools protocol (`src/lib/server/mcp/animations.ts`); get_screenshot's `time` seeks them all to
  one moment instead. Video export (mp4, webm, gif) seeks every animation to each frame's moment; GIFs are encoded in
  the render page (`gif.ts`) and loop forever.
- MCP: `set_keyframes` (create, replace, rename, delete), `set_animation` (a list, or a preset with timing),
  `list_animation_presets`; `write_html` imports `<style>` `@keyframes` (onto the shell) and lifts inline `animation`
  styles into the field, as `update_styles` does; `get_node_info` and `get_computed_styles` report the list.

## Rive embeds

A frame or rectangle can play a Rive file (`.riv`) behind its content (`packages/doc` `embed.ts`), on a canvas layer
like a video fill's: `node.embed` is `{ kind: "rive", asset, artboard?, stateMachine?, animation?, fit, alignment,
inputs?, posterTime? }`, overridden per instance or breakpoint like a shader (`<key>|embed`, false takes the main's
off). `kind` leaves room for other runtimes.

- Uploads: a `.riv` dropped on the canvas (or picked in the Embed section) goes through the asset upload as
  `application/x-rive` (`convex/assets.ts`, `convex/uploadsNode.ts`), up to 20 MB, counted against storage, and is
  refused unless its first bytes are `RIVE` and format version 7. The frame it makes is the first artboard's size.
- Runtime: `@rive-app/canvas`, pinned in `package.json`, is imported the first time an embed draws (never preloaded,
  `scripts/route-preload.ts`). Its wasm and script are served from the app's own origin at
  `/vendor/rive/<version>/` (`scripts/rive-runtime.ts`: `bun run dev` answers from `node_modules`, `vite build`
  copies them into `dist`), never a CDN. One loop plays every embed on the motion clock (`src/editor/embeds`), each
  file decoded once for every layer drawing it.
- Stills: exports and thumbnails draw each embed at its poster time (1000 ms unless set). The render page carries
  each as `<canvas data-rive>`; the server fetches the runtime's script from `SITE_URL` and puts it in the page through
  the DevTools protocol (`src/lib/server/mcp/embeds.ts`), and the page loads the wasm from there too. `RENDER_CSP`
  allows `script-src 'wasm-unsafe-eval'` for that, and nothing else; the self-hosted renderer counts `SITE_URL` among
  the deployment's own origins. Video export steps each embed to every frame's moment. Without `SITE_URL` the
  embeds are left blank and the rest of the picture still draws.
- Prototypes: the `setEmbedInput` action sets a number or boolean input (or fires a trigger) on an embed in the same
  frame, and the `embedEvent` trigger runs when the layer's embed reports a Rive event by that name. In present mode
  the canvas takes the pointer, so the state machine's own listeners work.
- Code: JSX draws embeds with `@rive-app/react-canvas` (`useRive` with the file, artboard, state machine, layout and
  starting inputs, in one `RiveEmbed` component); HTML puts a `<canvas>` in the box and ends with the pinned runtime
  from jsDelivr, with its integrity hash.
- MCP: `place_rive` takes the file as base64, one of the file's uploads, or an https URL (fetched once from the
  public internet and stored). The call runs in a Node action, whose arguments Convex caps at 5 MiB, so base64 carries
  a .riv of about 3.5 MB at most; larger files go by URL or upload. It puts the file on a layer or a new frame, and, with a renderer, reads the file to size the
  frame, check the names and list the inputs. `set_embed_inputs` sets starting values; `write_html` takes
  `data-rive`; `get_node_info` reports the embed.

## Spline embeds

A frame or rectangle can play a Spline 3D scene behind its content, the same way (`node.embed` is `{ kind: "spline",
scene, sourceUrl?, name?, variables?, zoom?, posterTime? }`, overridden per instance or breakpoint). The agent recipe
for building scenes with Spline's own MCP is `docs/agents/rive-spline.md` (also the `rive-spline` MCP prompt and
`get_guide` topic).

- Insert: pasting a code export URL (`https://prod.spline.design/<id>/scene.splinecode`) on the canvas makes an 800 by
  600 frame. `uploadsNode.fetchSplineScene` fetches the scene once from the public internet (every redirect and
  every address dialled checked, `src/lib/server/render/network.ts`), reads 25 MB at most, checks its first bytes
  and keeps it as `application/x-splinecode` against storage. `sourceUrl` keeps the export, and Refresh from Spline
  in the Embed section fetches it again. Viewer links (`my.spline.design`), editor and community links are refused
  with what to copy instead.
- Runtime: `@splinetool/runtime`, pinned in `package.json`, served from the app's own origin at
  `/vendor/spline/<version>/` (`scripts/spline-runtime.ts`): its WebGL build as a classic script (`spline.js`, loaded
  with its SRI hash), the modules and wasm it loads on demand, its textures, and Google's Draco decoder from
  `three` (a dev dependency). `wasmPath` points the runtime there, so nothing comes from Spline's CDN, unpkg or
  gstatic. A scene can still reach outside by itself: Google Fonts for its text, and Spline's AI voice
  (`relayserver.spline.design`), webhooks (`hooks.spline.design`) and API requests (`apis.spline.design`) when it
  uses those features. Scenes render with WebGL only (one backend per page, as Spline requires), without their HTML
  frame content.
- Live cap: each playing scene is a WebGL context, and a page keeps about 16. At most four Spline scenes play at
  once; others on screen show a poster with a click-to-play button. Playing scenes follow the motion clock.
- Stills: exports and thumbnails load each scene off screen and hold it at its poster time after it loads (1000 ms
  unless set). On the server the render page loads `spline.js` by URL from `SITE_URL` with its SRI hash (2.3 MB,
  too large to send inline with every Cloudflare call), within the same 12 s deadline as Rive; the self-hosted
  renderer lets scripts load from that path only (`renderCsp`). A scene that misses the deadline is left blank.
  Video export shows each scene's poster frame throughout: the runtime runs on its own clock.
- Prototypes: `setEmbedInput` sets a variable (number, boolean or text) or emits an event (`"mouseDown:Cube"`), and
  `embedEvent` listens for `"mouseDown"` or `"mouseDown:Cube"`.
- Code: JSX draws `<Spline>` from `@splinetool/react-spline` with `onLoad` applying variables and zoom; HTML draws
  `<spline-viewer>` with Spline's pinned viewer script and its SRI hash. The viewer has no variables API, so HTML
  keeps the variables only in `data-spline`, for pasting back.
- MCP: `place_spline` takes a code export URL or one of the file's kept scenes and, with a renderer, lists the
  scene's variables and events; `set_embed_inputs` sets Spline variables; `write_html` takes `data-spline` (JSON or
  the scene's URL).

