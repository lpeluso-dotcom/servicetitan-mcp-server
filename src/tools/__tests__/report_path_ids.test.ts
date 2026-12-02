import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { st_run_report } from '../reporting/st_run_report';
import { st_report_start } from '../reporting/st_report_resumable';

// categoryId and reportId are placed in the ServiceTitan request path, where some values could point the
// request at another endpoint. The schema allows text made only of letters, digits, hyphens and underscores,
// or a number that is a positive whole number.
describe('report tools accept a category or report id only as path-safe text or a positive whole number', () => {
  const schemas = {
    st_run_report: z.object(st_run_report.zodSchema),
    st_report_start: z.object(st_report_start.zodSchema),
  };
  const base = { mode: 'run', parameters: [] }; // st_report_start has no mode; zod drops the extra key

  for (const [name, schema] of Object.entries(schemas)) {
    it(`${name} accepts numeric and slug ids`, () => {
      expect(schema.safeParse({ ...base, categoryId: 'technician-dashboard', reportId: 12345 }).success).toBe(true);
      expect(schema.safeParse({ ...base, categoryId: 10, reportId: '678' }).success).toBe(true);
    });

    it(`${name} refuses text with any other character, and numbers that are not positive whole numbers`, () => {
      for (const bad of ['x/../../crm', '..', '5/reports?x=', '%2e%2e', 'a b', 'a#b', '', 0, -1, 1.5]) {
        expect(schema.safeParse({ ...base, categoryId: bad, reportId: 1 }).success, `categoryId ${bad}`).toBe(false);
        expect(schema.safeParse({ ...base, categoryId: 1, reportId: bad }).success, `reportId ${bad}`).toBe(false);
      }
    });
  }
});
