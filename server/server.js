// Hull Punch — HTTP API, static file server and WebSocket room server.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import * as db from './db.js';
import { Room } from './rooms.js';
import { CATALOG } from '../shared/items.js';
import * as C from '../shared/constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const SHARED_DIR = path.join(ROOT, 'shared');

const PORT = parseInt(process.env.PORT || '8080', 10);
const HOST = process.env.HOST || '0.0.0.0';
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const COOKIE_SECURE_ENV = process.env.COOKIE_SECURE || 'auto';
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
const MAX_ROOMS = parseInt(process.env.MAX_ROOMS || '80', 10);
const MAX_WS_TOTAL = parseInt(process.env.MAX_WS_TOTAL || '300', 10);
const MAX_WS_PER_IP = parseInt(process.env.MAX_WS_PER_IP || '8', 10);
const SESSION_COOKIE = 'hp_sid';
const HANDLE_RE = /^[A-Za-z0-9_-]{3,16}$/;
const ROOM_CODE_RE = /^[A-Z0-9]{4,8}$/;

// ---------- Logging / helpers ----------
function log(...a) {
  const ts = new Date().toISOString();
  console.log(`[${ts}]`, ...a);
}

function clientIp(req) {
  if (TRUST_PROXY) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.length) {
      const first = xff.split(',')[0].trim();
      if (first) return first.slice(0, 64);
    }
  }
  return (req.socket.remoteAddress || 'unknown').slice(0, 64);
}

function isSecure(req) {
  if (COOKIE_SECURE_ENV === '1') return true;
  if (COOKIE_SECURE_ENV === '0') return false;
  if (req.socket.encrypted) return true;
  if (TRUST_PROXY) {
    const xfp = req.headers['x-forwarded-proto'];
    if (typeof xfp === 'string' && xfp.split(',')[0].trim() === 'https') return true;
  }
  return false;
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw || typeof raw !== 'string' || raw.length > 8192) return out;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k && !(k in out)) {
      try { out[k] = decodeURIComponent(v.slice(0, 256)); }
      catch { out[k] = v.slice(0, 256); }
    }
  }
  return out;
}

function sessionPlayer(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  return db.authToken(token);
}

function cookieHeader(req, token, maxAgeSec) {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isSecure(req)) parts.push('Secure');
  return parts.join('; ');
}

function securityHeaders(req, res) {
  if (isSecure(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self' ws: wss:; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
}

// ---------- Rate limiting ----------
class RateLimiter {
  constructor(name, capacity, refillPerSec) {
    this.name = name;
    this.capacity = capacity;
    this.refill = refillPerSec;
    this.buckets = new Map();
  }
  allow(key, cost = 1) {
    const now = Date.now();
    let b = this.buckets.get(key);
    if (!b) { b = { tokens: this.capacity, ts: now }; this.buckets.set(key, b); }
    b.tokens = Math.min(this.capacity, b.tokens + ((now - b.ts) / 1000) * this.refill);
    b.ts = now;
    if (b.tokens < cost) return false;
    b.tokens -= cost;
    return true;
  }
  sweep() {
    const cutoff = Date.now() - 120000;
    for (const [k, b] of this.buckets) if (b.ts < cutoff) this.buckets.delete(k);
    if (this.buckets.size > 50000) this.buckets.clear();
  }
}

const limiters = {
  api: new RateLimiter('api', 120, 2.0),      // burst 120, ~120/min sustained
  login: new RateLimiter('login', 20, 0.25),   // burst 20, ~15/min per IP
  wsHandshake: new RateLimiter('ws', 10, 0.25),
  wsMsg: new RateLimiter('wsmsg', 600, 40),    // burst 600, 40/s sustained per connection
};
setInterval(() => { for (const l of Object.values(limiters)) l.sweep(); }, 60000).unref();

// ---------- Room manager ----------
const rooms = new Map();
const accountRoom = new Map(); // playerId -> room code

function genRoomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let tries = 0; tries < 50; tries++) {
    let code = '';
    const bytes = crypto.randomBytes(5);
    for (let i = 0; i < 5; i++) code += alphabet[bytes[i] % alphabet.length];
    if (!rooms.has(code)) return code;
  }
  throw new Error('NO_ROOM_CODE');
}

