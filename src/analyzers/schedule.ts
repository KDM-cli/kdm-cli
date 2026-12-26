const months = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const days = 'sun mon tue wed thu fri sat'.split(' ');

export function validSchedule(schedule: string) {
  const value = schedule.trim();
  if (/^@(yearly|annually|monthly|weekly|daily|midnight|hourly)$/.test(value)) return true;
  if (/^@every (?:\d+(?:\.\d+)?(?:ns|us|µs|ms|s|m|h))+$/.test(value)) return true;
  const fields = value.toLowerCase().split(/\s+/);
  return (
    fields.length === 5 &&
    fields.every((field, i) => {
      const min = i === 2 || i === 3 ? 1 : 0;
      const max = [59, 23, 31, 12, 6][i];
      const number = (s: string) =>
        /^\d+$/.test(s) ? Number(s) : i === 3 ? months.indexOf(s) + 1 : i === 4 ? days.indexOf(s) : -1;
      return field.split(',').every((part) => {
        const [range, step, ...extra] = part.split('/');
        if (extra.length || (step !== undefined && (!/^\d+$/.test(step) || Number(step) < 1))) return false;
        if (range === '*' || range === '?') return true;
        const [a, b = a, ...rest] = range.split('-');
        return !rest.length && number(a) >= min && number(a) <= number(b) && number(b) <= max;
      });
    })
  );
}
