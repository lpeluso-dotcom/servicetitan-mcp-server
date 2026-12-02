// ServiceTitan ignores query params it does not support and answers 200 with
// unfiltered rows. When a filter's value is echoed on each returned row, check
// every row and fail loudly instead of handing back someone else's records.
import { McpError } from '../errors';

/**
 * Throw `upstream_error` if any row's `field` is set and differs from `want`.
 * A row without the field is skipped (nothing to compare). `want` undefined
 * means the filter was not requested, so nothing is checked.
 */
export function assertRowsMatchFilter(
  tool: string,
  rows: readonly Record<string, unknown>[],
  field: string,
  want: number | undefined,
  correlation?: string,
): void {
  if (want === undefined) return;
  for (const row of rows) {
    const got = row[field];
    if (got === undefined || got === null || Number(got) === want) continue;
    const message = `${tool}: ServiceTitan ignored the ${field} filter (asked ${want})`;
    // The thrown text can reach the caller (customer_snapshot copies it into
    // _failures), so the other row's value goes to the operator log only, with
    // the correlation id to match it to the caller's error. No other row content.
    console.error(`[filter-guard] ${message}; a row has ${String(got)}; correlation=${correlation ?? 'none'}`);
    throw new McpError('upstream_error', message, { correlation });
  }
}
