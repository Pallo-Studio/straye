# straye

Straye from your terminal. `straye mcp` is Straye's MCP server running on your own machine, so your agents (Claude
Code, Claude Desktop, any MCP client) design in your Straye files with the same tools as the cloud connector, without
a weekly cap on agent calls.

## Set up

1. In Straye, open **Settings, Agents** and make an access key.
2. Add the server to your agent:

```sh
claude mcp add straye --env STRAYE_KEY=pk_live_... -- bunx straye mcp
```

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "straye": {
      "command": "bunx",
      "args": ["straye", "mcp"],
      "env": { "STRAYE_KEY": "pk_live_..." }
    }
  }
}
```

For a self-hosted Straye, also set `STRAYE_URL` to its Convex site URL and `STRAYE_APP` to the app's URL (file links
in tool answers point there).

| Setting | Flag | Default |
| --- | --- | --- |
| `STRAYE_KEY` | `--key` | none, required |
| `STRAYE_URL` | `--url` | `https://api.straye.dev` |
| `STRAYE_APP` | `--app` | `https://app.straye.dev` |

## What runs where

The tools are the cloud server's (54 of them; a viewer's key sees the read tools). What they do to your docs runs
here: reading the file, every page and shell tool (creating and editing layers, styles, text, tokens, components),
and comment context. The server only hands over the docs and takes back what changed, as one update per doc, checked
against your key each time. Changes show up for everyone in the file like any collaborator's, credited to the key's
agent; the file's page index catches up a couple of seconds later.

These still run in the cloud: screenshots and exports (they need the cloud's renderer, so those calls are passed to
the cloud server as they are), moving and copying layers between pages, render pages, storing images an agent
passes as data URLs, and text outlined in a team's uploaded fonts.

Every call checks the key, counts toward the key's usage, and is held to a burst limit that stops a runaway loop.
Local calls aren't counted against the weekly allowance the cloud connector has on Free.

## Develop

From the repo: `bun packages/cli/src/index.ts mcp` with `STRAYE_KEY` and `STRAYE_URL` set (a local backend's site is
`http://127.0.0.1:3211`).
