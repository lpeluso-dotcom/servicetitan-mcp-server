# servicetitan-mcp-server

A Model Context Protocol (MCP) server for the ServiceTitan public API. You deploy it to your own Cloudflare account with your own ServiceTitan app credentials. It gives an MCP client (Claude Code, Claude Desktop, or any client that speaks Streamable HTTP) read access to your ServiceTitan tenant. It also has a small set of writes, off unless you turn them on, that always preview first and need a confirmation token.

> **Preview release.** This version is covered by unit tests and a local deploy check, but has not yet been run end to end against a live ServiceTitan tenant. Try it on a sandbox or integration tenant first, and please report problems through the repository issues (security problems privately: see `SECURITY.md`).

Version 0.3.0. MIT license.

## What you need

- A Cloudflare account (Workers, D1, KV, Durable Objects).
- Your own ServiceTitan developer app for your tenant: client ID, client secret, app key, and tenant ID. Grant it only the API scopes for the tools you plan to use.
- Node.js 24 and npm.

## Set up

```bash
npm ci
cp wrangler.toml.example wrangler.toml
npx wrangler login
npx wrangler d1 create servicetitan-mcp-server        # paste database_id into wrangler.toml
npx wrangler kv namespace create STATE_KV              # paste id into wrangler.toml
npx wrangler d1 migrations apply servicetitan-mcp-server --remote   # applies migrations/0001_core.sql
```

In `wrangler.toml` `[vars]`, set `ST_TENANT_ID` to your tenant ID and `ST_TIMEZONE` to your business time zone (an IANA name such as `America/Chicago`; it defaults to `America/New_York` if unset).

Set the secrets. `ST_CLIENT_ID`, `ST_CLIENT_SECRET`, and `ST_APP_KEY` come from your ServiceTitan developer app, not from you; `MCP_TOKEN` and `CONFIRMATION_SIGNING_KEY` are values you generate yourself (`openssl rand -hex 32`):

```bash
npx wrangler secret put ST_CLIENT_ID
npx wrangler secret put ST_CLIENT_SECRET
npx wrangler secret put ST_APP_KEY
npx wrangler secret put MCP_TOKEN                 # openssl rand -hex 32 — clients send this as a bearer token
npx wrangler secret put CONFIRMATION_SIGNING_KEY  # openssl rand -hex 32 — signs write confirmation tokens
```

Deploy and check:

```bash
npx wrangler deploy
curl https://<worker-name>.<your-account-subdomain>.workers.dev/health
```

## Connect a client

Claude Code:

```bash
claude mcp add --transport http servicetitan https://<worker-name>.<your-account-subdomain>.workers.dev/mcp --header "Authorization: Bearer <MCP_TOKEN>"
```

Other clients: Streamable HTTP endpoint `https://<worker-name>.<your-account-subdomain>.workers.dev/mcp` with header `Authorization: Bearer <MCP_TOKEN>`.

Token holders get read tools only unless you opt in to writes. To serve the write tools to callers holding `MCP_TOKEN`, set `MCP_TOKEN_ROLE = "default"` in `wrangler.toml` `[vars]`. Despite its name, `"default"` turns writes on; it is no longer what you get when the value is unset. Unset, `"readonly"`, or any other value serves read tools only. To remove every write tool for everyone, whatever `MCP_TOKEN_ROLE` says, set `MCP_LOCKDOWN = "true"`.

### Optional: per-user sign-in with Cloudflare Access

Instead of one shared token, users can sign in through Cloudflare Access with any identity provider Access supports. OAuth users get read tools only.

1. In Cloudflare Zero Trust, create a SaaS application using OIDC. Set its redirect URL to `https://<worker-name>.<your-account-subdomain>.workers.dev/callback`.
2. Create a second KV namespace and bind it as `OAUTH_KV` (see the commented block in `wrangler.toml.example`).
3. Bind the `OAUTH_FLOW_STATE` Durable Object (class `OAuthFlowState`) and keep the `v2` migration that creates it. Both are in `wrangler.toml.example`. It holds the short-lived login and consent state; without it the OAuth routes answer `503 oauth_not_configured`.
4. Set vars `SELF_ORIGIN` (your Worker URL), `ALLOWED_EMAILS` (comma-separated), and `ACCESS_ISSUER` (the issuer URL Access shows for the app).
5. Set secrets `ACCESS_CLIENT_ID` and `ACCESS_CLIENT_SECRET`.
6. Point clients at `https://<worker-name>.<your-account-subdomain>.workers.dev/mcp-oauth`.