function releaseOrphanedLocks(playerId) {
  // If a deployment lock points at a raid that no longer has a live room
  // (expired lobby, crash, cleanup), release the player's gear back to base.
  for (const raidId of db.getPlayerLockedRaidIds(playerId)) {
    let live = false;
    for (const room of rooms.values()) {
      if (room.raidId === raidId && room.status === 'active') { live = true; break; }
    }
    if (!live) db.unlockPlayerFromRaid(playerId, raidId);
  }
}

function createRoomObject({ code, raidId, seed, mode, friendlyFire, deployedPlayerIds }) {
  const room = new Room({
    code, raidId, seed, mode, friendlyFire,
    deployedPlayerIds: deployedPlayerIds ? [...deployedPlayerIds] : [],
    onEnded: (r) => {
      // Keep a brief tombstone, then release memory.
      setTimeout(() => {
        if (rooms.get(code) === r) rooms.delete(code);
        for (const pid of [...r.players.keys(), ...r.deployedPlayerIds]) {
          if (accountRoom.get(pid) === code) accountRoom.delete(pid);
        }
      }, 30000).unref();
    },
  });
  rooms.set(code, room);
  return room;
}

// Tick all rooms at 20 Hz
const TICK_MS = 1000 / C.TICK_RATE;
let lastTick = Date.now();
const tickInterval = setInterval(() => {
  const now = Date.now();
  const dt = now - lastTick;
  lastTick = now;
  // If the loop stalled, don't try to catch up more than 4 extra ticks.
  const steps = Math.min(4, Math.max(1, Math.round(dt / TICK_MS)));
  for (let s = 0; s < steps; s++) {
    for (const room of rooms.values()) {
      try { room.tick(); } catch (e) { log('room tick error', room.code, e); }
    }
  }
  // Housekeeping: unstarted coop rooms expire, return their deployed gear
  for (const room of [...rooms.values()]) {
    if (room.status !== 'active') continue;
    if (!room.everConnected && Date.now() - room.createdAt > 20000) {
      log('expiring unstarted room', room.code);
      try { db.cancelRaid(room.raidId); } catch (e) { log('cancelRaid failed', e.message); }
      for (const pid of room.deployedPlayerIds) {
        if (accountRoom.get(pid) === room.code) accountRoom.delete(pid);
      }
      rooms.delete(room.code);
      continue;
    }
    // Abandoned disconnected room safety net (sim also handles 30s hold)
    if (room.players.size > 0) {
      const allDisconnected = [...room.players.values()].every((p) => !p.connected);
      const lastSeen = Math.max(room.createdAt, ...[...room.players.values()].map((p) => p.disconnectAt || 0));
      if (allDisconnected && Date.now() - lastSeen > 45000) {
        try { room.endRaid('ABANDONED'); } catch (e) { log('abandon end error', e.message); }
      }
    }
  }
}, TICK_MS);

// ---------- HTTP helpers ----------
function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const ct = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (ct !== 'application/json') return reject(Object.assign(new Error('BAD_CONTENT_TYPE'), { status: 415 }));
    const declared = parseInt(req.headers['content-length'] || '', 10);
    if (Number.isFinite(declared) && declared > 4096) return reject(Object.assign(new Error('BODY_TOO_LARGE'), { status: 413 }));
    let size = 0;
    const chunks = [];
    let done = false;
    let overflow = 0;
    req.on('data', (c) => {
      if (done) {
        // Drain briefly after rejecting; hard-kill abusive streams.
        overflow += c.length;
        if (overflow > 65536) req.destroy();
        return;
      }
      size += c.length;
      if (size > 4096) { done = true; reject(Object.assign(new Error('BODY_TOO_LARGE'), { status: 413 })); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        const txt = Buffer.concat(chunks).toString('utf8');
        const obj = txt ? JSON.parse(txt) : {};
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return reject(Object.assign(new Error('BAD_JSON'), { status: 400 }));
        resolve(obj);
      } catch {
        reject(Object.assign(new Error('BAD_JSON'), { status: 400 }));
      }
    });
    req.on('error', () => { if (!done) { done = true; reject(Object.assign(new Error('REQUEST_ERROR'), { status: 400 })); } });
  });
}

