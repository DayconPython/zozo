// api.js — реальный клиент бэкенда.
// HTTP для auth/лобби/профиля, WebSocket для игровых событий.

const api = (() => {
    const listeners = new Map();
    const on = (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      return () => listeners.get(type).delete(fn);
    };
    const emit = (type, payload) => {
      (listeners.get(type) || []).forEach(fn => fn(payload));
    };
  
    let token = null;
    let ws = null;
    let wsReady = null; // Promise, резолвится при открытии WS
  
    function setToken(t) {
      token = t;
    }
  
    async function http(path, options = {}) {
      const res = await fetch(path, {
        ...options,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': 'Bearer ' + token } : {}),
          ...(options.headers || {}),
        },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'http' }));
        throw new Error(err.error || 'http ' + res.status);
      }
      return res.json();
    }
  
    function connectWS() {
      if (ws && ws.readyState === WebSocket.OPEN) return Promise.resolve();
      if (wsReady) return wsReady;
      wsReady = new Promise((resolve, reject) => {
        const proto = location.protocol === 'https:' ? 'wss' : 'ws';
        ws = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(token)}`);
        ws.onopen = () => resolve();
        ws.onerror = e => reject(e);
        ws.onmessage = ev => {
          try {
            const msg = JSON.parse(ev.data);
            if (msg.type) emit(msg.type, msg.payload);
          } catch (e) { console.error('ws parse', e); }
        };
        ws.onclose = () => { ws = null; wsReady = null; };
      });
      return wsReady;
    }
  
    async function send(type, payload) {
      await connectWS();
      ws.send(JSON.stringify({ type, payload }));
    }
  
    return {
      on,
      setToken,
  
      // --- Авторизация ---
      async auth(initData) {
        const res = await http('/api/auth', {
          method: 'POST',
          body: JSON.stringify({ initData }),
        });
        token = res.token;
        return res; // { token, user, balance }
      },
  
      async getProfile() {
        return http('/api/profile');
      },
  
      // --- Dice ---
      dice: {
        lobby: () => http('/api/dice/lobby'),
        create: (payload) => send('dice:create', payload),
        join: (payload) => send('dice:join', payload),
        rollMe: (payload) => send('dice:roll', payload),
        cancel: (payload) => send('dice:cancel', payload),
      },
  
      // --- Mines ---
      mines: {
        lobby: () => http('/api/mines/lobby'),
        create: (payload) => send('mines:create', payload),
        join: (payload) => send('mines:join', payload),
        pickMe: (payload) => send('mines:pick', payload),
        cancel: (payload) => send('mines:cancel', payload),
      },
    };
  })();