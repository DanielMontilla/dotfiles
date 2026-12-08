// collect.mjs: token usage of Claude Code, Codex, OpenCode and Antigravity on this machine, as one
// JSON document.
//
//   node collect.mjs [flags]
//   node --input-type=module -e "$(cat collect.mjs)" -- [flags]
//
// Flags:
//   --home <dir>    the home folder every source is read from (default: the user's)
//   --state <dir>   where history and caches are kept (default: <home>/.local/state/herdr-usage)
//   --no-state      read and write no history and no cache
//   --no-rg         don't use ripgrep even when it is on PATH
//   --now <ms>      the time to count days from (tests)
//   --no-devcontainers  skip Docker and show only host usage, without removing container history
//   --docker-timeout <ms>  how long docker may take to answer (default 3000; a copy gets 10 times that)
//   --pretty        indent the JSON
//   --limits        only Claude's limits (the statusline's file and limits.json): the sidebar
//                   widget's poll, which must cost no more than that
//
// Environment:
//   HERDR_USAGE_DOCKER  the command run in place of `docker`, as a JSON array whose first item is the
//                       program and the rest its first arguments: ["node","/tmp/fake-docker.js"].
//                       For the tests, whose stand-in for docker is a script: Windows starts no
//                       script by its name. Unset or empty: `docker`, from PATH.
//
// Node >= 18, no dependencies. Prints one JSON document on stdout; errors go to
// stderr with exit code 1. Missing sources are empty parts, never errors.
//
// The document (v3):
//   rows      one per local day (and hour, for the last HOURLY_DAYS), agent, place, project, model
//             and subagent flag: replies (n), tokens (in: uncached input, out, cr: cache read, cw:
//             cache write) and cost in USD. Claude's cost is Claude Code's own; Codex's is an
//             estimate from CODEX_PRICES (est: true), worked out when the document is printed, so
//             a new price table re-prices the past. OpenCode's is its own cost for the session,
//             split over its days by the replies; Antigravity's is null (it records none). A model
//             with no price has cost null. `where`: host (this machine's transcripts), container
//             (a dev container's, `box` its name) or eval (a `claude plugin eval` run of the
//             project, from its result file: tokens only while its trace was kept, else its cost
//             alone; the judge's cost a row with n 0)
//   sessions  sessions a day, per project (an eval run is one)
//   limits    claude: the statusline's reading as believed (claudeStep), its trail, its restarts
//             (resets of the limit inside the window) and earlier weeks; codex: the newest
//             rate_limits (primary, secondary, plan) and, for its weekly window, the reading, the
//             hourly trail, recent samples and its restarts (week: { pct, resets, trail, samples, restarts },
//             codexTrail) and the earlier weeks' peaks (weeks). OpenCode and Antigravity record no
//             reading: they add rows only.
//   top       the TOP_MOST biggest sessions by tokens of the last TOP_DAYS, every agent, no eval run
//   recent    what each project spent in the last 60 and 15 minutes (replies, tokens, cost)
//   older     Claude Code's own daily counts from before the first transcript
//   punch, punchDays, took (evals: { files, runs, traces, ms } when there is an eval result file)

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';

const V = 3; // the document
const STATE_V = 1; // history.json and limits.json
const PATHS_V = 1; // history.json's `paths`: its Windows paths are mapped as a scan maps them now (remapHistory)
const TOP_DAYS = 31; // `top`: sessions whose last reply is this recent
const TOP_MOST = 60;
// Codex's weekly window: readings whose reset is this close to another's are of the same window.
// resets_at jitters by a few seconds between readings, and once was seen 90 minutes off.
const CODEX_JITTER_MS = 3 * 3600000;
const CODEX_WEEK_MIN = 10080;
const CODEX_SAMPLE_MS = 90 * 60000; // Recent weekly readings for pace.js burn().
const PUNCH_DAYS = 28; // `punch`: this many full days before today, and today
const RECENT_MS = 60 * 60000; // `recent`: the projects with a reply this recent
const RECENT_SHORT_MS = 15 * 60000;
const HOURLY_DAYS = 8; // the days (today included) whose rows keep their hour
const SETTLED_DAYS = 2; // a day at least this old is merged into history
const TRAIL_WEEKS = 12; // weekly-limit trails kept
// A weekly reading this many points under the believed one can be a reset of the limit, not
// noise (two servers a tick apart). Claude's (claudeStep) and Codex's (codexTrail) are believed
// once a second reading at least CONFIRM_MS later says it too (Claude's at once when its
// statusline saw the reset).
const CHECK_POINTS = 3;
const CONFIRM_MS = 10 * 60000;
// Codex's token_count events of one file this close in time are a copy of another thread's
// history (a sub-agent's thread starts with its parent's, stamped at its own start): their limits
// are that thread's old readings, and are left out.
const CODEX_BURST_MS = 50;
const HEAD_MOST = 1 << 20; // bytes read from a transcript's start to find its first cwd
const LOCK_WAIT = 15000;
const LOCK_STALE = 60000;

// Codex's files carry no cost: it is estimated from OpenAI's API prices, USD per 1M tokens:
// [input, cached input, output, cache write or null]. Fetched 2026-11-25 from OpenAI's pricing
// page, standard tier, prompts under 272K tokens (the long-context surcharge is ignored). The
// cache-write column is the 30-minute price (the page also lists a 12-hour one). Cache
// writes without a price of their own are priced as input; reasoning tokens are output (Codex
// counts them in output_tokens). A model not listed has no price. To update: edit this table,
// say when it was fetched, and run the tests (collect.test.mjs).
const CODEX_PRICES = {
  'gpt-6.2-sol': [2.00, 0.10, 10.00, 2.50],
  'gpt-6.1-sol': [2.00, 0.10, 10.00, 2.50],
  'gpt-6.2-astra': [8.00, 0.40, 40.00, 10.00],
  'gpt-6-astra': [10.00, 1.00, 50.00, 12.50],
  'gpt-6-luna': [0.10, 0.01, 0.50, 0.125],
  'gpt-5.6-sol': [4.00, 0.40, 20.00, 5.00], // promotional price until 2026-11-30
  'gpt-5.6-terra': [2.00, 0.20, 12.00, 2.50],
  'gpt-5.6-luna': [0.20, 0.02, 1.20, 0.25],
  'gpt-5.5': [5.00, 0.50, 30.00, null],
  'gpt-5.4': [2.50, 0.25, 15.00, null],
  'gpt-5.4-mini': [0.75, 0.075, 4.50, null],
  'gpt-5.3-codex': [1.75, 0.175, 14.00, null],
  'gpt-5.2-codex': [1.75, 0.175, 14.00, null],
  'gpt-5.2': [1.75, 0.175, 14.00, null],
  'gpt-5.1-codex-mini': [0.25, 0.025, 2.00, null],
  // No public price. An assumption, by the owner's choice: priced as gpt-5.6-luna.
  'codex-auto-review': [0.20, 0.02, 1.20, 0.25],
};
// The estimate for tokens { in (uncached), out, cr (cached), cw } of a model, or null.
function codexCost(model, t) {
  const p = Object.prototype.hasOwnProperty.call(CODEX_PRICES, model) ? CODEX_PRICES[model] : null;
  if (!p) return null;
  return ((t.in || 0) * p[0] + (t.cr || 0) * p[1] + (t.out || 0) * p[2] + (t.cw || 0) * (p[3] ?? p[0])) / 1e6;
}
const tokSum = (t) => (t.in || 0) + (t.out || 0) + (t.cr || 0) + (t.cw || 0);

const CLAUDE_NEEDLES = ['"usage":{', '"type":"cost-state"', '"type":"ai-title"'];
const CODEX_NEEDLES = ['"type":"session_meta"', '"type":"turn_context"', '"type":"token_count"'];

// ---------------------------------------------------------------- arguments

