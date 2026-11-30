---
section: Agents
title: Connect Claude Code
lede: Add Straye to Claude Code once, and it can read and design in any file you can open.
---
## Add the server

Run this in your terminal. The first time Claude Code uses Straye, it opens your browser to sign in with your Straye account.

```
claude mcp add straye --transport http https://api.straye.dev/mcp
```

## Work in a file

Open a file in Straye, then ask Claude Code to work in it. It sees the file and page you have open, and what you've selected.

```
Look at the selected frame and make a dark version of it next to it.
```

## Use an access key instead

For CI or a shared machine, make an access key in Straye under Settings, Agents, and send it as a bearer token. A key acts with its owner's role, so a viewer's key can only read.

```
claude mcp add straye --transport http https://api.straye.dev/mcp --header "Authorization: Bearer pk_live_..."
```

> **Self-hosted?** Use your own server's address: https://<API_HOST>/mcp.
