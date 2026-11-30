// Opening Activity — live class poll
// One Node process + one SQLite file. Run: HOST_PASSWORD=... npm start
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const QRCode = require('qrcode');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 3000;
const HOST_PASSWORD = process.env.HOST_PASSWORD;
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');

if (!HOST_PASSWORD) {
  console.error('Set HOST_PASSWORD before starting, e.g.  HOST_PASSWORD=quaker npm start');
  process.exit(1);
}

// ---------- storage ----------
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'poll.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS polls (
    code TEXT PRIMARY KEY,
    label TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
    created_at INTEGER NOT NULL,
    closed_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS responses (
    poll_code TEXT NOT NULL REFERENCES polls(code),
    voter_id TEXT NOT NULL,
    grp TEXT NOT NULL CHECK (grp IN ('A','B')),
    rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 7),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (poll_code, voter_id)
  );
`);

const q = {
  poll: db.prepare('SELECT * FROM polls WHERE code = ?'),
  latest: db.prepare('SELECT * FROM polls ORDER BY created_at DESC, rowid DESC LIMIT 1'),
  latestOpen: db.prepare("SELECT * FROM polls WHERE status = 'open' ORDER BY created_at DESC, rowid DESC LIMIT 1"),
  closeAllOpen: db.prepare("UPDATE polls SET status = 'closed', closed_at = ? WHERE status = 'open'"),
  close: db.prepare("UPDATE polls SET status = 'closed', closed_at = ? WHERE code = ? AND status = 'open'"),
  create: db.prepare('INSERT INTO polls (code, label, created_at) VALUES (?, ?, ?)'),
  vote: db.prepare('INSERT OR IGNORE INTO responses (poll_code, voter_id, grp, rating, created_at) VALUES (?, ?, ?, ?, ?)'),
  myVote: db.prepare('SELECT grp FROM responses WHERE poll_code = ? AND voter_id = ?'),
  stats: db.prepare('SELECT grp, COUNT(*) AS n, AVG(rating) AS mean FROM responses WHERE poll_code = ? GROUP BY grp'),
};

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
function newCode() {
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    if (!q.poll.get(c)) return c;
  }
}

function stats(code) {
  const out = { A: { n: 0, mean: null }, B: { n: 0, mean: null } };
  for (const r of q.stats.all(code)) out[r.grp] = { n: r.n, mean: r.mean };
  return out;
}

// ---------- content (served only for the chosen group) ----------
const PROMPTS = {
  A: 'Think back to a time when someone other than the student you picked made you feel angry. Take 30 seconds to remember what happened and how you felt at the time.',
  B: 'Think back to a time when someone other than the student you picked made you feel grateful. Take 30 seconds to remember what happened and how you felt at the time.',
};

// ---------- helpers ----------
function lanIp() {
  for (const ifs of Object.values(os.networkInterfaces())) {
    for (const i of ifs || []) if (i.family === 'IPv4' && !i.internal) return i.address;
  }
  return null;
}

function baseUrl(req) {
  if (PUBLIC_BASE_URL) return PUBLIC_BASE_URL;
  const host = req.get('host') || `localhost:${PORT}`;
  if (/^(localhost|127\.|\[::1\])/.test(host)) {
    const ip = lanIp();
    if (ip) return `http://${ip}:${PORT}`;
  }
  return `${req.protocol}://${host}`;
}

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// Anonymous per-browser id, set on first visit, used only to block duplicate votes.
function voterId(req, res) {
  let vid = cookies(req).vid;
  if (!vid || !/^[a-f0-9-]{36}$/.test(vid)) {
    vid = crypto.randomUUID();
    res.cookie('vid', vid, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: 365 * 864e5 });
  }
  return vid;
}

function hostAuth(req, res, next) {
  const [scheme, encoded] = (req.headers.authorization || '').split(' ');
  if (scheme === 'Basic' && encoded) {
    const pass = Buffer.from(encoded, 'base64').toString().split(':').slice(1).join(':');
    const a = crypto.createHash('sha256').update(pass).digest();
    const b = crypto.createHash('sha256').update(HOST_PASSWORD).digest();
    if (crypto.timingSafeEqual(a, b)) return next();
  }
  res.set('WWW-Authenticate', 'Basic realm="Presenter", charset="UTF-8"').status(401).send('Presenter password required.');
}

