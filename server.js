const express = require('express'), http = require('http'), crypto = require('crypto');
const { WebSocketServer } = require('ws'), QR = require('qrcode');
const PORT = process.env.PORT || 3000, HOST_KEY = process.env.HOST_KEY || 'trivia';

const app = express();
app.use(express.static('public'));
app.get('/host', (_, res) => res.sendFile(__dirname + '/public/host.html'));
app.get('/version', (_, res) => res.json({ build: 'v5-wager-while-answering' }));
app.get('/qr.svg', async (req, res) => {
  res.type('image/svg+xml').send(await QR.toString(String(req.query.u || ''), { type: 'svg', margin: 1 }));
});
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

// One game at a time, in memory.
// phase: lobby (no round yet) | wager (final round: teams set wagers) | open (teams typing) | grading (closed, host grading) | idle (round published)
const G = { phase: 'lobby', r: -1, rounds: [], teams: new Map(), plan: { rounds: 4, n: 10, pts: 1, final: true } };
const played = () => G.rounds.filter(x => !x.final).length;
const nextKind = () => played() < G.plan.rounds ? 'round' : (G.plan.final && !G.rounds.some(x => x.final) ? 'final' : 'over');
const hosts = new Set();
const send = (ws, m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));
const cur = () => G.rounds[G.r];

// Answers match when they are equal after lowercasing, removing punctuation/accents and a leading the/a/an.
const norm = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^(the|a|an) /, '');

function uniqueName(name) {
  const taken = new Set([...G.teams.values()].map(t => t.name.toLowerCase()));
  let n = name, i = 2;
  while (taken.has(n.toLowerCase())) n = `${name} (${i++})`;
  return n;
}
function roundScore(r, id) {
  if (r.final) {  // final round: right = +wager, wrong or blank = -wager, ungraded = 0 until graded
    const w = r.wagers.get(id) || 0, k = norm((r.ans.get(id) || [])[0]), m = k ? r.marks[0][k] : 0;
    return m == null ? 0 : m === 1 ? w : m === 0 ? -w : 0;
  }
  const a = r.ans.get(id) || []; let s = 0;
  for (let q = 0; q < r.n; q++) { const k = norm(a[q]); if (k && r.marks[q][k] != null) s += r.marks[q][k] * r.pts; }
  return s;
}
const total = id => G.rounds.reduce((s, r) => s + (r.published ? roundScore(r, id) : 0), 0);
const board = () => [...G.teams.values()].map(t => ({ t, score: total(t.id) }))
  .sort((a, b) => b.score - a.score || a.t.name.localeCompare(b.t.name));

function groups(r) {
  const nm = new Map([...G.teams.values()].map(t => [t.id, t.name]));
  return Array.from({ length: r.n }, (_, q) => {
    const mp = new Map();
    for (const [id, a] of r.ans) {
      const raw = String(a[q] || '').trim(), k = norm(raw);
      if (!k || !nm.has(id)) continue;
      let g = mp.get(k); if (!g) mp.set(k, g = { k, text: raw, teams: [], m: r.marks[q][k] ?? null });
      g.teams.push(nm.get(id) + (r.final ? ` (wager ${r.wagers.get(id) || 0})` : ''));
    }
    return [...mp.values()].sort((a, b) => a.k.localeCompare(b.k));
  });
}

function toPlayers() {
  const b = board(), rank = new Map(b.map((x, i) => [x.t.id, i + 1])), r = cur();
  for (const t of G.teams.values()) if (t.ws) {
    const m = { t: 's', name: t.name, phase: G.phase, round: G.r + 1, n: r ? r.n : 0, score: total(t.id), rank: rank.get(t.id), of: b.length };
    m.over = G.phase === 'idle' && nextKind() === 'over';
    if (r && r.final) { m.final = true; m.wager = r.wagers.has(t.id) ? r.wagers.get(t.id) : null; }
    if (r && r.final && G.phase === 'open') m.cap = total(t.id);
    if (r && G.phase === 'open') { m.my = r.ans.get(t.id) || []; m.sub = r.sub.has(t.id); }
    if (r && G.phase === 'idle') {
      const a = r.ans.get(t.id) || [];
      m.res = { pts: roundScore(r, t.id), max: r.n * r.pts, each: r.pts, items: Array.from({ length: r.n }, (_, q) => {
        const mk = norm(a[q]) ? (r.marks[q][norm(a[q])] ?? null) : (r.final ? 0 : null);
        return { a: a[q] || '', m: mk, p: r.final ? roundScore(r, t.id) : (mk == null ? 0 : mk * r.pts) };
      }) };
    }
    send(t.ws, m);
  }
}
function toHosts() {
  const r = cur(), b = board();
  const h = { t: 'h', phase: G.phase, round: G.r + 1, n: r ? r.n : 0, pts: r ? r.pts : 1, plan: G.plan, played: played(), next: nextKind(),
    final: !!(r && r.final), over: G.phase === 'idle' && nextKind() === 'over',
    teams: b.map(({ t, score }) => {
      const a = (r && r.ans.get(t.id)) || [];
      return { id: t.id, name: t.name, score, online: !!t.ws, filled: a.filter(x => String(x || '').trim()).length,
        sub: !!(r && r.sub.has(t.id)), rpts: r && ['grading', 'idle'].includes(G.phase) ? roundScore(r, t.id) : 0,
        wager: r && r.final && r.wagers.has(t.id) ? r.wagers.get(t.id) : null };
    }) };
  if (r && ['grading', 'idle'].includes(G.phase)) h.groups = groups(r);
  hosts.forEach(ws => send(ws, h));
}
let hostTimer = null;
const hostSoon = () => { if (!hostTimer) hostTimer = setTimeout(() => { hostTimer = null; toHosts(); }, 500); };
const all = () => { toPlayers(); toHosts(); };

