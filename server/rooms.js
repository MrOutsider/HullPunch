// Authoritative room simulation for Hull Punch.
import crypto from 'node:crypto';
import { generateShip, cellToWorld, DIRS } from '../shared/mapgen.js';
import {
  makeCollider, stepPlayerMovement, raycastGrid, hasLOS, rayCylinder, rayCylinder3D, moveCollide,
} from '../shared/physics.js';
import { RNG } from '../shared/rng.js';
import {
  CATALOG, publicItem, itemWeight, sellValue, isWeapon, isAmmo, isConsumable, isSuitModule, isArmorModule,
  ammoBoxMax, findAmmoBoxIndex,
} from '../shared/items.js';
import { footprint, findSpot, canPlace, occupancy } from '../shared/grid.js';
import * as C from '../shared/constants.js';
import * as db from './db.js';

const ENEMY_KEYS = C.ENEMY_KEYS;
const WALL_OFFSET = 1.35;

function dist2(ax, az, bx, bz) { const dx = ax - bx, dz = az - bz; return dx * dx + dz * dz; }
function dist(ax, az, bx, bz) { return Math.sqrt(dist2(ax, az, bx, bz)); }
function r2(v) { return Math.round(v * 100) / 100; }
function r3(v) { return Math.round(v * 1000) / 1000; }
function wallWorld(x, y, wallDir, offset = WALL_OFFSET) {
  const c = cellToWorld(x, y);
  const d = DIRS.find((k) => k.key === wallDir) || { dx: 0, dy: 0 };
  return { wx: c.x + d.dx * offset, wz: c.z + d.dy * offset };
}

// Flashlights are suit modules with durability like weapons. A marine only
// projects a beam while a working flashlight rig is in the suit slot.
function flashlightItem(P) {
  if (!P || !P.suit) return null;
  const def = CATALOG[P.suit.def_id];
  return def && def.suit && def.suit.kind === 'flashlight' ? P.suit : null;
}
function flashlightUsable(P) {
  const it = flashlightItem(P);
  return !!it && Number(it.durability ?? 100) > 0;
}

function makeLootItem(defId, opts = {}) {
  const def = CATALOG[defId];
  return {
    instance_id: crypto.randomUUID(),
    def_id: defId,
    durability: opts.durability ?? 100,
    ammo_count: def.weapon ? (opts.ammo_count ?? def.weapon.ammoMax) : ammoBoxMax(def),
    quantity: 1,
  };
}

const SALVAGE_IDS = ['id_tag', 'alien_tissue', 'datacore', 'black_box'];
const WEAPON_IDS = ['pulse_sidearm', 'light_carbine', 'scatter_blaster', 'rail_rifle'];

// Room purpose drives what appears inside its containers. Derived from the
// generator's room labels so the same seed always yields the same loot.
function roomTheme(label) {
  const l = String(label || '').toUpperCase();
  if (/MED|LAB|MORGUE|PHARM|CRYO|WARD|CLINIC/.test(l)) return 'med';
  if (/ARMORY|SECURITY|WEAPON/.test(l)) return 'armory';
  if (/ENGINE|PUMP|GENERATOR|WORKSHOP|REACTOR|COOLANT|MACHINE|SPARES/.test(l)) return 'eng';
  if (/CARGO|STORAGE|FREIGHT|LOADING|HOLD|BAY/.test(l)) return 'cargo';
  if (/COMMS|COMMAND|BRIDGE|BRIEF|CONTROL|CONTAIN/.test(l)) return 'cmd';
  if (/BUNK|CREW|BARRACK|QUARTER/.test(l)) return 'crew';
  return 'generic';
}

// Roll a deterministic loot list for a container. `ctx` carries the room
// theme and sector tier so deeper / specialised rooms contain better loot.
function rollLoot(rng, type, ctx = {}) {
  const items = [];
  const sector = Math.max(0, Math.min(5, ctx.sector ?? 0));
  const tier = sector / 5;
  const theme = roomTheme(ctx.label || '');
  const themeIsArmory = ctx.kind === 'side' && theme === 'armory' && ctx.label && /ARMORY|SECURITY/.test(String(ctx.label).toUpperCase());

  const salvageTable = () => {
    let entries = [['id_tag', 35], ['alien_tissue', 32], ['datacore', 22], ['black_box', 11]];
    const boost = { med: { alien_tissue: 24, id_tag: 6, datacore: -4, black_box: -4 },
      cmd: { datacore: 20, black_box: 12, id_tag: -12, alien_tissue: -10 },
      eng: { datacore: 8, black_box: 5, id_tag: -4 },
      cargo: { id_tag: 10, alien_tissue: -4 },
      crew: { id_tag: 20, black_box: -6 },
      armory: { datacore: -4 } };
    const tb = boost[theme] || {};
    entries = entries.map(([id, w]) => [id, Math.max(1, w + (tb[id] || 0) + tier * ({ id_tag: -12, alien_tissue: 2, datacore: 10, black_box: 16 }[id] || 0))]);
    return rng.weighted(entries);
  };
  const ammoTable = () => {
    let entries = [['cell_pack', 55], ['shell_pack', 25], ['slug_pack', 20]];
    const boost = { med: { cell_pack: 10, shell_pack: -5, slug_pack: -5 },
      eng: { shell_pack: 8, slug_pack: 10, cell_pack: -8 },
      cargo: { shell_pack: 8, cell_pack: 6, slug_pack: -6 },
      cmd: { slug_pack: 10, cell_pack: -5 } };
    const tb = boost[theme] || {};
    entries = entries.map(([id, w]) => [id, Math.max(1, w + (tb[id] || 0) + tier * ({ cell_pack: -10, shell_pack: 4, slug_pack: 8 }[id] || 0))]);
    return rng.weighted(entries);
  };
  const suitTable = () => {
    let entries = [['med_gel', 36], ['flare', 16], ['motion_tracker', 20], ['armor_rig', 18], ['flashlight_rig', 10]];
    const boost = { med: { med_gel: 30, armor_rig: 6, flare: -8, motion_tracker: -10, flashlight_rig: -8 },
      crew: { med_gel: 10, flare: 8, flashlight_rig: 6, armor_rig: -5 },
      cargo: { armor_rig: 8, flashlight_rig: 8, med_gel: -5 },
      eng: { motion_tracker: 12, flare: 10, armor_rig: 4, med_gel: -6 },
      cmd: { motion_tracker: 10, armor_rig: 8, flashlight_rig: 4 },
      armory: { med_gel: -8, flare: -4, motion_tracker: 6, armor_rig: 6 } };
    const tb = boost[theme] || {};
    entries = entries.map(([id, w]) => [id, Math.max(1, w + (tb[id] || 0) + tier * ({ med_gel: -4, armor_rig: 6, motion_tracker: 4, flare: 2, flashlight_rig: -3 }[id] || 0))]);
    return rng.weighted(entries);
  };
  const weaponTable = (armory = false) => {
    let entries = armory
      ? [['pulse_sidearm', 12], ['light_carbine', 26], ['scatter_blaster', 34], ['rail_rifle', 28]]
      : [['pulse_sidearm', 25], ['light_carbine', 32], ['scatter_blaster', 26], ['rail_rifle', 17]];
    const themed = {
      med: { pulse_sidearm: 12, light_carbine: 6, scatter_blaster: -10, rail_rifle: -6 },
      eng: { rail_rifle: 8, scatter_blaster: 5, pulse_sidearm: -8 },
      cmd: { rail_rifle: 16, light_carbine: 4, pulse_sidearm: -10, scatter_blaster: -6 },
      cargo: { scatter_blaster: 6, light_carbine: 5, rail_rifle: -4 },
      crew: { pulse_sidearm: 8, light_carbine: 5, rail_rifle: -6 },
      armory: { rail_rifle: 8, scatter_blaster: 4, pulse_sidearm: -5 },
    }[theme] || {};
    entries = entries.map(([id, w]) => [id, Math.max(1, w + (themed[id] || 0) + tier * ({ pulse_sidearm: -12, light_carbine: -6, scatter_blaster: 8, rail_rifle: 16 }[id] || 0))]);
    return entries;
  };
  const makeWeapon = (weights, minDur, maxDur, minAmmo, maxAmmo) => {
    const w = rng.weighted(weights);
    return makeLootItem(w, {
      durability: rng.int(minDur, maxDur),
      ammo_count: Math.floor(CATALOG[w].weapon.ammoMax * rng.float(minAmmo, maxAmmo)),
    });
  };

  if (type === 'armory') {
    const weaponItem = makeWeapon(weaponTable(true), 65, 100, 0.55, 1);
    items.push(weaponItem);
    // Guaranteed matching-type ammunition companion so an armory find is immediately usable.
    const wDef = CATALOG[weaponItem.def_id];
    const packFor = { cell: 'cell_pack', shell: 'shell_pack', slug: 'slug_pack' }[wDef && wDef.weapon && wDef.weapon.ammoType];
    items.push(makeLootItem(packFor || ammoTable()));
    const extras = rng.int(0, 1) + (sector >= 4 ? 1 : 0);
    for (let i = 0; i < extras; i++) {
      const pick = rng.weighted([
        ['ammo', 42 + (theme === 'cargo' || theme === 'eng' ? 10 : 0)],
        ['suit', 24 + (theme === 'med' ? 14 : 0)],
        ['salvage', 30 + (theme === 'cmd' ? 10 : 0)],
      ]);
      if (pick === 'ammo') items.push(makeLootItem(ammoTable()));
      else if (pick === 'suit') items.push(makeLootItem(suitTable()));
      else items.push(makeLootItem(salvageTable()));
    }
    return items;
  }
  // locker / generic container
  const n = sector >= 3 ? rng.int(2, 3) : rng.int(1, 3);
  const catWeights = {
    med: [['ammo', 22], ['suit', 44], ['salvage', 30], ['weapon', 4]],
    cargo: [['ammo', 34], ['suit', 20], ['salvage', 28], ['weapon', 18]],
    eng: [['ammo', 30], ['suit', 25], ['salvage', 30], ['weapon', 15]],
    cmd: [['ammo', 22], ['suit', 18], ['salvage', 38], ['weapon', 22]],
    crew: [['ammo', 26], ['suit', 34], ['salvage', 30], ['weapon', 10]],
    armory: themeIsArmory ? [['ammo', 32], ['suit', 16], ['salvage', 18], ['weapon', 34]] : [['ammo', 30], ['suit', 27], ['salvage', 28], ['weapon', 15]],
    generic: [['ammo', 30], ['suit', 27], ['salvage', 28], ['weapon', 15]],
  }[theme] || [['ammo', 30], ['suit', 27], ['salvage', 28], ['weapon', 15]];
  for (let i = 0; i < n; i++) {
    const pick = rng.weighted(catWeights);
    if (pick === 'ammo') items.push(makeLootItem(ammoTable()));
    else if (pick === 'suit') items.push(makeLootItem(suitTable()));
    else if (pick === 'salvage') items.push(makeLootItem(salvageTable()));
    else items.push(makeWeapon(weaponTable(false), 45, 95, 0.35, 0.9));
  }
  return items;
}