## Tools

| Tool | Kind | What it does |
|---|---|---|
| `add_customer_note` | write | Append a note to a customer record. |
| `add_job_note` | write | Append a note to a job. |
| `create_estimate_template` | write | Create a new estimate template. |
| `create_proposal_template` | write | Create a proposal template (a tiered set of estimate templates, for example Good/Better/Best). |
| `create_task` | write | Create a task linked to a job. |
| `customer_snapshot` | read | Customer details, locations, jobs, memberships, estimates, and invoices in one call. Reports partial results if one read fails. Estimates come from the first 10 locations with a usable id; `_warnings` gives the number of locations not read, says it is unknown when the locations list has more pages, or both. |
| `delete_estimate_template` | write | Soft-deactivates an estimate template (sets active=false) — reversible via update_estimate_template({templateId, active:true}). |
| `delete_proposal_template` | write | Delete a proposal template. |
| `dismiss_estimate` | write | Dismiss an estimate (status becomes Dismissed). |
| `find_customer` | read | Search ST customers by name or phone. |
| `find_technician_by_name` | read | Resolve a technician name (full or partial) to their technicianId and roster profile. |
| `get_call` | read | Get details for a telecom call record including duration, campaign attribution, and recording info. |
| `get_campaign_performance` | read | Get performance metrics for a campaign (leads, bookings, revenue) via ST Reporting API. |
| `get_capacity` | read | Get dispatch capacity for business units over a date range (POST to ST /dispatch/v2/.../capacity; the body carries the filters). |
| `get_configurable_equipment_children` | read | Get the child equipment variations of a configurable (parent) equipment item. |
| `get_customer` | read | Get a single ST customer by ID. |
| `get_customer_locations` | read | Get service locations for a customer. |
| `get_customer_membership` | read | Get memberships for one customer, all statuses unless active=true. Returns one ServiceTitan page and has no paging input: `has_more: true` means more exist than it returned. `_filtered` is `{ received, kept }` when the active=true re-check drops rows. |
| `get_estimate` | read | Get full details for a single estimate including line items and status. |
| `get_estimate_template` | read | Get full details for a single estimate template, including its line items. |
| `get_form_submission` | read | Get a form submission by `formId` and `submissionId`. |
| `get_invoice` | read | Get full invoice details including line items and totals. |
| `get_invoice_balance` | read | Get the outstanding balance for an invoice. |
| `get_job` | read | Get a single ST job by ID. |
| `get_job_appointments` | read | Get appointments for a job. |
| `get_job_history` | read | Get the audit-log / event timeline for a single ST job: booking events, capacity-tool usage, status changes, reassignments, etc. |
| `get_proposal_tiers` | read | Return the tier ladder (for example Good/Better/Best) of a proposal template: each tier's order, proposalTypeOptionId, estimate template id and name, item count, and active flag, in assignment order. |
| `get_result_page` | read | Retrieve one authenticated, computed page from a previously offloaded result. |
| `get_service_details` | read | Get full details for a single pricebook service, including pricing tiers and categories. |
| `get_technician_shifts` | read | Get scheduled shifts for a technician. |
| `inventory_receipts_list` | read | List ServiceTitan inventory receipts (incoming items from POs). |
| `inventory_transfers_list` | read | List ServiceTitan inventory transfers between warehouses. |
| `inventory_vendors_list` | read | List ServiceTitan inventory vendors. |
| `inventory_warehouses_list` | read | List ServiceTitan warehouses (storage locations for inventory). |
| `job_closeout_report` | read | Job closeout rollup of job details, appointments, and invoices. |
| `jobs_hold_reasons_list` | read | List ServiceTitan Job Hold reasons. |
| `list_campaigns` | read | List marketing campaigns. |
| `list_customer_jobs` | read | List jobs for a customer. |
| `list_estimate_templates` | read | List estimate templates (reusable line-item bundles used to build estimates). |
| `list_estimates_job` | read | List all estimates for a specific job. |
| `list_invoices_job` | read | List all invoices for a specific job. |
| `list_jobs_today` | read | List ServiceTitan jobs scheduled for TODAY in the configured time zone (ST_TIMEZONE, default America/New_York). |
| `list_memberships_active` | read | List active memberships. |
| `list_memberships_expiring` | read | List active memberships whose end date falls today through today + N days (calendar days in the tenant time zone). |
| `list_non_job_events` | read | List non-job dispatch events (time-off, training, meetings) for technicians. |
| `list_open_tasks` | read | List open (incomplete) tasks. |
| `list_service_categories` | read | List pricebook categories and their nested subcategory trees. |
| `list_technicians_available` | read | List the active technician roster from ServiceTitan Settings. |
| `list_unpaid_invoices` | read | List invoices with an outstanding balance (unpaid or partially paid). |
| `payroll_job_timesheets_list` | read | List ServiceTitan payroll job timesheets (dispatched/arrived/done times per technician per appointment), with minute-truncated drive_minutes and working_minutes. |
| `payroll_location_rates_list` | read | List ServiceTitan location-based pay rates. |
| `payroll_non_job_timesheets_list` | read | List ServiceTitan non-job timesheets (meeting/training/admin time). |
| `payroll_payrolls_list` | read | List ServiceTitan payroll records (per-employee payroll runs). |
| `payroll_settings_get` | read | Get the tenant payroll configuration (pay period, overtime rules, etc.). |
| `search_materials` | read | Look up pricebook materials by exact `code` (tries raw, UPPERCASE, and UPPERCASE-hyphenated variants) or list them one page at a time with active/page/pageSize. |
| `search_pricebook_all` | read | Search the ServiceTitan pricebook across services, materials, and equipment. |
| `search_pricebook_services` | read | Look up pricebook services by exact `code` (tries raw, UPPERCASE, and UPPERCASE-hyphenated variants) or list them one page at a time with active/page/pageSize. |
| `search_pricebook_templates` | read | Find estimate templates and proposal templates whose name, internal name, or summary contains every word of query. |
| `sell_estimate` | write | Mark an estimate Sold. Requires a `soldBy` technician ID. |
| `st_add_invoice_line_item` | write | Add or update line items on an existing invoice, one PATCH per line item. |
| `st_create_adjustment_invoice` | write | Create an adjustment invoice against a Posted or Exported parent invoice. Each SKU is checked live against the pricebook first. |
| `st_create_material` | write | Create a pricebook material. Reads it back after the write and reports verified or mismatched fields. |
| `st_create_service` | write | Create a pricebook service. Reads it back after the write and reports verified or mismatched fields. |
| `st_get_capacity_slots` | read | Return bookable capacity SLOTS for a date range (the slot-finder used for live availability). |
| `st_get_customer` | read | Get a single customer by ID. |
| `st_get_pricebook` | read | List pricebook items by asset type (services, materials, or equipment). |
| `st_list_appointments` | read | List appointments, including the scheduled start (the Jobs API has no scheduled date). |
| `st_list_customers` | read | List customers with optional pagination and a modified-after filter. |
| `st_list_jobs` | read | List jobs (not cached). |
| `st_operation_status` | read | Recover a previously submitted write by operation_id, from a computed, local record of its current status. |
| `st_patch_material` | write | Update a pricebook material by ID. Reads the material back after the write and reports verified or mismatched fields. |
| `st_patch_service` | write | Update a pricebook service by ID. Reads the service back after the write and reports verified or mismatched fields. |
| `st_report_results` | read | Retrieve a completed or partial persisted report result without polling or resubmitting. |
| `st_report_start` | read | Start one ServiceTitan native report without long polling. |
| `st_report_status` | read | Perform one bounded status check for a persisted report run. |
| `st_run_report` | read | Run or discover ServiceTitan native reports. |
| `unsell_estimate` | write | Revert a Sold estimate back to Open. |
| `update_estimate_template` | write | Update an estimate template. |
| `update_proposal_template` | write | Update a proposal template. |

