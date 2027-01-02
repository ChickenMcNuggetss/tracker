export const REQUIRED_PERIOD_STARTS = 3;

export function missingPeriodStarts(count: number): number {
  return Math.max(0, REQUIRED_PERIOD_STARTS - count);
}

export function hasForecastHistory(count: number): boolean {
  return missingPeriodStarts(count) === 0;
}
