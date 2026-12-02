import { z } from 'zod';
import { readSTPaged } from '../../st';
import type { ToolDef } from '../index';
import { defaultShaper } from '../../response-shape';
import { assertRowsMatchFilter } from '../filter-guard';
import { configuredTimeZone, zonedDateParts } from '../jobs/list_jobs_today.impl';

interface Args { windowDays: number; customerId?: number; page?: number; pageSize?: number }


const ESSENTIAL_FIELDS = [
  'id', 'status', 'customerId', 'locationId', 'membershipTypeId',
  'businessUnitId', 'from', 'to', 'duration', 'billingFrequency',
  'followUpStatus', 'cancellationDate', 'nextScheduledBillDate',
] as const;

function trim(m: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of ESSENTIAL_FIELDS) out[k] = m[k];
  return out;
}

// ServiceTitan's memberships list has no end-date filter, so the window is
// applied here over a scan of every Active membership, then paged locally.
// 40 pages of 250 = 10,000 rows, so a full scan makes up to 40 ServiceTitan
// reads; passing customerId keeps it to one or two. A 250-row page (about 2 KB
// a row) is about half the 1 MB per-read limit in src/request-budget.ts.
const SCAN_PAGE_SIZE = 250;
const SCAN_MAX_PAGES = 40;

const ymd = (p: { y: number; m: number; d: number }) =>
  `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;

// A membership's end date as a calendar date in the tenant's time zone, or
// undefined if `to` does not parse (the row is then left out). An instant at
// exactly midnight UTC (how a date-only value is stored) is a calendar date
// already: its UTC date is used, since reading it in a zone west of UTC would
// shift it to the previous day. Any other instant is converted to the tenant's date.
// Known limits: an offset timestamp that happens to equal midnight UTC is read as
// the UTC date, and Date.parse rolls a day 29-31 a month lacks into the next month.
function endDay(to: unknown, tz: string): string | undefined {
  if (typeof to !== 'string') return undefined;
  const t = Date.parse(to);
  if (!Number.isFinite(t)) return undefined;
  const at = new Date(t);
  return t % 86_400_000 === 0 ? at.toISOString().slice(0, 10) : ymd(zonedDateParts(at, tz));
}

export const list_memberships_expiring: ToolDef<Args> = {
  isWrite: false,
  permission: "staff",
  name: 'list_memberships_expiring',
  description: 'List active memberships whose end date (`to`) falls in the window, soonest first. The window is whole calendar days in the tenant time zone (ST_TIMEZONE): today through today + windowDays, both included. An end date at exactly midnight UTC is read as that calendar date; any other timestamp is converted to the tenant time zone. ServiceTitan cannot filter by end date, so every call (each page request too) scans all Active memberships, up to 10,000 in 40 reads, and applies the window itself; `_scanned` is the number of rows read. A scan that stops at that cap is reported in `_warnings`; then `total_in_window` may be low and `has_more` may be false although more exist. An upstream_error that repeats on one retry may mean ServiceTitan ignored the customer filter: stop and give the operator the correlation ID. Response is trimmed to essential fields. Source: live ST. Default page size 50, max 100 (capped to keep response under the MCP token limit).',
  zodSchema: {
    windowDays: z.number().int().positive().max(3650).describe('Calendar days ahead to look, counting from today in the tenant time zone (e.g. 30 = ending today through 30 days from today). Max 3650.'),
    customerId: z.number().int().positive().optional().describe('Filter by customer ID'),
    page: z.number().int().positive().default(1).describe('Page number'),
    pageSize: z.number().int().positive().max(100).default(50).describe('Page size, max 100 (capped to keep response under MCP token limit)'),
  },
  stEndpoint: { method: 'GET', path: '/memberships/v2/tenant/{tid}/memberships', source: 'live' },
  async handler(env, args, { actor, correlation }) {
    // Whole calendar days in the tenant's time zone: today through today + windowDays.
    const tz = configuredTimeZone(env);
    const today = zonedDateParts(new Date(), tz);
    const firstDay = ymd(today);
    const lastDay = new Date(Date.UTC(today.y, today.m - 1, today.d + args.windowDays)).toISOString().slice(0, 10);
    const page = args.page ?? 1;
    const pageSize = args.pageSize ?? 50;

    // ServiceTitan takes `customerIds` (plural) and ignores `customerId`.
    const scan = await readSTPaged<Record<string, unknown>>(
      env,
      { actor, correlation },
      `/memberships/v2/tenant/000000000/memberships`,
      { status: 'Active', customerIds: args.customerId },
      { pageSize: SCAN_PAGE_SIZE, maxPages: SCAN_MAX_PAGES },
    );
    assertRowsMatchFilter('list_memberships_expiring', scan.rows, 'customerId', args.customerId, correlation);

    const inWindow = scan.rows
      .filter((m) => m.status === 'Active')
      .map((m) => ({ m, day: endDay(m.to, tz) }))
      .filter((x): x is { m: Record<string, unknown>; day: string } => x.day !== undefined && x.day >= firstDay && x.day <= lastDay)
      .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
      .map((x) => x.m);
    const start = (page - 1) * pageSize;

    return {
      memberships: inWindow.slice(start, start + pageSize).map(trim),
      windowDays: args.windowDays,
      total_in_window: inWindow.length,
      has_more: start + pageSize < inWindow.length,
      page,
      _scanned: scan.rows.length,
      _source: 'live',
      ...(scan.hitCap
        ? { _warnings: [`membership_scan_capped: read ${scan.rows.length} membership rows (asked ServiceTitan for status Active) in ${scan.pagesFetched} pages and stopped at the cap; expiring memberships past that point are missing, so total_in_window may be low and has_more may be false although more exist`] }
        : {}),
    };
  },
  transformResult: defaultShaper,
};
