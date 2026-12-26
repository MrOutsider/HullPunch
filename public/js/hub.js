// Base hub UI: loadout, personal locker, quartermaster store, deploy, rankings, system.
import { CATALOG, sellValue, itemWeight, isWeapon, isSuitModule, isArmorModule, isAmmo, isConsumable, totalAmmoFor, ammoBoxMax } from '/shared/items.js';
import { BACKPACK_GRID_W, BACKPACK_GRID_H, BACKPACK_CELLS, BACKPACK_WEIGHT, LOCKER_GRID_W, SECTOR_DEFS } from '/shared/constants.js';
import { footprint, cellsUsed } from '/shared/grid.js';
import { GridPanel } from '/js/grid.js';
import { iconEl } from '/js/icons.js';
import { renderSettings } from '/js/options.js';
import { getKeybinds } from '/js/keybinds.js';

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = text;
  return e;
}
function btn(label, cls, fn) {
  const b = el('button', 'btn' + (cls ? ' ' + cls : ''), label);
  b.addEventListener('click', fn);
  return b;
}

export class Hub {
  constructor(app, { profile, activeRoom, constants, catalog, settings, activeRaid }) {
    this.app = app;
    this.profile = profile;
    this.activeRoom = activeRoom || null;
    this.activeRaid = activeRaid || null;
    this.constants = constants;
    this.catalog = catalog;
    this.settings = settings;
    this.tab = 'loadout';
    this.pendingCoop = null; // { code, ws, seed }
    this.leaderboard = null;
    this.joinCodePrefill = '';
    this.hostFF = true;
  }

  setProfile(profile) {
    this.profile = profile;
    this.app.profile = profile;
    this.render();
  }

  showMsg(text, bad = false) {
    const m = document.getElementById('hub-msg');
    m.textContent = text || '';
    m.classList.toggle('hidden', !text);
    m.classList.toggle('bad', !!bad && !!text);
  }

  clearGrids() {
    if (this.grids) for (const g of this.grids) g.destroy();
    this.grids = [];
  }

  render() {
    this.clearGrids();
    this.renderHeader();
    this.renderTabs();
    this.renderContent();
  }

  renderHeader() {
    const h = document.getElementById('hub-header');
    h.textContent = '';
    const logo = el('div', 'logo'); logo.appendChild(document.createTextNode('HULL')); const sp = el('span', '', 'PUNCH'); logo.appendChild(sp);
    h.appendChild(logo);
    const p = this.profile;
    const stat = (label, val, cls) => {
      const d = el('div', 'hud-stat' + (cls ? ' ' + cls : ''));
      d.appendChild(el('span', '', label));
      d.appendChild(el('b', '', val));
      return d;
    };
    const spacer = el('div', 'spacer');
    h.appendChild(spacer);
    h.appendChild(stat('MARINE', p.player.handle));
    h.appendChild(stat('EXTRACTIONS', String(p.player.extractions)));
    h.appendChild(stat('KIA', String(p.player.deaths)));
    h.appendChild(stat('KILLS', String(p.player.kills)));
    h.appendChild(stat('CREDITS', `${p.player.credits} CR`, 'credits'));
    const out = btn('LOGOUT', '', () => this.app.logout());
    h.appendChild(out);
  }

  renderTabs() {
    const nav = document.getElementById('hub-tabs');
    nav.textContent = '';
    const tabs = [
      ['loadout', 'LOADOUT'], ['locker', 'LOCKER'], ['store', 'QUARTERMASTER'],
      ['deploy', 'DEPLOY'], ['rankings', 'RANKINGS'], ['system', 'SYSTEM'],
    ];
    for (const [id, label] of tabs) {
      const b = el('button', 'tab-btn' + (this.tab === id ? ' active' : ''), label);
      b.addEventListener('click', () => {
        this.tab = id;
        this.renderTabs();
        this.renderContent();
        if (id === 'rankings') this.loadLeaderboard();
      });
      nav.appendChild(b);
    }
  }

