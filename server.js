// server.js — Express + WebSocket + Telegram initData auth + SQLite + Admin
require('dotenv').config();

const crypto = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const { WebSocketServer } = require('ws');
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const JWT_SECRET = process.env.JWT_SECRET;
const ADMIN_TG_ID = Number(process.env.ADMIN_TG_ID || 0);
const PORT = process.env.PORT || 3000;
const MIN_BET = 1000;
const COMMISSION = 0.05;
const MAX_INITDATA_AGE = 86400;

if (!BOT_TOKEN || !JWT_SECRET) {
  console.error('Set TELEGRAM_BOT_TOKEN and JWT_SECRET');
  process.exit(1);
}

// ---------- SQLite ----------
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(path.join(DATA_DIR, 'cas.db'));
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    first_name TEXT,
    last_name TEXT,
    username TEXT,
    photo_url TEXT,
    balance INTEGER NOT NULL DEFAULT 125000,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    game TEXT NOT NULL,
    text TEXT NOT NULL,
    win INTEGER NOT NULL,
    bet INTEGER NOT NULL,
    ts INTEGER NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id)
  );
  CREATE INDEX IF NOT EXISTS idx_history_user ON history(user_id, ts DESC);
`);

// ---------- Проверка Telegram initData ----------
function validateInitData(initData) {
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) throw new Error('missing hash');
  params.delete('hash');

  const pairs = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`);
  const dataCheckString = pairs.join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const expected = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest();

  const got = Buffer.from(hash, 'hex');
  if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) {
    throw new Error('invalid signature');
  }

  const authDate = parseInt(params.get('auth_date') || '0', 10);
  if (Date.now() / 1000 - authDate > MAX_INITDATA_AGE) {
    throw new Error('initData expired');
  }

  const user = JSON.parse(params.get('user') || 'null');
  if (!user || !user.id) throw new Error('no user');
  return user;
}

// ---------- Пользователи в БД ----------
const stmtUserGet = db.prepare('SELECT * FROM users WHERE id = ?');
const stmtUserInsert = db.prepare(`
  INSERT INTO users (id, first_name, last_name, username, photo_url, balance, created_at)
  VALUES (@id, @first_name, @last_name, @username, @photo_url, @balance, @created_at)
`);
const stmtUserUpdate = db.prepare(`
  UPDATE users SET first_name=@first_name, last_name=@last_name,
    username=@username, photo_url=@photo_url WHERE id=@id
`);
const stmtBalanceUpdate = db.prepare('UPDATE users SET balance = ? WHERE id = ?');
const stmtHistoryInsert = db.prepare(`
  INSERT INTO history (user_id, game, text, win, bet, ts) VALUES (?, ?, ?, ?, ?, ?)
`);
const stmtHistoryGet = db.prepare(`
  SELECT * FROM history WHERE user_id = ? ORDER BY ts DESC, id DESC LIMIT 10
`);

function ensureUser(tgUser) {
  let u = stmtUserGet.get(tgUser.id);
  const first_name = tgUser.first_name || '';
  const last_name = tgUser.last_name || '';
  const username = tgUser.username || '';
  const photo_url = tgUser.photo_url || '';
  if (!u) {
    stmtUserInsert.run({
      id: tgUser.id,
      first_name, last_name, username, photo_url,
      balance: 125000,
      created_at: Date.now(),
    });
    u = stmtUserGet.get(tgUser.id);
  } else {
    stmtUserUpdate.run({ id: tgUser.id, first_name, last_name, username, photo_url });
    u = stmtUserGet.get(tgUser.id);
  }
  return u;
}

const users = new Map();
function getUser(id) {
  let u = users.get(id);
  if (!u) {
    u = stmtUserGet.get(id);
    if (u) users.set(id, u);
  }
  return u;
}
function setBalance(id, value) {
  stmtBalanceUpdate.run(value, id);
  const u = users.get(id);
  if (u) u.balance = value;
}
function addHistory(id, game, text, win, bet) {
  stmtHistoryInsert.run(id, game, text, win ? 1 : 0, bet, Date.now());
}

const fmt = v => (v / 100).toLocaleString('ru-RU') + ' монет';
function displayName(u) {
  return [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || 'Игрок';
}

// ---------- HTTP ----------
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (req, res) => res.json({ ok: true }));

