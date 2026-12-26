// Tetris-style grid inventory UI: drag & drop placement with ghost preview and rotation.
// Shared by the hub (locker / backpack) and the in-raid backpack panel.
import { CATALOG, totalAmmoFor, ammoBoxMax } from '/shared/items.js';
import { footprint, rotatable, canPlace, occupancy } from '/shared/grid.js';
import { iconSvg } from '/js/icons.js';

const CELL = 40; // px per grid cell

const SHORT = {
  'PULSE SIDEARM': 'SIDE', 'LIGHT CARBINE': 'CARB', 'FLASHLIGHT RIG': 'LAMP', 'MOTION TRACKER': 'SCAN',
  'MED-GEL PATCH': 'MED', 'CHEM FLARE': 'FLARE', 'CELL PACK': 'CELL', 'SHELL PACK': 'SHELL',
  'SLUG PACK': 'SLUG', 'CREW ID TAG': 'TAG', 'ALIEN TISSUE': 'TISSUE', 'DATACORE': 'DATA',
  'SCATTER BLASTER': 'SCATTER', 'RAIL RIFLE': 'RAIL', 'PLASTEEL ARMOR RIG': 'ARMOR', 'BLACK BOX': 'BOX',
};

function abbrev(name, small = false) {
  // Compact label for the item block, e.g. "LIGHT CARBINE" -> "CARBINE", "SCATTER BLASTER" -> "SCATTER"
  const upper = String(name || '?').toUpperCase();
  if (small) {
    if (SHORT[upper]) return SHORT[upper];
    const w = upper.split(/\s+/)[0] || '?';
    return w.length > 5 ? w.slice(0, 4) + '.' : w;
  }
  const skip = new Set(['LIGHT', 'CELL', 'SHELL', 'SLUG', 'CREW', 'ALIEN', 'PLASTEEL', 'CHEM', 'MED-GEL', 'PATCH', 'RIG', 'PACK', 'PULSE', 'MOTION']);
  const all = upper.split(/\s+/).filter(Boolean);
  const picked = all.filter((w) => !skip.has(w));
  const words = picked.length ? picked : all;
  let out = '';
  for (const w of words) {
    if (!out) out = w;
    else if ((out + ' ' + w).length <= 11) out += ' ' + w;
    else break;
  }
  if (out.length > 11) out = out.slice(0, 10) + '.';
  return out || '?';
}

export class GridPanel {
  /**
   * @param {object} o
   *  w,h        grid dimensions in cells
   *  items      array of item objects (instance_id, def_id, gx, gy, rot, ...)
   *  cellSize   optional px per cell
   *  onSelect   (item|null) => void — click/tap without drag
   *  onMove     (item, gx, gy, rot) => void|Promise — validated placement
   *  onCrossGrid (item, targetGridEl, ev, rot) => void — dropped on another [data-hp-grid]
   *  rotatable  show the rotate hint (default true)
   */
  constructor({ w, h, items, cellSize = CELL, onSelect, onMove, onDropSlot = null, onCrossGrid = null, rotateCode = 'KeyR' }) {
    this.gw = w; this.gh = h;
    this.items = items || [];
    this.cell = cellSize;
    this.onSelect = onSelect;
    this.onMove = onMove;
    this.onDropSlot = onDropSlot;
    this.onCrossGrid = onCrossGrid;
    this.rotateCode = rotateCode || 'KeyR';
    this._crossEl = null;
    this.selected = null;
    this.drag = null;
    this.root = null;
    this._dropSlotEl = null;
  }

  itemAt(id) { return this.items.find((it) => it.instance_id === id) || null; }