  renderContent() {
    if (this._sysCleanup) { this._sysCleanup(); this._sysCleanup = null; }
    this.clearGrids();
    const c = document.getElementById('hub-content');
    c.textContent = '';
    if (this.activeRaid && this.activeRaid.code && !this.pendingCoop) {
      const bar = el('div', 'panel');
      bar.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:14px;margin-bottom:14px;border-color:#b8741e';
      bar.appendChild(el('div', '', `ACTIVE RAID ${this.activeRaid.code} // YOUR MARINE IS HOLDING POSITION — RECONNECT`));
      bar.appendChild(btn('RECONNECT', 'primary', () => this.app.startGame(`/ws?room=${this.activeRaid.code}`, this.activeRaid.code)));
      c.appendChild(bar);
    }
    if (this.tab === 'loadout') this.renderLoadout(c);
    else if (this.tab === 'locker') this.renderLocker(c);
    else if (this.tab === 'store') this.renderStore(c);
    else if (this.tab === 'deploy') this.renderDeploy(c);
    else if (this.tab === 'rankings') this.renderRankings(c);
    else if (this.tab === 'system') this.renderSystem(c);
  }

  // ---------- Item cards ----------
  itemCard(item, { actions = [], showSell = false } = {}) {
    const def = CATALOG[item.def_id];
    if (!def) return el('div');
    const card = el('div', 'item-card cat-' + def.category);
    const head = el('div', 'ic-head');
    const headLeft = el('div', 'ic-head-left');
    headLeft.appendChild(iconEl(item.def_id, { size: 28, cls: 'ic-icon' }));
    headLeft.appendChild(el('div', 'ic-name', def.name));
    head.appendChild(headLeft);
    head.appendChild(el('div', 'ic-cat', def.category));
    card.appendChild(head);
    const desc = el('div', 'ic-desc', def.desc);
    card.appendChild(desc);
    const meta = el('div', 'ic-meta');
    const bits = [];
    if (def.weapon) bits.push(`DMG ${def.weapon.dmg}${def.weapon.pellets > 1 ? 'x' + def.weapon.pellets : ''} // RATE ${def.weapon.rate}/s // AMMO TYPE ${def.weapon.ammoType.toUpperCase()}`);
    if (def.suit) bits.push(def.suit.kind === 'armor' ? `ARMOR +${def.suit.armor}` : def.suit.kind === 'flashlight' ? 'HEADLAMP' : 'MOTION TRACKER');
    if (def.ammo) bits.push(`AMMO BOX ${item.ammo_count ?? def.ammo.amount}/${def.ammo.amount} ${def.ammo.ammoType.toUpperCase()}`);
    if (def.consumable) bits.push(def.consumable.heal ? `HEAL +${def.consumable.heal}` : `LIGHT ${def.consumable.flare}s`);
    bits.push(`${def.weight}wt // ${def.w}x${def.h} cells`);
    if (item.durability < 100) bits.push(`COND ${Math.round(item.durability)}%`);
    if (showSell) bits.push(`SELL ${sellValue(item)} CR`);
    meta.textContent = bits.join(' // ');
    card.appendChild(meta);
    if (actions.length) {
      const row = el('div', 'ic-actions');
      for (const a of actions) row.appendChild(a);
      card.appendChild(row);
    }
    return card;
  }

  async move(instanceId, dest) {
    this.showMsg('');
    const res = await this.app.api('/api/equip', { instanceId, dest });
    if (res.error) { this.showMsg(this.errText(res.error), true); return; }
    this.setProfile(res.profile);
  }

  errText(code) {
    const map = {
      LOCKED_IN_RAID: 'Deployment lock active: finish or reconnect to your raid first.',
      LOCKER_FULL: 'Locker is full. Sell or upgrade capacity.',
      BACKPACK_FULL: 'Backpack cannot hold it (grid full or 30 weight limit).',
      NO_SPACE: 'No room there — rearrange the grid or drop something first.',
      WRONG_SLOT: 'Wrong slot for that item.',
      NO_WEAPON: 'You must deploy with at least one equipped weapon.',
      NO_CREDITS: 'Not enough credits.',
      MAX_UPGRADE: 'Locker is already maxed.',
      NOT_FOUND: 'Item not found.',
      BAD_HANDLE: 'Callsign must be 3-16 chars: A-Z 0-9 _ -',
      ROOM_NOT_FOUND: 'No such room. It may have ended.',
      ROOM_FULL: 'That squad is full (4 max).',
      BUSY: 'Server is at capacity, try again shortly.',
      RATE_LIMITED: 'Slow down a moment.',
    };
    return map[code] || ('Error: ' + code);
  }

