// Deterministic derelict-ship generator. Pure ESM, shared by server + client.
// Produces a roguelike layout: start beachhead -> Cargo -> Medbay -> Engineering
// -> Command -> Reactor Core, with gated bulkhead doors, junction breakers,
// cooling terminals, wall vents, loot containers, turrets, side rooms and
// decorative prop set dressing.

import { RNG, hashSeed } from './rng.js';
import { TILE, GRID_W as W, GRID_H as H, SECTOR_DEFS, REACTOR_TERMINALS } from './constants.js';

export const DIRS = [
  { key: 'N', dx: 0, dy: -1 },
  { key: 'E', dx: 1, dy: 0 },
  { key: 'S', dx: 0, dy: 1 },
  { key: 'W', dx: -1, dy: 0 },
];

const idx = (x, y) => y * W + x;

function rectsOverlap(a, b, margin) {
  return !(
    a.x + a.w + margin <= b.x ||
    b.x + b.w + margin <= a.x ||
    a.y + a.h + margin <= b.y ||
    b.y + b.h + margin <= a.y
  );
}

export function cellToWorld(tx, ty) {
  return { x: tx * TILE + TILE / 2, z: ty * TILE + TILE / 2 };
}
export function worldToCell(x, z) {
  return { x: Math.floor(x / TILE), y: Math.floor(z / TILE) };
}
export function wallOffset(wallDir) {
  // Distance from cell center to the wall face along wallDir
  return TILE / 2;
}
export function inRoom(room, tx, ty) {
  return tx >= room.x && tx < room.x + room.w && ty >= room.y && ty < room.y + room.h;
}

export function generateShip(seedStr) {
  const seed = hashSeed(seedStr);
  let rng = new RNG(seed);
  // Retry whole generation if the spine could not be laid out cleanly.
  for (let attempt = 0; attempt < 16; attempt++) {
    const r = tryGenerate(new RNG(seed + attempt * 7919));
    if (r) { r.seed = seedStr; r.seedHash = seed; return r; }
  }
  // Should never happen; fall back deterministically.
  return tryGenerate(new RNG(seed)) || tryGenerate(new RNG(1));
}

