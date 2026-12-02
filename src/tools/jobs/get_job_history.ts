import { z } from 'zod';
import { readST } from '../../st';
import { McpError } from '../../errors';
import type { ToolDef } from '../index';
import { defaultShaper } from '../../response-shape';

interface Args {
  jobId: number;
}

export const get_job_history: ToolDef<Args> = {
  isWrite: false,
  permission: "staff",
  name: 'get_job_history',
  description:
    'Get the audit-log / event timeline for a single ST job: booking events, capacity-tool usage, ' +
    'status changes, reassignments, etc. Returns the raw event list. Use for per-job audits when ' +
    'aggregate reports do not break out the signal you need. Source: live ST. Not paged: ST sends the whole timeline in one response.',
  zodSchema: {
    jobId: z.number().int().positive().describe('ST job ID'),
  },
  stEndpoint: {
    method: 'GET',
    path: '/jpm/v2/tenant/{tid}/jobs/{id}/history',
    source: 'live',
  },
  async handler(env, args, ctx) {
    const path = `/jpm/v2/tenant/${env.ST_TENANT_ID}/jobs/${args.jobId}/history`;
    // ServiceTitan answers { history: [...] } here, not the usual { data, hasMore }
    // page, and ignores page/pageSize.
    const body = await readST<{ history?: unknown } | null>(env, ctx, path);
    const history = body?.history;
    // No array means the envelope changed. Reporting that as "no events" is how
    // this tool returned an empty list for every job.
    if (!Array.isArray(history)) {
      // safeError hides upstream_error text from the caller, so log the key names for triage.
      console.error(`[get_job_history] no history array; ST sent keys: ${Object.keys(body ?? {}).join(',')}; correlation=${ctx.correlation}`);
      throw new McpError('upstream_error', `get_job_history: no \`history\` array in the ST response for ${path}`, {
        correlation: ctx.correlation,
      });
    }

    return {
      jobId: args.jobId,
      events: history,
      count: history.length,
      _source: 'live',
    };
  },
  transformResult: defaultShaper,
};
