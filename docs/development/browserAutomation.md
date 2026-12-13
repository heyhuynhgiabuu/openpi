# Agent browser automation with chrome-devtools-mcp

Let an OpenPi agent drive an **external Chrome** instance through Google's
[`chrome-devtools-mcp`](https://github.com/ChromeDevTools/chrome-devtools-mcp)
server. This uses the stock pi-mcp + codemode wiring — OpenPi installs nothing
for you; you add the server to `mcp.json` yourself. (The OpenPi-owned in-app
browser surface is a separate feature; see
`docs/decisions/2026-12-13-agent-browser-automation.md`.)

## Setup

Add to `~/.pi/agent/mcp.json` (create the file if needed):

```json
{
  "mcpServers": {
    "chrome-devtools": {
      "command": "npx",
      "args": ["-y", "chrome-devtools-mcp@1.15.0", "--isolated", "--headless"],
      "exposure": "codemode"
    }
  }
}
```

- **Pin a version.** Pick the newest release published at least 7 days ago —
  `npm view chrome-devtools-mcp time --json` lists publish dates. This recipe
  pins `1.15.0` (published 2026-12-02); check for a newer qualifying release
  when you set this up. An unpinned `chrome-devtools-mcp` floats with `latest`
  and can change under you.
- **`--isolated`** uses a temporary Chrome profile per run — the agent never
  touches your real profile, cookies, or logins.
- **`--headless`** runs without a visible window; drop it if you want to watch
  the browser. Chrome must be installed on the machine.
- **`exposure: "codemode"`** registers the server's tools deferred — the model
  reaches them through `tool_search` and codemode scripts instead of spending
  context on ~25 tool schemas.

A project-level `<workspace>/.pi/mcp.json` can declare the same server, but it
only loads for **trusted** workspaces. Nothing is installed automatically in
either location.

## The `evaluate_script` gate

`evaluate_script` executes arbitrary JavaScript inside the page — the one
chrome-devtools-mcp tool OpenPi's desktop policy gates. Any `mcp__*__evaluate_script`
call (any MCP server, not just this one) raises a confirmation dialog: *"Allow
the agent to run JavaScript in the browser?"* showing the server name and a
truncated preview of the script. Denying or dismissing it blocks that call
without aborting the run.

## Verifying it works

Start a durable session and ask the agent to open a page, e.g. *"use the
chrome-devtools MCP tools to open http://localhost:3000 and tell me the page
title"*. You should see `tool_search` / codemode tool cards resolving the
`mcp__chrome_devtools__*` tools, then the navigation and snapshot calls. If the
agent reports the tools are unavailable, check **Customizations → MCP** (or the
session output) for `mcp.json` parse errors — a malformed file is reported, not
silently ignored.