function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // non-browser clients still need the session cookie
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  try {
    const u = new URL(origin);
    const host = (req.headers['x-forwarded-host'] && TRUST_PROXY ? req.headers['x-forwarded-host'] : req.headers.host) || '';
    return u.host === host;
  } catch { return false; }
}

const ERROR_STATUS = {
  BAD_JSON: 400, BAD_CONTENT_TYPE: 415, BODY_TOO_LARGE: 413,
  BAD_HANDLE: 400, BAD_PASSPHRASE: 400, BAD_CREDENTIALS: 401, BAD_CDKEY: 403, BAD_DEST: 400, BAD_ITEM: 400, BAD_POS: 400, WRONG_SLOT: 400, NOT_FOR_SALE: 400, NOT_SELLABLE: 400,
  NOT_FOUND: 404, NO_RAID: 404,
  NO_CREDITS: 400, LOCKER_FULL: 400, BACKPACK_FULL: 400, NO_WEAPON: 400, MAX_UPGRADE: 400, NO_SPACE: 400,
  ROOM_FULL: 409, ROOM_ENDED: 409, ROOM_NOT_FOUND: 404, LOCKED_IN_RAID: 409,
};

// ---------- API routes ----------
async function handleApi(req, res, url) {
  const ip = clientIp(req);
  if (!limiters.api.allow(ip)) return sendJson(res, 429, { error: 'RATE_LIMITED' });
  if (!originAllowed(req)) return sendJson(res, 403, { error: 'BAD_ORIGIN' });

  const p = url.pathname;
  const API_METHODS = {
    '/api/health': 'GET', '/api/leaderboard': 'GET', '/api/catalog': 'GET',
    '/api/active-raid': 'GET', '/api/me': 'GET',
    '/api/login': 'POST', '/api/logout': 'POST',
    '/api/equip': 'POST', '/api/grid/move': 'POST',
    '/api/store/buy': 'POST', '/api/store/sell': 'POST', '/api/store/upgrade': 'POST',
    '/api/raid/deploy': 'POST', '/api/room/info': 'POST',
  };
  if (API_METHODS[p] && req.method !== API_METHODS[p]) {
    return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
  }

  if (p === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, rooms: rooms.size });
  }

  if (p === '/api/leaderboard' && req.method === 'GET') {
    return sendJson(res, 200, { leaderboard: db.getLeaderboard(20) });
  }

  if (p === '/api/catalog' && req.method === 'GET') {
    return sendJson(res, 200, { catalog: Object.values(CATALOG), constants: {
      BACKPACK_CELLS: C.BACKPACK_CELLS, BACKPACK_WEIGHT: C.BACKPACK_WEIGHT,
      LOCKER_SLOT_STEP: C.LOCKER_SLOT_STEP, LOCKER_UPGRADE_COST: C.LOCKER_UPGRADE_COST,
      LOCKER_MAX_SLOTS: C.LOCKER_MAX_SLOTS,
    } });
  }

  if (p === '/api/login' && req.method === 'POST') {
    if (!limiters.login.allow(ip)) return sendJson(res, 429, { error: 'RATE_LIMITED' });
    let body;
    try { body = await readJsonBody(req); } catch (e) { return sendJson(res, e.status || 400, { error: e.message }); }
    const handle = typeof body.handle === 'string' ? body.handle.trim() : '';
    const passphrase = typeof body.passphrase === 'string' ? body.passphrase : '';
    const cdkey = typeof body.cdkey === 'string' ? body.cdkey.slice(0, 64) : '';
    if (!HANDLE_RE.test(handle)) return sendJson(res, 400, { error: 'BAD_HANDLE' });
    if (passphrase.length < 4 || passphrase.length > 128) return sendJson(res, 400, { error: 'BAD_PASSPHRASE' });
    let auth;
    try {
      auth = db.loginOrRegister(handle, passphrase, cdkey);
    } catch (e) {
      if (e.message === 'BAD_CREDENTIALS' || e.message === 'BAD_PASSPHRASE' || e.message === 'ACCOUNT_EXISTS') {
        // Generic response: never reveal whether a callsign exists.
        return sendJson(res, 401, { error: 'BAD_CREDENTIALS' });
      }
      if (e.message === 'BAD_CDKEY') {
        return sendJson(res, 403, { error: 'BAD_CDKEY' });
      }
      throw e;
    }
    const { token, player } = auth;
    log('login', player.auth_handle, ip);
    return sendJson(res, 200, { profile: db.getProfile(player.player_id) }, {
      'Set-Cookie': cookieHeader(req, token, 30 * 24 * 3600),
    });
  }

  if (p === '/api/logout' && req.method === 'POST') {
    const token = parseCookies(req)[SESSION_COOKIE];
    if (token) db.logoutToken(token);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader(req, '', 0) });
  }

  const player = sessionPlayer(req);

  // Endpoints that report lock state / room membership
  if (p === '/api/active-raid' && req.method === 'GET') {
    if (!player) return sendJson(res, 401, { error: 'UNAUTHENTICATED' });
    const code = accountRoom.get(player.player_id);
    const room = code ? rooms.get(code) : null;
    if (room && room.status === 'active' && (room.players.has(player.player_id) || room.deployedPlayerIds.includes(player.player_id))) {
      return sendJson(res, 200, { active: true, code: room.code, seed: room.seed, mode: room.mode });
    }
    return sendJson(res, 200, { active: false });
  }

  if (!player) return sendJson(res, 401, { error: 'UNAUTHENTICATED' });
  const playerId = player.player_id;
  const lockedCode = accountRoom.get(playerId);
  const lockedRoom = lockedCode ? rooms.get(lockedCode) : null;
  const inActiveRaid = !!(lockedRoom && lockedRoom.status === 'active' && (lockedRoom.players.has(playerId) || lockedRoom.deployedPlayerIds.includes(playerId)));

  if (p === '/api/me' && req.method === 'GET') {
    releaseOrphanedLocks(playerId);
    const profile = db.getProfile(playerId);
    let activeRoom = null;
    if (inActiveRaid) activeRoom = { code: lockedRoom.code, seed: lockedRoom.seed, mode: lockedRoom.mode };
    else if (profile.locked) activeRoom = { code: null, stale: true };
    return sendJson(res, 200, { profile, activeRoom });
  }

  if (req.method !== 'POST') return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
  if (!originAllowed(req)) return sendJson(res, 403, { error: 'BAD_ORIGIN' });

  let body;
  try { body = await readJsonBody(req); } catch (e) { return sendJson(res, e.status || 400, { error: e.message }); }

  try {
    if (p === '/api/equip' && req.method === 'POST') {
      const instanceId = typeof body.instanceId === 'string' ? body.instanceId.slice(0, 64) : '';
      const dest = String(body.dest || '');
      if (!/^[0-9a-f-]{36}$/i.test(instanceId)) return sendJson(res, 400, { error: 'BAD_ITEM' });
      if (!['locker', 'backpack', 'weapon1', 'weapon2', 'suit', 'armor'].includes(dest)) return sendJson(res, 400, { error: 'BAD_DEST' });
      db.moveItem(playerId, instanceId, dest);
      const profile = db.getProfile(playerId);
      return sendJson(res, 200, { profile });
    }

    if (p === '/api/grid/move' && req.method === 'POST') {
      const instanceId = typeof body.instanceId === 'string' ? body.instanceId.slice(0, 64) : '';
      const dest = String(body.dest || '');
      if (!/^[0-9a-f-]{36}$/i.test(instanceId)) return sendJson(res, 400, { error: 'BAD_ITEM' });
      if (!['locker', 'backpack'].includes(dest)) return sendJson(res, 400, { error: 'BAD_DEST' });
      const gx = Number(body.gx) | 0, gy = Number(body.gy) | 0, rot = body.rot ? 1 : 0;
      if (!Number.isFinite(gx) || !Number.isFinite(gy) || gx < 0 || gy < 0 || gx > 15 || gy > 15) return sendJson(res, 400, { error: 'BAD_POS' });
      db.gridMove(playerId, instanceId, dest, gx, gy, rot);
      return sendJson(res, 200, { profile: db.getProfile(playerId) });
    }

    if (p === '/api/store/buy' && req.method === 'POST') {
      const itemId = String(body.itemId || '');
      const qty = Math.max(1, Math.min(10, Number(body.qty) || 1));
      db.buyItem(playerId, itemId, qty);
      return sendJson(res, 200, { profile: db.getProfile(playerId) });
    }

    if (p === '/api/store/sell' && req.method === 'POST') {
      const instanceId = typeof body.instanceId === 'string' ? body.instanceId.slice(0, 64) : '';
      if (!/^[0-9a-f-]{36}$/i.test(instanceId)) return sendJson(res, 400, { error: 'BAD_ITEM' });
      const value = db.sellItem(playerId, instanceId);
      return sendJson(res, 200, { value, profile: db.getProfile(playerId) });
    }

    if (p === '/api/store/upgrade' && req.method === 'POST') {
      db.upgradeLocker(playerId);
      return sendJson(res, 200, { profile: db.getProfile(playerId) });
    }

    if (p === '/api/raid/deploy' && req.method === 'POST') {
      releaseOrphanedLocks(playerId);
      if (db.isLocked(playerId)) {
        const code = accountRoom.get(playerId) || null;
        const room = code ? rooms.get(code) : null;
        if (room && room.status === 'active' && (room.players.has(playerId) || room.deployedPlayerIds.includes(playerId))) {
          return sendJson(res, 409, { error: 'LOCKED_IN_RAID', roomCode: room.code });
        }
        return sendJson(res, 409, { error: 'LOCKED_IN_RAID' });
      }
      if (inActiveRaid) return sendJson(res, 409, { error: 'LOCKED_IN_RAID', roomCode: lockedRoom.code });
      const mode = body.mode === 'coop' ? 'coop' : 'solo';
      const friendlyFire = body.friendlyFire !== false;
      let code = null;

      const joinCode = typeof body.roomCode === 'string' ? body.roomCode.trim().toUpperCase() : '';
      if (joinCode) {
        if (!ROOM_CODE_RE.test(joinCode)) return sendJson(res, 400, { error: 'ROOM_NOT_FOUND' });
        const room = rooms.get(joinCode);
        if (!room || room.status !== 'active') return sendJson(res, 404, { error: 'ROOM_NOT_FOUND' });
        if (room.players.size >= C.MAX_PLAYERS) return sendJson(res, 409, { error: 'ROOM_FULL' });
        if (room.deployedPlayerIds.length >= C.MAX_PLAYERS) return sendJson(res, 409, { error: 'ROOM_FULL' });
        if (room.deployedPlayerIds.includes(playerId)) {
          code = room.code;
        } else {
          db.joinExistingRaid(playerId, room.raidId);
          room.addDeployed(playerId);
          code = room.code;
        }
        accountRoom.set(playerId, code);
        return sendJson(res, 200, { code, seed: room.seed, mode: room.mode, ws: `/ws?room=${code}` });
      }

      if (mode === 'coop' && rooms.size >= MAX_ROOMS) return sendJson(res, 503, { error: 'BUSY' });
      if (rooms.size >= MAX_ROOMS) return sendJson(res, 503, { error: 'BUSY' });
      // Purge stale completed room with same account linkage
      code = genRoomCode();
      const shipSeed = crypto.randomBytes(8).toString('hex');
      const { raidId } = db.createRaid(playerId, { mode, shipSeed, friendlyFire });
      try {
        createRoomObject({
          code, raidId, seed: shipSeed, mode, friendlyFire,
          deployedPlayerIds: [playerId],
        });
        accountRoom.set(playerId, code);
      } catch (e) {
        db.cancelRaid(raidId);
        throw e;
      }
      log('raid created', code, 'mode', mode, 'seed', shipSeed, 'player', player.auth_handle);
      return sendJson(res, 200, { code, seed: shipSeed, mode, ws: `/ws?room=${code}` });
    }

    if (p === '/api/room/info' && req.method === 'POST') {
      const code = String(body.roomCode || '').trim().toUpperCase();
      if (!ROOM_CODE_RE.test(code)) return sendJson(res, 404, { error: 'ROOM_NOT_FOUND' });
      const room = rooms.get(code);
      if (!room) return sendJson(res, 404, { error: 'ROOM_NOT_FOUND' });
      return sendJson(res, 200, { room: room.roomInfo() });
    }

    return sendJson(res, 404, { error: 'NOT_FOUND' });
  } catch (e) {
    const code = e && e.message ? e.message : 'ERROR';
    const status = ERROR_STATUS[code] || 500;
    if (status === 500) log('api error', p, e);
    return sendJson(res, status, { error: status === 500 ? 'SERVER_ERROR' : code });
  }
}

