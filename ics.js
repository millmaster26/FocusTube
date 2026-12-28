// Minimal iCalendar (.ics) parser: finds the events happening at a given moment.
// Handles UTC / TZID / floating / all-day times, DURATION, EXDATE, RECURRENCE-ID
// overrides, and RRULE with FREQ=DAILY|WEEKLY|MONTHLY|YEARLY, INTERVAL, COUNT,
// UNTIL, BYDAY and BYMONTHDAY — enough for "Lunch, every weekday 12–1" style events.

const DAY = 86400000;
const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

export function parseIcs(text) {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  const events = [];
  let cur = null;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") { cur = { exdates: [] }; continue; }
    if (line === "END:VEVENT") { if (cur) events.push(cur); cur = null; continue; }
    if (!cur) continue;
    const m = line.match(/^([A-Z-]+)((?:;[^:]*)?):(.*)$/);
    if (!m) continue;
    const [, name, rawParams, value] = m;
    const params = {};
    for (const p of rawParams.split(";").slice(1)) {
      const [k, v] = p.split("=");
      params[k] = (v || "").replace(/^"|"$/g, "");
    }
    switch (name) {
      case "SUMMARY": cur.summary = unescapeText(value); break;
      case "UID": cur.uid = value; break;
      case "STATUS": cur.status = value; break;
      case "DTSTART": cur.start = parseDateValue(value, params); break;
      case "DTEND": cur.end = parseDateValue(value, params); break;
      case "DURATION": cur.durationMs = parseDuration(value); break;
      case "RRULE": cur.rrule = parseRrule(value); break;
      case "RECURRENCE-ID": cur.recurrenceId = parseDateValue(value, params); break;
      case "EXDATE":
        for (const v of value.split(",")) cur.exdates.push(parseDateValue(v, params));
        break;
    }
  }
  return events.filter((e) => e.start && e.status !== "CANCELLED");
}

function unescapeText(s) {
  return s.replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1");
}

// Returns { y, mo, d, h, mi, s, tz, allDay, floating }; tz is "UTC", an IANA name, or null.
function parseDateValue(value, params) {
  const m = value.trim().match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  const allDay = params.VALUE === "DATE" || h === undefined;
  return {
    y: +y, mo: +mo, d: +d, h: +(h || 0), mi: +(mi || 0), s: +(s || 0),
    allDay,
    tz: z ? "UTC" : params.TZID || null,
  };
}

function parseDuration(v) {
  const m = v.match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return null;
  const [, sign, w, d, h, mi, s] = m;
  const ms = ((+w || 0) * 7 * 86400 + (+d || 0) * 86400 + (+h || 0) * 3600 + (+mi || 0) * 60 + (+s || 0)) * 1000;
  return sign === "-" ? -ms : ms;
}

function parseRrule(v) {
  const r = {};
  for (const part of v.split(";")) {
    const [k, val] = part.split("=");
    r[k] = val;
  }
  return {
    freq: r.FREQ,
    interval: +(r.INTERVAL || 1),
    count: r.COUNT ? +r.COUNT : null,
    until: r.UNTIL ? parseDateValue(r.UNTIL, {}) : null,
    byday: r.BYDAY ? r.BYDAY.split(",") : null,
    bymonthday: r.BYMONTHDAY ? r.BYMONTHDAY.split(",").map(Number) : null,
    wkst: r.WKST || "MO",
  };
}

// Offset (ms) of `tz` from UTC at instant `ts`.
function tzOffset(ts, tz) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const p = Object.fromEntries(fmt.formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ts;
}

function validTz(tz) {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}

// Wall-clock components in a timezone -> epoch ms.
export function toEpoch(c, tz) {
  if (tz === "UTC") return Date.UTC(c.y, c.mo - 1, c.d, c.h, c.mi, c.s);
  if (!tz || !validTz(tz)) return new Date(c.y, c.mo - 1, c.d, c.h, c.mi, c.s).getTime();
  const guess = Date.UTC(c.y, c.mo - 1, c.d, c.h, c.mi, c.s);
  let ts = guess - tzOffset(guess, tz);
  ts = guess - tzOffset(ts, tz); // second pass settles DST edges
  return ts;
}

// Epoch ms -> wall-clock date (y, mo, d) in tz.
function dateIn(ts, tz) {
  if (tz === "UTC") {
    const d = new Date(ts);
    return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate() };
  }
  if (!tz || !validTz(tz)) {
    const d = new Date(ts);
    return { y: d.getFullYear(), mo: d.getMonth() + 1, d: d.getDate() };
  }
  const off = tzOffset(ts, tz);
  const d = new Date(ts + off);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate() };
}

// Day number for pure calendar-date arithmetic.
const dayNum = (c) => Math.floor(Date.UTC(c.y, c.mo - 1, c.d) / DAY);
const fromDayNum = (n) => {
  const d = new Date(n * DAY);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate() };
};
const weekday = (c) => new Date(Date.UTC(c.y, c.mo - 1, c.d)).getUTCDay();
const daysInMonth = (y, mo) => new Date(Date.UTC(y, mo, 0)).getUTCDate();

function matchesByday(c, byday, freq) {
  const wd = weekday(c);
  return byday.some((tok) => {
    const m = tok.match(/^([+-]?\d+)?([A-Z]{2})$/);
    if (!m || WEEKDAYS.indexOf(m[2]) !== wd) return false;
    if (!m[1] || (freq !== "MONTHLY" && freq !== "YEARLY")) return true;
    const n = +m[1];
    const nth = Math.ceil(c.d / 7);
    const nthFromEnd = Math.ceil((daysInMonth(c.y, c.mo) - c.d + 1) / 7);
    return n > 0 ? nth === n : nthFromEnd === -n;
  });
}