A write happens only when all four hold: the caller uses the bearer-token (`MCP_TOKEN`) login, `MCP_TOKEN_ROLE = "default"` (this value turns writes on; unset means read-only), `MCP_LOCKDOWN` is not `"true"`, and `READONLY` is not `"1"`. The first three decide whether write tools are served at all; `READONLY = "1"` still serves them but refuses the confirming call. OAuth sessions are read-only.

A write that ServiceTitan accepted but that the server could not read back is reported as outcome-unknown; check it in ServiceTitan before retrying.

## Write safety

Every write takes two calls. The first, with `dryRun=true` (the default), returns a preview and a `confirmation_token`. The token expires after 15 minutes and is tied to the exact arguments and caller. The second call, with `dryRun=false` and that token, performs the write. Changing any argument invalidates the token. If a write's outcome is unknown, call `st_operation_status`; do not submit the write again.

Writes are off by default. Unless `MCP_TOKEN_ROLE` is set to `"default"`, no write tool is served to `MCP_TOKEN` holders at all — only the tools marked **read** in the table above. The write tools are exactly the tools marked **write** there: every tool in `PUBLIC_TOOLS` (`src/tools/public-registry.ts`) with `isWrite: true`. One exception: readonly callers can still call `st_run_report` to cancel its own timed-out report query — that housekeeping call touches no business data.