export class Room {
  constructor({ code, raidId, seed, mode, friendlyFire, deployedPlayerIds, onEnded }) {
    this.code = code;
    this.raidId = raidId;
    this.seed = seed;
    this.mode = mode;
    this.friendlyFire = !!friendlyFire;
    this.deployedPlayerIds = deployedPlayerIds || [];
    this.onEnded = onEnded || (() => {});
    this.map = generateShip(seed);
    this.collider = makeCollider(this.map, this.map.doors.map((d) => !!d.open));
    this.sectorOnline = [true, false, false, false, false, false];
    this.terminalsDisabled = new Set();
    this.termCount = 0;
    this.frenzy = 0;
    this.countdownEnd = 0;
    this.status = 'active';
    this.missionStarted = false;
    this.paused = false;
    this.pausedAt = 0;
    this.tickNo = 0;
    this.players = new Map(); // playerId -> P
    this.enemies = [];
    this.nextEnemyId = 1;
    this.directorSpawns = 0;
    this.flares = [];
    this.spawnTimer = 3.0;
    this.directorRng = new RNG(seed + ':director');
    this.rng = new RNG(seed + ':sim');
    this.endedAt = 0;
    this.createdAt = Date.now();
    this.nextDynamicId = 1;
    this.everConnected = false;

    // Containers (lockers, armories) — loot is themed by room + sector tier.
    this.containers = new Map();
    for (const c0 of this.map.containers) {
      const w = wallWorld(c0.x, c0.y, c0.wallDir);
      const cc = cellToWorld(c0.x, c0.y);
      const rollRng = new RNG(seed + ':' + c0.id);
      this.containers.set(c0.id, {
        id: c0.id, type: c0.type, sector: c0.sector, x: c0.x, y: c0.y,
        roomKind: c0.roomKind || null, roomLabel: c0.roomLabel || null,
        wx: cc.x, wz: cc.z, renderWx: w.wx, renderWz: w.wz, wallDir: c0.wallDir,
        opened: false,
        items: rollLoot(rollRng, c0.type, { sector: c0.sector, label: c0.roomLabel, kind: c0.roomKind }),
      });
    }
    // Decorative map props (with wall/floor anchor world positions for the renderer)
    this.props = (this.map.props || []).map((pr) => {
      const cc = cellToWorld(pr.x, pr.y);
      const d = pr.wallDir ? (DIRS.find((k) => k.key === pr.wallDir) || { dx: 0, dy: 0 }) : { dx: 0, dy: 0 };
      const off = pr.place === 'wall' ? 1.90 : 1.86;
      const rwx = cc.x + d.dx * off;
      const rwz = cc.z + d.dy * off;
      return { ...pr, wx: cc.x, wz: cc.z, renderWx: rwx, renderWz: rwz };
    });
    // Map-side interactable world positions
    this.breakers = this.map.breakers.map((b) => {
      const cc = cellToWorld(b.x, b.y);
      const w = wallWorld(b.x, b.y, b.wallDir);
      return { ...b, wx: cc.x, wz: cc.z, renderWx: w.wx, renderWz: w.wz };
    });
    this.terminals = this.map.terminals.map((t) => {
      const cc = cellToWorld(t.x, t.y);
      const w = wallWorld(t.x, t.y, t.wallDir || 'N');
      return { ...t, wx: cc.x, wz: cc.z, renderWx: w.wx, renderWz: w.wz };
    });
    this.shuttle = this.map.shuttle;
    this.turrets = this.map.turrets.map((t) => {
      const cc = cellToWorld(t.x, t.y);
      const w = wallWorld(t.x, t.y, t.wallDir, 1.5);
      return { ...t, wx: cc.x, wz: cc.z, renderWx: w.wx, renderWz: w.wz, online: false, ammo: 150, fireCd: 0, targetCheck: 0, targetId: null };
    });
    this.vents = (this.map.vents || []).map((v) => {
      const cc = cellToWorld(v.x, v.y);
      const w = wallWorld(v.x, v.y, v.wallDir || 'N', 1.90);
      return { ...v, wx: cc.x, wz: cc.z, renderWx: w.wx, renderWz: w.wz };
    });
  }

  addDeployed(playerId) {
    if (!this.deployedPlayerIds.includes(playerId)) this.deployedPlayerIds.push(playerId);
  }

  // ---------------- Networking helpers ----------------
  serializableMap() {
    return {
      w: this.map.w, h: this.map.h, tile: this.map.tile, tiles: this.map.tiles,
      rooms: this.map.rooms, sectors: this.map.sectors, doors: this.map.doors,
      breakers: this.breakers.map((b) => ({ id: b.id, sector: b.sector, x: b.x, y: b.y, wallDir: b.wallDir, wx: b.wx, wz: b.wz, renderWx: b.renderWx, renderWz: b.renderWz })),
      terminals: this.terminals.map((t) => ({ id: t.id, x: t.x, y: t.y, wallDir: t.wallDir, wx: t.wx, wz: t.wz, renderWx: t.renderWx, renderWz: t.renderWz })),
      containers: [...this.containers.values()].map((c) => ({ id: c.id, type: c.type, sector: c.sector, roomKind: c.roomKind || null, roomLabel: c.roomLabel || null, ownerName: c.ownerName || null, x: c.x, y: c.y, wallDir: c.wallDir, wx: c.wx, wz: c.wz, renderWx: c.renderWx, renderWz: c.renderWz })),
      props: (this.props || []).map((p) => ({ id: p.id, kind: p.kind, x: p.x, y: p.y, wallDir: p.wallDir || null, place: p.place || 'floor', wx: p.wx, wz: p.wz, renderWx: p.renderWx, renderWz: p.renderWz })),
      turrets: this.turrets.map((t) => ({ id: t.id, sector: t.sector, x: t.x, y: t.y, wallDir: t.wallDir, wx: t.wx, wz: t.wz, renderWx: t.renderWx, renderWz: t.renderWz })),
      vents: this.vents.map((v) => ({ id: v.id, sector: v.sector, x: v.x, y: v.y, wallDir: v.wallDir, kind: 'vent', wx: v.wx, wz: v.wz, renderWx: v.renderWx, renderWz: v.renderWz })),
      moss: this.map.moss,
      shuttle: this.shuttle,
      reactor: this.map.reactor,
    };
  }

  sendTo(P, obj) {
    if (!P.connected || !P.ws || P.ws.readyState !== 1) return;
    try { P.ws.send(JSON.stringify(obj)); } catch { /* socket closing */ }
  }
  broadcast(obj, exceptId = null) {
    const data = JSON.stringify(obj);
    for (const P of this.players.values()) {
      if (P.id === exceptId) continue;
      if (P.connected && P.ws && P.ws.readyState === 1) {
        try { P.ws.send(data); } catch { /* ignore */ }
      }
    }
  }
  emit(k, data = {}, exceptId = null) {
    this.broadcast({ t: 'ev', k, ...data }, exceptId);
  }
  toast(P, text, isError = false) {
    this.sendTo(P, { t: 'toast', text, err: isError });
  }

  // ---------------- Players ----------------
  addPlayer(account, ws) {
    if (this.status !== 'active') throw new Error('RAID_ENDED');
    const existing = this.players.get(account.player_id);
    if (existing) {
      if (existing.ws && existing.ws !== ws && existing.ws.readyState === 1) {
        try { existing.ws.close(4001, 'replaced'); } catch { /* ignore */ }
      }
      existing.ws = ws;
      existing.connected = true;
      this.everConnected = true;
      existing.disconnectAt = 0;
      existing.inputQueue.length = 0;
      existing.openCid = null;
      existing.ack = existing.ack || 0;
      this.sendWelcome(existing);
      this.emit('join', { pid: existing.id, name: existing.name, reconnect: true }, existing.id);
      return existing;
    }
    if (this.players.size >= C.MAX_PLAYERS) throw new Error('ROOM_FULL');
    const items = db.getRaidItemsForPlayer(account.player_id, this.raidId);
    if (!items.length || !items.some((i) => i.raid_id === this.raidId)) throw new Error('NOT_DEPLOYED');
    const idx = this.players.size;
    const sp = this.map.shuttle.spawn;
    const ang = (idx / C.MAX_PLAYERS) * Math.PI * 2;
    const P = {
      id: account.player_id, accountId: account.player_id, name: account.auth_handle,
      ws, connected: true, disconnectAt: 0, joinedAt: Date.now(),
      x: sp.x + Math.cos(ang) * 0.7, z: sp.z + Math.sin(ang) * 0.7,
      yaw: Number.isFinite(this.map.shuttle && this.map.shuttle.yaw) ? this.map.shuttle.yaw
        : Math.atan2(-(this.map.reactor.wx - sp.x), -(this.map.reactor.wz - sp.z)),
      pitch: 0, radius: C.PLAYER_RADIUS,
      hp: C.PLAYER_HP, maxHp: C.PLAYER_HP, armor: 0,
      weapons: [null, null], suit: null, armorItem: null, backpack: [], active: 0,
      carryWeight: 0, keys: 0, inputQueue: [], lastSeq: 0, ack: 0,
      fireCd: 0, interact: { id: null, kind: null, progress: 0 },
      alive: true, kills: 0, flashOn: false, openCid: null,
      hacked: { lampUntil: 0, trackerUntil: 0 },
      invDirty: true, spawnProtectUntil: Date.now() + 2000,
      extracted: false, endReason: null,
    };
    for (const it of items) {
      const item = { instance_id: it.instance_id, def_id: it.def_id, durability: it.durability, ammo_count: it.ammo_count, quantity: it.quantity };
      const def = CATALOG[it.def_id];
      if (!def) continue;
      if (it.location === 'EQUIPPED') {
        if (it.slot === 'w1') P.weapons[0] = item;
        else if (it.slot === 'w2') P.weapons[1] = item;
        else if (it.slot === 'suit') P.suit = item;
        else if (it.slot === 'armor') {
          P.armorItem = item;
          if (def.suit && def.suit.kind === 'armor') { P.armor = def.suit.armor; P._armorFromArmor = def.suit.armor; }
        }
      } else if (it.location === 'BACKPACK') {
        if (def.ammo && !(item.ammo_count > 0)) item.ammo_count = ammoBoxMax(def);
        item.gx = Number.isInteger(it.gx) ? it.gx : null;
        item.gy = Number.isInteger(it.gy) ? it.gy : null;
        item.rot = it.rot || 0;
        if (item.gx === null) {
          const spot = findSpot(C.BACKPACK_GRID_W, C.BACKPACK_GRID_H, P.backpack, it.def_id);
          item.gx = spot ? spot.gx : 0; item.gy = spot ? spot.gy : 0; item.rot = spot ? spot.rot : 0;
        }
        P.backpack.push(item);
      }
    }
    if (!P.weapons[P.active]) P.active = P.weapons[1] ? 1 : 0;
    P.flashOn = flashlightUsable(P);
    this.recalcCarry(P);
    this.players.set(P.id, P);
    this.everConnected = true;
    this.sendWelcome(P);
    this.emit('join', { pid: P.id, name: P.name }, P.id);
    return P;
  }

