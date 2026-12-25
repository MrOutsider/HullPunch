// In-raid game client: networking, prediction, HUD, input and events.
import { Renderer } from './render.js';
import { GameAudio } from './audio.js';
import { Net } from './net.js';
import { makeCollider, stepPlayerMovement } from '/shared/physics.js';
import {
  TILE, EYE_HEIGHT, TICK_DT, KEY_BITS, INTERACT_RANGE, HOLD_TIMES, BACKPACK_GRID_W, BACKPACK_GRID_H, BACKPACK_CELLS,
  BACKPACK_WEIGHT, HEAVY_WEIGHT, SECTOR_DEFS, PLAYER_RADIUS, ENEMY_TYPES,
} from '/shared/constants.js';
import { CATALOG, itemWeight, isWeapon, isAmmo, isConsumable, isSuitModule, isArmorModule, totalAmmoFor, ammoBoxMax } from '/shared/items.js';
import { cellsUsed, footprint } from '/shared/grid.js';
import { GridPanel } from '/js/grid.js';
import { iconEl } from '/js/icons.js';
import { actionForCode, getKeybinds, keyLabel, renderControlsGrid } from '/js/keybinds.js';
import { renderSettings } from '/js/options.js';

const $ = (id) => document.getElementById(id);
const SOUND_BY_WEAPON = { sidearm: 'sidearm', carbine: 'carbine', scatter: 'scatter', rail: 'rail', turret: 'turret' };

function dist2(ax, az, bx, bz) { const dx = ax - bx, dz = az - bz; return dx * dx + dz * dz; }

export class Game {
  constructor({ wsPath, code, opts, settings, onSettingsChanged, onExit }) {
    this.wsPath = wsPath;
    this.code = code;
    this.opts = opts || {};
    this.settings = settings || this.opts;
    this.onSettingsChanged = onSettingsChanged || null;
    this.onExit = onExit || (() => { location.href = '/'; });
    this.net = new Net();
    this.$game = $('game');
    this.canvas = $('view');
    this.renderer = null;
    this.audio = new GameAudio();

    // Network / state
    this.selfId = null;
    this.map = null;
    this.collider = null;
    this.welcome = false;
    this.ended = false;
    this.alive = true;
    this.missionStarted = false;
    this.snap = null;
    this.snapAt = 0;
    this.inv = null;
    this.carryWeight = 0;
    this.lampOn = true;
    this.ads = false;

    // Prediction
    this.pos = { x: 0, z: 0 };
    this.yaw = 0;
    this.pitch = 0;
    this.seq = 0;
    this.pending = [];
    this.acc = 0;

    // Input
    this.keysHeld = new Set();
    this.fireHeld = false;
    this.pointerLocked = false;
    this.paused = false;
    this.isSolo = false;
    this._soloPauseSent = false;
    this._soloPauseClientAt = 0;
    this.lootOpen = false;
    this.lootCid = null;
    this.bpOpen = false;
    this.optionsOpen = false;
    this._optionsFrom = null;
    this._optionsCleanup = null;
    this._equipDragCancel = null;
    this._lootDragCancel = null;
    this.deathBannerShown = false;

    // World copy
    this.pow = [true, false, false, false, false, false];
    this.doors = [];
    this.termDisabled = new Set();
    this.containerMeta = new Map();
    this.openedSet = new Set();
    this.vents = [];
    this.flares = [];
    this.playersMeta = new Map();

    // Timers / effects
    this.time = 0;
    this.lastFrame = performance.now();
    this.lastHurtAt = 0;
    this.lastHp = 100;
    this.lastSecond = -1;
    this.alarmOn = false;
    this.feedItems = [];
    this.toastTimer = 0;
    this.hudAccum = 0;
    this.minimapAccum = 0;
    this.hitSoundAt = 0;

    this.boundFrame = this.frame.bind(this);
    this.bindNet();
    this.bindInput();
  }

  // ---------------- Boot ----------------
  start() {
    this.$game.classList.remove('hidden');
    $('hud').classList.add('hidden');
    $('overlay-start').classList.add('hidden');
    $('overlay-pause').classList.add('hidden');
    $('overlay-end').classList.add('hidden');
    $('overlay-error').classList.add('hidden');
    $('inventory-modal').classList.add('hidden');
    $('options-modal').classList.add('hidden');
    this.optionsOpen = false;
    this.isSolo = false;
    this._soloPauseSent = false;
    this._soloPauseClientAt = 0;
    this.refreshControlHints();
    this.audio.init();
    this.audio.startAmbient();
    $('overlay-start').classList.remove('hidden');
    $('start-title').textContent = 'BREACH SHUTTLE READY';
    $('start-desc').textContent = `ROOM ${this.code} // CLICK DEPLOY TO LOCK MOUSE`;
    this.connect();
    this.lastFrame = performance.now();
    requestAnimationFrame(this.boundFrame);
    window.addEventListener('resize', () => { if (this.renderer) this.renderer.updateSize(); });
  }

