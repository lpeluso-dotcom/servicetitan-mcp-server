import { z } from 'zod';
import { authHeaders } from '../../auth';
import { gatherFetchesWithTruncation, stReadGuarded, tagged } from './composite-helpers';
import type { ToolDef } from '../types';
import { PUBLIC_TENANT_ID_PLACEHOLDER } from '../../tenant';
import { excludeFields, limitArrays } from '../../response-shape';
import type { Env } from '../../env';
import { assertRowsMatchFilter } from '../filter-guard';

interface Args { customerId: number }

type Row = Record<string, unknown>;

// A body that is not JSON fails with the class gatherFetchesWithTruncation uses.
const parseJson = async <T>(r: Response): Promise<T> =>
  r.json<T>().catch((e: unknown) => { throw tagged('JSONParseError', e instanceof Error ? e.message : String(e)); });

// Read one ServiceTitan list and fail if any row's `field` is not `want`, which
// means ServiceTitan ignored the filter. A non-OK response passes through so the
// fanout reports it as that section's HTTP failure.
async function readChecked(
  env: Env, h: Record<string, string>, endpoint: string, signal: AbortSignal,
  field: string, want: number, correlation: string,
): Promise<Response> {
  const resp = await stReadGuarded(env, h, endpoint, signal);
  if (!resp.ok) return resp;
  const body = await parseJson<{ data?: Row[]; hasMore?: boolean }>(resp);
  assertRowsMatchFilter('customer_snapshot', body.data ?? [], field, want, correlation);
  return Response.json(body);
}

// ServiceTitan's estimates list has no customer filter (it ignores
// `customerId` and returns the whole tenant) but honors `locationId`. So
// estimates are read per customer location, and rows at that location billed
// to another customer (or carrying no customer) are dropped and counted in
// `warnings`. Only the first locations are read: the section is then marked
// truncated and, once the estimates reads succeed, `warnings` says how many
// locations were not read (or that the count is unknown when the locations
// list itself has more pages).
const ESTIMATE_LOCATIONS_MAX = 10;

async function estimatesForCustomer(
  env: Env, h: Record<string, string>, tenant: string, customerId: number,
  locations: Promise<Response>, correlation: string, signal: AbortSignal, warnings: string[],
): Promise<Response> {
  const loc = (await locations).clone();
  if (!loc.ok) {
    throw tagged('DependencyError', `locations read failed (${loc.status}), so estimates cannot be scoped to the customer`);
  }
  const body = await parseJson<{ data?: Row[]; hasMore?: boolean }>(loc);
  // Accept a numeric-string id, the way estimate customerIds are compared.
  const listed = body.data ?? [];
  const ids = listed.map((l) => Number(l.id)).filter((id) => Number.isSafeInteger(id) && id > 0);
  const scoped = ids.slice(0, ESTIMATE_LOCATIONS_MAX);
  // Locations past the cap plus any without a usable id: none of them are read.
  const skipped = listed.length - scoped.length;
  let hasMore = body.hasMore === true || skipped > 0;
  const pages = await Promise.all(scoped.map((id) =>
    readChecked(env, h, `/sales/v2/tenant/${tenant}/estimates?locationId=${id}`, signal, 'locationId', id, correlation)));
  const estimates: Row[] = [];
  let dropped = 0;
  for (const r of pages) {
    if (!r.ok) return r;
    const page = await parseJson<{ data?: Row[]; hasMore?: boolean }>(r);
    if (page.hasMore === true) hasMore = true;
    for (const e of page.data ?? []) {
      // Compare the way the row guard does, so a numeric-string id still matches.
      if (Number(e.customerId) === customerId) estimates.push(e);
      else dropped += 1;
    }
  }
  // Only now, with estimates data to return, report the locations not read.
  if (skipped > 0) {
    warnings.push(`estimates_locations_skipped: ${skipped} location(s) not read (estimates are read for the first ${ESTIMATE_LOCATIONS_MAX} locations with a usable id)`);
  }
  if (body.hasMore === true) {
    warnings.push('estimates_locations_more_pages: the locations list has more pages, so an unknown number of further locations were not read for estimates');
  }
  if (dropped > 0) {
    warnings.push(`estimates_rows_dropped: ${dropped} estimate row(s) at this customer's locations belong to another customer or carry no customer`);
  }
  return Response.json({ data: estimates, hasMore });
}

