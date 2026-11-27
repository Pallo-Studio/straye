# ee/

Paid features of hosted Straye, under their own licence (ee/LICENSE), not the AGPL that covers the rest of the repo:

- billing (Creem subscriptions, editor seats, dunning)
- SSO (later)
- agency client workspaces (later)

Core code never imports from here directly. It reads entitlements through `convex/lib/features.ts`, which falls back
to unlimited when ee/ is not configured, so a self-hosted Straye works without this folder.