// ---------- Static files ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
};

const STATIC_ROOTS = [
  ['/shared/', SHARED_DIR],
  ['/', PUBLIC_DIR],
];

function resolveStatic(pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return null; }
  if (rel.includes('\0') || rel.includes('\\')) return null;
  if (rel === '/') rel = '/index.html';
  // Block hidden files and path traversal
  if (rel.split('/').some((seg) => seg === '..' || seg === '.' || (seg.startsWith('.') && seg !== '.'))) return null;
  let rootDir = PUBLIC_DIR;
  let local = rel;
  if (rel.startsWith('/shared/')) {
    rootDir = SHARED_DIR;
    local = rel.slice('/shared'.length);
  }
  const ext = path.extname(local).toLowerCase();
  if (!MIME[ext]) return null;
  const resolved = path.resolve(rootDir, '.' + local);
  if (!resolved.startsWith(rootDir + path.sep)) return null;
  return { resolved, ext };
}

function handleStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain' });
    return res.end('Method Not Allowed');
  }
  const file = resolveStatic(url.pathname);
  if (!file) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not Found'); }
  fs.stat(file.resolved, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not Found'); }
    const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const headers = {
      'Content-Type': MIME[file.ext],
      'Cache-Control': 'no-cache',
      'ETag': etag,
      'Content-Length': st.size,
    };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      return res.end();
    }
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(file.resolved);
    stream.on('error', () => { try { res.destroy(); } catch { /* ignore */ } });
    stream.pipe(res);
  });
}

