// A limit reading as words and as a block: the dialog's verdict and limits column, and the sidebar
// widget say it this way. Nothing in it touches the app, so it runs under
// node (limits.test.mjs).
//
//   fromCache()  the statusline's cache file as a weekly reading (the collector's rule, stateless)
//   codexLast()  the widget's Codex reading of a session file; codexPick() it or the dialog's
//   limitBlock() one limit: its percentage, the even-pace point, the verdict, the reset
//   danger()     how bad a block is; byDanger() sorts blocks, the most in danger first
//   verdict()    the dialog's two lines for one agent's weekly limit
//   short()      the sidebar widget's few words

import { pace, verdict as gauge, burn, BURN_KEEP_MS, usableMsBetween, formatBudget, formatRate, WEEK_MS, HOUR_MS, USABLE_DAY_MS, localMidnight } from "./pace.js";

const DAY_MS = 86_400_000;
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const pad = (n) => (n < 10 ? "0" : "") + n;
export const clock = (ms) => { const t = new Date(ms); return `${pad(t.getHours())}:${pad(t.getMinutes())}`; };

// "today", "tomorrow" or the weekday.
export function dayWord(ms, now) {
  const d = localMidnight(ms), today = localMidnight(now);
  if (d === today) return "today";
  const next = new Date(today); next.setDate(next.getDate() + 1);
  if (d === next.getTime()) return "tomorrow";
  return WEEKDAYS[new Date(ms).getDay()];
}
// "Fri 11:32", or "today 11:32".
export function shortWhen(ms, now) {
  const w = dayWord(ms, now);
  return `${w === "today" || w === "tomorrow" ? w : w.slice(0, 3)} ${clock(ms)}`;
}
// "3d 19h", "5h 12m", "40m".
export function span(ms) {
  const m = Math.max(0, Math.floor(ms / 60_000)), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m % 60}m` : `${m % 60}m`;
}
// A span as said aloud: to the hour ("1d 21h", "5h"), with minutes under three hours ("2h 20m").
export function dur(ms) {
  if (ms < 3 * HOUR_MS) {
    const m = Math.max(0, Math.round(ms / 60_000)), h = Math.floor(m / 60);
    return h > 0 ? (m % 60 ? `${h}h ${m % 60}m` : `${h}h`) : `${m}m`;
  }
  const h = Math.round(ms / HOUR_MS), d = Math.floor(h / 24);
  return d > 0 ? (h % 24 ? `${d}d ${h % 24}h` : `${d}d`) : `${h}h`;
}

// A run-out time moves by many minutes between readings: it is said to the half hour.
export const HALF_HOUR = 30 * 60_000;
export function dryAt(ms) { return Math.round(ms / HALF_HOUR) * HALF_HOUR; }

// The statusline's cache: the highest of its 7-day reading, the week's peak and its samples, when
// they are of the same window; the peak alone when the statusline keeps each session's last
// reading (`week.seen`): then the peak is what it believes, and the 7-day reading may be an idle
// session's. collect.mjs's rule without a state folder (claudeStep(null)): the widget's fallback
// when node can't run the collector's limits step.
export function fromCache(text) {
  let c;
  try { c = JSON.parse(text); } catch { return null; }
  if (!c || typeof c !== "object" || typeof c.sevenDay !== "number") return null;
  const ms = (x) => { if (x === null || x === undefined) return null; const t = typeof x === "number" ? x : Date.parse(x); return Number.isFinite(t) ? t : null; };
  const resets = ms(c.sevenDayResets);
  let pct = c.sevenDay;
  const w = c.week && typeof c.week === "object" ? c.week : null;
  const samples = w && Array.isArray(w.samples) && ms(w.resets) === resets ? w.samples.filter((s) => Array.isArray(s) && Number.isFinite(s[1])) : [];
  const judged = w && ms(w.resets) === resets && typeof w.peak === "number" && w.seen && typeof w.seen === "object";
  if (judged) pct = w.peak;
  else {
    if (w && ms(w.resets) === resets && typeof w.peak === "number") pct = Math.max(pct, w.peak);
    for (const s of samples) pct = Math.max(pct, s[1]);
  }
  const fiveHour = typeof c.fiveHour === "number" ? { pct: c.fiveHour, resets: ms(c.fiveHourResets) } : null;
  return { pct, resets, samples, fiveHour };
}

// The widget's Codex, by collect.mjs's rules: readings of a window whose resets are this close
// are of the same window (CODEX_JITTER_MS); a reading this many points under the believed one is
// held (CHECK_POINTS), and believed as a reset once one at least CONFIRM_MS later is as low; lines
// of a session file this close in time are a copy of another thread's history (CODEX_BURST_MS).
const JITTER = 3 * HOUR_MS;
const RESET_POINTS = 3;
const CONFIRM_MS = 10 * 60_000;
const BURST_MS = 50;

// A rate_limits line of a Codex session file: { at, week, short } (each { pct, resets, windowMs }),
// with `own` when it is a model's own limit (Spark's), not the account's.
export function codexLine(line) {
  let o;
  try { o = JSON.parse(line); } catch { return null; }
  const rl = o?.payload?.rate_limits;
  if (!rl || typeof rl !== "object") return null;
  const at = Date.parse(o.timestamp);
  const ws = [rl.primary, rl.secondary].filter((x) => x && typeof x.used_percent === "number" && typeof x.resets_at === "number" && x.window_minutes > 0)
    .map((x) => ({ pct: x.used_percent, resets: x.resets_at * 1000, windowMs: x.window_minutes * 60_000 }));
  const own = (typeof rl.limit_name === "string" && rl.limit_name !== "") || (typeof rl.limit_id === "string" && rl.limit_id !== "codex");
  return { at: Number.isFinite(at) ? at : null, week: ws.find((x) => x.windowMs === WEEK_MS) ?? null, short: ws.find((x) => x.windowMs < DAY_MS) ?? null, own };
}

// The newest reading of a session file's last rate_limits lines, copies of another thread's
// history and a model's own limits left out, as the collector leaves them out. → codexLine's, or null
export function codexLast(text) {
  const xs = String(text ?? "").split("\n").map((x) => (x.trim() ? codexLine(x) : null)).filter(Boolean);
  const near = (i, j) => j >= 0 && j < xs.length && xs[i].at !== null && xs[j].at !== null && Math.abs(xs[i].at - xs[j].at) <= BURST_MS;
  for (let i = xs.length - 1; i >= 0; i--) if (!xs[i].own && !near(i, i - 1) && !near(i, i + 1)) return xs[i];
  return null;
}

// The widget's Codex reading of one window kind (the week, the short one), from the newest session
// file's and the dialog's ({ at, r: { pct, resets } }), with what it keeps between polls (`keep`:
// { held, cut } or null). Of the same window the higher; a newer one RESET_POINTS or more under
// the older is held, and believed as a reset once a reading at least CONFIRM_MS after the held one
// is as low (a reading near the older in between lets it go); from then on, readings of that
// window from before the reset are left out. → { r, keep }
export function codexPick(a, b, keep) {
  let held = keep?.held ?? null, cut = keep?.cut ?? null;
  const same = (x, y) => Math.abs(x.resets - y.resets) <= JITTER;
  const live = (x) => (x?.r && !(cut && same(x.r, cut) && (x.at ?? 0) < cut.at) ? x : null);
  const A = live(a), B = live(b);
  const done = (x) => ({ r: x?.r ?? null, keep: { held, cut } });
  if (!A || !B) return done(A ?? B);
  const [older, newer] = (A.at ?? 0) >= (B.at ?? 0) ? [B, A] : [A, B];
  if (!same(A.r, B.r)) return done(newer);
  if (newer.r.pct > older.r.pct - RESET_POINTS) {
    held = null;
    return done(newer.r.pct >= older.r.pct ? newer : older);
  }
  if (held && same(held, newer.r) && (newer.at ?? 0) - held.at >= CONFIRM_MS) {
    cut = { resets: newer.r.resets, at: held.at };
    held = null;
    return done(newer);
  }
  if (!held || !same(held, newer.r)) held = { resets: newer.r.resets, at: newer.at ?? 0 };
  return done(older);
}

// Recent accepted readings for the widget's weekly burst, from its polls and the collector.
// A confirmed restart can keep the same reset date. Its first lower reading starts a new series.
export function sampledCodexWeek(week, at, sources, cut) {
  if (!week || !Number.isFinite(at)) return week;
  const same = (x) => x && Math.abs(x.resets - week.resets) <= JITTER;
  const since = Math.max(at - BURN_KEEP_MS, same(cut) ? cut.at : 0);
  const points = new Map();
  for (const source of sources) {
    if (!same(source)) continue;
    for (const [time, pct] of source.samples ?? []) {
      if (time >= since && time <= at && pct <= week.pct) points.set(time, pct);
    }
  }
  points.set(at, week.pct);
  return { ...week, at, samples: [...points].sort((a, b) => a[0] - b[0]) };
}

// One limit. `windowMs`: its window. Weeks are measured in usable hours, as the statusline does;
// a shorter window (five hours) by the clock. → null when there is no reading of this window.
export function limitBlock(pct, resets, windowMs, now) {
  if (pct == null || !resets || resets <= now) return null;
  const start = resets - windowMs;
  let even, p;
  if (windowMs >= DAY_MS) {
    const total = usableMsBetween(start, resets);
    even = total > 0 ? 100 * usableMsBetween(start, Math.min(now, resets)) / total : 0;
    p = pace(pct, resets, now, windowMs);
  } else {
    even = 100 * Math.max(0, Math.min(1, (now - start) / windowMs));
    const elapsed = Math.max(now - start, windowMs / 10);
    const projected = pct * windowMs / elapsed;
    const runsOutAt = pct < 100 && projected > 100 ? now + (100 - pct) * elapsed / pct : null;
    p = pct >= 100 ? { state: "out" } : { state: "ok", projected, runsOutAt: runsOutAt && runsOutAt < resets ? runsOutAt : null, budgetPerDay: null };
  }
  const level = p ? gauge(p).level : "ok";
  return { pct, resets, start, even, diff: Math.round(pct - even), level, pace: p };
}

// "23 points over an even pace".
// "17 points over pace", "36 under pace", "on pace" (within one point).
export function paceWords(b) {
  const d = b.diff;
  if (Math.abs(d) <= 1) return "on pace";
  const n = Math.abs(d);
  return d > 0 ? `${n} points over pace` : `${n} under pace`;
}

// The week's average per usable day, with the statusline's floor of one usable day.
export function perDay(pct, resets, now) {
  const start = resets - WEEK_MS;
  const elapsed = Math.min(usableMsBetween(start, resets), Math.max(usableMsBetween(start, now), USABLE_DAY_MS));
  return elapsed > 0 ? pct * USABLE_DAY_MS / elapsed : 0;
}
// True while that floor holds: less than one usable day of the week has gone by.
export function firstDay(resets, now) {
  return usableMsBetween(resets - WEEK_MS, now) < USABLE_DAY_MS;
}

// How bad a block is, as [rank, projection]: dry 3, runs dry before its reset 2, tight 1, ok 0.
export function danger(b) {
  const p = b?.pace;
  if (!p) return [-1, 0];
  if (p.state === "out") return [3, 1000];
  if (p.runsOutAt) return [2, p.projected];
  return [b.level === "tight" ? 1 : 0, p.projected ?? b.pct];
}
// Blocks (or anything with a `block`), the most in danger first; the order is kept between equals.
export function byDanger(list, get = (x) => x.block ?? x) {
  return list.map((x, i) => [x, danger(get(x)), i]).sort((a, b) => b[1][0] - a[1][0] || b[1][1] - a[1][1] || a[2] - b[2]).map(([x]) => x);
}

// One weekly ruler's forecast, using the same recent pace as its chart. "Pace" is the ruler's even
// line only ("3 points over pace"): the projection is said as "heading for", because in the week's
// first usable day perDay() counts what was used as a whole day, and the projection can be far under
// 100% while the ruler is over its even line. The second line then says so.
export function verdict(name, b, burst, now) {
  if (b.pace.state === "out") {
    return { one: `${name}'s week is dry.`, two: `Resets ${dayWord(b.resets, now)} ${clock(b.resets)}, in ${dur(b.resets - now)}.` };
  }
  const p = b.pace;
  let detail;
  if (burst) {
    const time = shortWhen(burst.runsOutAt, now).replace(/^today /, "");
    detail = `Last hour ${formatRate(burst.perHour)}%/h, dry by ${time} at that rate.`;
  } else {
    const rate = formatRate(perDay(b.pct, b.resets, now));
    detail = firstDay(b.resets, now) ? `${rate}% so far, counted as a whole day's use.` : `Using ${rate}% a day.`;
    if (p.budgetPerDay != null) detail += ` ${b.level === "ok" ? "Up to " : ""}${formatBudget(p.budgetPerDay)}% would last.`;
  }
  if (p.runsOutAt) {
    const r = dryAt(p.runsOutAt);
    return { one: `${name} runs ${short(b, now)}.`, two: `${dur(b.resets - r)} before reset. ${detail}` };
  }
  return { one: `${name} is heading for ${Math.round(p.projected)}%.`, two: detail };
}

