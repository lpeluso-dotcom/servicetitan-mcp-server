// ServiceTitan's memberships list takes `customerIds` (plural). It ignores
// `customerId` and answers 200 with the tenant-wide list. It also has no
// end-date filter, so `activeThroughOnOrAfter` / `activeThroughBefore` were
// ignored too and every Active membership came back as "expiring".
import { describe, it, expect, vi, afterEach } from 'vitest';
import { z } from 'zod';
import { get_customer_membership } from '../crm/get_customer_membership';
import { list_memberships_active } from '../memberships/list_memberships_active';
import { list_memberships_expiring } from '../memberships/list_memberships_expiring';

const CTX = { actor: 'vitest', correlation: 'test-corr' };
const DAY = 24 * 60 * 60 * 1000;

function makeEnv(fetchImpl: (url: string) => Promise<Response>): any {
  return { ST_TENANT_ID: '000000000', ST_TRANSPORT: { fetch: vi.fn(fetchImpl) } };
}

function page(data: unknown[], hasMore = false) {
  return async () => new Response(JSON.stringify({ data, hasMore }), { status: 200 });
}

/** Query params of each ServiceTitan call the transport was asked to make. */
function stQueries(env: any): URLSearchParams[] {
  return env.ST_TRANSPORT.fetch.mock.calls.map(([u]: [string]) => {
    const ep = new URL(u).searchParams.get('endpoint') ?? '';
    return new URLSearchParams(ep.includes('?') ? ep.slice(ep.indexOf('?') + 1) : '');
  });
}

describe('get_customer_membership', () => {
  it('sends customerIds, never customerId', async () => {
    const env = makeEnv(page([{ id: 1, customerId: 100, status: 'Active' }]));
    const out: any = await get_customer_membership.handler(env, { customerId: 100 }, CTX);
    const [q] = stQueries(env);
    expect(q.get('customerIds')).toBe('100');
    expect(q.has('customerId')).toBe(false);
    expect(out.memberships).toEqual([{ id: 1, customerId: 100, status: 'Active' }]);
  });

  it("fails loudly when ServiceTitan returns another customer's membership", async () => {
    const env = makeEnv(page([{ id: 1, customerId: 100 }, { id: 2, customerId: 200 }]));
    await expect(get_customer_membership.handler(env, { customerId: 100 }, CTX))
      .rejects.toMatchObject({ code: 'upstream_error' });
  });
});

describe('get_customer_membership active flag', () => {
  // ServiceTitan's own `active` param is a soft-delete flag (active=false
  // returns deleted rows only), so the tool maps its `active` to the status enum.
  it('active:true asks for status=Active, never sends active, and re-checks status', async () => {
    const env = makeEnv(page([{ id: 1, customerId: 100, status: 'Active' }, { id: 2, customerId: 100, status: 'Expired' }]));
    const out: any = await get_customer_membership.handler(env, { customerId: 100, active: true }, CTX);
    const [q] = stQueries(env);
    expect(q.get('status')).toBe('Active');
    expect(q.has('active')).toBe(false);
    expect(out.memberships.map((m: any) => m.id)).toEqual([1]);
    expect(out._filtered).toEqual({ received: 2, kept: 1 });
  });

  it('passes ServiceTitan hasMore through as has_more (one page is read)', async () => {
    const more: any = await get_customer_membership.handler(makeEnv(page([{ id: 1, customerId: 100 }], true)), { customerId: 100 }, CTX);
    expect(more.has_more).toBe(true);
    expect(more._filtered).toBeUndefined();
    const done: any = await get_customer_membership.handler(makeEnv(page([])), { customerId: 100 }, CTX);
    expect(done.has_more).toBe(false);
  });

  it.each([false, undefined])('active:%s returns every status and sends neither active nor status', async (active) => {
    const env = makeEnv(page([{ id: 1, customerId: 100, status: 'Active' }, { id: 2, customerId: 100, status: 'Expired' }]));
    const out: any = await get_customer_membership.handler(env, { customerId: 100, active }, CTX);
    const [q] = stQueries(env);
    expect(q.has('active')).toBe(false);
    expect(q.has('status')).toBe(false);
    expect(out.memberships.map((m: any) => m.id)).toEqual([1, 2]);
  });
});

