---
section: Self-host
title: Upgrades and backups
lede: Upgrading is a pull and an up. Everything worth backing up is in one Docker volume.
---
## Upgrade

Pull the new version and start it again. Setup deploys the new functions and rebuilds the app.

```
git pull
docker compose up -d --build
```

## Back up

The straye_data volume holds the database, uploads and secrets. Stop the backend, copy the volume, and start it again.

```
docker compose stop backend
docker run --rm -v straye_data:/data -v "$PWD":/out alpine tar czf /out/straye-data.tgz -C /data .
docker compose start backend
```

> **Keep it safe.** The backup holds your secrets and everyone's files. Protect it like the database itself.

## Logs

Function logs, and sign-in links when no email is set up, show in the backend's log.

```
docker compose logs -f backend
```