  detachSocket(P, ws) {
    if (!P || P.ws !== ws) return;
    P.connected = false;
    P.disconnectAt = Date.now();
    P.ws = null;
    P.inputQueue.length = 0;
    P.openCid = null;
  }

  sendWelcome(P) {
    this.sendTo(P, {
      t: 'welcome',
      you: { id: P.id, name: P.name },
      room: { code: this.code, seed: this.seed, mode: this.mode, friendlyFire: this.friendlyFire, raidId: this.raidId },
      players: [...this.players.values()].map((p) => ({ id: p.id, name: p.name })),
      map: this.serializableMap(),
      state: {
        pow: this.sectorOnline.slice(),
        doors: this.collider.doorOpen.slice(),
        term: this.termCount,
        termIds: [...this.terminalsDisabled],
        ms: this.missionStarted ? 1 : 0,
        cd: this.countdownEnd ? Math.max(0, this.countdownEnd - Date.now()) : -1,
        opened: [...this.containers.values()].filter((c) => c.opened).map((c) => ({ id: c.id, type: c.type, items: c.items.map(publicItem) })),
        enemies: this.enemies.map((e) => [e.id, ENEMY_KEYS.indexOf(e.type), r2(e.x), r2(e.z), r3(e.yaw), e.hp, e.maxHp, r2(e.y || 0), r3(e.leap ? e.leap.t : 0)]),
        flares: this.flares.filter((f) => f.until > Date.now()),
      },
      inv: this.invPayload(P),
    });
  }

  recalcCarry(P) {
    let w = 0;
    for (const it of P.backpack) w += itemWeight(it);
    for (const it of P.weapons) if (it) w += itemWeight(it) * 0.5;
    P.carryWeight = w;
  }

  invPayload(P) {
    return {
      hp: P.hp, maxHp: P.maxHp, armor: P.armor, active: P.active, alive: P.alive,
      weapons: P.weapons.map((w) => (w ? publicItem(w) : null)),
      suit: P.suit ? publicItem(P.suit) : null,
      armorItem: P.armorItem ? publicItem(P.armorItem) : null,
      backpack: P.backpack.map(publicItem),
      carryWeight: Math.round(P.carryWeight * 10) / 10,
      kills: P.kills,
    };
  }

  // ---------------- Messages ----------------
  handleMessage(P, msg) {
    if (!msg || typeof msg !== 'object' || this.status !== 'active') return;
    switch (msg.t) {
      case 'input': {
        if (!P.alive) return;
        if (this.mode === 'solo' && this.paused) break; // frozen: drop stale input
        const seq = msg.seq | 0;
        if (seq <= P.lastSeq && seq !== 0) return;
        const yaw = Number(msg.yaw), pitch = Number(msg.pitch);
        if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return;
        const keys = (Number(msg.keys) | 0) & 127;
        P.inputQueue.push({ seq, keys, yaw: Math.atan2(Math.sin(yaw), Math.cos(yaw)), pitch: Math.max(-1.5, Math.min(1.5, pitch)) });
        if (P.inputQueue.length > 10) P.inputQueue.splice(0, P.inputQueue.length - 10);
        P.lastSeq = Math.max(P.lastSeq, seq);
        break;
      }
      case 'take': {
        const cid = String(msg.cid || '').slice(0, 64);
        const idx = msg.idx | 0;
        const iid = typeof msg.iid === 'string' ? msg.iid.slice(0, 64) : '';
        const gx = Number.isInteger(msg.gx) ? msg.gx : null;
        const gy = Number.isInteger(msg.gy) ? msg.gy : null;
        const rot = msg.rot ? 1 : 0;
        this.takeItem(P, cid, idx, { iid, gx, gy, rot });
        break;
      }
      case 'open': {
        const cid = String(msg.cid || '').slice(0, 64);
        this.openContainer(P, cid);
        break;
      }
      case 'close': {
        const cid = String(msg.cid || '').slice(0, 64);
        if (!cid || P.openCid === cid) P.openCid = null;
        break;
      }
      case 'use': this.useItem(P, msg.idx | 0); break;
      case 'equip': this.equipFromBackpack(P, msg.idx | 0, typeof msg.dest === 'string' ? msg.dest : null); break;
      case 'unequip': {
        const gx = Number.isInteger(msg.gx) ? msg.gx : null;
        const gy = Number.isInteger(msg.gy) ? msg.gy : null;
        this.unequipToBackpack(P, String(msg.slot || ''), gx, gy, msg.rot ? 1 : 0);
        break;
      }
      case 'swapEquipped': this.swapEquipped(P, String(msg.a || ''), String(msg.b || '')); break;
      case 'drop': this.dropItem(P, msg.idx | 0); break;
      case 'bpmove': {
        // Tetris rearrangement inside the raid backpack (server-validated placement).
        const id = String(msg.id || '').slice(0, 64);
        const gx = msg.gx | 0, gy = msg.gy | 0;
        const rot = msg.rot ? 1 : 0;
        const item = P.backpack.find((it) => it.instance_id === id);
        if (!item) return;
        const def = CATALOG[item.def_id];
        if (!def) return;
        const f = footprint(item.def_id, rot);
        const occ = occupancy(C.BACKPACK_GRID_W, C.BACKPACK_GRID_H, P.backpack, id);
        if (!canPlace(C.BACKPACK_GRID_W, C.BACKPACK_GRID_H, occ, gx, gy, f.w, f.h)) return;
        item.gx = gx; item.gy = gy; item.rot = rot;
        P.invDirty = true;
        break;
      }
      case 'slot': {
        const n = msg.n === 1 ? 1 : 0;
        if (P.weapons[n]) P.active = n;
        else if (P.weapons[n ? 0 : 1]) P.active = n ? 0 : 1;
        P.invDirty = true;
        break;
      }
      case 'lamp': {
        const want = !!msg.on;
        const ok = flashlightUsable(P);
        P.flashOn = want && ok;
        if (want && !ok) {
          this.toast(P, flashlightItem(P) ? 'FLASHLIGHT BROKEN' : 'NO FLASHLIGHT EQUIPPED', true);
        }
        break;
      }
      case 'pause': {
        if (this.mode === 'solo') this.setPaused(!!msg.paused);
        break;
      }
      case 'ping': this.sendTo(P, { t: 'pong', c: msg.c | 0 }); break;
      default: break;
    }
  }

  // Solo raids freeze the authoritative simulation (and all wall-clock timers)
  // while the client is paused/menu/inventory. Co-op never pauses.
  setPaused(paused) {
    if (this.mode !== 'solo' || this.status !== 'active') return;
    paused = !!paused;
    if (paused === this.paused) return;
    const now = Date.now();
    if (paused) {
      this.paused = true;
      this.pausedAt = now;
      for (const P of this.players.values()) P.inputQueue.length = 0;
      return;
    }
    const frozenMs = Math.max(0, now - this.pausedAt);
    const pausedAt = this.pausedAt;
    this.paused = false;
    this.pausedAt = 0;
    const shift = (t) => (t && t > pausedAt ? t + frozenMs : t);
    if (this.countdownEnd) this.countdownEnd = shift(this.countdownEnd);
    for (const E of this.enemies) {
      if (E.nextAttack) E.nextAttack = shift(E.nextAttack);
      if (E.pathAt) E.pathAt = shift(E.pathAt);
    }
    for (const P of this.players.values()) {
      P.spawnProtectUntil = shift(P.spawnProtectUntil);
      if (P.hacked.lampUntil) P.hacked.lampUntil = shift(P.hacked.lampUntil);
      if (P.hacked.trackerUntil) P.hacked.trackerUntil = shift(P.hacked.trackerUntil);
    }
    for (const T of this.turrets) {
      if (T.targetCheck) T.targetCheck = shift(T.targetCheck);
    }
    for (const f of this.flares) f.until = shift(f.until);
  }

  // ---------------- Tick ----------------
  tick() {
    if (this.status !== 'active') return;
    const now = Date.now();
    const dt = C.TICK_DT;
    // Lobby state: the ship sleeps until the first marine is aboard.
    if (this.players.size === 0) return;
    if (this.mode === 'solo' && this.paused) {
      // Frozen simulation: still flush inventory changes made while paused
      // (loot/equip/use) and broadcast frozen snapshots; no timers advance.
      for (const P of this.players.values()) {
        if (P.invDirty) {
          P.invDirty = false;
          this.sendTo(P, { t: 'inv', ...this.invPayload(P) });
        }
      }
      this.broadcast(this.snapshot(now));
      return;
    }
    this.tickNo++;

    // The self-destruct deadline is authoritative: once it has passed no
    // further input/interaction may rescue the squad.
    if (this.countdownEnd && now >= this.countdownEnd) {
      this.endRaid('DETONATED');
      return;
    }

    // Inputs (max 4 steps per player per tick)
    for (const P of this.players.values()) {
      if (!P.alive) { P.inputQueue.length = 0; continue; }
      let steps = 0;
      while (P.inputQueue.length && steps < 4) {
        const input = P.inputQueue.shift();
        this.applyInputStep(P, input, dt);
        steps++;
        if (this.status !== 'active') return;
      }
    }

    if (this.status !== 'active') return;

    // The mission (enemies, director, turrets) stays dormant until the squad
    // pulls the hatch lever inside the shuttle. Movement/interaction in the
    // shuttle still runs above; inventory and snapshots keep syncing.
    if (!this.missionStarted) {
      this.simDisconnects(now);
      if (this.status !== 'active') return;
      for (const P of this.players.values()) {
        if (P.invDirty) {
          P.invDirty = false;
          this.sendTo(P, { t: 'inv', ...this.invPayload(P) });
        }
      }
      this.broadcast(this.snapshot(now));
      return;
    }

    // Interact target visible for HUD prompts is computed client-side; server progress is validated per step.
    this.simEnemies(now, dt);
    if (this.status !== 'active') return;
    this.simTurrets(now, dt);
    if (this.status !== 'active') return;
    this.simDirector(now, dt);
    this.simDisconnects(now);
    if (this.status !== 'active') return;

    // Countdown expiry
    if (this.countdownEnd && now >= this.countdownEnd) {
      this.endRaid('DETONATED');
      return;
    }

    // Inventory sync (only when changed)
    for (const P of this.players.values()) {
      if (P.invDirty) {
        P.invDirty = false;
        this.sendTo(P, { t: 'inv', ...this.invPayload(P) });
      }
    }

    // Snapshot at 20 Hz
    this.broadcast(this.snapshot(now));
  }