describe('list_memberships_active', () => {
  it('refuses locationId with a validation error the caller can read, before any ServiceTitan call', async () => {
    const env = makeEnv(page([]));
    await expect(list_memberships_active.handler(env, { locationId: 7 }, CTX))
      .rejects.toMatchObject({ code: 'validation_error', message: expect.stringContaining('locationId') });
    expect(env.ST_TRANSPORT.fetch).not.toHaveBeenCalled();
  });

  it('sends customerIds, never customerId', async () => {
    const env = makeEnv(page([{ id: 1, customerId: 100, status: 'Active' }]));
    await list_memberships_active.handler(env, { customerId: 100 }, CTX);
    const [q] = stQueries(env);
    expect(q.get('customerIds')).toBe('100');
    expect(q.has('customerId')).toBe(false);
  });

  it("fails loudly when ServiceTitan returns another customer's membership", async () => {
    const env = makeEnv(page([{ id: 2, customerId: 200, status: 'Active' }]));
    await expect(list_memberships_active.handler(env, { customerId: 100 }, CTX))
      .rejects.toMatchObject({ code: 'upstream_error' });
  });
});

describe('list_memberships_expiring', () => {
  const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString();

  it('sends customerIds and no end-date params ServiceTitan does not support', async () => {
    const env = makeEnv(page([]));
    await list_memberships_expiring.handler(env, { windowDays: 30, customerId: 100 }, CTX);
    const [q] = stQueries(env);
    expect(q.get('customerIds')).toBe('100');
    expect(q.has('customerId')).toBe(false);
    expect(q.has('activeThroughOnOrAfter')).toBe(false);
    expect(q.has('activeThroughBefore')).toBe(false);
  });

  it('applies the window itself: only Active rows whose `to` falls in the next N days, soonest first', async () => {
    const env = makeEnv(page([
      { id: 1, status: 'Active', to: iso(20) },
      { id: 2, status: 'Active', to: iso(90) },   // after the window
      { id: 3, status: 'Active', to: iso(-5) },   // already ended
      { id: 4, status: 'Active', to: iso(3) },
      { id: 5, status: 'Expired', to: iso(10) }, // not Active
      { id: 6, status: 'Active', to: null },      // no end date
    ]));
    const out: any = await list_memberships_expiring.handler(env, { windowDays: 30 }, CTX);
    expect(out.memberships.map((m: any) => m.id)).toEqual([4, 1]);
    expect(out.total_in_window).toBe(2);
    expect(out.has_more).toBe(false);
  });

  it('scans every page before filtering, then pages the window locally', async () => {
    let call = 0;
    const env = makeEnv(async () => {
      call += 1;
      const data = call === 1
        ? [{ id: 1, status: 'Active', to: iso(5) }, { id: 2, status: 'Active', to: iso(200) }]
        : [{ id: 3, status: 'Active', to: iso(2) }];
      return new Response(JSON.stringify({ data, hasMore: call === 1 }), { status: 200 });
    });
    const out: any = await list_memberships_expiring.handler(env, { windowDays: 30, page: 1, pageSize: 1 }, CTX);
    expect(call).toBe(2);
    expect(out.memberships.map((m: any) => m.id)).toEqual([3]);
    expect(out.total_in_window).toBe(2);
    expect(out.has_more).toBe(true);
    expect(out._partial).toBeUndefined();
  });

  it("fails loudly when ServiceTitan returns another customer's membership", async () => {
    const env = makeEnv(page([{ id: 2, customerId: 200, status: 'Active', to: iso(5) }]));
    await expect(list_memberships_expiring.handler(env, { windowDays: 30, customerId: 100 }, CTX))
      .rejects.toMatchObject({ code: 'upstream_error' });
  });

  it('scans in pages of 250 and reports a capped scan in _warnings (40 pages, 10,000 rows)', async () => {
    const env = makeEnv(async () => new Response(JSON.stringify({ data: [{ id: 1, status: 'Active', to: iso(5) }], hasMore: true }), { status: 200 }));
    const out: any = await list_memberships_expiring.handler(env, { windowDays: 30 }, CTX);
    const qs = stQueries(env);
    expect(qs).toHaveLength(40);
    expect(qs[0].get('pageSize')).toBe('250');
    expect(out._partial).toBeUndefined();
    expect(out._warnings).toEqual([expect.stringMatching(/^membership_scan_capped: /)]);
  });

  it('caps windowDays at 3650 in the input schema', () => {
    const schema = z.object(list_memberships_expiring.zodSchema);
    expect(schema.safeParse({ windowDays: 3650 }).success).toBe(true);
    expect(schema.safeParse({ windowDays: 3651 }).success).toBe(false);
  });

  it('has no _warnings when the scan finishes', async () => {
    const out: any = await list_memberships_expiring.handler(makeEnv(page([])), { windowDays: 30 }, CTX);
    expect(out._warnings).toBeUndefined();
  });
});

