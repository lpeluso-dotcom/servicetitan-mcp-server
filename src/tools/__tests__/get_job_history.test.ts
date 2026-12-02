import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { get_job_history } from '../jobs/get_job_history';

// ServiceTitan answers this endpoint with { history: [...] }, not the usual
// { data, hasMore } page, and does not page it.
function fakeEnv(payload: unknown, status = 200) {
  const fetcher = vi.fn(async () => new Response(JSON.stringify(payload), { status }));
  return {
    ST_TENANT_ID: '000000000',
    ST_TRANSPORT: { fetch: fetcher },
    LEGACY_TEST_KEY: 'k',
  } as any;
}

const CTX = { actor: 'test', correlation: 'c1' };

describe('get_job_history', () => {
  it('returns the events from the `history` envelope', async () => {
    const env = fakeEnv({
      history: [
        { id: 1, eventType: 'Job Booked', date: '2026-04-28T10:00:00Z', employeeId: 10 },
        { id: 2, eventType: 'Technician Dispatched', date: '2026-04-28T10:01:00Z', employeeId: 11 },
      ],
    });
    const out = (await get_job_history.handler(env, { jobId: 12345 }, CTX)) as any;
    expect(out).toEqual({
      jobId: 12345,
      events: [
        { id: 1, eventType: 'Job Booked', date: '2026-04-28T10:00:00Z', employeeId: 10 },
        { id: 2, eventType: 'Technician Dispatched', date: '2026-04-28T10:01:00Z', employeeId: 11 },
      ],
      count: 2,
      _source: 'live',
    });
  });

  it('returns an empty list when the job has no events', async () => {
    const out = (await get_job_history.handler(fakeEnv({ history: [] }), { jobId: 12345 }, CTX)) as any;
    expect(out.events).toEqual([]);
    expect(out.count).toBe(0);
  });

  it('hits the job-history endpoint with no query string', async () => {
    const env = fakeEnv({ history: [] });
    await get_job_history.handler(env, { jobId: 11111111 }, CTX);
    const calledUrl = (env.ST_TRANSPORT.fetch as any).mock.calls[0][0] as string;
    expect(new URL(calledUrl).searchParams.get('endpoint')).toBe('/jpm/v2/tenant/000000000/jobs/11111111/history');
  });

  it('takes jobId as its only input', () => {
    expect(Object.keys(get_job_history.zodSchema)).toEqual(['jobId']);
    expect(z.object(get_job_history.zodSchema).safeParse({}).success).toBe(false);
  });

  // An unexpected envelope must not look like "no events", which is how the
  // tool returned an empty list for every job when it read `data`.
  it.each([
    ['a { data } page', { data: [{ id: 1 }], hasMore: false }],
    ['history: null', { history: null }],
    ['a null body', null],
  ])('fails loudly with upstream_error on %s', async (_label, payload) => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(get_job_history.handler(fakeEnv(payload), { jobId: 12345 }, CTX))
      .rejects.toMatchObject({ code: 'upstream_error', correlation: 'c1' });
    expect(String(err.mock.calls[0][0])).toContain('c1');
    err.mockRestore();
  });

  it('throws McpError on upstream failure', async () => {
    const env = fakeEnv('', 503);
    await expect(
      get_job_history.handler(env, { jobId: 12345 }, CTX),
    ).rejects.toThrow(/readST 503 on \/jpm\/v2\/tenant\/000000000\/jobs\/12345\/history/);
  });
});