app.post('/api/auth', (req, res) => {
  try {
    const tgUser = validateInitData(req.body.initData || '');
    const user = ensureUser(tgUser);
    const token = jwt.sign(
      { sub: String(user.id), tgId: user.id, username: user.username },
      JWT_SECRET,
      { expiresIn: '7d' }
    );
    res.json({
      token,
      user: {
        id: user.id,
        first_name: user.first_name,
        last_name: user.last_name,
        username: user.username,
        photo_url: user.photo_url,
        isAdmin: user.id === ADMIN_TG_ID,
      },
      balance: user.balance,
    });
  } catch (e) {
    console.error('auth error:', e.message);
    res.status(401).json({ error: e.message });
  }
});

function authMiddleware(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.replace('Bearer ', '');
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const user = getUser(payload.tgId);
    if (!user) throw new Error('no user');
    req.user = user;
    next();
  } catch {
    res.status(401).json({ error: 'unauthorized' });
  }
}

function adminMiddleware(req, res, next) {
  authMiddleware(req, res, () => {
    if (req.user.id !== ADMIN_TG_ID) return res.status(403).json({ error: 'forbidden' });
    next();
  });
}

app.get('/api/profile', authMiddleware, (req, res) => {
  const fresh = stmtUserGet.get(req.user.id);
  const history = stmtHistoryGet.all(req.user.id).map(h => ({
    game: h.game, text: h.text, win: !!h.win, bet: h.bet, ts: h.ts,
  }));
  res.json({
    user: {
      id: fresh.id,
      first_name: fresh.first_name,
      last_name: fresh.last_name,
      username: fresh.username,
      photo_url: fresh.photo_url,
      isAdmin: fresh.id === ADMIN_TG_ID,
    },
    balance: fresh.balance,
    history,
  });
});

// ---------- Админка ----------
app.get('/api/admin/users', adminMiddleware, (req, res) => {
  const q = (req.query.q || '').toString().toLowerCase();
  const all = db.prepare('SELECT id, first_name, last_name, username, photo_url, balance, created_at FROM users ORDER BY created_at DESC').all();
  const list = q ? all.filter(u =>
    String(u.id).includes(q) ||
    (u.username || '').toLowerCase().includes(q) ||
    (u.first_name || '').toLowerCase().includes(q)
  ) : all;
  res.json(list);
});

app.post('/api/admin/set-balance', adminMiddleware, (req, res) => {
  const { userId, balance } = req.body || {};
  if (!userId || typeof balance !== 'number' || balance < 0) {
    return res.status(400).json({ error: 'bad params' });
  }
  const info = stmtBalanceUpdate.run(Math.round(balance), userId);
  const u = users.get(userId);
  if (u) { u.balance = Math.round(balance); sendBalance(u); }
  res.json({ ok: true, changes: info.changes });
});

// ---------- Лобби ----------
app.get('/api/dice/lobby', authMiddleware, (req, res) => {
  res.json([...diceLobby.values()]);
});
app.get('/api/mines/lobby', authMiddleware, (req, res) => {
  res.json([...minesLobby.values()]);
});

// ---------- Игровая логика ----------
const diceGames = new Map();
const mineGames = new Map();
const diceLobby = new Map();
const minesLobby = new Map();

let diceSeq = 1, mineSeq = 1;

function rollDie() { return 1 + Math.floor(Math.random() * 6); }
function shuffleMines(count) {
  const s = new Set();
  while (s.size < count) s.add(Math.floor(Math.random() * 25));
  return s;
}

const connections = new Map();
function sendTo(userId, type, payload) {
  const ws = connections.get(userId);
  if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type, payload }));
}
function sendBalance(user) { sendTo(user.id, 'balance:update', { balance: user.balance }); }

function playerInfo(p) {
  const u = getUser(p.id);
  return {
    id: p.id,
    name: p.name,
    photo_url: u?.photo_url || '',
    first_name: u?.first_name || '',
  };
}

function publicDice(g) {
  return {
    id: g.id, bet: g.bet, seats: g.seats, status: g.status,
    players: g.players.map(playerInfo),
    bank: g.bank,
    hostId: g.hostId,
  };
}
function publicMines(g) {
  return {
    id: g.id, bet: g.bet, count: g.count, status: g.status,
    players: g.players.map(playerInfo),
    bank: g.bank,
    hostId: g.hostId,
  };
}
function broadcastGame(game, type, payload) {
  game.players.forEach(p => sendTo(p.id, type, payload));
}

