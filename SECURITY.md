# Security policy

## Reporting a vulnerability

Report a vulnerability privately through this repository's Security tab ("Report a vulnerability"). Please do not open a public issue for a security problem. Reports are acknowledged within five business days.

Every release through 0.2.0 (since the first public release, 2026-09-25) could return one customer's memberships or estimates while answering about another, and let a caller use the report tools to read from, or post to, other ServiceTitan API paths. Both fixes, and how to check past calls, are described in the 0.3.0 entry of `CHANGELOG.md` ("Security").

## Supported versions

Only the latest release receives fixes.

## Deployment guidance

- Keep `ST_CLIENT_SECRET`, `ST_APP_KEY`, `MCP_TOKEN`, and `CONFIRMATION_SIGNING_KEY` as Wrangler secrets. Never put them in `wrangler.toml` or in git.
- Give the ServiceTitan app only the API scopes your tools need.
- Write tools are off by default: they are served to `MCP_TOKEN` holders only when `MCP_TOKEN_ROLE = "default"` (despite its name, this value turns writes on; it is no longer the default). Leave it unset (or `"readonly"`) to serve no write tools, or set `MCP_LOCKDOWN = "true"` to remove them for every caller.
- If `MCP_TOKEN` may have leaked, replace it with `npx wrangler secret put MCP_TOKEN`.
- The D1 audit log redacts personal and credential-shaped fields in tool arguments.
- Workers Logs can contain ServiceTitan record IDs (from filter-check log lines) and email domains (from denied Cloudflare Access sign-ins). Cloudflare keeps Workers Logs 3 days on Workers Free and 7 days on Workers Paid. To trace a failed call, look up its correlation ID first in the `audit_log` and `error_log` D1 tables, which keep, between them, each call's correlation ID, tool, arguments, time and error code for `RETENTION_DAYS`.
- A daily cron deletes expired write-confirmation tokens, result pages, cache rows, in-flight cache locks, and report runs (by their own `expires_at`), prunes `audit_log`/`error_log`/`otel_span_queue`/`mcp_operations`/`mcp_report_queries` rows older than `RETENTION_DAYS` (default 30), and sweeps `mcp_confirmation_owners` rows once their matching confirmation token is gone. See README's "Data retention".
