---
section: Self-host
title: Environment variables
lede: Everything a self-hosted Straye needs is in one .env file next to the Compose file. Run docker compose up -d again after changing it.
---
## Where people reach Straye

- APP_HOST, SYNC_HOST and API_HOST: the three public host names, for the app, the live sync and the backend's HTTP site.
- SCHEME: https by default. Use http to try it on your own machine.
- PUBLIC_PORT: a port to add to the URLs, like :8080, when you aren't on 80 and 443.

```
APP_HOST=design.example.com
SYNC_HOST=sync.design.example.com
API_HOST=api.design.example.com
```

## Who can sign up

- ADMIN_EMAILS: who may bootstrap the first workspace at /setup, comma separated.
- SIGNUP: invite (the default) lets only invited people make an account. open lets anyone sign up.

## Optional services

- SMTP_URL and EMAIL_FROM: email for invites, confirmations and password resets.
- CHROMIUM_URL: a Chromium for agent screenshots, exports and thumbnails.
- R2_BUCKET, R2_ENDPOINT, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY: keep uploads in an S3-compatible bucket.

> **Secrets.** Setup makes Straye's own secrets once and keeps them in the backend's volume, so there are none to set by hand.