// The sidebar widget's words: "dry Fri ~11:30", "tight: heading for 97%", "heading for 86%",
// "dry until Sun 06:00".
export function short(b, now) {
  if (!b) return "No reading yet";
  const p = b.pace;
  if (p?.state === "out") return `dry until ${shortWhen(b.resets, now)}`;
  if (p?.runsOutAt) { const w = shortWhen(dryAt(p.runsOutAt), now).split(" "); return `dry ${w[0]} ~${w[1]}`; }
  if (b.level === "tight") return `tight: heading for ${Math.round(p.projected)}%`;
  return `heading for ${Math.round(p?.projected ?? b.pct)}%`;
}

// The agents a row can speak for, in the widget's order.
export const AGENT_NAMES = { claude: "Claude", codex: "Codex", opencode: "OpenCode", antigravity: "Antigravity" };
export const AGENT_ORDER = ["claude", "codex", "opencode", "antigravity"];

// A token count as the widget says it: "947M", "1.2B", "48K".
export function compactTokens(n) {
  n = Number(n) || 0;
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1).replace(/\.0$/, "")}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1).replace(/\.0$/, "")}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`;
  return String(Math.round(n));
}

// One forecast per agent in sidebar order. Each speaks for that agent's most urgent window; an
// agent with no reading (`usage`) gets a row of its own with the week's tokens and cost instead.
export function widgetRows(claude, codex, now, usage = null) {
  const old = claude?.at != null && now - claude.at > 6 * HOUR_MS;
  const blocks = [];
  const add = (agent, label, x, windowMs) => {
    const b = x ? limitBlock(x.pct, x.resets, windowMs, now) : null;
    if (b) blocks.push({ agent, label, weekly: windowMs === WEEK_MS, b });
  };
  add("claude", "Claude", claude, WEEK_MS);
  add("claude", "Claude 5h", claude?.fiveHour, 5 * HOUR_MS);
  add("codex", "Codex", codex?.week, WEEK_MS);
  if (codex?.short) add("codex", `Codex ${dur(codex.short.windowMs)}`, codex.short, codex.short.windowMs);
  const ranked = byDanger(blocks, (x) => x.b);
  const rows = [];
  const withLimit = new Set(ranked.map((x) => x.agent));
  for (const agent of ["claude", "codex"]) {
    const worst = ranked.find((x) => x.agent === agent);
    if (!worst) continue;
    const { label, weekly, b } = worst;
    const stale = agent === "claude" && old;
    const reading = agent === "claude" ? claude : codex?.week;
    const bu = weekly && !stale ? burn(reading, reading.at ?? now, now) : null;
    const words = stale ? `as of ${WEEKDAYS[new Date(claude.at).getDay()]} ${clock(claude.at)}` : short(b, now);
    rows.push({ agent, label, weekly, primary: worst === ranked[0], pct: Math.round(b.pct), even: Math.round(b.even * 2) / 2,
      level: b.level, old: stale, words, rate: bu ? `${formatRate(bu.perHour)}%/h` : null });
  }
  // Every other agent that spent anything this week: its tokens (and its own cost, when known).
  const byAgent = new Map();
  for (const g of usage ?? []) if (g && typeof g.tok === "number" && g.tok > 0) byAgent.set(g.agent, g);
  for (const agent of AGENT_ORDER) {
    if (withLimit.has(agent) || !byAgent.has(agent)) continue;
    const g = byAgent.get(agent);
    const label = AGENT_NAMES[agent] ?? agent;
    const cost = typeof g.cost === "number" && g.cost > 0 ? g.cost : null;
    const est = cost !== null && typeof g.est === "number" && g.est > 0;
    const tok = compactTokens(g.tok);
    const dollars = cost === null ? null : `${est ? "~" : ""}$${cost < 10 ? cost.toFixed(2) : Math.round(cost)}`;
    rows.push({ agent, label, use: true, tok, cost, est, words: `${tok} tokens${dollars !== null ? ` · ${dollars}` : ""}` });
  }
  return rows;
}

// The footer previews the pointed-at row and returns to the account summary on pointer exit.
export function widgetForecast(rows, hoveredAgent) {
  const hovered = rows.find((r) => r.agent === hoveredAgent);
  if (hovered) return hovered;
  if (rows.length === 2 && rows.every((r) => !r.old && r.level === "ok" && !r.rate)) {
    return { agent: null, level: "ok", words: "both will last" };
  }
  return rows.find((r) => r.primary) ?? null;
}

// Theme color of a level.
export function levelColor(level, t) {
  return level === "ok" ? t.ansi2 : level === "tight" ? t.ansi3 : level === "none" ? t.dim : t.ansi1;
}

export { HOUR_MS };
