// server.js — Express + WebSocket + Telegram initData auth.
// Запуск: TELEGRAM_BOT_TOKEN=... JWT_SECRET=... node server.js

require('dotenv').config();

const crypto = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const { WebSocketServer } = require('ws');
const path = require('path');

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const JWT_SECRET = process.env.JWT_SECRET;
const PORT = process.env.PORT || 3000;
const MIN_BET = 1000;
const COMMISSION = 0.05;
const MAX_INITDATA_AGE = 86400; // 24 часа

if (!BOT_TOKEN || !JWT_SECRET) {
  console.error('Set TELEGRAM_BOT_TOKEN and JWT_SECRET');
  process.exit(1);
}

// ============================================================
// Проверка Telegram initData
// ============================================================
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

// ============================================================
// In-memory «БД». Потом заменить на SQLite/Postgres.
// ============================================================
const users = new Map(); // tgId -> { id, first_name, username, balance, history }
function ensureUser(tgUser) {
  let u = users.get(tgUser.id);
  if (!u) {
    u = {
      id: tgUser.id,
      first_name: tgUser.first_name || '',
      last_name: tgUser.last_name || '',
      username: tgUser.username || '',
      balance: 125000,
      history: [],
    };
    users.set(tgUser.id, u);
  } else {
    // Обновляем профиль (имя/username могли измениться)
    u.first_name = tgUser.first_name || u.first_name;
    u.last_name = tgUser.last_name || u.last_name;
    u.username = tgUser.username || u.username;
  }
  return u;
}

const fmt = v => (v / 100).toLocaleString('ru-RU') + ' монет';

// ============================================================
// HTTP
// ============================================================
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public'))); // site.html, app.js, api.js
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
      user: { id: user.id, first_name: user.first_name, last_name: user.last_name, username: user.username },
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
    req.user = users.get(payload.tgId);
    if (!req.user) throw new Error('no user');
    next();
  } catch {
    res.status(401).json({ error: 'unauthorized' });
  }
}

app.get('/api/profile', authMiddleware, (req, res) => {
  res.json({
    user: {
      id: req.user.id,
      first_name: req.user.first_name,
      last_name: req.user.last_name,
      username: req.user.username,
    },
    balance: req.user.balance,
    history: req.user.history.slice(0, 10),
  });
});

app.get('/api/dice/lobby', authMiddleware, (req, res) => {
  res.json([...diceLobby.values()]);
});

app.get('/api/mines/lobby', authMiddleware, (req, res) => {
  res.json([...minesLobby.values()]);
});

// ============================================================
// Игровая логика (in-memory). Потом в БД.
// ============================================================
const diceGames = new Map();
const mineGames = new Map();
const diceLobby = new Map(); // id -> { id, name, bet, seats }
const minesLobby = new Map();

let diceSeq = 1, mineSeq = 1;

function rollDie() { return 1 + Math.floor(Math.random() * 6); }
function shuffleMines(count) {
  const s = new Set();
  while (s.size < count) s.add(Math.floor(Math.random() * 25));
  return s;
}

// Связь userId -> ws
const connections = new Map();

function sendTo(userId, type, payload) {
  const ws = connections.get(userId);
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ type, payload }));
  }
}

function sendBalance(user) {
  sendTo(user.id, 'balance:update', { balance: user.balance });
}

// ---------- DICE ----------
function diceCreate(user, { bet, players }) {
  if (bet < MIN_BET || bet > user.balance) return;
  if (players < 2 || players > 6) return;
  user.balance -= bet; sendBalance(user);

  const id = 'd' + diceSeq++;
  const game = {
    id, bet, seats: players, status: 'waiting',
    players: [{ id: user.id, name: displayName(user), value: null }],
    bank: bet * players, turnIndex: -1,
    hostId: user.id,
  };
  diceGames.set(id, game);
  sendTo(user.id, 'dice:created', { game: publicDice(game) });
  // Временно: боты-заглушки, пока нет реального PVP. Потом — ждём живых игроков.
  for (let i = 1; i < players; i++) {
    setTimeout(() => {
      if (game.status !== 'waiting') return;
      const botId = 'bot' + i;
      game.players.push({ id: botId, name: 'Бот ' + i, value: null });
      broadcastGame(game, 'dice:playerJoined', { player: { id: botId, name: 'Бот ' + i } });
      if (game.players.length === game.seats) {
        game.status = 'playing';
        broadcastGame(game, 'dice:ready', {});
        diceNextTurn(game);
      }
    }, i * 900);
  }
}

function diceJoin(user, { id }) {
  const game = diceGames.get(id);
  if (!game || game.status !== 'waiting') return;
  if (game.bet > user.balance) return;
  user.balance -= game.bet; sendBalance(user);
  game.players.push({ id: user.id, name: displayName(user), value: null });
  broadcastGame(game, 'dice:playerJoined', { player: { id: user.id, name: displayName(user) } });
  if (game.players.length === game.seats) {
    game.status = 'playing';
    broadcastGame(game, 'dice:ready', {});
    diceNextTurn(game);
  }
}

function diceNextTurn(game) {
  game.turnIndex++;
  if (game.turnIndex >= game.players.length) return diceFinish(game);
  const p = game.players[game.turnIndex];
  broadcastGame(game, 'dice:turn', { playerId: p.id, name: p.name });
  if (p.id !== game.hostId && !String(p.id).startsWith('bot')) return; // ждём хода живого игрока
  if (String(p.id).startsWith('bot')) {
    setTimeout(() => diceRoll(game, p.id), 700);
  }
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
  const winnerUser = users.get(winner.id);
  if (winnerUser) {
    winnerUser.balance += prize;
    sendBalance(winnerUser);
  }
  game.status = 'finished';
  const text = winner.id === game.hostId ? 'Победа! +' + fmt(prize) : winner.name + ' забирает банк.';
  game.players.forEach(p => {
    const u = users.get(p.id);
    if (u) {
      u.history.unshift({ game: 'dice', text: p.id === winner.id ? text : 'Поражение. −' + fmt(game.bet), win: p.id === winner.id });
    }
  });
  broadcastGame(game, 'dice:finished', { winnerId: winner.id, text });
}