  snapshot(now) {
    const stateNow = this.mode === 'solo' && this.paused && this.pausedAt ? this.pausedAt : now;
    const p = [];
    for (const P of this.players.values()) {
      p.push([
        P.id, r2(P.x), r2(P.z), r3(P.yaw), r3(P.pitch),
        Math.round(P.hp), Math.round(P.armor), P.alive ? 1 : 0,
        (P.flashOn && flashlightUsable(P)) ? 1 : 0,
        P.hacked.lampUntil > stateNow ? 1 : 0,
        P.hacked.trackerUntil > stateNow ? 1 : 0,
        P.active, P.ack, P.kills, P.connected ? 1 : 0,
        r3(P.interact.progress),
      ]);
    }
    return {
      t: 's', k: this.tickNo, now,
      pw: this.sectorOnline.map((b) => (b ? 1 : 0)),
      dr: this.collider.doorOpen.map((b) => (b ? 1 : 0)),
      tm: this.termCount,
      ms: this.missionStarted ? 1 : 0,
      cd: this.countdownEnd ? Math.max(0, this.countdownEnd - stateNow) : -1,
      fr: this.frenzy,
      p,
      e: this.enemies.map((e) => [e.id, ENEMY_KEYS.indexOf(e.type), r2(e.x), r2(e.z), r3(e.yaw), Math.round(e.hp), e.maxHp, r2(e.y || 0), r3(e.leap ? e.leap.t : 0)]),
      tu: this.turrets.map((t) => [t.online ? 1 : 0, t.ammo > 0 ? 1 : 0, t.targetId || '']),
    };
  }

  applyInputStep(P, input, dt) {
    if (!P.alive) return;
    P.ack = input.seq;
    P.keys = input.keys;
    P.yaw = input.yaw;
    P.pitch = input.pitch;
    const np = stepPlayerMovement(this.collider, P, input, dt);
    P.x = np.x; P.z = np.z;

    // Carry the fractional cooldown residual so sustained fire matches the
    // configured shots/sec at the 20 Hz simulation rate.
    P.fireCd = Math.max(-dt, P.fireCd - dt);
    if (input.keys & C.KEY_BITS.FIRE) this.tryFire(P);

    const moveBits = C.KEY_BITS.W | C.KEY_BITS.S | C.KEY_BITS.A | C.KEY_BITS.D;
    if ((input.keys & C.KEY_BITS.USE) && !(input.keys & moveBits)) this.updateInteract(P, dt);
    else this.resetInteract(P);
    this.recalcCarry(P);
  }

  resetInteract(P) {
    P.interact.id = null; P.interact.kind = null; P.interact.progress = 0;
  }

  forwardOf(P) {
    return { x: -Math.sin(P.yaw), z: -Math.cos(P.yaw) };
  }

  findInteractable(P) {
    const now = Date.now();
    const fwd = this.forwardOf(P);
    const candidates = [];
    const faceOk = (px, pz) => {
      const dx = px - P.x, dz = pz - P.z;
      const dd = Math.hypot(dx, dz);
      if (dd <= 0.9) return true;
      return (dx * fwd.x + dz * fwd.z) / dd >= 0;
    };
    const add = (c) => {
      const d2 = dist2(P.x, P.z, c.wx, c.wz);
      if (d2 > C.INTERACT_RANGE * C.INTERACT_RANGE) return;
      const d = Math.sqrt(d2) || 1e-6;
      const dot = ((c.wx - P.x) * fwd.x + (c.wz - P.z) * fwd.z) / d;
      const hasRender = Number.isFinite(c.renderWx) && Number.isFinite(c.renderWz);
      if (!faceOk(c.wx, c.wz) && !(hasRender && faceOk(c.renderWx, c.renderWz))) return;
      candidates.push({ ...c, d2, dot });
    };
    for (const b of this.breakers) {
      if (this.sectorOnline[b.sector]) continue;
      add({ id: b.id, kind: 'breaker', sector: b.sector, wx: b.wx, wz: b.wz, renderWx: b.renderWx, renderWz: b.renderWz, hold: C.HOLD_TIMES.breaker });
    }
    for (const t of this.terminals) {
      if (this.terminalsDisabled.has(t.id)) continue;
      add({ id: t.id, kind: 'terminal', wx: t.wx, wz: t.wz, renderWx: t.renderWx, renderWz: t.renderWz, hold: C.HOLD_TIMES.terminal });
    }
    if (!this.missionStarted || this.countdownEnd) {
      const lv = this.shuttle.lever;
      add({ id: 'lever', kind: 'lever', wx: lv.wx, wz: lv.wz, hold: C.HOLD_TIMES.lever });
    }
    for (const c of this.containers.values()) {
      if (c.opened) continue;
      if (c.type === 'corpse' || c.type === 'dropped') continue;
      const powered = this.sectorOnline[c.sector];
      add({
        id: c.id, kind: 'container', cid: c.id, wx: c.wx, wz: c.wz,
        renderWx: c.renderWx, renderWz: c.renderWz,
        hold: c.type === 'armory' ? C.HOLD_TIMES.armory : C.HOLD_TIMES.locker,
        blocked: !powered,
      });
    }
    if (!candidates.length) return null;
    candidates.sort((a, b) => (b.dot * 0.5 - b.d2 * 0.02) - (a.dot * 0.5 - a.d2 * 0.02));
    return candidates[0];
  }

  updateInteract(P, dt) {
    const target = this.findInteractable(P);
    if (!target) { this.resetInteract(P); return; }
    if (P.interact.id !== target.id) {
      P.interact.id = target.id; P.interact.kind = target.kind; P.interact.progress = 0;
    }
    if (target.blocked) {
      // No power: give feedback at most once per second
      const now = Date.now();
      if (!P._lastBlockedToast || now - P._lastBlockedToast > 1200) {
        P._lastBlockedToast = now;
        this.toast(P, 'NO POWER — FLIP THE SECTOR BREAKER', true);
      }
      return;
    }
    P.interact.progress += dt;
    if (P.interact.progress >= target.hold) {
      this.resetInteract(P);
      this.completeInteract(P, target);
    }
  }

  completeInteract(P, target) {
    switch (target.kind) {
      case 'breaker': this.flipBreaker(P, target.sector); break;
      case 'terminal': this.disableTerminal(P, target.id); break;
      case 'lever':
        if (this.countdownEnd) this.doExtraction(P);
        else if (!this.missionStarted) this.startMission(P);
        break;
      case 'container': {
        const c = this.containers.get(target.cid);
        if (!c || c.opened) return;
        c.opened = true;
        P.openCid = c.id;
        this.emit('container_open', { cid: c.id, ctype: c.type, x: c.wx, z: c.wz });
        this.sendContainer(P, c);
        break;
      }
      default: break;
    }
  }

  flipBreaker(P, sector) {
    if (sector < 1 || sector > 4 || this.sectorOnline[sector]) return;
    this.sectorOnline[sector] = true;
    if (sector === 4) this.sectorOnline[5] = true;
    // Open the bulkhead powered by this sector
    const openedDoors = [];
    this.map.doors.forEach((d, i) => {
      if (d.poweredBy === sector && !this.collider.doorOpen[i]) {
        this.collider.doorOpen[i] = true;
        openedDoors.push(i);
      }
    });
    this.emit('breaker', {
      sector, pid: P.id,
      doorOpen: this.collider.doorOpen.map((b) => (b ? 1 : 0)),
      pow: this.sectorOnline.map((b) => (b ? 1 : 0)),
    });
    this.toast(P, `${C.SECTOR_DEFS[sector].name} POWER ONLINE`);
    // A new alien vent opens in an already-visited sector behind the squad
    const oldSector = this.directorRng.int(0, Math.max(0, sector - 1));
    const vn = this.addNewVent(oldSector);
    if (vn) this.emit('vent_new', { vent: vn });
    this.spawnTimer = Math.min(this.spawnTimer, 1.0);
    P.invDirty = P.invDirty || false;
  }

  addNewVent(sector) {
    const rng = this.directorRng;
    for (let i = 0; i < 60; i++) {
      const open = [];
      const map = this.map;
      for (let y = 1; y < map.h - 1; y++) {
        for (let x = 1; x < map.w - 1; x++) {
          if (map.tiles[y * map.w + x] !== 1) continue;
          // pick cells near a wall
          let nearWall = false;
          for (const d of DIRS) if (map.tiles[(y + d.dy) * map.w + (x + d.dx)] === 0) { nearWall = true; break; }
          if (!nearWall) continue;
          // sector by nearest room
          let best = 1e9, s = -1;
          for (const r of map.rooms) {
            const dd = Math.abs(r.cx - x) + Math.abs(r.cy - y);
            if (dd < best) { best = dd; s = r.sector; }
          }
          if (s !== sector) continue;
          if (this.vents.some((v) => Math.abs(v.x - x) + Math.abs(v.y - y) < 3)) continue;
          if (this.map.doors.some((d) => d.x === x && d.y === y)) continue;
          if (Math.hypot(x * map.tile + 2 - this.map.shuttle.spawn.x, y * map.tile + 2 - this.map.shuttle.spawn.z) < 8) continue;
          open.push([x, y]);
        }
      }
      if (!open.length) return null;
      const [x, y] = rng.pick(open);
      const cell = cellToWorld(x, y);
      let wd = null;
      for (const d of DIRS) {
        if (this.map.tiles[(y + d.dy) * this.map.w + (x + d.dx)] === 0) { wd = d.key; break; }
      }
      const w = wallWorld(x, y, wd || 'N', 1.90);
      const v = {
        id: 'vn' + (this.nextDynamicId++), sector, x, y, wallDir: wd || 'N', kind: 'vent',
        wx: cell.x, wz: cell.z, renderWx: w.wx, renderWz: w.wz,
      };
      this.vents.push(v);
      // Also register the wall-vent prop so late joiners/rebuilds render it.
      if (Array.isArray(this.props)) {
        this.props.push({
          id: 'p' + (this.nextDynamicId++), kind: 'wall_vent', x, y,
          wallDir: v.wallDir, place: 'wall', ventId: v.id,
          wx: v.wx, wz: v.wz, renderWx: v.renderWx, renderWz: v.renderWz,
        });
      }
      return v;
    }
    return null;
  }

  disableTerminal(P, id) {
    if (this.terminalsDisabled.has(id)) return;
    this.terminalsDisabled.add(id);
    this.termCount = this.terminalsDisabled.size;
    this.emit('terminal', { id, count: this.termCount, pid: P.id });
    if (this.termCount >= C.REACTOR_TERMINALS && !this.countdownEnd) {
      this.countdownEnd = Date.now() + C.COUNTDOWN_MS;
      this.frenzy = 2;
      for (let i = 0; i < 6; i++) this.sectorOnline[i] = true;
      this.directorRng.shuffle(this.vents);
      this.spawnTimer = 0.2;
      this.emit('countdown', { ms: C.COUNTDOWN_MS });
    } else {
      this.spawnTimer = Math.min(this.spawnTimer, 1.2);
    }
  }

