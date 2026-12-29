export function dateLabel(date: Date, lang: string, monthOnly = false): string {
  const value = new Intl.DateTimeFormat(lang, monthOnly
    ? { month: 'long', year: 'numeric' }
    : { weekday: 'long', month: 'long', day: 'numeric' }).format(date).replace(/ г\.$/, '');
  return value.charAt(0).toUpperCase() + value.slice(1);
}
