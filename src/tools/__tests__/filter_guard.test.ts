import { describe, it, expect, vi } from 'vitest';
import { assertRowsMatchFilter } from '../filter-guard';

describe('assertRowsMatchFilter', () => {
  it('logs the tool, field, requested and mismatching values, but no other row content, before it throws', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const rows = [{ id: 1, customerId: 100, name: 'Pat Example' }, { id: 2, customerId: 200, name: 'Sam Example' }];
    let thrown: any;
    try { assertRowsMatchFilter('some_tool', rows, 'customerId', 100, 'c1'); } catch (e) { thrown = e; }
    expect(thrown).toMatchObject({ code: 'upstream_error', correlation: 'c1' });
    // The thrown text can reach the caller (composites copy it into _failures),
    // so it carries the requested value only, never the other customer's id.
    expect(thrown.message).toContain('100');
    expect(thrown.message).not.toContain('200');
    expect(err).toHaveBeenCalledTimes(1);
    const line = String(err.mock.calls[0][0]);
    expect(line).toContain('some_tool');
    expect(line).toContain('customerId');
    expect(line).toContain('100');
    expect(line).toContain('200');
    expect(line).toContain('c1');
    expect(line).not.toContain('Example');
    err.mockRestore();
  });

  it('skips rows without the field and accepts numeric strings', () => {
    expect(() => assertRowsMatchFilter('t', [{ id: 1 }, { id: 2, customerId: '100' }], 'customerId', 100)).not.toThrow();
  });
});
