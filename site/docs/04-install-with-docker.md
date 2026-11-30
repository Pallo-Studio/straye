---
section: Self-host
title: Install with Docker
lede: Run Straye on your own server in about ten minutes. You get every feature of the hosted plan, with no seat or agent limits.
---
> **Before you start.** You need Docker with Compose, a machine with 2 GB of memory, and three DNS names pointing at it if other people will use it.

## 1. Get the code

Clone the repository. It holds the app, the Convex backend and the Compose file.

```
git clone https://github.com/Pallo-Studio/straye
cd straye/deploy/selfhost
```

## 2. Configure

Copy the example file and set your three host names and the admin's email. Leave email unset to print sign-in links to the log while you test.

```
cp .env.example .env
# APP_HOST=design.example.com
# SYNC_HOST=sync.design.example.com
# API_HOST=api.design.example.com
# ADMIN_EMAILS=you@example.com
```

## 3. Start it

Compose starts the Convex backend and Caddy, deploys the functions and builds the app. Caddy gets certificates for your domains.

```
docker compose up -d
docker compose logs -f setup
```

When the setup log says done, open your address, go to /setup and enter the admin email. The setup link arrives by email, or in the backend's log.

## 4. Connect an agent

Add your server to Claude Code. It opens a browser to sign in with your Straye account the first time.

```
claude mcp add straye --transport http https://api.design.example.com/mcp
```