  startMission(P) {
    if (this.missionStarted || this.status !== 'active') return;
    this.missionStarted = true;
    const idx = this.shuttle && this.shuttle.doorIndex;
    if (Number.isInteger(idx) && idx >= 0 && idx < this.collider.doorOpen.length) {
      this.collider.doorOpen[idx] = true;
      if (this.map.doors[idx]) this.map.doors[idx].open = true;
    }
    const now = Date.now();
    for (const pl of this.players.values()) {
      pl.spawnProtectUntil = Math.max(pl.spawnProtectUntil || 0, now + 2000);
    }
    this.spawnTimer = Math.min(this.spawnTimer, 1.8);
    if (P) this.resetInteract(P);
    this.emit('mission_start', { pid: P ? P.id : null, doorIndex: idx });
    if (P) this.toast(P, 'SHUTTLE HATCH OPEN — MISSION STARTED');
  }

  doExtraction(P) {
    if (!this.countdownEnd) return;
    const zone = this.shuttle.zone;
    const extracted = [];
    for (const pl of this.players.values()) {
      if (pl.alive && dist2(pl.x, pl.z, zone.x, zone.z) <= zone.r * zone.r) {
        pl.extracted = true;
        pl.endReason = 'EXTRACTED';
        extracted.push(pl.id);
      }
    }
    if (!P.extracted && P.alive) {
      this.toast(P, 'TOO FAR FROM THE SHUTTLE — VAPORIZED', true);
    }
    this.endRaid('UNDOCKED');
  }

  // ---------------- Containers ----------------
  sendContainer(P, c) {
    this.sendTo(P, { t: 'container', cid: c.id, ctype: c.type, items: c.items.map(publicItem) });
  }
  broadcastContainer(c) {
    // Send updated contents to players holding the loot panel for this container
    const payload = { t: 'container', cid: c.id, ctype: c.type, items: c.items.map(publicItem) };
    for (const P of this.players.values()) {
      if (P.openCid === c.id) this.sendTo(P, payload);
    }
  }
  openContainer(P, cid) {
    if (!P.alive) return;
    const c = this.containers.get(cid);
    if (!c || !c.opened) return;
    if (dist2(P.x, P.z, c.wx, c.wz) > (C.INTERACT_RANGE + 1.2) ** 2) return;
    P.openCid = cid;
    this.sendContainer(P, c);
  }
  takeItem(P, cid, idx, opts = {}) {
    if (!P.alive) return;
    const c = this.containers.get(cid);
    if (!c || !c.opened) return;
    if (dist2(P.x, P.z, c.wx, c.wz) > (C.INTERACT_RANGE + 1.5) ** 2) return;
    // Drag-drop can identify the item by instance id, which is robust if the
    // container list updates while dragging; TAKE buttons still pass idx.
    if (opts.iid) {
      const byId = c.items.findIndex((it) => it.instance_id === opts.iid);
      if (byId >= 0) idx = byId;
    }
    const item = c.items[idx];
    if (!item) return;
    const def = CATALOG[item.def_id];
    if (!def) return;
    // backpack capacity: weight + free grid cells for the footprint
    let weight = 0;
    for (const it of P.backpack) weight += itemWeight(it);
    if (weight + itemWeight(item) > C.BACKPACK_WEIGHT + 1e-6) { this.toast(P, 'TOO HEAVY TO CARRY', true); return; }
    const r = opts.rot ? 1 : 0;
    const f = footprint(item.def_id, r);
    const occ = occupancy(C.BACKPACK_GRID_W, C.BACKPACK_GRID_H, P.backpack);
    let spot = null;
    if (Number.isInteger(opts.gx) && Number.isInteger(opts.gy) &&
        canPlace(C.BACKPACK_GRID_W, C.BACKPACK_GRID_H, occ, opts.gx, opts.gy, f.w, f.h)) {
      spot = { gx: opts.gx, gy: opts.gy, rot: r };
    }
    // Dropping on an occupied/out-of-bounds cell falls back to the first free spot.
    if (!spot) spot = findSpot(C.BACKPACK_GRID_W, C.BACKPACK_GRID_H, P.backpack, item.def_id, null, r);
    if (!spot) { this.toast(P, 'NO ROOM IN PACK — ARRANGE OR DROP SOMETHING', true); return; }
    if (def.ammo && !(item.ammo_count > 0)) item.ammo_count = ammoBoxMax(def);
    c.items.splice(idx, 1);
    item.gx = spot.gx; item.gy = spot.gy; item.rot = spot.rot;
    P.backpack.push(item);
    P.invDirty = true;
    this.sendTo(P, { t: 'container', cid: c.id, ctype: c.type, items: c.items.map(publicItem) });
    this.emit('container_take', { cid: c.id });
    // Refresh other open panels
    for (const other of this.players.values()) {
      if (other !== P && other.openCid === cid) this.sendContainer(other, c);
    }
    this.recalcCarry(P);
  }

  useItem(P, idx) {
    const item = P.backpack[idx];
    if (!item) return;
    const def = CATALOG[item.def_id];
    if (!def) return;
    if (isAmmo(def)) {
      // Ammo boxes are consumed automatically while firing; no manual loading step.
      this.toast(P, 'AMMO FEEDS THE WEAPON AUTOMATICALLY — JUST FIRE');
      return;
    }
    if (isConsumable(def)) {
      if (def.consumable.heal) {
        if (P.hp >= P.maxHp) { this.toast(P, 'VITALITY FULL', true); return; }
        P.hp = Math.min(P.maxHp, P.hp + def.consumable.heal);
        P.backpack.splice(idx, 1);
        P.invDirty = true; this.recalcCarry(P);
        this.toast(P, `MED-GEL APPLIED (+${def.consumable.heal})`);
        return;
      }
      if (def.consumable.flare) {
        P.backpack.splice(idx, 1);
        P.invDirty = true; this.recalcCarry(P);
        const fl = { id: 'f' + this.nextDynamicId++, x: P.x, z: P.z, wx: cellToWorld(Math.floor(P.x / C.TILE), Math.floor(P.z / C.TILE)).x, wz: cellToWorld(Math.floor(P.x / C.TILE), Math.floor(P.z / C.TILE)).z, until: Date.now() + def.consumable.flare * 1000 };
        fl.wx = P.x; fl.wz = P.z;
        this.flares.push(fl);
        this.emit('flare', { id: fl.id, x: fl.wx, z: fl.wz, until: fl.until });
        return;
      }
    }
    this.toast(P, 'CANNOT USE THAT', true);
  }

  equipFromBackpack(P, idx, dest = null) {
    const item = P.backpack[idx];
    if (!item) return;
    const def = CATALOG[item.def_id];
    if (!def) return;
    const putOldInPack = (old) => {
      if (!old) return true;
      // Weight cap: backpack weight after swapping item out and old back in.
      let weight = 0;
      for (let i = 0; i < P.backpack.length; i++) if (i !== idx) weight += itemWeight(P.backpack[i]);
      if (weight + itemWeight(old) > C.BACKPACK_WEIGHT + 1e-6) {
        this.toast(P, 'TOO HEAVY TO CARRY', true);
        return false;
      }
      const others = P.backpack.filter((_, i) => i !== idx);
      const f = footprint(old.def_id, old.rot);
      const occ = occupancy(C.BACKPACK_GRID_W, C.BACKPACK_GRID_H, others);
      let spot = null;
      if (Number.isInteger(item.gx) && Number.isInteger(item.gy) &&
          canPlace(C.BACKPACK_GRID_W, C.BACKPACK_GRID_H, occ, item.gx, item.gy, f.w, f.h)) {
        spot = { gx: item.gx, gy: item.gy, rot: old.rot ? 1 : 0 };
      }
      if (!spot) spot = findSpot(C.BACKPACK_GRID_W, C.BACKPACK_GRID_H, others, old.def_id, null, old.rot || 0);
      if (!spot) { this.toast(P, 'NO ROOM IN PACK — ARRANGE OR DROP SOMETHING', true); return false; }
      delete old.gx; delete old.gy;
      old.gx = spot.gx; old.gy = spot.gy; old.rot = spot.rot;
      return true;
    };
    if (isWeapon(def)) {
      if (dest === 'suit' || dest === 'armor') { this.toast(P, 'WRONG SLOT FOR THAT ITEM', true); return; }
      let slot = P.active;
      if (dest === 'w1') slot = 0;
      else if (dest === 'w2') slot = 1;
      const old = P.weapons[slot];
      if (!putOldInPack(old)) return;
      P.weapons[slot] = item;
      delete item.gx; delete item.gy; item.rot = 0;
      if (old) P.backpack[idx] = old; else P.backpack.splice(idx, 1);
      if (dest === 'w1' || dest === 'w2') P.active = slot;
      else if (!P.weapons[P.active]) P.active = slot;
      P.invDirty = true; this.recalcCarry(P);
      return;
    }
    if (isArmorModule(def)) {
      if (dest === 'w1' || dest === 'w2' || dest === 'suit') { this.toast(P, 'WRONG SLOT FOR THAT ITEM', true); return; }
      const old = P.armorItem;
      if (!putOldInPack(old)) return;
      P.armorItem = item;
      delete item.gx; delete item.gy; item.rot = 0;
      if (old) P.backpack[idx] = old; else P.backpack.splice(idx, 1);
      // Armor value comes exclusively from the armor slot; keep the rig's grant intact when swapping.
      const oldMax = P._armorFromArmor || 0;
      P.armor = Math.max(0, P.armor - oldMax);
      P._armorFromArmor = def.suit && def.suit.kind === 'armor' ? def.suit.armor : 0;
      P.armor = Math.min(P.maxHp, P.armor + P._armorFromArmor);
      P.invDirty = true; this.recalcCarry(P);
      return;
    }
    if (isSuitModule(def)) {
      if (dest === 'w1' || dest === 'w2' || dest === 'armor') { this.toast(P, 'WRONG SLOT FOR THAT ITEM', true); return; }
      const old = P.suit;
      if (!putOldInPack(old)) return;
      P.suit = item;
      delete item.gx; delete item.gy; item.rot = 0;
      if (old) P.backpack[idx] = old; else P.backpack.splice(idx, 1);
      if (!flashlightUsable(P)) P.flashOn = false;
      P.invDirty = true; this.recalcCarry(P);
      return;
    }
    this.toast(P, 'CANNOT EQUIP THAT', true);
  }