  // ---------- LOADOUT ----------
  renderLoadout(root) {
    const p = this.profile;
    if (p.locked) {
      const warn = el('div', 'hub-msg bad', 'DEPLOYMENT LOCK: your gear is currently committed to an active raid. Finish the raid or reconnect.');
      root.appendChild(warn);
    }
    const cols = el('div', 'hub-cols');
    const left = el('div');
    const right = el('div');

    left.appendChild(el('div', 'section-title', 'EQUIPPED'));
    const slotsWrap = el('div', 'hub-grid');
    const slotDefs = [
      ['weapon1', 'WEAPON SLOT 1', p.equipped.w1, isWeapon],
      ['weapon2', 'WEAPON SLOT 2', p.equipped.w2, isWeapon],
      ['suit', 'SUIT / UTILITY', p.equipped.suit, isSuitModule],
      ['armor', 'ARMOR', p.equipped.armor, isArmorModule],
    ];
    for (const [dest, label, item, check] of slotDefs) {
      const box = el('div', 'slot-box' + (item ? ' filled' : '') + (item ? ' draggable' : ''));
      box.dataset.hpDrop = dest;
      if (item) {
        box.title = 'Drag to the backpack grid to unequip';
        box.addEventListener('pointerdown', (e) => this.startEquipDrag(e, dest, item, bpPanel, lPanel));
      }
      box.appendChild(el('div', 'slot-label', label));
      if (item) {
        const def = CATALOG[item.def_id];
        const nameRow = el('div', 'slot-name-row cat-' + def.category);
        nameRow.appendChild(iconEl(item.def_id, { size: 22, cls: 'slot-icon' }));
        nameRow.appendChild(el('div', 'slot-name', def.name));
        box.appendChild(nameRow);
        let sub = '';
        if (def.weapon) sub = `AMMO ${totalAmmoFor(p.backpack, def.weapon.ammoType)} ${def.weapon.ammoType.toUpperCase()} // ${item.durability < 100 ? 'COND ' + Math.round(item.durability) + '%' : 'PRISTINE'}`;
        else if (def.suit) sub = def.suit.kind === 'armor' ? `ARMOR +${def.suit.armor}` : def.suit.kind === 'flashlight' ? 'HEADLAMP RIG' : 'MOTION TRACKER';
        box.appendChild(el('div', 'slot-sub', sub));
        const acts = el('div', 'ic-actions');
        acts.appendChild(btn('TO LOCKER', 'small', () => this.move(item.instance_id, 'locker')));
        acts.appendChild(btn('TO PACK', 'small', () => this.move(item.instance_id, 'backpack')));
        box.appendChild(acts);
      } else {
        box.appendChild(el('div', 'slot-sub', 'empty'));
      }
      slotsWrap.appendChild(box);
    }
    left.appendChild(slotsWrap);

    left.appendChild(el('div', 'section-title', 'BACKPACK (DEPLOY WITH YOU)'));
    const bpCells = p.backpackCells;
    const bpWeight = p.backpackWeight;
    const cap = el('div', 'capacity-bar' + (bpCells > BACKPACK_CELLS || bpWeight > BACKPACK_WEIGHT ? ' over' : ''));
    const capFill = el('div'); capFill.style.width = Math.min(100, (bpWeight / BACKPACK_WEIGHT) * 100) + '%';
    cap.appendChild(capFill);
    left.appendChild(el('div', 'ic-meta', `GRID ${bpCells}/${BACKPACK_CELLS} CELLS // WEIGHT ${bpWeight}/${BACKPACK_WEIGHT}`));
    left.appendChild(cap);
    left.appendChild(el('div', 'tiny', 'Drag items onto weapon, utility or armor slots to equip, or drag equipped gear into the pack to unequip. Drag items between the backpack and locker grids to move them. Right-click or the interact key rotates. Click an item for actions.'));
    const bpDetail = el('div', 'grid-detail');
    const bpPanel = new GridPanel({
      w: BACKPACK_GRID_W, h: BACKPACK_GRID_H, items: p.backpack,
      onSelect: (it) => this.renderDetail(bpDetail, it, 'backpack'),
      onMove: (it, gx, gy, rot) => this.gridMove(it, 'backpack', gx, gy, rot),
      onDropSlot: (it, slot) => this.dropOnSlot(it, slot),
      onCrossGrid: (it, gridEl, ev, rot) => this.crossGridMove(it, gridEl, ev, rot, bpPanel, lPanel),
      rotateCode: getKeybinds(this.settings.keybinds).interact,
    });
    this.grids.push(bpPanel);
    const bpEl = bpPanel.render();
    bpEl.dataset.hpGrid = 'backpack';
    left.appendChild(bpEl);
    left.appendChild(bpDetail);

    right.appendChild(el('div', 'section-title', `PERSONAL LOCKER — ${p.lockerUsed}/${p.player.lockerSlotsMax} CELLS`));
    right.appendChild(el('div', 'tiny', 'Drag to rearrange, or drag items over to the backpack grid to pack them. Click an item for actions.'));
    const lDetail = el('div', 'grid-detail');
    const lg = p.lockerGrid || { w: LOCKER_GRID_W, h: 3 };
    const lPanel = new GridPanel({
      w: lg.w, h: lg.h, items: p.locker,
      onSelect: (it) => this.renderDetail(lDetail, it, 'locker'),
      onMove: (it, gx, gy, rot) => this.gridMove(it, 'locker', gx, gy, rot),
      onCrossGrid: (it, gridEl, ev, rot) => this.crossGridMove(it, gridEl, ev, rot, bpPanel, lPanel),
      rotateCode: getKeybinds(this.settings.keybinds).interact,
    });
    this.grids.push(lPanel);
    const lEl = lPanel.render();
    lEl.dataset.hpGrid = 'locker';
    right.appendChild(lEl);
    right.appendChild(lDetail);
    if (!p.locker.length) right.appendChild(el('div', 'tiny', 'Locker empty. Loot lockers in the derelict and extract to fill it.'));
    cols.appendChild(left); cols.appendChild(right);
    root.appendChild(cols);
  }

