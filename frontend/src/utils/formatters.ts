export function initials(name: string) {
  const words = name.trim().split(/\s+/);
  return (words[0].slice(0, 1) + (words.length > 1 ? words[words.length - 1].slice(0, 1) : '')).toUpperCase();
}

const auditClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Manila',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h12',
});

export function formatAuditTimestamp(isoString: string | null | undefined) {
  if (!isoString) return '—';
  const iso = isoString.replace(' ', 'T');
  const time = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}+08:00`;
  const date = new Date(time);
  if (Number.isNaN(date.getTime())) return '—';
  const parts = Object.fromEntries(auditClock.formatToParts(date).map(({ type, value }) => [type, value]));
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute} ${parts.dayPeriod.toUpperCase()}`;
}