  // Drag an equipped weapon / suit module / armor back into the raid backpack.
  unequipToBackpack(P, slotName, gx, gy, rot) {
    let slotIdx = null, item = null;
    if (slotName === 'w1') { slotIdx = 0; item = P.weapons[0]; }
    else if (slotName === 'w2') { slotIdx = 1; item = P.weapons[1]; }
    else if (slotName === 'suit') { item = P.suit; }
    else if (slotName === 'armor') { item = P.armorItem; }
    else return;
    if (!item) return;
    const def = CATALOG[item.def_id];
    if (!def) return;
    let weight = 0;
    for (const it of P.backpack) weight += itemWeight(it);
    if (weight + itemWeight(item) > C.BACKPACK_WEIGHT + 1e-6) {
      this.toast(P, 'TOO HEAVY TO CARRY', true);
      return;
    }
    const r = rot ? 1 : 0;
    const f = footprint(item.def_id, r);
    const occ = occupancy(C.BACKPACK_GRID_W, C.BACKPACK_GRID_H, P.backpack);
    let spot = null;
    if (Number.isInteger(gx) && Number.isInteger(gy) &&
        canPlace(C.BACKPACK_GRID_W, C.BACKPACK_GRID_H, occ, gx, gy, f.w, f.h)) {
      spot = { gx, gy, rot: r };
    }
    if (!spot) spot = findSpot(C.BACKPACK_GRID_W, C.BACKPACK_GRID_H, P.backpack, item.def_id, null, r);
    if (!spot) { this.toast(P, 'NO ROOM IN PACK — ARRANGE OR DROP SOMETHING', true); return; }
    item.gx = spot.gx; item.gy = spot.gy; item.rot = spot.rot;
    P.backpack.push(item);
    if (slotIdx !== null) {
      P.weapons[slotIdx] = null;
      if (P.active === slotIdx) {
        const other = slotIdx ? 0 : 1;
        if (P.weapons[other]) P.active = other;
      }
    } else if (slotName === 'armor') {
      P.armorItem = null;
      const oldMax = P._armorFromArmor || 0;
      P.armor = Math.max(0, P.armor - oldMax);
      P._armorFromArmor = 0;
    } else {
      P.suit = null;
      P.flashOn = false;
    }
    P.invDirty = true;
    this.recalcCarry(P);
  }

  // Drag one equipped slot onto another to swap (weapon <-> weapon only; suit and armor types cannot cross).
  swapEquipped(P, a, b) {
    const toKey = (v) => (v === 'w1' || v === 'w2' || v === 'suit' || v === 'armor') ? v : null;
    const ka = toKey(a), kb = toKey(b);
    if (!ka || !kb || ka === kb) return;
    const get = (k) => k === 'suit' ? P.suit : k === 'armor' ? P.armorItem : P.weapons[k === 'w1' ? 0 : 1];
    const ia = get(ka), ib = get(kb);
    if (!ia && !ib) return;
    const fits = (it, k) => {
      if (!it) return true;
      const d = CATALOG[it.def_id];
      if (!d) return false;
      if (k === 'suit') return isSuitModule(d);
      if (k === 'armor') return isArmorModule(d);
      return isWeapon(d);
    };
    // Item categories must fit both their source slot and the destination slot.
    if (!fits(ia, ka) || !fits(ia, kb) || !fits(ib, kb) || !fits(ib, ka)) return;
    const set = (k, it) => {
      if (k === 'suit') P.suit = it || null;
      else if (k === 'armor') P.armorItem = it || null;
      else P.weapons[k === 'w1' ? 0 : 1] = it || null;
    };
    set(ka, ib || null);
    set(kb, ia || null);
    if (!flashlightUsable(P)) P.flashOn = false;
    const oldMax = P._armorFromArmor || 0;
    P.armor = Math.max(0, P.armor - oldMax);
    const armorDef = P.armorItem ? CATALOG[P.armorItem.def_id] : null;
    P._armorFromArmor = armorDef && armorDef.suit && armorDef.suit.kind === 'armor' ? armorDef.suit.armor : 0;
    P.armor = Math.min(P.maxHp, P.armor + P._armorFromArmor);
    if (P.active === 0 && !P.weapons[0] && P.weapons[1]) P.active = 1;
    if (P.active === 1 && !P.weapons[1] && P.weapons[0]) P.active = 0;
    P.invDirty = true;
    this.recalcCarry(P);
  }

  dropItem(P, idx) {
    const item = P.backpack[idx];
    if (!item) return;
    P.backpack.splice(idx, 1);
    const cid = 'drop' + (this.nextDynamicId++);
    const c = {
      id: cid, type: 'dropped', sector: this.sectorAt(P.x, P.z),
      x: Math.floor(P.x / C.TILE), y: Math.floor(P.z / C.TILE),
      wx: P.x, wz: P.z, renderWx: P.x, renderWz: P.z, wallDir: null,
      opened: true, items: [item],
    };
    this.containers.set(cid, c);
    this.emit('container_new', { id: cid, ctype: 'dropped', x: c.x, y: c.y, wx: c.wx, wz: c.wz, renderWx: c.renderWx, renderWz: c.renderWz, items: c.items.map(publicItem) });
    P.invDirty = true; this.recalcCarry(P);
  }

  sectorAt(wx, wz) {
    const tx = Math.floor(wx / C.TILE), ty = Math.floor(wz / C.TILE);
    let best = 1e9, s = 1;
    for (const r of this.map.rooms) {
      const d = Math.abs(r.cx - tx) + Math.abs(r.cy - ty);
      if (d < best) { best = d; s = r.sector; }
    }
    return s;
  }

  // ---------------- Combat ----------------
  activeWeapon(P) {
    let w = P.weapons[P.active];
    if (!w) { w = P.weapons[P.active ? 0 : 1]; if (w) P.active = P.active ? 0 : 1; }
    return w;
  }

  tryFire(P) {
    if (P.fireCd > 0) return;
    const w = this.activeWeapon(P);
    if (!w) return;
    const def = CATALOG[w.def_id];
    if (!def || !def.weapon) return;
    const wd = def.weapon;
    // Consume one round from the matching ammo box with the least ammo remaining.
    const boxIdx = findAmmoBoxIndex(P.backpack, wd.ammoType);
    if (boxIdx < 0) {
      if (!P._lastDry || Date.now() - P._lastDry > 500) {
        P._lastDry = Date.now();
        this.toast(P, `OUT OF ${String(wd.ammoType).toUpperCase()} AMMO`, true);
      }
      return;
    }
    const box = P.backpack[boxIdx];
    box.ammo_count = Math.max(0, (Number(box.ammo_count) || 0) - 1);
    if (box.ammo_count <= 0) {
      P.backpack.splice(boxIdx, 1);
      this.recalcCarry(P);
    }
    P.invDirty = true;
    P.fireCd += 1 / wd.rate;
    const maxRange = wd.range;
    const ox = P.x, oy = C.EYE_HEIGHT, oz = P.z;
    const basePitch = Math.max(-Math.PI / 2 + 0.002, Math.min(Math.PI / 2 - 0.002, P.pitch || 0));
    for (let pi = 0; pi < wd.pellets; pi++) {
      // Spread applies in both yaw and pitch so hip-fire cones stay circular in 3D.
      const yaw = P.yaw + (this.rng.next() - 0.5) * 2 * wd.spread;
      const pitch = Math.max(-Math.PI / 2 + 0.002, Math.min(Math.PI / 2 - 0.002,
        basePitch + (this.rng.next() - 0.5) * 2 * wd.spread));
      const cp = Math.cos(pitch), sp = Math.sin(pitch);
      const dx = -Math.sin(yaw) * cp, dy = sp, dz = -Math.cos(yaw) * cp;

      // World bounds: grid walls (full height), floor (y=0) and ceiling (y=WALL_H).
      let endDist = maxRange;
      let hitKind = null;
      let hitRef = null;
      if (cp > 1e-6) {
        const hx = dx / cp, hz = dz / cp;
        const wallHit = raycastGrid(this.collider, ox, oz, hx, hz, maxRange);
        if (wallHit) {
          const tWall = wallHit.dist / cp;
          if (tWall <= maxRange) {
            const yAt = oy + dy * tWall;
            if (yAt >= 0 && yAt <= C.WALL_H) { endDist = tWall; hitKind = 'wall'; }
          }
        }
      }
      if (dy < -1e-6) {
        const tFloor = oy / (-dy);
        if (tFloor <= maxRange && tFloor < endDist) { endDist = tFloor; hitKind = 'floor'; }
      } else if (dy > 1e-6) {
        const tCeil = (C.WALL_H - oy) / dy;
        if (tCeil <= maxRange && tCeil < endDist) { endDist = tCeil; hitKind = 'ceiling'; }
      }

      // Vertical cylinder hitboxes for enemies and (friendly fire) players.
      const hits = [];
      for (const E of this.enemies) {
        const t = rayCylinder3D(ox, oy, oz, dx, dy, dz, E.x, E.z, E.radius + 0.12, 0, (E.height || 1.5) + 0.15, endDist);
        if (t !== null) hits.push({ t, kind: 'enemy', ref: E });
      }
      if (this.friendlyFire) {
        for (const Q of this.players.values()) {
          if (Q.id === P.id || !Q.alive) continue;
          const t = rayCylinder3D(ox, oy, oz, dx, dy, dz, Q.x, Q.z, Q.radius + 0.1, 0, 1.85, endDist);
          if (t !== null) hits.push({ t, kind: 'player', ref: Q });
        }
      }
      hits.sort((a, b) => a.t - b.t);
      let pierceLeft = wd.pierce || 0;
      let firstHit = true;
      let primary = null;
      for (const h of hits) {
        if (h.kind === 'enemy') {
          this.damageEnemy(h.ref, wd.dmg, P, firstHit);
          firstHit = false;
          primary = h;
          if (pierceLeft <= 0) break;
          pierceLeft--;
        } else {
          this.damagePlayer(h.ref, Math.max(1, Math.round(wd.dmg * 0.6)), P, 'friendly_fire');
          primary = h;
          break;
        }
      }
      if (primary) {
        hitKind = primary.kind;
        hitRef = primary.ref;
        endDist = primary.t;
      }
      const ex = ox + dx * endDist, ey = oy + dy * endDist, ez = oz + dz * endDist;
      this.emit('shot', {
        pid: P.id, w: wd.sound,
        ox: r2(ox), oy: r2(oy), oz: r2(oz),
        ex: r2(ex), ey: r2(ey), ez: r2(ez),
        hit: hitKind,
        tx: hitKind ? r2(ex) : 0, ty: hitKind ? r2(ey) : 0, tz: hitKind ? r2(ez) : 0,
      });
      if (hitKind === 'enemy' && hitRef) {
        this.emit('impact', { x: r2(ex), y: r2(ey), z: r2(ez), kind: 'blood' });
      }
    }
  }

  damageEnemy(E, dmg, P, showImpact = true) {
    if (E.hp <= 0) return;
    E.hp -= dmg;
    E.aggro = P.id;
    if (E.hp <= 0) {
      const idx = this.enemies.indexOf(E);
      if (idx >= 0) this.enemies.splice(idx, 1);
      P.kills++;
      P.invDirty = true;
      this.emit('kill', { eid: E.id, x: r2(E.x), z: r2(E.z), type: E.type, pid: P.id });
    }
  }