wss.on('connection', ws => {
  ws.alive = true; ws.on('pong', () => (ws.alive = true));
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'host') {
      if (m.key !== HOST_KEY) return send(ws, { t: 'denied' });
      ws.isHost = true; hosts.add(ws); send(ws, { t: 'ok' }); return toHosts();
    }
    if (ws.isHost) {
      const r = cur();
      if (m.t === 'plan') {
        const c = (v, lo, hi, d) => Math.max(lo, Math.min(hi, Math.round(+v) || d));
        G.plan = { rounds: c(m.rounds, 1, 20, 4), n: c(m.n, 1, 50, 10), pts: Math.max(0, +m.pts || 1), final: !!m.final };
      } else if (m.t === 'start' && ['lobby', 'idle'].includes(G.phase) && nextKind() !== 'over') {
        const base = { ans: new Map(), sub: new Set(), published: false };
        if (nextKind() === 'round') G.rounds.push({ ...base, n: G.plan.n, pts: G.plan.pts, marks: Array.from({ length: G.plan.n }, () => ({})) });
        else G.rounds.push({ ...base, n: 1, pts: 0, final: true, wagers: new Map(), marks: [{}] });
        G.r = G.rounds.length - 1; G.phase = 'open';  // the final round opens straight away: teams wager while they answer
      }
      else if (m.t === 'close' && G.phase === 'open') G.phase = 'grading';
      else if (m.t === 'back' && G.phase === 'grading') G.phase = 'open';
      else if (m.t === 'publish' && G.phase === 'grading') { r.published = true; G.phase = 'idle'; }
      else if (m.t === 'reopen' && G.phase === 'idle') { r.published = false; G.phase = 'grading'; }
      else if (m.t === 'mark' && r && r.marks[m.q]) { if (m.m == null) delete r.marks[m.q][m.k]; else r.marks[m.q][m.k] = +m.m; }
      else if (m.t === 'markrest' && r && r.marks[m.q]) { for (const g of groups(r)[m.q]) if (g.m == null) r.marks[m.q][g.k] = +m.m; }
      else if (m.t === 'kick') { const t = G.teams.get(m.id); if (t) { send(t.ws, { t: 'kicked' }); G.teams.delete(m.id); G.rounds.forEach(x => { x.ans.delete(m.id); x.sub.delete(m.id); }); } }
      else if (m.t === 'reset') {
        G.phase = 'lobby'; G.r = -1; G.rounds = [];  // settings (G.plan) are kept
        if (m.clearTeams) { for (const t of G.teams.values()) send(t.ws, { t: 'kicked' }); G.teams.clear(); }
      }
      return all();
    }
    if (m.t === 'join') {
      let t = m.id && G.teams.get(m.id);
      if (!t) {
        const name = String(m.name || '').trim().slice(0, 24);
        if (!name) return send(ws, { t: 'nojoin' });
        t = { id: crypto.randomUUID(), name: uniqueName(name) }; G.teams.set(t.id, t);
      }
      t.ws = ws; ws.teamId = t.id; send(ws, { t: 'id', id: t.id }); all();
    } else if (m.t === 'wager' && G.teams.has(ws.teamId) && G.phase === 'open' && cur().final) {
      const cap = Math.max(0, total(ws.teamId)), v = Math.max(0, Math.min(cap, Math.round((+m.v || 0) * 2) / 2));
      cur().wagers.set(ws.teamId, v); hostSoon();
    } else if (G.teams.has(ws.teamId) && G.phase === 'open') {
      const r = cur(), id = ws.teamId;
      if (m.t === 'ans' && m.i >= 0 && m.i < r.n) {
        const a = r.ans.get(id) || []; a[m.i] = String(m.v || '').slice(0, 120); r.ans.set(id, a); hostSoon();
      } else if (m.t === 'submit') { r.sub.add(id); hostSoon(); toPlayers(); }
    }
  });
  ws.on('close', () => {
    hosts.delete(ws);
    const t = G.teams.get(ws.teamId); if (t && t.ws === ws) { t.ws = null; hostSoon(); }
  });
});
setInterval(() => wss.clients.forEach(ws => { if (!ws.alive) return ws.terminate(); ws.alive = false; ws.ping(); }), 25000);
server.listen(PORT, () => console.log('Trivia running on port ' + PORT + ' (host key: ' + HOST_KEY + ')'));
