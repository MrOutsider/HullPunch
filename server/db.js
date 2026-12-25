// SQLite persistence layer (node:sqlite). Single-writer, transactional.
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  CATALOG, newItem, itemWeight, sellValue, isWeapon, isSuitModule, isArmorModule, isConsumable, ammoBoxMax,
  STARTER_PACK,
} from '../shared/items.js';
import { footprint, lockerGrid, findSpot, canPlace, occupancy, cellsUsed, repack } from '../shared/grid.js';
import {
  BACKPACK_GRID_W, BACKPACK_GRID_H, BACKPACK_WEIGHT, BASE_LOCKER_SLOTS, LOCKER_SLOT_STEP,
  LOCKER_UPGRADE_COST, LOCKER_MAX_SLOTS, LOCKER_GRID_W,
} from '../shared/constants.js';

const DATA_DIR = process.env.DATA_DIR || path.resolve(process.cwd(), 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'hullpunch.db');

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS players (
  player_id TEXT PRIMARY KEY,
  auth_handle TEXT NOT NULL,
  handle_lower TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL DEFAULT '',
  credits INTEGER NOT NULL DEFAULT 150,
  locker_slots_max INTEGER NOT NULL DEFAULT ${BASE_LOCKER_SLOTS},
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  extractions INTEGER NOT NULL DEFAULT 0,
  deaths INTEGER NOT NULL DEFAULT 0,
  kills INTEGER NOT NULL DEFAULT 0,
  credits_earned INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS inventory_items (
  instance_id TEXT PRIMARY KEY,
  owner_player_id TEXT NOT NULL REFERENCES players(player_id) ON DELETE CASCADE,
  item_def_id TEXT NOT NULL,
  location TEXT NOT NULL,
  slot TEXT NOT NULL DEFAULT '',
  raid_id TEXT,
  durability REAL NOT NULL DEFAULT 100,
  ammo_count INTEGER NOT NULL DEFAULT 0,
  quantity INTEGER NOT NULL DEFAULT 1,
  acquired_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_items_owner ON inventory_items(owner_player_id);
CREATE INDEX IF NOT EXISTS idx_items_raid ON inventory_items(raid_id);
CREATE TABLE IF NOT EXISTS cd_keys (
  key_hash TEXT PRIMARY KEY,
  key_hint TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  used_at INTEGER,
  used_by TEXT
);
CREATE TABLE IF NOT EXISTS raid_sessions (
  raid_id TEXT PRIMARY KEY,
  ship_seed TEXT NOT NULL,
  mode TEXT NOT NULL,
  status TEXT NOT NULL,
  friendly_fire INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_raids_status ON raid_sessions(status);
`);

// Migration: older databases predate passphrase auth.
try {
  const cols = db.prepare('PRAGMA table_info(players)').all().map((c) => c.name);
  if (!cols.includes('pass_hash')) db.exec("ALTER TABLE players ADD COLUMN pass_hash TEXT NOT NULL DEFAULT ''");
} catch (e) { /* fresh table already has it */ }

// Migration: tetris grid inventory — items carry a grid position (gx, gy) and rotation (rot).
const invCols = db.prepare('PRAGMA table_info(inventory_items)').all().map((c) => c.name);
if (!invCols.includes('gx')) db.exec('ALTER TABLE inventory_items ADD COLUMN gx INTEGER');
if (!invCols.includes('gy')) db.exec('ALTER TABLE inventory_items ADD COLUMN gy INTEGER');
if (!invCols.includes('rot')) db.exec('ALTER TABLE inventory_items ADD COLUMN rot INTEGER NOT NULL DEFAULT 0');

// One-time repair: legacy rows without grid coordinates get deterministically repacked.
try {
  const orphans = db.prepare("SELECT owner_player_id FROM inventory_items WHERE location IN ('LOCKER','BACKPACK') AND gx IS NULL GROUP BY owner_player_id").all();
  for (const { owner_player_id: pid } of orphans) {
    const p = db.prepare('SELECT locker_slots_max FROM players WHERE player_id = ?').get(pid);
    if (!p) continue;
    const lg = lockerGrid(p.locker_slots_max);
    for (const loc of ['LOCKER', 'BACKPACK']) {
      const rows = db.prepare('SELECT * FROM inventory_items WHERE owner_player_id = ? AND location = ? AND gx IS NULL').all(pid, loc);
      if (!rows.length) continue;
      const items = rows.map((r) => ({ instance_id: r.instance_id, def_id: r.item_def_id, rot: r.rot || 0 }));
      const grid = loc === 'LOCKER' ? lg : { w: BACKPACK_GRID_W, h: BACKPACK_GRID_H };
      const plan = repack(grid.w, grid.h, items) || repack(grid.w, grid.h, items.map((i) => ({ ...i, rot: 0 }))) || [];
      const upd = db.prepare('UPDATE inventory_items SET gx = ?, gy = ?, rot = ? WHERE instance_id = ?');
      const placed = [];
      for (const pos of plan) {
        upd.run(pos.gx, pos.gy, pos.rot, pos.instance_id);
        const src = items.find((i) => i.instance_id === pos.instance_id);
        if (src) placed.push({ instance_id: pos.instance_id, def_id: src.def_id, gx: pos.gx, gy: pos.gy, rot: pos.rot });
      }
      // Anything still unplaceable (shouldn't happen): best-effort place into its own grid.
      for (const it of items) {
        if (placed.some((p) => p.instance_id === it.instance_id)) continue;
        const spot = findSpot(grid.w, grid.h, placed, it.def_id, null, it.rot || 0);
        if (spot) {
          upd.run(spot.gx, spot.gy, spot.rot, it.instance_id);
          placed.push({ instance_id: it.instance_id, def_id: it.def_id, gx: spot.gx, gy: spot.gy, rot: spot.rot });
        } else {
          upd.run(0, 0, 0, it.instance_id);
        }
      }
    }
  }
} catch (e) { console.error('[db] grid repair failed', e); }

// Migration: armor rigs moved from the old shared SUIT slot into a dedicated ARMOR slot.
try {
  const armorDefIds = Object.entries(CATALOG).filter(([, d]) => isArmorModule(d)).map(([id]) => id);
  if (armorDefIds.length) {
    const ph = armorDefIds.map(() => '?').join(',');
    db.prepare(`UPDATE inventory_items SET slot = 'armor' WHERE location = 'EQUIPPED' AND slot = 'suit' AND item_def_id IN (${ph})`).run(...armorDefIds);
  }
} catch (e) { console.error('[db] armor slot migration failed', e); }

// Migration: ammo boxes now store remaining rounds per box in ammo_count.
// Old boxes were created with ammo_count = 0 (consumed wholesale on USE); fill them.
try {
  const upd = db.prepare('UPDATE inventory_items SET ammo_count = ? WHERE item_def_id = ? AND (ammo_count IS NULL OR ammo_count <= 0)');
  for (const [id, def] of Object.entries(CATALOG)) {
    const max = ammoBoxMax(def);
    if (max > 0) upd.run(max, id);
  }
} catch (e) { console.error('[db] ammo box migration failed', e); }

const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
const q = {
  playerByHandle: db.prepare('SELECT * FROM players WHERE handle_lower = ?'),
  playerById: db.prepare('SELECT * FROM players WHERE player_id = ?'),
  insertPlayer: db.prepare(`INSERT INTO players (player_id, auth_handle, handle_lower, credits, locker_slots_max, created_at, last_seen)
    VALUES (?, ?, ?, 150, ?, ?, ?)`),
  touchPlayer: db.prepare('UPDATE players SET last_seen = ? WHERE player_id = ?'),
  insertSession: db.prepare('INSERT INTO sessions (token_hash, player_id, created_at, expires_at) VALUES (?, ?, ?, ?)'),
  getSession: db.prepare('SELECT * FROM sessions WHERE token_hash = ?'),
  deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
  purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at < ?'),
  itemsByOwner: db.prepare('SELECT * FROM inventory_items WHERE owner_player_id = ?'),
  itemsByRaid: db.prepare('SELECT * FROM inventory_items WHERE raid_id = ?'),
  insertItem: db.prepare(`INSERT INTO inventory_items
    (instance_id, owner_player_id, item_def_id, location, slot, raid_id, durability, ammo_count, quantity, acquired_at, gx, gy, rot)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  updateItemLocation: db.prepare('UPDATE inventory_items SET location = ?, slot = ? WHERE instance_id = ? AND owner_player_id = ?'),
  updateItemPos: db.prepare('UPDATE inventory_items SET gx = ?, gy = ?, rot = ? WHERE instance_id = ? AND owner_player_id = ?'),
  deleteItem: db.prepare('DELETE FROM inventory_items WHERE instance_id = ? AND owner_player_id = ?'),
  deleteRaidItems: db.prepare('DELETE FROM inventory_items WHERE raid_id = ?'),
  insertRaid: db.prepare('INSERT INTO raid_sessions (raid_id, ship_seed, mode, status, friendly_fire, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
  getRaid: db.prepare('SELECT * FROM raid_sessions WHERE raid_id = ?'),
  endRaidRow: db.prepare('UPDATE raid_sessions SET status = ?, ended_at = ? WHERE raid_id = ?'),
  activeRaids: db.prepare("SELECT * FROM raid_sessions WHERE status = 'ACTIVE'"),
  setItemRaid: db.prepare('UPDATE inventory_items SET raid_id = ? WHERE instance_id = ?'),
  updatePlayerStats: db.prepare('UPDATE players SET extractions = extractions + ?, deaths = deaths + ?, kills = kills + ?, credits_earned = credits_earned + ?, credits = credits + ? WHERE player_id = ?'),
  updateCredits: db.prepare('UPDATE players SET credits = credits + ? WHERE player_id = ?'),
  updateLockerMax: db.prepare('UPDATE players SET locker_slots_max = ? WHERE player_id = ?'),
  leaderboard: db.prepare(`SELECT auth_handle, credits, extractions, deaths, kills, credits_earned
    FROM players ORDER BY extractions DESC, credits_earned DESC, kills DESC LIMIT ?`),
  insertKey: db.prepare('INSERT INTO cd_keys (key_hash, key_hint, label, created_at) VALUES (?, ?, ?, ?)'),
  getKey: db.prepare('SELECT * FROM cd_keys WHERE key_hash = ?'),
  useKey: db.prepare('UPDATE cd_keys SET used_at = ?, used_by = ? WHERE key_hash = ?'),
  listKeys: db.prepare('SELECT key_hint, label, created_at, used_at, used_by FROM cd_keys ORDER BY created_at DESC'),
  deleteKey: db.prepare('DELETE FROM cd_keys WHERE key_hash = ?'),
};

function now() { return Date.now(); }
function hashToken(t) { return crypto.createHash('sha256').update(t).digest('hex'); }
function randomId() { return crypto.randomUUID(); }

function rowToItem(row) {
  return {
    instance_id: row.instance_id,
    def_id: row.item_def_id,
    durability: row.durability,
    ammo_count: row.ammo_count,
    quantity: row.quantity,
    location: row.location,
    slot: row.slot,
    raid_id: row.raid_id,
    gx: Number.isInteger(row.gx) ? row.gx : null,
    gy: Number.isInteger(row.gy) ? row.gy : null,
    rot: row.rot || 0,
  };
}

function insertItemRow(playerId, defId, location, slot = '', opts = {}, raidId = null, instanceId = null) {
  const def = CATALOG[defId];
  if (!def) throw new Error('unknown item');
  const id = instanceId || randomId();
  q.insertItem.run(
    id, playerId, defId, location, slot, raidId,
    opts.durability ?? 100,
    opts.ammo_count ?? (def.weapon ? def.weapon.ammoMax : ammoBoxMax(def)),
    opts.quantity ?? 1,
    now(),
    Number.isInteger(opts.gx) ? opts.gx : null,
    Number.isInteger(opts.gy) ? opts.gy : null,
    opts.rot ? 1 : 0,
  );
  return id;
}

// --- CD keys (invite codes; stored as SHA-256 hashes, plaintext shown once by CLI) ---
const CDKEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function canonicalCdKey(raw) {
  if (typeof raw !== 'string') return '';
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 40);
}
function hashCdKey(canonical) {
  return crypto.createHash('sha256').update(canonical).digest('hex');
}
function formatCdKey(canonical) {
  // Canonical: HP + 16 chars → HP-XXXX-XXXX-XXXX-XXXX
  const body = canonical.startsWith('HP') ? canonical.slice(2) : canonical;
  const groups = body.match(/.{1,4}/g) || [];
  return 'HP-' + groups.join('-');
}

export function generateCdKeys(count = 1, label = '') {
  count = Math.max(1, Math.min(500, count | 0));
  const lbl = String(label || '').slice(0, 48);
  const out = [];
  const ts = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    for (let i = 0; i < count; i++) {
      let raw;
      for (;;) {
        const bytes = crypto.randomBytes(16);
        raw = 'HP';
        for (let k = 0; k < 16; k++) raw += CDKEY_ALPHABET[bytes[k] % CDKEY_ALPHABET.length];
        if (!q.getKey.get(hashCdKey(raw))) break;
      }
      q.insertKey.run(hashCdKey(raw), raw.slice(-4), lbl, ts);
      out.push(formatCdKey(raw));
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return out;
}

export function listCdKeys() {
  return q.listKeys.all().map((r) => ({
    hint: r.key_hint, label: r.label, createdAt: r.created_at, usedAt: r.used_at, usedBy: r.used_by,
  }));
}

export function revokeCdKey(raw) {
  const canonical = canonicalCdKey(raw);
  if (!canonical) throw new Error('BAD_CDKEY');
  const h = hashCdKey(canonical);
  const row = q.getKey.get(h);
  if (!row) throw new Error('KEY_NOT_FOUND');
  if (row.used_at) throw new Error('KEY_ALREADY_USED');
  q.deleteKey.run(h);
}

// --- Accounts & sessions ---
function hashPassphrase(pass) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pass, salt, 32, { N: 16384, r: 8, p: 1 });
  return salt.toString('hex') + ':' + hash.toString('hex');
}
function verifyPassphrase(pass, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [saltHex, hashHex] = stored.split(':');
  try {
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(pass, salt, expected.length, { N: 16384, r: 8, p: 1 });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch { return false; }
}

export function loginOrRegister(handle, passphrase, cdKey) {
  if (typeof passphrase !== 'string' || passphrase.length < 4 || passphrase.length > 128) {
    throw new Error('BAD_PASSPHRASE');
  }
  const lower = handle.toLowerCase();
  let row = q.playerByHandle.get(lower);
  const ts = now();
  if (row) {
    if (!row.pass_hash) {
      // Legacy account created before passphrase auth: bind passphrase on first login.
      db.prepare('UPDATE players SET pass_hash = ? WHERE player_id = ?').run(hashPassphrase(passphrase), row.player_id);
    } else if (!verifyPassphrase(passphrase, row.pass_hash)) {
      throw new Error('BAD_CREDENTIALS');
    }
    if (row.auth_handle !== handle) {
      // Callsign lookup is case-insensitive, but the displayed callsign follows
      // the exact casing the player just typed at login.
      db.prepare('UPDATE players SET auth_handle = ?, last_seen = ? WHERE player_id = ?').run(handle, ts, row.player_id);
      row = q.playerById.get(row.player_id);
    } else {
      q.touchPlayer.run(ts, row.player_id);
    }
  } else {
    // New callsigns are invite-only: must redeem an unused CD key atomically.
    const canonical = canonicalCdKey(cdKey);
    if (!canonical) throw new Error('BAD_CDKEY');
    const keyHash = hashCdKey(canonical);
    const keyRow = q.getKey.get(keyHash);
    if (!keyRow || keyRow.used_at) throw new Error('BAD_CDKEY');
    const id = randomId();
    db.exec('BEGIN IMMEDIATE');
    try {
      const fresh = q.getKey.get(keyHash);
      if (!fresh || fresh.used_at) throw new Error('BAD_CDKEY');
      if (q.playerByHandle.get(lower)) throw new Error('ACCOUNT_EXISTS');
      db.prepare('INSERT INTO players (player_id, auth_handle, handle_lower, pass_hash, credits, locker_slots_max, created_at, last_seen) VALUES (?, ?, ?, ?, 150, ?, ?, ?)')
        .run(id, handle, lower, hashPassphrase(passphrase), BASE_LOCKER_SLOTS, ts, ts);
      q.useKey.run(ts, id, keyHash);
      // New marine: issue and auto-equip the starter pack (grid-placed into the backpack).
      const weaponDef = CATALOG[STARTER_PACK[0].defId];
      insertItemRow(id, weaponDef.id, 'EQUIPPED', 'w1', { durability: 100, ammo_count: weaponDef.weapon.ammoMax });
      const flashDef = CATALOG[STARTER_PACK[1].defId];
      insertItemRow(id, flashDef.id, 'EQUIPPED', 'suit', { durability: 100 });
      const bpPool = [];
      for (const st of STARTER_PACK) {
        if (st.defId === weaponDef.id || st.defId === flashDef.id) continue;
        for (let i = 0; i < (st.quantity || 1); i++) {
          const spot = spotIn(BP_GRID, bpPool, st.defId);
          insertItemRow(id, st.defId, 'BACKPACK', '', {
            durability: 100, quantity: 1,
            gx: spot ? spot.gx : 0, gy: spot ? spot.gy : 0, rot: spot ? spot.rot : 0,
          });
          if (spot) bpPool.push({ instance_id: `tmp${bpPool.length}`, def_id: st.defId, gx: spot.gx, gy: spot.gy, rot: spot.rot });
        }
      }
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw e;
    }
    row = q.playerById.get(id);
  }
  const token = crypto.randomBytes(32).toString('hex');
  q.insertSession.run(hashToken(token), row.player_id, ts, ts + SESSION_TTL_MS);
  q.purgeSessions.run(ts);
  return { token, player: row };
}

export function authToken(token) {
  if (!token || typeof token !== 'string' || token.length > 200) return null;
  const s = q.getSession.get(hashToken(token));
  if (!s) return null;
  if (s.expires_at < now()) { q.deleteSession.run(s.token_hash); return null; }
  const p = q.playerById.get(s.player_id);
  if (!p) return null;
  q.touchPlayer.run(now(), p.player_id);
  return p;
}

export function logoutToken(token) {
  if (!token) return;
  q.deleteSession.run(hashToken(token));
}

// --- Admin account management (CLI) ---
function normalizeHandle(handle) {
  return String(handle || '').trim().toLowerCase();
}

export function resetPassphrase(handle, newPassphrase) {
  if (typeof newPassphrase !== 'string' || newPassphrase.length < 4 || newPassphrase.length > 128) {
    throw new Error('BAD_PASSPHRASE');
  }
  const lower = normalizeHandle(handle);
  const row = lower ? q.playerByHandle.get(lower) : null;
  if (!row) throw new Error('USER_NOT_FOUND');
  const ts = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE players SET pass_hash = ?, last_seen = ? WHERE player_id = ?')
      .run(hashPassphrase(newPassphrase), ts, row.player_id);
    const res = db.prepare('DELETE FROM sessions WHERE player_id = ?').run(row.player_id);
    db.exec('COMMIT');
    return {
      playerId: row.player_id,
      handle: row.auth_handle,
      sessionsRevoked: Number(res.changes || 0),
    };
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  }
}

export function deleteUser(handle, { force = false } = {}) {
  const lower = normalizeHandle(handle);
  const row = lower ? q.playerByHandle.get(lower) : null;
  if (!row) throw new Error('USER_NOT_FOUND');
  const items = db.prepare('SELECT instance_id, raid_id FROM inventory_items WHERE owner_player_id = ?').all(row.player_id);
  const raidIds = [...new Set(items.map((i) => i.raid_id).filter(Boolean))];
  if (raidIds.length && !force) {
    const err = new Error('USER_IN_RAID');
    err.raidIds = raidIds;
    throw err;
  }
  const sessionCount = Number(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE player_id = ?').get(row.player_id)?.n || 0);
  db.exec('BEGIN IMMEDIATE');
  try {
    // Explicit deletes in addition to ON DELETE CASCADE (covers legacy DBs/foreign_keys off).
    db.prepare('DELETE FROM sessions WHERE player_id = ?').run(row.player_id);
    db.prepare('DELETE FROM inventory_items WHERE owner_player_id = ?').run(row.player_id);
    db.prepare('DELETE FROM players WHERE player_id = ?').run(row.player_id);
    let raidsCancelled = 0;
    for (const raidId of raidIds) {
      const left = Number(db.prepare('SELECT COUNT(*) AS n FROM inventory_items WHERE raid_id = ?').get(raidId)?.n || 0);
      if (!left) {
        const res = db.prepare("UPDATE raid_sessions SET status = 'CANCELLED', ended_at = ? WHERE raid_id = ? AND status = 'ACTIVE'")
          .run(now(), raidId);
        raidsCancelled += Number(res.changes || 0);
      }
    }
    db.exec('COMMIT');
    return {
      playerId: row.player_id,
      handle: row.auth_handle,
      itemsDeleted: items.length,
      sessionsDeleted: sessionCount,
      raidsCancelled,
    };
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  }
}

export function listUsers() {
  const rows = db.prepare(`SELECT p.player_id, p.auth_handle, p.credits, p.extractions, p.deaths, p.kills,
      p.locker_slots_max, p.created_at, p.last_seen,
      EXISTS(SELECT 1 FROM inventory_items i WHERE i.owner_player_id = p.player_id AND i.raid_id IS NOT NULL) AS in_raid
    FROM players p ORDER BY p.created_at ASC, p.auth_handle ASC`).all();
  return rows.map((r) => ({
    playerId: r.player_id,
    handle: r.auth_handle,
    credits: r.credits,
    extractions: r.extractions,
    deaths: r.deaths,
    kills: r.kills,
    lockerSlotsMax: r.locker_slots_max,
    createdAt: r.created_at,
    lastSeen: r.last_seen,
    inRaid: !!r.in_raid,
  }));
}

// --- Inventory helpers ---
function listItems(playerId) {
  return q.itemsByOwner.all(playerId).map(rowToItem);
}

function lockerDimsFor(playerId) {
  const p = q.playerById.get(playerId);
  return lockerGrid(p ? p.locker_slots_max : BASE_LOCKER_SLOTS);
}
const BP_GRID = { w: BACKPACK_GRID_W, h: BACKPACK_GRID_H };

function lockerUsed(items) {
  let s = 0;
  for (const it of items) if (it.location === 'LOCKER' && !it.raid_id) { const f = footprint(it.def_id, it.rot); s += f.w * f.h; }
  return s;
}
function backpackUsed(items) {
  let cells = 0, weight = 0;
  for (const it of items) {
    if (it.location === 'BACKPACK' && !it.raid_id) { const f = footprint(it.def_id, it.rot); cells += f.w * f.h; weight += itemWeight(it); }
  }
  return { cells, weight };
}

// Place an item into a grid of already-placed items; returns {gx, gy, rot} or null.
function spotIn(grid, placed, defId, ignoreId = null, preferRot = 0) {
  return findSpot(grid.w, grid.h, placed, defId, ignoreId, preferRot);
}

export function isLocked(playerId) {
  const row = db.prepare("SELECT 1 AS x FROM inventory_items WHERE owner_player_id = ? AND raid_id IS NOT NULL LIMIT 1").get(playerId);
  return !!row;
}

export function getProfile(playerId) {
  const p = q.playerById.get(playerId);
  if (!p) return null;
  const items = listItems(playerId).filter((it) => !it.raid_id);
  const locked = isLocked(playerId);
  const equipped = { w1: null, w2: null, suit: null, armor: null };
  const locker = [];
  const backpack = [];
  for (const it of items) {
    const def = CATALOG[it.def_id];
    if (!def) continue;
    if (it.location === 'EQUIPPED') {
      if (it.slot === 'w1' || it.slot === 'w2' || it.slot === 'suit' || it.slot === 'armor') equipped[it.slot] = it;
    } else if (it.location === 'LOCKER') locker.push(it);
    else if (it.location === 'BACKPACK') backpack.push(it);
  }
  const bp = backpackUsed(items);
  const lg = lockerGrid(p.locker_slots_max);
  return {
    locked,
    player: {
      id: p.player_id, handle: p.auth_handle, credits: p.credits,
      lockerSlotsMax: p.locker_slots_max, extractions: p.extractions,
      deaths: p.deaths, kills: p.kills, creditsEarned: p.credits_earned,
    },
    locker, equipped, backpack,
    lockerGrid: lg,
    backpackGrid: { w: BACKPACK_GRID_W, h: BACKPACK_GRID_H },
    lockerUsed: lockerUsed(items),
    backpackCells: bp.cells,
    backpackWeight: Math.round(bp.weight * 10) / 10,
  };
}

function assertUnlocked(playerId) {
  if (isLocked(playerId)) throw new Error('LOCKED_IN_RAID');
}

function findOwnedItem(playerId, instanceId) {
  const row = db.prepare('SELECT * FROM inventory_items WHERE instance_id = ? AND owner_player_id = ?').get(instanceId, playerId);
  return row ? rowToItem(row) : null;
}

// Move an item between LOCKER / EQUIPPED / BACKPACK in the base hub.
export function moveItem(playerId, instanceId, dest) {
  assertUnlocked(playerId);
  const item = findOwnedItem(playerId, instanceId);
  if (!item || item.raid_id) throw new Error('NOT_FOUND');
  const def = CATALOG[item.def_id];
  if (!def) throw new Error('BAD_ITEM');
  const items = listItems(playerId).filter((it) => !it.raid_id);
  const profile = q.playerById.get(playerId);
  const lg = lockerGrid(profile.locker_slots_max);
  const lockerItems = items.filter((it) => it.location === 'LOCKER');
  const bpItems = items.filter((it) => it.location === 'BACKPACK');
  const bp = backpackUsed(items);
  const freeBpWeight = bp.weight - (item.location === 'BACKPACK' ? itemWeight(item) : 0);

  const setDest = (location, slot, pos = null) => {
    q.updateItemLocation.run(location, slot, instanceId, playerId);
    q.updateItemPos.run(
      pos ? pos.gx : null, pos ? pos.gy : null, pos ? pos.rot : 0,
      instanceId, playerId,
    );
  };

  if (dest === 'locker') {
    if (item.location === 'LOCKER') return; // no-op
    if (lockerUsed(items) + footprint(item.def_id, item.rot).w * footprint(item.def_id, item.rot).h > profile.locker_slots_max) throw new Error('LOCKER_FULL');
    const spot = spotIn(lg, lockerItems, item.def_id, instanceId, item.rot);
    if (!spot) throw new Error('LOCKER_FULL');
    setDest('LOCKER', '', spot);
    return;
  }
  if (dest === 'backpack') {
    if (item.location === 'BACKPACK') return; // no-op
    if (freeBpWeight + itemWeight(item) > BACKPACK_WEIGHT + 1e-6) throw new Error('BACKPACK_FULL');
    const spot = spotIn(BP_GRID, bpItems, item.def_id, instanceId, item.rot);
    if (!spot) throw new Error('BACKPACK_FULL');
    setDest('BACKPACK', '', spot);
    return;
  }
  if (dest === 'weapon1' || dest === 'weapon2' || dest === 'suit' || dest === 'armor') {
    const slot = dest === 'weapon1' ? 'w1' : dest === 'weapon2' ? 'w2' : dest === 'suit' ? 'suit' : 'armor';
    if (dest === 'suit') {
      if (!isSuitModule(def)) throw new Error('WRONG_SLOT');
    } else if (dest === 'armor') {
      if (!isArmorModule(def)) throw new Error('WRONG_SLOT');
    } else {
      if (!isWeapon(def)) throw new Error('WRONG_SLOT');
    }
    // Swap the current occupant out to the item's source location (or the locker).
    const occupant = items.find((it) => it.location === 'EQUIPPED' && it.slot === slot);
    if (occupant && occupant.instance_id !== instanceId) {
      if (item.location === 'EQUIPPED') {
        // Swapping equipped items is only valid between compatible weapon slots.
        if (slot !== 'w1' && slot !== 'w2') throw new Error('WRONG_SLOT');
        q.updateItemLocation.run('EQUIPPED', item.slot, occupant.instance_id, playerId);
      } else {
        const of = footprint(occupant.def_id, occupant.rot);
        let placed = false;
        if (item.location === 'BACKPACK') {
          // The item leaves the backpack, freeing its cells and weight.
          const remainingBp = bpItems.filter((it) => it.instance_id !== item.instance_id);
          const remainingWeight = bp.weight - itemWeight(item);
          if (remainingWeight + itemWeight(occupant) <= BACKPACK_WEIGHT + 1e-6) {
            const spot = spotIn(BP_GRID, remainingBp, occupant.def_id, null, occupant.rot);
            if (spot) {
              q.updateItemLocation.run('BACKPACK', '', occupant.instance_id, playerId);
              q.updateItemPos.run(spot.gx, spot.gy, spot.rot, occupant.instance_id, playerId);
              placed = true;
            }
          }
        }
        if (!placed) {
          // Fall back to the locker; account for cells freed by a locker-sourced item.
          const remainingLocker = lockerItems.filter((it) => it.instance_id !== item.instance_id);
          const freedCells = item.location === 'LOCKER'
            ? (() => { const f = footprint(item.def_id, item.rot); return f.w * f.h; })() : 0;
          const lockerBase = lockerUsed(items) - freedCells;
          if (lockerBase + of.w * of.h > profile.locker_slots_max) throw new Error('LOCKER_FULL');
          const lspot = spotIn(lg, remainingLocker, occupant.def_id, null, occupant.rot);
          if (!lspot) throw new Error('LOCKER_FULL');
          q.updateItemLocation.run('LOCKER', '', occupant.instance_id, playerId);
          q.updateItemPos.run(lspot.gx, lspot.gy, lspot.rot, occupant.instance_id, playerId);
        }
      }
    }
    setDest('EQUIPPED', slot);
    return;
  }
  throw new Error('BAD_DEST');
}

// Tetris grid move: place an item at an exact cell position with rotation (server-authoritative).
export function gridMove(playerId, instanceId, dest, gx, gy, rot) {
  assertUnlocked(playerId);
  const item = findOwnedItem(playerId, instanceId);
  if (!item || item.raid_id) throw new Error('NOT_FOUND');
  const def = CATALOG[item.def_id];
  if (!def) throw new Error('BAD_ITEM');
  if (!['locker', 'backpack'].includes(dest)) throw new Error('BAD_DEST');
  const items = listItems(playerId).filter((it) => !it.raid_id);
  const profile = q.playerById.get(playerId);
  let grid, pool;
  if (dest === 'locker') {
    grid = lockerGrid(profile.locker_slots_max);
    pool = items.filter((it) => it.location === 'LOCKER');
  } else {
    grid = { w: BACKPACK_GRID_W, h: BACKPACK_GRID_H };
    pool = items.filter((it) => it.location === 'BACKPACK');
    const bp = backpackUsed(items);
    const freeWeight = bp.weight - (item.location === 'BACKPACK' ? itemWeight(item) : 0);
    if (freeWeight + itemWeight(item) > BACKPACK_WEIGHT + 1e-6) throw new Error('BACKPACK_FULL');
  }
  const f = footprint(item.def_id, rot);
  const occ = occupancy(grid.w, grid.h, pool, instanceId);
  if (!canPlace(grid.w, grid.h, occ, gx | 0, gy | 0, f.w, f.h)) throw new Error('NO_SPACE');
  q.updateItemLocation.run(dest === 'locker' ? 'LOCKER' : 'BACKPACK', '', instanceId, playerId);
  q.updateItemPos.run(gx | 0, gy | 0, rot ? 1 : 0, instanceId, playerId);
}

// --- Store ---
export function buyItem(playerId, defId, qty = 1) {
  assertUnlocked(playerId);
  const def = CATALOG[defId];
  if (!def || !def.price || def.price <= 0) throw new Error('NOT_FOR_SALE');
  qty = Math.max(1, Math.min(10, qty | 0));
  const p = q.playerById.get(playerId);
  const total = def.price * qty;
  if (p.credits < total) throw new Error('NO_CREDITS');
  const items = listItems(playerId).filter((it) => !it.raid_id);
  const lg = lockerGrid(p.locker_slots_max);
  // Simulate placement of every purchase before charging.
  const placed = items.filter((it) => it.location === 'LOCKER').map((it) => ({ ...it }));
  for (let i = 0; i < qty; i++) {
    const spot = spotIn(lg, placed, defId);
    if (!spot) throw new Error('LOCKER_FULL');
    placed.push({ instance_id: `tmp${i}`, def_id: defId, gx: spot.gx, gy: spot.gy, rot: spot.rot });
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    q.updateCredits.run(-total, playerId);
    for (let i = 0; i < qty; i++) {
      const spot = placed[placed.length - qty + i];
      insertItemRow(playerId, defId, 'LOCKER', '', { durability: 100, gx: spot.gx, gy: spot.gy, rot: spot.rot });
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export function sellItem(playerId, instanceId) {
  assertUnlocked(playerId);
  const item = findOwnedItem(playerId, instanceId);
  if (!item || item.raid_id || item.location !== 'LOCKER') throw new Error('NOT_SELLABLE');
  const value = sellValue(item);
  db.exec('BEGIN IMMEDIATE');
  try {
    q.deleteItem.run(instanceId, playerId);
    q.updateCredits.run(value, playerId);
    q.updatePlayerStats.run(0, 0, 0, value, 0, playerId);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return value;
}

export function upgradeLocker(playerId) {
  assertUnlocked(playerId);
  const p = q.playerById.get(playerId);
  if (p.locker_slots_max >= LOCKER_MAX_SLOTS) throw new Error('MAX_UPGRADE');
  if (p.credits < LOCKER_UPGRADE_COST) throw new Error('NO_CREDITS');
  db.exec('BEGIN IMMEDIATE');
  try {
    q.updateCredits.run(-LOCKER_UPGRADE_COST, playerId);
    q.updateLockerMax.run(Math.min(LOCKER_MAX_SLOTS, p.locker_slots_max + LOCKER_SLOT_STEP), playerId);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// --- Raid lifecycle ---
export function createRaid(playerId, { mode, shipSeed, friendlyFire = true }) {
  assertUnlocked(playerId);
  const items = listItems(playerId).filter((it) => !it.raid_id);
  const weapons = items.filter((it) => it.location === 'EQUIPPED' && (it.slot === 'w1' || it.slot === 'w2'));
  if (!weapons.length) throw new Error('NO_WEAPON');
  const raidId = randomId();
  db.exec('BEGIN IMMEDIATE');
  try {
    q.insertRaid.run(raidId, shipSeed, mode, 'ACTIVE', friendlyFire ? 1 : 0, now());
    for (const it of items) {
      if (it.location === 'EQUIPPED' || it.location === 'BACKPACK') {
        q.setItemRaid.run(raidId, it.instance_id);
      }
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { raidId };
}

export function getRaid(raidId) { return q.getRaid.get(raidId); }

export function joinExistingRaid(playerId, raidId) {
  assertUnlocked(playerId);
  const raid = q.getRaid.get(raidId);
  if (!raid || raid.status !== 'ACTIVE') throw new Error('NO_RAID');
  const items = listItems(playerId).filter((it) => !it.raid_id);
  const weapons = items.filter((it) => it.location === 'EQUIPPED' && (it.slot === 'w1' || it.slot === 'w2'));
  if (!weapons.length) throw new Error('NO_WEAPON');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const it of items) {
      if (it.location === 'EQUIPPED' || it.location === 'BACKPACK') q.setItemRaid.run(raidId, it.instance_id);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export function cancelRaid(raidId) {
  // Undo deployment for a room that never started (no socket ever connected).
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of q.itemsByRaid.all(raidId)) q.setItemRaid.run(null, row.instance_id);
    q.endRaidRow.run('CANCELLED', now(), raidId);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export function getRaidItemsForPlayer(playerId, raidId) {
  return q.itemsByOwner.all(playerId).map(rowToItem).filter((it) => it.raid_id === raidId);
}

export function getPlayerLockedRaidIds(playerId) {
  return db.prepare('SELECT DISTINCT raid_id FROM inventory_items WHERE owner_player_id = ? AND raid_id IS NOT NULL').all(playerId).map((r) => r.raid_id);
}

export function unlockPlayerFromRaid(playerId, raidId) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE inventory_items SET raid_id = NULL WHERE owner_player_id = ? AND raid_id = ?').run(playerId, raidId);
    const left = db.prepare('SELECT 1 AS x FROM inventory_items WHERE raid_id = ? LIMIT 1').get(raidId);
    if (!left) {
      const raid = q.getRaid.get(raidId);
      if (raid && raid.status === 'ACTIVE') q.endRaidRow.run('CANCELLED', now(), raidId);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export function undoRaidForPlayer(playerId, raidId) {
  // Used when joining a room fails after deployment lock: return items to base.
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of q.itemsByRaid.all(raidId)) {
      if (row.owner_player_id === playerId) q.setItemRaid.run(null, row.instance_id);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

/**
 * Atomic raid resolution.
 * results: [{ playerId, extracted, items: [{instance_id, def_id, durability, ammo_count, quantity}], kills, creditsNote }]
 * Returns { perPlayer: { playerId: {...summary} }, starterIssued: [playerId] }
 */
export function resolveRaid(raidId, results) {
  const raid = q.getRaid.get(raidId);
  if (!raid) throw new Error('NO_RAID');
  const ts = now();
  const anyExtracted = results.some((r) => r.extracted);
  const perPlayer = {};
  const starterIssued = [];

  db.exec('BEGIN IMMEDIATE');
  try {
    // Every item that was deployed in this raid is removed; surviving loot is reinserted below.
    q.deleteRaidItems.run(raidId);
    for (const res of results) {
      const p = q.playerById.get(res.playerId);
      if (!p) continue;
      const summary = {
        extracted: !!res.extracted,
        credited: 0,
        itemsReturned: [],
        itemsSold: [],
        credits: 0,
        kills: res.kills || 0,
        reason: res.reason || (res.extracted ? 'EXTRACTED' : 'KIA'),
      };
      if (res.extracted) {
        const lockerItems = q.itemsByOwner.all(res.playerId).map(rowToItem)
          .filter((x) => x.location === 'LOCKER' && !x.raid_id);
        for (const it of res.items || []) {
          const def = CATALOG[it.def_id];
          if (!def) continue;
          const spot = spotIn(lockerGrid(p.locker_slots_max), lockerItems, it.def_id);
          if (spot) {
            insertItemRow(res.playerId, it.def_id, 'LOCKER', '', {
              durability: it.durability, ammo_count: it.ammo_count, quantity: it.quantity ?? 1,
              gx: spot.gx, gy: spot.gy, rot: spot.rot,
            }, null, it.instance_id);
            lockerItems.push({ instance_id: it.instance_id, def_id: it.def_id, gx: spot.gx, gy: spot.gy, rot: spot.rot });
            summary.itemsReturned.push({ def_id: it.def_id, name: def.name, durability: it.durability, ammo_count: it.ammo_count });
          } else {
            // Locker overflow: auto-sell to Quartermaster at condition price
            const value = sellValue(it);
            summary.itemsSold.push({ def_id: it.def_id, name: def.name, value });
            summary.credited += value;
          }
        }
      }
      const creditsAdded = summary.credited;
      q.updatePlayerStats.run(
        res.extracted ? 1 : 0,
        res.extracted ? 0 : 1,
        res.kills || 0,
        creditsAdded,
        creditsAdded,
        res.playerId,
      );
      const p2 = q.playerById.get(res.playerId);
      summary.credits = p2.credits;
      perPlayer[res.playerId] = summary;
    }
    q.endRaidRow.run(anyExtracted ? 'EXTRACTED' : 'WIPED', ts, raidId);

    // Anti-softlock: issue starter packs to broke/dead marines with no weapon.
    for (const res of results) {
      if (res.extracted) continue;
      if (!hasAnyWeapon(res.playerId)) {
        grantStarterPack(res.playerId);
        starterIssued.push(res.playerId);
        if (perPlayer[res.playerId]) perPlayer[res.playerId].starterPack = true;
      }
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { perPlayer, starterIssued };
}

function hasAnyWeapon(playerId) {
  const rows = q.itemsByOwner.all(playerId);
  for (const r of rows) {
    const def = CATALOG[r.item_def_id];
    if (def && def.category === 'WEAPON') return true;
  }
  return false;
}

export function grantStarterPack(playerId) {
  const p = q.playerById.get(playerId);
  if (!p) return false;
  const items = q.itemsByOwner.all(playerId).map(rowToItem).filter((it) => !it.raid_id);
  const equipped = { w1: null, w2: null, suit: null, armor: null };
  let bpWeight = 0;
  const bpPool = [], lockerPool = [];
  for (const it of items) {
    if (it.location === 'EQUIPPED') equipped[it.slot] = it;
    else if (it.location === 'BACKPACK') { bpWeight += itemWeight(it); bpPool.push(it); }
    else if (it.location === 'LOCKER') lockerPool.push(it);
  }
  const lg = lockerGrid(p.locker_slots_max);
  for (const s of STARTER_PACK) {
    const def = CATALOG[s.defId];
    if (!def) continue;
    for (let i = 0; i < (s.quantity || 1); i++) {
      const opts = { durability: 100 };
      if (def.weapon) opts.ammo_count = def.weapon.ammoMax;
      if (isWeapon(def) && !equipped.w1) {
        insertItemRow(playerId, s.defId, 'EQUIPPED', 'w1', opts);
        equipped.w1 = true;
        continue;
      } else if (isArmorModule(def) && !equipped.armor) {
        insertItemRow(playerId, s.defId, 'EQUIPPED', 'armor', opts);
        equipped.armor = true;
        continue;
      } else if (isSuitModule(def) && !equipped.suit) {
        insertItemRow(playerId, s.defId, 'EQUIPPED', 'suit', opts);
        equipped.suit = true;
        continue;
      } else if (!isWeapon(def) && !isSuitModule(def) && !isArmorModule(def) && bpWeight + def.weight <= BACKPACK_WEIGHT) {
        const spot = spotIn(BP_GRID, bpPool, s.defId);
        if (spot) {
          insertItemRow(playerId, s.defId, 'BACKPACK', '', { ...opts, gx: spot.gx, gy: spot.gy, rot: spot.rot });
          bpPool.push({ instance_id: 'tmp', def_id: s.defId, gx: spot.gx, gy: spot.gy, rot: spot.rot });
          bpWeight += def.weight;
          continue;
        }
        // fall through to locker / credits
      }
      {
        const spot = spotIn(lg, lockerPool, s.defId);
        if (spot) {
          insertItemRow(playerId, s.defId, 'LOCKER', '', { ...opts, gx: spot.gx, gy: spot.gy, rot: spot.rot });
          lockerPool.push({ instance_id: 'tmp', def_id: s.defId, gx: spot.gx, gy: spot.gy, rot: spot.rot });
        } else {
        // Absolute fallback: grant credits so the run isn't soft-locked.
        q.updateCredits.run(def.price || def.value || 25, playerId);
        }
      }
    }
  }
  return true;
}

// Startup recovery: active raids from a crashed/restarted process are hardcore wipes.
export function recoverStaleRaids() {
  const active = q.activeRaids.all();
  let count = 0;
  for (const raid of active) {
    const items = q.itemsByRaid.all(raid.raid_id);
    const players = new Set(items.map((i) => i.owner_player_id));
    db.exec('BEGIN IMMEDIATE');
    try {
      q.deleteRaidItems.run(raid.raid_id);
      q.endRaidRow.run('WIPED', now(), raid.raid_id);
      for (const pid of players) {
        q.updatePlayerStats.run(0, 1, 0, 0, 0, pid);
        if (!hasAnyWeapon(pid)) grantStarterPack(pid);
      }
      db.exec('COMMIT');
      count++;
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  return count;
}

export function getLeaderboard(limit = 20) {
  return q.leaderboard.all(Math.max(1, Math.min(50, limit))).map((r) => ({
    handle: r.auth_handle, credits: r.credits, extractions: r.extractions,
    deaths: r.deaths, kills: r.kills, creditsEarned: r.credits_earned,
  }));
}

export function playerBySessionRow(row) { return row; }