// ---------- HTTP server ----------
const server = http.createServer((req, res) => {
  securityHeaders(req, res);
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain' }); return res.end('Bad Request');
  }
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url).catch((e) => {
      log('api unhandled', e);
      if (!res.headersSent) sendJson(res, 500, { error: 'SERVER_ERROR' });
      else try { res.end(); } catch { /* ignore */ }
    });
    return;
  }
  handleStatic(req, res, url);
});
server.requestTimeout = 15000;
server.headersTimeout = 10000;
server.keepAliveTimeout = 30000;
server.maxHeadersCount = 64;

// ---------- WebSocket ----------
const wss = new WebSocketServer({ noServer: true, maxPayload: 8192, perMessageDeflate: false });
const wsPerIp = new Map();
let wsTotal = 0;

function rejectUpgrade(socket, status, text) {
  try {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch { /* ignore */ }
  socket.destroy();
}

server.on('upgrade', (req, socket, head) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { return rejectUpgrade(socket, 400, 'Bad Request'); }
  if (url.pathname !== '/ws') return rejectUpgrade(socket, 404, 'Not Found');
  const ip = clientIp(req);
  if (!limiters.wsHandshake.allow(ip)) return rejectUpgrade(socket, 429, 'Too Many Requests');
  if (!originAllowed(req)) return rejectUpgrade(socket, 403, 'Forbidden');
  if (wsTotal >= MAX_WS_TOTAL) return rejectUpgrade(socket, 503, 'Service Unavailable');
  if ((wsPerIp.get(ip) || 0) >= MAX_WS_PER_IP) return rejectUpgrade(socket, 429, 'Too Many Requests');
  const player = sessionPlayer(req);
  if (!player) return rejectUpgrade(socket, 401, 'Unauthorized');
  const code = (url.searchParams.get('room') || '').trim().toUpperCase();
  if (!ROOM_CODE_RE.test(code)) return rejectUpgrade(socket, 404, 'Not Found');
  const room = rooms.get(code);
  if (!room || room.status !== 'active') return rejectUpgrade(socket, 404, 'Not Found');

  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req, { ip, player, code });
  });
});

