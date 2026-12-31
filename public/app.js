const $ = id => document.getElementById(id);
const fmt = v => (v / 100).toLocaleString('ru-RU') + ' монет';

const state = {
  balance: 0,
  token: null,
  user: null,
  dice: null,
  mines: null,
};

const tg = window.Telegram?.WebApp;
if (tg) { tg.ready(); tg.expand(); }

function avatarHtml(u, size = '') {
  const name = [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || '?';
  if (u.photo_url) return `<span class="ava ${size}"><img src="${u.photo_url}" alt=""></span>`;
  return `<span class="ava ${size}">${(name[0] || '?').toUpperCase()}</span>`;
}

async function initAuth() {
  const initData = tg?.initData;
  if (!initData) {
    $('loading').hidden = true;
    $('home').hidden = false;
    $('loginBtn').hidden = false;
    $('loginBtn').onclick = () => window.open('https://t.me/your_bot', '_blank');
    route();
    return;
  }
  $('loading').hidden = false;
  try {
    const res = await api.auth(initData);
    state.token = res.token;
    state.user = res.user;
    state.balance = res.balance;
    api.setToken(res.token);
    $('balance').textContent = fmt(state.balance);
    document.querySelector('.balance').hidden = false;
    $('loginBtn').hidden = true;

    const u = state.user;
    const name = [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || 'Игрок';
    $('hdrName').textContent = name;
    if (u.photo_url) $('hdrAva').innerHTML = `<img src="${u.photo_url}" alt="">`;
    else $('hdrAva').textContent = name[0].toUpperCase();
    $('profileBtn').hidden = false;
    $('profileBtn').onclick = () => location.hash = 'profile';

    $('loading').hidden = true;
    $('home').hidden = false;
    route();
  } catch (e) {
    console.error('auth failed', e);
    $('loading').hidden = true;
    $('home').hidden = false;
    $('loginBtn').hidden = false;
    $('loginBtn').textContent = 'Ошибка авторизации';
    $('loginBtn').onclick = () => location.reload();
  }
}

// ---------- Three.js ----------
const PIPS = [[5],[3,7],[3,5,7],[1,3,7,9],[1,3,5,7,9],[1,3,4,6,7,9]];
const gl = new THREE.WebGLRenderer({ alpha: true, antialias: true });
gl.setSize(512, 512, false);
const world = new THREE.Scene();
const camera = new THREE.OrthographicCamera(-1.9, 1.9, 1.9, -1.9, .1, 20);
camera.position.z = 8;
const sun = new THREE.DirectionalLight(0xffffff, .55);
sun.position.set(-3, 5, 4);
const rim = new THREE.DirectionalLight(0xff9db0, .35);
rim.position.set(5, 1, 2);
world.add(new THREE.AmbientLight(0xffffff, .62), sun, rim);
const box = new THREE.BoxGeometry(2, 2, 2, 32, 32, 32);
const R = .3, pos = box.attributes.position, nor = box.attributes.normal;
for (let k = 0; k < pos.count; k++) {
  const p = new THREE.Vector3().fromBufferAttribute(pos, k);
  const inner = p.clone().clampScalar(R - 1, 1 - R);
  const n = p.sub(inner).normalize();
  inner.addScaledVector(n, R);
  pos.setXYZ(k, inner.x, inner.y, inner.z);
  nor.setXYZ(k, n.x, n.y, n.z);
}
const skin = v => {
  const c = document.createElement('canvas'); c.width = c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#d5203f'; g.fillRect(0, 0, 512, 512);
  for (const n of PIPS[v - 1]) {
    const x = 144 + (n - 1) % 3 * 112, y = 144 + Math.floor((n - 1) / 3) * 112, r = v === 1 ? 62 : 44;
    g.fillStyle = '#8c0f26'; g.beginPath(); g.arc(x, y - 4, r + 3, 0, 7); g.fill();
    g.fillStyle = '#fff8ee'; g.beginPath(); g.arc(x, y + 2, r - 2, 0, 7); g.fill();
  }
  const map = new THREE.CanvasTexture(c);
  map.anisotropy = gl.capabilities.getMaxAnisotropy();
  return new THREE.MeshPhongMaterial({ map, shininess: 90, specular: 0x666666 });
};
const mesh = new THREE.Mesh(box, [3, 4, 2, 5, 1, 6].map(skin));
const tilt = new THREE.Group();
tilt.rotation.set(1, 0, 0);
const shear = new THREE.Group();
shear.matrixAutoUpdate = false;
shear.add(mesh); tilt.add(shear); world.add(tilt);
const Q = Math.PI / 2;
const TURN = [[-Q, 0], [0, 0], [0, Q], [0, -Q], [2 * Q, 0], [Q, 0]];
const die = el => { el.innerHTML = '<canvas width="512" height="512"></canvas>'; el.rot = [0, 0]; };
const paint = el => {
  if (el.dataset.v) {
    tilt.rotation.set(.48, -.55, 0);
    shear.matrix.identity();
    if (el.dataset.v === '5') mesh.rotation.set(-Q, 0, 0);
    else mesh.rotation.set(0, 2 * Q, 0);
  } else {
    tilt.rotation.set(.55, 0, 0);
    shear.matrix.identity();
    mesh.rotation.set(el.rot[0], 0, el.rot[1]);
  }
  mesh.position.y = el.hop || 0;
  gl.render(world, camera);
  const g = el.firstChild.getContext('2d');
  g.clearRect(0, 0, 512, 512); g.drawImage(gl.domElement, 0, 0);
};
const show = (el, v, spins) => {
  cancelAnimationFrame(el.frame);
  const from = el.rot, to = TURN[v - 1].map(a => a + spins * 4 * Q);
  if (!spins) { el.rot = to; return paint(el); }
  const t0 = performance.now();
  const step = now => {
    const t = Math.min(1, Math.max(0, (now - t0) / 2000)), e = 1 - (1 - t) ** 3;
    el.rot = from.map((a, k) => a + (to[k] - a) * e);
    el.hop = Math.abs(Math.sin(t * 3 * Math.PI)) * (1 - t) * .4;
    paint(el);
    if (t < 1) el.frame = requestAnimationFrame(step);
  };
  el.frame = requestAnimationFrame(step);
};
document.querySelectorAll('.art .scene').forEach(el => { die(el); show(el, +el.dataset.v, 0); });

let toastTimer;
function toast(text, info) {
  const t = $('toast');
  t.className = info ? 'info-toast' : '';
  t.querySelector('i').textContent = info ? 'i' : '!';
  t.querySelector('span').textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.hidden = true, 3000);
}
window.toast = toast;

async function renderDiceLobby() {
  try {
    const list = await api.dice.lobby();
    $('list').innerHTML = list.length ? list.map((g, i) => {
      const name = g.name || 'Игрок';
      const ava = g.photo_url
        ? `<span class="ava"><img src="${g.photo_url}" alt=""></span>`
        : `<span class="ava">${name[0].toUpperCase()}</span>`;
      return `<div class="item">
        <span style="display:flex;align-items:center;gap:10px">
          ${ava}
          <span>${name}<small>${fmt(g.bet)} · ${g.playersCount || 1}/${g.seats} игроков</small></span>
        </span>
        <button type="button" class="ghost" data-i="${i}">Войти</button>
      </div>`;
    }).join('') : '<small>Открытых игр нет</small>';
  } catch {}
}
async function renderMinesLobby() {
  try {
    const list = await api.mines.lobby();
    $('mlist').innerHTML = list.length ? list.map((g, i) => {
      const name = g.name || 'Игрок';
      const ava = g.photo_url
        ? `<span class="ava"><img src="${g.photo_url}" alt=""></span>`
        : `<span class="ava">${name[0].toUpperCase()}</span>`;
      return `<div class="item">
        <span style="display:flex;align-items:center;gap:10px">
          ${ava}
          <span>${name}<small>${fmt(g.bet)} · ${g.playersCount || 1}/2 · мин: ${g.count}</small></span>
        </span>
        <button type="button" class="ghost" data-i="${i}">Войти</button>
      </div>`;
    }).join('') : '<small>Открытых игр нет</small>';
  } catch {}
}

const diceSeats = () => [...$('seats').children];
let diceSpins = 0;

function seatHtml(p) {
  return `<div class="seat" data-id="${p.id}">
    <div class="who2">${avatarHtml(p)}<b>${p.name}</b></div>
    <span class="scene"></span><strong></strong>
  </div>`;
}

function orderForMe(players) {
  const meId = state.user?.id;
  if (!meId) return players;
  return [...players].sort((a, b) => {
    if (a.id === meId) return -1;
    if (b.id === meId) return 1;
    return 0;
  });
}

api.on('dice:created', ({ game }) => {
  state.dice = { ...game, turnPlayerId: null };
  $('lobby').hidden = true; $('stage').hidden = false;
  $('status').textContent = game.status === 'waiting' ? 'Игра создана. Ждём игроков…' : 'Игра идёт.';
  $('bank').textContent = 'Банк: ' + fmt(game.bank);
  $('seats').className = 'seats' + (game.seats > 2 ? ' many' : '');
  $('seats').innerHTML = orderForMe(game.players).map(seatHtml).join('');
  diceSeats().forEach(el => { die(el.querySelector('.scene')); show(el.querySelector('.scene'), 1, 0); });
  button('Отменить игру', () => api.dice.cancel({ id: game.id }));
});

api.on('dice:ready', () => {
  $('status').textContent = 'Все в сборе. Начинаем!';
  if (state.dice) $('seats').className = 'seats' + (state.dice.players.length > 2 ? ' many' : '');
});

api.on('dice:turn', ({ playerId, name }) => {
  if (!state.dice) return;
  state.dice.turnPlayerId = playerId;
  diceSeats().forEach(el => el.classList.remove('turn'));
  const el = diceSeats().find(x => x.dataset.id == playerId);
  if (el) el.classList.add('turn');
  if (playerId === state.user.id) {
    $('status').textContent = 'Ваш ход';
    button('Бросить куб', () => {
      $('action').disabled = true;
      $('action').hidden = true;
      api.dice.rollMe({ id: state.dice.id });
    });
  } else {
    $('status').textContent = 'Ходит ' + name + '…';
    $('action').disabled = true;
    $('action').hidden = true;
  }
});

api.on('dice:rolled', ({ playerId, value }) => {
  if (!state.dice) return;
  const el = diceSeats().find(x => x.dataset.id == playerId);
  if (!el) return;
  diceSpins += 3;
  show(el.querySelector('.scene'), value, diceSpins);
  setTimeout(() => {
    const elNow = diceSeats().find(x => x.dataset.id == playerId);
    if (elNow) elNow.querySelector('strong').textContent = value;
  }, 2000);
});

api.on('dice:tie', ({ leaders }) => {
  $('status').textContent = 'Ничья: ' + leaders.join(', ') + '. Переброс…';
  diceSeats().forEach(el => el.querySelector('strong').textContent = '');
});

api.on('dice:finished', ({ winnerId, text }) => {
  if (!state.dice) return;
  const el = diceSeats().find(x => x.dataset.id == winnerId);
  if (el) el.classList.add('win');
  $('status').textContent = text;
  $('action').hidden = true;

  const won = winnerId === state.user.id;
  const sum = won ? '+ ' + fmt(state.dice.bet) : '− ' + fmt(state.dice.bet);
  showResult(won ? 'Победа!' : 'Поражение', sum, won, () => toDiceLobby());

  const h = `<div class="item"><span>Игроков: ${state.dice.players.length}</span><span>${text}</span></div>`;
  $('history').innerHTML = h + $('history').innerHTML;
});

api.on('dice:cancelled', () => toDiceLobby('Игра отменена, ставка возвращена.'));

function toDiceLobby(message) {
  $('stage').hidden = true; $('lobby').hidden = false;
  $('status').textContent = message || '';
  state.dice = null;
  renderDiceLobby();
}

function button(text, fn) {
  const b = $('action');
  b.textContent = text; b.onclick = fn; b.disabled = false; b.hidden = false;
}

function showResult(title, sumText, won, onPlay) {
  const dlg = $('result');
  $('resTitle').textContent = title;
  const s = $('resSum');
  s.textContent = sumText;
  s.className = 'res-sum ' + (won ? 'win' : 'lose');
  $('resPlay').onclick = () => { dlg.close(); onPlay && onPlay(); };
  dlg.showModal();
}

// ---------- MINES ----------
let mineTimer = null;

(function buildBoard() {
  const board = $('board');
  for (let i = 0; i < 25; i++) {
    const c = document.createElement('button');
    c.type = 'button'; c.className = 'cell';
    c.setAttribute('aria-label', 'Клетка ' + (i + 1));
    c.onclick = () => {
      if (!state.mines || state.mines.turn !== state.user.id) return;
      api.mines.pickMe({ id: state.mines.id, index: i });
    };
    board.append(c);
  }
})();
const allCells = () => [...$('board').children];
const randomClosed = () => {
  const closed = allCells().map((c, i) => c.classList.contains('open') ? -1 : i).filter(i => i >= 0);
  return closed[Math.floor(Math.random() * closed.length)];
};

api.on('mines:created', ({ game }) => {
  state.mines = { ...game, turn: null };
  $('mlobby').hidden = true; $('field').hidden = false;
  $('mbank').textContent = 'Банк: ' + fmt(game.bank);
  $('mstatus').textContent = game.status === 'waiting' ? 'Игра создана. Ждём соперника…' : 'Игра идёт.';
  $('turn').textContent = '';
  allCells().forEach(c => { c.className = 'cell'; c.textContent = ''; c.disabled = true; });
  $('maction').hidden = false;
  $('maction').textContent = 'Отменить игру';
  $('maction').onclick = () => api.mines.cancel({ id: game.id });
});

api.on('mines:ready', () => {
  $('maction').hidden = true;
  $('mstatus').textContent = 'Соперник в игре.';
});

api.on('mines:rps', () => {
  $('rpsText').textContent = 'Выберите жест';
  $('rpsShow').textContent = '';
  document.querySelectorAll('#rps .hands button').forEach(b => b.disabled = false);
  $('rps').showModal();
});
api.on('mines:rpsResult', ({ first }) => {
  $('rps').close();
  $('turn').textContent = first === state.user.id ? 'Вы ходите первым' : 'Первым ходит соперник';
});
api.on('mines:turn', ({ who }) => {
  if (!state.mines) return;
  state.mines.turn = who;
  allCells().forEach(c => c.disabled = !(who === state.user.id && !c.classList.contains('open')));
  clearInterval(mineTimer);
  if (who !== state.user.id) {
    $('turn').textContent = 'Ходит соперник…';
    return;
  }
  let left = 10;
  const tick = () => $('turn').textContent = 'Ваш ход: ' + left + ' сек.';
  tick();
  mineTimer = setInterval(() => {
    if (--left) tick();
    else api.mines.pickMe({ id: state.mines.id, index: randomClosed() });
  }, 1000);
});
api.on('mines:opened', ({ index, who, boom }) => {
  const c = allCells()[index];
  if (!c) return;
  c.classList.add('open', who === state.user.id ? 'p1' : 'p2');
  c.innerHTML = boom ? '<b class="bomb"></b>' : '<b class="gem"></b>';
  if (boom) c.classList.add('boom');
});
api.on('mines:reveal', ({ mines }) => {
  allCells().forEach((c, i) => {
    if (mines.includes(i)) c.innerHTML = '<b class="bomb"></b>';
    c.disabled = true;
  });
});
api.on('mines:finished', ({ winnerId, text }) => {
  clearInterval(mineTimer);
  $('turn').textContent = text;
  $('mstatus').textContent = text;
  $('maction').hidden = true;

  const won = winnerId === state.user.id;
  const sum = won ? '+ ' + fmt(state.mines.bet) : '− ' + fmt(state.mines.bet);
  showResult(won ? 'Победа!' : 'Поражение', sum, won, () => toMinesLobby());

  const h = `<div class="item"><span>Соперник</span><span>${text}</span></div>`;
  $('mhistory').innerHTML = h + $('mhistory').innerHTML;
});
api.on('mines:cancelled', () => toMinesLobby('Игра отменена, ставка возвращена.'));

function toMinesLobby(message) {
  $('field').hidden = true; $('mlobby').hidden = false;
  $('mstatus').textContent = message || '';
  state.mines = null;
  renderMinesLobby();
}

document.querySelectorAll('#rps .hands button').forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll('#rps .hands button').forEach(b => b.disabled = true);
  };
});
$('rps').addEventListener('cancel', e => e.preventDefault());

