const siteCalendar = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Manila',
  year: 'numeric', month: '2-digit', day: '2-digit',
});
export function todayAtSite() {
  const parts = Object.fromEntries(siteCalendar.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export const neededByError = 'Choose a needed-by date that is today or later.';

export function isCurrentNeededBy(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= todayAtSite();
}

export function formatNeededBy(value: string) {
  if (!value) return '—';
  const [year, month, day] = value.slice(0, 10).split('-');
  return `${day}/${month}/${year}`;
}