// Fires its section reads in parallel. Nothing is cached: a failed or truncated arm is
// retried on the next call, so a partial snapshot is never served as fresh.
export const customer_snapshot: ToolDef<Args> = {
  isWrite: false,
  permission: 'staff',
  name: 'customer_snapshot',
  description: 'Composite: returns a full customer snapshot (customer details, locations, jobs, memberships, estimates, and invoices) in a single call. Reads ServiceTitan in parallel. The memberships section lists Active memberships only. Estimates are read per customer location because ServiceTitan has no customer filter on estimates: only the first 10 locations with a usable id are read, and estimate rows for another customer are dropped and counted in `_warnings`. If one read fails, the rest still return: `_partial` is true and `_failures` names the failed section, whose value is null. If ServiceTitan ignores the location filter on estimates, or returns another customer\'s membership, the `_failures` message says the filter was ignored: do not retry (unlike the standalone membership tools, whose error is generic, this message already names the cause); give the operator the response\'s `correlation` value. A result too large to return inline comes back as a summary, and the same ID is in its `_result_id`. `_truncated` names any section ServiceTitan reported more pages for (page one only); for estimates it can also mean some locations were not read, and `_warnings` then gives the count, says the count is unknown when the locations list has more pages, or both. Long lists are shortened in the response (25 jobs, invoices and estimates; 10 locations), and `jobs_truncated`, `invoices_truncated`, `estimates_truncated` or `locations_truncated` gives the original length. Source: live ST.',
  stEndpoint: { method: 'GET', path: '/crm/v2/tenant/{tid}/customers/{id}', source: 'live' },
  zodSchema: {
    customerId: z.number().int().positive().describe('ST customer ID'),
  },
  // Every fanout payload is z.unknown() on purpose: a sub-result is null on
  // partial failure, and each success shape is a raw ST resource (object) or
  // list (array) depending on the endpoint. A strict type here would reject
  // exactly the partial-failure case this composite exists to report.
  // transformResult (limitArrays + excludeFields) may also add
  // `${key}_truncated` keys, which the default (non-strict) object schema
  // tolerates without declaring them.
  outputSchema: {
    customerId: z.number(),
    customer: z.unknown().optional(),
    locations: z.unknown().optional(),
    jobs: z.unknown().optional(),
    memberships: z.unknown().optional(),
    estimates: z.unknown().optional(),
    invoices: z.unknown().optional(),
    _partial: z.boolean().optional(),
    _failures: z.array(z.unknown()).optional(),
    _truncated: z.array(z.string()).optional(),
    _warnings: z.array(z.string()).optional(),
    _composite: z.string().optional(),
    _source: z.string().optional(),
    correlation: z.string().optional(),
  },
  async handler(env, args, { actor, correlation }) {
    const { customerId } = args;
    const h = authHeaders(env, correlation, actor);
    const tenant = PUBLIC_TENANT_ID_PLACEHOLDER;
    const signal = AbortSignal.timeout(15_000);

    const warnings: string[] = [];
    // The estimates arm reads the locations response too, so each takes a clone.
    const locations = stReadGuarded(env, h, `/crm/v2/tenant/${tenant}/locations?customerId=${customerId}`, signal);

    const fanout = await gatherFetchesWithTruncation([
      { name: 'customer',    promise: stReadGuarded(env, h, `/crm/v2/tenant/${tenant}/customers/${customerId}`, signal) },
      { name: 'locations',   promise: locations.then((r) => r.clone()) },
      { name: 'jobs',        promise: stReadGuarded(env, h, `/jpm/v2/tenant/${tenant}/jobs?customerId=${customerId}`, signal) },
      // The memberships list takes `customerIds` (plural) and ignores `customerId`.
      { name: 'memberships', promise: readChecked(env, h, `/memberships/v2/tenant/${tenant}/memberships?customerIds=${customerId}&status=Active`, signal, 'customerId', customerId, correlation) },
      { name: 'estimates',   promise: estimatesForCustomer(env, h, tenant, customerId, locations, correlation, signal, warnings) },
      { name: 'invoices',    promise: stReadGuarded(env, h, `/accounting/v2/tenant/${tenant}/invoices?customerId=${customerId}`, signal) },
    ]);

    // Memberships need a client-side re-filter: ServiceTitan's status filter is unreliable.
    const membershipsRaw = fanout.results.memberships;
    const memberships = Array.isArray(membershipsRaw)
      ? (membershipsRaw as Record<string, unknown>[]).filter((m) => m.status === 'Active')
      : membershipsRaw;

    return {
      customerId,
      _partial: fanout.partial,
      _failures: fanout.failures,
      customer: fanout.results.customer,
      locations: fanout.results.locations,
      jobs: fanout.results.jobs,
      memberships,
      estimates: fanout.results.estimates,
      invoices: fanout.results.invoices,
      // Name every list section ServiceTitan reported more pages for, so a
      // page-one answer is disclosed instead of served as the whole set.
      _truncated: fanout.truncated,
      ...(warnings.length > 0 ? { _warnings: warnings } : {}),
      _composite: 'customer_snapshot',
      _source: 'live',
      correlation,
    };
  },
  transformResult: (r) => limitArrays(excludeFields(r as Record<string, unknown>), {
    jobs: 25,
    invoices: 25,
    estimates: 25,
    locations: 10,
  }),
};