  // Drag an item out of one grid and drop it on the other (locker <-> backpack).
  // The server re-validates space, weight and slot rules; errors re-render the hub.
  crossGridMove(item, targetGridEl, ev, rot, bpPanel, lPanel) {
    const which = targetGridEl.dataset.hpGrid;
    const panel = which === 'backpack' ? bpPanel : lPanel;
    if (!panel) return;
    const dest = which === 'backpack' ? 'backpack' : 'locker';
    const cell = panel.cell || 40;
    const f = footprint(item.def_id, rot);
    const rect = targetGridEl.getBoundingClientRect();
    let gx = Math.round((ev.clientX - rect.left) / cell - f.w / 2);
    let gy = Math.round((ev.clientY - rect.top) / cell - f.h / 2);
    gx = Math.max(0, Math.min(panel.gw - f.w, gx));
    gy = Math.max(0, Math.min(panel.gh - f.h, gy));
    this.gridMove(item, dest, gx, gy, rot);
  }

  dropOnSlot(item, slot) {
    const def = CATALOG[item.def_id];
    if (!def) return;
    const ok = (slot === 'weapon1' || slot === 'weapon2') ? isWeapon(def)
      : slot === 'suit' ? isSuitModule(def)
      : slot === 'armor' ? isArmorModule(def) : false;
    if (!ok) { this.showMsg('WRONG SLOT FOR THAT ITEM.', true); return; }
    this.move(item.instance_id, slot);
  }