function parseArgs(argv) {
  const o = { home: null, state: undefined, rg: true, now: null, pretty: false, help: false, limits: false, devcontainers: true, dockerTimeout: 3000 };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    let inline = null;
    const eq = a.indexOf('=');
    if (a.startsWith('--') && eq > 0) { inline = a.slice(eq + 1); a = a.slice(0, eq); }
    const val = () => {
      if (inline !== null) return inline;
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--home') o.home = val();
    else if (a === '--state') o.state = val();
    else if (a === '--no-state') o.state = null;
    else if (a === '--no-rg') o.rg = false;
    else if (a === '--now') { o.now = Number(val()); if (!Number.isFinite(o.now)) throw new Error('--now needs a number of ms'); }
    else if (a === '--no-devcontainers') o.devcontainers = false;
    else if (a === '--docker-timeout') { o.dockerTimeout = Number(val()); if (!Number.isFinite(o.dockerTimeout) || o.dockerTimeout <= 0) throw new Error('--docker-timeout needs a number of ms'); }
    else if (a === '--pretty') o.pretty = true;
    else if (a === '--limits') o.limits = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown flag ${argv[i]}`);
  }
  return o;
}

// ---------------------------------------------------------------- time

const pad = (n) => (n < 10 ? '0' : '') + n;
const partsCache = new Map();
function localParts(ms) {
  const k = Math.floor(ms / 60000); // every zone offset is a whole number of minutes
  let p = partsCache.get(k);
  if (!p) {
    const t = new Date(ms);
    p = { d: `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`, h: t.getHours(), dow: (t.getDay() + 6) % 7 };
    partsCache.set(k, p);
  }
  return p;
}
function dayShift(d, k) {
  const [y, m, dd] = d.split('-').map(Number);
  const t = new Date(y, m - 1, dd + k, 12);
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}

// ---------------------------------------------------------------- files

function exists(p) { try { fs.statSync(p); return true; } catch { return false; } }
function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }
function readJson(p) {
  let text;
  try { text = fs.readFileSync(p, 'utf8'); } catch { return undefined; }
  try { return JSON.parse(text); } catch { return undefined; }
}

// Every regular *.jsonl under root, symlinks not followed (as ripgrep does).
function walk(root, out) {
  let ents;
  try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(root, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
  }
}

// Calls onLine(start, end) for each whole line of data that holds one of the needles.
function matchLines(data, needles, onLine) {
  const hits = [];
  for (const nd of needles) {
    let i = 0;
    while ((i = data.indexOf(nd, i)) !== -1) {
      const s = i === 0 ? 0 : data.lastIndexOf(10, i - 1) + 1;
      let e = data.indexOf(10, i);
      if (e < 0) e = data.length;
      hits.push(s, e);
      i = e + 1;
    }
  }
  if (needles.length > 1 && hits.length > 2) {
    const pairs = [];
    for (let j = 0; j < hits.length; j += 2) pairs.push([hits[j], hits[j + 1]]);
    pairs.sort((a, b) => a[0] - b[0]);
    let last = -1;
    for (const [s, e] of pairs) if (s !== last) { last = s; onLine(s, e); }
  } else {
    for (let j = 0; j < hits.length; j += 2) onLine(hits[j], hits[j + 1]);
  }
}

// The plain Node prefilter: reads a file in large pieces and decodes only the lines that match.
function scanFile(file, needles, onLine) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return; }
  const CH = 1 << 20;
  const buf = Buffer.allocUnsafe(CH);
  let pending = [];
  const emit = (data) => matchLines(data, needles, (s, e) => onLine(data.toString('utf8', s, e)));
  try {
    for (;;) {
      let n;
      try { n = fs.readSync(fd, buf, 0, CH, null); } catch { break; }
      if (n === 0) break;
      const chunk = buf.subarray(0, n);
      const last = chunk.lastIndexOf(10);
      if (last < 0) { pending.push(Buffer.from(chunk)); continue; }
      let data;
      if (pending.length) { pending.push(chunk.subarray(0, last + 1)); data = Buffer.concat(pending); pending = []; }
      else data = chunk.subarray(0, last + 1);
      emit(data);
      if (last + 1 < n) pending.push(Buffer.from(chunk.subarray(last + 1)));
    }
    if (pending.length) emit(Buffer.concat(pending));
  } finally {
    fs.closeSync(fd);
  }
}

function hasRg() {
  try { return spawnSync('rg', ['--version'], { stdio: 'ignore' }).status === 0; } catch { return false; }
}

// ripgrep prefilter: onLine(file, line) for every matching line under roots.
function rgScan(roots, needles, onLine) {
  return new Promise((resolve, reject) => {
    const args = ['--no-config', '-uu', '-a', '-F', '-H', '--null', '-N', '--no-heading', '--color', 'never', '-g', '*.jsonl'];
    for (const n of needles) args.push('-e', n);
    args.push('--', ...roots);
    const rg = spawn('rg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let pending = [];
    let err = '';
    const line = (b, s, e) => {
      const z = b.indexOf(0, s);
      if (z < 0 || z >= e) return;
      onLine(b.toString('utf8', s, z), b.toString('utf8', z + 1, e));
    };
    rg.stdout.on('data', (chunk) => {
      let s = 0;
      let nl = chunk.indexOf(10);
      if (nl < 0) { pending.push(chunk); return; }
      if (pending.length) {
        pending.push(chunk.subarray(0, nl));
        const b = Buffer.concat(pending);
        pending = [];
        line(b, 0, b.length);
        s = nl + 1;
        nl = chunk.indexOf(10, s);
      }
      while (nl >= 0) { line(chunk, s, nl); s = nl + 1; nl = chunk.indexOf(10, s); }
      if (s < chunk.length) pending.push(chunk.subarray(s));
    });
    rg.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
    rg.on('error', reject);
    rg.on('close', (code) => {
      if (pending.length) { const b = Buffer.concat(pending); line(b, 0, b.length); }
      // 1: nothing matched; 2: some file could not be read (the walk skips those too)
      if (code === 0 || code === 1 || code === 2) resolve();
      else reject(new Error(`rg exited with ${code}: ${err.trim()}`));
    });
  });
}

// The first top-level cwd in a transcript.
function firstCwd(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return null; }
  try {
    const buf = Buffer.allocUnsafe(64 * 1024);
    let pending = [];
    let read = 0;
    const look = (s) => {
      try { const o = JSON.parse(s); return o && typeof o.cwd === 'string' && o.cwd ? o.cwd : null; } catch { return null; }
    };
    while (read < HEAD_MOST) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      read += n;
      let s = 0;
      let nl = buf.indexOf(10);
      while (nl >= 0 && nl < n) {
        let text;
        if (pending.length) { pending.push(buf.subarray(0, nl)); text = Buffer.concat(pending).toString('utf8'); pending = []; }
        else text = buf.toString('utf8', s, nl);
        const c = look(text);
        if (c) return c;
        s = nl + 1;
        nl = buf.indexOf(10, s);
      }
      if (s < n) pending.push(Buffer.from(buf.subarray(s, n)));
    }
    if (pending.length) return look(Buffer.concat(pending).toString('utf8'));
    return null;
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

// ---------------------------------------------------------------- sources

// A Windows path: a drive letter, then a slash either way (C:\Users\me\app). Only such a path has
// `\` between its parts and is the same in any case: on macOS and Linux a backslash is a legal
// character in a folder's name. Paths are printed as they were read; reduce.js rewrites them.
const WIN_PATH = /^[a-z]:[\\/]/i;
const baseName = (p) => (WIN_PATH.test(p) ? path.win32 : path.posix).basename(p);

function expandHome(p, home) {
  if (p === '~') return home;
  if (p.startsWith('~/')) return path.join(home, p.slice(2));
  return path.resolve(p);
}

function findSources(home) {
  const src = [];
  const add = (agent, roots) => {
    const r = roots.filter(isDir);
    if (r.length) src.push({ id: src.length, agent, where: 'host', box: null, project: null, roots: r, files: [], bytes: 0 });
  };
  add('claude', [path.join(home, '.claude', 'projects')]);
  add('codex', [path.join(home, '.codex', 'sessions'), path.join(home, '.codex', 'archived_sessions')]);
  for (const s of src) {
    for (const r of s.roots) walk(r, s.files);
    s.files.sort();
    for (const f of s.files) { try { s.bytes += fs.statSync(f).size; } catch {} }
  }
  return src;
}

// ---------------------------------------------------------------- OpenCode and Antigravity
//
// Two agents that keep no Claude- or Codex-shaped transcripts. OpenCode keeps one row per session
// in its SQLite database (tokens, its own USD cost, the model, the folder); Antigravity keeps each
// conversation's steps in a JSONL log under `brain/`, each model step with its token counts, and a
// summaries database that says which folder the conversation was opened in. Neither writes a limit
// reading, so these add rows and no gauge. Both are read only if their folder exists.

// How far back sessions are read. Older days are in history already (history() keeps them).
const PROVIDER_DAYS = 45;

// node:sqlite (Node >= 22.5) is not there on Node 18 or 20: the provider is left out, not an error.
async function openSqlite(file) {
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); } catch { return null; }
  try { return new DatabaseSync(file, { readOnly: true }); } catch { return null; }
}

// A stored model, `{"id":"...","providerID":"..."}`, as the name rows show.
function modelId(value) {
  if (typeof value !== 'string' || !value) return 'unknown';
  try {
    const o = JSON.parse(value);
    if (o && typeof o === 'object' && typeof o.id === 'string' && o.id) return o.id;
  } catch {}
  return value;
}

const N = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
const dayNoon = (d) => { const [y, m, dd] = d.split('-').map(Number); return new Date(y, m - 1, dd, 12).getTime(); };

// `file:///Users/x` or `file:///C:/x` as a path.
function fileUrl(u) {
  const m = /^file:\/\/(.*)$/.exec(u);
  if (m) u = m[1];
  try { u = decodeURIComponent(u); } catch {}
  if (/^\/[A-Za-z]:[\\/]/.test(u)) u = u.slice(1);
  return u || null;
}

async function opencodeUsage(home, now) {
  const file = path.join(home, '.local', 'share', 'opencode', 'opencode.db');
  if (!exists(file)) return null;
  const db = await openSqlite(file);
  if (!db) return null;
  let bytes = 0;
  try { bytes = fs.statSync(file).size; } catch {}

  // A session's totals are one row; its days come from its own replies when it spans more than one.
  // The replies of the window are read once, by an index on their time (1500 sessions: a moment).
  const replies = new Map();
  try {
    const st = db.prepare("select session_id, time_created from session_message where type = 'assistant' and time_created >= ? order by time_created");
    for (const r of st.all(now - PROVIDER_DAYS * 86400000)) {
      const list = replies.get(r.session_id);
      if (list) list.push(r.time_created); else replies.set(r.session_id, [r.time_created]);
    }
  } catch {}

  let rows;
  try {
    rows = db.prepare(`select s.id, s.title, s.model, s.cost,
        s.tokens_input, s.tokens_output, s.tokens_reasoning, s.tokens_cache_read, s.tokens_cache_write,
        s.time_created, s.time_updated, s.directory,
        p.worktree
      from session_v2 s left join project p on p.id = s.project_id
      where s.time_updated >= ?`).all(now - PROVIDER_DAYS * 86400000);
  } catch { return null; }

  const sessions = [];
  for (const r of rows) {
    const first = N(r.time_created);
    const last = N(r.time_updated) || first;
    if (!(last > 0)) continue;
    const inTok = N(r.tokens_input);
    const outTok = N(r.tokens_output) + N(r.tokens_reasoning); // reasoning is counted apart from output
    const cr = N(r.tokens_cache_read);
    const cw = N(r.tokens_cache_write);
    const cost = typeof r.cost === 'number' && Number.isFinite(r.cost) ? r.cost : null;
    // A session with no tokens and no cost (one that failed before its first reply) is no row.
    if (inTok + outTok + cr + cw === 0 && !cost) continue;
    const d0 = localParts(first).d;
    const d1 = localParts(last).d;

    // The shares of the session's totals: a whole one on its only day, else the replies' days.
    const times = replies.get(r.id) || [];
    let parts;
    if (d0 === d1) parts = [{ d: d1, at: last, n: Math.max(1, times.length), w: 1 }];
    else {
      const byDay = new Map();
      for (const t of times) {
        const p = localParts(t);
        if (p.d < d0 || p.d > d1) continue;
        const b = byDay.get(p.d) || { d: p.d, at: 0, n: 0 };
        b.n++; if (t > b.at) b.at = t;
        byDay.set(p.d, b);
      }
      if (byDay.size) {
        const total = [...byDay.values()].reduce((a, b) => a + b.n, 0);
        parts = [...byDay.values()].sort((a, b) => (a.d < b.d ? -1 : 1)).map((b) => ({ ...b, w: b.n / total }));
      } else parts = [{ d: d0, at: first, n: 1, w: 0.5 }, { d: d1, at: last, n: 1, w: 0.5 }];
    }

    // A session that started before the window still spends its first days outside it; the rows
    // keep only the days the window covers, with their share.
    const chunks = [];
    for (const p of parts) {
      const ts = p.at || dayNoon(p.d);
      chunks.push({
        ts, model: modelId(r.model),
        in: Math.round(inTok * p.w), out: Math.round(outTok * p.w),
        cr: Math.round(cr * p.w), cw: Math.round(cw * p.w),
        cost: cost === null ? null : cost * p.w, n: p.n, sub: false,
      });
    }
    if (!chunks.length) continue;
    sessions.push({
      agent: 'opencode', sid: r.id, raw: typeof r.directory === 'string' && r.directory ? r.directory : (typeof r.worktree === 'string' ? r.worktree : null),
      title: typeof r.title === 'string' && r.title ? r.title : null, chunks,
    });
  }
  return { agent: 'opencode', sessions, files: 1, bytes };
}

async function antigravityUsage(home, now) {
  const root = path.join(home, '.gemini', 'antigravity-cli');
  const brain = path.join(root, 'brain');
  if (!isDir(brain)) return null;

  // The conversations' folders and titles, and the parent of a sub-agent's conversation.
  const meta = new Map();
  const sumFile = path.join(root, 'conversation_summaries.db');
  if (exists(sumFile)) {
    const db = await openSqlite(sumFile);
    if (db) {
      try {
        const uri = (v) => {
          try {
            const a = JSON.parse(v);
            const u = Array.isArray(a) ? a.find((x) => typeof x === 'string' && x) : null;
            return u ? fileUrl(u) : null;
          } catch { return null; }
        };
        for (const r of db.prepare('select conversation_id, title, workspace_uris, parent_conversation_id, nesting_depth from conversation_summaries').all()) {
          meta.set(r.conversation_id, {
            raw: uri(r.workspace_uris), title: typeof r.title === 'string' && r.title ? r.title : null,
            parent: r.parent_conversation_id || null, sub: N(r.nesting_depth) > 0,
          });
        }
      } catch {}
    }
  }
  const rawOf = (id) => {
    const seen = new Set();
    let x = id;
    while (x && !seen.has(x)) {
      seen.add(x);
      const m = meta.get(x);
      if (m && m.raw) return m.raw;
      x = m ? m.parent : null;
    }
    return null;
  };

  let ids = [];
  try { ids = fs.readdirSync(brain, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return null; }

  let files = 0, bytes = 0;
  const sessions = [];
  for (const id of ids) {
    const file = path.join(brain, id, '.system_generated', 'logs', 'transcript.jsonl');
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    files++; bytes += text.length;
    const m = meta.get(id);
    const chunks = [];
    for (const line of text.split('\n')) {
      // A model step is the only line shape with both of these; skip the rest before parsing.
      if (!line || line.indexOf('"input_tokens"') < 0 || line.indexOf('"source":"MODEL"') < 0) continue;
      let o;
      try { o = JSON.parse(line); } catch { continue; }
      if (!o || o.source !== 'MODEL' || typeof o.input_tokens !== 'number') continue;
      const ts = Date.parse(o.created_at);
      if (!Number.isFinite(ts)) continue;
      chunks.push({
        ts, model: typeof o.model === 'string' && o.model ? o.model : 'unknown',
        in: o.input_tokens, out: N(o.output_tokens), cr: N(o.cache_read_tokens), cw: 0,
        cost: null, n: 1, sub: Boolean(m && m.sub),
      });
    }
    if (!chunks.length) continue;
    chunks.sort((a, b) => a.ts - b.ts);
    sessions.push({ agent: 'antigravity', sid: id, raw: rawOf(id), title: (m && m.title) || null, chunks });
  }
  if (!files) return null;
  return { agent: 'antigravity', sessions, files, bytes };
}

// Every other agent's sessions, and a line for took.sources. A provider that fails is left out
// with a note on stderr; the collection goes on.
async function readProviders(home, now) {
  const out = { sessions: [], sources: [] };
  for (const fn of [opencodeUsage, antigravityUsage]) {
    try {
      const r = await fn(home, now);
      if (!r) continue;
      out.sessions.push(...r.sessions);
      out.sources.push({ agent: r.agent, where: 'host', box: null, files: r.files, bytes: r.bytes });
    } catch (e) {
      process.stderr.write(`collect: ${fn.name} left out: ${e.message}\n`);
    }
  }
  return out;
}

// ---------------------------------------------------------------- dev containers, through docker
//
// Dev containers are found by the label devcontainer.local_folder, running or not. Their transcripts
// are read with `docker cp <id>:<dir> -` (a tar on stdout, which works on an exited container too)
// and kept, slimmed to what the collector uses, in <state>/containers/<id>.json:
//   - an exited container whose FinishedAt is unchanged is not asked again;
//   - a running one is listed with `docker exec find` and only the files whose size or mtime changed
//     are fetched (`docker exec tar`); if exec fails there, the whole folder is copied again;
//   - without state, everything is copied on every run.
// Every docker child has a timeout and is killed after it.

const CACHE_FMT = 1; // bump when what is kept per file changes
const AIC = '/home/vscode/.aic-sessions/tool-homes';

// The program that is docker and its first arguments: HERDR_USAGE_DOCKER (see the header), else `docker`.
function dockerCommand() {
  const v = process.env.HERDR_USAGE_DOCKER;
  if (!v) return ['docker'];
  let a;
  try { a = JSON.parse(v); } catch {}
  if (!Array.isArray(a) || !a.length || !a.every((x) => typeof x === 'string' && x)) throw new Error('HERDR_USAGE_DOCKER is not a JSON array of strings');
  return a;
}

function dockerRun(args, timeout, onData) {
  return new Promise((resolve) => {
    let child;
    try { const [cmd, ...first] = dockerCommand(); child = spawn(cmd, [...first, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) {
      resolve({ code: null, out: Buffer.alloc(0), err: '', fail: e.code === 'ENOENT' ? 'absent' : String(e.message || e) });
      return;
    }
    const out = [];
    let err = '';
    let fail = null;
    let done = false;
    const timer = setTimeout(() => { fail = 'timeout'; try { child.kill('SIGKILL'); } catch {} }, timeout);
    child.stdout.on('data', (d) => {
      if (!onData) { out.push(d); return; }
      try { onData(d); } catch (e) { fail = fail || String(e.message || e); try { child.kill('SIGKILL'); } catch {} }
    });
    child.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
    const end = (code, e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (e) fail = fail || (e.code === 'ENOENT' ? 'absent' : String(e.message || e));
      resolve({ code, out: Buffer.concat(out), err, fail });
    };
    child.on('error', (e) => end(null, e));
    child.on('close', (code) => end(code, null));
  });
}
const firstLine = (s) => String(s || '').trim().split('\n')[0].trim() || 'failed';

// A tar stream: onFile(name, size, mtimeSeconds, content) for each regular file.
class TarReader {
  constructor(onFile) { this.onFile = onFile; this.parts = []; this.have = 0; this.need = 512; this.hdr = null; this.pax = {}; this.longName = null; this.ended = false; }
  take(n) {
    const b = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts);
    this.parts = b.length > n ? [b.subarray(n)] : [];
    this.have = b.length - n;
    return b.subarray(0, n);
  }
  push(chunk) {
    if (this.ended) return;
    this.parts.push(chunk);
    this.have += chunk.length;
    while (!this.ended && this.have >= this.need) {
      if (!this.hdr) {
        const h = this.take(512);
        if (h.every((x) => x === 0)) { this.ended = true; break; }
        const str = (o, n) => { const s = h.subarray(o, o + n); const z = s.indexOf(0); return s.subarray(0, z < 0 ? n : z).toString('utf8'); };
        const num = (o, n) => {
          if (h[o] & 0x80) { let v = 0; for (let i = o + 1; i < o + n; i++) v = v * 256 + h[i]; return v; }
          const v = parseInt(str(o, n).trim() || '0', 8);
          return Number.isFinite(v) ? v : 0;
        };
        let name = str(0, 100);
        if (str(257, 5) === 'ustar') { const pre = str(345, 155); if (pre) name = pre + '/' + name; }
        const type = String.fromCharCode(h[156] || 48);
        const size = num(124, 12);
        this.hdr = { name, size, mtime: num(136, 12), type };
        this.need = Math.ceil(size / 512) * 512;
        if (this.need === 0) this.entry(Buffer.alloc(0));
      } else {
        const data = this.take(this.need).subarray(0, this.hdr.size);
        this.entry(data);
      }
    }
  }
  entry(data) {
    const h = this.hdr;
    this.hdr = null;
    this.need = 512;
    if (h.type === 'x') {
      const s = data.toString('utf8');
      let i = 0;
      while (i < s.length) {
        const sp = s.indexOf(' ', i);
        if (sp < 0) break;
        const len = parseInt(s.slice(i, sp), 10);
        if (!(len > 0)) break;
        const rec = s.slice(sp + 1, i + len - 1);
        const eq = rec.indexOf('=');
        if (eq > 0) this.pax[rec.slice(0, eq)] = rec.slice(eq + 1);
        i += len;
      }
      return;
    }
    if (h.type === 'L') { this.longName = data.toString('utf8').replace(/\0+$/, ''); return; }
    if (h.type === 'g' || h.type === 'K') return;
    const name = this.pax.path || this.longName || h.name;
    const mtime = this.pax.mtime ? Math.floor(Number(this.pax.mtime)) : h.mtime;
    this.pax = {};
    this.longName = null;
    if (h.type === '0' || h.type === '7' || h.type === '\0') this.onFile(name, data.length, mtime, data);
  }
}

// The first top-level cwd in a transcript held in memory (as firstCwd does on a file).
function firstCwdBuf(buf) {
  const end = Math.min(buf.length, HEAD_MOST);
  let s = 0;
  while (s < end) {
    let nl = buf.indexOf(10, s);
    if (nl < 0 || nl > end) nl = end;
    try { const o = JSON.parse(buf.toString('utf8', s, nl)); if (o && typeof o.cwd === 'string' && o.cwd) return o.cwd; } catch {}
    s = nl + 1;
  }
  return null;
}

// What the collector needs of a matched line, so the cache stays small. '!' stands for a line that
// does not parse (the collector counts it as bad).
function slim(agent, text) {
  let o;
  try { o = JSON.parse(text); } catch { return '!'; }
  if (!o || typeof o !== 'object') return '!';
  const p = o.payload && typeof o.payload === 'object' ? o.payload : null;
  if (agent === 'claude') {
    if (o.type === 'assistant') {
      const m = o.message && typeof o.message === 'object' ? { id: o.message.id, model: o.message.model, usage: o.message.usage } : o.message;
      return JSON.stringify({ type: o.type, timestamp: o.timestamp, cwd: o.cwd, sessionId: o.sessionId, isSidechain: o.isSidechain, requestId: o.requestId, uuid: o.uuid, message: m });
    }
    if (o.type === 'cost-state') return text;
    if (o.type === 'ai-title') return JSON.stringify({ type: o.type, aiTitle: o.aiTitle, sessionId: o.sessionId });
    return JSON.stringify({ type: o.type });
  }
  if (o.type === 'session_meta' && p) {
    const keep = {};
    for (const k of ['id', 'session_id', 'cwd', 'source', 'thread_source', 'forked_from_id', 'model']) if (k in p) keep[k] = p[k];
    return JSON.stringify({ timestamp: o.timestamp, type: o.type, payload: keep });
  }
  if (o.type === 'turn_context' && p) return JSON.stringify({ timestamp: o.timestamp, type: o.type, payload: { model: p.model } });
  if (o.type === 'event_msg' && p && p.type === 'token_count') return text;
  return JSON.stringify({ type: o.type });
}

function readFileEntry(agent, size, mtime, content) {
  const needles = (agent === 'claude' ? CLAUDE_NEEDLES : CODEX_NEEDLES).map((n) => Buffer.from(n));
  const lines = [];
  matchLines(content, needles, (s, e) => lines.push(slim(agent, content.toString('utf8', s, e))));
  return { size, mtime, cwd: agent === 'claude' ? firstCwdBuf(content) : null, lines };
}

// Copies a folder out of a container. → Map(rel -> entry) or throws.
async function copyFolder(id, dir, agent, timeout, reuse) {
  const files = new Map();
  const tar = new TarReader((name, size, mtime, content) => {
    const rel = name.split('/').slice(1).join('/'); // the copied folder's own name comes first
    if (!rel.endsWith('.jsonl')) return;
    const old = reuse && reuse[rel];
    files.set(rel, old && old.size === size && old.mtime === mtime ? old : readFileEntry(agent, size, mtime, content));
  });
  const r = await dockerRun(['cp', '-L', `${id}:${dir}`, '-'], timeout, (d) => tar.push(d));
  if (r.fail) throw new Error(r.fail);
  if (r.code !== 0) { const e = new Error(firstLine(r.err)); e.missing = /no such|could not find|not found/i.test(r.err); throw e; }
  return files;
}

// Fetches some files of a folder from a running container. → Map(rel -> entry) or throws.
async function fetchFiles(id, dir, rels, agent, timeout) {
  const files = new Map();
  const tar = new TarReader((name, size, mtime, content) => {
    const rel = name.replace(/^\.\//, '');
    if (rels.includes(rel)) files.set(rel, readFileEntry(agent, size, mtime, content));
  });
  const r = await dockerRun(['exec', '-w', '/', id, 'tar', '-cf', '-', '-C', dir, '--', ...rels], timeout, (d) => tar.push(d));
  if (r.fail) throw new Error(r.fail);
  if (r.code !== 0 && r.code !== 1) throw new Error(firstLine(r.err)); // 1: a file changed while read
  return files;
}

// Lists the transcripts under each candidate folder of a running container. → Map(dir -> Map(rel -> {size, mtime})) or null.
async function listFolders(id, dirs, timeout) {
  const r = await dockerRun(['exec', '-w', '/', id, 'find', ...dirs, '-type', 'f', '-name', '*.jsonl', '-printf', '%H\\t%s\\t%T@\\t%P\\n'], timeout);
  if (r.fail || (r.code !== 0 && r.code !== 1)) return null;
  const errs = r.err.split('\n').filter((l) => l.trim() && !/no such file/i.test(l));
  if (errs.length) return null; // no GNU find, or another failure
  const out = new Map();
  for (const line of r.out.toString('utf8').split('\n')) {
    const f = line.split('\t');
    if (f.length !== 4) continue;
    const dir = f[0].replace(/\/+$/, '');
    if (!out.has(dir)) out.set(dir, new Map());
    out.get(dir).set(f[3], { size: Number(f[1]), mtime: Math.floor(Number(f[2])) });
  }
  return out;
}

function candidates(info) {
  const env = {};
  for (const e of (info.Config && info.Config.Env) || []) { const i = e.indexOf('='); if (i > 0) env[e.slice(0, i)] = e.slice(i + 1); }
  const labels = (info.Config && info.Config.Labels) || {};
  let user = null;
  try {
    const meta = JSON.parse(labels['devcontainer.metadata'] || '[]');
    for (const m of Array.isArray(meta) ? meta : []) if (m && typeof m.remoteUser === 'string') user = m.remoteUser;
    if (!user) for (const m of Array.isArray(meta) ? meta : []) if (m && typeof m.containerUser === 'string') user = m.containerUser;
  } catch {}
  if (!user && info.Config && typeof info.Config.User === 'string') user = info.Config.User.split(':')[0];
  let home = env.HOME || null;
  if (!home && user !== null) home = user === '' || user === 'root' ? '/root' : /^[a-z_][a-z0-9_.-]*$/i.test(user) ? `/home/${user}` : null;
  if (!home && user === null) home = '/root';
  const uniq = (xs) => [...new Set(xs.filter(Boolean).map((x) => x.replace(/\/+$/, '')))];
  return {
    claude: uniq([env.CLAUDE_CONFIG_DIR && `${env.CLAUDE_CONFIG_DIR}/projects`, home && `${home}/.claude/projects`, `${AIC}/claude/projects`]),
    codex: uniq([env.CODEX_HOME && `${env.CODEX_HOME}/sessions`, home && `${home}/.codex/sessions`, `${AIC}/codex/sessions`]),
  };
}

async function readContainer(info, stateDir, timeout) {
  const id = info.Id;
  const st = info.State || {};
  const running = !!st.Running;
  const finished = String(st.FinishedAt || '');
  const cands = candidates(info);
  const cfile = stateDir ? path.join(stateDir, 'containers', `${id}.json`) : null;
  let cache = cfile ? readJson(cfile) : null;
  if (!cache || cache.fmt !== CACHE_FMT || cache.id !== id) cache = null;
  const longer = timeout * 10;
  const out = { roots: {}, files: {}, via: null };

  if (cache && !running && cache.finished === finished && !cache.running) {
    out.roots = cache.roots; out.files = cache.files; out.via = 'cache';
    return { out, cfile, write: false };
  }

  let listed = null;
  if (running && cache) listed = await listFolders(id, [...cands.claude, ...cands.codex], timeout);
  for (const agent of ['claude', 'codex']) {
    const old = cache && cache.files[agent] ? cache.files[agent] : null;
    if (listed) {
      const dir = cands[agent].find((d) => listed.has(d)) || null;
      out.roots[agent] = dir;
      if (!dir) { out.files[agent] = {}; continue; }
      const now = listed.get(dir);
      const reuse = old && cache.roots[agent] === dir ? old : {};
      const files = {};
      const changed = [];
      for (const [rel, m] of now) {
        const o = reuse[rel];
        if (o && o.size === m.size && o.mtime === m.mtime) files[rel] = o; else changed.push(rel);
      }
      if (changed.length) {
        let got;
        try { got = await fetchFiles(id, dir, changed, agent, longer); } catch { got = null; }
        if (got) for (const [rel, e] of got) files[rel] = e;
        else { const all = await copyFolder(id, dir, agent, longer, reuse); for (const k of Object.keys(files)) delete files[k]; for (const [rel, e] of all) files[rel] = e; }
      }
      out.files[agent] = files;
      out.via = out.via === 'full' ? 'full' : changed.length ? 'changed' : 'cache';
      continue;
    }
    // Copy the whole folder: the cached root first, then each candidate until one exists.
    const tryDirs = [...new Set([cache && cache.roots[agent], ...cands[agent]].filter(Boolean))];
    out.roots[agent] = null;
    out.files[agent] = {};
    for (const dir of tryDirs) {
      try {
        const files = await copyFolder(id, dir, agent, longer, old && cache.roots[agent] === dir ? old : null);
        out.roots[agent] = dir;
        out.files[agent] = Object.fromEntries(files);
        break;
      } catch (e) {
        if (!e.missing) throw e;
      }
    }
    out.via = 'full';
  }
  return { out, cfile, write: !!cfile, finished, running };
}

// → { status, sources: [...], entries: [...] }
async function readContainers(stateDir, timeout) {
  const t0 = Date.now();
  const ps = await dockerRun(['ps', '-a', '--no-trunc', '-q', '--filter', 'label=devcontainer.local_folder'], timeout);
  if (ps.fail) return { status: ps.fail, sources: [], entries: [], ms: Date.now() - t0 };
  if (ps.code !== 0) return { status: firstLine(ps.err), sources: [], entries: [], ms: Date.now() - t0 };
  const ids = ps.out.toString('utf8').split('\n').map((x) => x.trim()).filter(Boolean);
  let infos = [];
  if (ids.length) {
    const ins = await dockerRun(['inspect', ...ids], timeout);
    if (ins.fail) return { status: ins.fail, sources: [], entries: [], ms: Date.now() - t0 };
    try { infos = JSON.parse(ins.out.toString('utf8')); } catch { infos = []; }
    if (!Array.isArray(infos) || (ins.code !== 0 && !infos.length)) return { status: firstLine(ins.err), sources: [], entries: [], ms: Date.now() - t0 };
  }
  infos.sort((a, b) => (String(a.Id) < String(b.Id) ? -1 : 1));
  const results = await Promise.all(infos.map(async (info) => {
    const folder = ((info.Config && info.Config.Labels) || {})['devcontainer.local_folder'];
    const box = folder ? baseName(folder) : String(info.Name || info.Id).replace(/^\//, '');
    try { return { info, folder, box, ...(await readContainer(info, stateDir, timeout)) }; } catch (e) {
      return { info, folder, box, error: firstLine(e.message) };
    }
  }));
  const sources = [];
  const entries = [];
  for (const r of results) {
    if (r.error) { entries.push({ where: 'container', box: r.box, error: r.error }); continue; }
    const id12 = r.info.Id.slice(0, 12);
    for (const agent of ['claude', 'codex']) {
      const files = r.out.files[agent] || {};
      const rels = Object.keys(files).sort();
      const root = `/docker/${id12}/${agent}`;
      const src = { agent, where: 'container', box: r.box, project: r.folder || null, roots: [root], files: [], bytes: 0, data: new Map(), via: r.out.via };
      for (const rel of rels) { const f = `${root}/${rel}`; src.files.push(f); src.bytes += files[rel].size; src.data.set(f, files[rel]); }
      if (src.files.length) sources.push(src);
    }
    if (r.write) {
      try {
        fs.mkdirSync(path.dirname(r.cfile), { recursive: true });
        writeAtomic(r.cfile, { fmt: CACHE_FMT, id: r.info.Id, finished: r.finished, running: r.running, roots: r.out.roots, files: r.out.files });
      } catch (e) { process.stderr.write(`collect: container cache not kept: ${e.message}\n`); }
    }
  }
  // Caches of containers that are gone
  if (stateDir) {
    const dir = path.join(stateDir, 'containers');
    const keep = new Set(infos.map((i) => `${i.Id}.json`));
    let names = [];
    try { names = fs.readdirSync(dir); } catch {}
    for (const n of names) if (n.endsWith('.json') && !keep.has(n)) { try { fs.rmSync(path.join(dir, n), { force: true }); } catch {} }
  }
  return { status: 'ok', sources, entries, ms: Date.now() - t0 };
}

// ---------------------------------------------------------------- plugin evals
//
// `claude plugin eval` gives each run a config folder of its own, so its transcripts never reach
// ~/.claude/projects. What a run spent is in the result file the harness keeps under the plugin's
// project, <project>/<eval dir>/results/.../aggregate-result.json (schemaVersion 1): its cost, the
// judge's included, and its turns. Its tokens are only in its trace, which lives as long as the
// temp folder kept with --keep-temp. <state>/evals.json keeps every result file's runs and what
// each trace gave, so a trace is read once, its tokens outlive it, and an unchanged file (a project
// can hold 2,500 of them) is never parsed again.

const EVALS_V = 1; // evals.json
const EVAL_DEPTH = 4; // folders under results/ a result file can be in (--output-dir: <suite>/<case>/)
const EVAL_DIRS_MOST = 20000; // folders looked at under all results/ together, a collection
const TRACE_TAIL = 256 * 1024; // a trace's last bytes, where its last result line is

// A project's eval folders: `evals`, and the manifest's experimental.evals when it is a relative
// path of plain names.
function evalDirs(p) {
  const out = ['evals'];
  const m = readJson(path.join(p, '.claude-plugin', 'plugin.json'));
  const d = m && m.experimental && typeof m.experimental === 'object' ? m.experimental.evals : null;
  if (typeof d === 'string' && !path.posix.isAbsolute(d) && !path.win32.isAbsolute(d)) {
    const parts = d.split(/[\\/]/);
    if (parts.every((x) => x && x !== '.' && x !== '..')) { const j = path.join(...parts); if (!out.includes(j)) out.push(j); }
  }
  return out;
}

// Every aggregate-result.json under dir, at most EVAL_DEPTH folders down, symlinks not followed.
function findResults(dir, depth, out, budget) {
  if (budget.n-- <= 0) return;
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (e.isFile() && e.name === 'aggregate-result.json') out.push(path.join(dir, e.name));
    else if (e.isDirectory() && depth < EVAL_DEPTH) findResults(path.join(dir, e.name), depth + 1, out, budget);
  }
}

// A plugin eval's result → { model, judge, runs } or null. Claude Code's code-review evals write a
// file of the same name and another shape: only the shape tells them apart.
function evalResult(doc) {
  if (!doc || typeof doc !== 'object' || doc.schemaVersion !== 1 || !doc.suite || typeof doc.suite !== 'object' || !Array.isArray(doc.suite.plugins) || !Array.isArray(doc.cases)) return null;
  const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
  const str = (x) => (typeof x === 'string' && x ? x : null);
  const runs = [];
  for (const c of doc.cases) {
    if (!c || typeof c !== 'object' || !c.arms || typeof c.arms !== 'object') continue;
    const name = typeof c.name === 'string' ? c.name : '';
    for (const [arm, list] of Object.entries(c.arms)) {
      if (!Array.isArray(list)) continue;
      list.forEach((r, i) => {
        const start = r && typeof r === 'object' && typeof r.startedAt === 'string' ? Date.parse(r.startedAt) : NaN;
        if (!Number.isFinite(start)) return;
        const cost = Math.max(0, num(r.costUsd)); // the judge's included
        const trace = str(r.tracePath);
        runs.push({
          id: [r.startedAt, name, arm, trace ?? i], ts: start + Math.max(0, num(r.durationSeconds)) * 1000,
          cost, judge: Math.min(cost, Math.max(0, num(r.judgeCostUsd))), n: Math.max(0, Math.round(num(r.turns))), trace, tried: false, use: null,
        });
      });
    }
  }
  return { model: str(doc.suite.modelOverride), judge: str(doc.suite.judgeModel), runs };
}

// A kept trace's tokens and cost by model, { model: [in, out, cr, cw, usd] }, from its last result
// line (each is cumulative), or null.
function traceUsage(file) {
  if (path.basename(file) !== 'trace.jsonl') return null;
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return null; }
  try {
    const size = fs.fstatSync(fd).size;
    const last = (from) => {
      const buf = Buffer.allocUnsafe(size - from);
      let got = 0;
      while (got < buf.length) { const n = fs.readSync(fd, buf, got, buf.length - got, from + got); if (!n) break; got += n; }
      const lines = buf.toString('utf8', 0, got).split('\n');
      if (from > 0) lines.shift(); // cut
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].includes('"type":"result"')) continue;
        let o;
        try { o = JSON.parse(lines[i]); } catch { continue; }
        if (o && o.type === 'result' && o.modelUsage && typeof o.modelUsage === 'object' && !Array.isArray(o.modelUsage)) return o.modelUsage;
      }
      return null;
    };
    const mu = (size > TRACE_TAIL && last(size - TRACE_TAIL)) || last(0);
    if (!mu) return null;
    const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
    const use = {};
    for (const [model, u] of Object.entries(mu)) {
      if (u && typeof u === 'object') use[model] = [num(u.inputTokens), num(u.outputTokens), num(u.cacheReadInputTokens), num(u.cacheCreationInputTokens), num(u.costUSD)];
    }
    return Object.keys(use).length ? use : null;
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

// The runs of every plugin eval result under the folders, and under those evals.json remembers (a
// project whose transcripts are gone), each run once: a run in two files (a copied results folder)
// is the first file's, by path. → { found: [{ dir, model, judge, runs }], took } or null when
// there is no result file.
function readEvals(folders, stateDir) {
  const t0 = Date.now();
  const cfile = stateDir ? path.join(stateDir, 'evals.json') : null;
  let cache = cfile ? readJson(cfile) : null;
  let changed = false;
  // A cache, not a record: one that can't be read is made again (readState would set it aside).
  if (!cache || typeof cache !== 'object' || cache.v !== EVALS_V || !cache.files || typeof cache.files !== 'object') {
    changed = !!cfile && exists(cfile);
    cache = { files: {} };
  }
  const old = cache.files;
  const own = (f) => Object.prototype.hasOwnProperty.call(old, f) && old[f] && typeof old[f] === 'object' ? old[f] : null;
  const dirs = [...new Set([...folders, ...Object.keys(old).map((f) => own(f)?.dir)].filter((d) => typeof d === 'string' && d))].sort();
  const at = new Map(); // result file -> the project it was found in
  const budget = { n: EVAL_DIRS_MOST };
  for (const p of dirs) {
    for (const d of evalDirs(p)) {
      const found = [];
      findResults(path.join(p, d, 'results'), 0, found, budget);
      for (const f of found) if (!at.has(f)) at.set(f, p);
    }
  }
  const paths = [...at.keys()].sort();
  const files = {};
  for (const f of paths) {
    let st;
    try { st = fs.statSync(f); } catch { continue; }
    const o = own(f);
    const dir = at.get(f);
    if (o && o.size === st.size && o.mtime === st.mtimeMs && (o.runs === null || Array.isArray(o.runs))) {
      if (o.dir !== dir) { o.dir = dir; changed = true; }
      files[f] = o;
      continue;
    }
    changed = true;
    const r = evalResult(readJson(f)); // null: another shape, or unreadable; kept so, until the file changes
    const e = { dir, size: st.size, mtime: st.mtimeMs, model: r ? r.model : null, judge: r ? r.judge : null, runs: r ? r.runs : null };
    if (r && o && Array.isArray(o.runs)) { // written again: a run already known keeps what its trace gave
      const known = new Map(o.runs.filter((x) => x && Array.isArray(x.id)).map((x) => [JSON.stringify(x.id), x]));
      for (const x of e.runs) { const k = known.get(JSON.stringify(x.id)); if (k) { x.tried = !!k.tried; x.use = k.use ?? null; } }
    }
    files[f] = e;
  }
  // A file no longer found is forgotten, but not while its project can't be reached (a volume not
  // mounted): its traces may be gone by the time it is back. Kept, it counts for nothing.
  for (const f of Object.keys(old)) {
    if (files[f]) continue;
    const o = own(f);
    if (o && typeof o.dir === 'string' && o.dir && !isDir(o.dir)) files[f] = o; else changed = true;
  }

  const seen = new Set();
  const found = [];
  let n = 0, runs = 0, traces = 0;
  for (const f of paths) {
    const e = files[f];
    if (!e || !Array.isArray(e.runs)) continue;
    n++;
    const mine = [];
    for (const x of e.runs) {
      if (!x || !Array.isArray(x.id)) continue;
      const k = JSON.stringify(x.id);
      if (seen.has(k)) continue;
      seen.add(k);
      // Looked at once, found or not: a deleted trace doesn't come back.
      if (!x.tried && typeof x.trace === 'string') { x.tried = true; x.use = traceUsage(x.trace); changed = true; }
      if (x.use) traces++;
      mine.push(x);
    }
    runs += mine.length;
    if (mine.length) found.push({ dir: e.dir, model: e.model, judge: e.judge, runs: mine });
  }
  if (cfile && changed) {
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      writeAtomic(cfile, { v: EVALS_V, files });
    } catch (e) { process.stderr.write(`collect: eval results not kept: ${e.message}\n`); }
  }
  return n ? { found, took: { files: n, runs, traces, ms: Date.now() - t0 } } : null;
}

// ---------------------------------------------------------------- collecting

class Collector {
  constructor() {
    this.bad = 0;
    this.lines = 0;
    this.claude = new Map(); // file -> state
    this.codex = new Map();
    this.heads = new Map(); // file -> its first cwd, for files that are not on this disk
  }

  line(src, file, s) {
    this.lines++;
    let o;
    try { o = JSON.parse(s); } catch { this.bad++; return; }
    if (!o || typeof o !== 'object') { this.bad++; return; }
    if (src.agent === 'claude') this.claudeLine(src, file, o);
    else this.codexLine(src, file, o);
  }

  claudeFile(src, file) {
    let st = this.claude.get(file);
    if (!st) {
      const root = src.roots.find((r) => file.startsWith(r + path.sep)) || src.roots[0];
      const rel = path.relative(root, file).split(path.sep);
      // <projdir>/<session>.jsonl, or <projdir>/<session>/subagents/agent-*.jsonl
      const session = rel.length >= 3 ? rel[1] : path.basename(file, '.jsonl');
      st = { src, file, projdir: path.join(root, rel[0]), session, sub: rel.length >= 3, msgs: new Map(), costs: [], cwd: null, title: null, maxTs: -Infinity };
      this.claude.set(file, st);
    }
    return st;
  }

  claudeLine(src, file, o) {
    const st = this.claudeFile(src, file);
    if (o.type === 'ai-title') { if (typeof o.aiTitle === 'string' && o.aiTitle) st.title = o.aiTitle; return; }
    if (o.type === 'cost-state') {
      if (typeof o.totalCostUSD === 'number' && o.modelUsage && typeof o.modelUsage === 'object') st.costs.push(o);
      return;
    }
    if (o.type !== 'assistant') return;
    const m = o.message;
    const u = m && m.usage;
    if (!u || typeof u !== 'object') return;
    const model = typeof m.model === 'string' ? m.model : 'unknown';
    if (model === '<synthetic>') return;
    const ts = Date.parse(o.timestamp);
    if (!Number.isFinite(ts)) { this.bad++; return; }
    const id = m.id || o.requestId || o.uuid;
    if (!id) return;
    const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
    const cw = num(u.cache_creation_input_tokens);
    const split = u.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation : null;
    const cw1h = split ? Math.min(cw, num(split.ephemeral_1h_input_tokens)) : 0;
    if (st.cwd === null && typeof o.cwd === 'string' && o.cwd) st.cwd = o.cwd;
    if (ts > st.maxTs) st.maxTs = ts;
    st.msgs.set(id, {
      id, ts, model, sub: st.sub || o.isSidechain === true,
      in: num(u.input_tokens), out: num(u.output_tokens), cr: num(u.cache_read_input_tokens), cw, cw5: cw - cw1h, cw1h,
    });
  }

  codexFile(src, file) {
    let st = this.codex.get(file);
    if (!st) { st = { src, file, meta: null, model: null, prevTotal: undefined, events: [], limits: [] }; this.codex.set(file, st); }
    return st;
  }

  codexLine(src, file, o) {
    const st = this.codexFile(src, file);
    const p = o.payload;
    if (!p || typeof p !== 'object') return;
    if (o.type === 'session_meta') { if (!st.meta) st.meta = p; return; }
    if (o.type === 'turn_context') { if (typeof p.model === 'string' && p.model) st.model = p.model; return; }
    if (o.type !== 'event_msg' || p.type !== 'token_count') return;
    const ts = Date.parse(o.timestamp);
    if (!Number.isFinite(ts)) { this.bad++; return; }
    if (p.rate_limits && typeof p.rate_limits === 'object') {
      st.limits.push({ ts, fp: JSON.stringify(p), rl: p.rate_limits });
    }
    const info = p.info;
    const last = info && info.last_token_usage;
    if (!last || typeof last !== 'object') return;
    const total = info.total_token_usage ? info.total_token_usage.total_tokens : undefined;
    if (total !== undefined && total === st.prevTotal) return; // repeats the previous event
    if (total !== undefined) st.prevTotal = total;
    st.events.push({ ts, fp: JSON.stringify([info.total_token_usage ?? null, last]), model: st.model, u: last });
  }
}

// ---------------------------------------------------------------- projects

function herdrWorktrees(home) {
  const s = readJson(path.join(home, '.config', 'herdr-app', 'settings.json'));
  const d = s && s.worktrees && typeof s.worktrees.directory === 'string' && s.worktrees.directory;
  return d ? expandHome(d, home) : path.join(home, '.herdr', 'worktrees');
}

const sepOf = (p) => (WIN_PATH.test(p) && p.includes('\\') ? '\\' : '/');
// The parts of p under the folder dir: [] for dir itself, null when p is not inside it.
function partsUnder(p, dir) {
  if (WIN_PATH.test(p) && WIN_PATH.test(dir)) {
    const rel = path.win32.relative(dir, p);
    if (rel === '') return [];
    return rel === '..' || rel.startsWith('..\\') || path.win32.isAbsolute(rel) ? null : rel.split('\\');
  }
  if (p === dir) return [];
  return p.startsWith(dir + '/') ? p.slice(dir.length + 1).split('/') : null;
}

function claudeWorktree(p) {
  const m = p.match(WIN_PATH.test(p) ? /^(.+?)[\\/]\.claude[\\/]worktrees[\\/][^\\/]+([\\/].*)?$/ : /^(.+?)\/\.claude\/worktrees\/[^/]+(\/.*)?$/);
  return m && !/^[a-z]:$/i.test(m[1]) ? m[1] + (m[2] || '') : p; // not C:\.claude\worktrees\x, as not /.claude/worktrees/x
}

function decodeProjdir(dir) {
  // Lossy: Claude Code writes every '/', '.' and '_' as '-'. Used only when no transcript says its cwd.
  return path.basename(dir).replace(/-/g, '/') || '/';
}

// Maps raw project paths to the paths rows show.
function projectMapper(raws, wt) {
  const byBase = new Map();
  for (const r of raws) {
    if (r.where !== 'host') continue;
    const p = claudeWorktree(r.path);
    if (partsUnder(p, wt)) continue;
    const win = WIN_PATH.test(p);
    const b = win ? baseName(p).toLowerCase() : baseName(p);
    if (!byBase.has(b)) byBase.set(b, new Map());
    const k = win ? p.replace(/\\/g, '/').toLowerCase() : p; // one folder, however it is written
    if (!byBase.get(b).has(k)) byBase.get(b).set(k, p);
  }
  const unique = (b) => { const s = byBase.get(b); return s && s.size === 1 ? [...s.values()][0] : null; };
  return (p) => {
    p = claudeWorktree(p);
    const rest = partsUnder(p, wt);
    if (rest && rest.length >= 2 && rest[0]) {
      const repo = unique(WIN_PATH.test(p) ? rest[0].toLowerCase() : rest[0]) || wt + sepOf(wt) + rest[0];
      const tail = rest.slice(2).join(sepOf(repo));
      p = repo + (tail ? sepOf(repo) + tail : '');
    }
    return p;
  };
}

// ---------------------------------------------------------------- aggregation

const SEP = '\u0001';
const rowKey = (r, withHour) => [r.d, withHour ? r.h : null, r.agent, r.where, r.box, r.project, r.model, r.sub].join(SEP);
const sessKey = (r) => [r.d, r.agent, r.where, r.box, r.project].join(SEP);
const weight = (m) => m.in + 5 * m.out + 0.1 * m.cr + 1.25 * m.cw5 + 2 * m.cw1h;
const round6 = (x) => Math.round(x * 1e6) / 1e6;

// A Codex window's readings [ms, pct] (copies and other limits already left out) as its trail.
// Inside a window it only rises, at most one point an hour (a rise inside the hour of the last
// point moves that point). A reading under the last by fewer than CHECK_POINTS is noise; one by
// CHECK_POINTS or more is held, and believed as a reset of the limit once a reading at least
// CONFIRM_MS later is as low, with none in between that denies it: OpenAI's servers have
// disagreed for an hour about the window (0% from one, 9% from another, turn by turn), and in 60
// weeks of readings no reset was found that way. A reset is a restart [the time of the first low
// reading, the reading before it], and two points that a later rise never moves (the first low
// reading and the one that confirmed it), so the trail read again says the same.
// Keep recent readings, including flat ones, for the chart's burst projection. One per minute
// bounds the snapshot even when many sessions report the same account limit.
function codexTrail(points, now = Infinity) {
  const trail = [], restarts = [], samples = [];
  const sample = (ts, pct) => {
    if (ts < now - CODEX_SAMPLE_MS || ts > now) return;
    const last = samples[samples.length - 1];
    if (last && Math.floor(last[0] / 60000) === Math.floor(ts / 60000)) samples.pop();
    samples.push([ts, pct]);
  };
  let fixed = -1, pend = null;
  for (const [ts, pct] of [...points].sort((a, b) => a[0] - b[0])) {
    const last = trail[trail.length - 1];
    if (last && pct <= last[1] - CHECK_POINTS) {
      if (!pend) pend = [ts, pct];
      else if (ts - pend[0] >= CONFIRM_MS) {
        restarts.push([pend[0], last[1]]);
        trail.push([pend[0], pend[1]], [ts, Math.max(pct, pend[1])]);
        samples.length = 0;
        sample(pend[0], pend[1]);
        sample(ts, Math.max(pct, pend[1]));
        fixed = trail.length - 1;
        pend = null;
      }
      continue;
    }
    pend = null;
    if (!last || pct >= last[1]) sample(ts, pct);
    if (last && pct <= last[1]) continue;
    if (last && trail.length - 1 !== fixed && Math.floor(ts / 3600000) === Math.floor(last[0] / 3600000)) { last[0] = ts; last[1] = pct; continue; }
    trail.push([ts, pct]);
  }
  return { trail, restarts, samples, pct: trail.length ? trail[trail.length - 1][1] : null };
}

// A Codex reading of a model's own limit (Spark's: a limit_name, a limit_id other than codex),
// not the account's.
const codexOwnLimit = (rl) => (typeof rl.limit_name === 'string' && rl.limit_name !== '') || (typeof rl.limit_id === 'string' && rl.limit_id !== 'codex');

// The earlier weeks of a limit, newest first, from { resets: trail }: the highest reading each reached.
function earlierWeeks(weeks, current) {
  return Object.keys(weeks).sort((a, b) => Number(a) - Number(b)).filter((k) => k !== current && Array.isArray(weeks[k])).reverse().map((k) => ({
    resets: Number(k), peak: weeks[k].reduce((m, x) => (Array.isArray(x) && typeof x[1] === 'number' && x[1] > m ? x[1] : m), 0),
  }));
}

// A later reset can appear briefly while the earlier-reset window is still in use.
// Keep it in the cache in case it resumes. Leave it out of history when its entire
// trail falls between readings of the earlier-reset window.
function earlierCodexWeeks(weeks, current) {
  const spans = Object.keys(weeks).flatMap((key) => {
    const trail = pairs(weeks[key]);
    return trail.length ? [{ key, resets: Number(key), first: trail[0][0], last: trail.at(-1)[0] }] : [];
  });
  const prior = Object.fromEntries(spans
    .filter((w) => !spans.some((other) => other.resets < w.resets && other.first < w.first && other.last > w.last))
    .map(({ key }) => [key, weeks[key]]));
  return earlierWeeks(prior, current);
}

// evals: (the folders host sessions started in) → readEvals()'s answer, or null for none.
// providers: OpenCode's and Antigravity's sessions, from readProviders(), whose rows are added here.
function finish(col, sources, home, now, evals = null, providers = []) {
  const today = localParts(now).d;
  const hourlyFrom = dayShift(today, -(HOURLY_DAYS - 1));
  const wt = herdrWorktrees(home);

  // --- Claude: one copy of each message. A resumed session copies its parent's messages into a
  // new file and goes on from there, so the copy kept is the one in the file that ends first.
  const cfiles = [...col.claude.values()].sort((a, b) => a.maxTs - b.maxTs || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const owner = new Map(); // message id -> file state
  for (const st of cfiles) for (const id of st.msgs.keys()) if (!owner.has(id)) owner.set(id, st);

  // sessions: their files, cost-state and starting folder
  const sessions = new Map(); // src.id:session -> {src, main, files, cs, msgs}
  const byPath = [...col.claude.values()].sort((a, b) => (a.file < b.file ? -1 : 1));
  const sess = (st) => {
    const k = st.src.id + ':' + st.session;
    let s = sessions.get(k);
    if (!s) { s = { key: k, src: st.src, projdir: st.projdir, session: st.session, main: null, subs: [], cs: null, msgs: [], raw: null, project: null }; sessions.set(k, s); }
    return s;
  };
  for (const st of byPath) {
    const s = sess(st);
    if (st.sub) s.subs.push(st); else s.main = st;
    for (const c of st.costs) if (!s.cs || c.totalCostUSD > s.cs.totalCostUSD) s.cs = c;
    for (const m of st.msgs.values()) if (owner.get(m.id) === st) s.msgs.push(m);
  }
  // sessions whose main file has no usage line still need their files known
  for (const src of sources) {
    if (src.agent !== 'claude') continue;
    for (const f of src.files) if (!col.claude.has(f)) col.claudeFile(src, f);
  }
  for (const st of col.claude.values()) { const s = sess(st); if (!st.sub && !s.main) s.main = st; else if (st.sub && !s.subs.includes(st)) s.subs.push(st); }

  // A resumed session's cost-state goes on counting from its parent's (the same startTime): what a
  // session spent itself is its total less the one before it in that chain.
  {
    const chains = new Map();
    for (const s of sessions.values()) {
      if (!s.cs) continue;
      s.own = s.cs.modelUsage;
      const t = s.cs.startTime;
      if (typeof t !== 'number') continue;
      const k = [s.src.id, s.projdir, t].join(SEP);
      if (!chains.has(k)) chains.set(k, []);
      chains.get(k).push(s);
    }
    const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
    for (const chain of chains.values()) {
      if (chain.length < 2) continue;
      chain.sort((a, b) => a.cs.totalCostUSD - b.cs.totalCostUSD || (a.key < b.key ? -1 : 1));
      for (let i = chain.length - 1; i > 0; i--) {
        const cur = chain[i].cs.modelUsage;
        const prev = chain[i - 1].cs.modelUsage;
        const own = {};
        for (const [model, mu] of Object.entries(cur)) {
          const pu = prev[model] || {};
          const d = {};
          for (const f of ['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens', 'costUSD']) d[f] = Math.max(0, num(mu[f]) - num(pu[f]));
          if (d.costUSD > 0 || d.outputTokens > 0) own[model] = d;
        }
        chain[i].own = own;
      }
    }
  }

  const raws = [];
  for (const s of sessions.values()) {
    const head = (st) => (col.heads.has(st.file) ? col.heads.get(st.file) : firstCwd(st.file));
    let cwd = s.main ? head(s.main) : null;
    if (!cwd) for (const st of s.subs) { cwd = head(st); if (cwd) break; }
    if (!cwd) cwd = (s.main && s.main.cwd) || (s.subs.find((x) => x.cwd) || {}).cwd || decodeProjdir(s.projdir);
    s.raw = cwd;
    s.title = (s.main && s.main.title) || (s.subs.find((x) => x.title) || {}).title || null;
    if (s.src.where === 'host') raws.push({ path: cwd, where: s.src.where });
  }

  // --- Codex: one copy of each event, the earliest (a forked thread replays its parent's)
  const xfiles = [...col.codex.values()].sort((a, b) => (a.file < b.file ? -1 : 1));
  const best = new Map();
  for (const st of xfiles) for (const ev of st.events) {
    const b = best.get(ev.fp);
    if (!b || ev.ts < b.ev.ts) best.set(ev.fp, { ev, st });
  }
  for (const st of xfiles) {
    const cwd = st.meta && typeof st.meta.cwd === 'string' && st.meta.cwd ? st.meta.cwd : null;
    st.raw = cwd || '/';
    if (cwd && st.src.where === 'host') raws.push({ path: cwd, where: st.src.where });
  }

  // --- OpenCode and Antigravity: their folders have to be known before the mapper is made.
  for (const s of providers) if (s.raw) raws.push({ path: s.raw, where: 'host' });

  const mapProject = projectMapper(raws, wt);
  // Plugin evals are run from their project: look where host sessions started, and in the
  // repository of a worktree.
  let ev = null;
  if (evals) {
    const starts = [...new Set(raws.map((r) => r.path))];
    try { ev = evals([...new Set([...starts, ...starts.map(mapProject)])]); } catch (e) {
      process.stderr.write(`collect: plugin evals left out: ${e.message}\n`);
    }
  }

  // --- Claude cost
  const rate = new Map(); // model -> [usd, weight]
  for (const s of sessions.values()) {
    s.project = s.src.project || mapProject(s.raw);
    s.groups = new Map();
    for (const m of s.msgs) {
      let g = s.groups.get(m.model);
      if (!g) { g = { w: 0, n: 0 }; s.groups.set(m.model, g); }
      g.w += weight(m);
      g.n++;
    }
    if (!s.own) continue;
    for (const [model, mu] of Object.entries(s.own)) {
      const g = s.groups.get(model);
      if (!g || !(g.w > 0) || typeof mu.costUSD !== 'number') continue;
      const r = rate.get(model) || [0, 0];
      r[0] += mu.costUSD;
      r[1] += g.w;
      rate.set(model, r);
    }
  }

  const rows = new Map();
  const sessRows = new Map();
  const punchFrom = dayShift(today, -PUNCH_DAYS);
  const punch = new Map(); // dow*24+h -> {n, cost}
  const recent = new Map(); // agent, where, box, project -> what the last 60 and 15 minutes cost
  let firstDay = null;
  // The folders the mapper moved (a worktree), and the day rows and session rows read there, by the
  // keys they would have under the folder itself: remapHistory.
  const readAt = new Map(); // base -> the folder it was read at
  const unmapped = { rows: new Set(), sessions: new Set() };
  const from = (base, raw) => { if (base.where === 'host' && raw !== base.project) readAt.set(base, raw); return base; };
  const add = (base, m, cost, sessionId) => {
    const { d, h, dow } = localParts(m.ts);
    if (m.ts > now - RECENT_MS && m.ts <= now + RECENT_SHORT_MS) {
      const k = JSON.stringify([base.agent, base.where, base.box, base.project]);
      let x = recent.get(k);
      if (!x) { x = { agent: base.agent, where: base.where, box: base.box, project: base.project, cost15: 0, cost60: 0, n15: 0, n60: 0, tok60: 0, last: 0, ...(base.agent === 'codex' ? { est: true } : {}) }; recent.set(k, x); }
      const n = m.count ?? 1;
      // Codex's rows are priced when the document is printed; its recent cost is priced here.
      const rc = cost ?? (base.agent === 'codex' ? codexCost(m.model, m) : null);
      x.n60 += n; x.tok60 += tokSum(m); if (rc !== null) x.cost60 += rc;
      if (m.ts > now - RECENT_SHORT_MS) { x.n15 += n; if (rc !== null) x.cost15 += rc; }
      if (n > 0 && m.ts > x.last) x.last = m.ts;
    }
    if (firstDay === null || d < firstDay) firstDay = d; // the days before it have no record at all
    if (d >= punchFrom && d <= today) {
      const k = dow * 24 + h;
      let p = punch.get(k);
      if (!p) { p = { dow, h, cost: 0, n: 0 }; punch.set(k, p); }
      p.n += m.count ?? 1;
      if (cost !== null) p.cost += cost;
    }
    const r = { d, h: d >= hourlyFrom ? h : null, ...base, model: m.model, sub: !!m.sub };
    if (readAt.has(base)) {
      const there = { ...r, project: readAt.get(base) };
      unmapped.rows.add(rowKey(there, false));
      if (sessionId !== null) unmapped.sessions.add(sessKey(there));
    }
    const k = rowKey(r, true);
    let row = rows.get(k);
    if (!row) { row = { ...r, n: 0, in: 0, out: 0, cr: 0, cw: 0, cost: null }; rows.set(k, row); }
    row.n += m.count ?? 1;
    row.in += m.in; row.out += m.out; row.cr += m.cr; row.cw += m.cw;
    if (cost !== null) row.cost = (row.cost ?? 0) + cost;
    if (sessionId !== null) {
      const sk = sessKey(r);
      let sr = sessRows.get(sk);
      if (!sr) { sr = { d, agent: r.agent, where: r.where, box: r.box, project: r.project, ids: new Set() }; sessRows.set(sk, sr); }
      sr.ids.add(sessionId);
    }
  };

  const tops = [];
  const sortedSessions = [...sessions.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (const s of sortedSessions) {
    const base = from({ agent: 'claude', where: s.src.where, box: s.src.box, project: s.project }, s.raw);
    const cs = s.own || null;
    const t = { cost: 0, tok: 0, subTok: 0, models: new Map() };
    const spent = (model, cost, sub, tok) => {
      t.tok += tok;
      if (sub) t.subTok += tok;
      if (cost === null) return;
      t.cost += cost;
      t.models.set(model, (t.models.get(model) || 0) + cost);
    };
    for (const m of s.msgs) {
      const g = s.groups.get(m.model);
      const mu = cs && cs[m.model];
      let cost = null;
      if (mu && typeof mu.costUSD === 'number' && g) cost = g.w > 0 ? (mu.costUSD * weight(m)) / g.w : mu.costUSD / g.n;
      else { const r = rate.get(m.model); if (r && r[1] > 0) cost = (weight(m) * r[0]) / r[1]; }
      add(base, m, cost, s.key);
      spent(m.model, cost, m.sub, tokSum(m));
    }
    // Cost Claude Code counted for a model with no message in the transcripts (title and summary
    // calls): a row with n 0, so the total matches its own figure.
    if (cs) {
      const lastTs = s.msgs.length ? s.msgs.reduce((a, m) => (m.ts > a ? m.ts : a), -Infinity) : Number(s.cs.startTime);
      if (Number.isFinite(lastTs)) for (const [model, mu] of Object.entries(cs)) {
        if (s.groups.has(model) || typeof mu.costUSD !== 'number' || model === '<synthetic>') continue;
        const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
        const m = {
          ts: lastTs, model, sub: false, count: 0,
          in: num(mu.inputTokens), out: num(mu.outputTokens), cr: num(mu.cacheReadInputTokens), cw: num(mu.cacheCreationInputTokens),
        };
        add(base, m, mu.costUSD, null);
        spent(model, mu.costUSD, false, tokSum(m));
      }
    }
    if (s.msgs.length) {
      let first = Infinity;
      let last = -Infinity;
      for (const m of s.msgs) { if (m.ts < first) first = m.ts; if (m.ts > last) last = m.ts; }
      let model = null;
      let most = -1;
      for (const [k, v] of [...t.models].sort((a, b) => (a[0] < b[0] ? -1 : 1))) if (v > most) { most = v; model = k; }
      if (model === null) model = s.msgs[0].model;
      tops.push({
        agent: 'claude', sessionId: s.session, project: s.project, where: s.src.where, box: s.src.box, title: s.title,
        first, last, n: s.msgs.length, tok: t.tok, cost: round6(t.cost), model, sub: t.tok > 0 ? Math.round((t.subTok / t.tok) * 1e4) / 1e4 : 0,
      });
    }
  }

  // A Codex session is its thread and the sub-agent threads forked from it (one session_id).
  const xtops = new Map();
  for (const st of xfiles) {
    const meta = st.meta || {};
    const src = meta.source;
    const sub = !!(src && typeof src === 'object' && src.subagent) || meta.thread_source === 'subagent';
    const base = from({ agent: 'codex', where: st.src.where, box: st.src.box, project: st.src.project || mapProject(st.raw) }, st.raw);
    const sid = `${st.src.id}:${meta.session_id || meta.id || path.basename(st.file, '.jsonl')}`;
    for (const ev of st.events) {
      const b = best.get(ev.fp);
      if (!b || b.ev !== ev) continue;
      const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
      const u = ev.u;
      const input = num(u.input_tokens);
      const cached = Math.min(input, num(u.cached_input_tokens));
      const m = {
        ts: ev.ts, model: ev.model || meta.model || 'unknown', sub,
        in: input - cached, out: num(u.output_tokens), cr: cached, cw: num(u.cache_write_input_tokens),
      };
      add(base, m, null, sid);
      let x = xtops.get(sid);
      if (!x) {
        x = { agent: 'codex', sessionId: meta.session_id || meta.id || path.basename(st.file, '.jsonl'), project: base.project, where: base.where, box: base.box, title: null,
          first: Infinity, last: -Infinity, n: 0, tok: 0, subTok: 0, cost: null, models: new Map() };
        xtops.set(sid, x);
      }
      if (!sub) { x.project = base.project; x.where = base.where; x.box = base.box; }
      const tok = tokSum(m);
      const c = codexCost(m.model, m);
      x.n++; x.tok += tok; if (sub) x.subTok += tok;
      if (c !== null) x.cost = (x.cost ?? 0) + c;
      x.models.set(m.model, (x.models.get(m.model) || 0) + tok);
      if (m.ts < x.first) x.first = m.ts;
      if (m.ts > x.last) x.last = m.ts;
    }
  }
  for (const x of [...xtops.keys()].sort().map((k) => xtops.get(k))) {
    let model = null;
    let most = -1;
    for (const [k, v] of [...x.models].sort((a, b) => (a[0] < b[0] ? -1 : 1))) if (v > most) { most = v; model = k; }
    const { models, subTok, ...rest } = x;
    tops.push({ ...rest, model, cost: x.cost === null ? null : round6(x.cost), est: true, sub: x.tok > 0 ? Math.round((subTok / x.tok) * 1e4) / 1e4 : 0 });
  }

  // --- OpenCode and Antigravity: a session's steps are rows, with its own cost when it has one.
  for (const s of providers) {
    if (!s.chunks.length) continue;
    const raw = s.raw || '';
    const base = from({ agent: s.agent, where: 'host', box: null, project: mapProject(raw) }, raw);
    let tok = 0, cost = 0, anyCost = false, first = Infinity, last = -Infinity, n = 0, subTok = 0;
    const models = new Map();
    for (const c of s.chunks) {
      add(base, { ts: c.ts, model: c.model, sub: c.sub, in: c.in, out: c.out, cr: c.cr, cw: c.cw, count: c.n }, c.cost, s.sid);
      const t = tokSum(c);
      tok += t; n += c.n;
      if (c.sub) subTok += t;
      if (typeof c.cost === 'number') { anyCost = true; cost += c.cost; }
      models.set(c.model, (models.get(c.model) || 0) + t);
      if (c.ts < first) first = c.ts;
      if (c.ts > last) last = c.ts;
    }
    if (!Number.isFinite(first)) continue;
    let model = null, most = -1;
    for (const [k, v] of [...models].sort((a, b) => (a[0] < b[0] ? -1 : 1))) if (v > most) { most = v; model = k; }
    tops.push({
      agent: s.agent, sessionId: s.sid, project: base.project, where: 'host', box: null, title: s.title,
      first, last, n, tok, cost: anyCost ? round6(cost) : null,
      model: model || (s.chunks[0] && s.chunks[0].model) || 'unknown',
      sub: tok > 0 ? Math.round((subTok / tok) * 1e4) / 1e4 : 0,
    });
  }

  // --- Plugin evals: a run is a session of its project, at its end, marked where 'eval'. With its
  // trace's tokens, a row a model and its turns on the costliest; without, its cost alone, on the
  // suite's model. The judge's cost is a row of its own. Not among the biggest sessions.
  for (const e of ev ? ev.found : []) {
    const base = { agent: 'claude', where: 'eval', box: null, project: mapProject(e.dir) };
    for (const x of e.runs) {
      const sid = 'eval:' + JSON.stringify(x.id);
      const none = { ts: x.ts, sub: false, in: 0, out: 0, cr: 0, cw: 0 };
      const use = x.use && typeof x.use === 'object' ? Object.entries(x.use).filter(([, u]) => Array.isArray(u)).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)) : [];
      let model = e.model || 'unknown';
      if (use.length) {
        model = use.reduce((a, b) => (b[1][4] > a[1][4] ? b : a))[0]; // ties: the first by name
        for (const [m, u] of use) {
          add(base, { ts: x.ts, model: m, sub: false, count: m === model ? x.n : 0, in: u[0], out: u[1], cr: u[2], cw: u[3] }, u[4], m === model ? sid : null);
        }
      } else add(base, { ...none, model, count: x.n }, x.cost - x.judge, sid);
      if (x.judge > 0) add(base, { ...none, model: e.judge || model, count: 0 }, x.judge, null);
    }
  }

  // --- Codex limits: the newest event carrying them, replays of other files' events left out, and
  // copies of another thread's history (CODEX_BURST_MS) and a model's own limits too.
  // Every reading of the weekly window, grouped by its reset (codexWindows), is that window's
  // trail (codexTrail): at most one point an hour, only a rise but at a reset of the limit.
  let codexLimits = null;
  const codexWindows = [];
  {
    const firstFile = new Map(); // fingerprint -> [minTs, file]
    for (const st of xfiles) for (const l of st.limits) {
      const f = firstFile.get(l.fp);
      if (!f || l.ts < f[0]) firstFile.set(l.fp, [l.ts, st.file]);
    }
    let newest = null;
    const weekly = [];
    for (const st of xfiles) st.limits.forEach((l, i, a) => {
      const near = (j) => j >= 0 && j < a.length && Math.abs(a[j].ts - l.ts) <= CODEX_BURST_MS;
      l.copy = near(i - 1) || near(i + 1);
    });
    for (const st of xfiles) for (const l of st.limits) {
      if (firstFile.get(l.fp)[1] !== st.file || l.copy || codexOwnLimit(l.rl)) continue;
      if (!newest || l.ts > newest.ts) newest = l;
      const w = [l.rl.primary, l.rl.secondary].find((x) => x && typeof x === 'object' && x.window_minutes === CODEX_WEEK_MIN && typeof x.used_percent === 'number' && typeof x.resets_at === 'number');
      if (w) weekly.push([l.ts, w.used_percent, w.resets_at * 1000]);
    }
    weekly.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (const [ts, pct, resets] of weekly) {
      let win = codexWindows.find((x) => Math.abs(x.resets - resets) <= CODEX_JITTER_MS);
      if (!win) { win = { resets, points: [] }; codexWindows.push(win); }
      win.points.push([ts, pct]);
    }
    for (const win of codexWindows) Object.assign(win, codexTrail(win.points, now));
    if (newest) {
      const w = (p) => (p && typeof p === 'object' ? {
        pct: typeof p.used_percent === 'number' ? p.used_percent : null,
        windowMinutes: typeof p.window_minutes === 'number' ? p.window_minutes : null,
        resets: typeof p.resets_at === 'number' ? p.resets_at * 1000 : null,
      } : null);
      codexLimits = { at: newest.ts, plan: newest.rl.plan_type ?? null, primary: w(newest.rl.primary), secondary: w(newest.rl.secondary) };
      const wk = [codexLimits.primary, codexLimits.secondary].find((x) => x && x.windowMinutes === CODEX_WEEK_MIN && x.resets !== null && x.pct !== null);
      const win = wk ? codexWindows.find((x) => Math.abs(x.resets - wk.resets) <= CODEX_JITTER_MS) : null;
      if (wk && win) {
        codexLimits.week = { pct: win.pct, resets: wk.resets, trail: win.trail, restarts: win.restarts, samples: win.samples };
        win.current = true;
      }
      codexLimits.weeks = [];
    }
  }

  const outRows = [...rows.values()].map((r) => ({ ...r, cost: r.cost === null ? null : round6(r.cost) }));
  const outSess = [...sessRows.values()].map(({ ids, ...r }) => ({ ...r, n: ids.size }));
  const topFrom = now - TOP_DAYS * 86400000;
  const top = tops.filter((x) => x.last >= topFrom).sort((a, b) => b.tok - a.tok || (a.sessionId < b.sessionId ? -1 : 1)).slice(0, TOP_MOST);
  const punchOut = [...punch.values()].filter((p) => p.n > 0).sort((a, b) => a.dow - b.dow || a.h - b.h).map((p) => ({ ...p, cost: round6(p.cost) }));
  let punchDays = 0;
  if (firstDay !== null) for (let d = firstDay < punchFrom ? punchFrom : firstDay; d <= today; d = dayShift(d, 1)) punchDays++;
  // Only projects with a reply in the last hour, the costliest first.
  const recentOut = [...recent.values()].filter((x) => x.n60 > 0)
    .map((x) => ({ ...x, cost15: round6(x.cost15), cost60: round6(x.cost60) }))
    .sort((a, b) => b.tok60 - a.tok60 || b.n60 - a.n60 || (a.project < b.project ? -1 : 1));
  return { rows: outRows, sessions: outSess, codexLimits, codexWindows, today, hourlyFrom, top, punch: punchOut, punchDays, recent: recentOut, mapProject, unmapped, evals: ev ? ev.took : null };
}

// ---------------------------------------------------------------- limits and history

function claudeLimits(home) {
  const p = path.join(home, '.claude', 'statusline', '.usage-cache.json');
  let st;
  try { st = fs.statSync(p); } catch { return null; }
  const c = readJson(p);
  if (!c || typeof c !== 'object') return null;
  const ms = (x) => { if (x === null || x === undefined) return null; const t = typeof x === 'number' ? x : Date.parse(x); return Number.isFinite(t) ? t : null; };
  const fiveHour = typeof c.fiveHour === 'number' ? { pct: c.fiveHour, resets: ms(c.fiveHourResets) } : null;
  let week = null, obs = null;
  if (typeof c.sevenDay === 'number') {
    const resets = ms(c.sevenDayResets);
    const w = c.week && typeof c.week === 'object' ? c.week : null;
    const same = w && ms(w.resets) === resets;
    // The statusline's own peak and samples of the window. `judged`: it keeps each session's last
    // reading (`week.seen`), so its peak is what it believes, a reset it saw included.
    obs = {
      at: Math.round(st.mtimeMs), pct: c.sevenDay, peak: same && typeof w.peak === 'number' ? w.peak : null, samples: same ? pairs(w.samples) : [],
      judged: Boolean(same && w.seen && typeof w.seen === 'object' && typeof w.peak === 'number'),
    };
    if (obs.judged) obs.seen = seenMap(w.seen);
    // Without a state folder there is nothing to check a lower reading against: the highest.
    const r = claudeStep(null, obs);
    week = { pct: r.pct, resets, samples: r.samples, trail: [], restarts: [] };
  }
  // `obs` is the history step's (claudeWeek) and is taken out before printing.
  return { at: Math.round(st.mtimeMs), fiveHour, week, weeks: [], obs };
}

// The statusline's `week.seen`: { session id: [its last reading, when it moved there] }.
function seenMap(v) {
  const out = {};
  if (v && typeof v === 'object') for (const [id, e] of Object.entries(v)) if (Array.isArray(e) && Number.isFinite(e[0]) && Number.isFinite(e[1])) out[id] = [e[0], e[1]];
  return out;
}

const pairs = (a) => (Array.isArray(a) ? a.filter((x) => Array.isArray(x) && Number.isFinite(x[0]) && Number.isFinite(x[1])).map((x) => [x[0], x[1]]) : []);

// What to believe of the statusline's file, in one weekly window. Every Claude Code session writes
// the file with the reading of its own last reply, so an idle session puts an older, lower one
// back (57% after 59% was seen). A reset of the limit lowers the reading too, inside the same
// window: the reset time stays.
//
// A statusline that keeps each session's last reading (`week.seen`, obs.judged) tells the two
// apart itself: its `peak` only rises, but at a reset, which it sees as a session's own reading
// moving well under the peak (an idle session's reading doesn't move). Then the peak is the
// reading, and a peak CHECK_POINTS or more under the believed reading is a restart at
// once, at the first of the statusline's samples after it (they start again at its reset).
// `sevenDay`, whoever wrote last, is left out: idle sessions all write theirs when a resize
// redraws every statusline.
//
// Without `seen` the file can't tell them apart, so a reading that would undo what is believed is
// held (`pend`) until a second write of the file, CONFIRM_MS later at least, says it too,
// with no reading in between that denies it:
//   - a drop of CHECK_POINTS or more under the believed reading: a reset, once confirmed,
//     kept as a restart [the time of the first lower reading, the reading before it];
//   - after a restart, a rise of as many that goes no higher than the week had been before it: a
//     session with no reply since the reset puts its old reading back (the statusline's peak too,
//     when that session is one it hasn't seen yet); believed once confirmed. Judged, there is no
//     waiting: against the `seen` of the last look (prev.seen), only sessions that were in it
//     and whose reading moved since are believed (a session puts a peak back by being new to
//     the statusline), so the reading rises to the highest of theirs, or stays; without one,
//     it stays, and this look's `seen` is kept for the next.
// Anything else is the old rule: inside a window the reading only rises, and the statusline's own
// peak and samples count; after a restart, without `seen`, its peak only above what the week had
// before it (a stale reading is never higher), and its samples taken after the restart or above.
//
// prev: { trail: [[ms, pct]], restarts: [[ms, pct]], pend: { dir, at, pct, last } | null, seen },
// or null for no state (the highest of the window). obs: { at, pct, peak, samples, judged, seen },
// from the file. → { trail, restarts, pend, pct, samples, seen }, new: prev is left as it was.
function claudeStep(prev, obs) {
  const trail = prev ? prev.trail.map((x) => [x[0], x[1]]) : [];
  const restarts = prev ? prev.restarts.map((x) => [x[0], x[1]]) : [];
  let pend = prev ? prev.pend : null;
  // The last restart, and the highest the week had before it.
  const cutOf = () => restarts[restarts.length - 1] ?? null;
  const ceilOf = (c) => (c ? trail.reduce((m, x) => (x[0] < c[0] && x[1] > m ? x[1] : m), c[1]) : -Infinity);
  const after = (c) => { const top = ceilOf(c); return obs.samples.filter((x) => !c || x[0] >= c[0] || x[1] > top); };
  const cut = cutOf(), ceil = ceilOf(cut);
  const judged = obs.judged === true && obs.peak !== null;
  const samples = after(cut);
  const hi = judged ? obs.peak
    : Math.max(obs.pct, obs.peak !== null && obs.peak > ceil ? obs.peak : -Infinity, ...samples.map((x) => x[1]));
  // The samples given back are those after the last restart, one made by this step too, and none
  // above the reading believed: one on hold (a peak put back) would make a burst that never was.
  const out = (pct) => ({ trail, restarts, pend, pct, samples: (cutOf() === cut ? samples : after(cutOf())).filter((x) => x[1] <= pct), seen: judged ? obs.seen ?? null : null });
  const last = trail[trail.length - 1];
  if (!last) {
    if (prev) trail.push([obs.at, hi]);
    return out(hi);
  }
  const b = last[1];
  if (judged && hi <= b - CHECK_POINTS) {
    const first = obs.samples.find((x) => x[0] > last[0] && x[0] < obs.at && x[1] <= hi);
    const at0 = first ? first[0] : Math.max(obs.at, last[0] + 1);
    restarts.push([at0, b]);
    trail.push([at0, first ? first[1] : hi]);
    if (hi > trail[trail.length - 1][1] && obs.at > at0) trail.push([obs.at, hi]);
    pend = null;
    return out(hi);
  }
  const dir = !judged && obs.pct <= b - CHECK_POINTS ? 'down'
    : cut && hi >= b + CHECK_POINTS && hi <= ceil ? 'up' : null;
  if (dir === 'up' && judged) {
    pend = null;
    // No look to compare with yet: this one's `seen` is kept, and the next look decides.
    if (!prev.seen || !obs.seen) return out(b);
    const moved = Object.entries(obs.seen).filter(([id, e]) => prev.seen[id] && prev.seen[id][0] !== e[0]).map(([, e]) => e[0]);
    const v = Math.min(hi, Math.max(b, ...moved));
    if (v > b && obs.at > last[0]) { trail.push([obs.at, v]); return out(v); }
    return out(b);
  }
  if (!dir) {
    pend = null;
    if (hi > b && obs.at > last[0]) { trail.push([obs.at, hi]); return out(hi); }
    return out(b);
  }
  const seen = dir === 'down' ? obs.pct : hi;
  if (!pend || pend.dir !== dir) { pend = { dir, at: obs.at, pct: seen, last: obs.at }; return out(b); }
  if (obs.at <= pend.last) return out(b); // the same write again
  if (obs.at - pend.at < CONFIRM_MS) { pend = { ...pend, last: obs.at }; return out(b); }
  const at0 = Math.max(pend.at, last[0] + 1);
  if (dir === 'down') restarts.push([at0, b]);
  trail.push([at0, pend.pct]);
  if (seen > pend.pct && obs.at > at0) trail.push([obs.at, seen]);
  pend = null;
  return out(trail[trail.length - 1][1]);
}

// The current window's claudeStep against what limits.json keeps (`l`): its trail in claudeWeeks,
// its restarts, the reading on hold and the statusline's `seen` of the last look in claudeChecks. Sets the reading, its samples, trail and
// restarts, and the earlier weeks on `limits`, and takes its `obs` out. → { key, changed }
function claudeWeek(l, limits) {
  if (!l.claudeWeeks || typeof l.claudeWeeks !== 'object') l.claudeWeeks = {};
  if (!l.claudeChecks || typeof l.claudeChecks !== 'object') l.claudeChecks = {};
  const weeks = l.claudeWeeks, checks = l.claudeChecks;
  let key = null, changed = false;
  if (limits.week && limits.week.resets !== null && limits.obs) {
    key = String(limits.week.resets);
    const ck = checks[key] && typeof checks[key] === 'object' ? checks[key] : {};
    const p = ck.pend;
    const pend = p && typeof p === 'object' && (p.dir === 'down' || p.dir === 'up') && [p.at, p.pct, p.last].every(Number.isFinite) ? p : null;
    const prevSeen = ck.seen && typeof ck.seen === 'object' ? seenMap(ck.seen) : null;
    const r = claudeStep({ trail: pairs(weeks[key]), restarts: pairs(ck.restarts), pend, seen: prevSeen }, limits.obs);
    if (JSON.stringify(r.trail) !== JSON.stringify(weeks[key])) { weeks[key] = r.trail; changed = true; }
    const next = r.restarts.length || r.pend || r.seen ? { restarts: r.restarts, pend: r.pend, ...(r.seen ? { seen: r.seen } : {}) } : undefined;
    if (JSON.stringify(next) !== JSON.stringify(checks[key])) {
      if (next) checks[key] = next; else delete checks[key];
      changed = true;
    }
    Object.assign(limits.week, { pct: r.pct, samples: r.samples, trail: r.trail, restarts: r.restarts });
  }
  delete limits.obs;
  const keys = Object.keys(weeks).sort((a, b) => Number(a) - Number(b));
  while (keys.length > TRAIL_WEEKS) { delete weeks[keys.shift()]; changed = true; }
  for (const k of Object.keys(checks)) if (!(k in weeks)) { delete checks[k]; changed = true; }
  // The earlier windows, newest first: the highest reading each reached.
  limits.weeks = earlierWeeks(weeks, key);
  return { key, changed };
}

const limitsState = (l) => ({ v: STATE_V, claudeWeeks: l.claudeWeeks ?? {}, claudeChecks: l.claudeChecks ?? {}, codexWeeks: l.codexWeeks ?? {} });

function sleep(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

function withLock(dir, fn) {
  const lock = path.join(dir, '.lock');
  const start = Date.now();
  for (;;) {
    try { fs.mkdirSync(lock); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE) { fs.rmSync(lock, { recursive: true, force: true }); continue; }
      } catch {}
      if (Date.now() - start > LOCK_WAIT) throw new Error(`the state folder stays locked: ${lock}`);
      sleep(20 + Math.random() * 40);
    }
  }
  try { return fn(); } finally { fs.rmSync(lock, { recursive: true, force: true }); }
}

function writeAtomic(file, value) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(value));
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw e;
  }
}