  render() {
    const g = document.createElement('div');
    g.className = 'tetris-grid';
    g.style.width = this.gw * this.cell + 'px';
    g.style.height = this.gh * this.cell + 'px';
    // cell backdrop
    for (let y = 0; y < this.gh; y++) {
      for (let x = 0; x < this.gw; x++) {
        const c = document.createElement('div');
        c.className = 'tg-cell';
        c.style.left = x * this.cell + 'px';
        c.style.top = y * this.cell + 'px';
        c.style.width = this.cell + 'px';
        c.style.height = this.cell + 'px';
        g.appendChild(c);
      }
    }
    this.ghost = document.createElement('div');
    this.ghost.className = 'tg-ghost hidden';
    g.appendChild(this.ghost);

    for (const it of this.items) {
      const def = CATALOG[it.def_id];
      if (!def) continue;
      const f = footprint(it.def_id, it.rot);
      const b = document.createElement('div');
      b.className = `tg-item cat-${def.category}` + (def.ammo ? ' ammo-box' : '') + (this.selected === it.instance_id ? ' selected' : '');
      b.dataset.id = it.instance_id;
      if (def.ammo) {
        const max = ammoBoxMax(def) || 1;
        const rem = Math.max(0, Math.min(max, Number(it.ammo_count ?? max) || 0));
        const pct = (rem / max) * 100;
        b.style.setProperty('--ammo-fill', pct.toFixed(1) + '%');
        // Fill color shifts from olive-gold to orange/red as the box empties.
        b.style.setProperty('--ammo-color', pct > 66 ? '#d9cb63' : pct > 33 ? '#d9a43f' : '#d96845');
      }
      b.style.left = (it.gx ?? 0) * this.cell + 2 + 'px';
      b.style.top = (it.gy ?? 0) * this.cell + 2 + 'px';
      b.style.width = f.w * this.cell - 4 + 'px';
      b.style.height = f.h * this.cell - 4 + 'px';
      const small = f.w === 1 && f.h === 1;
      const iconSize = small
        ? Math.max(15, Math.min(22, Math.round(this.cell * 0.5)))
        : Math.max(22, Math.min(38, Math.round(this.cell * 0.78)));
      const ic = document.createElement('div');
      ic.className = 'tg-icon' + (small ? ' small' : '');
      ic.innerHTML = iconSvg(it.def_id, { size: iconSize });
      b.appendChild(ic);
      const label = document.createElement('div');
      label.className = 'tg-label' + (small ? ' small' : '');
      label.textContent = abbrev(def.name, small);
      b.appendChild(label);
      if (it.durability !== undefined && it.durability < 100) {
        const cond = document.createElement('div');
        cond.className = 'tg-cond';
        cond.textContent = Math.round(it.durability) + '%';
        b.appendChild(cond);
      }
      const title = [];
      title.push(def.name);
      title.push(`${f.w}x${f.h} // ${def.weight}wt`);
      if (def.weapon) {
        const total = totalAmmoFor(this.items, def.weapon.ammoType);
        const am = document.createElement('div');
        am.className = 'tg-ammo';
        am.textContent = String(total);
        b.appendChild(am);
        title.push(`AMMO ${total} (${def.weapon.ammoType.toUpperCase()} boxes)`);
      } else if (def.ammo) {
        const max = ammoBoxMax(def);
        const rem = Math.max(0, Math.min(max, Number(it.ammo_count ?? max) || 0));
        const am = document.createElement('div');
        am.className = 'tg-ammo';
        am.textContent = String(rem);
        b.appendChild(am);
        title.push(`AMMO ${rem}/${max} ${def.ammo.ammoType.toUpperCase()}`);
      }
      if (it.durability !== undefined && it.durability < 100) title.push(`COND ${Math.round(it.durability)}%`);
      title.push(rotatable(it.def_id) ? 'drag to move — R / right-click to rotate' : 'drag to move');
      b.title = title.join('\n');
      b.addEventListener('pointerdown', (e) => this.startDrag(e, it, b));
      g.appendChild(b);
    }

    this.root = g;
    this.bindGlobal();
    return g;
  }

