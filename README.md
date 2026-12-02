# Straye

An open-core design canvas for product teams and the agents working with them. Straye draws real HTML and CSS on an
infinite canvas, with live multiplayer, and has an MCP server so coding agents can read and write designs.

- **Canvas:** flex and grid layout, components and team libraries, breakpoints, prototyping, tokens with light and
  dark values, the pen tool and booleans, shader and video fills, Rive and Spline embeds, and Figma paste.
- **Export:** PNG, JPG, WebP, SVG and PDF, plus code (JSX with Tailwind, or HTML with SEO semantics).
- **Agents:** 61 MCP tools over Streamable HTTP, signed in with a Straye account or an access key. `straye mcp`
  (packages/cli) runs them on the agent's own machine.
- **Teams:** workspaces with admin, editor, viewer and guest roles. Agencies get client workspaces.

Hosted at [straye.dev](https://straye.dev), or run it yourself with Docker: [deploy/selfhost](deploy/selfhost/README.md).

## Develop

You need [bun](https://bun.sh) and a [Convex](https://convex.dev) deployment. A local one works without an account.

```bash
bun install
bunx convex dev          # first run: pick a local deployment, then set its env (ENV.md)
bun run dev              # the app on http://localhost:5174
```

`bunx convex env set` needs at least `BETTER_AUTH_SECRET`, `ROOM_TOKEN_SECRET`, `SITE_URL=http://localhost:5174` and
`ADMIN_EMAILS`. Open `/setup` to make the first account; with no email provider the link is printed to the
deployment's logs. ENV.md lists every variable, and PLAN.md has the architecture.

```bash
bun run typecheck && bun run typecheck:convex
bun run lint
bun run test             # vitest, with convex-test for the backend
bun run perf             # the Playwright load-time suite (perf/)
```

## Layout

| Path | What's there |
|---|---|
| `src/` | The app: routes, the editor, the MCP tool implementations (`src/lib/server/mcp`) |
| `convex/` | The backend: schema, auth, sync, files, versions, MCP, rate limits |
| `packages/doc` | The document model (Yjs) shared by the editor, the backend and the MCP tools |
| `packages/ui` | UI components |
| `ee/` | Billing (Creem), under its own licence. Core runs without it |
| `deploy/` | Hosting: Cloudflare for the hosted app, docker compose for self-hosting |

## Licence

Everything outside `ee/` is [AGPL-3.0](LICENSE). `ee/` is under [its own licence](ee/LICENSE). Third-party notices
are in [NOTICE](NOTICE). Straye began as a fork of Pallo Canvas.

Contributions are welcome under the DCO: see [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities privately,
as described in [SECURITY.md](SECURITY.md).