  connect() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = proto + '//' + location.host + this.wsPath;
    this.audio.resume();
    this.net.connect(url).catch(() => {
      this.showError('CONNECTION LOST', 'Could not reach the raid server. It may have ended or the room expired.', false);
    });
  }

  bindNet() {
    const n = this.net;
    n.on('welcome', (m) => this.onWelcome(m));
    n.on('s', (m) => this.onSnapshot(m));
    n.on('inv', (m) => {
      this.inv = m;
      this.carryWeight = m.carryWeight || 0;
      this.updateWeaponHud();
      if (this.bpOpen) this.refreshBackpackPanel();
    });
    n.on('ev', (m) => this.onEvent(m));
    n.on('container', (m) => this.onContainerPanel(m));
    n.on('toast', (m) => this.showToast(m.text, m.err));
    n.on('end', (m) => this.onEnd(m));
    n.on('error', (m) => {
      const map = {
        ROOM_NOT_FOUND: 'This raid room does not exist or has ended.',
        ROOM_FULL: 'This squad is full (4 marines max).',
        ROOM_ENDED: 'This raid has already ended.',
        NOT_DEPLOYED: 'Your loadout was not locked for this raid. Return to base and deploy again.',
        LOCKED_IN_RAID: 'You are already deployed in another active raid.',
        RAID_ENDED: 'This raid has already ended.',
      };
      this.showError('DEPLOYMENT DENIED', map[m.code] || ('Server error: ' + String(m.code || 'UNKNOWN')));
    });
    n.on('close', (e) => {
      if (this.ended || this.closingIntentionally) return;
      this.audio.stopAllLoops();
      this.showError('CONNECTION LOST', e.code === 4001 ? 'Your session was taken over by another tab.' : 'The link to the ship dropped. If the raid is still active you can reconnect.', true);
    });
  }

  // ---------------- Welcome / map ----------------
  onWelcome(msg) {
    this.welcome = true;
    this.selfId = msg.you.id;
    this.map = msg.map;
    this.room = msg.room;
    this.isSolo = !!(msg.room && msg.room.mode === 'solo');
    this._soloPauseSent = false;
    this._soloPauseClientAt = 0;
    this.playersMeta = new Map(msg.players.map((p) => [p.id, p.name]));
    document.querySelectorAll('#hud').forEach((el) => el.classList.remove('hidden'));
    $('hud').classList.remove('hidden');

    this.doors = msg.state.doors.slice();
    this.missionStarted = !!(msg.state && msg.state.ms);
    this.pow = msg.state.pow.slice();
    this.termDisabled = new Set(msg.state.termIds || []);
    this.openedSet = new Set();
    this.vents = (msg.map.vents || []).slice();
    this.flares = [];
    this.pending = [];
    this.acc = 0;
    this.snap = null;
    this.lastSecond = -1;
    this._sectorGrid = null;
    this._sectorGridW = 0;
    this.bpOpen = false;
    this.lootOpen = false;
    this.lootCid = null;
    this.lootItems = [];
    this.deathBannerShown = false;
    if (this.bpGrid) { this.bpGrid.destroy(); this.bpGrid = null; }
    this._bpSig = null;
    this._invEquipSig = null;
    this.containerMeta = new Map();
    for (const c of msg.map.containers) {
      this.containerMeta.set(c.id, { ...c, opened: false, items: [] });
    }
    for (const o of msg.state.opened || []) {
      const c = this.containerMeta.get(o.id);
      if (c) { c.opened = true; c.items = o.items || []; }
      this.openedSet.add(o.id);
    }
    // Equip state from inventory
    this.inv = msg.inv;
    this.carryWeight = msg.inv.carryWeight || 0;
    this.alive = msg.inv.alive !== false;
    this.lastHp = msg.inv.hp ?? 100;

    // Position
    const spawn = this.map.shuttle.spawn;
    this.pos = { x: spawn.x, z: spawn.z };
    this.yaw = (this.map.shuttle && Number.isFinite(this.map.shuttle.yaw)) ? this.map.shuttle.yaw : (this.map.shuttleYaw ?? 0);

    this.collider = makeCollider(this.map, this.doors.map((b) => !!b));
    if (this.renderer) {
      // Rebuild scene from scratch on reconnect
      try { this.renderer.renderer.dispose(); } catch { /* ignore */ }
      this.renderer = null;
    }
    this.renderer = new Renderer(this.canvas, this.map, {
      photosensitivity: !!this.opts.photosensitivity,
      pixelScale: this.opts.pixelScale ?? 1,
      banding: !!this.opts.banding,
    });
    this.renderer.setSelf(this.selfId);
    this.renderer.setPlayersMeta(msg.players.map((p, i) => ({ ...p })));
    for (const o of msg.state.opened || []) this.renderer.markOpened(o.id);
    for (const id of this.termDisabled) this.renderer.markTerminalDisabled(id);
    for (const f of msg.state.flares || []) { this.renderer.addFlare(f); this.flares.push(f); }
    // Initial enemies from welcome
    if (msg.state.enemies && msg.state.enemies.length) {
      this.renderer.pushSnapshot({
        p: [], tu: [], pw: this.pow, dr: this.doors, cd: -1,
        e: msg.state.enemies,
      });
    }
    // Pause state starts at "click to deploy" overlay
    this.paused = true;
    const pd = $('pause-desc');
    if (pd) pd.textContent = this.isSolo
      ? 'Solo raid paused — the ship, enemies and all timers are frozen until you resume.'
      : "The ship keeps moving while you're out. Your marine holds position and can be attacked.";
    if (this._hadWelcome) {
      $('overlay-pause').classList.remove('hidden');
    }
    this._hadWelcome = true;
    this.$game.classList.toggle('photosens', !!this.opts.photosensitivity);
    $('options-modal').classList.add('hidden');
    this.optionsOpen = false;
    this.refreshControlHints();
    this.audio.startAmbient();
    this.setAlarm(false);
    this.updateWeaponHud();
    this.refreshBackpackPanel();
    this.showToast(`ROOM ${this.room.code} — BREACH INSERTION COMPLETE`, false);
    this.addFeed('SHUTTLE DOCKED. PULL THE HATCH LEVER TO ENTER THE SHIP.', 'good');
    this.syncSoloPause(true);
  }

  // ---------------- Snapshots ----------------
  onSnapshot(snap) {
    if (!this.welcome) return;
    this.snap = snap;
    this.snapAt = performance.now();
    if (snap.ms !== undefined) this.missionStarted = !!snap.ms;

    // Update local doors first so reconciliation uses current geometry
    if (snap.dr) {
      this.doors = snap.dr.slice();
      if (this.collider) this.collider.updateDoors(this.doors);
    }
    this.pow = snap.pw ? snap.pw.slice() : this.pow;

    let me = null;
    for (const row of snap.p) {
      if (row[0] === this.selfId) { me = row; break; }
    }
    if (me) {
      const [, sx, sz, syaw, spitch, hp, armor, alive, flash, lampHack, trackHack, active, ackVal, kills, connected, progress] = me;
      // Reconcile prediction
      const ack = ackVal | 0;
      this.pending = this.pending.filter((p) => p.seq > ack);
      this.pos = { x: sx, z: sz };
      if (this.pending.length) {
        const fake = { x: sx, z: sz, yaw: this.yaw, pitch: this.pitch, carryWeight: this.carryWeight, radius: PLAYER_RADIUS };
        for (const inp of this.pending) {
          if (inp.seq > ack) {
            const np = stepPlayerMovement(this.collider, fake, inp, TICK_DT);
            fake.x = np.x; fake.z = np.z;
          }
        }
        this.pos = { x: fake.x, z: fake.z };
      }
      this.hp = hp; this.armor = armor;
      const wasAlive = this.alive;
      this.alive = !!alive;
      if (!this.alive) this.pending = [];
      if (wasAlive && !this.alive && (this.bpOpen || this.lootOpen)) this.closePanels(false);
      this.lampOn = !!flash;
      this.lampHack = !!lampHack;
      this.trackerHack = !!trackHack;
      const prevActive = this.activeSlot;
      this.activeSlot = active;
      this.kills = kills;
      this.interactProgress = progress || 0;
      if (prevActive !== active) this.updateWeaponHud();
      if (!alive && !this.deathBannerShown) {
        this.deathBannerShown = true;
        this.addFeed('YOU ARE DEAD — AWAITING SQUAD', 'warn');
      }
      if (hp < this.lastHp - 0.5) {
        this.flashHurt();
      }
      this.lastHp = hp;
    }

    // Renderer interpolation buffer
    this.renderer.pushSnapshot(snap);

    // HUD immediate bits
    const hpEl = $('hp-fill');
    if (me) {
      const hp = Math.max(0, me[5]);
      hpEl.style.width = Math.max(0, Math.min(100, hp)) + '%';
      $('hp-text').textContent = Math.max(0, Math.round(hp));
      $('armor-text').textContent = 'ARMOR ' + Math.max(0, Math.round(me[6] || 0));
      const vit = $('vitals');
      if (hp < 30) vit.classList.add('low'); else vit.classList.remove('low');
      if (hp < 30) this.$game.classList.add('lowhp'); else this.$game.classList.remove('lowhp');
    }
  }

  // ---------------- Input ----------------
  keybinds() {
    const raw = (this.opts && this.opts.keybinds) || (this.settings && this.settings.keybinds);
    return getKeybinds(raw);
  }

  isActionHeld(action) {
    const b = this.keybinds();
    if (this.keysHeld.has(b[action])) return true;
    if (action === 'sprint' && (b.sprint === 'ShiftLeft' || b.sprint === 'ShiftRight') &&
        (this.keysHeld.has('ShiftLeft') || this.keysHeld.has('ShiftRight'))) return true;
    return false;
  }

  refreshControlHints() {
    const b = this.keybinds();
    renderControlsGrid($('start-controls'), b);
    renderControlsGrid($('pause-controls'), b);
    const invClose = $('inv-close');
    if (invClose) invClose.textContent = `CLOSE [${keyLabel(b.backpack)}]`;
    const lootHint = $('loot-hint');
    if (lootHint) lootHint.textContent = `Hold [${keyLabel(b.interact)}] at a locker, armory or fallen marine to search it while the backpack stays open beside it. Drag loot items into your backpack grid to take them.`;
    const bpHint = $('bp-hint');
    if (bpHint) bpHint.textContent = `Drag loot from the left into the grid to take it; drag to rearrange or onto W1 / W2 / SUIT / ARMOR to equip; drag equipped gear back into the pack to unequip. Right-click or ${keyLabel(b.interact)} rotates. Click an item for USE / EQUIP / DROP.`;
  }

  // Solo raids pause server-side whenever the client enters a paused state
  // (pause menu, options, inventory/loot, start overlay). Co-op stays live.
  syncSoloPause(force = false) {
    if (!this.net) return;
    const should = !!(this.isSolo && this.welcome && !this.ended && this.paused);
    if (!force && should === this._soloPauseSent) return;
    if (force && should === this._soloPauseSent && this._soloPauseSent) return;
    this._soloPauseSent = should;
    this.net.send({ t: 'pause', paused: should });
    const now = Date.now();
    if (should) {
      if (!this._soloPauseClientAt) this._soloPauseClientAt = now;
    } else if (this._soloPauseClientAt) {
      const delta = Math.max(0, now - this._soloPauseClientAt);
      this._soloPauseClientAt = 0;
      if (delta > 0) {
        for (const f of this.flares) f.until += delta;
        if (this.renderer) for (const f of this.renderer.flares) f.until += delta;
      }
    }
  }

  openOptions(origin = 'pause') {
    if (this.optionsOpen) return;
    this.optionsOpen = true;
    this._optionsFrom = origin;
    this.paused = true;
    this.syncSoloPause();
    $('overlay-pause').classList.add('hidden');
    $('overlay-start').classList.add('hidden');
    $('options-modal').classList.remove('hidden');
    const content = $('options-content');
    const settings = this.settings || this.opts;
    if (!settings.keybinds) settings.keybinds = this.keybinds();
    const changed = () => {
      if (this.onSettingsChanged) this.onSettingsChanged();
      else if (this.app && this.app.saveSettings) this.app.saveSettings();
      else this.opts = { ...this.opts, ...settings, keybinds: getKeybinds(settings.keybinds) };
      this.refreshControlHints();
    };
    this._optionsCleanup = renderSettings(content, settings, changed);
  }

  closeOptions() {
    if (!this.optionsOpen) return;
    if (this._optionsCleanup) { this._optionsCleanup(); this._optionsCleanup = null; }
    this.optionsOpen = false;
    $('options-modal').classList.add('hidden');
    if (this._optionsFrom === 'start') $('overlay-start').classList.remove('hidden');
    else if (!this.ended) $('overlay-pause').classList.remove('hidden');
    this._optionsFrom = null;
    this.refreshControlHints();
    this.syncSoloPause();
  }

  bindInput() {
    window.addEventListener('keydown', (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;
      if (!this.welcome || this.ended) return;
      if (this.optionsOpen) {
        if (e.code === 'Escape') { e.preventDefault(); this.closeOptions(); }
        return;
      }
      const action = actionForCode(e.code, this.keybinds());
      if (action === 'backpack') {
        e.preventDefault();
        if (this.paused && !this.lootOpen && !this.bpOpen) return;
        this.togglePanels();
        return;
      }
      if (e.code === 'Escape') {
        if (this.bpOpen) { e.preventDefault(); this.closePanels(); }
        return;
      }
      if (this.bpOpen || this.lootOpen) return;
      if (action) e.preventDefault();
      const heldActions = action === 'forward' || action === 'back' || action === 'left' ||
        action === 'right' || action === 'sprint' || action === 'interact';
      if (e.repeat) {
        if (heldActions) this.keysHeld.add(e.code);
        return;
      }
      if (heldActions) this.keysHeld.add(e.code);
      if (action === 'lamp') {
        if (!this.paused) {
          const light = this.flashlightInfo();
          if (!light.usable) {
            this.showToast(light.item ? 'FLASHLIGHT BROKEN' : 'NO FLASHLIGHT EQUIPPED', true);
          } else {
            this.lampOn = !this.lampOn;
            this.net.send({ t: 'lamp', on: this.lampOn });
            this.audio.play('ui');
          }
        }
      }
      if (action === 'medgel') {
        if (!this.paused && this.inv && this.alive) {
          const idx = this.inv.backpack.findIndex((it) => it.def_id === 'med_gel');
          if (idx >= 0) this.net.send({ t: 'use', idx });
          else this.showToast('NO MED-GEL IN PACK', true);
        }
      }
      if (action === 'slot1' && !this.paused) this.net.send({ t: 'slot', n: 0 });
      if (action === 'slot2' && !this.paused) this.net.send({ t: 'slot', n: 1 });
      if (action === 'interact' && !this.paused) {
        const t = this.computeInteractTarget();
        if (t && t.kind === 'open') this.net.send({ t: 'open', cid: t.cid });
      }
    });
    window.addEventListener('keyup', (e) => {
      this.keysHeld.delete(e.code);
    });
    window.addEventListener('blur', () => {
      this.keysHeld.clear();
      this.fireHeld = false;
      this.ads = false;
    });
    this.canvas.addEventListener('mousedown', (e) => {
      if (!this.welcome || this.ended) return;
      if (e.button === 0) {
        if (this.pointerLocked) this.fireHeld = true;
        else if (!this.paused && !this.lootOpen && !this.bpOpen) this.requestLock();
      } else if (e.button === 2) {
        // Right mouse button: hold to aim down sights (small zoom).
        e.preventDefault();
        if (this.pointerLocked && !this.paused && !this.lootOpen && !this.bpOpen && this.alive) this.ads = true;
      }
    });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.fireHeld = false;
      else if (e.button === 2) this.ads = false;
    });
    window.addEventListener('mousemove', (e) => {
      if (!this.pointerLocked || this.paused || this.ended) return;
      const adsMul = this.ads ? 0.65 : 1;
      const sens = (this.opts.sens || 0.0022) * adsMul;
      this.yaw -= e.movementX * sens;
      this.pitch -= e.movementY * sens;
      const lim = Math.PI / 2 - 0.06;
      this.pitch = Math.max(-lim, Math.min(lim, this.pitch));
    });
    document.addEventListener('pointerlockchange', () => {
      this.pointerLocked = document.pointerLockElement === this.canvas;
      if (this.pointerLocked) {
        this.paused = false;
        $('overlay-pause').classList.add('hidden');
        $('overlay-start').classList.add('hidden');
        this.syncSoloPause();
      } else {
        this.fireHeld = false;
        this.ads = false;
        this.keysHeld.clear();
        if (this.welcome && !this.ended && !this.lootOpen && !this.bpOpen && !this.optionsOpen) {
          this.paused = true;
          this.refreshControlHints();
          $('overlay-pause').classList.remove('hidden');
          this.syncSoloPause();
        }
      }
    });
    $('start-btn').addEventListener('click', () => this.beginDeploy());
    $('start-options-btn').addEventListener('click', () => this.openOptions('start'));
    $('pause-options-btn').addEventListener('click', () => this.openOptions('pause'));
    $('options-close').addEventListener('click', () => this.closeOptions());
    this.canvas.addEventListener('click', () => {
      if (this.welcome && !this.ended && !this.pointerLocked && !this.lootOpen && !this.bpOpen) {
        this.requestLock();
      }
    });
    $('resume-btn').addEventListener('click', () => {
      $('overlay-pause').classList.add('hidden');
      this.paused = false;
      this.syncSoloPause();
      this.requestLock();
    });
    $('inv-close').addEventListener('click', () => this.closePanels());
    $('inventory-modal').addEventListener('mousedown', (e) => {
      if (e.target === $('inventory-modal')) this.closePanels();
    });
    $('end-btn').addEventListener('click', () => { this.closingIntentionally = true; this.net.close(); this.onExit(); });
    $('err-btn').addEventListener('click', () => this.onExit());
  }

  beginDeploy() {
    this.audio.resume();
    $('overlay-start').classList.add('hidden');
    this.paused = false;
    this.syncSoloPause();
    this.requestLock();
  }

  requestLock() {
    try {
      const p = this.canvas.requestPointerLock();
      if (p && p.catch) p.catch(() => {});
    } catch { /* ignore */ }
  }

  computeKeys() {
    let keys = 0;
    if (this.paused || this.ended || !this.alive) return 0;
    if (this.isActionHeld('forward')) keys |= KEY_BITS.W;
    if (this.isActionHeld('back')) keys |= KEY_BITS.S;
    if (this.isActionHeld('left')) keys |= KEY_BITS.A;
    if (this.isActionHeld('right')) keys |= KEY_BITS.D;
    if (this.isActionHeld('sprint')) keys |= KEY_BITS.SPRINT;
    if (this.fireHeld) keys |= KEY_BITS.FIRE;
    if (this.isActionHeld('interact')) keys |= KEY_BITS.USE;
    return keys;
  }

  sendInputStep() {
    if (!this.alive || this.ended) return;
    const keys = this.computeKeys();
    const input = { seq: ++this.seq, keys, yaw: this.yaw, pitch: this.pitch };
    this.net.send({ t: 'input', ...input });
    this.pending.push(input);
    if (this.pending.length > 90) this.pending.splice(0, this.pending.length - 90);
    const fake = { x: this.pos.x, z: this.pos.z, yaw: this.yaw, pitch: this.pitch, carryWeight: this.carryWeight, radius: PLAYER_RADIUS };
    const np = stepPlayerMovement(this.collider, fake, input, TICK_DT);
    this.pos.x = np.x; this.pos.z = np.z;
  }

  // ---------------- Panels ----------------
  togglePanels() {
    if (this.bpOpen) this.closePanels();
    else this.openBackpack();
  }
  showInventoryModal() {
    this.bpOpen = true;
    this.paused = true;
    this.syncSoloPause();
    $('inventory-modal').classList.remove('hidden');
    this.keysHeld.clear(); this.fireHeld = false; this.ads = false;
    if (document.pointerLockElement) document.exitPointerLock();
  }
  openBackpack() {
    this.lootOpen = false;
    this.lootCid = null;
    this.lootItems = [];
    this.lootCtype = null;
    this.showInventoryModal();
    this.renderLootPanel();
    this.refreshBackpackPanel();
  }
  closePanels(relock = true) {
    if (this._equipDragCancel) { this._equipDragCancel(); this._equipDragCancel = null; }
    if (this._lootDragCancel) { this._lootDragCancel(); this._lootDragCancel = null; }
    if (this.lootCid && this.welcome && !this.ended) this.net.send({ t: 'close', cid: this.lootCid });
    this.lootOpen = false;
    this.bpOpen = false;
    this.lootCid = null;
    this.lootItems = [];
    if (this.bpGrid) { this.bpGrid.destroy(); this.bpGrid = null; }
    this._bpSig = null;
    this._invEquipSig = null;
    $('inventory-modal').classList.add('hidden');
    if (!relock) { this.paused = true; this.syncSoloPause(); return; }
    if (this.pointerLocked) { this.paused = false; this.syncSoloPause(); return; }
    this.paused = false;
    this.syncSoloPause();
    this.requestLock();
  }

  refreshBackpackPanel() {
    const wrap = $('bp-items');
    const inv = this.inv;
    if (!inv) return;
    this.updateInvStats();
    this.renderEquippedStrip();
    // Never yank the grid out from under an in-progress drag.
    if (this.bpGrid && this.bpGrid.drag) return;
    // Only rebuild when the pack actually changed (ids, grid positions, ammo, condition).
    const sig = JSON.stringify(inv.backpack.map((it) => [it.instance_id, it.gx, it.gy, it.rot, it.ammo_count, it.durability]));
    if (this.bpGrid && this._bpSig === sig) return;
    this._bpSig = sig;
    wrap.textContent = '';
    if (this.bpGrid) { this.bpGrid.destroy(); this.bpGrid = null; }
    const detail = $('bp-detail');
    detail.textContent = '';
    this.bpGrid = new GridPanel({
      w: BACKPACK_GRID_W, h: BACKPACK_GRID_H, items: inv.backpack, cellSize: 48,
      onSelect: (it) => this.renderBpDetail(detail, it),
      onMove: (it, gx, gy, rot) => {
        this.net.send({ t: 'bpmove', id: it.instance_id, gx, gy, rot: rot ? 1 : 0 });
        this.audio.play('ui');
      },
      onDropSlot: (it, slot) => this.equipFromSlotDrop(it, slot),
      rotateCode: this.keybinds().interact,
    });
    wrap.appendChild(this.bpGrid.render());
    if (!inv.backpack.length) {
      const d = document.createElement('div');
      d.className = 'inv-empty-note'; d.textContent = 'BACKPACK EMPTY — TAKE LOOT FROM THE LEFT';
      wrap.appendChild(d);
    }
  }

  updateInvStats() {
    const inv = this.inv;
    if (!inv) return;
    const cells = cellsUsed(inv.backpack || []);
    const weight = inv.carryWeight ?? (inv.backpack || []).reduce((a, it) => a + itemWeight(it), 0);
    $('inv-pack-slots').textContent = `${cells}/${BACKPACK_CELLS}`;
    $('inv-pack-weight').textContent = weight.toFixed(1);
    $('inv-pack-weight').parentElement.classList.toggle('heavy', weight > HEAVY_WEIGHT);
    $('pack-slots').textContent = `${cells}/${BACKPACK_CELLS}`;
    $('pack-weight').textContent = weight.toFixed(1);
    $('weight-box').classList.toggle('heavy', weight > HEAVY_WEIGHT);
  }

  renderEquippedStrip() {
    const box = $('inv-equipped');
    const inv = this.inv;
    if (!box || !inv) return;
    const sig = JSON.stringify([
      (inv.weapons || []).map((w) => w && [w.def_id, w.durability]),
      (inv.backpack || []).filter((it) => CATALOG[it.def_id] && CATALOG[it.def_id].ammo).map((it) => [it.instance_id, it.ammo_count]),
      inv.suit && [inv.suit.def_id, inv.suit.durability],
      inv.armorItem && [inv.armorItem.def_id, inv.armorItem.durability],
      inv.active,
    ]);
    if (sig === this._invEquipSig) return;
    this._invEquipSig = sig;
    box.textContent = '';
    const mkSlot = (label, item, slotKey) => {
      const def = item ? CATALOG[item.def_id] : null;
      const row = document.createElement('div');
      row.className = 'inv-slot' + (def ? ' filled cat-' + def.category + ' draggable' : '');
      row.dataset.hpDrop = slotKey;
      row.title = def
        ? 'Drag into the backpack to unequip — or drag another matching item here'
        : 'Drop a matching item here to equip';
      if (item) row.addEventListener('pointerdown', (e) => this.startEquipDrag(e, slotKey, item));
      const ic = document.createElement('div');
      ic.className = 'inv-slot-icon';
      if (item) ic.appendChild(iconEl(item.def_id, { size: 26 }));
      row.appendChild(ic);
      const info = document.createElement('div');
      info.className = 'inv-slot-info';
      const lab = document.createElement('div'); lab.className = 'inv-slot-label'; lab.textContent = label;
      const nm = document.createElement('div'); nm.className = 'inv-slot-name';
      nm.textContent = def ? def.name.toUpperCase() : 'EMPTY';
      info.appendChild(lab); info.appendChild(nm);
      if (def && def.weapon) {
        const am = document.createElement('div'); am.className = 'inv-slot-sub';
        const total = totalAmmoFor(inv.backpack, def.weapon.ammoType);
        am.textContent = `AMMO ${total} ${def.weapon.ammoType.toUpperCase()}`;
        info.appendChild(am);
      } else if (def && def.suit) {
        const am = document.createElement('div'); am.className = 'inv-slot-sub';
        if (def.suit.kind === 'armor') am.textContent = `ARMOR +${def.suit.armor}`;
        else if (def.suit.kind === 'flashlight') {
          const cond = Math.round(Number(item.durability ?? 100));
          am.textContent = cond <= 0 ? 'HEADLAMP // BROKEN' : `HEADLAMP // COND ${cond}%`;
        } else am.textContent = 'MOTION TRACKER';
        info.appendChild(am);
      }
      row.appendChild(info);
      return row;
    };
    const row = document.createElement('div');
    row.className = 'inv-slot-row';
    row.appendChild(mkSlot('W1', inv.weapons && inv.weapons[0], 'w1'));
    row.appendChild(mkSlot('W2', inv.weapons && inv.weapons[1], 'w2'));
    row.appendChild(mkSlot('SUIT', inv.suit, 'suit'));
    row.appendChild(mkSlot('ARMOR', inv.armorItem, 'armor'));
    box.appendChild(row);
  }

  equipFromSlotDrop(item, slot) {
    const def = item ? CATALOG[item.def_id] : null;
    if (!def || !this.inv) return;
    if (slot === 'suit') {
      if (!isSuitModule(def)) { this.showToast('WRONG SLOT FOR THAT ITEM', true); return; }
    } else if (slot === 'armor') {
      if (!isArmorModule(def)) { this.showToast('WRONG SLOT FOR THAT ITEM', true); return; }
    } else if (slot === 'w1' || slot === 'w2') {
      if (!isWeapon(def)) { this.showToast('WRONG SLOT FOR THAT ITEM', true); return; }
    } else return;
    const idx = this.inv.backpack.findIndex((it) => it.instance_id === item.instance_id);
    if (idx < 0) return;
    this.net.send({ t: 'equip', idx, dest: slot });
    this.audio.play('ui');
  }

  // Drag an equipped weapon / suit module out of its slot: drop on the backpack
  // grid to unequip (placed under the cursor), or on another slot to swap.
  startEquipDrag(e, slotKey, item) {
    if (e.button !== 0) return;
    if (e.target && e.target.closest && e.target.closest('button')) return;
    const def = CATALOG[item.def_id];
    e.preventDefault();
    if (this._equipDragCancel) this._equipDragCancel();
    const ghost = document.createElement('div');
    ghost.className = 'equip-drag-ghost';
    ghost.appendChild(iconEl(item.def_id, { size: 18 }));
    ghost.appendChild(document.createTextNode(def ? def.name.toUpperCase() : 'ITEM'));
    document.body.appendChild(ghost);
    const place = (ev) => { ghost.style.left = ev.clientX + 'px'; ghost.style.top = ev.clientY + 'px'; };
    place(e);
    const gridEl = document.querySelector('#bp-items .tetris-grid');
    let hoverEl = null;
    const move = (ev) => {
      place(ev);
      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      const targetSlot = under && under.closest ? under.closest('[data-hp-drop]') : null;
      const overGrid = !!(gridEl && under && gridEl.contains(under));
      if (hoverEl) { hoverEl.classList.remove('drag-over'); hoverEl = null; }
      if (targetSlot && targetSlot.dataset.hpDrop !== slotKey) {
        targetSlot.classList.add('drag-over');
        hoverEl = targetSlot;
      } else if (overGrid) {
        gridEl.classList.add('drag-over');
        hoverEl = gridEl;
      }
    };
    const cleanup = () => {
      if (this._equipDragCancel === cancel) this._equipDragCancel = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      ghost.remove();
      if (hoverEl) hoverEl.classList.remove('drag-over');
      if (gridEl) gridEl.classList.remove('drag-over');
    };
    const cancel = () => cleanup();
    const up = (ev) => {
      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      const targetSlot = under && under.closest ? under.closest('[data-hp-drop]') : null;
      const overGrid = !!(gridEl && under && gridEl.contains(under));
      cleanup();
      if (targetSlot && targetSlot.dataset.hpDrop !== slotKey) {
        const other = targetSlot.dataset.hpDrop;
        const cat = (s) => (s === 'w1' || s === 'w2') ? 'weapon' : s;
        if (cat(slotKey) !== cat(other)) { this.showToast('WRONG SLOT FOR THAT ITEM', true); return; }
        this.net.send({ t: 'swapEquipped', a: slotKey, b: other });
        this.audio.play('ui');
        return;
      }
      if (overGrid && this.bpGrid) {
        const cell = this.bpGrid.cell || 48;
        const f = footprint(item.def_id, 0);
        const rect = gridEl.getBoundingClientRect();
        let gx = Math.round((ev.clientX - rect.left) / cell - f.w / 2);
        let gy = Math.round((ev.clientY - rect.top) / cell - f.h / 2);
        gx = Math.max(0, Math.min(this.bpGrid.gw - f.w, gx));
        gy = Math.max(0, Math.min(this.bpGrid.gh - f.h, gy));
        this.net.send({ t: 'unequip', slot: slotKey, gx, gy, rot: 0 });
        this.audio.play('ui');
      }
    };
    this._equipDragCancel = cancel;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
  }

  renderBpDetail(box, item) {
    box.textContent = '';
    if (!item || !this.inv) {
      const d = document.createElement('div'); d.className = 'inv-detail-empty tiny';
      d.textContent = 'SELECT AN ITEM IN YOUR PACK FOR DETAILS AND ACTIONS.';
      box.appendChild(d);
      return;
    }
    const idx = this.inv.backpack.findIndex((it) => it.instance_id === item.instance_id);
    if (idx < 0) return;
    const def = CATALOG[item.def_id];
    if (!def) return;
    const row = document.createElement('div'); row.className = 'loot-item cat-' + def.category;
    const left = document.createElement('div');
    left.className = 'li-main';
    const ic = document.createElement('div');
    ic.className = 'li-icon';
    ic.appendChild(iconEl(item.def_id, { size: 28 }));
    left.appendChild(ic);
    const txt = document.createElement('div');
    const nm = document.createElement('div'); nm.className = 'li-name'; nm.textContent = def.name;
    const sub = document.createElement('div'); sub.className = 'li-sub';
    let extra = '';
    if (def.weapon) extra = ` // AMMO TYPE ${def.weapon.ammoType.toUpperCase()}`;
    else if (def.ammo) extra = ` // AMMO ${item.ammo_count ?? 0}/${ammoBoxMax(def)} ${def.ammo.ammoType.toUpperCase()}`;
    if (item.durability < 100) extra += ` // COND ${Math.round(item.durability)}%`;
    sub.textContent = `${def.category.toLowerCase()} // ${def.weight}wt ${def.w}x${def.h}${extra}`;
    txt.appendChild(nm); txt.appendChild(sub);
    left.appendChild(txt);
    const actions = document.createElement('div'); actions.className = 'li-actions';
    if (isConsumable(def)) {
      const b = document.createElement('button'); b.className = 'btn small'; b.textContent = 'USE';
      b.addEventListener('click', () => { this.net.send({ t: 'use', idx }); this.audio.play('ui'); });
      actions.appendChild(b);
    }
    if (isWeapon(def) || isSuitModule(def) || isArmorModule(def)) {
      const b = document.createElement('button'); b.className = 'btn small'; b.textContent = 'EQUIP';
      b.addEventListener('click', () => { this.net.send({ t: 'equip', idx }); this.audio.play('ui'); });
      actions.appendChild(b);
    }
    const drop = document.createElement('button'); drop.className = 'btn small danger'; drop.textContent = 'DROP';
    drop.addEventListener('click', () => { this.net.send({ t: 'drop', idx }); this.audio.play('ui'); });
    actions.appendChild(drop);
    row.appendChild(left); row.appendChild(actions);
    box.appendChild(row);
  }

  onContainerPanel(msg) {
    const meta = this.containerMeta.get(msg.cid);
    if (meta) {
      meta.opened = true;
      meta.items = msg.items || [];
    } else {
      // Dynamic container we haven't registered yet
      this.containerMeta.set(msg.cid, {
        id: msg.cid, type: msg.ctype || 'dropped', ctype: msg.ctype || 'dropped',
        wx: this.pos.x, wz: this.pos.z, opened: true, items: msg.items || [],
      });
    }
    this.openedSet.add(msg.cid);
    this.lootOpen = true;
    this.lootCid = msg.cid;
    this.lootItems = msg.items || [];
    this.lootCtype = msg.ctype || 'locker';
    this.showInventoryModal();
    this.renderLootPanel();
    this.refreshBackpackPanel();
  }

  // Drag a loot row from the investigated container into the backpack grid.
  // Dropping on a free cell places the item there; occupied/outside cells fall
  // back to the first free spot server-side.
  startLootDrag(e, item, idx, rowEl) {
    if (e.button !== 0) return;
    if (e.target && e.target.closest && e.target.closest('button')) return;
    if (this._lootDragCancel) this._lootDragCancel();
    const def = CATALOG[item.def_id];
    const cid = this.lootCid;
    const startX = e.clientX, startY = e.clientY;
    let ghost = null;
    let hoverGrid = null;
    let moved = false;
    const gridEl = () => document.querySelector('#bp-items .tetris-grid');
    const cleanup = () => {
      if (this._lootDragCancel === cancel) this._lootDragCancel = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      if (rowEl) rowEl.classList.remove('dragging');
      if (ghost) ghost.remove();
      if (hoverGrid) hoverGrid.classList.remove('drag-over');
    };
    const cancel = () => cleanup();
    const move = (ev) => {
      if (!moved) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
        moved = true;
        rowEl.classList.add('dragging');
        ghost = document.createElement('div');
        ghost.className = 'equip-drag-ghost';
        if (def) ghost.appendChild(iconEl(item.def_id, { size: 18 }));
        ghost.appendChild(document.createTextNode((item.name || (def && def.name) || item.def_id || 'ITEM').toUpperCase()));
        document.body.appendChild(ghost);
      }
      ghost.style.left = ev.clientX + 'px';
      ghost.style.top = ev.clientY + 'px';
      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      const g = gridEl();
      const over = g && under && g.contains(under) ? g : null;
      if (over !== hoverGrid) {
        if (hoverGrid) hoverGrid.classList.remove('drag-over');
        hoverGrid = over;
        if (hoverGrid) hoverGrid.classList.add('drag-over');
      }
    };
    const up = (ev) => {
      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      const g = gridEl();
      const overGrid = !!(g && under && g.contains(under));
      cleanup();
      if (!moved || !overGrid || !cid) return;
      const cell = (this.bpGrid && this.bpGrid.cell) || 48;
      const gw = (this.bpGrid && this.bpGrid.gw) || BACKPACK_GRID_W;
      const gh = (this.bpGrid && this.bpGrid.gh) || BACKPACK_GRID_H;
      const f = footprint(item.def_id, 0);
      const rect = g.getBoundingClientRect();
      let gx = Math.round((ev.clientX - rect.left) / cell - f.w / 2);
      let gy = Math.round((ev.clientY - rect.top) / cell - f.h / 2);
      gx = Math.max(0, Math.min(gw - f.w, gx));
      gy = Math.max(0, Math.min(gh - f.h, gy));
      this.net.send({ t: 'take', cid, idx, iid: item.instance_id, gx, gy, rot: 0 });
      this.audio.play('pickup');
    };
    this._lootDragCancel = cancel;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
  }

  renderLootPanel() {
    if (this._lootDragCancel) { this._lootDragCancel(); this._lootDragCancel = null; }
    const meta = this.containerMeta.get(this.lootCid) || [...this.containerMeta.values()].find((c) => c.id === this.lootCid);
    const wrap = $('loot-items');
    const hint = $('loot-hint');
    wrap.textContent = '';
    const titleEl = $('loot-title');
    if (!this.lootCid) {
      titleEl.textContent = 'NO CONTAINER OPEN';
      titleEl.classList.add('dim');
      wrap.classList.remove('has-loot');
      const d = document.createElement('div');
      d.className = 'loot-empty big';
      d.textContent = 'NOTHING TO LOOT';
      wrap.appendChild(d);
      $('inv-loot-pane').classList.add('empty');
      if (hint) hint.classList.remove('hidden');
      return;
    }
    $('inv-loot-pane').classList.remove('empty');
    titleEl.classList.remove('dim');
    if (hint) hint.classList.add('hidden');
    let title = 'LOOT';
    if (this.lootCtype === 'corpse') title = `BODY // ${(meta && meta.ownerName) || 'MARINE'}`;
    else if (this.lootCtype === 'armory') title = 'ARMORY // HACKED';
    else if (this.lootCtype === 'dropped') title = 'DROPPED CACHE';
    else if (this.lootCtype === 'locker') title = 'SECURITY LOCKER';
    else if (this.lootCtype) title = String(this.lootCtype).toUpperCase();
    const extra = meta && meta.roomLabel ? ` // ${meta.roomLabel}` : (meta && this.lootCtype === 'locker' && meta.sector !== undefined ? ` // ${(SECTOR_DEFS[meta.sector] || {}).name || ''}` : '');
    titleEl.textContent = title + extra;
    const items = this.lootItems || [];
    if (!items.length) {
      const d = document.createElement('div'); d.className = 'loot-empty big'; d.textContent = 'CONTAINER EMPTY';
      wrap.appendChild(d);
      return;
    }
    wrap.classList.add('has-loot');
    items.forEach((it, idx) => {
      const def = CATALOG[it.def_id];
      const cat = def ? def.category : 'UNKNOWN';
      const row = document.createElement('div'); row.className = 'loot-item cat-' + cat + ' draggable';
      row.title = 'Drag into your backpack grid to take and place it';
      row.addEventListener('pointerdown', (e) => this.startLootDrag(e, it, idx, row));
      const left = document.createElement('div'); left.className = 'li-main';
      const ic = document.createElement('div'); ic.className = 'li-icon';
      ic.appendChild(iconEl(it.def_id, { size: 30 }));
      left.appendChild(ic);
      const txt = document.createElement('div');
      const nm = document.createElement('div'); nm.className = 'li-name'; nm.textContent = it.name || (def && def.name) || it.def_id;
      const parts = [];
      if (def) parts.push(`${def.weight}wt/${def.w}x${def.h}`);
      if (def && def.weapon) parts.push(`AMMO TYPE ${def.weapon.ammoType.toUpperCase()}`);
      else if (def && def.ammo) parts.push(`AMMO ${it.ammo_count ?? 0}/${ammoBoxMax(def)} ${def.ammo.ammoType.toUpperCase()}`);
      if (it.durability < 100) parts.push(`COND ${Math.round(it.durability)}%`);
      if (it.sell) parts.push(`SELL ${it.sell}c`);
      const sub = document.createElement('div'); sub.className = 'li-sub'; sub.textContent = parts.join(' // ');
      txt.appendChild(nm); txt.appendChild(sub);
      left.appendChild(txt);
      const actions = document.createElement('div'); actions.className = 'li-actions';
      const take = document.createElement('button'); take.className = 'btn small primary'; take.textContent = 'TAKE';
      take.addEventListener('click', () => { this.net.send({ t: 'take', cid: this.lootCid, idx, iid: it.instance_id }); this.audio.play('pickup'); });
      actions.appendChild(take);
      row.appendChild(left); row.appendChild(actions);
      wrap.appendChild(row);
    });
  }

  // ---------------- Events ----------------
  onEvent(ev) {
    const listener = { x: this.pos.x, z: this.pos.z, yaw: this.yaw };
    const spatial = (x, z) => this.audio.spatial(x, z, listener);
    switch (ev.k) {
      case 'shot': {
        if (this.renderer) this.renderer.renderShot(ev, { x: this.pos.x, z: this.pos.z, yaw: this.yaw });
        const self = ev.pid === this.selfId;
        const snd = SOUND_BY_WEAPON[ev.w] || 'sidearm';
        const sp = self ? { vol: 1, pan: 0 } : spatial(ev.ox, ev.oz);
        this.audio.play(snd, sp);
        break;
      }
      case 'impact': {
        if (this.renderer) this.renderer.spawnImpact(ev.x, ev.z, ev.kind, ev.y);
        const sp = spatial(ev.x, ev.z);
        if (sp.vol > 0.25) this.audio.play('hit', sp);
        break;
      }
      case 'kill': {
        if (this.renderer) this.renderer.killEnemy(ev.eid, ev.x, ev.z, ev.type);
        const sp = spatial(ev.x, ev.z);
        this.audio.play('kill', sp);
        if (ev.pid === this.selfId) this.addFeed(`${(ENEMY_TYPES[ev.type] || { name: 'XENO' }).name.toUpperCase()} DOWN`, 'good');
        break;
      }
      case 'spawn': {
        const sp = spatial(ev.x, ev.z);
        this.audio.play('spawn', sp);
        break;
      }
      case 'bite': {
        const sp = spatial(ev.x, ev.z);
        this.audio.play('bite', sp);
        if (this.renderer) this.renderer.enemyAttack(ev.eid);
        if (ev.pid === this.selfId) this.flashHurt();
        break;
      }
      case 'hurt': {
        if (ev.pid === this.selfId) {
          if (ev.cause !== 'xeno') this.audio.play('hurt');
          this.flashHurt();
          if (ev.hp <= 0) this.addFeed('YOU WERE KILLED', 'warn');
        }
        break;
      }
      case 'hack': {
        if (ev.pid === this.selfId) {
          this.audio.play('hack');
          this.showToast(ev.what === 'lamp' ? 'HEADLAMP COIL SLASHED — FLICKERING' : 'MOTION TRACKER DAMAGED — OFFLINE', true);
          this.addFeed(`RUNNER HACKED YOUR ${ev.what === 'lamp' ? 'LAMP' : 'TRACKER'}`, 'warn');
        }
        break;
      }
      case 'breaker': {
        this.audio.play('breaker');
        this.audio.play('powerup');
        this.pow = ev.pow ? ev.pow.slice() : this.pow;
        this.addFeed(`${(SECTOR_DEFS[ev.sector] || { name: 'SECTOR' }).name} POWER ONLINE`, 'good');
        this.showToast(`${(SECTOR_DEFS[ev.sector] || { name: 'SECTOR' }).name} ONLINE — XENO ACTIVITY RISING`);
        break;
      }
      case 'vent_new': {
        if (ev.vent) {
          this.vents.push(ev.vent);
          if (this.renderer) this.renderer.addVent(ev.vent);
        }
        this.audio.play('spawn', { vol: 0.8, pan: 0 });
        this.addFeed('NEW ALIEN VENT OPENED BEHIND YOU', 'warn');
        break;
      }
      case 'terminal': {
        this.termDisabled.add(ev.id);
        if (this.renderer) this.renderer.markTerminalDisabled(ev.id);
        this.audio.play('terminal');
        this.addFeed(`COOLING TERMINAL ${ev.count}/4 DISABLED`, 'good');
        this.showToast(`COOLING TERMINAL ${ev.count}/4 DISABLED`);
        break;
      }
      case 'countdown': {
        this.audio.play('countdown');
        this.setAlarm(true);
        this.addFeed('SELF-DESTRUCT ARMED — 90 SECONDS TO DETONATION', 'warn');
        this.showToast('SELF-DESTRUCT ARMED — GET BACK TO THE SHUTTLE');
        break;
      }
      case 'container_open': {
        this.openedSet.add(ev.cid);
        const m = this.containerMeta.get(ev.cid);
        if (m) m.opened = true;
        if (this.renderer) this.renderer.markOpened(ev.cid);
        const sp = spatial(ev.x || this.pos.x, ev.z || this.pos.z);
        this.audio.play('container', sp);
        break;
      }
      case 'container_new': {
        const c = {
          id: ev.id, type: ev.ctype, ctype: ev.ctype, ownerName: ev.ownerName || null,
          x: ev.x, y: ev.y, wx: ev.wx, wz: ev.wz, renderWx: ev.renderWx, renderWz: ev.renderWz,
          wallDir: null, opened: true, items: ev.items || [],
        };
        this.containerMeta.set(c.id, c);
        this.openedSet.add(c.id);
        if (this.renderer) this.renderer.addDynamicContainer(ev);
        break;
      }
      case 'container_take': {
        break;
      }
      case 'death': {
        this.addFeed(`${String(ev.name || 'MARINE')} ${ev.reason || 'KIA'}`, 'warn');
        this.audio.play('kill', spatial(ev.x, ev.z));
        break;
      }
      case 'join': {
        this.playersMeta.set(ev.pid, ev.name);
        if (this.renderer) this.renderer.addPlayerMeta({ id: ev.pid, name: ev.name });
        this.addFeed(`${String(ev.name)} ${ev.reconnect ? 'RECONNECTED' : 'JOINED THE RAID'}`, 'good');
        this.audio.play('join');
        break;
      }
      case 'mission_start': {
        this.missionStarted = true;
        this.audio.play('breaker');
        this.addFeed('SHUTTLE HATCH OPEN — MISSION STARTED', 'good');
        break;
      }
      case 'flare': {
        this.flares.push(ev);
        if (this.renderer) this.renderer.addFlare(ev);
        break;
      }
      case 'raid_end': {
        this.setAlarm(false);
        break;
      }
      default: break;
    }
  }

  // ---------------- Interaction helpers ----------------
  allContainers() {
    // Map containers + dynamic containers
    const list = [];
    for (const c of this.containerMeta.values()) list.push(c);
    return list;
  }

  computeInteractTarget() {
    if (!this.map) return null;
    const rk = keyLabel(this.keybinds().interact);
    const cdActive = this.snap && this.snap.cd >= 0;
    const fwd = { x: -Math.sin(this.yaw), z: -Math.cos(this.yaw) };
    const px = this.pos.x, pz = this.pos.z;
    const cands = [];
    const faceOk = (tx2, tz2) => {
      const dx = tx2 - px, dz = tz2 - pz;
      const dd = Math.hypot(dx, dz);
      if (dd <= 0.9) return true;
      return (dx * fwd.x + dz * fwd.z) / dd >= 0;
    };
    const add = (c) => {
      const d2 = dist2(px, pz, c.wx, c.wz);
      if (d2 > INTERACT_RANGE * INTERACT_RANGE) return;
      const d = Math.sqrt(d2) || 1e-6;
      const dot = ((c.wx - px) * fwd.x + (c.wz - pz) * fwd.z) / d;
      const hasRender = Number.isFinite(c.renderWx) && Number.isFinite(c.renderWz);
      if (!faceOk(c.wx, c.wz) && !(hasRender && faceOk(c.renderWx, c.renderWz))) return;
      cands.push({ ...c, d2, dot });
    };
    for (const b of this.map.breakers) {
      if (this.pow[b.sector]) continue;
      add({ id: b.id, kind: 'breaker', sector: b.sector, wx: b.wx, wz: b.wz, renderWx: b.renderWx, renderWz: b.renderWz, hold: HOLD_TIMES.breaker, label: `HOLD [${rk}] — FLIP ${SECTOR_DEFS[b.sector].name} JUNCTION` });
    }
    for (const t of this.map.terminals) {
      if (this.termDisabled.has(t.id)) continue;
      add({ id: t.id, kind: 'terminal', wx: t.wx, wz: t.wz, renderWx: t.renderWx, renderWz: t.renderWz, hold: HOLD_TIMES.terminal, label: `HOLD [${rk}] — DISABLE COOLING TERMINAL` });
    }
    if (!this.missionStarted || cdActive) {
      const lv = this.map.shuttle.lever;
      const label = !this.missionStarted
        ? `HOLD [${rk}] — OPEN SHUTTLE HATCH`
        : `HOLD [${rk}] — EMERGENCY UNDOCK`;
      add({ id: 'lever', kind: 'lever', wx: lv.wx, wz: lv.wz, hold: HOLD_TIMES.lever, label });
    }
    for (const c of this.allContainers()) {
      if (c.opened) {
        // Opened by a teammate: always allow fetching its live contents.
        add({ id: c.id, cid: c.id, kind: 'open', wx: c.wx, wz: c.wz, renderWx: c.renderWx, renderWz: c.renderWz, hold: 0, label: c.type === 'corpse' ? `[${rk}] SEARCH BODY` : c.type === 'dropped' ? `[${rk}] OPEN CACHE` : `[${rk}] OPEN CONTAINER` });
        continue;
      }
      if (c.type !== 'locker' && c.type !== 'armory') continue;
      const powered = !!this.pow[c.sector === 5 ? 4 : c.sector];
      add({
        id: c.id, cid: c.id, kind: 'container', wx: c.wx, wz: c.wz,
        renderWx: c.renderWx, renderWz: c.renderWz,
        hold: c.type === 'armory' ? HOLD_TIMES.armory : HOLD_TIMES.locker,
        blocked: !powered,
        label: powered ? `HOLD [${rk}] — ${c.type === 'armory' ? 'HACK ARMORY' : 'SEARCH LOCKER'}` : 'NO POWER — FLIP THE SECTOR BREAKER',
      });
    }
    // Lever hint when not armed
    let hint = null;
    if (!cdActive && this.missionStarted) {
      const lv = this.map.shuttle.lever;
      if (dist2(px, pz, lv.wx, lv.wz) < 2.2 * 2.2) hint = 'EMERGENCY UNDOCK LOCKED — OVERLOAD THE REACTOR FIRST';
    }
    if (!cands.length) return hint ? { kind: 'hint', label: hint } : null;
    cands.sort((a, b) => (b.dot * 0.5 - b.d2 * 0.02) - (a.dot * 0.5 - a.d2 * 0.02));
    const best = cands[0];
    if (hint && best.kind !== 'lever') best.hint = hint;
    return best;
  }

  // ---------------- HUD ----------------
  addFeed(text, cls = '') {
    const feed = $('feed');
    const d = document.createElement('div');
    d.className = 'feed-line' + (cls ? ' ' + cls : '');
    d.textContent = text;
    feed.prepend(d);
    while (feed.children.length > 5) feed.removeChild(feed.lastChild);
    setTimeout(() => { if (d.parentNode) d.parentNode.removeChild(d); }, 6000);
  }
  showToast(text, err = false) {
    const el = $('toast');
    el.textContent = text;
    el.classList.toggle('err', !!err);
    el.classList.remove('hidden');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
  }
  flashHurt() {
    this.$game.classList.add('hurt');
    if (this.renderer) this.renderer.camShake(0.55);
    clearTimeout(this._hurtTimer);
    this._hurtTimer = setTimeout(() => this.$game.classList.remove('hurt'), 180);
  }
  setAlarm(on) {
    this.alarmOn = on;
    this.$game.classList.toggle('alarm', on);
    this.audio.setAlarm(on);
  }

  // Flashlight rig utility slot: returns the equipped suit item and whether it
  // is a functioning flashlight (correct module + durability > 0).
  flashlightInfo() {
    const item = this.inv && this.inv.suit ? this.inv.suit : null;
    const def = item ? CATALOG[item.def_id] : null;
    const isFlashlight = !!(def && def.suit && def.suit.kind === 'flashlight');
    return { item: isFlashlight ? item : null, usable: isFlashlight && Number(item.durability ?? 100) > 0 };
  }

  updateWeaponHud() {
    if (!this.inv) return;
    const inv = this.inv;
    const active = (inv.active === 0 || inv.active === 1) ? inv.active : (this.activeSlot ?? 0);
    const w = inv.weapons[active] || inv.weapons[active ? 0 : 1];
    const box = $('weapon-box');
    if (this.renderer) this.renderer.setActiveWeapon(w ? w.def_id : null);
    if (w) {
      const def = CATALOG[w.def_id];
      const total = totalAmmoFor(inv.backpack, def.weapon.ammoType);
      $('weapon-name').textContent = def.name.toUpperCase();
      $('weapon-ammo').textContent = String(total);
      box.classList.toggle('dry', total <= 0);
    } else {
      $('weapon-name').textContent = 'NO WEAPON';
      $('weapon-ammo').textContent = '--';
      box.classList.add('dry');
    }
    const slots = $('weapon-slots');
    slots.textContent = '';
    for (let i = 0; i < 2; i++) {
      const sw = inv.weapons[i];
      const d = document.createElement('div');
      d.className = 'wslot' + (i === active ? ' active' : '');
      const def = sw ? CATALOG[sw.def_id] : null;
      if (sw) d.appendChild(iconEl(sw.def_id, { size: 15, cls: 'wslot-icon' }));
      d.appendChild(document.createTextNode(`${i + 1} ${def ? def.name.toUpperCase() : 'EMPTY'}`));
      slots.appendChild(d);
    }
    // pack cells weight
    let weight = 0;
    const cells = cellsUsed(inv.backpack || []);
    for (const it of inv.backpack) weight += itemWeight(it);
    $('pack-slots').textContent = `${cells}/${BACKPACK_CELLS}`;
    $('pack-weight').textContent = (inv.carryWeight ?? weight).toFixed(1);
    $('weight-box').classList.toggle('heavy', (inv.carryWeight ?? weight) > HEAVY_WEIGHT);
  }

  frame(now) {
    const dt = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    const soloFrozen = !!(this.welcome && this.isSolo && this.paused && !this.ended);
    if (!soloFrozen) this.time += dt;
    if (this.welcome && this.renderer) {
      const inputActive = !this.paused && !this.lootOpen && !this.bpOpen && !this.ended && this.alive;
      if (inputActive) {
        this.acc += dt;
        let steps = 0;
        while (this.acc >= TICK_DT && steps < 5) {
          this.acc -= TICK_DT;
          steps++;
          this.sendInputStep();
        }
        if (steps >= 5) this.acc = 0;
      } else {
        this.acc = 0;
      }
      const lampWorking = this.flashlightInfo().usable;
      const cam = {
        x: this.pos.x, z: this.pos.z, yaw: this.yaw, pitch: this.pitch,
        lampOn: this.lampOn && lampWorking,
        lampHack: !!this.lampHack,
        trackerHack: !!this.trackerHack,
        lampRange: 36,
        ads: !!(this.ads && inputActive),
        alive: this.alive,
        speed: 0,
        sprinting: this.isActionHeld('sprint'),
      };
      // Smooth own camera position against reconciliation jitter
      if (!this._camPos) this._camPos = { x: cam.x, z: cam.z };
      const dx = cam.x - this._camPos.x, dz = cam.z - this._camPos.z;
      const jump = Math.hypot(dx, dz);
      if (jump > 1.5) { this._camPos.x = cam.x; this._camPos.z = cam.z; }
      else {
        this._camPos.x += dx * Math.min(1, dt * 22);
        this._camPos.z += dz * Math.min(1, dt * 22);
      }
      if (!this._prevCamPos) this._prevCamPos = { x: this._camPos.x, z: this._camPos.z };
      cam.speed = Math.hypot(this._camPos.x - this._prevCamPos.x, this._camPos.z - this._prevCamPos.z) / Math.max(dt, 1e-3);
      this._prevCamPos.x = this._camPos.x; this._prevCamPos.z = this._camPos.z;
      cam.x = this._camPos.x; cam.z = this._camPos.z;
      this.$game.classList.toggle('ads', !!cam.ads);
      if (!soloFrozen) this.renderer.update(dt, this.time, cam, this.snap);
      this.updateLiveHud(soloFrozen ? 0 : dt, cam);
    }
    requestAnimationFrame(this.boundFrame);
  }

  updateLiveHud(dt, cam) {
    const now = performance.now();
    // Countdown
    const cdEl = $('countdown');
    let cdActive = false;
    if (this.snap && this.snap.cd >= 0) {
      cdActive = true;
      const remaining = Math.max(0, this.snap.cd - (now - this.snapAt));
      const secs = Math.ceil(remaining / 1000);
      $('countdown-time').textContent = String(secs).padStart(2, '0');
      cdEl.classList.remove('hidden');
      if (secs !== this.lastSecond) {
        this.lastSecond = secs;
        if (secs <= 10 && secs > 0) this.audio.play('tick', { vol: 1 });
      }
    } else {
      cdEl.classList.add('hidden');
      if (this.alarmOn) this.setAlarm(false);
    }

    // Prompt + hold progress
    const target = this.alive ? this.computeInteractTarget() : null;
    const promptEl = $('prompt');
    const progWrap = $('progress-wrap');
    const progFill = $('progress-fill');
    if (target && target.label) {
      promptEl.textContent = target.label;
      promptEl.classList.remove('hidden');
      promptEl.classList.toggle('blocked', !!target.blocked);
      promptEl.classList.toggle('hint', target.kind === 'hint');
      this.$game.classList.toggle('target', !target.blocked && target.kind !== 'hint');
      if (target.hold && !target.blocked && this.interactProgress > 0) {
        progWrap.classList.remove('hidden');
        progFill.style.width = Math.min(100, (this.interactProgress / target.hold) * 100) + '%';
      } else {
        progWrap.classList.add('hidden');
      }
    } else {
      promptEl.classList.add('hidden');
      progWrap.classList.add('hidden');
      this.$game.classList.remove('target');
    }

    // Hack / death banner
    const warn = $('hack-warning');
    const msgs = [];
    if (!this.alive) msgs.push('YOU ARE DEAD — AWAITING SQUAD');
    else {
      if (this.lampHack) msgs.push('SUIT DAMAGE: HEADLAMP FLICKERING');
      if (this.trackerHack) msgs.push('SUIT DAMAGE: MOTION TRACKER OFFLINE');
      const fl = this.flashlightInfo();
      if (fl.item && !fl.usable) msgs.push('FLASHLIGHT BROKEN — NO LIGHT');
    }
    if (msgs.length) { warn.textContent = msgs.join(' // '); warn.classList.remove('hidden'); }
    else warn.classList.add('hidden');

    // Throttled DOM updates
    this.hudAccum += dt;
    if (this.hudAccum >= 0.2) {
      this.hudAccum = 0;
      this.updateSlowHud();
    }
    this.minimapAccum += dt;
    if (this.minimapAccum >= 0.066) {
      this.minimapAccum = 0;
      this.drawMinimap(cdActive);
    }
  }

  updateSlowHud() {
    if (!this.snap) return;
    const snap = this.snap;
    // Sector list
    const sl = $('sector-list');
    sl.textContent = '';
    const overload = snap.cd >= 0;
    for (const s of SECTOR_DEFS) {
      const row = document.createElement('div');
      const on = !!snap.pw[s.id];
      const cls = on ? (overload ? 'over' : 'on') : '';
      row.className = 'sector-row ' + cls;
      const name = document.createElement('span'); name.textContent = s.name;
      const st = document.createElement('span'); st.className = 'st';
      st.textContent = !on ? 'OFFLINE' : overload ? 'OVERLOAD' : 'ONLINE';
      row.appendChild(name); row.appendChild(st);
      sl.appendChild(row);
    }
    // Terminal pips
    const pips = $('term-pips');
    pips.textContent = '';
    for (let i = 0; i < 4; i++) {
      const sp = document.createElement('span');
      sp.textContent = i < snap.tm ? '◆' : '◇';
      sp.className = i < snap.tm ? 'done' : 'off';
      pips.appendChild(sp);
    }
    // Phase hint
    let hint = '';
    if (!this.missionStarted) hint = `PULL THE HATCH LEVER INSIDE THE SHUTTLE TO OPEN THE DOOR AND ENTER THE SHIP`;
    else if (snap.cd >= 0) hint = `RUN BACK TO THE SHUTTLE. HOLD [${keyLabel(this.keybinds().interact)}] ON THE UNDOCK LEVER INSIDE THE SHUTTLE.`;
    else if (snap.tm > 0) hint = `REACTOR CORE UNSEALED. ${4 - snap.tm} COOLING TERMINAL(S) LEFT.`;
    else if (!snap.pw[4]) hint = 'FLIP SECTOR BREAKERS (HOLD R) TO RESTORE POWER AND UNLOCK BULKHEADS TOWARD THE CORE.';
    else hint = 'ENTER THE REACTOR CORE AND DISABLE ALL 4 COOLING TERMINALS.';
    $('phase-hint').textContent = hint;

    // Squad panel
    const squad = $('squad-panel');
    squad.textContent = '';
    for (const row of snap.p) {
      const [id, , , , , hp, armor, alive, , , , , , kills, connected] = row;
      const d = document.createElement('div');
      let cls = 'squad-row';
      if (id === this.selfId) cls += ' me';
      if (!alive) cls += ' dead';
      if (alive && !connected) cls += ' disc';
      d.className = cls;
      const nm = document.createElement('span'); nm.className = 'sq-name';
      nm.textContent = (this.playersMeta.get(id) || 'MARINE') + (id === this.selfId ? ' (YOU)' : '');
      const hpEl = document.createElement('span'); hpEl.className = 'sq-hp';
      hpEl.textContent = alive ? `HP ${Math.max(0, Math.round(hp))}${armor ? ' / A' + Math.round(armor) : ''} // K${kills}` : (!connected ? 'MIA' : 'KIA');
      d.appendChild(nm); d.appendChild(hpEl);
      squad.appendChild(d);
    }
    // Backpack panel refresh if open (items may have changed)
    if (this.bpOpen) this.refreshBackpackPanel();
    this.updateWeaponHud();
  }

  drawMinimap(cdActive) {
    const canvas = $('minimap');
    const ctx = canvas.getContext('2d');
    const m = this.map;
    const size = canvas.width;
    const cs = size / m.w;
    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = '#070a0e';
    ctx.fillRect(0, 0, size, size);
    const overload = this.snap && this.snap.cd >= 0;
    for (let y = 0; y < m.h; y++) {
      for (let x = 0; x < m.w; x++) {
        if (m.tiles[y * m.w + x] !== 1) continue;
        const sec = this.sectorOfCellAt(x, y);
        const on = this.pow[sec];
        let col;
        if (!on) col = '#1b222d';
        else if (overload) col = '#4a2a25';
        else col = '#2f3d4e';
        ctx.fillStyle = col;
        ctx.fillRect(x * cs, y * cs, cs + 0.5, cs + 0.5);
      }
    }
    // doors
    for (let i = 0; i < m.doors.length; i++) {
      const d = m.doors[i];
      ctx.fillStyle = this.doors[i] ? '#4f9a6a' : '#a03828';
      ctx.fillRect(d.x * cs, d.y * cs, cs, cs);
    }
    // alien vents
    ctx.fillStyle = '#7a5fb0';
    for (const v of this.vents) ctx.fillRect(v.x * cs + 1, v.y * cs + 1, cs - 1, cs - 1);
    // breakers
    for (const b of m.breakers) {
      if (this.pow[b.sector]) continue;
      ctx.fillStyle = '#ffb347';
      ctx.fillRect(b.x * cs, b.y * cs, cs, cs);
    }
    // terminals
    for (const t of m.terminals) {
      ctx.fillStyle = this.termDisabled.has(t.id) ? '#4a4a4a' : '#22d6e0';
      ctx.fillRect(t.x * cs, t.y * cs, cs, cs);
    }
    // Extraction point (shuttle hatch lever) — white dot
    {
      const lv = m.shuttle.lever;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(lv.x * cs + cs / 2, lv.y * cs + cs / 2, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    // reactor
    ctx.fillStyle = overload ? '#ff3a2a' : '#22a0b0';
    ctx.fillRect(m.reactor.x * cs, m.reactor.y * cs, cs * 2, cs * 2);

    // Player arrow
    const px = (this.pos.x / m.tile) * cs, pz = (this.pos.z / m.tile) * cs;
    const ang = this.yaw;
    ctx.save();
    ctx.translate(px, pz);
    // map orientation: forward = (-sin yaw, -cos yaw) → screen (x, z)
    ctx.rotate(-ang);
    ctx.fillStyle = '#ffcc00';
    ctx.beginPath();
    ctx.moveTo(0, -5); ctx.lineTo(3.6, 4); ctx.lineTo(0, 2); ctx.lineTo(-3.6, 4);
    ctx.closePath(); ctx.fill();
    ctx.restore();

    // Teammates
    if (this.snap) {
      for (const row of this.snap.p) {
        if (row[0] === this.selfId || !row[7]) continue;
        const tx = (row[1] / m.tile) * cs, tz = (row[2] / m.tile) * cs;
        ctx.save();
        ctx.translate(tx, tz);
        ctx.rotate(-row[3]);
        ctx.fillStyle = '#55ff99';
        ctx.beginPath();
        ctx.moveTo(0, -4.4); ctx.lineTo(3.2, 3.6); ctx.lineTo(0, 1.8); ctx.lineTo(-3.2, 3.6);
        ctx.closePath(); ctx.fill();
        ctx.restore();
      }
      // Motion tracker pings
      const hasTracker = this.inv && this.inv.suit && CATALOG[this.inv.suit.def_id] && CATALOG[this.inv.suit.def_id].suit && CATALOG[this.inv.suit.def_id].suit.kind === 'tracker';
      if (hasTracker && !this.trackerHack) {
        ctx.fillStyle = '#ff5a42';
        for (const e of this.snap.e) {
          const d = Math.hypot(e[2] - this.pos.x, e[3] - this.pos.z);
          if (d > 16) continue;
          ctx.fillRect((e[2] / m.tile) * cs - 1.5, (e[3] / m.tile) * cs - 1.5, 3, 3);
        }
      }
    }
  }

  sectorOfCellAt(x, y) {
    if (this._sectorGrid && this._sectorGridW === this.map.w) {
      return this._sectorGrid[y * this.map.w + x];
    }
    const m = this.map;
    const grid = new Int8Array(m.w * m.h);
    for (let yy = 0; yy < m.h; yy++) for (let xx = 0; xx < m.w; xx++) {
      let best = 1e9, sec = 0;
      for (const r of m.rooms) {
        const d = Math.abs(r.cx - xx) + Math.abs(r.cy - yy);
        if (d < best) { best = d; sec = r.sector; }
      }
      grid[yy * m.w + xx] = sec;
    }
    this._sectorGrid = grid;
    this._sectorGridW = m.w;
    return grid[y * m.w + x];
  }

  // ---------------- End / errors ----------------
  onEnd(msg) {
    this.ended = true;
    this._soloPauseSent = false;
    this._soloPauseClientAt = 0;
    if (this._optionsCleanup) { this._optionsCleanup(); this._optionsCleanup = null; }
    if (this._lootDragCancel) { this._lootDragCancel(); this._lootDragCancel = null; }
    this.optionsOpen = false;
    this.setAlarm(false);
    this.audio.stopAllLoops();
    if (document.pointerLockElement) document.exitPointerLock();
    $('hud').classList.add('hidden');
    $('inventory-modal').classList.add('hidden');
    $('options-modal').classList.add('hidden');
    $('overlay-pause').classList.add('hidden');
    const res = msg.yourResult || {};
    const extracted = !!res.extracted;
    let title;
    if (extracted) title = 'EXTRACTED';
    else if (res.reason === 'VAPORIZED' || msg.cause === 'DETONATED') title = 'VAPORIZED';
    else if (res.reason === 'LEFT BEHIND') title = 'LEFT BEHIND';
    else if (res.reason === 'MIA') title = 'MISSING IN ACTION';
    else if (res.reason === 'SERVER_SHUTDOWN') title = 'SERVER SHUTDOWN';
    else title = 'KILLED IN ACTION';
    const titleEl = $('end-title');
    titleEl.textContent = title;
    titleEl.style.color = extracted ? '#7fe0a0' : '#ff6a55';
    $('end-sub').textContent = `SHIP SEED ${msg.seed || ''} // CAUSE: ${msg.cause || 'UNKNOWN'} // ROOM ${this.code}`;
    const body = $('end-body');
    body.textContent = '';
    const mkRow = (cls, name, val) => {
      const d = document.createElement('div');
      d.className = 'end-row ' + cls;
      const n = document.createElement('span'); n.className = 'nm'; n.textContent = name;
      const v = document.createElement('span'); v.className = 'vl'; v.textContent = val;
      d.appendChild(n); d.appendChild(v);
      body.appendChild(d);
    };
    mkRow('', 'OUTCOME', res.reason || (extracted ? 'EXTRACTED' : 'KIA'));
    mkRow('', 'XENOS KILLED', String(res.kills || 0));
    for (const it of res.itemsReturned || []) {
      const itDef = CATALOG[it.def_id];
      const itVal = itDef && itDef.weapon ? `AMMO TYPE ${itDef.weapon.ammoType.toUpperCase()}`
        : itDef && itDef.ammo ? `AMMO ${it.ammo_count ?? 0}/${ammoBoxMax(itDef)}`
        : `${Math.round(it.durability)}% COND`;
      mkRow('', `SECURED: ${it.name}`, itVal);
    }
    for (const it of res.itemsSold || []) {
      mkRow('', `LOCKER OVERFLOW SOLD: ${it.name}`, `+${it.value} CR`);
    }
    if (res.credited) mkRow('', 'OVERFLOW CREDITED', `+${res.credited} CR`);
    if (res.starterPack) mkRow('', 'STARTER PACK ISSUED', 'Anti-softlock loadout delivered to base');
    if (!extracted) mkRow('', 'LOADOUT', 'LOST TO THE DERELICT');
    // Other squad results
    if (msg.results) {
      for (const [pid, r] of Object.entries(msg.results)) {
        if (pid === this.selfId) continue;
        const name = this.playersMeta.get(pid) || 'MARINE';
        mkRow(r.extracted ? 'out-extracted' : 'out-kia', `${name}: ${r.reason || (r.extracted ? 'EXTRACTED' : 'KIA')}`, r.extracted ? `+${(r.itemsReturned || []).length} ITEMS` : 'LOST');
      }
    }
    const sum = document.createElement('div');
    sum.className = 'end-summary';
    const left = document.createElement('span'); left.textContent = 'CREDITS BALANCE';
    const right = document.createElement('b'); right.textContent = `${res.credits ?? 0} CR`;
    sum.appendChild(left); sum.appendChild(right);
    body.appendChild(sum);
    const note = document.createElement('div');
    note.className = 'end-note';
    note.textContent = extracted
      ? 'Extracted gear has been secured in your Personal Locker. Sell salvage at the Quartermaster.'
      : 'Everything brought in was lost. If you have no weapons left, a free Starter Pack has been issued at base.';
    body.appendChild(note);
    $('overlay-end').classList.remove('hidden');
  }

  showError(title, desc, reconnect = false) {
    this.setAlarm(false);
    this.audio.stopAllLoops();
    if (this.ended) return;
    this.ended = true;
    this._soloPauseSent = false;
    this._soloPauseClientAt = 0;
    if (this._optionsCleanup) { this._optionsCleanup(); this._optionsCleanup = null; }
    if (this._lootDragCancel) { this._lootDragCancel(); this._lootDragCancel = null; }
    this.optionsOpen = false;
    if (document.pointerLockElement) document.exitPointerLock();
    $('hud').classList.add('hidden');
    $('overlay-start').classList.add('hidden');
    $('overlay-pause').classList.add('hidden');
    $('overlay-end').classList.add('hidden');
    $('inventory-modal').classList.add('hidden');
    $('options-modal').classList.add('hidden');
    $('err-title').textContent = title;
    $('err-desc').textContent = desc;
    const btn = $('err-btn');
    // Reconnect button (dedicated button so CSP-safe, no dynamic script)
    let rc = $('err-reconnect');
    if (!rc) {
      rc = document.createElement('button');
      rc.id = 'err-reconnect';
      rc.className = 'btn';
      rc.textContent = 'RECONNECT';
      rc.style.marginRight = '8px';
      btn.parentNode.insertBefore(rc, btn);
    }
    rc.classList.toggle('hidden', !reconnect);
    if (reconnect) {
      const p = this.net;
      const path = this.wsPath;
      rc.onclick = () => {
        rc.classList.add('hidden');
        $('overlay-error').classList.add('hidden');
        this.ended = false;
        this.welcome = false;
        this.deathBannerShown = false;
        this._hadWelcome = false;
        $('hud').classList.remove('hidden');
        // Reconnect within the 30s hold window
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        p.connect(proto + '//' + location.host + path).catch(() => {
          this.showError('CONNECTION LOST', 'Reconnect failed. The hold window may have expired.', false);
        });
      };
    }
    $('overlay-error').classList.remove('hidden');
  }
}