Set `READONLY=1` as an extra kill switch: it blocks every write at confirmation-token verification (the second, `dryRun=false` call), independent of `MCP_TOKEN_ROLE` and `MCP_LOCKDOWN`. Useful for freezing writes on a deploy without touching role config — for example a staging environment, or an emergency pause.

## Rate limits

ServiceTitan allows 60 calls per second per app per tenant, and one run of the same report per minute. A Durable Object paces every call against a fixed one-second window, which can let a short burst through at up to roughly twice `ST_RATE_LIMIT_PER_SEC` before the window resets. `ST_RATE_LIMIT_PER_SEC` sets the budget: recommended 30; values up to 60 are accepted, but bursts can reach about 2x the setting, so a value near 60 can itself approach or exceed ServiceTitan's real ceiling, especially if another integration shares the same ServiceTitan app.

## Data retention

A daily cron (`[triggers]` in `wrangler.toml.example`) deletes expired or old rows from this build's own D1. `mcp_result_pages`, `mcp_cache`, `confirmation_tokens`, `mcp_cache_flights`, and `mcp_report_runs` are deleted once past their own `expires_at`; `audit_log`, `error_log`, `otel_span_queue`, `mcp_operations`, and `mcp_report_queries` are deleted once older than `RETENTION_DAYS` (default 30); `mcp_confirmation_owners` has no timestamp of its own, so it's swept once its matching `confirmation_tokens` row is gone. All tables share one ~20-second wall-clock budget per cron run, not one budget per table: each table deletes in batches of 500 until a batch comes back with fewer than 500 rows, then the cron moves to the next table, until that one shared budget runs out — so a large backlog drains over a few days rather than in one run. Set `RETENTION_DAYS` to change the window.

## Known limits