function readState(file, empty) {
  if (!exists(file)) return empty();
  const v = readJson(file);
  if (v && typeof v === 'object' && v.v === STATE_V) return v;
  // Unreadable: kept aside, never overwritten.
  const aside = `${file}.corrupt-${Date.now()}`;
  try { fs.renameSync(file, aside); } catch {}
  process.stderr.write(`collect: ${file} could not be read; kept as ${aside}\n`);
  return empty();
}

// A history.json without `paths` was written when a worktree on Windows stayed a project of its
// own, and a dev container there was named by its whole folder (their paths have `\` between
// their parts, which nothing looked for). Only Windows paths are looked at, and a project the scan
// prints now for this machine itself is mapped already.
//   - A worktree's row that the scan still reads (the same day, agent, model and the rest, in
//     that folder) is dropped: the scan's row for the repository has it. Any other moves to the
//     project the mapper gives it now, added to what is there: nothing else knows that usage any
//     more, be it of the same day and folder (another agent's or model's transcript, deleted).
//   - A container's row is renamed. Where the new name has a row already, they are the same row
//     under two names, and the bigger stays.
// So a file an older collector wrote in between (it drops `paths`, and puts the old rows back
// for the days it can still read) is put right again and nothing is counted twice.
// → whether anything changed.
function remapHistory(h, res) {
  const made = new Set(res.rows.filter((r) => r.where === 'host').map((r) => r.project)); // a container's project is its label, not mapped
  const to = (r) => (r.where === 'host' && typeof r.project === 'string' && WIN_PATH.test(r.project) && !made.has(r.project) ? res.mapProject(r.project) : r.project);
  const box = (r) => (r.where === 'container' && typeof r.box === 'string' && WIN_PATH.test(r.box) ? baseName(r.box) : r.box);
  const lists = [h.rows, h.sessions].map((l) => (Array.isArray(l) ? l : []));
  if (!lists.some((l) => l.some((r) => to(r) !== r.project || box(r) !== r.box))) return false; // as every other machine's
  const move = (list, key, read, more, add) => {
    const out = new Map();
    for (const r of list) {
      const x = { ...r, project: to(r), box: box(r) };
      if (x.project !== r.project && read.has(key(r))) continue;
      const k = key(x);
      const o = out.get(k);
      if (!o) out.set(k, x);
      else if (x.where === 'container') { if (more(x, o)) out.set(k, x); }
      else add(o, x);
    }
    return [...out.values()];
  };
  h.rows = move(lists[0], (r) => rowKey(r, false), res.unmapped.rows, bigger, (o, r) => {
    for (const f of ['n', 'in', 'out', 'cr', 'cw']) o[f] += r[f];
    if (r.cost !== null) o.cost = round6((o.cost ?? 0) + r.cost);
  });
  h.sessions = move(lists[1], sessKey, res.unmapped.sessions, (a, b) => a.n > b.n, (o, r) => { o.n += r.n; });
  return true;
}

