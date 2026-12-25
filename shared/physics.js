// Shared grid collision + hitscan raycasting. Pure ESM, Node + browser.
import { TILE, PLAYER_RADIUS, WALK_SPEED, SPRINT_SPEED, HEAVY_WEIGHT, BACKPACK_WEIGHT } from './constants.js';

export function makeCollider(map, doorOpen) {
  const doorAt = new Map();
  map.doors.forEach((d, i) => doorAt.set(d.y * map.w + d.x, i));
  return {
    map,
    doorAt,
    doorOpen: doorOpen || map.doors.map((d) => !!d.open),
    solidAt(tx, ty) {
      if (tx < 0 || ty < 0 || tx >= this.map.w || ty >= this.map.h) return true;
      if (this.map.tiles[ty * this.map.w + tx] !== 1) return true;
      const di = this.doorAt.get(ty * this.map.w + tx);
      if (di !== undefined && !this.doorOpen[di]) return true;
      return false;
    },
    updateDoors(openArr) {
      if (openArr && openArr.length === this.doorOpen.length) {
        for (let i = 0; i < openArr.length; i++) this.doorOpen[i] = !!openArr[i];
      }
    },
  };
}

// Axis-separated AABB-vs-grid movement. Returns {x, z}.
export function moveCollide(collider, x, z, dx, dz, radius = PLAYER_RADIUS) {
  const T = TILE;
  const EPS = 1e-4;
  if (dx !== 0) {
    let nx = x + dx;
    const ty0 = Math.floor((z - radius) / T);
    const ty1 = Math.floor((z + radius) / T);
    if (dx > 0) {
      const tx0 = Math.floor((x + radius) / T);
      const tx1 = Math.floor((nx + radius) / T);
      for (let tx = tx0; tx <= tx1; tx++) {
        for (let ty = ty0; ty <= ty1; ty++) {
          if (collider.solidAt(tx, ty)) { nx = Math.min(nx, tx * T - radius - EPS); break; }
        }
      }
    } else {
      const tx0 = Math.floor((x - radius) / T);
      const tx1 = Math.floor((nx - radius) / T);
      for (let tx = tx0; tx >= tx1; tx--) {
        for (let ty = ty0; ty <= ty1; ty++) {
          if (collider.solidAt(tx, ty)) { nx = Math.max(nx, (tx + 1) * T + radius + EPS); break; }
        }
      }
    }
    if (dx > 0) nx = Math.max(x, Math.min(nx, x + dx));
    else nx = Math.min(x, Math.max(nx, x + dx));
    x = nx;
  }
  if (dz !== 0) {
    let nz = z + dz;
    const tx0 = Math.floor((x - radius) / T);
    const tx1 = Math.floor((x + radius) / T);
    if (dz > 0) {
      const ty0 = Math.floor((z + radius) / T);
      const ty1 = Math.floor((nz + radius) / T);
      for (let ty = ty0; ty <= ty1; ty++) {
        for (let tx = tx0; tx <= tx1; tx++) {
          if (collider.solidAt(tx, ty)) { nz = Math.min(nz, ty * T - radius - EPS); break; }
        }
      }
    } else {
      const ty0 = Math.floor((z - radius) / T);
      const ty1 = Math.floor((nz - radius) / T);
      for (let ty = ty0; ty >= ty1; ty--) {
        for (let tx = tx0; tx <= tx1; tx++) {
          if (collider.solidAt(tx, ty)) { nz = Math.max(nz, (ty + 1) * T + radius + EPS); break; }
        }
      }
    }
    if (dz > 0) nz = Math.max(z, Math.min(nz, z + dz));
    else nz = Math.min(z, Math.max(nz, z + dz));
    z = nz;
  }
  return { x, z };
}

// Shared per-step player movement from input. Pure + deterministic.
export function stepPlayerMovement(collider, player, input, dt) {
  const { W: kW, S: kS, A: kA, D: kD, SPRINT: kSprint } = { W: 1, S: 2, A: 4, D: 8, SPRINT: 16 };
  const keys = input.keys | 0;
  const yaw = input.yaw || 0;
  let fwd = 0, strafe = 0;
  if (keys & kW) fwd += 1;
  if (keys & kS) fwd -= 1;
  if (keys & kD) strafe += 1;
  if (keys & kA) strafe -= 1;
  if (fwd === 0 && strafe === 0) return { x: player.x, z: player.z };
  const len = Math.hypot(fwd, strafe);
  fwd /= len; strafe /= len;
  // forward is -Z at yaw 0, right is +X at yaw 0
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  const rx = Math.cos(yaw), rz = -Math.sin(yaw);
  let dirX = fx * fwd + rx * strafe;
  let dirZ = fz * fwd + rz * strafe;
  let speed = WALK_SPEED;
  if ((keys & kSprint) && fwd > 0) {
    let mult = 1;
    const weight = player.carryWeight || 0;
    if (weight > HEAVY_WEIGHT) {
      const span = Math.max(1e-6, BACKPACK_WEIGHT - HEAVY_WEIGHT);
      const t = Math.min(1, (weight - HEAVY_WEIGHT) / span);
      mult = Math.max(0.58, 1 - t * 0.42);
    }
    speed = SPRINT_SPEED * mult;
  }
  return moveCollide(collider, player.x, player.z, dirX * speed * dt, dirZ * speed * dt, player.radius || PLAYER_RADIUS);
}