  bindGlobal() {
    if (this._bound) return;
    this._bound = true;
    this._onMove = (e) => this.dragMove(e);
    this._onUp = (e) => this.endDrag(e);
    this._onKey = (e) => {
      if (this.drag && e.code === this.rotateCode) { e.preventDefault(); this.dragRot(); }
      if (this.drag && e.code === 'Escape') this.cancelDrag();
    };
    this._onCtx = (e) => { if (this.drag) { e.preventDefault(); this.dragRot(); } };
    window.addEventListener('pointermove', this._onMove);
    window.addEventListener('pointerup', this._onUp);
    window.addEventListener('keydown', this._onKey);
    window.addEventListener('contextmenu', this._onCtx);
  }

  destroy() {
    window.removeEventListener('pointermove', this._onMove);
    window.removeEventListener('pointerup', this._onUp);
    window.removeEventListener('keydown', this._onKey);
    window.removeEventListener('contextmenu', this._onCtx);
    this._bound = false;
    this.drag = null;
    this.setDropSlotHighlight(null);
    this.setCrossHighlight(null);
  }

  // Another grid this drag could be dropped onto (cross-grid transfer).
  crossTargetAt(e) {
    if (!this.onCrossGrid || !this.root) return null;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const g = el && el.closest ? el.closest('[data-hp-grid]') : null;
    return g && g !== this.root ? g : null;
  }

  setCrossHighlight(gridEl) {
    if (this._crossEl === gridEl) return;
    if (this._crossEl) this._crossEl.classList.remove('drag-over');
    this._crossEl = gridEl;
    if (gridEl) gridEl.classList.add('drag-over');
  }

  dropSlotAt(e) {
    if (!this.onDropSlot) return null;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const slot = el && el.closest ? el.closest('[data-hp-drop]') : null;
    return slot && slot.dataset && slot.dataset.hpDrop ? slot : null;
  }

  setDropSlotHighlight(slot) {
    if (this._dropSlotEl === slot) return;
    if (this._dropSlotEl) this._dropSlotEl.classList.remove('drag-over');
    this._dropSlotEl = slot;
    if (slot) slot.classList.add('drag-over');
  }

  startDrag(e, item, blockEl) {
    if (e.button === 2) return; // right-click handled by contextmenu (rotate)
    if (!Number.isInteger(item.gx)) return;
    e.preventDefault();
    const rect = this.root.getBoundingClientRect();
    this.drag = {
      item, blockEl,
      startX: e.clientX, startY: e.clientY,
      offX: e.clientX - rect.left - item.gx * this.cell,
      offY: e.clientY - rect.top - item.gy * this.cell,
      moved: false, gx: item.gx, gy: item.gy, rot: item.rot || 0,
    };
    blockEl.classList.add('dragging');
    this.bindGlobal();
  }

  dragRot() {
    const d = this.drag;
    if (!d) return;
    if (!rotatable(d.item.def_id)) return;
    d.rot = d.rot ? 0 : 1;
    // clamp into grid after rotation
    const f = footprint(d.item.def_id, d.rot);
    d.gx = Math.min(d.gx, this.gw - f.w);
    d.gy = Math.min(d.gy, this.gh - f.h);
    this.updateGhost();
  }