$('create').onclick = async () => {
  const bet = Math.round($('bet').value * 100);
  const players = +$('players').value;
  if (!(bet >= 1000)) return toast('Минимальная ставка 10 монет');
  if (bet > state.balance) return toast('Недостаточно монет, пополните баланс');
  try { await api.dice.create({ bet, players }); }
  catch { toast('Не удалось создать игру'); }
};
$('mcreate').onclick = async () => {
  const bet = Math.round($('mbet').value * 100);
  const count = +$('mcount').value;
  if (!(bet >= 1000)) return toast('Минимальная ставка 10 монет');
  if (bet > state.balance) return toast('Недостаточно монет, пополните баланс');
  try { await api.mines.create({ bet, count }); }
  catch { toast('Не удалось создать игру'); }
};
$('list').onclick = async e => {
  const btn = e.target.closest('[data-i]');
  if (!btn) return;
  const list = await api.dice.lobby();
  const g = list[+btn.dataset.i];
  if (g.bet > state.balance) return toast('Недостаточно монет, пополните баланс');
  try { await api.dice.join({ id: g.id }); }
  catch { toast('Не удалось войти в игру'); }
};
$('mlist').onclick = async e => {
  const btn = e.target.closest('[data-i]');
  if (!btn) return;
  const list = await api.mines.lobby();
  const g = list[+btn.dataset.i];
  if (g.bet > state.balance) return toast('Недостаточно монет, пополните баланс');
  try { await api.mines.join({ id: g.id }); }
  catch { toast('Не удалось войти в игру'); }
};