// DDA grid raycast against solid tiles. Returns {dist, x, z, nx, nz, hit} or null.
export function raycastGrid(collider, ox, oz, dx, dz, maxDist) {
  const T = TILE;
  const len = Math.hypot(dx, dz);
  if (len < 1e-9) return null;
  dx /= len; dz /= len;
  let tx = Math.floor(ox / T), ty = Math.floor(oz / T);
  const stepX = dx > 0 ? 1 : -1, stepY = dz > 0 ? 1 : -1;
  const tDeltaX = dx !== 0 ? Math.abs(T / dx) : Infinity;
  const tDeltaY = dz !== 0 ? Math.abs(T / dz) : Infinity;
  let tMaxX = dx !== 0 ? ((dx > 0 ? (tx + 1) * T - ox : ox - tx * T) / Math.abs(dx)) : Infinity;
  let tMaxY = dz !== 0 ? ((dz > 0 ? (ty + 1) * T - oz : oz - ty * T) / Math.abs(dz)) : Infinity;
  let dist = 0, nx = 0, nz = 0;
  for (let i = 0; i < 400; i++) {
    if (tMaxX < tMaxY) {
      dist = tMaxX; tMaxX += tDeltaX; tx += stepX; nx = -stepX; nz = 0;
    } else {
      dist = tMaxY; tMaxY += tDeltaY; ty += stepY; nx = 0; nz = -stepY;
    }
    if (dist > maxDist) return null;
    if (collider.solidAt(tx, ty)) {
      return { dist, x: ox + dx * dist, z: oz + dz * dist, nx, nz, tx, ty };
    }
  }
  return null;
}

export function hasLOS(collider, x1, z1, x2, z2) {
  const dx = x2 - x1, dz = z2 - z1;
  const d = Math.hypot(dx, dz);
  if (d < 1e-6) return true;
  const hit = raycastGrid(collider, x1, z1, dx, dz, d);
  return !hit;
}

// Ray vs finite vertical cylinder in 3D (enemy/player hitbox, full pitch aiming).
// Direction (dx, dy, dz) should be unit length. Returns hit distance or null.
export function rayCylinder3D(ox, oy, oz, dx, dy, dz, cx, cz, radius, yMin, yMax, maxDist) {
  const px = ox - cx, pz = oz - cz;
  const a = dx * dx + dz * dz;
  const c = px * px + pz * pz - radius * radius;
  let t0, t1;
  if (a < 1e-10) {
    // Looking straight up/down: only hits if already within the radius.
    if (c > 0) return null;
    t0 = 0; t1 = maxDist;
  } else {
    const b = px * dx + pz * dz;
    const disc = b * b - a * c;
    if (disc < 0) return null;
    const sq = Math.sqrt(disc);
    t0 = (-b - sq) / a;
    t1 = (-b + sq) / a;
  }
  if (Math.abs(dy) < 1e-10) {
    if (oy < yMin || oy > yMax) return null;
  } else {
    let ty0 = (yMin - oy) / dy;
    let ty1 = (yMax - oy) / dy;
    if (ty0 > ty1) { const tmp = ty0; ty0 = ty1; ty1 = tmp; }
    t0 = Math.max(t0, ty0);
    t1 = Math.min(t1, ty1);
  }
  if (t1 < 0 || t0 > t1) return null;
  const t = Math.max(t0, 0);
  if (t > t1 || t > maxDist) return null;
  return t;
}

// Ray vs vertical cylinder (enemy/player hitbox). Returns distance or null.
export function rayCylinder(ox, oz, dx, dz, cx, cz, radius, maxDist) {
  const len = Math.hypot(dx, dz);
  if (len < 1e-9) return null;
  dx /= len; dz /= len;
  const ex = cx - ox, ez = cz - oz;
  const proj = ex * dx + ez * dz;
  if (proj < 0) return null;
  const perp2 = ex * ex + ez * ez - proj * proj;
  const r2 = radius * radius;
  if (perp2 > r2) return null;
  const back = Math.sqrt(Math.max(0, r2 - perp2));
  let t = proj - back;
  if (t < 0) t = proj + back;
  if (t < 0 || t > maxDist) return null;
  return t;
}