wss.on('connection', (ws, req, ctx) => {
  const { ip, player, code } = ctx;
  wsTotal++;
  wsPerIp.set(ip, (wsPerIp.get(ip) || 0) + 1);
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  let msgBucket = { tokens: 120, ts: Date.now() };
  function allowMsg() {
    const now = Date.now();
    msgBucket.tokens = Math.min(120, msgBucket.tokens + ((now - msgBucket.ts) / 1000) * 60);
    msgBucket.ts = now;
    if (msgBucket.tokens < 1) return false;
    msgBucket.tokens -= 1;
    return true;
  }

  let room = null;
  let P = null;
  let cleaned = false;
  function cleanup() {
    if (cleaned) return;
    cleaned = true;
    wsTotal = Math.max(0, wsTotal - 1);
    const n = (wsPerIp.get(ip) || 1) - 1;
    if (n <= 0) wsPerIp.delete(ip); else wsPerIp.set(ip, n);
  }
  ws.on('close', () => {
    cleanup();
    if (room) room.detachSocket(P, ws);
  });
  ws.on('error', () => { try { ws.terminate(); } catch { /* ignore */ } });
  try {
    room = rooms.get(code);
    if (!room || room.status !== 'active') throw new Error('ROOM_NOT_FOUND');
    const existingCode = accountRoom.get(player.player_id);
    if (existingCode && existingCode !== code) {
      const other = rooms.get(existingCode);
      if (other && other.status === 'active' && other.players.has(player.player_id)) throw new Error('LOCKED_IN_RAID');
    }
    P = room.addPlayer(player, ws);
    accountRoom.set(player.player_id, code);
  } catch (e) {
    try { ws.send(JSON.stringify({ t: 'error', code: e.message || 'JOIN_FAILED' })); } catch { /* ignore */ }
    cleanup();
    ws.close(1008, 'join failed');
    return;
  }

  ws.on('message', (data, isBinary) => {
    if (isBinary) { try { ws.close(1003, 'binary unsupported'); } catch { /* ignore */ } return; }
    if (!allowMsg()) {
      // Too chatty: drop the message; repeated flooding is disconnected.
      ws._strikes = (ws._strikes || 0) + 1;
      if (ws._strikes > 200) { try { ws.close(1008, 'rate limit'); } catch { /* ignore */ } }
      return;
    }
    if (P.ws !== ws) return; // stale socket after reconnect replacement
    let msg;
    try { msg = JSON.parse(data.toString('utf8')); } catch { return; }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    try { room.handleMessage(P, msg); } catch (e) { log('msg error', e.message); }
  });
});