function diceCancel(user, { id }) {
  const game = diceGames.get(id);
  if (!game || game.status === 'finished') return;
  if (game.hostId !== user.id) return;
  game.status = 'cancelled';
  user.balance += game.bet; sendBalance(user);
  sendTo(user.id, 'dice:cancelled', {});
}

const publicDice = g => ({
  id: g.id, bet: g.bet, seats: g.seats, status: g.status,
  players: g.players.map(p => ({ id: p.id, name: p.name })),
  bank: g.bank,
});

// ---------- MINES ----------
function minesCreate(user, { bet, count }) {
  if (bet < MIN_BET || bet > user.balance) return;
  if (count < 1 || count > 5) return;
  user.balance -= bet; sendBalance(user);
  const id = 'm' + mineSeq++;
  const game = {
    id, bet, count, status: 'waiting',
    players: [{ id: user.id, name: displayName(user) }],
    bank: bet * 2, mines: null, opened: new Set(), turn: null,
    hostId: user.id,
  };
  mineGames.set(id, game);
  sendTo(user.id, 'mines:created', { game: publicMines(game) });
  // Бот-заглушка
  setTimeout(() => {
    if (game.status !== 'waiting') return;
    game.players.push({ id: 'bot', name: 'Бот Макс' });
    game.status = 'playing';
    game.mines = shuffleMines(count);
    broadcastGame(game, 'mines:ready', {});
    broadcastGame(game, 'mines:rps', {});
    setTimeout(() => {
      const meFirst = Math.random() < 0.5;
      broadcastGame(game, 'mines:rpsResult', { first: meFirst ? user.id : 'bot' });
      minesSetTurn(game, meFirst ? user.id : 'bot');
    }, 1200);
  }, 1500);
}

function minesJoin(user, { id }) {
  const game = mineGames.get(id);
  if (!game || game.status !== 'waiting') return;
  if (game.bet > user.balance) return;
  user.balance -= game.bet; sendBalance(user);
  game.players.push({ id: user.id, name: displayName(user) });
  if (game.players.length === 2) {
    game.status = 'playing';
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
  if (who === 'bot') {
    setTimeout(() => {
      if (game.status !== 'playing') return;
      const closed = [...Array(25).keys()].filter(i => !game.opened.has(i));
      const pick = closed[Math.floor(Math.random() * closed.length)];
      minesPick(game, pick, 'bot');
    }, 1200);
  }
}

function minesPick(game, i, who) {
  if (game.status !== 'playing' || game.turn !== who) return;
  const boom = game.mines.has(i);
  game.opened.add(i);
  broadcastGame(game, 'mines:opened', { index: i, who, boom });
  if (!boom) {
    minesSetTurn(game, who === 'bot' ? game.hostId : 'bot');
    return;
  }
  const winnerId = who === 'bot' ? game.hostId : 'bot';
  const prize = game.bank - Math.round(game.bank * COMMISSION);
  const winnerUser = users.get(winnerId);
  if (winnerUser) { winnerUser.balance += prize; sendBalance(winnerUser); }
  game.status = 'finished';
  broadcastGame(game, 'mines:reveal', { mines: [...game.mines] });
  const text = winnerId === game.hostId ? 'Победа! +' + fmt(prize) : 'Поражение. −' + fmt(game.bet);
  broadcastGame(game, 'mines:finished', { winnerId, text });
}

function minesCancel(user, { id }) {
  const game = mineGames.get(id);
  if (!game || game.status === 'finished') return;
  if (game.hostId !== user.id) return;
  game.status = 'cancelled';
  user.balance += game.bet; sendBalance(user);
  sendTo(user.id, 'mines:cancelled', {});
}

const publicMines = g => ({
  id: g.id, bet: g.bet, count: g.count, status: g.status,
  players: g.players.map(p => ({ id: p.id, name: p.name })),
  bank: g.bank,
});

function displayName(u) {
  return [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || 'Игрок';
}
function broadcastGame(game, type, payload) {
  game.players.forEach(p => {
    if (!String(p.id).startsWith('bot')) sendTo(p.id, type, payload);
  });
}

// ============================================================
// WebSocket
// ============================================================
const server = app.listen(PORT, () => console.log('http://localhost:' + PORT));
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  // Токен в query: /ws?token=...
  const url = new URL(req.url, 'http://localhost');
  const token = url.searchParams.get('token') || '';
  let payload;
  try { payload = jwt.verify(token, JWT_SECRET); }
  catch { return ws.close(4001, 'unauthorized'); }
  const user = users.get(payload.tgId);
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
        if (game && game.turnIndex >= 0 && game.players[game.turnIndex]?.id === user.id) {
          diceRoll(game, user.id);
        }
        return;
      }
      case 'dice:cancel': return diceCancel(user, p);
      case 'mines:create': return minesCreate(user, p);
      case 'mines:join': return minesJoin(user, p);
      case 'mines:pick': {
        const game = mineGames.get(p.id);
        if (game && game.turn === user.id) minesPick(game, p.index, user.id);
        return;
      }
      case 'mines:cancel': return minesCancel(user, p);
    }
  });
});