// Does the calendar date `c` (in the event's tz) satisfy the rule, ignoring COUNT/UNTIL?
function dateMatchesRule(c, start, rule) {
  const startN = dayNum(start), n = dayNum(c);
  if (n < startN) return false;
  const iv = rule.interval;
  switch (rule.freq) {
    case "DAILY":
      if ((n - startN) % iv) return false;
      return rule.byday ? matchesByday(c, rule.byday, "DAILY") : true;
    case "WEEKLY": {
      const wkst = WEEKDAYS.indexOf(rule.wkst);
      const weekStart = (x) => x - ((weekday(fromDayNum(x)) - wkst + 7) % 7);
      if (((weekStart(n) - weekStart(startN)) / 7) % iv) return false;
      const byday = rule.byday || [WEEKDAYS[weekday(start)]];
      return matchesByday(c, byday, "WEEKLY");
    }
    case "MONTHLY": {
      if (((c.y - start.y) * 12 + (c.mo - start.mo)) % iv) return false;
      if (rule.byday) return matchesByday(c, rule.byday, "MONTHLY");
      const days = rule.bymonthday || [start.d];
      const dim = daysInMonth(c.y, c.mo);
      return days.some((d) => (d > 0 ? d : dim + d + 1) === c.d);
    }
    case "YEARLY":
      if ((c.y - start.y) % iv) return false;
      return c.mo === start.mo && c.d === start.d;
    default:
      return false;
  }
}

function eventSpan(ev) {
  const tz = ev.start.tz;
  const startTs = ev.start.allDay
    ? new Date(ev.start.y, ev.start.mo - 1, ev.start.d).getTime()
    : toEpoch(ev.start, tz);
  let dur;
  if (ev.end) {
    const endTs = ev.end.allDay
      ? new Date(ev.end.y, ev.end.mo - 1, ev.end.d).getTime()
      : toEpoch(ev.end, ev.end.tz);
    dur = endTs - startTs;
  } else if (ev.durationMs != null) dur = ev.durationMs;
  else dur = ev.start.allDay ? DAY : 0;
  return { startTs, dur };
}

function occurrenceStart(ev, dateC) {
  const c = { ...dateC, h: ev.start.h, mi: ev.start.mi, s: ev.start.s };
  return ev.start.allDay ? new Date(c.y, c.mo - 1, c.d).getTime() : toEpoch(c, ev.start.tz);
}

// All events (with concrete start/end) that contain instant `now`.
export function eventsAt(events, now = Date.now()) {
  const hits = [];
  // Instances overridden by a RECURRENCE-ID event are excluded from their master.
  const overridden = new Map();
  for (const ev of events) {
    if (!ev.recurrenceId || !ev.uid) continue;
    const ts = ev.recurrenceId.allDay
      ? new Date(ev.recurrenceId.y, ev.recurrenceId.mo - 1, ev.recurrenceId.d).getTime()
      : toEpoch(ev.recurrenceId, ev.recurrenceId.tz);
    if (!overridden.has(ev.uid)) overridden.set(ev.uid, []);
    overridden.get(ev.uid).push(ts);
  }

  for (const ev of events) {
    const { startTs, dur } = eventSpan(ev);
    if (dur <= 0) continue;
    if (!ev.rrule || ev.recurrenceId) {
      if (now >= startTs && now < startTs + dur) hits.push({ summary: ev.summary || "", start: startTs, end: startTs + dur });
      continue;
    }
    const rule = ev.rrule;
    if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(rule.freq)) continue;
    const tz = ev.start.allDay ? null : ev.start.tz;
    const excluded = [
      ...ev.exdates.filter(Boolean).map((x) => (x.allDay ? new Date(x.y, x.mo - 1, x.d).getTime() : toEpoch(x, x.tz))),
      ...(overridden.get(ev.uid) || []),
    ];
    const untilTs = rule.until
      ? (rule.until.allDay ? new Date(rule.until.y, rule.until.mo - 1, rule.until.d).getTime() + DAY - 1 : toEpoch(rule.until, rule.until.tz))
      : Infinity;

    // Only occurrences starting in (now - dur - 1 day, now] can contain `now`.
    const firstN = dayNum(dateIn(now - dur - DAY, tz));
    const lastN = dayNum(dateIn(now, tz));
    for (let n = firstN; n <= lastN; n++) {
      const c = fromDayNum(n);
      if (!dateMatchesRule(c, ev.start, rule)) continue;
      const occ = occurrenceStart(ev, c);
      if (occ < startTs || occ > untilTs) continue;
      if (!(now >= occ && now < occ + dur)) continue;
      if (excluded.some((x) => Math.abs(x - occ) < 60000)) continue;
      if (rule.count != null && occurrenceIndex(ev, rule, n) >= rule.count) continue;
      hits.push({ summary: ev.summary || "", start: occ, end: occ + dur });
    }
  }
  return hits;
}

// 0-based index of the occurrence on day `targetN` (EXDATEs still count toward COUNT).
function occurrenceIndex(ev, rule, targetN) {
  let idx = 0;
  const startN = dayNum(ev.start);
  for (let n = startN; n < targetN && idx < 100000; n++) {
    if (dateMatchesRule(fromDayNum(n), ev.start, rule)) idx++;
  }
  return idx;
}