// Heartbeat to reap dead sockets
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { try { ws.terminate(); } catch { /* ignore */ } continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch { /* ignore */ }
  }
}, 30000);
heartbeat.unref();

// ---------- Startup / shutdown ----------
try {
  const recovered = db.recoverStaleRaids();
  if (recovered) log(`resolved ${recovered} stale active raid(s) as WIPED on startup`);
} catch (e) { log('recoverStaleRaids failed', e); }

server.listen(PORT, HOST, () => {
  log(`Hull Punch server listening on http://${HOST}:${PORT}`);
});

function shutdown(sig) {
  log('shutting down', sig);
  clearInterval(tickInterval);
  clearInterval(heartbeat);
  for (const room of rooms.values()) {
    if (room.status === 'active') {
      try {
        if (room.everConnected) room.endRaid('SERVER_SHUTDOWN');
        else db.cancelRaid(room.raidId);
      } catch (e) { log('shutdown room error', e.message); }
    }
  }
  for (const ws of wss.clients) { try { ws.close(1012, 'server shutdown'); } catch { /* ignore */ } }
  server.close(() => {
    try { db.db.close(); } catch { /* ignore */ }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('uncaughtException', (e) => log('uncaughtException', e));
process.on('unhandledRejection', (e) => log('unhandledRejection', e));
