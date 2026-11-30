---
section: Agents
title: Connect Cursor
lede: Cursor talks to Straye over MCP like any other agent. Add the server to your Cursor settings and sign in once.
---
## Add the server

Open Cursor Settings, MCP, and add a new server, or put this in ~/.cursor/mcp.json.

```
{
  "mcpServers": {
    "straye": { "url": "https://api.straye.dev/mcp" }
  }
}
```

Cursor opens your browser to sign in with your Straye account the first time it calls a Straye tool.

## Other agents

Windsurf, Zed, Gemini and any other MCP client connect the same way: a Streamable HTTP server at https://api.straye.dev/mcp, signed in with your Straye account or an access key.

> **Tip.** Ask the agent to call get_guide first. Straye's guides tell it how to lay out pages, use tokens and check its work with screenshots.
