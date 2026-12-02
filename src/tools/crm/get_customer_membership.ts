import { z } from 'zod';
import { readST } from '../../st';
import type { ToolDef } from '../index';
import { defaultShaper } from '../../response-shape';
import { assertRowsMatchFilter } from '../filter-guard';

interface Args { customerId: number; active?: boolean }

export const get_customer_membership: ToolDef<Args> = {
  isWrite: false,
  permission: "staff",
  name: 'get_customer_membership',
  description: 'Get memberships for one customer, all statuses unless active=true. Returns one ServiceTitan page and has no paging input: `has_more: true` means more exist than it returned, so tell the user the list is incomplete. `_filtered` is `{ received, kept }` when the active=true re-check drops rows. An upstream_error that repeats on one retry may mean ServiceTitan ignored the customer filter: stop and give the operator the correlation ID. Source: live ST.',
  zodSchema: {
    customerId: z.number().int().positive().describe('ST customer ID'),
    active: z.boolean().optional().describe('true = only memberships with status Active; omit or false = every status'),
  },
  stEndpoint: { method: 'GET', path: '/memberships/v2/tenant/{tid}/memberships', source: 'live' },
  async handler(env, args, { actor, correlation }) {
    // ServiceTitan takes `customerIds` (plural) and ignores `customerId`,
    // which returned the tenant-wide list. Its own `active` param is the
    // soft-delete flag (active=false returns deleted rows only), so the tool's
    // `active` maps to the status enum instead.
    const query: Record<string, unknown> = { customerIds: args.customerId };
    if (args.active) query.status = 'Active';
    const data = await readST<{ data?: Record<string, unknown>[]; hasMore?: boolean }>(
      env,
      { actor, correlation },
      `/memberships/v2/tenant/000000000/memberships`,
      query,
    );
    const rows = data.data ?? [];
    assertRowsMatchFilter('get_customer_membership', rows, 'customerId', args.customerId, correlation);
    // ServiceTitan's status filter is unreliable (see list_memberships_active); re-check.
    const memberships = args.active ? rows.filter((m) => m.status === 'Active') : rows;
    return {
      memberships,
      has_more: data.hasMore === true,
      _source: 'live',
      _filtered: rows.length !== memberships.length ? { received: rows.length, kept: memberships.length } : undefined,
    };
  },
  transformResult: defaultShaper,
};
