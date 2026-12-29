import type { FlowIntensity, MoodKey, SymptomKey } from './tracker-db';

export function isOneOf<T extends string>(value: unknown, options: readonly T[]): value is T {
  return typeof value === 'string' && options.some((option) => option === value);
}

export function isDateKey(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

export const validNote = (value: string) => new TextEncoder().encode(value).length <= 16384;

export function hasValidLogFields(row: Record<string, unknown>): row is Record<string, unknown> & {
  flowIntensity: FlowIntensity; mood: MoodKey; symptoms: SymptomKey[];
  sexualActivity: boolean; vaginalDischarge: boolean; notes: string;
} {
  const symptoms = row['symptoms'];
  return isOneOf(row['flowIntensity'], ['none', 'light', 'medium', 'heavy']) &&
    isOneOf(row['mood'], ['happy', 'calm', 'sensitive', 'low', 'irritated']) &&
    Array.isArray(symptoms) && symptoms.every((value: unknown) =>
      isOneOf(value, ['cramps', 'headache', 'bloating', 'acne', 'tender', 'fatigue'])) &&
    new Set(symptoms).size === symptoms.length && typeof row['sexualActivity'] === 'boolean' &&
    typeof row['vaginalDischarge'] === 'boolean' && typeof row['notes'] === 'string' &&
    validNote(row['notes']);
}