function tryGenerate(rng) {
  const tiles = new Uint8Array(W * H); // 0 solid, 1 floor
  const rooms = [];
  let nextRoomId = 0;

  function carveRect(x, y, w, h) {
    for (let yy = y; yy < y + h; yy++)
      for (let xx = x; xx < x + w; xx++)
        if (xx > 0 && yy > 0 && xx < W - 1 && yy < H - 1) tiles[idx(xx, yy)] = 1;
  }
  function addRoom({ x, y, w, h, sector, kind, label }) {
    const room = {
      id: nextRoomId++, x, y, w, h, cx: Math.floor(x + w / 2), cy: Math.floor(y + h / 2),
      sector, kind, label: label || null,
    };
    rooms.push(room);
    carveRect(x, y, w, h);
    return room;
  }
  function roomAtCell(tx, ty) {
    for (const r of rooms) if (inRoom(r, tx, ty)) return r;
    return null;
  }
  function reservedMargin(rect, margin) {
    for (const r of rooms) {
      if (rectsOverlap({ x: rect.x, y: rect.y, w: rect.w, h: rect.h }, { x: r.x, y: r.y, w: r.w, h: r.h }, margin)) return true;
    }
    // Must not cover any existing floor/corridor cells outside rooms either.
    for (let yy = rect.y - 1; yy < rect.y + rect.h + 1; yy++) {
      for (let xx = rect.x - 1; xx < rect.x + rect.w + 1; xx++) {
        if (xx < 1 || yy < 1 || xx >= W - 1 || yy >= H - 1) return true;
        if (tiles[idx(xx, yy)] === 1 && !roomAtCell(xx, yy)) return true;
      }
    }
    return false;
  }

  // --- Start + Core in opposite corners ---
  const qx = rng.int(0, 1), qy = rng.int(0, 1);
  const mirrorX = (v, w) => (qx === 0 ? v : W - w - v);
  const mirrorY = (v, h) => (qy === 0 ? v : H - h - v);

  const startRoom = addRoom({
    x: mirrorX(rng.int(2, 5), 5), y: mirrorY(rng.int(2, 5), 5), w: 5, h: 5,
    sector: 0, kind: 'start', label: 'BEACHHEAD',
  });

  let coreRoom = null;
  const oppX = (v, w) => (qx === 0 ? W - w - v : v);
  const oppY = (v, h) => (qy === 0 ? H - h - v : v);
  for (let i = 0; i < 80 && !coreRoom; i++) {
    const rx = oppX(rng.int(2, 5), 7);
    const ry = oppY(rng.int(2, 5), 7);
    const cand = { x: rx, y: ry, w: 7, h: 7 };
    if (!reservedMargin(cand, 4)) coreRoom = addRoom({ ...cand, sector: 5, kind: 'core', label: 'REACTOR CORE' });
  }
  if (!coreRoom) return null;

  // --- Four sector spine rooms between start and core ---
  const spine = [startRoom];
  const startC = { x: startRoom.cx + 0.5, y: startRoom.cy + 0.5 };
  const coreC = { x: coreRoom.cx + 0.5, y: coreRoom.cy + 0.5 };
  const dirX = coreC.x - startC.x, dirY = coreC.y - startC.y;
  const len = Math.hypot(dirX, dirY) || 1;
  const px = -dirY / len, py = dirX / len;

  for (let s = 1; s <= 4; s++) {
    const t = s / 5;
    const baseX = startC.x + dirX * t;
    const baseY = startC.y + dirY * t;
    let placed = null;
    const sizes = [[6, 4], [5, 5], [5, 4], [4, 4], [4, 3], [3, 3]];
    for (const [w, h] of sizes) {
      const candidates = [];
      for (let i = 0; i < 90; i++) {
        const off = rng.float(-1, 1) * (4 + i * 0.08);
        const along = rng.float(-2, 2);
        const cx = baseX + px * off + (dirX / len) * along;
        const cy = baseY + py * off + (dirY / len) * along;
        const x = Math.round(cx - w / 2), y = Math.round(cy - h / 2);
        if (x < 2 || y < 2 || x + w > W - 2 || y + h > H - 2) continue;
        const cand = { x, y, w, h };
        if (reservedMargin(cand, 2)) continue;
        candidates.push(cand);
        if (candidates.length >= 6) break;
      }
      if (candidates.length) { placed = candidates[0]; break; }
    }
    if (!placed) return null;
    const room = addRoom({
      ...placed, sector: s, kind: 'sector', label: SECTOR_DEFS[s].name,
    });
    spine.push(room);
  }
  spine.push(coreRoom);

  // --- Corridors between spine rooms, with gates ---
  const roomEdges = [];
  const doors = [];
  const corridorCells = new Set();

  function routeCells(a, b, hFirst) {
    const cells = [];
    let x = a.cx, y = a.cy;
    const stepH = () => {
      while (x !== b.cx) { const nx = x + Math.sign(b.cx - x); cells.push([x, y]); x = nx; }
    };
    const stepV = () => {
      while (y !== b.cy) { const ny = y + Math.sign(b.cy - y); cells.push([x, y]); y = ny; }
    };
    if (hFirst) { stepH(); stepV(); } else { stepV(); stepH(); }
    cells.push([b.cx, b.cy]);
    return cells;
  }
  function routeValid(cells, a, b) {
    for (const [cx, cy] of cells) {
      if (cx < 1 || cy < 1 || cx >= W - 1 || cy >= H - 1) return false;
      if (roomAtCell(cx, cy)) {
        if (!inRoom(a, cx, cy) && !inRoom(b, cx, cy)) return false;
        continue;
      }
      if (tiles[idx(cx, cy)] === 1) return false; // crossing an existing corridor
      // Never carve a side/loop corridor that touches the shuttle room; its only
      // opening must be the sealed hatch corridor.
      if (shuttleRoom) {
        for (const d of DIRS) {
          if (inRoom(shuttleRoom, cx + d.dx, cy + d.dy)) return false;
        }
      }
    }
    return true;
  }
  let shuttleRoom = null;
  let shuttleDoor = null;
  let shuttleExitSide = null;
  // Returns carved cells or null if no clean route exists (avoids bypassing gates).
  function carveCorridor(a, b, hFirstPref = rng.chance(0.5)) {
    const orders = hFirstPref ? [true, false] : [false, true];
    for (const hFirst of orders) {
      const cells = routeCells(a, b, hFirst);
      if (!routeValid(cells, a, b)) continue;
      for (const [cx, cy] of cells) {
        if (!roomAtCell(cx, cy)) {
          tiles[idx(cx, cy)] = 1;
          corridorCells.add(idx(cx, cy));
        }
      }
      return cells;
    }
    return null;
  }

  let gateIndex = 0;
  for (let i = 0; i < spine.length - 1; i++) {
    const a = spine[i], b = spine[i + 1];
    const cells = carveCorridor(a, b);
    if (!cells) return null;
    roomEdges.push([a.id, b.id]);
    // Pick a corridor cell outside both rooms near the midpoint for the bulkhead.
    const outside = cells.filter(([cx, cy]) => !roomAtCell(cx, cy));
    if (!outside.length) return null;
    // Rank exterior cells: prefer a straight (non-bend) corridor cell closest to
    // the midpoint so the bulkhead frame always aligns with the corridor axis.
    const mid = (outside.length - 1) / 2;
    const doorCandidates = outside.map((c, k) => {
      const [cx, cy] = c;
      const hasL = tiles[idx(cx - 1, cy)] === 1;
      const hasR = tiles[idx(cx + 1, cy)] === 1;
      const hasN = tiles[idx(cx, cy - 1)] === 1;
      const hasS = tiles[idx(cx, cy + 1)] === 1;
      const openH = hasL && hasR; // corridor continues east-west
      const openV = hasN && hasS; // corridor continues north-south
      let axis;
      if (openH && !openV) axis = 'z';       // default frame spans Z, blocks E-W
      else if (openV && !openH) axis = 'x';  // rotated frame spans X, blocks N-S
      else if (hasL || hasR) axis = 'z';
      else if (hasN || hasS) axis = 'x';
      else axis = Math.abs(a.cx - b.cx) >= Math.abs(a.cy - b.cy) ? 'z' : 'x';
      // Lower score wins: straight cells first, then closest to the midpoint.
      const straight = (openH !== openV) ? 0 : 10;
      return { c, axis, score: straight + Math.abs(k - mid) };
    });
    doorCandidates.sort((p, q) => p.score - q.score);
    const { c: [dx, dy], axis } = doorCandidates[0];
    const poweredBy = i === 0 ? 0 : i; // gate 0 (start->cargo) fed by shuttle tether
    doors.push({
      id: 'door' + gateIndex,
      x: dx, y: dy, axis,
      poweredBy,
      open: poweredBy === 0,
      between: [a.id, b.id],
    });
    gateIndex++;
  }

  // --- Shuttle interior room with a short sealed exit corridor into the ship ---
  {
    const sideOrder = rng.shuffle([
      { key: 'W', dx: -1, dy: 0 }, { key: 'E', dx: 1, dy: 0 },
      { key: 'N', dx: 0, dy: -1 }, { key: 'S', dx: 0, dy: 1 },
    ]);
    const rectClear = (x, y, w, h) => {
      if (x < 1 || y < 1 || x + w > W - 1 || y + h > H - 1) return false;
      for (let yy = y - 1; yy <= y + h; yy++) {
        for (let xx = x - 1; xx <= x + w; xx++) {
          if (xx < 0 || yy < 0 || xx >= W || yy >= H) return false;
          const inRect = xx >= x && xx < x + w && yy >= y && yy < y + h;
          if (inRect) {
            if (tiles[idx(xx, yy)] !== 0 || roomAtCell(xx, yy)) return false;
          } else if (tiles[idx(xx, yy)] !== 0) {
            return false; // keep a solid wall margin around the shuttle except its corridor
          }
        }
      }
      return true;
    };
    const corridorClear = (cells) => {
      const horiz = cells[0][1] === cells[cells.length - 1][1];
      for (let i = 0; i < cells.length; i++) {
        const [cx, cy] = cells[i];
        if (cx < 1 || cy < 1 || cx >= W - 1 || cy >= H - 1) return false;
        if (tiles[idx(cx, cy)] !== 0 || roomAtCell(cx, cy)) return false;
        const perp = horiz ? [[0, -1], [0, 1]] : [[-1, 0], [1, 0]];
        for (const [ox, oy] of perp) {
          const qx = cx + ox, qy = cy + oy;
          if (qx < 1 || qy < 1 || qx >= W - 1 || qy >= H - 1) return false;
          if (tiles[idx(qx, qy)] !== 0) return false;
        }
      }
      return true;
    };
    search:
    for (const side of sideOrder) {
      const horiz = side.dx !== 0;
      const sizes = horiz ? [[4, 3], [3, 3]] : [[3, 4], [3, 3]];
      for (const [rw, rh] of sizes) {
        for (const L of [4, 3, 5, 2]) {
          for (const off of [0, -1, 1]) {
            let rx, ry, cells, doorCell;
            if (side.dx === -1) {
              const row = startRoom.cy + off;
              if (row < startRoom.y || row >= startRoom.y + startRoom.h) continue;
              ry = row - Math.floor(rh / 2);
              rx = startRoom.x - L - rw;
              cells = [];
              for (let x = rx + rw; x < startRoom.x; x++) cells.push([x, row]);
              doorCell = cells[0];
            } else if (side.dx === 1) {
              const row = startRoom.cy + off;
              if (row < startRoom.y || row >= startRoom.y + startRoom.h) continue;
              ry = row - Math.floor(rh / 2);
              rx = startRoom.x + startRoom.w + L;
              cells = [];
              for (let x = startRoom.x + startRoom.w; x < rx; x++) cells.push([x, row]);
              doorCell = cells[cells.length - 1];
            } else if (side.dy === -1) {
              const col = startRoom.cx + off;
              if (col < startRoom.x || col >= startRoom.x + startRoom.w) continue;
              rx = col - Math.floor(rw / 2);
              ry = startRoom.y - L - rh;
              cells = [];
              for (let y = ry + rh; y < startRoom.y; y++) cells.push([col, y]);
              doorCell = cells[0];
            } else {
              const col = startRoom.cx + off;
              if (col < startRoom.x || col >= startRoom.x + startRoom.w) continue;
              rx = col - Math.floor(rw / 2);
              ry = startRoom.y + startRoom.h + L;
              cells = [];
              for (let y = startRoom.y + startRoom.h; y < ry; y++) cells.push([col, y]);
              doorCell = cells[cells.length - 1];
            }
            if (!rectClear(rx, ry, rw, rh)) continue;
            if (!corridorClear(cells)) continue;
            shuttleRoom = addRoom({ x: rx, y: ry, w: rw, h: rh, sector: 0, kind: 'shuttle', label: 'BREACH SHUTTLE' });
            for (const [cx, cy] of cells) {
              if (!roomAtCell(cx, cy)) { tiles[idx(cx, cy)] = 1; corridorCells.add(idx(cx, cy)); }
            }
            roomEdges.push([shuttleRoom.id, startRoom.id]);
            shuttleDoor = {
              id: 'shuttle_door',
              x: doorCell[0], y: doorCell[1],
              axis: horiz ? 'z' : 'x',
              poweredBy: -1,
              open: false,
              between: [shuttleRoom.id, startRoom.id],
              kind: 'shuttle',
            };
            doors.push(shuttleDoor);
            // Exit side is on the shuttle itself (opposite the side of startRoom it sits on).
            shuttleExitSide = side.dx === -1 ? 'E' : side.dx === 1 ? 'W' : side.dy === -1 ? 'S' : 'N';
            break search;
          }
        }
      }
    }
    if (!shuttleRoom) return null;
  }

  // --- Side rooms (inherit sector of parent, themed by sector) ---
  const SIDE_LABELS = [
    ['BUNKS', 'ARMORY', 'MEDICAL', 'STORAGE', 'CREW'],
    ['FREIGHT HOLD', 'STORAGE', 'LOADING BAY', 'COLD STORAGE', 'CARGO OFFICE'],
    ['LAB', 'MORGUE', 'PHARMACY', 'CRYO BAY', 'WARD'],
    ['PUMP ROOM', 'WORKSHOP', 'GENERATOR', 'MACHINE BAY', 'SPARES'],
    ['COMMS', 'SECURITY', 'BRIEFING', 'BRIDGE ACCESS', 'ARMORY'],
    ['COOLANT', 'CONTROL ROOM', 'SCRAM VAULT', 'CONTAINMENT', 'PUMP ROOM'],
  ];
  const SIDE_ROOM_COUNT = 13;
  for (let k = 0; k < SIDE_ROOM_COUNT; k++) {
    const parentPool = rooms.filter((r) => r.kind !== 'shuttle');
    const parent = rng.pick(parentPool);
    const sizes = rng.shuffle([[5, 4], [4, 4], [5, 3], [4, 3], [3, 3], [6, 3], [4, 5]]);
    let placedRoom = null;
    for (const [w, h] of sizes) {
      if (placedRoom) break;
      for (let i = 0; i < 70 && !placedRoom; i++) {
        const dist = rng.float(2.5, 11);
        const ang = rng.float(0, Math.PI * 2);
        const cx = parent.cx + 0.5 + Math.cos(ang) * dist;
        const cy = parent.cy + 0.5 + Math.sin(ang) * dist;
        const x = Math.round(cx - w / 2), y = Math.round(cy - h / 2);
        if (x < 2 || y < 2 || x + w > W - 2 || y + h > H - 2) continue;
        const cand = { x, y, w, h };
        if (reservedMargin(cand, 2)) continue;
        // Test a corridor route before committing the room.
        const probe = {
          id: -1, x, y, w, h, cx: Math.floor(x + w / 2), cy: Math.floor(y + h / 2),
        };
        const order = rng.chance(0.5);
        let ok = false;
        for (const hFirst of order ? [true, false] : [false, true]) {
          if (routeValid(routeCells(parent, probe, hFirst), parent, probe)) { ok = true; break; }
        }
        if (!ok) continue;
        const themePool = SIDE_LABELS[parent.sector] || SIDE_LABELS[1];
        const room = addRoom({
          ...cand, sector: parent.sector, kind: 'side',
          label: rng.pick(themePool),
        });
        const cells = carveCorridor(parent, room, order);
        if (!cells) return null;
        roomEdges.push([parent.id, room.id]);
        placedRoom = room;
      }
    }
    if (!placedRoom) continue;
  }

  // --- Room adjacency graph ---
  const adj = new Map();
  for (const r of rooms) adj.set(r.id, []);
  for (const [a, b] of roomEdges) { adj.get(a).push(b); adj.get(b).push(a); }
  // A couple of same-sector loops for flanking routes.
  for (let i = 0; i < 7; i++) {
    const a = rng.pick(rooms), b = rng.pick(rooms);
    if (a.id === b.id || a.sector !== b.sector) continue;
    if (adj.get(a.id).includes(b.id)) continue;
    if (a.kind === 'core' || b.kind === 'core') continue;
    if (a.kind === 'start' || b.kind === 'start') continue;
    if (a.kind === 'shuttle' || b.kind === 'shuttle') continue;
    if (Math.abs(a.cx - b.cx) + Math.abs(a.cy - b.cy) > 14) continue;
    const cells = carveCorridor(a, b);
    if (!cells) continue;
    adj.get(a.id).push(b.id); adj.get(b.id).push(a.id);
    roomEdges.push([a.id, b.id]);
  }

  // --- Reactor core pillar + terminals ---
  const pillX = coreRoom.x + Math.floor(coreRoom.w / 2) - 1;
  const pillY = coreRoom.y + Math.floor(coreRoom.h / 2) - 1;
  for (let yy = pillY; yy < pillY + 2; yy++)
    for (let xx = pillX; xx < pillX + 2; xx++) tiles[idx(xx, yy)] = 0;

  const occupied = new Set(); // cells reserved by interactables / props
  const occupy = (x, y) => occupied.add(x + ',' + y);
  const doorCells = new Set(doors.map((d) => d.x + ',' + d.y));
  const doorNeighbors = new Set();
  for (const d of doors) {
    occupy(d.x, d.y);
    for (const dir of DIRS) doorNeighbors.add((d.x + dir.dx) + ',' + (d.y + dir.dy));
  }
  const nearDoor = (x, y) => doorNeighbors.has(x + ',' + y);

  const isFreeCell = (x, y) => !occupied.has(x + ',' + y) && tiles[idx(x, y)] === 1;
  const isPillarCell = (x, y) => x >= pillX && x < pillX + 2 && y >= pillY && y < pillY + 2;

  function wallDirFor(x, y, preferRoom) {
    const opts = [];
    const pillarOpts = [];
    for (const d of DIRS) {
      const nx = x + d.dx, ny = y + d.dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      if (tiles[idx(nx, ny)] === 0) {
        if (isPillarCell(nx, ny)) pillarOpts.push(d);
        else opts.push(d);
      }
    }
    if (opts.length) return rng.pick(opts);
    if (pillarOpts.length) return rng.pick(pillarOpts);
    return null;
  }

  function pickRoomCell(room, requireWall, rngLocal = rng) {
    const cells = [];
    for (let yy = room.y; yy < room.y + room.h; yy++) {
      for (let xx = room.x; xx < room.x + room.w; xx++) {
        if (!isFreeCell(xx, yy)) continue;
        // Don't stand inside the reactor pillar ring or corridors inside room footprint
        if (requireWall) {
          let hasWall = false;
          for (const d of DIRS) {
            const nx = xx + d.dx, ny = yy + d.dy;
            if (nx < 0 || ny < 0 || nx >= W || ny >= H || tiles[idx(nx, ny)] === 0) { hasWall = true; break; }
          }
          if (!hasWall) continue;
        }
        cells.push([xx, yy]);
      }
    }
    if (!cells.length) return null;
    return rngLocal.pick(cells);
  }

  // --- Junction breakers (one per sector 1..4) ---
  const breakers = [];
  for (let s = 1; s <= 4; s++) {
    const room = spine[s];
    let cell = null, wd = null;
    for (let i = 0; i < 50 && !cell; i++) {
      const c = pickRoomCell(room, true);
      if (!c) break;
      const d = wallDirFor(c[0], c[1]);
      if (d) { cell = c; wd = d; }
    }
    if (!cell) return null;
    occupy(cell[0], cell[1]);
    breakers.push({ id: 'brk' + s, sector: s, x: cell[0], y: cell[1], wallDir: wd.key });
  }

  // --- Core cooling terminals (4) ---
  const terminals = [];
  const coreCells = [];
  for (let yy = coreRoom.y; yy < coreRoom.y + coreRoom.h; yy++) {
    for (let xx = coreRoom.x; xx < coreRoom.x + coreRoom.w; xx++) {
      if (!isFreeCell(xx, yy)) continue;
      coreCells.push([xx, yy]);
    }
  }
  // Cluster candidate cells by quadrant and choose one per quadrant.
  const quadrants = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
  for (const [qx2, qy2] of quadrants) {
    const cands = coreCells.filter(([x, y]) => (x < coreRoom.cx ? -1 : 1) === qx2 && (y < coreRoom.cy ? -1 : 1) === qy2);
    let chosen = null;
    for (const c of rng.shuffle(cands.slice())) {
      if (!isFreeCell(c[0], c[1])) continue;
      const d = wallDirFor(c[0], c[1]);
      if (d) { chosen = { cell: c, wd: d }; break; }
    }
    if (!chosen) {
      // fallback: any free core cell with wall / just any free cell
      for (const c of rng.shuffle(coreCells.slice())) {
        if (!isFreeCell(c[0], c[1])) continue;
        chosen = { cell: c, wd: wallDirFor(c[0], c[1]) || DIRS[0] };
        break;
      }
    }
    if (!chosen) return null;
    occupy(chosen.cell[0], chosen.cell[1]);
    terminals.push({
      id: 'term' + terminals.length,
      x: chosen.cell[0], y: chosen.cell[1], wallDir: chosen.wd.key,
    });
  }
  if (terminals.length !== REACTOR_TERMINALS) return null;

  // --- Shuttle hatch lever, spawn point and extraction zone inside shuttle room ---
  let shuttle = null;
  {
    const room = shuttleRoom;
    const spawnCell = { x: room.cx, y: room.cy };
    const leverCands = [];
    for (let yy = room.y; yy < room.y + room.h; yy++) {
      for (let xx = room.x; xx < room.x + room.w; xx++) {
        if (xx === spawnCell.x && yy === spawnCell.y) continue;
        if (!isFreeCell(xx, yy)) continue;
        const wallDirs = [];
        for (const d of DIRS) {
          const nx = xx + d.dx, ny = yy + d.dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          if (tiles[idx(nx, ny)] === 0) wallDirs.push(d);
        }
        if (!wallDirs.length) continue;
        // Prefer corner/wall spots far from the center aisle.
        const distFromCenter = Math.abs(xx - spawnCell.x) + Math.abs(yy - spawnCell.y);
        leverCands.push({ x: xx, y: yy, walls: wallDirs.length, wallDirs, distFromCenter });
      }
    }
    leverCands.sort((a, b) => (b.walls - a.walls) || (b.distFromCenter - a.distFromCenter));
    const lc = leverCands[0];
    if (!lc || !shuttleDoor) return null;
    occupy(spawnCell.x, spawnCell.y);
    occupy(lc.x, lc.y);
    const lw = cellToWorld(lc.x, lc.y);
    const sc = cellToWorld(spawnCell.x, spawnCell.y);
    const out = shuttleExitSide === 'W' ? { x: -1, z: 0 }
      : shuttleExitSide === 'E' ? { x: 1, z: 0 }
      : shuttleExitSide === 'N' ? { x: 0, z: -1 } : { x: 0, z: 1 };
    shuttle = {
      roomId: room.id,
      room: { id: room.id, x: room.x, y: room.y, w: room.w, h: room.h, cx: room.cx, cy: room.cy },
      x: sc.x, z: sc.z,
      wallDir: lc.wallDirs[0].key,
      cellX: lc.x, cellY: lc.y,
      lever: { id: 'lever', x: lc.x, y: lc.y, wx: lw.x, wz: lw.z, wallDir: lc.wallDirs[0].key },
      spawn: sc,
      yaw: Math.atan2(-out.x, -out.z),
      zone: {
        x: (room.x + room.w / 2) * TILE, z: (room.y + room.h / 2) * TILE,
        r: Math.hypot(room.w * TILE / 2, room.h * TILE / 2) + 0.5,
      },
      doorIndex: doors.indexOf(shuttleDoor),
      door: { x: shuttleDoor.x, y: shuttleDoor.y, side: shuttleExitSide },
      exitCell: {
        x: shuttleExitSide === 'W' ? room.x - 1 : shuttleExitSide === 'E' ? room.x + room.w : spawnCell.x,
        y: shuttleExitSide === 'N' ? room.y - 1 : shuttleExitSide === 'S' ? room.y + room.h : spawnCell.y,
      },
    };
  }

  // --- Loot containers (themed placement: room purpose + spread + corners) ---
  const containers = [];
  let containerId = 0;
  const sectorRooms = SECTOR_DEFS.map((s) => rooms.filter((r) => r.sector === s.id && r.kind !== 'shuttle'));
  const roomContainerCount = new Map();
  function themeScore(room, type) {
    const label = (room.label || '').toUpperCase();
    let score = rng.next() * 0.25;
    if (type === 'armory') {
      if (/ARMORY|SECURITY|WEAPON/.test(label)) score += 7;
      else if (/STORAGE|CARGO|FREIGHT|SPARES|WORKSHOP|MACHINE/.test(label)) score += 3.5;
      else if (/COMMAND|BRIDGE|BUNKS|CREW|BARRACK/.test(label)) score += 1.5;
    } else {
      if (/BUNK|CREW|STORAGE|CARGO|FREIGHT|LOADING|HOLD/.test(label)) score += 4.5;
      else if (/MED|LAB|PHARM|WARD|CRYO|MORGUE/.test(label)) score += 3;
      else if (/ENGINE|PUMP|WORKSHOP|GENERATOR|COOLANT|REACTOR/.test(label)) score += 2.5;
      else if (/COMMS|COMMAND|SECURITY|BRIDGE|CONTROL|CONTAIN/.test(label)) score += 1.5;
    }
    if (room.kind === 'side') score += 1.4;
    score -= (roomContainerCount.get(room.id) || 0) * 2.6;
    return score;
  }
  function placeContainer(type, sector, roomPool) {
    const pool = roomPool && roomPool.length ? roomPool : sectorRooms[sector];
    const ranked = pool.slice().sort((a, b) => themeScore(b, type) - themeScore(a, type));
    for (const enforceSpread of [true, false]) {
      for (const room of ranked) {
        const maxPer = (room.w * room.h >= 20 ? 2 : 1) + (room.kind === 'side' ? 1 : 0);
        if (enforceSpread && (roomContainerCount.get(room.id) || 0) >= maxPer) continue;
        for (let i = 0; i < 14; i++) {
          const c = pickRoomCell(room, true);
          if (!c) break;
          const d = wallDirFor(c[0], c[1]);
          if (!d) continue;
          occupy(c[0], c[1]);
          roomContainerCount.set(room.id, (roomContainerCount.get(room.id) || 0) + 1);
          containers.push({
            id: 'c' + (containerId++),
            type, sector, roomId: room.id,
            roomKind: room.kind, roomLabel: room.label,
            x: c[0], y: c[1], wallDir: d.key,
          });
          return true;
        }
      }
    }
    return false;
  }
  for (let s = 0; s <= 5; s++) {
    const lockers = s === 5 ? 2 : 3;
    for (let i = 0; i < lockers; i++) placeContainer('locker', s);
  }
  // Armories: one per sector 1..4 (prefer armory/security/storage rooms), plus one near start.
  for (let s = 1; s <= 4; s++) {
    const sides = sectorRooms[s].filter((r) => r.kind === 'side');
    const themed = sides.filter((r) => /ARMORY|SECURITY|STORAGE|SPARES|WORKSHOP|CARGO|FREIGHT|MACHINE/.test((r.label || '').toUpperCase()));
    if (themed.length) placeContainer('armory', s, themed);
    else if (sides.length && rng.chance(0.75)) placeContainer('armory', s, sides);
    else placeContainer('armory', s);
  }
  if (sectorRooms[0].some((r) => r.kind === 'side')) {
    placeContainer('armory', 0, sectorRooms[0].filter((r) => r.kind === 'side'));
  }

  // --- Turrets (one per powered sector, mounted in spine room) ---
  const turrets = [];
  for (let s = 1; s <= 4; s++) {
    const room = spine[s];
    for (let i = 0; i < 40; i++) {
      const c = pickRoomCell(room, true);
      if (!c) break;
      const d = wallDirFor(c[0], c[1]);
      if (!d) continue;
      occupy(c[0], c[1]);
      turrets.push({ id: 'tur' + s, sector: s, x: c[0], y: c[1], wallDir: d.key });
      break;
    }
  }

  // --- Alien spawn vents (wall-mounted prop vents across every sector) ---
  const vents = [];
  let ventId = 0;
  function placeVent(sector, preferCorridor = false) {
    for (let i = 0; i < 120; i++) {
      let cx, cy, sectorMatch;
      if (preferCorridor && corridorCells.size && rng.chance(0.6)) {
        const arr = [...corridorCells];
        const k = arr[rng.int(0, arr.length - 1)];
        cx = k % W; cy = Math.floor(k / W);
        sectorMatch = null;
        // corridor sector = nearest room by sector of closest room center
        let best = 1e9;
        for (const r of rooms) {
          const d = Math.abs(r.cx - cx) + Math.abs(r.cy - cy);
          if (d < best) { best = d; sectorMatch = r.sector; }
        }
      } else {
        const pool = sectorRooms[sector].filter((r) => r.kind !== 'core' || sector === 5);
        if (!pool.length) return;
        const room = rng.pick(pool);
        cx = rng.int(room.x, room.x + room.w - 1);
        cy = rng.int(room.y, room.y + room.h - 1);
        sectorMatch = sector;
      }
      if (sectorMatch !== sector) continue;
      if (tiles[idx(cx, cy)] !== 1) continue;
      if (doorCells.has(cx + ',' + cy) || nearDoor(cx, cy)) continue;
      if (occupied.has(cx + ',' + cy)) continue;
      if (vents.some((v) => Math.abs(v.x - cx) + Math.abs(v.y - cy) < 3)) continue;
      const d = wallDirFor(cx, cy);
      if (!d) continue; // vents mount on a wall face
      occupy(cx, cy);
      vents.push({
        id: 'v' + (ventId++), sector, x: cx, y: cy,
        wallDir: d.key, kind: 'vent',
      });
      return;
    }
    // Deterministic fallback: scan every eligible wall-adjacent floor cell in
    // the sector so the guaranteed vent count cannot silently drop.
    const pool = sectorRooms[sector].filter((r) => r.kind !== 'core' || sector === 5);
    for (const minSep of [2, 1]) {
      for (const room of pool) {
        for (let cy = room.y; cy < room.y + room.h; cy++) {
          for (let cx = room.x; cx < room.x + room.w; cx++) {
            if (tiles[idx(cx, cy)] !== 1) continue;
            if (doorCells.has(cx + ',' + cy) || nearDoor(cx, cy)) continue;
            if (occupied.has(cx + ',' + cy)) continue;
            if (vents.some((v) => Math.abs(v.x - cx) + Math.abs(v.y - cy) < minSep)) continue;
            const d = wallDirFor(cx, cy);
            if (!d) continue;
            occupy(cx, cy);
            vents.push({
              id: 'v' + (ventId++), sector, x: cx, y: cy,
              wallDir: d.key, kind: 'vent',
            });
            return;
          }
        }
      }
    }
  }
  for (let s = 0; s <= 5; s++) {
    const count = s === 0 ? 2 : s === 5 ? 2 : 3;
    for (let i = 0; i < count; i++) placeVent(s, i === 2);
  }

  // --- Meat moss cells (visual only, around alien vents) ---
  const moss = [];
  for (const b of vents) {
    moss.push({ x: b.x, y: b.y });
    let spread = 0;
    for (const d of rng.shuffle(DIRS.slice())) {
      if (spread >= 3) break;
      const nx = b.x + d.dx, ny = b.y + d.dy;
      const k = nx + ',' + ny;
      if (nx <= 0 || ny <= 0 || nx >= W - 1 || ny >= H - 1) continue;
      if (tiles[idx(nx, ny)] !== 1 || occupied.has(k) || doorCells.has(k)) continue;
      occupy(nx, ny);
      moss.push({ x: nx, y: ny });
      spread++;
    }
  }

  // --- Decorative prop set dressing (no collision; deterministic per seed) ---
  const props = [];
  let propId = 0;
  const WALL_PROP_KINDS = new Set(['wall_locker', 'wall_panel', 'wall_fan', 'wall_pipes', 'wall_extinguisher', 'wall_screen']);
  const PROP_THEMES = {
    start: ['crate', 'crate_stack', 'barrel', 'pallet_boxes', 'console_stand', 'wall_locker', 'wall_panel', 'wall_fan', 'tool_cart'],
    cargo: ['crate', 'crate_stack', 'crate', 'barrel', 'barrel_pair', 'pallet_boxes', 'shelf_unit', 'pipe_stack', 'cable_spool', 'wall_locker', 'wall_panel', 'wall_fan'],
    med: ['med_tank', 'specimen_tank', 'gurney', 'shelf_unit', 'console_stand', 'tool_cart', 'wall_locker', 'wall_panel', 'wall_extinguisher'],
    eng: ['generator', 'pipe_stack', 'barrel', 'console_stand', 'tool_cart', 'server_rack', 'cable_spool', 'canister_cluster', 'wall_pipes', 'wall_panel', 'wall_fan', 'wall_screen'],
    cmd: ['console_stand', 'server_rack', 'desk', 'wall_screen', 'wall_locker', 'wall_panel', 'wall_extinguisher', 'crate'],
    reactor: ['med_tank', 'generator', 'pipe_stack', 'console_stand', 'barrel', 'canister_cluster', 'wall_pipes', 'wall_panel', 'wall_screen', 'wall_fan'],
    crew: ['shelf_unit', 'crate', 'desk', 'pallet_boxes', 'wall_locker', 'wall_panel'],
  };
  function propPoolFor(room) {
    const label = (room.label || '').toUpperCase();
    if (room.kind === 'start') return PROP_THEMES.start;
    if (room.kind === 'core') return PROP_THEMES.reactor;
    if (/MED|LAB|MORGUE|PHARM|CRYO|WARD|CLINIC/.test(label)) return PROP_THEMES.med;
    if (/ENGINE|PUMP|GENERATOR|WORKSHOP|REACTOR|COOLANT|MACHINE|SPARES/.test(label)) return PROP_THEMES.eng;
    if (/ARMORY|SECURITY|COMMAND|COMMS|BRIDGE|BRIEF|CONTROL|CONTAIN/.test(label)) return PROP_THEMES.cmd;
    if (/CARGO|STORAGE|FREIGHT|LOADING|HOLD|BAY/.test(label)) return PROP_THEMES.cargo;
    if (/BUNK|CREW|BARRACK|QUARTER/.test(label)) return PROP_THEMES.crew;
    if (room.sector === 1) return PROP_THEMES.cargo;
    if (room.sector === 2) return PROP_THEMES.med;
    if (room.sector === 3 || room.sector === 5) return PROP_THEMES.eng;
    if (room.sector === 4) return PROP_THEMES.cmd;
    return PROP_THEMES.start;
  }
  function placeProp(room, kind) {
    const wallProp = WALL_PROP_KINDS.has(kind);
    for (let i = 0; i < 20; i++) {
      const c = pickRoomCell(room, true);
      if (!c) return false;
      const [px, py] = c;
      if (!wallProp) {
        // Keep spawn/center lanes readable in key rooms.
        if ((room.kind === 'start' || room.kind === 'core') && Math.abs(px - room.cx) <= 1 && Math.abs(py - room.cy) <= 1) continue;
        if (nearDoor(px, py)) continue;
      }
      const d = wallDirFor(px, py);
      if (!d) continue;
      occupy(px, py);
      props.push({
        id: 'p' + (propId++), kind, x: px, y: py,
        wallDir: d.key, place: wallProp ? 'wall' : 'floor',
      });
      return true;
    }
    return false;
  }
  for (const room of rooms) {
    if (room.kind === 'shuttle') continue;
    const pool = propPoolFor(room);
    const area = room.w * room.h;
    const target = Math.max(1, Math.min(6, Math.round(area / 9) + rng.int(0, 1)));
    let placed = 0;
    for (let attempt = 0; attempt < target * 4 && placed < target; attempt++) {
      if (placeProp(room, rng.pick(pool))) placed++;
    }
  }
  // Sparse wall-mounted dressing along corridors (never blocks the walkway).
  const corridorPropKinds = ['wall_panel', 'wall_pipes', 'wall_fan', 'wall_locker', 'wall_screen', 'wall_extinguisher'];
  const corridorArr = [...corridorCells];
  const corridorTarget = Math.min(16, Math.floor(corridorArr.length / 6));
  let corridorPlaced = 0;
  for (let i = 0; i < 260 && corridorPlaced < corridorTarget && corridorArr.length; i++) {
    const k = rng.pick(corridorArr);
    const cx = k % W, cy = Math.floor(k / W);
    if (doorCells.has(cx + ',' + cy) || nearDoor(cx, cy) || occupied.has(cx + ',' + cy)) continue;
    const d = wallDirFor(cx, cy);
    if (!d) continue;
    occupy(cx, cy);
    props.push({
      id: 'p' + (propId++), kind: rng.pick(corridorPropKinds),
      x: cx, y: cy, wallDir: d.key, place: 'wall',
    });
    corridorPlaced++;
  }

  // Every spawn vent is also a wall prop (rendered on the wall face).
  for (const v of vents) {
    props.push({
      id: 'p' + (propId++),
      kind: 'wall_vent',
      x: v.x, y: v.y,
      wallDir: v.wallDir,
      place: 'wall',
      ventId: v.id,
    });
  }

  // --- Sanity: player spawn cells must be free floor ---
  if (tiles[idx(startRoom.cx, startRoom.cy)] !== 1) return null;
  if (tiles[idx(shuttleRoom.cx, shuttleRoom.cy)] !== 1) return null;

  // --- Progression sanity: gates must be real chokepoints ---
  const doorCellSet = new Set(doors.map((d) => idx(d.x, d.y)));
  function flood(openGateLevel) {
    // open gates have poweredBy <= openGateLevel (0 = always open)
    const blocked = new Set();
    for (const d of doors) if (d.kind !== 'shuttle' && d.poweredBy > openGateLevel) blocked.add(idx(d.x, d.y));
    const seen = new Uint8Array(W * H);
    const q = [[startRoom.cx, startRoom.cy]];
    seen[idx(startRoom.cx, startRoom.cy)] = 1;
    while (q.length) {
      const [x, y] = q.pop();
      for (const d of DIRS) {
        const nx = x + d.dx, ny = y + d.dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const ni = idx(nx, ny);
        if (seen[ni] || tiles[ni] !== 1 || blocked.has(ni)) continue;
        seen[ni] = 1; q.push([nx, ny]);
      }
    }
    return seen;
  }
  // Shuttle must be isolated until its hatch door opens: flood from shuttle
  // with every door closed except the shuttle door must not reach startRoom.
  {
    const seenS = new Uint8Array(W * H);
    const qS = [[shuttleRoom.cx, shuttleRoom.cy]];
    seenS[idx(shuttleRoom.cx, shuttleRoom.cy)] = 1;
    const sDoorIdx = idx(shuttleDoor.x, shuttleDoor.y);
    while (qS.length) {
      const [x, y] = qS.pop();
      for (const d of DIRS) {
        const nx = x + d.dx, ny = y + d.dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const ni = idx(nx, ny);
        if (seenS[ni] || tiles[ni] !== 1) continue;
        if (ni === sDoorIdx) continue;
        // Block every other door too (gates are closed at start).
        if (doors.some((dd) => dd !== shuttleDoor && idx(dd.x, dd.y) === ni)) continue;
        seenS[ni] = 1; qS.push([nx, ny]);
      }
    }
    if (seenS[idx(startRoom.cx, startRoom.cy)]) return null;
  }
  const coreTarget = { cx: coreRoom.x + 1, cy: coreRoom.y + 1 };
  for (let k = 0; k <= 4; k++) {
    const seen = flood(k);
    // gate k opens the way to spine[k+1] (or the core after Command)
    const target = k < 4 ? spine[k + 1] : coreTarget;
    if (!seen[idx(target.cx, target.cy)]) return null;
    // nothing beyond that may be reachable yet
    for (let j = k + 2; j <= 4; j++) {
      if (seen[idx(spine[j].cx, spine[j].cy)]) return null;
    }
    if (k < 4 && seen[idx(coreTarget.cx, coreTarget.cy)]) return null;
  }
  const allSeen = flood(4);
  const mustReach = [
    [shuttleRoom.cx, shuttleRoom.cy],
    ...breakers.map((b) => [b.x, b.y]),
    ...terminals.map((t) => [t.x, t.y]),
    ...containers.map((c) => [c.x, c.y]),
    ...turrets.map((t) => [t.x, t.y]),
    [startRoom.cx, startRoom.cy],
  ];
  for (const [x, y] of mustReach) if (!allSeen[idx(x, y)]) return null;
  for (const s of spine) if (s !== coreRoom && !allSeen[idx(s.cx, s.cy)]) return null;
  if (!allSeen[idx(coreTarget.cx, coreTarget.cy)]) return null;
  // Every floor tile should be reachable (no sealed pockets)
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    if (tiles[idx(x, y)] === 1 && !allSeen[idx(x, y)]) return null;
  }

  return {
    w: W, h: H, tile: TILE,
    tiles: Array.from(tiles),
    rooms: rooms.map((r) => ({
      id: r.id, x: r.x, y: r.y, w: r.w, h: r.h, cx: r.cx, cy: r.cy,
      sector: r.sector, kind: r.kind, label: r.label,
    })),
    sectors: SECTOR_DEFS.map((s) => ({
      id: s.id, key: s.key, name: s.name,
      rooms: rooms.filter((r) => r.sector === s.id).map((r) => r.id),
    })),
    doors,
    breakers,
    terminals,
    containers,
    turrets,
    vents,
    moss,
    props,
    shuttle,
    reactor: {
      x: pillX, y: pillY, cx: pillX + 1, cy: pillY + 1,
      wx: (pillX + 1) * TILE, wz: (pillY + 1) * TILE,
    },
  };
}