  startEquipDrag(e, slot, item, bpPanel, lPanel) {
    if (e.button !== 0 || (e.target && e.target.closest && e.target.closest('button'))) return;
    const def = CATALOG[item.def_id];
    e.preventDefault();
    const ghost = el('div', 'equip-drag-ghost');
    ghost.appendChild(iconEl(item.def_id, { size: 18 }));
    ghost.appendChild(document.createTextNode(def ? def.name.toUpperCase() : 'ITEM'));
    document.body.appendChild(ghost);
    const place = (ev) => { ghost.style.left = ev.clientX + 'px'; ghost.style.top = ev.clientY + 'px'; };
    place(e);
    let hoverGrid = null;
    const move = (ev) => {
      place(ev);
      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      const gridEl = under && under.closest ? under.closest('[data-hp-grid]') : null;
      if (gridEl !== hoverGrid) {
        if (hoverGrid) hoverGrid.classList.remove('drag-over');
        hoverGrid = gridEl;
        if (hoverGrid) hoverGrid.classList.add('drag-over');
      }
    };
    const up = (ev) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      ghost.remove();
      if (hoverGrid) hoverGrid.classList.remove('drag-over');
      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      const gridEl = under && under.closest ? under.closest('[data-hp-grid]') : null;
      if (!gridEl) return;
      const which = gridEl.dataset.hpGrid;
      const panel = which === 'backpack' ? bpPanel : lPanel;
      if (!panel) return;
      const dest = which === 'backpack' ? 'backpack' : 'locker';
      const cell = panel.cell || 48;
      const f = footprint(item.def_id, 0);
      const rect = gridEl.getBoundingClientRect();
      let gx = Math.round((ev.clientX - rect.left) / cell - f.w / 2);
      let gy = Math.round((ev.clientY - rect.top) / cell - f.h / 2);
      gx = Math.max(0, Math.min(panel.gw - f.w, gx));
      gy = Math.max(0, Math.min(panel.gh - f.h, gy));
      this.gridMove(item, dest, gx, gy, 0);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  // Detail card + action buttons for the selected grid item.
  renderDetail(box, item, where) {
    box.textContent = '';
    if (!item) {
      box.appendChild(el('div', 'tiny', 'No item selected.'));
      return;
    }
    const def = CATALOG[item.def_id];
    if (!def) return;
    const acts = [];
    if (where === 'locker') {
      if (isWeapon(def)) {
        acts.push(btn('W1', 'small', () => this.move(item.instance_id, 'weapon1')));
        acts.push(btn('W2', 'small', () => this.move(item.instance_id, 'weapon2')));
      } else if (isArmorModule(def)) {
        acts.push(btn('ARMOR', 'small', () => this.move(item.instance_id, 'armor')));
      } else if (isSuitModule(def)) {
        acts.push(btn('SUIT', 'small', () => this.move(item.instance_id, 'suit')));
      }
      acts.push(btn('PACK', 'small', () => this.move(item.instance_id, 'backpack')));
      acts.push(btn(`SELL ${sellValue(item)}CR`, 'small danger', () => this.sell(item.instance_id)));
    } else {
      acts.push(btn('TO LOCKER', 'small', () => this.move(item.instance_id, 'locker')));
      if (isWeapon(def) || isSuitModule(def) || isArmorModule(def)) acts.push(btn('EQUIP', 'small', () => this.equipBest(item)));
    }
    box.appendChild(this.itemCard(item, { actions: acts }));
  }

  async gridMove(item, dest, gx, gy, rot) {
    this.showMsg('');
    const res = await this.app.api('/api/grid/move', { instanceId: item.instance_id, dest, gx, gy, rot: rot ? 1 : 0 });
    if (res.error) { this.showMsg(this.errText(res.error), true); this.render(); return; }
    this.setProfile(res.profile);
  }

  equipBest(item) {
    const def = CATALOG[item.def_id];
    if (isWeapon(def)) this.move(item.instance_id, this.profile.equipped.w1 ? 'weapon2' : 'weapon1');
    else if (isArmorModule(def)) this.move(item.instance_id, 'armor');
    else if (isSuitModule(def)) this.move(item.instance_id, 'suit');
    else this.showMsg('That item cannot be equipped. Use it in the backpack panel in raid.', true);
  }

  // ---------- LOCKER ----------
  renderLocker(root) {
    const p = this.profile;
    const title = el('div', 'section-title', `PERSONAL LOCKER — ${p.lockerUsed}/${p.player.lockerSlotsMax} CELLS`);
    root.appendChild(title);
    const capBar = el('div', 'capacity-bar');
    const fill = el('div'); fill.style.width = Math.min(100, (p.lockerUsed / p.player.lockerSlotsMax) * 100) + '%';
    capBar.appendChild(fill); root.appendChild(capBar);
    const row = el('div', 'ic-actions');
    row.style.margin = '10px 0 14px';
    const up = btn(`UPGRADE +1 ROW / +${this.constants.LOCKER_SLOT_STEP} CELLS (${this.constants.LOCKER_UPGRADE_COST} CR)`, 'primary', async () => {
      const res = await this.app.api('/api/store/upgrade', {});
      if (res.error) return this.showMsg(this.errText(res.error), true);
      this.setProfile(res.profile);
      this.showMsg('Locker capacity upgraded — a new row is available.');
    });
    if (p.player.lockerSlotsMax >= this.constants.LOCKER_MAX_SLOTS) up.disabled = true;
    row.appendChild(up);
    root.appendChild(row);
    root.appendChild(el('div', 'tiny', 'Tetris-style stowage: drag items to pack the grid tightly. Right-click or R rotates an item. Click an item for actions.'));
    const detail = el('div', 'grid-detail');
    const lg = p.lockerGrid || { w: LOCKER_GRID_W, h: 3 };
    const panel = new GridPanel({
      w: lg.w, h: lg.h, items: p.locker, cellSize: 46,
      onSelect: (it) => this.renderDetail(detail, it, 'locker'),
      onMove: (it, gx, gy, rot) => this.gridMove(it, 'locker', gx, gy, rot),
    });
    this.grids.push(panel);
    root.appendChild(panel.render());
    root.appendChild(detail);
    if (!p.locker.length) root.appendChild(el('div', 'tiny', 'No items in locker.'));
  }

  async sell(instanceId) {
    const res = await this.app.api('/api/store/sell', { instanceId });
    if (res.error) return this.showMsg(this.errText(res.error), true);
    this.setProfile(res.profile);
    this.showMsg(`Sold for ${res.value} credits.`);
  }

  // ---------- QUARTERMASTER ----------
  renderStore(root) {
    root.appendChild(el('div', 'section-title', 'QUARTERMASTER — BUY GEAR'));
    root.appendChild(el('div', 'tiny', 'New gear is delivered pristine to your locker. Sell damaged gear for less at the LOADOUT / LOCKER tabs.'));
    const grid = el('div', 'store-grid');
    grid.style.marginTop = '12px';
    for (const item of this.catalog) {
      if (!item.price || item.price <= 0) continue;
      const card = el('div', 'item-card cat-' + item.category);
      const head = el('div', 'ic-head');
      const headLeft = el('div', 'ic-head-left');
      headLeft.appendChild(iconEl(item.id, { size: 28, cls: 'ic-icon' }));
      headLeft.appendChild(el('div', 'ic-name', item.name));
      head.appendChild(headLeft);
      head.appendChild(el('div', 'price', `${item.price} CR`));
      card.appendChild(head);
      card.appendChild(el('div', 'ic-desc', item.desc));
      const meta = [];
      if (item.weapon) meta.push(`DMG ${item.weapon.dmg}${item.weapon.pellets > 1 ? 'x' + item.weapon.pellets : ''} // RATE ${item.weapon.rate}/s // AMMO TYPE ${item.weapon.ammoType.toUpperCase()}`);
      if (item.suit) meta.push(item.suit.kind === 'armor' ? `ARMOR +${item.suit.armor}` : item.suit.kind);
      if (item.ammo) meta.push(`BOX ${item.ammo.amount} ${item.ammo.ammoType.toUpperCase()} ROUNDS`);
      meta.push(`${item.weight}wt // ${item.w}x${item.h} cells`);
      card.appendChild(el('div', 'ic-meta', meta.join(' // ')));
      const acts = el('div', 'ic-actions');
      const buy = btn(`BUY (${item.price} CR)`, 'small primary', async () => {
        const res = await this.app.api('/api/store/buy', { itemId: item.id, qty: 1 });
        if (res.error) return this.showMsg(this.errText(res.error), true);
        this.setProfile(res.profile);
        this.showMsg(`Purchased ${item.name}.`);
      });
      if (this.profile.player.credits < item.price) buy.disabled = true;
      acts.appendChild(buy);
      card.appendChild(acts);
      grid.appendChild(card);
    }
    root.appendChild(grid);
  }

  // ---------- DEPLOY ----------
  renderDeploy(root) {
    const p = this.profile;
    // Active raid / reconnect
    if (this.activeRaid && this.activeRaid.code && !this.pendingCoop) {
      const box = el('div', 'panel');
      box.style.marginBottom = '14px';
      box.appendChild(el('div', 'section-title', 'ACTIVE RAID FOUND'));
      box.appendChild(el('div', 'tiny', `Room ${this.activeRaid.code} is still holding your marine. Reconnect within the 30s hold window before the ship takes you.`));
      box.appendChild(btn('RECONNECT TO RAID', 'primary', () => this.app.startGame(`/ws?room=${this.activeRaid.code}`, this.activeRaid.code)));
      root.appendChild(box);
    }
    if (p.locked && !(this.activeRaid && this.activeRaid.code)) {
      const box = el('div', 'panel');
      box.style.marginBottom = '14px';
      box.appendChild(el('div', 'section-title', 'DEPLOYMENT LOCK'));
      box.appendChild(el('div', 'tiny', 'Your gear is committed to a raid that is no longer reachable (deploy in progress or server restart recovery). Wait for it to expire or reload.'));
      root.appendChild(box);
    }

    if (this.pendingCoop) {
      const box = el('div', 'panel');
      box.appendChild(el('div', 'section-title', 'SQUAD ROOM READY — GEAR LOCKED'));
      box.appendChild(el('div', 'tiny', 'Share the room code or link with your squad, then enter when ready. Room expires after 20 seconds if nobody enters.'));
      box.appendChild(el('div', 'room-code-display', this.pendingCoop.code));
      const url = `${location.origin}/?room=${this.pendingCoop.code}`;
      const copyRow = el('div', 'join-row');
      const inp = document.createElement('input');
      inp.value = url;
      inp.readOnly = true;
      inp.addEventListener('focus', () => inp.select());
      copyRow.appendChild(inp);
      copyRow.appendChild(btn('COPY', '', async () => {
        try { await navigator.clipboard.writeText(url); this.showMsg('Room link copied.'); }
        catch { inp.select(); this.showMsg('Copy failed — select the link and copy manually.', true); }
      }));
      box.appendChild(copyRow);
      const actRow = el('div', 'ic-actions');
      actRow.style.marginTop = '12px';
      actRow.appendChild(btn('ENTER RAID', 'primary deploy-btn', () => {
        const pc = this.pendingCoop;
        this.pendingCoop = null;
        this.app.startGame(pc.ws, pc.code);
      }));
      actRow.appendChild(btn('CANCEL / RELOAD', '', () => { location.href = '/'; }));
      box.appendChild(actRow);
      root.appendChild(box);
      return;
    }

    const cols = el('div', 'hub-cols');
    const solo = el('div', 'panel');
    solo.appendChild(el('div', 'section-title', 'SOLO RAID'));
    solo.appendChild(el('div', 'tiny', 'Deterministic derelict layout. Power the sectors, disable 4 cooling terminals, trip the self-destruct and sprint back to the Breach Shuttle in 90 seconds.'));
    const hasWeapon = !!(p.equipped.w1 || p.equipped.w2);
    if (!hasWeapon) solo.appendChild(el('div', 'err', 'Equip at least one weapon before deploying.'));
    const soloBtn = btn('▶ DEPLOY SOLO', 'primary deploy-btn', () => this.deploy({ mode: 'solo', friendlyFire: false }));
    soloBtn.style.marginTop = '16px';
    soloBtn.disabled = !hasWeapon || p.locked;
    solo.appendChild(soloBtn);
    const summary = el('div', 'tiny');
    summary.style.marginTop = '14px';
    const eq = [p.equipped.w1, p.equipped.w2].filter(Boolean).map((it) => CATALOG[it.def_id].name).join(' + ') || 'NO WEAPONS';
    summary.textContent = `LOADOUT: ${eq} // SUIT: ${p.equipped.suit ? CATALOG[p.equipped.suit.def_id].name : 'NONE'} // ARMOR: ${p.equipped.armor ? CATALOG[p.equipped.armor.def_id].name : 'NONE'} // PACK ${p.backpackCells}/${BACKPACK_CELLS} CELLS, ${p.backpackWeight}/${BACKPACK_WEIGHT} WT`;
    solo.appendChild(summary);

    const coop = el('div', 'panel');
    coop.appendChild(el('div', 'section-title', 'CO-OP SQUAD (1-4 MARINES)'));
    coop.appendChild(el('div', 'tiny', 'Host a room and share the link, or join with a room code. Friendly fire and sentry turrets can hurt marines — call your lanes.'));
    const ffLabel = el('label', 'check');
    const ff = document.createElement('input');
    ff.type = 'checkbox'; ff.checked = this.hostFF;
    ff.addEventListener('change', () => { this.hostFF = ff.checked; });
    ffLabel.appendChild(ff);
    ffLabel.appendChild(document.createTextNode('Friendly fire enabled (host setting)'));
    ffLabel.style.margin = '12px 0';
    coop.appendChild(ffLabel);
    const hostBtn = btn('HOST CO-OP ROOM', 'primary', () => this.deploy({ mode: 'coop', friendlyFire: this.hostFF }));
    hostBtn.disabled = !hasWeapon || p.locked;
    coop.appendChild(hostBtn);
    coop.appendChild(el('div', 'section-title', 'JOIN BY ROOM CODE'));
    const joinRow = el('div', 'join-row');
    const joinInput = document.createElement('input');
    joinInput.maxLength = 8; joinInput.placeholder = 'ROOM CODE'; joinInput.value = this.joinCodePrefill || '';
    joinInput.autocomplete = 'off'; joinInput.spellcheck = false;
    joinRow.appendChild(joinInput);
    const joinBtn = btn('JOIN', '', () => {
      const code = joinInput.value.trim().toUpperCase();
      if (!/^[A-Z0-9]{4,8}$/.test(code)) return this.showMsg('Enter a valid room code.', true);
      this.deploy({ mode: 'coop', roomCode: code });
    });
    joinBtn.disabled = !hasWeapon || p.locked;
    joinRow.appendChild(joinBtn);
    coop.appendChild(joinRow);
    cols.appendChild(solo); cols.appendChild(coop);
    root.appendChild(cols);
  }

  async deploy(body) {
    this.showMsg('');
    const res = await this.app.api('/api/raid/deploy', body);
    if (res.error) {
      if (res.error === 'LOCKED_IN_RAID' && res.roomCode) {
        // Already deployed to this room: reconnect into it
        this.app.startGame(`/ws?room=${res.roomCode}`, res.roomCode);
        return;
      }
      this.showMsg(this.errText(res.error), true);
      return;
    }
    if (body.mode === 'coop' && !body.roomCode) {
      this.pendingCoop = { code: res.code, ws: res.ws, seed: res.seed };
      this.profile = { ...this.profile, locked: true };
      this.activeRaid = { code: res.code, mode: 'coop', seed: res.seed };
      this.app.profile = this.profile;
      this.app.activeRaid = this.activeRaid;
      this.render();
      return;
    }
    this.app.startGame(res.ws, res.code);
  }

  // ---------- RANKINGS ----------
  renderRankings(root) {
    root.appendChild(el('div', 'section-title', 'GLOBAL LEADERBOARD'));
    const wrap = el('div', 'panel');
    if (!this.leaderboard) {
      wrap.appendChild(el('div', 'tiny', 'Loading...'));
    } else {
      const table = el('table', 'lb');
      const thead = el('tr');
      for (const h of ['#', 'MARINE', 'EXTRACTIONS', 'KIA', 'KILLS', 'CREDITS EARNED', 'BALANCE']) thead.appendChild(el('th', '', h));
      table.appendChild(thead);
      this.leaderboard.forEach((r, i) => {
        const tr = el('tr');
        for (const v of [String(i + 1), r.handle, String(r.extractions), String(r.deaths), String(r.kills), String(r.creditsEarned), `${r.credits} CR`]) {
          tr.appendChild(el('td', '', v));
        }
        table.appendChild(tr);
      });
      wrap.appendChild(table);
    }
    root.appendChild(wrap);
  }

  async loadLeaderboard() {
    const res = await this.app.api('/api/leaderboard', null, 'GET');
    if (res && res.leaderboard) {
      this.leaderboard = res.leaderboard;
      if (this.tab === 'rankings') this.renderContent();
    }
  }

  // ---------- SYSTEM ----------
  renderSystem(root) {
    this._sysCleanup = renderSettings(root, this.settings, () => this.app.saveSettings());
  }
}
