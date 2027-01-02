import { addDays } from 'date-fns';
import { isDateKey } from '../../../core/db/domain-validation';
import { localKey } from '../../../core/services/day-selection.service';
import { fromDateKey } from '../../utils/fromDateKey';

export interface PeriodRange { start: string; end: string }
export type RangeError = 'invalid' | 'future' | 'overlap' | 'limit';
export const EARLIEST_PERIOD_DAY = '1900-01-01';
export const MAX_PERIOD_RANGES = 3;

export function orderedRange(first: string, second: string): PeriodRange {
  return first <= second ? { start: first, end: second } : { start: second, end: first };
}

export function validatePeriodRange(range: PeriodRange, existing: readonly PeriodRange[], today: string): RangeError | null {
  if (!isDateKey(range.start) || !isDateKey(range.end) || range.start < EARLIEST_PERIOD_DAY || range.end < range.start) return 'invalid';
  if (range.end > today) return 'future';
  if (existing.length >= MAX_PERIOD_RANGES) return 'limit';
  const before = localKey(addDays(fromDateKey(range.start), -1));
  const after = localKey(addDays(fromDateKey(range.end), 1));
  return existing.some(item => item.start <= after && item.end >= before) ? 'overlap' : null;
}

export function sortPeriodRanges(ranges: readonly PeriodRange[]): PeriodRange[] {
  return [...ranges].sort((a, b) => b.start.localeCompare(a.start));
}

export function expandPeriodRange(range: PeriodRange): string[] {
  if (!isDateKey(range.start) || !isDateKey(range.end) || range.start > range.end) throw new RangeError('Invalid period range');
  const dates: string[] = [];
  for (let day = fromDateKey(range.start);; day = addDays(day, 1)) {
    const key = localKey(day);
    dates.push(key);
    if (key === range.end) break;
  }
  return dates;
}

/** Derive disjoint periods from already stored, inclusive day keys. */
export function rangesFromDays(keys: readonly string[]): PeriodRange[] {
  const sorted = [...new Set(keys)].sort();
  const ranges: PeriodRange[] = [];
  for (const key of sorted) {
    if (!isDateKey(key)) throw new RangeError('Invalid period day');
    const last = ranges.at(-1);
    if (last && localKey(addDays(fromDateKey(last.end), 1)) === key) last.end = key;
    else ranges.push({ start: key, end: key });
  }
  return ranges;
}