  dragMove(e) {
    const d = this.drag;
    if (!d) return;
    const dx = e.clientX - d.startX, dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) < 5) return;
    d.moved = true;
    const cross = this.crossTargetAt(e);
    if (cross) {
      // Hovering another grid: park the block, hide the ghost, highlight the target.
      this.setCrossHighlight(cross);
      this.setDropSlotHighlight(null);
      this.ghost.classList.add('hidden');
      return;
    }
    this.setCrossHighlight(null);
    const rect = this.root.getBoundingClientRect();
    const px = e.clientX - rect.left - d.offX;
    const py = e.clientY - rect.top - d.offY;
    const f = footprint(d.item.def_id, d.rot);
    d.gx = Math.max(0, Math.min(this.gw - f.w, Math.round(px / this.cell)));
    d.gy = Math.max(0, Math.min(this.gh - f.h, Math.round(py / this.cell)));
    d.blockEl.style.left = d.gx * this.cell + 2 + 'px';
    d.blockEl.style.top = d.gy * this.cell + 2 + 'px';
    d.blockEl.style.width = f.w * this.cell - 4 + 'px';
    d.blockEl.style.height = f.h * this.cell - 4 + 'px';
    const slot = this.dropSlotAt(e);
    this.setDropSlotHighlight(slot);
    if (slot) this.ghost.classList.add('hidden');
    else this.updateGhost();
  }

  updateGhost() {
    const d = this.drag;
    if (!d || !d.moved) { this.ghost.classList.add('hidden'); return; }
    const f = footprint(d.item.def_id, d.rot);
    const occ = occupancy(this.gw, this.gh, this.items, d.item.instance_id);
    const ok = canPlace(this.gw, this.gh, occ, d.gx, d.gy, f.w, f.h);
    this.ghost.classList.remove('hidden');
    this.ghost.classList.toggle('bad', !ok);
    this.ghost.style.left = d.gx * this.cell + 1 + 'px';
    this.ghost.style.top = d.gy * this.cell + 1 + 'px';
    this.ghost.style.width = f.w * this.cell - 2 + 'px';
    this.ghost.style.height = f.h * this.cell - 2 + 'px';
  }

  endDrag(e) {
    const d = this.drag;
    if (!d) return;
    const slotEl = d.moved ? this.dropSlotAt(e) : null;
    const crossEl = !slotEl && d.moved ? this.crossTargetAt(e) : null;
    this.drag = null;
    this.ghost.classList.add('hidden');
    this.setDropSlotHighlight(null);
    this.setCrossHighlight(null);
    d.blockEl.classList.remove('dragging');
    if (!d.moved) {
      // plain click → select
      this.selected = this.selected === d.item.instance_id ? null : d.item.instance_id;
      if (this.onSelect) this.onSelect(this.itemAt(this.selected));
      this.refreshSelection();
      return;
    }
    if (slotEl && this.onDropSlot) {
      this.cancelDragToOrigin(d);
      this.onDropSlot(d.item, slotEl.dataset.hpDrop, d.gx, d.gy, d.rot);
      return;
    }
    if (crossEl && this.onCrossGrid) {
      this.cancelDragToOrigin(d);
      this.onCrossGrid(d.item, crossEl, e, d.rot);
      return;
    }
    const f = footprint(d.item.def_id, d.rot);
    const occ = occupancy(this.gw, this.gh, this.items, d.item.instance_id);
    if (!canPlace(this.gw, this.gh, occ, d.gx, d.gy, f.w, f.h)) {
      this.cancelDragToOrigin(d);
      return;
    }
    if (this.onMove) this.onMove(d.item, d.gx, d.gy, d.rot);
  }

  cancelDrag() {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    this.ghost.classList.add('hidden');
    this.setDropSlotHighlight(null);
    this.setCrossHighlight(null);
    this.cancelDragToOrigin(d);
  }

  cancelDragToOrigin(d) {
    // snap back visually; a re-render from the server state will correct anything else
    d.blockEl.style.left = d.item.gx * this.cell + 2 + 'px';
    d.blockEl.style.top = d.item.gy * this.cell + 2 + 'px';
    const f = footprint(d.item.def_id, d.item.rot);
    d.blockEl.style.width = f.w * this.cell - 4 + 'px';
    d.blockEl.style.height = f.h * this.cell - 4 + 'px';
  }

  refreshSelection() {
    if (!this.root) return;
    for (const b of this.root.querySelectorAll('.tg-item')) {
      b.classList.toggle('selected', b.dataset.id === this.selected);
    }
  }

  setSelected(id) {
    this.selected = id;
    this.refreshSelection();
  }
}