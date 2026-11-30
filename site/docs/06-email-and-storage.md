---
section: Self-host
title: Email and storage
lede: Straye works with neither set up. Add email so people can confirm accounts and accept invites, and a bucket if you'd rather not keep uploads on the server's disk.
---
## Email

Set an SMTP server and a sender. Without one, sign-up and invite links are printed to the backend's log, which is fine while you test.

```
SMTP_URL=smtp://user:pass@smtp.example.com:587
EMAIL_FROM=Straye <design@example.com>
```

To catch every email while you try Straye, start the mail profile and read them at http://127.0.0.1:8025.

```
SMTP_URL=smtp://mail:1025
docker compose --profile mail up -d
```

## Storage

Uploads and fonts live in the backend's volume by default, next to the database. To keep them in an S3-compatible bucket instead (R2, S3 or MinIO), set the bucket and its keys.

```
R2_BUCKET=straye
R2_ENDPOINT=https://s3.example.com
R2_ACCESS_KEY_ID=...
R2_SECRET_ACCESS_KEY=...
```

> **CORS.** Browsers upload straight to the bucket, so allow PUT and GET from your app's address in the bucket's CORS rules.

## Screenshots and exports

Agents' screenshots, exports and server-drawn thumbnails need a Chromium. Start the chromium profile and point Straye at it.

```
CHROMIUM_URL=http://chromium:9222
docker compose --profile chromium up -d
```
