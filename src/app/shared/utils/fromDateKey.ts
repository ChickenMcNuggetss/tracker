export function fromDateKey(dateKey: string): Date {
  return new Date(dateKey + 'T00:00:00');
}