const bigger = (a, b) => a.n > b.n || (a.n === b.n && a.in + a.out + a.cr + a.cw > b.in + b.out + b.cr + b.cw);

// Merges settled days into history and returns rows and sessions to show.
function history(stateDir, res, limits, codex, now) {
  const settled = dayShift(res.today, -SETTLED_DAYS);
  const daily = new Map();
  for (const r of res.rows) {
    if (r.d > settled) continue;
    const k = rowKey(r, false);
    let d = daily.get(k);
    if (!d) { d = { ...r, h: null, n: 0, in: 0, out: 0, cr: 0, cw: 0, cost: null }; daily.set(k, d); }
    d.n += r.n; d.in += r.in; d.out += r.out; d.cr += r.cr; d.cw += r.cw;
    if (r.cost !== null) d.cost = round6((d.cost ?? 0) + r.cost);
  }
  const sess = res.sessions.filter((s) => s.d <= settled);

  let rowsOut = null;
  let sessOut = null;
  fs.mkdirSync(stateDir, { recursive: true });
  withLock(stateDir, () => {
    const hfile = path.join(stateDir, 'history.json');
    const h = readState(hfile, () => ({ v: STATE_V, paths: PATHS_V, rows: [], sessions: [] }));
    let changed = !exists(hfile);
    if (h.paths !== PATHS_V && remapHistory(h, res)) changed = true;
    const hr = new Map();
    for (const r of h.rows || []) hr.set(rowKey(r, false), r);
    for (const [k, r] of daily) { const s = hr.get(k); if (!s || bigger(r, s)) { hr.set(k, r); changed = true; } }
    const hs = new Map();
    for (const s of h.sessions || []) hs.set(sessKey(s), s);
    for (const s of sess) { const k = sessKey(s); const o = hs.get(k); if (!o || s.n > o.n) { hs.set(k, s); changed = true; } }
    if (changed) writeAtomic(hfile, { v: STATE_V, paths: PATHS_V, rows: [...hr.values()], sessions: [...hs.values()] });

    // Older days come from history (the larger of stored and scanned), recent ones from the scan.
    rowsOut = res.rows.filter((r) => r.d >= res.hourlyFrom);
    for (const r of hr.values()) if (r.d < res.hourlyFrom) rowsOut.push(r);
    sessOut = res.sessions.filter((s) => s.d >= res.hourlyFrom);
    for (const s of hs.values()) if (s.d < res.hourlyFrom) sessOut.push(s);

    const lfile = path.join(stateDir, 'limits.json');
    const l = readState(lfile, () => ({ v: STATE_V, claudeWeeks: {}, codexWeeks: {} }));
    const xweeks = l.codexWeeks && typeof l.codexWeeks === 'object' ? l.codexWeeks : {};
    let lchanged = false;
    // Codex: every window the transcripts still hold joins the one kept under a reset close to
    // its own; the trail, its restarts and the reading are worked out again from both.
    let xkey = null, xnow = null;
    for (const win of res.codexWindows || []) {
      const k = Object.keys(xweeks).find((x) => Math.abs(Number(x) - win.resets) <= CODEX_JITTER_MS) ?? String(win.resets);
      const old = pairs(xweeks[k]);
      const merged = win.current ? codexTrail([...old, ...win.points], now)
        : codexTrail([...old, ...win.trail]);
      if (JSON.stringify(merged.trail) !== JSON.stringify(xweeks[k])) { xweeks[k] = merged.trail; lchanged = true; }
      if (win.current) { xkey = k; xnow = merged; }
    }
    const xkeys = Object.keys(xweeks).sort((a, b) => Number(a) - Number(b));
    while (xkeys.length > TRAIL_WEEKS) { delete xweeks[xkeys.shift()]; lchanged = true; }
    if (codex) {
      if (codex.week && xnow) Object.assign(codex.week, xnow);
      codex.weeks = earlierCodexWeeks(xweeks, xkey);
    }
    let key = null;
    if (limits) {
      const r = claudeWeek(l, limits);
      key = r.key;
      if (r.changed) lchanged = true;
    }
    l.codexWeeks = xweeks;
    if (lchanged || ((key !== null || xkey !== null) && !exists(lfile))) writeAtomic(lfile, limitsState(l));
  });
  return { rows: rowsOut, sessions: sessOut };
}