// ---------- DICE ----------
function diceCreate(user, { bet, players }) {
  if (bet < MIN_BET || bet > user.balance) return;
  if (players < 2 || players > 6) return;
  setBalance(user.id, user.balance - bet);
  sendBalance(user);

  const id = 'd' + diceSeq++;
  const game = {
    id, bet, seats: players, status: 'waiting',
    players: [{ id: user.id, name: displayName(user), value: null }],
    bank: bet * players, turnIndex: -1, hostId: user.id,
  };
  diceGames.set(id, game);
  diceLobby.set(id, {
    id,
    name: displayName(user),
    photo_url: user.photo_url || '',
    first_name: user.first_name || '',
    bet,
    seats: players,
    playersCount: 1,
  });
  sendTo(user.id, 'dice:created', { game: publicDice(game) });
}

function diceJoin(user, { id }) {
  const game = diceGames.get(id);
  if (!game || game.status !== 'waiting') return;
  if (game.bet > user.balance) return;
  if (game.players.some(p => p.id === user.id)) return;
  setBalance(user.id, user.balance - game.bet);
  sendBalance(user);

  game.players.push({ id: user.id, name: displayName(user), value: null });
  const lobbyEntry = diceLobby.get(id);
  if (lobbyEntry) lobbyEntry.playersCount = game.players.length;
  broadcastGame(game, 'dice:created', { game: publicDice(game) });

  if (game.players.length === game.seats) {
    game.status = 'playing';
    diceLobby.delete(id);
    broadcastGame(game, 'dice:ready', {});
    diceNextTurn(game);
  }
}

function diceNextTurn(game) {
  game.turnIndex++;
  if (game.turnIndex >= game.players.length) return diceFinish(game);
  const p = game.players[game.turnIndex];
  broadcastGame(game, 'dice:turn', { playerId: p.id, name: p.name });
}

function diceRoll(game, playerId) {
  const p = game.players.find(x => x.id === playerId);
  if (!p || game.status !== 'playing') return;
  const v = rollDie();
  p.value = v;
  broadcastGame(game, 'dice:rolled', { playerId, value: v });
  setTimeout(() => diceNextTurn(game), 2100);
}

function diceFinish(game) {
  const best = Math.max(...game.players.map(p => p.value));
  const leaders = game.players.filter(p => p.value === best);
  if (leaders.length > 1) {
    game.players = leaders;
    game.turnIndex = -1;
    broadcastGame(game, 'dice:tie', { leaders: leaders.map(p => p.name) });
    leaders.forEach(p => p.value = null);
    setTimeout(() => diceNextTurn(game), 800);
    return;
  }
  const winner = leaders[0];
  const prize = game.bank - Math.round(game.bank * COMMISSION);
  const winnerUser = getUser(winner.id);
  if (winnerUser) {
    const nb = winnerUser.balance + prize;
    setBalance(winner.id, nb);
    sendBalance({ id: winner.id, ...winnerUser, balance: nb });
  }
  game.status = 'finished';
  const text = winner.id === game.hostId ? 'Победа! +' + fmt(prize) : winner.name + ' забирает банк.';
  game.players.forEach(p => {
    const isWinner = p.id === winner.id;
    addHistory(p.id, 'dice', isWinner ? text : 'Поражение. −' + fmt(game.bet), isWinner, game.bet);
  });
  broadcastGame(game, 'dice:finished', { winnerId: winner.id, text });
}

function diceCancel(user, { id }) {
  const game = diceGames.get(id);
  if (!game || game.status === 'finished') return;
  if (game.hostId !== user.id) return;
  game.status = 'cancelled';
  diceLobby.delete(id);
  const nb = user.balance + game.bet;
  setBalance(user.id, nb);
  sendBalance({ id: user.id, ...user, balance: nb });
  sendTo(user.id, 'dice:cancelled', {});
}

// ---------- MINES ----------
function minesCreate(user, { bet, count }) {
  if (bet < MIN_BET || bet > user.balance) return;
  if (count < 1 || count > 5) return;
  setBalance(user.id, user.balance - bet);
  sendBalance(user);

  const id = 'm' + mineSeq++;
  const game = {
    id, bet, count, status: 'waiting',
    players: [{ id: user.id, name: displayName(user) }],
    bank: bet * 2, mines: null, opened: new Set(), turn: null, hostId: user.id,
  };
  mineGames.set(id, game);
  minesLobby.set(id, {
    id,
    name: displayName(user),
    photo_url: user.photo_url || '',
    first_name: user.first_name || '',
    bet,
    count,
    playersCount: 1,
  });
  sendTo(user.id, 'mines:created', { game: publicMines(game) });
}