  damagePlayer(P, dmg, source, cause) {
    if (!P.alive) return;
    if (Date.now() < P.spawnProtectUntil && cause !== 'friendly_fire') return;
    // Equipped flashlight takes the same hit as the marine: lose durability,
    // and once broken it can no longer project a beam.
    const incoming = Math.max(0, Number(dmg) || 0);
    const fl = flashlightItem(P);
    if (fl && incoming > 0) {
      const before = Math.max(0, Number(fl.durability ?? 100) || 0);
      const wear = Math.max(1, Math.round(incoming));
      fl.durability = Math.max(0, before - wear);
      if (fl.durability !== before) P.invDirty = true;
      if (before > 0 && fl.durability <= 0) {
        P.flashOn = false;
        this.toast(P, 'FLASHLIGHT DESTROYED', true);
      }
    }
    if (P.armor > 0) {
      const absorbed = Math.min(P.armor, dmg);
      P.armor -= absorbed;
      dmg -= absorbed;
    }
    if (dmg > 0) P.hp -= dmg;
    this.emit('hurt', { pid: P.id, hp: Math.max(0, Math.round(P.hp)), armor: Math.max(0, Math.round(P.armor)), cause });
    if (P.hp <= 0) {
      this.killPlayer(P, cause === 'friendly_fire' ? 'FRIENDLY FIRE' : cause === 'xeno' ? 'KILLED IN ACTION' : 'KILLED IN ACTION');
    }
  }

  killPlayer(P, reason) {
    if (!P.alive) return;
    P.alive = false;
    P.hp = 0;
    const items = [];
    for (const w of P.weapons) if (w) items.push(w);
    if (P.suit) items.push(P.suit);
    if (P.armorItem) items.push(P.armorItem);
    for (const it of P.backpack) items.push(it);
    P.weapons = [null, null];
    P.suit = null;
    P.armorItem = null;
    P.flashOn = false;
    P._armorFromArmor = 0;
    P.backpack = [];
    P.invDirty = true;
    P.openCid = null;
    this.recalcCarry(P);
    this.resetInteract(P);
    if (items.length) {
      const cid = 'corpse_' + P.id;
      const c = {
        id: cid, type: 'corpse', sector: this.sectorAt(P.x, P.z),
        ownerName: P.name,
        x: Math.floor(P.x / C.TILE), y: Math.floor(P.z / C.TILE),
        wx: P.x, wz: P.z, renderWx: P.x, renderWz: P.z, wallDir: null,
        opened: true, items, ownerName: P.name,
      };
      this.containers.set(cid, c);
      this.emit('container_new', {
        id: cid, ctype: 'corpse', ownerName: P.name, x: c.x, y: c.y,
        wx: c.wx, wz: c.wz, renderWx: c.renderWx, renderWz: c.renderWz,
        items: c.items.map(publicItem),
      });
    }
    P.endReason = reason;
    this.emit('death', { pid: P.id, name: P.name, reason, x: r2(P.x), z: r2(P.z) });
    this.checkWipe();
  }

  checkWipe() {
    if (this.status !== 'active') return;
    const deployed = new Set([...this.deployedPlayerIds, ...this.players.keys()]);
    let anyAlive = false;
    for (const pid of deployed) {
      const P = this.players.get(pid);
      if (P && P.alive) { anyAlive = true; break; }
      if (!P) { if (Date.now() - this.createdAt < 15000) { anyAlive = true; break; } continue; } // may still connect
    }
    if (!anyAlive) this.endRaid('WIPED');
  }

  // ---------------- Enemies ----------------
  spawnEnemy(type = 'xenomorph', x, z) {
    if (!C.ENEMY_TYPES[type]) type = 'xenomorph';
    const def = C.ENEMY_TYPES[type];
    if (!def) return null;
    const E = {
      id: this.nextEnemyId++, type, x, z, yaw: 0,
      hp: def.hp, maxHp: def.hp, radius: def.radius, height: def.height,
      speed: def.speed, dmg: def.dmg, attackCd: def.attackCd,
      nextAttack: 0, path: null, pathAt: 0, pathTargetCell: '',
      targetId: null, y: 0, leap: null,
    };
    this.enemies.push(E);
    this.emit('spawn', { id: E.id, type, x: r2(x), z: r2(z) });
    return E;
  }

  findPath(sx, sy, tx, ty) {
    const W = this.map.w, H = this.map.h;
    if (sx === tx && sy === ty) return [];
    const prev = new Int32Array(W * H).fill(-2);
    const qx = [sx], qy = [sy];
    const startIdx = sy * W + sx, targetIdx = ty * W + tx;
    prev[startIdx] = -1;
    let head = 0;
    let found = false;
    while (head < qx.length) {
      const cx = qx[head], cy = qy[head]; head++;
      if (cx === tx && cy === ty) { found = true; break; }
      for (const d of DIRS) {
        const nx = cx + d.dx, ny = cy + d.dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const ni = ny * W + nx;
        if (prev[ni] !== -2 || this.collider.solidAt(nx, ny)) continue;
        prev[ni] = cy * W + cx;
        qx.push(nx); qy.push(ny);
      }
    }
    if (!found) return null;
    const path = [];
    let cur = targetIdx;
    let guard = 0;
    while (cur !== startIdx && guard++ < 2000) {
      const cx = cur % W, cy = Math.floor(cur / W);
      path.push([cx, cy]);
      cur = prev[cur];
      if (cur < 0) return null;
    }
    path.reverse();
    return path;
  }

  simLatchling(E, target, dToTarget, now, dt) {
    const def = C.ENEMY_TYPES[E.type] || C.ENEMY_TYPES.latchling;
    const face = (tx, tz) => {
      const dx = tx - E.x, dz = tz - E.z;
      if (Math.hypot(dx, dz) > 1e-4) E.yaw = Math.atan2(-dx, -dz);
    };
    if (E.leap) {
      const L = E.leap;
      L.t += dt;
      const airStart = L.coil;
      const airEnd = L.coil + L.air;
      const end = airEnd + L.recover;
      if (!L.launched && L.t >= airStart) {
        L.launched = true;
        const dx = target.x - E.x, dz = target.z - E.z;
        const dl = Math.hypot(dx, dz);
        const dist = Math.min(dl, L.range);
        const ux = dl > 1e-4 ? dx / dl : -Math.sin(E.yaw);
        const uz = dl > 1e-4 ? dz / dl : -Math.cos(E.yaw);
        L.dirx = ux; L.dirz = uz; L.dist = dist;
        face(E.x + ux, E.z + uz);
      }
      if (L.launched && L.t < airEnd) {
        const p = Math.max(0, Math.min(1, (L.t - airStart) / L.air));
        const stepDist = L.dist * dt / L.air;
        if (stepDist > 0) {
          const np = moveCollide(this.collider, E.x, E.z, L.dirx * stepDist, L.dirz * stepDist, E.radius * 0.8);
          E.x = np.x; E.z = np.z;
        }
        E.y = Math.sin(Math.PI * p) * L.height;
        if (!L.hit && p > 0.25) {
          const reach = E.radius + target.radius + 0.45;
          if (dist2(E.x, E.z, target.x, target.z) <= reach * reach) {
            L.hit = true;
            this.emit('bite', { eid: E.id, type: E.type, pid: target.id, x: r2(E.x), z: r2(E.z) });
            this.damagePlayer(target, def.dmg, E, 'xeno');
            if (this.status !== 'active') return;
          }
        }
      } else if (L.launched) {
        E.y = 0;
        if (!L.hit && L.t >= airEnd) {
          const reach = E.radius + target.radius + 0.55;
          if (dist2(E.x, E.z, target.x, target.z) <= reach * reach) {
            L.hit = true;
            this.emit('bite', { eid: E.id, type: E.type, pid: target.id, x: r2(E.x), z: r2(E.z) });
            this.damagePlayer(target, def.dmg, E, 'xeno');
            if (this.status !== 'active') return;
          }
        }
      } else {
        face(target.x, target.z);
      }
      if (L.t >= end) {
        E.leap = null;
        E.y = 0;
        E.nextAttack = now + def.attackCd * 1000;
        E.pathAt = 0;
      }
      return;
    }

    E.y = 0;
    const ecx = Math.floor(E.x / C.TILE), ecy = Math.floor(E.z / C.TILE);
    const tcx = Math.floor(target.x / C.TILE), tcy = Math.floor(target.z / C.TILE);
    const tcell = tcx + ',' + tcy;
    if (now >= E.pathAt || E.pathTargetCell !== tcell) {
      E.pathAt = now + 420 + this.rng.next() * 220;
      E.pathTargetCell = tcell;
      E.path = this.findPath(ecx, ecy, tcx, tcy);
    }
    let moveX = 0, moveZ = 0;
    if (dToTarget < 4.0 && hasLOS(this.collider, E.x, E.z, target.x, target.z)) {
      moveX = target.x - E.x; moveZ = target.z - E.z;
    } else if (E.path && E.path.length) {
      while (E.path.length) {
        const [px, py] = E.path[0];
        const w = cellToWorld(px, py);
        if (dist2(E.x, E.z, w.x, w.z) < 0.55) E.path.shift();
        else { moveX = w.x - E.x; moveZ = w.z - E.z; break; }
      }
      if (!E.path.length && dToTarget > 0.01) { moveX = target.x - E.x; moveZ = target.z - E.z; }
    } else if (E.path !== null) {
      moveX = target.x - E.x; moveZ = target.z - E.z;
    }
    const leapRange = 3.6;
    if (now >= E.nextAttack && dToTarget <= leapRange && hasLOS(this.collider, E.x, E.z, target.x, target.z)) {
      E.leap = { t: 0, coil: 0.55, air: 0.62, recover: 0.36, range: 3.6, height: 0.72, launched: false, hit: false };
      E.y = 0;
      face(target.x, target.z);
      return;
    }
    const mLen = Math.hypot(moveX, moveZ);
    const stopDist = E.radius + target.radius + 0.15;
    if (dToTarget > stopDist && mLen > 0.001) {
      const stepLen = Math.min(E.speed * dt, mLen);
      const nx = E.x + (moveX / mLen) * stepLen;
      const nz = E.z + (moveZ / mLen) * stepLen;
      const np = moveCollide(this.collider, E.x, E.z, nx - E.x, nz - E.z, E.radius);
      E.x = np.x; E.z = np.z;
      E.yaw = Math.atan2(-moveX, -moveZ);
    } else if (mLen > 0.001 || dToTarget > 0.001) {
      face(target.x, target.z);
    }
  }

