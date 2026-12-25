// Tetris-style grid inventory helpers. Pure functions shared by server and client.
// Items are placed on a w×h cell grid; each item has a footprint (fw×fh) after rotation.
import { CATALOG } from './items.js';

export function lockerGrid(lockerSlotsMax) {
  const w = 8;
  const h = Math.max(1, Math.round((lockerSlotsMax || 0) / w));
  return { w, h };
}

// Footprint of a catalog def, rotated 90° when rot is truthy and the shape is not square.
export function footprint(defId, rot = 0) {
  const def = CATALOG[defId];
  if (!def) return { w: 1, h: 1 };
  const w = def.w || 1, h = def.h || 1;
  return rot && w !== h ? { w: h, h: w } : { w, h };
}

export function rotatable(defId) {
  const def = CATALOG[defId];
  if (!def) return false;
  return (def.w || 1) !== (def.h || 1);
}

export function cellsUsed(items) {
  let n = 0;
  for (const it of items) {
    const f = footprint(it.def_id, it.rot);
    n += f.w * f.h;
  }
  return n;
}

// Build an occupancy bitmap for a grid given a list of placed items.
// `ignoreId` excludes one item (the one being moved/validated).
export function occupancy(gridW, gridH, items, ignoreId = null) {
  const occ = new Uint8Array(gridW * gridH);
  for (const it of items) {
    if (it.instance_id === ignoreId) continue;
    if (!Number.isInteger(it.gx) || !Number.isInteger(it.gy)) continue;
    const f = footprint(it.def_id, it.rot);
    for (let y = it.gy; y < it.gy + f.h; y++) {
      for (let x = it.gx; x < it.gx + f.w; x++) {
        if (x >= 0 && y >= 0 && x < gridW && y < gridH) occ[y * gridW + x] = 1;
      }
    }
  }
  return occ;
}

export function canPlace(gridW, gridH, occ, x, y, w, h) {
  if (!Number.isInteger(x) || !Number.isInteger(y)) return false;
  if (x < 0 || y < 0 || x + w > gridW || y + h > gridH) return false;
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      if (occ[yy * gridW + xx]) return false;
    }
  }
  return true;
}

// First-fit scan for a free spot; returns { gx, gy, rot } or null.
// Tries the given rotation first, then the alternative rotation for non-square items.
export function findSpot(gridW, gridH, items, defId, ignoreId = null, preferRot = 0) {
  const occ = occupancy(gridW, gridH, items, ignoreId);
  const rotations = rotatable(defId) ? [preferRot ? 1 : 0, preferRot ? 0 : 1] : [0];
  for (const r of rotations) {
    const f = footprint(defId, r);
    for (let y = 0; y <= gridH - f.h; y++) {
      for (let x = 0; x <= gridW - f.w; x++) {
        if (canPlace(gridW, gridH, occ, x, y, f.w, f.h)) return { gx: x, gy: y, rot: r };
      }
    }
  }
  return null;
}

// Full deterministic repack of a grid (largest footprint first, then by instance id).
// Returns an array of { instance_id, gx, gy, rot } or null if anything fails to fit.
export function repack(gridW, gridH, items) {
  const sorted = [...items].sort((a, b) => {
    const fa = footprint(a.def_id, a.rot), fb = footprint(b.def_id, b.rot);
    const ca = fa.w * fa.h, cb = fb.w * fb.h;
    if (ca !== cb) return cb - ca;
    return String(a.instance_id).localeCompare(String(b.instance_id));
  });
  const placed = [];
  for (const it of sorted) {
    const spot = findSpot(gridW, gridH, placed, it.def_id, null, it.rot || 0);
    if (!spot) return null;
    placed.push({ instance_id: it.instance_id, def_id: it.def_id, gx: spot.gx, gy: spot.gy, rot: spot.rot });
  }
  return placed.map(({ instance_id, gx, gy, rot }) => ({ instance_id, gx, gy, rot }));
}