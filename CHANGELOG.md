# Changelog

## 0.3.0 (2026-12-02)

This release fixes a cross-customer data leak, turns writes off by default, removes a tool, and removes some tool inputs and outputs. Read "Security", "Breaking changes" and "Upgrading from 0.2.0" before you deploy.

This release has not been run against a live ServiceTitan tenant. The fixes are covered by unit tests. The ServiceTitan behavior described below (which filters the memberships and estimates lists honor, the shape of the job-history response, the missing recurring-services endpoint) comes from the maintainer's separate production integration, not from a test of this codebase. The new checks fail closed: if ServiceTitan ignores a filter and returns a membership that names another customer, or an estimate for another location, the tool returns `upstream_error` (or a `_failures` entry in `customer_snapshot`) instead of those records. A membership row whose `customerId` is missing or null is let through, as noted under "Security".

### Security

- **Every release through 0.2.0 could return one customer's records while answering about another.** The three membership tools had the defect since the first public release (2026-09-25); `customer_snapshot` was added with it in 0.2.0 (2026-10-21). `get_customer_membership`, `list_memberships_active`, `list_memberships_expiring` and `customer_snapshot` sent `customerId` to ServiceTitan's memberships list, which ignores it (it filters by `customerIds`) and answers with the tenant-wide list. `customer_snapshot` also sent `customerId` to the estimates list, which has no customer filter at all. Every deployment should upgrade.
  - Scope: every wrong record came from the deployer's own ServiceTitan tenant; no other tenant's data was involved. The records went to callers already authenticated to that deployment (holding its `MCP_TOKEN`, or signed in through its Cloudflare Access login) and to the AI clients they use. The harm is one customer's records presented as another's.
  - To see which past calls may have been affected: the `audit_log` table in your D1 database records tool calls: name (`operation`), arguments (`payload`, with personal and credential-shaped fields redacted; `customerId` and `locationId` are kept), time (`ts`, milliseconds), caller (`actor`: `mcp-token` for the shared token, or the Cloudflare Access user's email), `status` and `correlation`. Rows older than `RETENTION_DAYS` (default 30) are deleted daily and the first affected release shipped on 2026-09-25, so the earliest calls can no longer be checked: run the query before more rows expire, and read an empty result as "no rows left", not "no calls affected". `get_customer_membership` and `customer_snapshot` were affected on every call, `list_memberships_active` when `customerId` or `locationId` was passed, and `list_memberships_expiring` when `customerId` was passed. For example: `SELECT datetime(ts/1000,'unixepoch') AS time, actor, operation, status, correlation, payload FROM audit_log WHERE operation IN ('get_customer_membership', 'customer_snapshot') OR (operation = 'list_memberships_active' AND (payload LIKE '%customerId%' OR payload LIKE '%locationId%')) OR (operation = 'list_memberships_expiring' AND payload LIKE '%customerId%') ORDER BY ts;` (run it with `npx wrangler d1 execute <database> --remote --command "..."`). Times are UTC. Ignore rows dated after you deployed 0.3.0. Tell the people behind the remaining calls (for `mcp-token` rows, everyone who uses the shared token) that an answer about that customer's memberships or estimates may have described another customer. Write tools were on by default before 0.3.0, so also look in `audit_log` for write-tool rows the same caller made after an affected call (for example `sell_estimate`, `dismiss_estimate`, `add_customer_note`, `create_task` or `st_add_invoice_line_item`), and check those records in ServiceTitan. A confirmed write has `"dryRun":false` in `payload`; a preview does not.
  - The membership tools now send `customerIds` and check the customer on every returned row. A row for another customer fails the call with `upstream_error` instead of being shown; in `customer_snapshot`, only the memberships section fails, and it is reported in `_failures` with its `error_class` and a message that the filter was ignored. The reason is written to the Worker's logs with the call's correlation ID; the caller's error does not include the other customer's ID. The check skips rows whose customer field is missing or null.
  - `customer_snapshot` now reads estimates per customer location and drops rows that belong to another customer or carry no customer, with the count in `_warnings`. If ServiceTitan ignores the location filter too, the estimates section fails and is reported in `_failures`. Only the first 10 locations with a usable id are read: the estimates section is then marked truncated (listed in `_truncated`) and `_warnings` says how many locations were not read, that the count is unknown when the locations list has more pages, or both.

### Breaking changes

- **Write tools are now off by default.** An unset `MCP_TOKEN_ROLE` used to give `MCP_TOKEN` holders every write tool. Now only an explicit `MCP_TOKEN_ROLE = "default"` serves write tools. Despite its name, `"default"` turns writes on; it is no longer what you get when the value is unset. Unset, `"readonly"` or any other value serves read tools only. `MCP_LOCKDOWN = "true"` still removes write tools for every caller. `wrangler.toml.example` now ships `MCP_TOKEN_ROLE = "readonly"`.
- **Removed `create_recurring_service`.** It called `/memberships/v2/tenant/{tid}/recurring-service-types/{id}/recurring-services`, which is not in ServiceTitan's Memberships API, so every confirmed call would fail. Create recurring services in ServiceTitan or through a membership sale. The total is now 79 tools.
- **Removed from `get_job_history`:** the `page` and `pageSize` inputs and the `has_more` and `total_count` outputs. ServiceTitan does not page this endpoint.
- **Removed from `list_memberships_expiring`:** the `_filtered` output field. The response now has `total_in_window`, `has_more`, `page` and `_scanned` (the number of membership rows read). A capped scan is reported in `_warnings`; then `total_in_window` may be low and `has_more` may be false although more exist. `windowDays` is now limited to 3650.
- **`list_memberships_active` refuses `locationId`** with a `validation_error`. ServiceTitan has no location filter on memberships, so the argument returned unfiltered rows. Pass `customerId` and read `locationId` on each row.
- **`get_customer_membership` `active` changed meaning.** It used to pass ServiceTitan's `active` parameter, a soft-delete flag: in 0.2.0 `active: true` returned every non-deleted membership whatever its status, and now returns status Active only; `active: false` returned deleted rows only, and now returns every status, the same as leaving `active` out. The response adds `has_more` (the tool reads one ServiceTitan page and has no paging input) and `_filtered` (`{ received, kept }` when the Active re-check drops rows).
- **`ST_TIMEZONE` now also sets the `list_memberships_expiring` window,** and an invalid zone fails that tool with `validation_error` (as it already did for `list_jobs_today`).

### Fixed

- `list_memberships_expiring` ignored its date window and returned every Active membership. ServiceTitan has no end-date filter on memberships, so the tool now scans Active memberships and keeps those whose `to` date falls in the window. The window is whole calendar days in the tenant time zone (`ST_TIMEZONE`): today through today + `windowDays`, both included. An end date at exactly midnight UTC is read as that calendar date; any other timestamp is converted to the tenant time zone. A `to` value that does not parse as a date is left out. Results are sorted soonest first and paged by the tool.
- `get_job_history` returned no events for every job. ServiceTitan answers that endpoint with `{ history: [...] }`; the tool read `data`. It now reads `history` and fails with `upstream_error` if the response has no `history` array.

### Cost

- `list_memberships_expiring` makes up to 40 ServiceTitan reads (250 rows each, 10,000 rows) per call, and every page request repeats the scan. Pass `customerId` to keep the scan small. A full scan may fail on the Workers Free plan, which allows 50 subrequests per request: the scan makes up to 40 ServiceTitan reads plus a token fetch and rate-limiter calls, and has not been tested there. The failure would show as `internal_error`, or as `rate_limited` ("Quota coordination unavailable"), which retrying will not fix. Pass `customerId`, or use Workers Paid.
- `customer_snapshot` makes up to 15 ServiceTitan reads per call instead of 6: five sections plus one estimates read for each of the first 10 locations.

### Upgrading from 0.2.0

From 0.1.x, first follow "Upgrading from 0.1.x" under 0.2.0 below; the steps here then apply unchanged.

No D1 migration and no binding change is needed. Edit your own `wrangler.toml`; do not copy `wrangler.toml.example` over it, because that would replace your database and namespace IDs. Check `MCP_TOKEN_ROLE` in its `[vars]` before you deploy:

1. If `MCP_TOKEN_ROLE` is not set, you lose every write tool until you add `MCP_TOKEN_ROLE = "default"`.
2. If your file came from the old example, it says `MCP_TOKEN_ROLE = "default"`, so you keep write tools. Change it to `"readonly"` if you want the new read-only default.
3. If it says `"readonly"`, nothing changes: read tools only.

If you set `MCP_TOKEN_ROLE` in the Cloudflare dashboard instead, `wrangler deploy` replaces dashboard variables with the `[vars]` in `wrangler.toml` (unless you use `keep_vars = true`), so set the role in `wrangler.toml`.

To trace a failed call by its correlation ID, see "Troubleshooting" in the README. Workers Logs need `[observability]` with `enabled = true` in your `wrangler.toml`; the 0.2.0 example file already had it.

Also set `MCP_SERVICE_VERSION = "0.3.0"` in your `wrangler.toml`. It is the version the server reports to MCP clients and sends in its User-Agent to ServiceTitan.

## 0.2.0 (2026-10-21)

### Added

21 tools, bringing the total to 80.

- Writes (10, each preview-then-confirm, hidden for `readonly` and lockdown callers): `sell_estimate`, `unsell_estimate`, `dismiss_estimate`, `st_add_invoice_line_item`, `st_create_adjustment_invoice`, `create_recurring_service`, `st_patch_service`, `st_create_service`, `st_patch_material`, `st_create_material`.
- Reads (11): `get_form_submission`, `list_service_categories`, `get_service_details`, `get_configurable_equipment_children`, `st_get_pricebook`, `st_list_jobs`, `st_list_customers`, `st_get_customer`, `st_list_appointments`, `customer_snapshot`, `job_closeout_report`.
- Pricebook writes (`st_patch_service`, `st_create_service`, `st_patch_material`, `st_create_material`) now read the item back after the write and report which fields were verified and which did not match.
- `st_create_adjustment_invoice` checks each SKU against the live pricebook before the write. It fails closed if any SKU cannot be verified, matches by pricebook code only (not display name), and sends the resolved code.
- `get_form_submission` requires both `formId` and `submissionId`. It was listed as unavailable in 0.1.x.
- Held back: `assign_technicians` is not registered in 0.2.0. ServiceTitan's appointment-assignment request contract (path and body field names) is not yet verified against a live tenant, and the two-step unassign/assign is not atomic.

### Fixed

- OAuth login and consent state moved from KV (eventually consistent) to a Durable Object, so a sign-in no longer fails on a stale read.
- `list_estimates_job` reports `pagination` (`has_more`, `next_page`, `complete`) instead of silently truncating, and rejects malformed pages.
- Tools-list compaction fails soft and logs a warning if the MCP SDK internals it depends on change.
- Production dependency advisories patched: `@modelcontextprotocol/sdk` 1.32.0, `@modelcontextprotocol/client` and `@modelcontextprotocol/server` 2.3.0, `hono` 4.13.11. `npm audit --omit=dev` is clean.

### Upgrading from 0.1.x

If you use Cloudflare Access sign-in, add the `OAUTH_FLOW_STATE` Durable Object binding (class `OAuthFlowState`) and the `[[migrations]]` entry with `tag = "v2"` and `new_sqlite_classes = ["OAuthFlowState"]`. Copy both from `wrangler.toml.example` before you run `wrangler deploy`. Until you add them, the OAuth routes answer `503 oauth_not_configured`. Bearer-token `/mcp` keeps working either way. Deploys that only use `MCP_TOKEN` need no change.

## 0.1.2 (2026-09-27)

- Added `forms/`, a kit for building ServiceTitan native forms (Form 2.0) as import-ready JSON: format reference, import checklist, JSON Schema, example forms, and a Python generator and checker. It is written to be used directly by an AI assistant (`forms/SKILL.md`).

## 0.1.1 (2026-09-25)

First public release.