// ---------- app ----------
const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '2kb' }));
app.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

const pub = (f) => path.join(__dirname, 'public', f);
app.get('/style.css', (req, res) => res.sendFile(pub('style.css')));
app.get('/healthz', (req, res) => res.send('ok'));

// Student
app.get('/', (req, res) => {
  const p = q.latestOpen.get();
  if (p) return res.redirect(302, `/j/${p.code}`);
  res.sendFile(pub('student.html'));
});
app.get('/j/:code', (req, res) => res.sendFile(pub('student.html')));

app.get('/api/poll/:code', (req, res) => {
  const code = String(req.params.code).toUpperCase();
  const vid = voterId(req, res);
  const p = q.poll.get(code);
  if (!p) return res.status(404).json({ error: 'not_found' });
  const mine = q.myVote.get(code, vid);
  res.json({ code, open: p.status === 'open', submitted: !!mine });
});

app.get('/api/prompt/:group', (req, res) => {
  const g = String(req.params.group).toUpperCase();
  if (!PROMPTS[g]) return res.status(400).json({ error: 'bad_group' });
  res.json({ prompt: PROMPTS[g] });
});

app.post('/api/poll/:code/vote', (req, res) => {
  const code = String(req.params.code).toUpperCase();
  const vid = voterId(req, res);
  const group = String((req.body || {}).group || '').toUpperCase();
  const rating = Number((req.body || {}).rating);
  if (!['A', 'B'].includes(group) || !Number.isInteger(rating) || rating < 1 || rating > 7) {
    return res.status(400).json({ error: 'bad_request' });
  }
  const p = q.poll.get(code);
  if (!p) return res.status(404).json({ error: 'not_found' });
  if (q.myVote.get(code, vid)) return res.json({ ok: true, duplicate: true });
  if (p.status !== 'open') return res.status(409).json({ error: 'closed' });
  const r = q.vote.run(code, vid, group, rating, Date.now());
  res.json({ ok: true, duplicate: r.changes === 0 });
});

// Presenter
app.get('/host', hostAuth, (req, res) => res.sendFile(pub('host.html')));

app.get('/api/host/state', hostAuth, async (req, res) => {
  const p = q.latest.get();
  if (!p) return res.json({ poll: null });
  const s = stats(p.code);
  const out = {
    poll: { code: p.code, label: p.label, open: p.status === 'open' },
    counts: { A: s.A.n, B: s.B.n },
  };
  if (p.status === 'open') {
    const base = baseUrl(req);
    out.joinUrl = `${base}/j/${p.code}`;
    out.qrSvg = await QRCode.toString(out.joinUrl, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
    out.unreachable = /\/\/(localhost|127\.|\[::1\])/.test(base);
  } else {
    // Means are only ever sent after voting is closed.
    out.results = {
      A: { n: s.A.n, mean: s.A.n ? Math.round(s.A.mean * 10) / 10 : null },
      B: { n: s.B.n, mean: s.B.n ? Math.round(s.B.mean * 10) / 10 : null },
    };
  }
  res.json(out);
});

app.post('/api/host/polls', hostAuth, (req, res) => {
  const label = String((req.body || {}).label || '').trim().slice(0, 40) || null;
  const now = Date.now();
  const code = newCode();
  db.exec('BEGIN');
  try {
    q.closeAllOpen.run(now);
    q.create.run(code, label, now);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  res.json({ code });
});

app.post('/api/host/polls/:code/close', hostAuth, (req, res) => {
  q.close.run(Date.now(), String(req.params.code).toUpperCase());
  res.json({ ok: true });
});

app.listen(PORT, () => {
  const ip = lanIp();
  console.log(`Opening Activity poll running on port ${PORT}`);
  console.log(`  Presenter:  http://localhost:${PORT}/host`);
  console.log(`  QR codes point to: ${PUBLIC_BASE_URL || (ip ? `http://${ip}:${PORT} (LAN — set PUBLIC_BASE_URL to override)` : 'the host you open /host on')}`);
});
