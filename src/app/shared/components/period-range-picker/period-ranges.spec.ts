import { describe, expect, it } from 'vitest';
import { expandPeriodRange, orderedRange, sortPeriodRanges, validatePeriodRange } from './period-ranges';

describe('period ranges', () => {
  it('orders reverse selections and expands inclusive dates across leap day and the year boundary', () => {
    expect(expandPeriodRange(orderedRange('2024-03-01', '2024-02-28'))).toEqual(['2024-02-28', '2024-02-29', '2024-03-01']);
    expect(expandPeriodRange(orderedRange('2026-12-31', '2027-01-01'))).toEqual(['2026-12-31', '2027-01-01']);
    expect(expandPeriodRange(orderedRange('2026-12-01', '2026-12-01'))).toEqual(['2026-12-01']);
  });

  it('rejects invalid, future, overlapping, adjacent and fourth periods', () => {
    const existing = [{ start: '2026-11-03', end: '2026-11-07' }];
    const check = (start: string, end: string) => validatePeriodRange({ start, end }, existing, '2026-12-25');
    expect(check('2026-02-30', '2026-03-01')).toBe('invalid');
    expect(check('1899-12-31', '1900-01-01')).toBe('invalid');
    expect(check('2026-12-25', '2026-12-26')).toBe('future');
    expect(check('2026-11-01', '2026-11-02')).toBe('overlap');
    expect(check('2026-11-07', '2026-11-09')).toBe('overlap');
    expect(check('2026-11-09', '2026-11-10')).toBeNull();
    expect(validatePeriodRange({ start: '2026-12-01', end: '2026-12-05' }, [...existing, ...existing, ...existing], '2026-12-25')).toBe('limit');
  });

  it('sorts newest first without mutating its input', () => {
    const ranges = [{ start: '2026-10-06', end: '2026-10-10' }, { start: '2026-12-01', end: '2026-12-05' }];
    expect(sortPeriodRanges(ranges)[0].start).toBe('2026-12-01');
    expect(ranges[0].start).toBe('2026-10-06');
  });
});