// The window is whole calendar days in the tenant's time zone (ST_TIMEZONE),
// from today through today + windowDays. 'now' here is 10:00 in Chicago on
// 2026-06-15, so day N for windowDays=30 is 2026-07-15.
describe('list_memberships_expiring window edges', () => {
  afterEach(() => { vi.useRealTimers(); });

  async function idsInWindow(rows: Record<string, unknown>[], now = '2026-06-15T15:00:00Z') {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(now));
    const env = makeEnv(page(rows.map((r) => ({ status: 'Active', ...r }))));
    env.ST_TIMEZONE = 'America/Chicago';
    const out: any = await list_memberships_expiring.handler(env, { windowDays: 30 }, CTX);
    return out.memberships.map((m: any) => m.id);
  }

  it('includes a membership that ends today, even though that instant has passed', async () => {
    expect(await idsInWindow([{ id: 1, to: '2026-06-15T00:00:00Z' }, { id: 2, to: '2026-06-15' }])).toEqual([1, 2]);
  });

  it('excludes a membership that ended yesterday', async () => {
    expect(await idsInWindow([{ id: 1, to: '2026-06-14T00:00:00Z' }])).toEqual([]);
  });

  it('includes a membership that ends on day N', async () => {
    expect(await idsInWindow([{ id: 1, to: '2026-07-15T00:00:00Z' }, { id: 2, to: '2026-07-15T23:30:00-05:00' }])).toEqual([1, 2]);
  });

  it('excludes a membership that ends on day N+1', async () => {
    expect(await idsInWindow([{ id: 1, to: '2026-07-16T00:00:00Z' }])).toEqual([]);
  });

  it('reads a +00:00 midnight the same as a Z midnight: day 0 included, day N+1 excluded', async () => {
    expect(await idsInWindow([{ id: 1, to: '2026-06-15T00:00:00+00:00' }, { id: 2, to: '2026-07-16T00:00:00+00:00' }])).toEqual([1]);
  });

  // '2026-06-45' sorts inside the window as text, so only parsing excludes it.
  it('excludes an impossible date and keeps date-only values working', async () => {
    expect(await idsInWindow([{ id: 1, to: '2026-06-45' }, { id: 2, to: '2026-07-15' }, { id: 3, to: '2026-07-16' }])).toEqual([2]);
  });

  it("uses the tenant's date, not the UTC date, for today", async () => {
    // 03:00 UTC on the 16th is still the 15th in Chicago.
    expect(await idsInWindow([{ id: 1, to: '2026-06-15T00:00:00Z' }], '2026-06-16T03:00:00Z')).toEqual([1]);
  });
});