api.on('balance:update', ({ balance }) => {
  state.balance = balance;
  $('balance').textContent = fmt(balance);
  if (location.hash === '#profile') fillProfile();
});

async function fillProfile() {
  const p = await api.getProfile();
  state.balance = p.balance;
  state.user = p.user;
  const u = state.user || {};
  const name = [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || 'Игрок';
  $('pName').textContent = name;
  $('pUsername').textContent = u.username ? '@' + u.username : '';
  if (u.photo_url) $('pAva').innerHTML = `<img src="${u.photo_url}" alt="">`;
  else $('pAva').textContent = (name[0] || '?').toUpperCase();
  $('pBalance').textContent = fmt(p.balance);
  $('pGames').textContent = p.history.length;
  $('pWins').textContent = p.history.filter(x => x.win).length;
  $('pHistory').innerHTML = p.history.map(x =>
    `<div class="item"><span>${x.game === 'dice' ? 'Dice' : 'Mines'}</span><span>${x.text}</span></div>`).join('') ||
    '<small>Пока нет сыгранных игр</small>';
  $('adminBtn').hidden = !u.isAdmin;
}

// ---------- ADMIN ----------
async function renderAdmin() {
  const q = ($('adminSearch').value || '').trim();
  const list = await api.admin.users(q);
  $('adminList').innerHTML = list.map(u => {
    const name = [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || 'Игрок';
    return `<div class="item" data-id="${u.id}">
      <span>${avatarHtml(u)} ${name}<small>ID: ${u.id}</small></span>
      <span><b>${fmt(u.balance)}</b>
      <button type="button" class="ghost" data-edit="${u.id}">Изм.</button></span>
    </div>`;
  }).join('') || '<small>Никого нет</small>';
}

$('adminBtn').onclick = () => { location.hash = 'admin'; };
$('adminSearch').oninput = () => renderAdmin();
$('adminList').onclick = e => {
  const btn = e.target.closest('[data-edit]');
  if (!btn) return;
  const id = +btn.dataset.edit;
  const row = btn.closest('.item');
  const cur = row.querySelector('b').textContent.replace(/[^\d]/g, '');
  const input = prompt('Новый баланс (в монетах):', cur / 100);
  if (input === null) return;
  const value = Math.round(parseFloat(input) * 100);
  if (!(value >= 0)) return toast('Неверное значение');
  api.admin.setBalance(id, value).then(() => {
    toast('Баланс обновлён', true);
    renderAdmin();
  }).catch(() => toast('Ошибка'));
};

const route = () => {
  const h = location.hash, prof = h === '#profile', adm = h === '#admin';
  $('play').hidden = h !== '#dice';
  $('mplay').hidden = h !== '#mines';
  $('profileView').hidden = !prof;
  $('adminView').hidden = !adm;
  $('home').hidden = h === '#dice' || h === '#mines' || prof || adm;
  if (prof) fillProfile();
  if (adm) renderAdmin();
  if (h === '#dice') renderDiceLobby();
  if (h === '#mines') renderMinesLobby();
};
addEventListener('hashchange', route);

setInterval(() => {
  if (location.hash === '#dice' && !$('lobby').hidden) renderDiceLobby();
  if (location.hash === '#mines' && !$('mlobby').hidden) renderMinesLobby();
}, 3000);

(function init() {
  for (let k = 1; k <= 5; k++) $('mcount').add(new Option(k, k, k === 5, k === 5));
  for (const v of [50, 100, 500, 1000]) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'ghost'; b.textContent = v;
    b.onclick = () => $('bet').value = v;
    $('chips').append(b);
  }
  initAuth();
})();