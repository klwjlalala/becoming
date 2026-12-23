const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SQLITE_UTC_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/;

function validDate(value) {
  if (!DATE_RE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function validTimezoneOffset(value) {
  return Number.isInteger(value) && value >= -840 && value <= 840;
}

export function parsePastRange(searchParams) {
  const from = searchParams?.get('from') || null;
  const to = searchParams?.get('to') || null;
  const rawOffset = searchParams?.get('tz_offset');
  if (rawOffset !== null && rawOffset !== undefined && rawOffset !== '' && !/^-?\d+$/.test(rawOffset)) throw Error('Invalid history date range');
  const timezoneOffsetMinutes = rawOffset === null || rawOffset === undefined || rawOffset === '' ? 0 : Number(rawOffset);
  if ((from && !validDate(from)) || (to && !validDate(to)) || !validTimezoneOffset(timezoneOffsetMinutes)) throw Error('Invalid history date range');
  if (from && to && from > to) throw Error('Invalid history date range');
  return {from, to, timezoneOffsetMinutes};
}

function dateKey(value, timezoneOffsetMinutes = 0) {
  if (typeof value !== 'string') return '';
  if (DATE_RE.test(value)) return value;
  const normalized = SQLITE_UTC_RE.test(value) ? value.replace(' ', 'T') + 'Z' : value;
  const timestamp = Date.parse(normalized);
  if (Number.isNaN(timestamp)) return '';
  return new Date(timestamp - timezoneOffsetMinutes * 60000).toISOString().slice(0, 10);
}

function inRange(value, from, to, timezoneOffsetMinutes = 0) {
  if (!from && !to) return true;
  const date = dateKey(value, timezoneOffsetMinutes);
  if (!validDate(date)) return false;
  return (!from || date >= from) && (!to || date <= to);
}

function filterRecords(records, timestamp, from, to, timezoneOffsetMinutes) {
  return (Array.isArray(records) ? records : []).filter(record => inRange(record?.[timestamp] || record?.created_at, from, to, timezoneOffsetMinutes));
}

/**
 * Restrict a personal-history snapshot to an inclusive calendar range.
 * Goals remain visible when an entry happened during the range, even if the
 * goal itself was created earlier. This keeps a review grounded in the event
 * that actually occurred during the selected period.
 */
export function filterPastSnapshot(snapshot, {from = null, to = null, timezoneOffsetMinutes = 0} = {}) {
  if (!validTimezoneOffset(timezoneOffsetMinutes) || (from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to)) throw Error('Invalid history date range');
  const source = snapshot || {};
  if (!from && !to) {
    return {
      ...source,
      chat_archives: Array.isArray(source.chat_archives) ? source.chat_archives : []
    };
  }
  const goals = (Array.isArray(source.goals) ? source.goals : []).map(goal => {
    const entries = (Array.isArray(goal.entries) ? goal.entries : []).filter(entry => inRange(entry?.updated_at || entry?.created_at, from, to, timezoneOffsetMinutes));
    return {...goal, entries};
  }).filter(goal => inRange(goal.created_at, from, to, timezoneOffsetMinutes) || goal.entries.length > 0);
  return {
    ...source,
    learning_records: filterRecords(source.learning_records, 'updated_at', from, to, timezoneOffsetMinutes),
    practice_records: filterRecords(source.practice_records, 'completed_at', from, to, timezoneOffsetMinutes),
    fragments: filterRecords(source.fragments, 'created_at', from, to, timezoneOffsetMinutes),
    chat_archives: filterRecords(source.chat_archives, 'updated_at', from, to, timezoneOffsetMinutes),
    goals,
    meaning_explorations: filterRecords(source.meaning_explorations, 'created_at', from, to, timezoneOffsetMinutes)
  };
}