  simEnemies(now, dt) {
    const alivePlayers = [...this.players.values()].filter((p) => p.alive);
    if (!alivePlayers.length) return;
    for (const E of this.enemies) {
      // Target: nearest alive player (prefer path-reachable)
      let target = null, best = Infinity;
      for (const p of alivePlayers) {
        const d = dist2(E.x, E.z, p.x, p.z);
        if (d < best) { best = d; target = p; }
      }
      if (!target) continue;
      E.targetId = target.id;
      const dToTarget = Math.sqrt(best);
      if (E.type === 'latchling') {
        this.simLatchling(E, target, dToTarget, now, dt);
        if (this.status !== 'active') return;
        continue;
      }
      // Repath periodically
      const ecx = Math.floor(E.x / C.TILE), ecy = Math.floor(E.z / C.TILE);
      const tcx = Math.floor(target.x / C.TILE), tcy = Math.floor(target.z / C.TILE);
      const tcell = tcx + ',' + tcy;
      if (now >= E.pathAt || E.pathTargetCell !== tcell) {
        E.pathAt = now + 420 + this.rng.next() * 220;
        E.pathTargetCell = tcell;
        E.path = this.findPath(ecx, ecy, tcx, tcy);
      }
      // Move along path (or direct if close)
      let moveX = 0, moveZ = 0;
      if (dToTarget < 4.0 && hasLOS(this.collider, E.x, E.z, target.x, target.z)) {
        moveX = target.x - E.x; moveZ = target.z - E.z;
      } else if (E.path && E.path.length) {
        // Drop reached cells
        while (E.path.length) {
          const [px, py] = E.path[0];
          const w = cellToWorld(px, py);
          if (dist2(E.x, E.z, w.x, w.z) < 0.55) E.path.shift();
          else { moveX = w.x - E.x; moveZ = w.z - E.z; break; }
        }
        if (!E.path.length && dToTarget > 0.01) { moveX = target.x - E.x; moveZ = target.z - E.z; }
      } else if (E.path !== null) {
        // same cell path empty; go direct
        moveX = target.x - E.x; moveZ = target.z - E.z;
      }
      const mLen = Math.hypot(moveX, moveZ);
      const reach = E.radius + target.radius + 0.55;
      if (dToTarget > reach && mLen > 0.001) {
        const stepLen = Math.min(E.speed * dt, mLen);
        const nx = E.x + (moveX / mLen) * stepLen;
        const nz = E.z + (moveZ / mLen) * stepLen;
        // resolve against walls using small movement
        const np = moveCollide(this.collider, E.x, E.z, nx - E.x, nz - E.z, E.radius);
        E.x = np.x; E.z = np.z;
        E.yaw = Math.atan2(-moveX, -moveZ);
      } else if (mLen > 0.001) {
        E.yaw = Math.atan2(-(target.x - E.x), -(target.z - E.z));
      }
      // Attack
      if (dToTarget <= reach + 0.35 && now >= E.nextAttack) {
        E.nextAttack = now + E.attackCd * 1000;
        const def = C.ENEMY_TYPES[E.type];
        this.emit('bite', { eid: E.id, type: E.type, pid: target.id, x: r2(E.x), z: r2(E.z) });
        this.damagePlayer(target, def.dmg, E, 'xeno');
        if (this.status !== 'active') return;
      }
    }
  }

  simDirector(now, dt) {
    if (!this.missionStarted) return;
    if (this.spawnTimer > 0) this.spawnTimer -= dt;
    if (this.spawnTimer > 0) return;
    const playerCount = Math.max(1, [...this.players.values()].filter((p) => p.alive).length);
    const cap = Math.min(C.MAX_ENEMIES, C.MAX_ENEMIES_BASE + C.MAX_ENEMIES_PER_PLAYER * playerCount);
    const onlineCount = this.sectorOnline.filter(Boolean).length;
    const base = this.countdownEnd ? 3.0 : 4.8;
    const interval = Math.max(0.55, base / (1 + 0.35 * onlineCount + this.frenzy * 0.5));
    this.spawnTimer = interval * (0.8 + this.rng.next() * 0.4);
    if (this.enemies.length >= cap) return;
    if (!this.vents.length) return;

    // Aliens emerge from wall vents, preferring vents not too close to players.
    const alive = [...this.players.values()].filter((p) => p.alive);
    const rng = this.directorRng;
    let pick = null;
    for (let i = 0; i < 14; i++) {
      const v = rng.pick(this.vents);
      if (!v) continue;
      const minD = Math.min(...alive.map((p) => dist(p.x, p.z, v.wx, v.wz)), 999);
      if (minD < 7 && rng.chance(0.85)) continue;
      pick = v; break;
    }
    if (!pick) { this.spawnTimer = 0.4; return; }
    this.directorSpawns = (this.directorSpawns || 0) + 1;
    // Latchlings show up roughly twice as often as xenomorphs.
    const type = (this.directorSpawns % 2 === 0) ? 'latchling' : 'xenomorph';
    // Ensure spawn cell is free (not a closed door / solid)
    const tx = pick.x, ty = pick.y;
    if (this.collider.solidAt(tx, ty)) return;
    const wd = DIRS.find((d) => d.key === pick.wallDir) || { dx: 0, dy: 0 };
    const along = (rng.next() - 0.5) * 0.8;
    const ex = pick.wx + wd.dx * 1.10 + (-wd.dy) * along;
    const ez = pick.wz + wd.dy * 1.10 + wd.dx * along;
    this.spawnEnemy(type, ex, ez);
  }

  simTurrets(now, dt) {
    for (const T of this.turrets) {
      const powered = this.sectorOnline[T.sector];
      T.online = powered && T.ammo > 0;
      if (!powered || T.ammo <= 0) { T.online = false; T.targetId = null; T.target = null; continue; }
      if (T.fireCd > 0) T.fireCd -= dt;
      if (now >= T.targetCheck) {
        T.targetCheck = now + 200;
        let target = null, best = 15 * 15;
        for (const E of this.enemies) {
          const d = dist2(T.wx, T.wz, E.x, E.z);
          if (d < best && hasLOS(this.collider, T.wx, T.wz, E.x, E.z)) { best = d; target = { kind: 'enemy', ref: E }; }
        }
        if (!target && this.friendlyFire) {
          let bd = 12 * 12;
          for (const P of this.players.values()) {
            if (!P.alive) continue;
            const d = dist2(T.wx, T.wz, P.x, P.z);
            if (d < bd && hasLOS(this.collider, T.wx, T.wz, P.x, P.z)) { bd = d; target = { kind: 'player', ref: P }; }
          }
        }
        T.target = target;
        T.targetId = target ? target.ref.id : null;
      }
      const tgt = T.target;
      if (!tgt) continue;
      if (tgt.kind === 'enemy' && !this.enemies.includes(tgt.ref)) { T.target = null; T.targetId = null; continue; }
      if (tgt.kind === 'player' && !tgt.ref.alive) { T.target = null; T.targetId = null; continue; }
      if (T.fireCd <= 0) {
        const dx = tgt.ref.x - T.wx, dz = tgt.ref.z - T.wz;
        const d = Math.hypot(dx, dz) || 1;
        const wall = raycastGrid(this.collider, T.wx, T.wz, dx, dz, d);
        if (wall) { continue; }
        T.fireCd = 0.22;
        T.ammo--;
        const ex = T.wx + (dx / d) * d, ez = T.wz + (dz / d) * d;
        this.emit('shot', { pid: 'turret:' + T.id, w: 'turret', ox: r2(T.wx), oz: r2(T.wz), ex: r2(ex), ez: r2(ez), hit: tgt.kind });
        if (tgt.kind === 'enemy') this.damageEnemy(tgt.ref, 9, { kills: 0, invDirty: false }, true);
        else {
          this.damagePlayer(tgt.ref, 8, T, 'friendly_fire');
          if (this.status !== 'active') return;
        }
      }
    }
  }

  simDisconnects(now) {
    for (const P of this.players.values()) {
      if (P.connected || !P.alive || !P.disconnectAt) continue;
      if (now - P.disconnectAt > 30000) {
        this.killPlayer(P, 'MIA');
      }
    }
    // If nobody is connected and nobody can reconnect (all dead), checkWipe already handles; if all disconnected wait 30s handled above
    if (this.status === 'active' && this.players.size > 0) {
      const anyConnectedAlive = [...this.players.values()].some((p) => p.connected && p.alive);
      const anyPendingReconnect = [...this.players.values()].some((p) => !p.connected && p.alive && now - p.disconnectAt <= 30000);
      const allDeployedPresent = [...this.deployedPlayerIds].every((pid) => this.players.has(pid) || Date.now() - this.createdAt > 15000);
      if (!anyConnectedAlive && !anyPendingReconnect && allDeployedPresent) {
        this.endRaid('WIPED');
      }
    }
  }

  // ---------------- Raid resolution ----------------
  endRaid(cause) {
    if (this.status !== 'active') return;
    this.status = 'ended';
    this.endedAt = Date.now();
    this.emit('raid_end', { cause });
    const deployed = new Set([...this.deployedPlayerIds, ...this.players.keys()]);
    const results = [];
    for (const pid of deployed) {
      const P = this.players.get(pid);
      if (P) {
        if (!P.alive) { P.extracted = false; P.endReason = P.endReason || (cause === 'DETONATED' ? 'VAPORIZED' : cause === 'SERVER_SHUTDOWN' ? 'SERVER_SHUTDOWN' : 'KIA'); }
        else if (!P.extracted) { P.endReason = cause === 'DETONATED' ? 'VAPORIZED' : cause === 'SERVER_SHUTDOWN' ? 'SERVER_SHUTDOWN' : 'LEFT BEHIND'; }
        const items = [];
        if (P.alive && P.extracted) {
          for (const w of P.weapons) if (w) items.push({ instance_id: w.instance_id, def_id: w.def_id, durability: w.durability, ammo_count: w.ammo_count, quantity: w.quantity });
          if (P.suit) items.push({ instance_id: P.suit.instance_id, def_id: P.suit.def_id, durability: P.suit.durability, ammo_count: P.suit.ammo_count, quantity: P.suit.quantity });
          if (P.armorItem) items.push({ instance_id: P.armorItem.instance_id, def_id: P.armorItem.def_id, durability: P.armorItem.durability, ammo_count: P.armorItem.ammo_count, quantity: P.armorItem.quantity });
          for (const it of P.backpack) items.push({ instance_id: it.instance_id, def_id: it.def_id, durability: it.durability, ammo_count: it.ammo_count, quantity: it.quantity });
        }
        results.push({
          playerId: pid, extracted: !!(P.alive && P.extracted), items,
          kills: P.kills || 0,
          reason: P.alive && P.extracted ? 'EXTRACTED' : (P.endReason || (cause === 'DETONATED' ? 'VAPORIZED' : 'KIA')),
        });
      } else {
        results.push({ playerId: pid, extracted: false, items: [], kills: 0, reason: 'MIA' });
      }
    }
    let resolution;
    try {
      resolution = db.resolveRaid(this.raidId, results);
    } catch (e) {
      console.error('[room] resolveRaid failed', e);
      resolution = { perPlayer: {}, starterIssued: [] };
    }
    const payload = {
      t: 'end',
      cause,
      seed: this.seed,
      results: resolution.perPlayer,
    };
    for (const P of this.players.values()) {
      this.sendTo(P, {
        ...payload,
        yourResult: resolution.perPlayer[P.id] || null,
        yourItems: results.find((r) => r.playerId === P.id) || null,
      });
    }
    // Close sockets shortly after so clients can show the summary screen
    setTimeout(() => {
      for (const P of this.players.values()) {
        if (P.ws && P.ws.readyState === 1) { try { P.ws.close(1000, 'raid ended'); } catch { /* ignore */ } }
      }
    }, 4000);
    this.onEnded(this);
  }

  // Periodic room state used by HTTP room lookup
  roomInfo() {
    return {
      code: this.code, seed: this.seed, mode: this.mode, status: this.status,
      players: [...this.players.values()].map((p) => ({ name: p.name, alive: p.alive, connected: p.connected })),
      maxPlayers: C.MAX_PLAYERS,
    };
  }
}