// ---------------------------------------------------------------- main

function cmp(a, b) {
  const ka = [a.d, a.h ?? -1, a.agent, a.where, a.box ?? '', a.project, a.model ?? '', a.sub ? 1 : 0];
  const kb = [b.d, b.h ?? -1, b.agent, b.where, b.box ?? '', b.project, b.model ?? '', b.sub ? 1 : 0];
  for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] < kb[i] ? -1 : 1;
  return 0;
}

const HELP = `usage: node collect.mjs [--home <dir>] [--state <dir> | --no-state] [--no-rg] [--now <ms>] [--no-devcontainers] [--docker-timeout <ms>] [--pretty] [--limits]\n`;

async function main(argv) {
  const t0 = Date.now();
  const opt = parseArgs(argv);
  if (opt.help) { process.stdout.write(HELP); return; }
  const home = opt.home ? path.resolve(opt.home) : os.homedir();
  const now = opt.now ?? Date.now();
  const stateDir = opt.state === null ? null : opt.state ? path.resolve(opt.state) : path.join(home, '.local', 'state', 'herdr-usage');

  // The sidebar widget's poll: Claude's reading by the same rule as a collection's, from the
  // statusline's file and limits.json alone.
  if (opt.limits) {
    const limits = claudeLimits(home);
    if (limits && stateDir) {
      try {
        fs.mkdirSync(stateDir, { recursive: true });
        withLock(stateDir, () => {
          const lfile = path.join(stateDir, 'limits.json');
          const l = readState(lfile, () => ({ v: STATE_V, claudeWeeks: {}, codexWeeks: {} }));
          const { key, changed } = claudeWeek(l, limits);
          if (changed || (key !== null && !exists(lfile))) writeAtomic(lfile, limitsState(l));
        });
      } catch (e) {
        process.stderr.write(`collect: limits not kept: ${e.message}\n`);
      }
    }
    if (limits) delete limits.obs;
    process.stdout.write(JSON.stringify({ v: V, at: now, limits: { claude: limits } }, null, opt.pretty ? 1 : 0) + '\n');
    return;
  }

  const sources = findSources(home);
  const col = new Collector();
  const useRg = opt.rg && hasRg();
  const containers = opt.devcontainers ? readContainers(stateDir, opt.dockerTimeout) : null; // runs while the host is scanned
  if (useRg) {
    const owner = (file) => sources.find((s) => s.roots.some((r) => file.startsWith(r + path.sep)));
    const run = (agent, needles) => {
      const roots = sources.filter((s) => s.agent === agent).flatMap((s) => s.roots);
      if (!roots.length) return Promise.resolve();
      let lastFile = null;
      let lastSrc = null;
      return rgScan(roots, needles, (file, line) => {
        if (file !== lastFile) { lastFile = file; lastSrc = owner(file); }
        if (lastSrc) col.line(lastSrc, file, line);
      });
    };
    await Promise.all([run('claude', CLAUDE_NEEDLES), run('codex', CODEX_NEEDLES)]);
  } else {
    await containers; // the scan below blocks: docker's timeouts would fire late, and wrongly
    for (const s of sources) {
      const needles = (s.agent === 'claude' ? CLAUDE_NEEDLES : CODEX_NEEDLES).map((n) => Buffer.from(n));
      for (const f of s.files) scanFile(f, needles, (line) => col.line(s, f, line));
    }
  }
  const dk = await containers;
  for (const s of dk?.sources ?? []) {
    s.id = sources.length;
    sources.push(s);
    for (const f of s.files) {
      const e = s.data.get(f);
      if (s.agent === 'claude') col.heads.set(f, e.cwd);
      for (const line of e.lines) col.line(s, f, line);
    }
  }

  const providers = await readProviders(home, now);
  const res = finish(col, sources, home, now, (folders) => readEvals(folders, stateDir), providers.sessions);
  const limits = claudeLimits(home);
  const codex = res.codexLimits;
  if (codex) codex.weeks = earlierCodexWeeks(Object.fromEntries(res.codexWindows.slice(-TRAIL_WEEKS).map((w) => [String(w.resets), w.trail])), codex.week ? String(res.codexWindows.find((w) => w.current).resets) : null);
  let rows = res.rows;
  let sessions = res.sessions;
  if (stateDir) {
    try { ({ rows, sessions } = history(stateDir, res, limits, codex, now)); } catch (e) {
      process.stderr.write(`collect: history not kept: ${e.message}\n`);
    }
  }
  // Hide previously collected container usage from the answer, not from the saved history.
  if (!opt.devcontainers) {
    rows = rows.filter((r) => r.where !== 'container');
    sessions = sessions.filter((s) => s.where !== 'container');
  }
  if (limits) delete limits.obs;
  // Codex's estimates, from history's rows too, never kept there.
  rows = rows.map((r) => {
    if (r.agent !== 'codex') return r;
    const c = codexCost(r.model, r);
    return { ...r, cost: c === null ? null : round6(c), est: true };
  });
  rows.sort(cmp);
  sessions.sort(cmp);

  // Eval results are no transcripts: a run before the first transcript leaves Claude Code's own counts.
  const firstClaude = rows.reduce((m, r) => (r.agent === 'claude' && r.where !== 'eval' && (m === null || r.d < m) ? r.d : m), null);
  const stats = readJson(path.join(home, '.claude', 'stats-cache.json'));
  const before = (x) => x && typeof x.date === 'string' && (firstClaude === null || x.date < firstClaude);
  const older = {
    activity: stats && Array.isArray(stats.dailyActivity) ? stats.dailyActivity.filter(before) : [],
    tokens: stats && Array.isArray(stats.dailyModelTokens) ? stats.dailyModelTokens.filter(before) : [],
  };

  const doc = {
    v: V,
    at: now,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
    took: {
      ms: Date.now() - t0,
      via: useRg ? 'rg' : 'node',
      files: sources.reduce((a, s) => a + s.files.length, 0),
      bytes: sources.reduce((a, s) => a + s.bytes, 0),
      lines: col.lines,
      bad: col.bad,
      sources: [
        ...sources.filter((s) => s.files.length).map((s) => ({ agent: s.agent, where: s.where, box: s.box, files: s.files.length, bytes: s.bytes, ...(s.via ? { via: s.via } : {}) })),
        ...providers.sources,
        ...(dk?.entries ?? []),
      ],
      // "ok", "absent" (no docker on PATH), "timeout", or the first line of docker's error
      ...(dk ? { docker: dk.status, dockerMs: dk.ms } : {}),
      ...(res.evals ? { evals: res.evals } : {}),
    },
    limits: { claude: limits, codex },
    rows,
    sessions,
    older,
    top: res.top,
    punch: res.punch,
    punchDays: res.punchDays,
    recent: res.recent,
  };
  process.stdout.write(JSON.stringify(doc, null, opt.pretty ? 1 : 0) + '\n');
}

const evalMode = /\[eval\d*\]$/.test(import.meta.url);
main(process.argv.slice(evalMode ? 1 : 2)).catch((e) => {
  process.stderr.write(`collect: ${e && e.stack ? e.stack : e}\n`);
  process.exit(1);
});