- `role` is always `null` in `find_technician_by_name`. ServiceTitan's public technicians endpoint exposes only role IDs, not role names, so this tool cannot resolve a role string from the public API alone.
- Proposal template `categoryIds` cannot be set through the public API. ServiceTitan's public API accepts the field and silently drops it, so `create_proposal_template` and `update_proposal_template` refuse it outright rather than pretend it took effect. Set categories in the ServiceTitan UI.
- The payroll timesheets `technicianId` filter isn't supported. ServiceTitan's live job-timesheets endpoint cannot filter by `technicianId` (or `appointmentId` or the `arrived*` filters); `payroll_job_timesheets_list` rejects them. Pass `jobId` for one job, or page the tenant-wide list with `modifiedOnOrAfter` and filter the rows yourself.
- Pricebook search scans a bounded number of pages and says so when it stops early. ServiceTitan has no server-side pricebook or template text search, so `search_pricebook_all` / `search_pricebook_services` / `search_materials` scan up to 3,200 rows per catalog (services, materials, equipment) and `search_pricebook_templates` scans up to 1,000 templates per kind; a scan that hits its page cap before finding every match reports it in `_warnings` instead of silently returning a partial result as if it were complete.
- Some scans are bounded. `list_memberships_expiring` reads at most 10,000 Active memberships (40 reads of 250) on every call, including each page request, and reports a capped scan in `_warnings`. A full scan may fail on the Workers Free plan, which allows 50 subrequests per request: the scan makes up to 40 ServiceTitan reads plus a token fetch and rate-limiter calls, and has not been tested there. The failure would show as `internal_error`, or as `rate_limited` ("Quota coordination unavailable"), which retrying will not fix. Pass `customerId`, or use Workers Paid. `customer_snapshot` reads estimates for a customer's first 10 locations with a usable id only; the estimates section is then listed in `_truncated` and `_warnings` says how many locations were skipped, that the number is unknown when the locations list itself has more pages, or both.
- `get_customer_membership` returns one ServiceTitan page and has no paging input; `has_more: true` means the customer has more memberships than it returned.
- ServiceTitan list endpoints ignore filters they do not support and return unfiltered rows. Tools either refuse such filters outright (for example `locationId` on `list_memberships_active`), or re-check the returned rows. The membership tools fail the call (with `upstream_error`) if ServiceTitan returns another customer's membership; in `customer_snapshot` only that section fails and is reported in `_failures`. The caller's error carries a correlation ID; see Troubleshooting for how to look it up. `customer_snapshot` drops estimate rows that belong to another customer or carry no customer and reports the count in `_warnings`. The membership row check skips rows whose `customerId` is missing or null.
- A price of 0 or blank can mean the item is priced dynamically, not that it is free or unpriced.
- Not included in this release:

  - `find_packages_with_item`: Which templates contain a given item is not available through ServiceTitan's public API — there is no reverse lookup from item to template.
  - `get_service_breakout`: The exploded contents of a service kit are not available through ServiceTitan's public API.
  - `opportunities_list`: no public ServiceTitan endpoint
  - `opportunity_get`: no public ServiceTitan endpoint
  - `create_recurring_service`: Removed: ServiceTitan's public Memberships API has no endpoint that creates a recurring service. Create recurring services in ServiceTitan or through a membership sale.
  - `assign_technicians`: Held back: ServiceTitan's appointment-assignment request contract (path and body field names) is not yet verified against a live tenant, and the two-step unassign/assign is not atomic.

## Forms kit

`forms/` holds a separate toolkit for building ServiceTitan native forms (Form 2.0) as import-ready JSON: the format reference, an import checklist, a JSON Schema, three example forms, and a small Python generator and checker (standard library only). It needs no credentials and does not use the MCP server. It is also written as instructions for an AI assistant: point the assistant at `forms/SKILL.md`. Start with `forms/README.md`.

## Troubleshooting

A missing or invalid setup value (a secret you forgot to set, an unsupported
`ST_BACKEND`, or an unset/placeholder `ST_TENANT_ID`) fails clearly, naming
the exact variable — it never just shows up as a generic "Request failed"
error.

If a tool call fails and the reason isn't obvious from the response, start
from the correlation ID in the error (or the `correlation` field of a
composite result; a result too large to return inline comes back as a
summary with the same ID in `_result_id`). Look it up first in the D1
tables: `audit_log` and `error_log` hold, between them, each call's
correlation ID, tool, arguments, time and error code for `RETENTION_DAYS`
(default 30). For a call that fails, the error code is inside the JSON in
`audit_log.result` and `error_log.context`; a failed `customer_snapshot`
section is in `error_log.context` as `failures`, with its message. For most `upstream_error` and `internal_error` failures
that code is all that is recorded: the underlying reason is not stored.
Workers Logs hold reason text for three cases only: the row filter check,
the `get_job_history` response-shape check and configuration errors.
Cloudflare keeps them 3 days on Workers Free and 7 days on Workers Paid; they
need `[observability] enabled = true` in your `wrangler.toml`.
`npx wrangler tail` shows log lines live only; it does not keep them.

## Development

```bash
npm run typecheck
npm test
cp .dev.vars.example .dev.vars   # fill in, never commit
npx wrangler d1 migrations apply servicetitan-mcp-server --local   # applies migrations/0001_core.sql
npx wrangler dev
```

## License

MIT. See `LICENSE`.

## Ownership and disclaimer

Copyright © 2026 Quality Service Company. Released under the MIT License (see `LICENSE`). Maintained by Luke Peluso.

Quality Service Company holds the copyright in this software and nothing more. It provides the software "as is", without warranty of any kind, and accepts no liability for any use of it, any deployment of it, or any fork or derivative of it. Publishing this software is not an endorsement, and Quality Service Company does not support, warrant, or vouch for this project or anything built with it. Please direct questions and issues to this repository, not to Quality Service Company.

This project is not affiliated with, endorsed by, or supported by ServiceTitan, Inc. ServiceTitan is a trademark of its owner and is used here only to describe what the software works with.