function minesJoin(user, { id }) {
  const game = mineGames.get(id);
  if (!game || game.status !== 'waiting') return;
  if (game.bet > user.balance) return;
  if (game.players.some(p => p.id === user.id)) return;
  setBalance(user.id, user.balance - game.bet);
  sendBalance(user);

  game.players.push({ id: user.id, name: displayName(user) });
  const lobbyEntry = minesLobby.get(id);
  if (lobbyEntry) lobbyEntry.playersCount = game.players.length;
  broadcastGame(game, 'mines:created', { game: publicMines(game) });

  if (game.players.length === 2) {
    game.status = 'playing';
    minesLobby.delete(id);
    game.mines = shuffleMines(game.count);
    broadcastGame(game, 'mines:ready', {});
    broadcastGame(game, 'mines:rps', {});
    setTimeout(() => {
      const first = game.players[Math.random() < 0.5 ? 0 : 1].id;
      broadcastGame(game, 'mines:rpsResult', { first });
      minesSetTurn(game, first);
    }, 1200);
  }
}

function minesSetTurn(game, who) {
  game.turn = who;
  broadcastGame(game, 'mines:turn', { who });
}

function minesPick(game, i, who) {
  if (game.status !== 'playing' || game.turn !== who) return;
  const boom = game.mines.has(i);
  game.opened.add(i);
  broadcastGame(game, 'mines:opened', { index: i, who, boom });
  if (!boom) {
    const other = game.players.find(p => p.id !== who).id;
    minesSetTurn(game, other);
    return;
  }
  const winnerId = game.players.find(p => p.id !== who).id;
  const prize = game.bank - Math.round(game.bank * COMMISSION);
  const winnerUser = getUser(winnerId);
  if (winnerUser) {
    const nb = winnerUser.balance + prize;
    setBalance(winnerId, nb);
    sendBalance({ id: winnerId, ...winnerUser, balance: nb });
  }
  game.status = 'finished';
  broadcastGame(game, 'mines:reveal', { mines: [...game.mines] });
  const text = winnerId === game.hostId ? 'Победа! +' + fmt(prize) : 'Поражение. −' + fmt(game.bet);
  game.players.forEach(p => {
    const isWinner = p.id === winnerId;
    addHistory(p.id, 'mines', isWinner ? text : 'Поражение. −' + fmt(game.bet), isWinner, game.bet);
  });
  broadcastGame(game, 'mines:finished', { winnerId, text });
}

function minesCancel(user, { id }) {
  const game = mineGames.get(id);
  if (!game || game.status === 'finished') return;
  if (game.hostId !== user.id) return;
  game.status = 'cancelled';
  minesLobby.delete(id);
  const nb = user.balance + game.bet;
  setBalance(user.id, nb);
  sendBalance({ id: user.id, ...user, balance: nb });
  sendTo(user.id, 'mines:cancelled', {});
}

// ---------- WebSocket ----------
const server = app.listen(PORT, () => console.log('http://localhost:' + PORT));
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, 'http://localhost');
  const token = url.searchParams.get('token') || '';
  let payload;
  try { payload = jwt.verify(token, JWT_SECRET); }
  catch { return ws.close(4001, 'unauthorized'); }
  const user = getUser(payload.tgId);
  if (!user) return ws.close(4001, 'no user');
  connections.set(user.id, ws);
  ws.on('close', () => connections.delete(user.id));

  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const { type, payload: p } = msg;
    switch (type) {
      case 'dice:create': return diceCreate(user, p);
      case 'dice:join': return diceJoin(user, p);
      case 'dice:roll': {
        const game = diceGames.get(p.id);
        if (game && game.status === 'playing' && game.players[game.turnIndex]?.id === user.id) {
          diceRoll(game, user.id);
        }
        return;
      }
      case 'dice:cancel': return diceCancel(user, p);
      case 'mines:create': return minesCreate(user, p);
      case 'mines:join': return minesJoin(user, p);
      case 'mines:pick': {
        const game = mineGames.get(p.id);
        if (game && game.status === 'playing' && game.turn === user.id) minesPick(game, p.index, user.id);
        return;
      }
      case 'mines:cancel': return minesCancel(user, p);
    }
  });
});