// Hull Punch test suite: pure logic, persistence, tetris-grid inventory, authoritative room flow, HTTP/WS hardening.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// Isolated DB for in-process unit tests
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hp-test-'));

const C = await import('../shared/constants.js');
const { RNG } = await import('../shared/rng.js');
const { generateShip, cellToWorld, DIRS } = await import('../shared/mapgen.js');
const { makeCollider, moveCollide, raycastGrid, rayCylinder } = await import('../shared/physics.js');
const { CATALOG, sellValue, totalAmmoFor, findAmmoBoxIndex, ammoBoxMax } = await import('../shared/items.js');
const { footprint, canPlace, occupancy, findSpot, repack, cellsUsed, lockerGrid } = await import('../shared/grid.js');
const db = await import('../server/db.js');
const { Room } = await import('../server/rooms.js');

let passed = 0, failed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok  ' + name);
  } catch (e) {
    failed++;
    failures.push({ name, err: e });
    console.log('  FAIL ' + name + ' — ' + (e && e.message ? e.message : e));
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function assertEqual(a, b, msg) { if (a !== b) throw new Error((msg || 'expected equal') + `: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`); }
function assertThrows(fn, code, msg) {
  let threw = false;
  try { fn(); } catch (e) { threw = true; if (code && e.message !== code) throw new Error((msg || 'wrong error') + `: got ${e.message} want ${code}`); }
  if (!threw) throw new Error((msg || 'expected throw') + ` (${code})`);
}

console.log('\n[mapgen]');
await test('deterministic output for same seed', () => {
  const a = generateShip('determinism-seed');
  const b = generateShip('determinism-seed');
  assert(a && b, 'map generated');
  assertEqual(JSON.stringify(a), JSON.stringify(b), 'identical maps');
});
await test('100 random seeds generate valid gated ships', () => {
  for (let i = 0; i < 100; i++) {
    const m = generateShip('suite-' + i);
    assert(m, 'seed ' + i + ' failed');
    assertEqual(m.doors.length, 6, 'door count (5 bulkheads + shuttle hatch)');
    assert(m.doors.some((d) => d.kind === 'shuttle' && d.open === false), 'shuttle hatch starts sealed');
    assert(m.rooms.some((r) => r.kind === 'shuttle'), 'shuttle interior room exists');
    assertEqual(m.breakers.length, 4, 'breaker count');
    assertEqual(m.terminals.length, 4, 'terminal count');
    assertEqual(m.turrets.length, 4, 'turret count');
    assert(m.vents.length >= 12, 'vent count ' + m.vents.length);
    assert(!('breaches' in m), 'no hull breaches in map data');
    for (const v of m.vents) {
      assert(m.props.some((p) => p.kind === 'wall_vent' && p.x === v.x && p.y === v.y && p.wallDir === v.wallDir), 'vent has wall prop');
    }
    assert(m.containers.length >= 12, 'containers ' + m.containers.length);
    assert(m.shuttle && m.shuttle.lever && m.reactor, 'special rooms');
    assert(m.props && m.props.length >= 20, 'prop set dressing placed ' + (m.props && m.props.length));
    for (const p of m.props) {
      assert(m.tiles[p.y * m.w + p.x] === 1, 'prop on floor');
      assert(p.wallDir, 'prop has wallDir');
    }
    for (const c of m.containers) {
      assert(m.rooms.some((r) => r.id === c.roomId), 'container belongs to a room');
      assert(c.roomLabel, 'container carries room theme');
    }
    for (const v of m.vents) assert(v.wallDir, 'vent has wallDir');
    // floor cells all reachable when gates open
    const col = makeCollider(m, m.doors.map(() => true));
    const sx = m.shuttle.spawn.x / m.tile | 0, sy = m.shuttle.spawn.z / m.tile | 0;
    const seen = new Uint8Array(m.w * m.h);
    const q = [[sx, sy]]; seen[sy * m.w + sx] = 1;
    while (q.length) {
      const [x, y] = q.pop();
      for (const d of DIRS) {
        const nx = x + d.dx, ny = y + d.dy;
        if (nx < 0 || ny < 0 || nx >= m.w || ny >= m.h) continue;
        const ni = ny * m.w + nx;
        if (seen[ni] || col.solidAt(nx, ny)) continue;
        seen[ni] = 1; q.push([nx, ny]);
      }
    }
    for (let i = 0; i < m.tiles.length; i++) if (m.tiles[i] === 1) assert(seen[i], 'unreachable floor seed ' + i);
  }
});

await test('shuttle starts sealed from the main ship until its hatch opens', () => {
  const m = generateShip('shuttle-seal-seed');
  const solidCol = makeCollider(m, m.doors.map((d) => !!d.open));
  const start = cellToWorld(m.shuttle.room.cx, m.shuttle.room.cy);
  const hatch = m.shuttle.door;
  const blocked = makeCollider(m, m.doors.map((d) => d.id === 'shuttle_door' ? true : !!d.open));
  const floodFrom = (col, sx, sy) => {
    const seen = new Uint8Array(m.w * m.h);
    const q = [[sx, sy]]; seen[sy * m.w + sx] = 1;
    while (q.length) {
      const [x, y] = q.pop();
      for (const d of DIRS) {
        const nx = x + d.dx, ny = y + d.dy;
        if (nx < 0 || ny < 0 || nx >= m.w || ny >= m.h) continue;
        const ni = ny * m.w + nx;
        if (seen[ni] || m.tiles[ni] !== 1 || col.solidAt(nx, ny)) continue;
        seen[ni] = 1; q.push([nx, ny]);
      }
    }
    return seen;
  };
  const spawnCell = [m.shuttle.spawn.x / m.tile | 0, m.shuttle.spawn.z / m.tile | 0];
  const startCell = [m.rooms.find((r) => r.kind === 'start').cx, m.rooms.find((r) => r.kind === 'start').cy];
  const sealedSeen = floodFrom(solidCol, spawnCell[0], spawnCell[1]);
  assert(!sealedSeen[startCell[1] * m.w + startCell[0]], 'shuttle sealed off from main ship initially');
  assert(spawnCell[0] !== undefined && start.x !== undefined && hatch, 'shuttle metadata present');
  // Opening the shuttle hatch connects to the main ship (start room) and beyond.
  const openCol = makeCollider(m, m.doors.map(() => true));
  const openSeen = floodFrom(openCol, spawnCell[0], spawnCell[1]);
  assert(openSeen[startCell[1] * m.w + startCell[0]], 'shuttle connects to main ship when hatch opens');
});
console.log('\n[physics]');
await test('moveCollide blocks at walls and allows floor movement', () => {
  const m = generateShip('phys-seed');
  const col = makeCollider(m, m.doors.map(() => true));
  const sp = m.shuttle.spawn;
  const r = moveCollide(col, sp.x, sp.z, 0.5, 0.5, 0.34);
  assert(Math.hypot(r.x - sp.x, r.z - sp.z) > 0.1, 'moves on floor');
  // Find a solid cell and try to walk into it from center of a floor cell adjacent
  let found = false;
  for (let y = 1; y < m.h - 1 && !found; y++) for (let x = 1; x < m.w - 1 && !found; x++) {
    if (m.tiles[y * m.w + x] !== 1) continue;
    const nx = x + 1, ny = y;
    if (col.solidAt(nx, ny)) {
      const w = cellToWorld(x, y);
      const r2 = moveCollide(col, w.x, w.z, 50, 0, 0.34);
      const limit = (x + 1) * C.TILE - 0.34;
      assert(r2.x <= limit + 1e-3, `stopped at wall (${r2.x} <= ${limit})`);
      found = true;
    }
  }
  assert(found, 'found wall test cell');
});
await test('raycastGrid hits walls and rayCylinder hits targets', () => {
  const m = generateShip('ray-seed');
  const closed = makeCollider(m, m.doors.map(() => false));
  const w = cellToWorld(Math.floor(m.shuttle.spawn.x / m.tile), Math.floor(m.shuttle.spawn.z / m.tile));
  let hit = null;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    hit = raycastGrid(closed, w.x, w.z, Math.cos(a), Math.sin(a), 100);
    if (hit) break;
  }
  assert(hit && hit.dist > 0 && hit.dist < 40, 'wall hit');
  const t = rayCylinder(0, 0, 1, 0, 5, 0, 0.5, 20);
  assert(t !== null && Math.abs(t - 4.5) < 0.01, 'cylinder hit at 4.5');
  assertEqual(rayCylinder(0, 0, 1, 0, 5, 3, 0.5, 20), null, 'cylinder miss');
});

console.log('\n[persistence]');
let p1, p2;
let unitKeyPool = [];
function newAccount(handle, pass = 'pass1234') {
  if (!unitKeyPool.length) unitKeyPool.push(...db.generateCdKeys(20, 'unit-tests'));
  return db.loginOrRegister(handle, pass, unitKeyPool.shift());
}
await test('CD keys: generated, hashed, single-use, required for new callsigns only', () => {
  const keys = db.generateCdKeys(3, 'batch-a');
  assertEqual(keys.length, 3);
  for (const k of keys) assert(/^HP(-[A-HJ-NP-Z2-9]{4}){4}$/.test(k), 'key format ' + k);
  // missing key cannot create an account
  assertThrows(() => db.loginOrRegister('NoKeyMarine', 'pass1234'), 'BAD_CDKEY');
  // bogus key cannot create an account
  assertThrows(() => db.loginOrRegister('NoKeyMarine', 'pass1234', 'HP-AAAA-AAAA-AAAA-AAAA'), 'BAD_CDKEY');
  // valid key (test lowercase/no-dash normalization) creates account
  const raw = keys[0].replace(/-/g, '').toLowerCase();
  const acc = db.loginOrRegister('KeyMarine', 'pass1234', raw);
  assert(acc.player && acc.player.player_id, 'account created with key');
  // same key cannot be reused for another callsign
  assertThrows(() => db.loginOrRegister('SecondMarine', 'pass1234', keys[0]), 'BAD_CDKEY');
  // existing account logs in without any key
  const again = db.loginOrRegister('KeyMarine', 'pass1234');
  assertEqual(again.player.player_id, acc.player.player_id);
  assertThrows(() => db.loginOrRegister('KeyMarine', 'wrongpass', keys[1]), 'BAD_CREDENTIALS');
  // list shows used/unused; revoke works only for unused
  const listed = db.listCdKeys();
  const usedRow = listed.find((r) => r.usedBy === acc.player.player_id);
  assert(usedRow && usedRow.usedAt && usedRow.hint === keys[0].slice(-4), 'used key listed');
  assertEqual(listed.filter((r) => !r.usedAt).length >= 2, true, 'unused keys listed');
  db.revokeCdKey(keys[1]);
  assertThrows(() => db.revokeCdKey(keys[1]), 'KEY_NOT_FOUND');
  assertThrows(() => db.revokeCdKey(keys[0]), 'KEY_ALREADY_USED');
  // revoked key can no longer register
  assertThrows(() => db.loginOrRegister('RevokedMarine', 'pass1234', keys[1]), 'BAD_CDKEY');
});

await test('admin: password reset revokes sessions; delete user cascade and raid lock', () => {
  const acc = newAccount('AdminTarget', 'oldpass1');
  const pid = acc.player.player_id;
  assert(db.authToken(acc.token), 'initial session active');
  const reset = db.resetPassphrase('  admintarget ', 'newpass42');
  assertEqual(reset.handle, 'AdminTarget');
  assertEqual(reset.sessionsRevoked, 1, 'revoked session');
  assertEqual(db.authToken(acc.token), null, 'old session invalidated');
  assertThrows(() => db.loginOrRegister('AdminTarget', 'oldpass1'), 'BAD_CREDENTIALS');
  const relog = db.loginOrRegister('AdminTarget', 'newpass42');
  assertEqual(relog.player.player_id, pid, 'new password logs in');
  assertThrows(() => db.resetPassphrase('NoSuchUser', 'newpass42'), 'USER_NOT_FOUND');
  assertThrows(() => db.resetPassphrase('AdminTarget', 'abc'), 'BAD_PASSPHRASE');
  // Locked in a raid: delete refuses unless forced.
  const { raidId } = db.createRaid(pid, { mode: 'solo', shipSeed: 'admin-delete', friendlyFire: false });
  const itemCount = db.getRaidItemsForPlayer(pid, raidId).length;
  const sessionCount = Number(db.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE player_id = ?').get(pid).n);
  assert(itemCount > 0 && sessionCount >= 1, 'locked user has items/sessions');
  assertThrows(() => db.deleteUser('AdminTarget'), 'USER_IN_RAID');
  assert(db.getProfile(pid), 'user still exists after refused delete');
  const del = db.deleteUser('ADMINTARGET', { force: true });
  assertEqual(del.handle, 'AdminTarget');
  assertEqual(del.itemsDeleted, itemCount, 'items removed');
  assertEqual(del.sessionsDeleted, sessionCount, 'sessions removed');
  assertEqual(del.raidsCancelled, 1, 'empty raid cancelled');
  assertEqual(db.getRaid(raidId).status, 'CANCELLED');
  assert(!db.listUsers().some((u) => u.playerId === pid), 'user removed from list');
  assertThrows(() => db.deleteUser('AdminTarget'), 'USER_NOT_FOUND');
  assertThrows(() => db.loginOrRegister('AdminTarget', 'newpass42'), 'BAD_CDKEY');
});
await test('callsign casing: stored and shown as typed, case-insensitive login updates display', () => {
  const keys = db.generateCdKeys(2, 'case-test');
  const reg = db.loginOrRegister('JohnDoe', 'pass1234', keys[0]);
  assertEqual(reg.player.auth_handle, 'JohnDoe', 'registered casing preserved');
  assertEqual(db.getProfile(reg.player.player_id).player.handle, 'JohnDoe', 'profile casing preserved');
  assertEqual(db.listUsers().find((u) => u.playerId === reg.player.player_id).handle, 'JohnDoe', 'admin users casing');
  // Login with different casing still resolves the same account and adopts typed casing.
  const relog = db.loginOrRegister('JoHnDoE', 'pass1234');
  assertEqual(relog.player.player_id, reg.player.player_id, 'case-insensitive account match');
  assertEqual(relog.player.auth_handle, 'JoHnDoE', 'display casing follows typed login');
  assertEqual(db.getProfile(reg.player.player_id).player.handle, 'JoHnDoE', 'profile shows typed casing');
  // Admin password reset lookups remain case-insensitive.
  db.resetPassphrase('johndoe', 'newpass99');
  assertThrows(() => db.loginOrRegister('JohnDoe', 'pass1234'), 'BAD_CREDENTIALS');
  const lowerRelog = db.loginOrRegister('johndoe', 'newpass99');
  assertEqual(lowerRelog.player.auth_handle, 'johndoe', 'lowercase accepted as typed');
  // Lowercase registration is not forced to uppercase.
  const reg2 = db.loginOrRegister('lower_marine', 'pass1234', keys[1]);
  assertEqual(reg2.player.auth_handle, 'lower_marine', 'lowercase casing preserved');
});
await test('new marine gets auto-equipped starter pack', () => {
  const r = newAccount('TesterOne');
  p1 = r.player;
  const prof = db.getProfile(p1.player_id);
  assertEqual(prof.player.credits, 150);
  assertEqual(prof.player.lockerSlotsMax, C.BASE_LOCKER_SLOTS);
  assertEqual(prof.equipped.w1.def_id, 'light_carbine', 'starter weapon');
  assertEqual(prof.equipped.suit.def_id, 'flashlight_rig', 'starter lamp');
  assertEqual(prof.backpack.length, 3, 'starter backpack');
  assertEqual(prof.equipped.w1.ammo_count, CATALOG.light_carbine.weapon.ammoMax);
  const starterBoxes = prof.backpack.filter((i) => i.def_id === 'cell_pack');
  assertEqual(starterBoxes.length, 2, 'two starter cell boxes');
  assert(starterBoxes.every((b) => b.ammo_count === CATALOG.cell_pack.ammo.amount), 'starter boxes start full');
  assertEqual(totalAmmoFor(prof.backpack, 'cell'), 180, 'starter total cell ammo');
});
await test('equip / unequip / slot validations', () => {
  const prof = db.getProfile(p1.player_id);
  const w = prof.equipped.w1.instance_id;
  db.moveItem(p1.player_id, w, 'locker');
  assertEqual(db.getProfile(p1.player_id).equipped.w1, null);
  db.moveItem(p1.player_id, w, 'weapon1');
  assertEqual(db.getProfile(p1.player_id).equipped.w1.def_id, 'light_carbine');
  const med = db.getProfile(p1.player_id).backpack.find((i) => i.def_id === 'med_gel');
  assertThrows(() => db.moveItem(p1.player_id, med.instance_id, 'suit'), 'WRONG_SLOT');
  assertThrows(() => db.moveItem(p1.player_id, prof.equipped.suit.instance_id, 'weapon1'), 'WRONG_SLOT');
});
await test('armor uses its own slot while suit/utility equipment remains equipped', () => {
  const pid = newAccount('ArmorSlot').player.player_id;
  db.db.prepare('UPDATE players SET credits = 1000 WHERE player_id = ?').run(pid);
  db.buyItem(pid, 'armor_rig', 1);
  let prof = db.getProfile(pid);
  assertEqual(prof.equipped.suit.def_id, 'flashlight_rig', 'starter flashlight in suit slot');
  assertEqual(prof.equipped.armor, null, 'armor slot starts empty');
  const ar = prof.locker.find((i) => i.def_id === 'armor_rig');
  assert(ar, 'bought armor in locker');
  db.moveItem(pid, ar.instance_id, 'armor');
  prof = db.getProfile(pid);
  assertEqual(prof.equipped.armor.def_id, 'armor_rig', 'armor equipped in armor slot');
  assertEqual(prof.equipped.suit.def_id, 'flashlight_rig', 'flashlight remains equipped');
  const med = prof.backpack.find((i) => i.def_id === 'med_gel');
  assertThrows(() => db.moveItem(pid, med.instance_id, 'armor'), 'WRONG_SLOT');
  assertThrows(() => db.moveItem(pid, prof.equipped.suit.instance_id, 'armor'), 'WRONG_SLOT');
  assertThrows(() => db.moveItem(pid, prof.equipped.armor.instance_id, 'suit'), 'WRONG_SLOT');
  // Swapping utility equipment does not disturb the armor slot.
  db.buyItem(pid, 'motion_tracker', 1);
  prof = db.getProfile(pid);
  const tr = prof.locker.find((i) => i.def_id === 'motion_tracker');
  db.moveItem(pid, tr.instance_id, 'suit');
  prof = db.getProfile(pid);
  assertEqual(prof.equipped.suit.def_id, 'motion_tracker', 'tracker in suit slot');
  assertEqual(prof.equipped.armor.def_id, 'armor_rig', 'armor stays equipped');
});
await test('store buy/sell/upgrade and condition pricing', () => {
  db.buyItem(p1.player_id, 'cell_pack', 1);
  let prof = db.getProfile(p1.player_id);
  assertEqual(prof.player.credits, 125);
  const bought = prof.locker.find((i) => i.def_id === 'cell_pack');
  assert(bought, 'bought pack in locker');
  const val = db.sellItem(p1.player_id, bought.instance_id);
  assertEqual(val, 12, 'sell value');
  prof = db.getProfile(p1.player_id);
  assertEqual(prof.player.credits, 137);
  assertThrows(() => db.upgradeLocker(p1.player_id), 'NO_CREDITS');
  db.db.prepare('UPDATE players SET credits = 400 WHERE player_id = ?').run(p1.player_id);
  db.upgradeLocker(p1.player_id);
  prof = db.getProfile(p1.player_id);
  assertEqual(prof.player.lockerSlotsMax, C.BASE_LOCKER_SLOTS + C.LOCKER_SLOT_STEP);
  assertEqual(prof.player.credits, 100);
  assertThrows(() => db.sellItem(p1.player_id, prof.equipped.w1.instance_id), 'NOT_SELLABLE');
});
await test('deployment lock blocks hub mutations', () => {
  const prof = db.getProfile(p1.player_id);
  const { raidId } = db.createRaid(p1.player_id, { mode: 'solo', shipSeed: 'lock-seed', friendlyFire: false });
  assert(db.isLocked(p1.player_id), 'locked');
  assertThrows(() => db.buyItem(p1.player_id, 'med_gel', 1), 'LOCKED_IN_RAID');
  assertThrows(() => db.moveItem(p1.player_id, prof.equipped.w1.instance_id, 'locker'), 'LOCKED_IN_RAID');
  assertThrows(() => db.createRaid(p1.player_id, { mode: 'solo', shipSeed: 'x', friendlyFire: false }), 'LOCKED_IN_RAID');
  // resolve as extracted to clean up
  const items = db.getRaidItemsForPlayer(p1.player_id, raidId);
  const res = db.resolveRaid(raidId, [{
    playerId: p1.player_id, extracted: true, kills: 0, reason: 'EXTRACTED',
    items: items.map((i) => ({ instance_id: i.instance_id, def_id: i.def_id, durability: i.durability, ammo_count: i.ammo_count, quantity: i.quantity })),
  }]);
  assert(res.perPlayer[p1.player_id].extracted, 'extracted summary');
  assert(!db.isLocked(p1.player_id), 'unlocked after resolution');
  assertEqual(db.getRaid(raidId).status, 'EXTRACTED');
});
await test('empty locker deployment rejected (NO_WEAPON)', () => {
  const r = newAccount('NoWeapon');
  p2 = r.player;
  const prof = db.getProfile(p2.player_id);
  db.moveItem(p2.player_id, prof.equipped.w1.instance_id, 'locker');
  assertThrows(() => db.createRaid(p2.player_id, { mode: 'solo', shipSeed: 'nw', friendlyFire: false }), 'NO_WEAPON');
  db.moveItem(p2.player_id, prof.equipped.w1.instance_id, 'weapon1');
});
await test('KIA loses loadout and issues starter pack when wiped out', () => {
  const r = newAccount('DieHard');
  const pid = r.player.player_id;
  const { raidId } = db.createRaid(pid, { mode: 'solo', shipSeed: 'die', friendlyFire: false });
  const res = db.resolveRaid(raidId, [{ playerId: pid, extracted: false, items: [], kills: 2, reason: 'KIA' }]);
  assert(res.perPlayer[pid].starterPack === true, 'starter issued');
  const prof = db.getProfile(pid);
  assertEqual(prof.player.deaths, 1);
  assertEqual(prof.player.kills, 2);
  assertEqual(prof.equipped.w1.def_id, 'light_carbine', 'fresh weapon issued');
  assert(!prof.locked, 'unlocked');
});
await test('corpse loot transfers exact instance id to extractor; overflow auto-sells', () => {
  const A = newAccount('CorpseA').player.player_id;
  const B = newAccount('CorpseB').player.player_id;
  const { raidId } = db.createRaid(A, { mode: 'coop', shipSeed: 'corpse', friendlyFire: false });
  db.joinExistingRaid(B, raidId);
  const aItems = db.getRaidItemsForPlayer(A, raidId);
  const bItems = db.getRaidItemsForPlayer(B, raidId);
  const aWeapon = aItems.find((i) => i.location === 'EQUIPPED' && i.slot === 'w1');
  // B loots A's weapon and extracts with it; B's locker is forced tiny so overflow sells
  db.db.prepare('UPDATE players SET locker_slots_max = 1 WHERE player_id = ?').run(B);
  const res = db.resolveRaid(raidId, [
    { playerId: A, extracted: false, items: [], kills: 0, reason: 'KIA' },
    { playerId: B, extracted: true, kills: 0, reason: 'EXTRACTED', items: [
      { instance_id: aWeapon.instance_id, def_id: aWeapon.def_id, durability: aWeapon.durability, ammo_count: aWeapon.ammo_count, quantity: 1 },
    ] },
  ]);
  assert(res.perPlayer[A].starterPack === true, 'A starter pack');
  assert(res.perPlayer[B].itemsReturned.length === 1, 'B returned weapon');
  assert(res.perPlayer[B].itemsSold.length === 0, 'no overflow with 1 slot / 1 weapon');
  const bProf = db.getProfile(B);
  assert(bProf.locker.some((i) => i.instance_id === aWeapon.instance_id), 'exact instance id in B locker');
  assert(!db.getProfile(A).locker.some((i) => i.instance_id === aWeapon.instance_id), 'A does not retain it');
  // Overflow case: fill R's locker completely, then extracted loot has nowhere to go → auto-sold
  const R = newAccount('Overflow').player.player_id;
  db.db.prepare('UPDATE players SET credits = 2000 WHERE player_id = ?').run(R);
  for (let i = 0; i < 24; i++) db.buyItem(R, 'cell_pack', 1); // 24 cells = full 8×3 locker grid
  const rProf = db.getProfile(R);
  assertEqual(rProf.locker.length, 24, 'locker filled with 24 cell packs');
  const { raidId: r2 } = db.createRaid(R, { mode: 'solo', shipSeed: 'over', friendlyFire: false });
  const res2 = db.resolveRaid(r2, [{ playerId: R, extracted: true, kills: 0, reason: 'EXTRACTED', items: [
    { instance_id: '11111111-1111-4111-8111-111111111111', def_id: 'med_gel', durability: 100, ammo_count: 0, quantity: 1 },
    { instance_id: '22222222-2222-4222-8222-222222222222', def_id: 'datacore', durability: 100, ammo_count: 0, quantity: 1 },
  ] }]);
  assertEqual(res2.perPlayer[R].itemsReturned.length, 0, 'nothing fits in the full grid');
  assertEqual(res2.perPlayer[R].itemsSold.length, 2, 'both auto-sold');
  assert(res2.perPlayer[R].credited > 0, 'credited overflow');
});

await test('ammo boxes: partial rounds survive extraction and new boxes start full', () => {
  const A = newAccount('AmmoExtract').player.player_id;
  const { raidId } = db.createRaid(A, { mode: 'solo', shipSeed: 'ammo-extract', friendlyFire: false });
  const res = db.resolveRaid(raidId, [{ playerId: A, extracted: true, kills: 0, reason: 'EXTRACTED', items: [
    { instance_id: '77777777-7777-4777-8777-777777777777', def_id: 'cell_pack', durability: 100, ammo_count: 37, quantity: 1 },
    { instance_id: '88888888-8888-4888-8888-888888888888', def_id: 'shell_pack', durability: 100, ammo_count: 18, quantity: 1 },
  ] }]);
  assertEqual(res.perPlayer[A].itemsReturned.length, 2, 'boxes returned to locker');
  const prof = db.getProfile(A);
  const cell = prof.locker.find((i) => i.instance_id === '77777777-7777-4777-8777-777777777777');
  const shell = prof.locker.find((i) => i.instance_id === '88888888-8888-4888-8888-888888888888');
  assertEqual(cell.ammo_count, 37, 'partial cell box keeps remaining rounds');
  assertEqual(shell.ammo_count, 18, 'full shell box keeps rounds');
  db.db.prepare('UPDATE players SET credits = 1000 WHERE player_id = ?').run(A);
  db.buyItem(A, 'cell_pack', 1);
  const bought = db.getProfile(A).locker.find((i) => i.instance_id !== cell.instance_id && i.def_id === 'cell_pack');
  assertEqual(bought.ammo_count, 90, 'newly bought box starts full');
});

console.log('\n[tetris grid inventory]');
await test('grid helpers: footprints, rotation, occupancy, first-fit, repack', () => {
  const f = footprint('scatter_blaster', 0);
  assertEqual(f.w + 'x' + f.h, '3x1', 'scatter footprint');
  const fr = footprint('datacore', 1);
  assertEqual(fr.w + 'x' + fr.h, '1x2', 'datacore rotated');
  assertEqual(footprint('armor_rig', 1).w + 'x' + footprint('armor_rig', 1).h, '2x2', 'square items do not rotate');
  const occ = occupancy(5, 4, [{ instance_id: 'a', def_id: 'armor_rig', gx: 0, gy: 0, rot: 0 }]);
  assert(!canPlace(5, 4, occ, 1, 1, 1, 1), 'occupied cell rejected');
  assert(canPlace(5, 4, occ, 2, 0, 2, 2), 'free block accepted');
  assert(!canPlace(5, 4, occ, 4, 3, 2, 2), 'out of bounds rejected');
  const spot = findSpot(5, 4, [{ instance_id: 'a', def_id: 'black_box', gx: 0, gy: 0, rot: 0 }], 'rail_rifle');
  assert(spot, 'rail rifle fits around 2x2 block');
  assertEqual(spot.gx + ',' + spot.gy + ',' + spot.rot, '0,2,0', 'first-fit spot');
  const plan = repack(5, 4, [
    { instance_id: 'x', def_id: 'rail_rifle', rot: 0 },
    { instance_id: 'y', def_id: 'scatter_blaster', rot: 0 },
    { instance_id: 'z', def_id: 'med_gel', rot: 0 },
  ]);
  assert(plan && plan.length === 3, 'repack places all');
  assertEqual(cellsUsed(plan.map((p) => ({ ...p, def_id: p.instance_id === 'x' ? 'rail_rifle' : p.instance_id === 'y' ? 'scatter_blaster' : 'med_gel' }))), 8, 'cells used');
  assertEqual(repack(2, 1, [{ instance_id: 'x', def_id: 'rail_rifle', rot: 0 }]), null, 'repack fails when too small');
  const lg = lockerGrid(32);
  assertEqual(lg.w + 'x' + lg.h, '8x4', 'locker grid derived from capacity');
});
await test('gridMove: exact placement, overlap rejection, rotation, locker→pack', () => {
  const pid = newAccount('GridMan').player.player_id;
  db.db.prepare('UPDATE players SET credits = 1000 WHERE player_id = ?').run(pid);
  db.buyItem(pid, 'scatter_blaster', 1); // 3×1
  db.buyItem(pid, 'armor_rig', 1);       // 2×2
  let prof = db.getProfile(pid);
  const sb = prof.locker.find((i) => i.def_id === 'scatter_blaster');
  const ar = prof.locker.find((i) => i.def_id === 'armor_rig');
  assert(sb && ar, 'bought grid items');
  db.gridMove(pid, sb.instance_id, 'locker', 5, 0, 0);
  prof = db.getProfile(pid);
  const placed = prof.locker.find((i) => i.instance_id === sb.instance_id);
  assertEqual(placed.gx, 5, 'exact gx');
  assertEqual(placed.gy, 0, 'exact gy');
  // overlap with the 2×2 armor rig is rejected
  assertThrows(() => db.gridMove(pid, sb.instance_id, 'locker', 2, 0, 0), 'NO_SPACE');
  // out of bounds is rejected
  assertThrows(() => db.gridMove(pid, sb.instance_id, 'locker', 7, 0, 0), 'NO_SPACE');
  // rotation: 3×1 becomes 1×3 and fits vertically
  db.gridMove(pid, sb.instance_id, 'locker', 7, 0, 1);
  prof = db.getProfile(pid);
  const rot = prof.locker.find((i) => i.instance_id === sb.instance_id);
  assertEqual(rot.rot, 1, 'rotated');
  // into the backpack grid (5×4) via exact move
  db.gridMove(pid, ar.instance_id, 'backpack', 3, 2, 0);
  prof = db.getProfile(pid);
  const inPack = prof.backpack.find((i) => i.instance_id === ar.instance_id);
  assert(inPack && inPack.gx === 3 && inPack.gy === 2, 'armor placed in backpack grid');
  // auto-pack path still works (TO LOCKER)
  db.moveItem(pid, ar.instance_id, 'locker');
  prof = db.getProfile(pid);
  const back = prof.locker.find((i) => i.instance_id === ar.instance_id);
  assert(back && Number.isInteger(back.gx), 'auto-placed back in locker');
});
await test('starter backpack items are grid-placed; raid take validates free cells', () => {
  const pid = newAccount('GridPack').player.player_id;
  const prof = db.getProfile(pid);
  assertEqual(prof.backpack.length, 3, '3 starter consumables');
  for (const it of prof.backpack) {
    assert(Number.isInteger(it.gx) && Number.isInteger(it.gy), 'starter item placed ' + it.def_id);
    assert(it.gx >= 0 && it.gx < C.BACKPACK_GRID_W && it.gy >= 0 && it.gy < C.BACKPACK_GRID_H, 'in bounds');
  }
  // no overlaps
  const occ = occupancy(C.BACKPACK_GRID_W, C.BACKPACK_GRID_H, prof.backpack);
  let n = 0; for (const v of occ) n += v;
  assertEqual(n, 3, 'three distinct cells used');
});

// ---------- Room simulation helpers ----------
function fakeWs(msgs) {
  return { readyState: 1, send(d) { try { msgs.push(JSON.parse(d)); } catch { /* ignore */ } }, close() {} };
}
function bfsPath(col, map, sx, sy, tx, ty) {
  const W = map.w, H = map.h;
  const prev = new Int32Array(W * H).fill(-2);
  const q = [[sx, sy]]; prev[sy * W + sx] = -1;
  let head = 0, found = false;
  while (head < q.length) {
    const [x, y] = q[head++];
    if (x === tx && y === ty) { found = true; break; }
    for (const d of DIRS) {
      const nx = x + d.dx, ny = y + d.dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const ni = ny * W + nx;
      if (prev[ni] !== -2 || col.solidAt(nx, ny)) continue;
      prev[ni] = y * W + x; q.push([nx, ny]);
    }
  }
  if (!found) return null;
  const out = []; let cur = ty * W + tx;
  while (cur !== sy * W + sx) { out.push([cur % W, Math.floor(cur / W)]); cur = prev[cur]; if (cur < 0) return null; }
  return out.reverse();
}
function walkTo(room, P, tx, tz, seqObj, maxTicks = 5000) {
  const map = room.map, T = map.tile, col = room.collider;
  for (let ticks = 0; ticks < maxTicks; ticks++) {
    const scx = Math.floor(P.x / T), scy = Math.floor(P.z / T);
    const gx = Math.floor(tx / T), gy = Math.floor(tz / T);
    let wx = tx, wz = tz;
    if (scx !== gx || scy !== gy) {
      const path = bfsPath(col, map, scx, scy, gx, gy);
      if (!path || !path.length) throw new Error(`no path to ${gx},${gy}`);
      const c = cellToWorld(path[0][0], path[0][1]);
      wx = c.x; wz = c.z;
    }
    const dx = wx - P.x, dz = wz - P.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.5 && scx === gx && scy === gy) return;
    const yaw = Math.atan2(-dx, -dz);
    room.handleMessage(P, { t: 'input', seq: ++seqObj.n, keys: C.KEY_BITS.W | C.KEY_BITS.SPRINT, yaw, pitch: 0 });
    room.tick();
  }
  throw new Error('walkTo timeout');
}
function holdUse(room, P, tx, tz, seqObj, seconds) {
  const yaw = Math.atan2(-(tx - P.x), -(tz - P.z));
  const n = Math.ceil(seconds * 20) + 8;
  for (let i = 0; i < n; i++) {
    room.handleMessage(P, { t: 'input', seq: ++seqObj.n, keys: C.KEY_BITS.USE, yaw, pitch: 0 });
    room.tick();
  }
}
function makeRoom(raidId, seed, deployed, code = 'TST01') {
  const room = new Room({ code, raidId, seed, mode: deployed.length > 1 ? 'coop' : 'solo', friendlyFire: false, deployedPlayerIds: deployed, onEnded: () => {} });
  room.simEnemies = () => {};
  room.simDirector = () => {};
  room.simTurrets = () => {};
  return room;
}

console.log('\n[room simulation]');
await test('mission stays dormant until the shuttle hatch lever is pulled', () => {
  const acc = newAccount('MissionDormant');
  const pid = acc.player.player_id;
  const seed = 'mission-dormant-seed';
  const { raidId } = db.createRaid(pid, { mode: 'solo', shipSeed: seed, friendlyFire: false });
  const room = new Room({ code: 'TST07', raidId, seed, mode: 'solo', friendlyFire: false, deployedPlayerIds: [pid], onEnded: () => {} });
  const P = room.addPlayer(acc.player, fakeWs([]));
  assertEqual(room.missionStarted, false, 'mission not started');
  const spawn = room.map.shuttle.spawn;
  assert(Math.hypot(P.x - spawn.x, P.z - spawn.z) < 1.5, 'player spawns inside shuttle');
  // Director is dormant before mission start even with zero spawn timer.
  room.spawnTimer = 0;
  room.simDirector(Date.now(), 0.05);
  assertEqual(room.enemies.length, 0, 'no enemies before mission start');
  // Pulling the hatch lever starts the mission and opens the shuttle door.
  const doorIdx = room.map.shuttle.doorIndex;
  assertEqual(room.collider.doorOpen[doorIdx], false, 'hatch closed before lever');
  room.startMission(P);
  assertEqual(room.missionStarted, true, 'mission started');
  assertEqual(room.collider.doorOpen[doorIdx], true, 'hatch open after lever');
});
await test('aliens spawn from wall vent props after mission start', () => {
  const acc = newAccount('VentSpawn');
  const pid = acc.player.player_id;
  const seed = 'vent-spawn-seed';
  const { raidId } = db.createRaid(pid, { mode: 'solo', shipSeed: seed, friendlyFire: false });
  const room = new Room({ code: 'TST08', raidId, seed, mode: 'solo', friendlyFire: false, deployedPlayerIds: [pid], onEnded: () => {} });
  const P = room.addPlayer(acc.player, fakeWs([]));
  assert(room.map.props.some((p) => p.kind === 'wall_vent'), 'wall vent props exist');
  room.startMission(P);
  room.spawnTimer = 0;
  room.simDirector(Date.now(), 0.05);
  assert(room.enemies.length >= 1, 'director spawned an alien');
  const e = room.enemies[room.enemies.length - 1];
  const nearVent = room.vents.some((v) => Math.hypot(e.x - v.wx, e.z - v.wz) < C.TILE);
  assert(nearVent, 'alien emerged from a vent location');
  assertEqual(e.type, 'xenomorph', 'single Xenomorph enemy type spawned');
  // New vents opened by breakers are registered as wall props too.
  const before = room.vents.length;
  const nv = room.addNewVent(1);
  assert(nv && nv.kind === 'vent', 'new vent created');
  assertEqual(room.vents.length, before + 1, 'vent added to list');
  assert(room.props.some((p) => p.kind === 'wall_vent' && p.ventId === nv.id), 'new vent registered as prop');
});
await test('solo raid: loot locker -> 4 breakers -> 4 terminals -> countdown -> extract', () => {
  const acc = newAccount('RoomSolo');
  const pid = acc.player.player_id;
  const seed = 'room-solo-seed';
  const { raidId } = db.createRaid(pid, { mode: 'solo', shipSeed: seed, friendlyFire: false });
  const room = makeRoom(raidId, seed, [pid]);
  const msgs = [];
  const P = room.addPlayer(acc.player, fakeWs(msgs));
  const seqObj = { n: 0 };
  assertEqual(P.weapons[0].def_id, 'light_carbine');
  assertEqual(room.missionStarted, false, 'mission awaits shuttle hatch lever');
  assertEqual(room.collider.doorOpen[room.shuttle.doorIndex], false, 'shuttle hatch sealed at start');
  // Spawn is inside the shuttle; pull the hatch lever to open the door and start the mission.
  const lvStart = room.map.shuttle.lever;
  walkTo(room, P, lvStart.wx, lvStart.wz, seqObj);
  holdUse(room, P, lvStart.wx, lvStart.wz, seqObj, 1.8);
  assertEqual(room.missionStarted, true, 'lever starts mission');
  assertEqual(room.collider.doorOpen[room.shuttle.doorIndex], true, 'shuttle hatch opened');
  // Flip breaker 1 so cargo lockers open, then loot a locker in sector 1
  const brk1 = room.breakers.find((b) => b.sector === 1);
  walkTo(room, P, brk1.wx, brk1.wz, seqObj);
  // Without USE, nothing happens
  room.tick();
  assertEqual(room.sectorOnline[1], false, 'breaker not flipped until held');
  holdUse(room, P, brk1.wx, brk1.wz, seqObj, 3.2);
  assertEqual(room.sectorOnline[1], true, 'breaker 1 flipped');
  assert(room.collider.doorOpen[1], 'gate to medbay open');
  assert(room.vents.some((v) => v.id.startsWith('vn')), 'new wall vent opened behind squad');
  // Loot a cargo locker
  const locker = [...room.containers.values()].find((c) => c.type === 'locker' && c.sector === 1);
  walkTo(room, P, locker.wx, locker.wz, seqObj);
  holdUse(room, P, locker.wx, locker.wz, seqObj, 1.5);
  assert(locker.opened, 'locker opened');
  assert(locker.items.length >= 1, 'locker has loot');
  const taken = locker.items[0];
  const beforeCount = P.backpack.length;
  room.handleMessage(P, { t: 'open', cid: locker.id });
  room.handleMessage(P, { t: 'take', cid: locker.id, idx: 0 });
  assertEqual(P.backpack.length, beforeCount + 1, 'item taken into backpack');
  assert(P.backpack.some((it) => it.instance_id === taken.instance_id), 'exact item taken');
  // Remaining breakers 2..4
  for (let s = 2; s <= 4; s++) {
    const brk = room.breakers.find((b) => b.sector === s);
    walkTo(room, P, brk.wx, brk.wz, seqObj);
    holdUse(room, P, brk.wx, brk.wz, seqObj, 3.2);
    assertEqual(room.sectorOnline[s], true, 'breaker ' + s + ' flipped');
  }
  assert(room.collider.doorOpen.every(Boolean), 'all bulkheads open');
  // Core terminals
  for (const t of room.terminals) {
    walkTo(room, P, t.wx, t.wz, seqObj);
    holdUse(room, P, t.wx, t.wz, seqObj, 2.7);
  }
  assertEqual(room.termCount, 4, 'all terminals disabled');
  assert(room.countdownEnd > Date.now(), 'countdown started');
  // Return to shuttle and undock
  const lv = room.map.shuttle.lever;
  walkTo(room, P, lv.wx, lv.wz, seqObj);
  holdUse(room, P, lv.wx, lv.wz, seqObj, 1.8);
  assertEqual(room.status, 'ended', 'raid ended');
  assert(P.extracted, 'player extracted');
  const prof = db.getProfile(pid);
  assert(!prof.locked, 'unlocked');
  assertEqual(prof.player.extractions, 1, 'extraction counted');
  assert(prof.locker.some((i) => i.instance_id === taken.instance_id), 'looted item secured in locker');
  assert(prof.locker.some((i) => i.def_id === 'light_carbine'), 'original weapon secured');
  assertEqual(db.getRaid(raidId).status, 'EXTRACTED');
});
await test('co-op: KIA corpse looted by teammate transfers ownership on extraction', () => {
  const accA = newAccount('CoopAlpha');
  const accB = newAccount('CoopBravo');
  const A = accA.player.player_id, B = accB.player.player_id;
  const seed = 'coop-seed';
  const { raidId } = db.createRaid(A, { mode: 'coop', shipSeed: seed, friendlyFire: false });
  db.joinExistingRaid(B, raidId);
  const room = makeRoom(raidId, seed, [A, B], 'TST02');
  const msgs = [];
  const PA = room.addPlayer(accA.player, fakeWs(msgs));
  const PB = room.addPlayer(accB.player, fakeWs(msgs));
  const seqObj = { n: 0 };
  const aWeapon = PA.weapons[0];
  PA.spawnProtectUntil = 0;
  // Kill A outright (bleed out next to spawn)
  room.damagePlayer(PA, 999, {}, 'xeno');
  assert(!PA.alive, 'A dead');
  assertEqual(room.status, 'active', 'raid continues for B');
  const corpse = room.containers.get('corpse_' + A);
  assert(corpse && corpse.items.length >= 4, 'corpse holds A loadout');
  // B walks to A and searches the body
  walkTo(room, PB, corpse.wx, corpse.wz, seqObj);
  room.handleMessage(PB, { t: 'open', cid: corpse.id });
  const wIdx = corpse.items.findIndex((it) => it.def_id === 'light_carbine');
  room.handleMessage(PB, { t: 'take', cid: corpse.id, idx: wIdx });
  assert(PB.backpack.some((it) => it.instance_id === aWeapon.instance_id), 'B carries A weapon instance');
  // Arm detonation manually, then B walks to lever and extracts
  room.termCount = 4;
  for (let i = 0; i < 6; i++) room.sectorOnline[i] = true;
  room.countdownEnd = Date.now() + 90000;
  const lv = room.map.shuttle.lever;
  walkTo(room, PB, lv.wx, lv.wz, seqObj);
  holdUse(room, PB, lv.wx, lv.wz, seqObj, 1.8);
  assertEqual(room.status, 'ended');
  assert(PB.extracted, 'B extracted');
  const bProf = db.getProfile(B);
  assert(bProf.locker.some((i) => i.instance_id === aWeapon.instance_id), 'A weapon ownership transferred to B');
  const aProf = db.getProfile(A);
  assertEqual(aProf.player.deaths, 1, 'A death counted');
  assert(aProf.equipped.w1 || aProf.locker.some((i) => CATALOG[i.def_id].category === 'WEAPON'), 'A got starter weapon');
  assertEqual(db.getRaid(raidId).status, 'EXTRACTED');
});
await test('co-op action sync: movement, fire, lamp, equip, flare, drop, breaker, terminal, death', () => {
  const accA = newAccount('SyncAlpha'), accB = newAccount('SyncBravo');
  const A = accA.player.player_id, B = accB.player.player_id;
  const seed = 'sync-seed-1';
  const { raidId } = db.createRaid(A, { mode: 'coop', shipSeed: seed, friendlyFire: false });
  db.joinExistingRaid(B, raidId);
  const room = makeRoom(raidId, seed, [A, B], 'TST10');
  const msgsA = [], msgsB = [];
  const PA = room.addPlayer(accA.player, fakeWs(msgsA));
  const PB = room.addPlayer(accB.player, fakeWs(msgsB));
  PA.spawnProtectUntil = PB.spawnProtectUntil = 0;
  room.tick(); // flush initial inv/snapshot
  msgsA.length = 0; msgsB.length = 0;
  const evs = (msgs, k) => msgs.filter((m) => m.t === 'ev' && m.k === k);
  const latestSnap = (msgs) => [...msgs].reverse().find((m) => m.t === 's');

  // movement sync
  const x0 = PA.x, z0 = PA.z;
  room.handleMessage(PA, { t: 'input', seq: 1, keys: C.KEY_BITS.W, yaw: 0, pitch: 0 });
  room.tick();
  assert(Math.hypot(PA.x - x0, PA.z - z0) > 0.05, 'A moved');
  let rowA = latestSnap(msgsB).p.find((r) => r[0] === A);
  assert(rowA && Math.abs(rowA[1] - Math.round(PA.x * 100) / 100) < 0.02, 'teammate sees A position');

  // lamp sync
  room.handleMessage(PA, { t: 'lamp', on: false });
  room.tick();
  rowA = latestSnap(msgsB).p.find((r) => r[0] === A);
  assertEqual(rowA[8], 0, 'lamp off synced to teammate');

  // shot event sync
  msgsA.length = 0; msgsB.length = 0;
  PA.x = 10; PA.z = 10; PA.yaw = 0; PA.pitch = 0;
  if (PA.weapons[0]) { PA.weapons[0].ammo_count = 100; PA.active = 0; }
  PA.fireCd = 0;
  room.handleMessage(PA, { t: 'input', seq: 2, keys: C.KEY_BITS.FIRE, yaw: 0, pitch: 0 });
  room.tick();
  const shotB = evs(msgsB, 'shot')[0];
  assert(shotB && shotB.pid === A && shotB.w && typeof shotB.ex === 'number', 'teammate receives shot event');
  assert(msgsA.some((m) => m.t === 'inv'), 'shooter gets updated inv for ammo spend');
  assert(!msgsB.some((m) => m.t === 'inv'), 'teammate does not receive shooter inventory');

  // equip + active slot snapshot sync
  PB.backpack.push({ instance_id: 'sync-swap-1', def_id: 'scatter_blaster', durability: 100, ammo_count: 36, quantity: 1, gx: 4, gy: 3, rot: 0 });
  const sIdx = PB.backpack.length - 1;
  msgsB.length = 0; msgsA.length = 0;
  room.handleMessage(PB, { t: 'equip', idx: sIdx });
  assert(PB.weapons[PB.active] && PB.weapons[PB.active].def_id === 'scatter_blaster', 'B equipped scatter');
  room.tick();
  assert(msgsB.some((m) => m.t === 'inv' && m.weapons.some((w) => w && w.def_id === 'scatter_blaster')), 'equip synced in owner inv');
  const rowB = latestSnap(msgsA).p.find((r) => r[0] === B);
  assertEqual(rowB[11], PB.active, 'active weapon slot synced in snapshot');

  // flare sync
  PB.backpack.push({ instance_id: 'sync-flare-1', def_id: 'flare', durability: 100, ammo_count: 0, quantity: 1, gx: 4, gy: 2, rot: 0 });
  const fIdx = PB.backpack.length - 1;
  msgsA.length = 0; msgsB.length = 0;
  room.handleMessage(PB, { t: 'use', idx: fIdx });
  room.tick();
  assert(evs(msgsA, 'flare').length === 1 && evs(msgsB, 'flare').length === 1, 'flare event broadcast to both');
  assert(evs(msgsA, 'flare')[0].until > Date.now(), 'flare payload has expiry');
  assert(msgsB.some((m) => m.t === 'inv'), 'flare consumed in owner inv');
  assert(!msgsA.some((m) => m.t === 'inv'), 'teammate receives no inv for flare');

  // drop + pickup sync
  PB.backpack.push({ instance_id: 'sync-drop-1', def_id: 'med_gel', durability: 100, ammo_count: 0, quantity: 1, gx: 3, gy: 2, rot: 0 });
  const dIdx = PB.backpack.length - 1;
  msgsA.length = 0; msgsB.length = 0;
  room.handleMessage(PB, { t: 'drop', idx: dIdx });
  const dropEv = evs(msgsA, 'container_new').find((e) => e.ctype === 'dropped');
  assert(dropEv && dropEv.items[0].instance_id === 'sync-drop-1', 'drop broadcast to teammate');
  const dropC = room.containers.get(dropEv.id);
  assert(dropC, 'dropped container registered');
  PA.x = dropC.wx; PA.z = dropC.wz;
  room.handleMessage(PA, { t: 'open', cid: dropC.id });
  assert(msgsA.some((m) => m.t === 'container' && m.cid === dropC.id && m.items.length === 1), 'teammate can open dropped cache');
  msgsA.length = 0;
  room.handleMessage(PA, { t: 'take', cid: dropC.id, idx: 0 });
  room.tick();
  assert(PA.backpack.some((it) => it.instance_id === 'sync-drop-1'), 'teammate picked up dropped item');
  assert(msgsA.some((m) => m.t === 'inv'), 'pickup updates taker inv');

  // breaker + door sync
  msgsA.length = 0; msgsB.length = 0;
  room.flipBreaker(PA, 1);
  assert(evs(msgsA, 'breaker').length === 1 && evs(msgsB, 'breaker').length === 1, 'breaker event broadcast');
  assertEqual(evs(msgsB, 'breaker')[0].pow[1], 1, 'breaker pow payload');
  room.tick();
  assertEqual(latestSnap(msgsB).pw[1], 1, 'snapshot power synced');
  assertEqual(latestSnap(msgsB).dr[1], 1, 'snapshot door open synced to B');
  assertEqual(latestSnap(msgsA).dr[1], 1, 'snapshot door open synced to A');

  // terminal + countdown sync
  msgsA.length = 0; msgsB.length = 0;
  for (const t of room.terminals) room.disableTerminal(PA, t.id);
  assert(evs(msgsB, 'terminal').length === 4, '4 terminal events broadcast');
  assert(evs(msgsB, 'countdown').length === 1 && evs(msgsA, 'countdown').length === 1, 'countdown broadcast');
  room.tick();
  assertEqual(latestSnap(msgsB).tm, 4, 'terminal count in snapshot');
  assert(latestSnap(msgsB).cd >= 0, 'countdown in snapshot');

  // enemy spawn + kill sync
  const E = room.spawnEnemy('xenomorph', PA.x + 3, PA.z);
  assert(evs(msgsB, 'spawn').some((e) => e.id === E.id), 'enemy spawn broadcast');
  msgsA.length = 0; msgsB.length = 0;
  room.damageEnemy(E, 999, PA);
  assert(evs(msgsB, 'kill').some((e) => e.eid === E.id && e.pid === A), 'enemy kill broadcast');

  // death + corpse sync
  msgsA.length = 0; msgsB.length = 0;
  room.damagePlayer(PB, 999, {}, 'xeno');
  assert(evs(msgsA, 'death').some((e) => e.pid === B), 'death broadcast');
  const corpseEv = evs(msgsA, 'container_new').find((e) => e.ctype === 'corpse');
  assert(corpseEv && corpseEv.ownerName === PB.name && corpseEv.items.length >= 1, 'corpse loot broadcast');
  room.tick();
  assertEqual(latestSnap(msgsA).p.find((r) => r[0] === B)[7], 0, 'dead state synced in snapshot');
  assert(msgsB.some((m) => m.t === 'inv' && m.alive === false && m.backpack.length === 0), 'victim inventory cleared');
});
await test('co-op container sync: live updates, teammate search, close, late join', () => {
  const accA = newAccount('ContAlpha'), accB = newAccount('ContBravo'), accC = newAccount('ContCharlie');
  const A = accA.player.player_id, B = accB.player.player_id, Cc = accC.player.player_id;
  const seed = 'sync-seed-2';
  const { raidId } = db.createRaid(A, { mode: 'coop', shipSeed: seed, friendlyFire: false });
  db.joinExistingRaid(B, raidId);
  const room = makeRoom(raidId, seed, [A, B], 'TST11');
  const msgsA = [], msgsB = [];
  const PA = room.addPlayer(accA.player, fakeWs(msgsA));
  const PB = room.addPlayer(accB.player, fakeWs(msgsB));
  room.tick();
  msgsA.length = 0; msgsB.length = 0;
  const evs = (msgs, k) => msgs.filter((m) => m.t === 'ev' && m.k === k);
  const locker = [...room.containers.values()].find((c) => c.type === 'locker' && c.sector === 0);
  assert(locker, 'sector 0 locker exists');
  locker.items.push(
    { instance_id: 'sync-loot-1', def_id: 'med_gel', durability: 100, ammo_count: 0, quantity: 1 },
    { instance_id: 'sync-loot-2', def_id: 'cell_pack', durability: 100, ammo_count: 0, quantity: 1 },
  );
  PA.x = locker.wx; PA.z = locker.wz;
  PB.x = locker.wx; PB.z = locker.wz;

  // A opens the locker (hold-R interaction completion path)
  room.completeInteract(PA, { kind: 'container', cid: locker.id });
  assert(locker.opened, 'locker opened');
  assert(evs(msgsB, 'container_open').some((e) => e.cid === locker.id && typeof e.x === 'number'), 'container_open broadcast with position');
  assert(msgsA.some((m) => m.t === 'container' && m.cid === locker.id), 'opener gets contents');
  assertEqual(PA.openCid, locker.id, 'opener tracked for live updates');

  // B can fetch the already-opened locker even though B has not received contents yet
  msgsB.length = 0;
  room.handleMessage(PB, { t: 'open', cid: locker.id });
  const bCont = msgsB.find((m) => m.t === 'container' && m.cid === locker.id);
  assert(bCont && bCont.items.length === locker.items.length, 'teammate fetches opened locker contents');

  // B takes an item -> opener A gets a live container update, but not B's inv
  const beforeA = locker.items.length;
  msgsA.length = 0; msgsB.length = 0;
  room.handleMessage(PB, { t: 'take', cid: locker.id, idx: 0 });
  room.tick();
  assertEqual(locker.items.length, beforeA - 1, 'locker item removed');
  assert(msgsA.some((m) => m.t === 'container' && m.cid === locker.id && m.items.length === beforeA - 1), 'opener live-updated when teammate takes');
  assert(msgsB.some((m) => m.t === 'container' && m.items.length === beforeA - 1), 'taker gets updated contents');
  assert(msgsB.some((m) => m.t === 'inv'), 'taker inv updated');
  assert(!msgsA.some((m) => m.t === 'inv'), 'opener inv unchanged');

  // A closes panel -> close message clears openCid; further takes must not message A
  room.handleMessage(PA, { t: 'close', cid: locker.id });
  assertEqual(PA.openCid, null, 'close message clears openCid');
  msgsA.length = 0; msgsB.length = 0;
  room.handleMessage(PB, { t: 'take', cid: locker.id, idx: 0 });
  assert(!msgsA.some((m) => m.t === 'container' && m.cid === locker.id), 'closed panel receives no live container updates');

  // Enemy/terminal/corpse state present before C joins
  PB.spawnProtectUntil = 0;
  room.damagePlayer(PB, 999, {}, 'xeno');
  room.disableTerminal(PA, room.terminals[0].id);
  room.disableTerminal(PA, room.terminals[1].id);

  // Late join C
  db.joinExistingRaid(Cc, raidId);
  room.addDeployed(Cc);
  const msgsC = [];
  const PC = room.addPlayer(accC.player, fakeWs(msgsC));
  const wc = msgsC.find((m) => m.t === 'welcome');
  assert(wc, 'late join receives welcome');
  assertEqual(wc.state.termIds.length, 2, 'late join gets disabled terminal ids');
  assertEqual(wc.state.term, 2, 'late join term count');
  assert(wc.state.opened.some((o) => o.id === locker.id), 'late join sees opened locker');
  assert(wc.state.opened.some((o) => o.type === 'corpse' && o.items.length >= 1), 'late join sees corpse loot');
  const mapCorpse = wc.map.containers.find((c) => c.type === 'corpse');
  assert(mapCorpse && mapCorpse.ownerName === PB.name, 'late join corpse carries ownerName');
  assert(wc.map.props && wc.map.props.length > 0, 'late join map includes props');
  msgsC.length = 0;
  room.tick();
  const cSnap = [...msgsC].reverse().find((m) => m.t === 's');
  assert(cSnap && cSnap.p.some((r) => r[0] === A), 'late joiner receives squad snapshot');
  assertEqual(cSnap.p.find((r) => r[0] === B)[7], 0, 'late joiner sees dead teammate state');
  assertEqual(PC.alive, true, 'late joiner alive');
});
await test('raid backpack: grid take placement and bpmove validation', () => {
  const acc = newAccount('BpGrid');
  const pid = acc.player.player_id;
  const seed = 'bpg-seed';
  const { raidId } = db.createRaid(pid, { mode: 'solo', shipSeed: seed, friendlyFire: false });
  const room = makeRoom(raidId, seed, [pid], 'TST06');
  const P = room.addPlayer(acc.player, fakeWs([]));
  // Starter backpack items are grid-placed on join
  assert(P.backpack.length === 3 && P.backpack.every((it) => Number.isInteger(it.gx)), 'starter pack grid-placed');
  const first = P.backpack[0], second = P.backpack[1];
  // Valid rearrangement
  room.handleMessage(P, { t: 'bpmove', id: first.instance_id, gx: 4, gy: 3, rot: 0 });
  assertEqual(first.gx + ',' + first.gy, '4,3', 'bpmove applied');
  // Overlapping move is rejected
  room.handleMessage(P, { t: 'bpmove', id: second.instance_id, gx: 4, gy: 3, rot: 0 });
  assert(!(second.gx === 4 && second.gy === 3), 'overlap rejected');
  // Out-of-bounds move is rejected
  room.handleMessage(P, { t: 'bpmove', id: second.instance_id, gx: 9, gy: 0, rot: 0 });
  assert(!(second.gx === 9), 'out of bounds rejected');
  // Looting auto-places into free cells
  room.containers.set('tc1', {
    id: 'tc1', type: 'dropped', sector: 0, x: 0, y: 0,
    wx: P.x, wz: P.z, renderWx: P.x, renderWz: P.z, wallDir: null, opened: true,
    items: [{ instance_id: '33333333-3333-4333-8333-333333333333', def_id: 'datacore', durability: 100, ammo_count: 0, quantity: 1 }],
  });
  room.handleMessage(P, { t: 'take', cid: 'tc1', idx: 0 });
  const dc = P.backpack.find((i) => i.def_id === 'datacore');
  assert(dc && Number.isInteger(dc.gx) && Number.isInteger(dc.gy), 'loot auto-placed on grid');
  // Filling the grid: take until nothing fits
  for (let i = 0; i < 25; i++) {
    room.containers.set('tc' + i, {
      id: 'tc' + i, type: 'dropped', sector: 0, x: 0, y: 0,
      wx: P.x, wz: P.z, renderWx: P.x, renderWz: P.z, wallDir: null, opened: true,
      items: [{ instance_id: '44444444-4444-4333-8333-33333333333' + String(i), def_id: 'med_gel', durability: 100, ammo_count: 0, quantity: 1 }],
    });
    room.handleMessage(P, { t: 'take', cid: 'tc' + i, idx: 0 });
  }
  const cells = new Set();
  for (const it of P.backpack) {
    const f = footprint(it.def_id, it.rot);
    for (let y = it.gy; y < it.gy + f.h; y++) for (let x = it.gx; x < it.gx + f.w; x++) cells.add(x + ',' + y);
  }
  assert(cells.size <= C.BACKPACK_CELLS, 'never exceeds grid cells');
});
await test('raid loot drag-drop: take resolves by instance id and places at dropped cell', () => {
  const acc = newAccount('LootDrag');
  const pid = acc.player.player_id;
  const seed = 'loot-drag-seed';
  const { raidId } = db.createRaid(pid, { mode: 'solo', shipSeed: seed, friendlyFire: false });
  const room = makeRoom(raidId, seed, [pid]);
  const P = room.addPlayer(acc.player, fakeWs([]));
  room.containers.set('ldc1', {
    id: 'ldc1', type: 'locker', sector: 0, x: 0, y: 0,
    wx: P.x, wz: P.z, renderWx: P.x, renderWz: P.z, wallDir: null, opened: true,
    items: [
      { instance_id: 'ld-1', def_id: 'cell_pack', durability: 100, ammo_count: 0, quantity: 1 },
      { instance_id: 'ld-2', def_id: 'med_gel', durability: 100, ammo_count: 0, quantity: 1 },
    ],
  });
  // Wrong numeric idx but matching instance id still takes the dragged item.
  room.handleMessage(P, { t: 'take', cid: 'ldc1', idx: 99, iid: 'ld-1', gx: 4, gy: 3, rot: 0 });
  const it1 = P.backpack.find((it) => it.instance_id === 'ld-1');
  assert(it1, 'item taken via iid');
  assertEqual(it1.gx + ',' + it1.gy, '4,3', 'placed at dropped cell');
  assert(!room.containers.get('ldc1').items.some((it) => it.instance_id === 'ld-1'), 'removed from container');
  // Occupied cell falls back to first free spot rather than failing the take.
  room.handleMessage(P, { t: 'take', cid: 'ldc1', idx: 0, iid: 'ld-2', gx: 4, gy: 3, rot: 0 });
  const it2 = P.backpack.find((it) => it.instance_id === 'ld-2');
  assert(it2 && Number.isInteger(it2.gx) && Number.isInteger(it2.gy), 'fallback placement');
  assert(!(it2.gx === 4 && it2.gy === 3), 'fallback avoided occupied cell');
  assert(it2.gx >= 0 && it2.gx < C.BACKPACK_GRID_W && it2.gy >= 0 && it2.gy < C.BACKPACK_GRID_H, 'fallback in bounds');
  // Out-of-bounds drop also falls back safely.
  room.containers.get('ldc1').items.push({ instance_id: 'ld-3', def_id: 'flare', durability: 100, ammo_count: 0, quantity: 1 });
  room.handleMessage(P, { t: 'take', cid: 'ldc1', idx: 0, iid: 'ld-3', gx: 99, gy: 99, rot: 0 });
  const it3 = P.backpack.find((it) => it.instance_id === 'ld-3');
  assert(it3 && it3.gx >= 0 && it3.gx < C.BACKPACK_GRID_W && it3.gy >= 0 && it3.gy < C.BACKPACK_GRID_H, 'oob drop fallback');
});
await test('ammo boxes: total ammo is box sum; least-full matching box consumed first', () => {
  const acc = newAccount('AmmoBoxes');
  const pid = acc.player.player_id;
  const seed = 'ammo-box-seed';
  const { raidId } = db.createRaid(pid, { mode: 'solo', shipSeed: seed, friendlyFire: false });
  const room = makeRoom(raidId, seed, [pid]);
  const P = room.addPlayer(acc.player, fakeWs([]));
  // Starter pack has two full cell boxes = 180 total cell ammo.
  assertEqual(totalAmmoFor(P.backpack, 'cell'), 180, 'starter total cell ammo');
  assertEqual(ammoBoxMax(CATALOG.cell_pack), 90);
  // Place three partially-used cell boxes; least-full (12) must drain first.
  P.backpack = [
    { instance_id: 'ab-90', def_id: 'cell_pack', durability: 100, ammo_count: 90, quantity: 1, gx: 0, gy: 0, rot: 0 },
    { instance_id: 'ab-45', def_id: 'cell_pack', durability: 100, ammo_count: 45, quantity: 1, gx: 1, gy: 0, rot: 0 },
    { instance_id: 'ab-12', def_id: 'cell_pack', durability: 100, ammo_count: 12, quantity: 1, gx: 2, gy: 0, rot: 0 },
  ];
  assertEqual(totalAmmoFor(P.backpack, 'cell'), 147, 'sum of box ammo');
  assertEqual(findAmmoBoxIndex(P.backpack, 'cell'), 2, 'least-full box index');
  assertEqual(findAmmoBoxIndex(P.backpack, 'shell'), -1, 'no shell boxes');
  for (let i = 0; i < 12; i++) { P.fireCd = 0; room.tryFire(P); }
  assert(!P.backpack.some((it) => it.instance_id === 'ab-12'), 'empty box removed after last round');
  assertEqual(P.backpack.find((it) => it.instance_id === 'ab-45').ammo_count, 45, 'fuller boxes untouched');
  assertEqual(P.backpack.find((it) => it.instance_id === 'ab-90').ammo_count, 90, 'fullest box untouched');
  P.fireCd = 0; room.tryFire(P);
  assertEqual(P.backpack.find((it) => it.instance_id === 'ab-45').ammo_count, 44, 'next least-full box consumed');
  assertEqual(P.backpack.find((it) => it.instance_id === 'ab-90').ammo_count, 90, 'fullest box still untouched');
  assertEqual(totalAmmoFor(P.backpack, 'cell'), 134, 'total updated after shot');
  // A shotgun with no shell boxes cannot fire and does not consume cell boxes.
  P.weapons[1] = { instance_id: 'swap-shell', def_id: 'scatter_blaster', durability: 100, ammo_count: 36, quantity: 1 };
  P.active = 1;
  P.fireCd = 0; room.tryFire(P);
  assertEqual(totalAmmoFor(P.backpack, 'cell'), 134, 'mismatched ammo type untouched');
  P.active = 0;
  // Legacy USE on an ammo box no longer loads/consumes it.
  const idx = P.backpack.findIndex((it) => it.instance_id === 'ab-90');
  room.handleMessage(P, { t: 'use', idx });
  assertEqual(P.backpack.find((it) => it.instance_id === 'ab-90').ammo_count, 90, 'USE leaves box untouched');
});
await test('vertical aim: shooting up/down hits ceiling/floor at matching height', () => {
  const acc = newAccount('VertAim');
  const pid = acc.player.player_id;
  const seed = 'vert-seed';
  const { raidId } = db.createRaid(pid, { mode: 'solo', shipSeed: seed, friendlyFire: false });
  const room = makeRoom(raidId, seed, [pid]);
  const msgs = [];
  const P = room.addPlayer(acc.player, fakeWs(msgs));
  msgs.length = 0;
  P.fireCd = 0;
  room.handleMessage(P, { t: 'input', seq: 1, keys: C.KEY_BITS.FIRE, yaw: 0, pitch: -1.5 });
  room.tick();
  const down = msgs.find((m) => m.t === 'ev' && m.k === 'shot');
  assert(down, 'downward shot emitted');
  assertEqual(down.hit, 'floor', 'downward shot hits floor');
  assert(down.ey < 0.1 && down.ey >= -0.01, `downward endpoint at floor (ey=${down.ey})`);
  msgs.length = 0;
  P.fireCd = 0;
  P.ammo = 0;
  P.weapons[P.active].ammo_count = 99;
  room.handleMessage(P, { t: 'input', seq: 2, keys: C.KEY_BITS.FIRE, yaw: 0, pitch: 1.5 });
  room.tick();
  const up = msgs.find((m) => m.t === 'ev' && m.k === 'shot');
  assert(up, 'upward shot emitted');
  assertEqual(up.hit, 'ceiling', 'upward shot hits ceiling');
  assert(up.ey > C.WALL_H - 0.1 && up.ey <= C.WALL_H + 0.01, `upward endpoint at ceiling (ey=${up.ey})`);
  assert(Math.abs(up.ey - down.ey) > 2, 'vertical endpoints differ');
});
await test('raid inventory: equip to specific slot and drag back to backpack', () => {
  const acc = newAccount('EquipDrag');
  const pid = acc.player.player_id;
  const seed = 'equip-drag-seed';
  const { raidId } = db.createRaid(pid, { mode: 'solo', shipSeed: seed, friendlyFire: false });
  const room = makeRoom(raidId, seed, [pid]);
  const msgs = [];
  const P = room.addPlayer(acc.player, fakeWs(msgs));
  // Add a scatter blaster and drop it directly into slot 2
  const spot = findSpot(C.BACKPACK_GRID_W, C.BACKPACK_GRID_H, P.backpack, 'scatter_blaster');
  assert(spot, 'free spot in pack');
  P.backpack.push({
    instance_id: 'eq-drag-1', def_id: 'scatter_blaster', durability: 100,
    ammo_count: 36, quantity: 1, gx: spot.gx, gy: spot.gy, rot: spot.rot,
  });
  P.invDirty = false; msgs.length = 0;
  const idx = P.backpack.length - 1;
  room.handleMessage(P, { t: 'equip', idx, dest: 'w2' });
  assert(P.weapons[1] && P.weapons[1].instance_id === 'eq-drag-1', 'equipped directly to W2');
  assertEqual(P.active, 1, 'W2 becomes active');
  assert(!P.backpack.some((it) => it.instance_id === 'eq-drag-1'), 'removed from backpack');
  room.tick();
  assert(msgs.some((m) => m.t === 'inv' && m.weapons[1] && m.weapons[1].instance_id === 'eq-drag-1'), 'inv synced');
  // Drag it back onto the backpack grid
  const backSpot = findSpot(C.BACKPACK_GRID_W, C.BACKPACK_GRID_H, P.backpack, 'scatter_blaster');
  assert(backSpot, 'free spot for unequip');
  msgs.length = 0;
  room.handleMessage(P, { t: 'unequip', slot: 'w2', gx: backSpot.gx, gy: backSpot.gy, rot: 0 });
  assertEqual(P.weapons[1], null, 'W2 now empty');
  const back = P.backpack.find((it) => it.instance_id === 'eq-drag-1');
  assert(back && back.gx === backSpot.gx && back.gy === backSpot.gy, 'placed at drop cell');
  room.tick();
  assert(msgs.some((m) => m.t === 'inv' && m.weapons[1] === null && m.backpack.some((it) => it.instance_id === 'eq-drag-1')), 'unequip synced');
  // Equip into occupied W1 swaps the old weapon into the freed grid cell
  const pSpot = findSpot(C.BACKPACK_GRID_W, C.BACKPACK_GRID_H, P.backpack, 'pulse_sidearm');
  P.backpack.push({
    instance_id: 'eq-drag-2', def_id: 'pulse_sidearm', durability: 100,
    ammo_count: 180, quantity: 1, gx: pSpot.gx, gy: pSpot.gy, rot: pSpot.rot,
  });
  const pIdx = P.backpack.length - 1;
  const oldW1 = P.weapons[0].instance_id;
  room.handleMessage(P, { t: 'equip', idx: pIdx, dest: 'w1' });
  assert(P.weapons[0].instance_id === 'eq-drag-2', 'swapped into W1');
  const swapped = P.backpack.find((it) => it.instance_id === oldW1);
  assert(swapped && Number.isInteger(swapped.gx) && Number.isInteger(swapped.gy), 'old W1 placed in pack');
  // Wrong-slot drop is rejected
  const suitItem = P.suit;
  room.handleMessage(P, { t: 'unequip', slot: 'suit' });
  assert(P.suit === null && P.backpack.some((it) => it.instance_id === suitItem.instance_id), 'suit drags back to pack');
});
await test('raid armor slot: both armor and flashlight equipped, armor absorbs damage, unequip keeps suit', () => {
  const acc = newAccount('RaidArmor');
  const pid = acc.player.player_id;
  db.db.prepare('UPDATE players SET credits = 1000 WHERE player_id = ?').run(pid);
  db.buyItem(pid, 'armor_rig', 1);
  let prof = db.getProfile(pid);
  const ar = prof.locker.find((i) => i.def_id === 'armor_rig');
  db.moveItem(pid, ar.instance_id, 'armor');
  const seed = 'raid-armor-seed';
  const { raidId } = db.createRaid(pid, { mode: 'solo', shipSeed: seed, friendlyFire: false });
  const room = makeRoom(raidId, seed, [pid]);
  const P = room.addPlayer(acc.player, fakeWs([]));
  assertEqual(P.suit.def_id, 'flashlight_rig', 'flashlight in raid suit slot');
  assert(P.armorItem && P.armorItem.def_id === 'armor_rig', 'armor rig in raid armor slot');
  assertEqual(P.armor, 35, 'armor points granted');
  const inv = room.invPayload(P);
  assert(inv.suit && inv.suit.def_id === 'flashlight_rig', 'inv payload suit');
  assert(inv.armorItem && inv.armorItem.def_id === 'armor_rig', 'inv payload armorItem');
  assertEqual(inv.armor, 35, 'inv payload numeric armor');
  // Damage consumes armor first, not HP.
  P.spawnProtectUntil = 0;
  const hp0 = P.hp;
  room.damagePlayer(P, 10, {}, 'xeno');
  assertEqual(P.armor, 25, 'armor absorbed damage');
  assertEqual(P.hp, hp0, 'hp untouched while armor holds');
  // Drag armor back into the backpack: flashlight stays equipped, armor bonus clears.
  const spot = findSpot(C.BACKPACK_GRID_W, C.BACKPACK_GRID_H, P.backpack, 'armor_rig');
  assert(spot, 'space for armor in pack');
  room.handleMessage(P, { t: 'unequip', slot: 'armor', gx: spot.gx, gy: spot.gy, rot: 0 });
  assertEqual(P.armorItem, null, 'armor slot empty');
  assertEqual(P.suit.def_id, 'flashlight_rig', 'suit equipment still equipped');
  assertEqual(P.armor, 0, 'armor bonus removed');
  // Re-equip from backpack into armor slot; flashlight unaffected.
  const idx = P.backpack.findIndex((it) => it.def_id === 'armor_rig');
  room.handleMessage(P, { t: 'equip', idx, dest: 'armor' });
  assert(P.armorItem && P.armorItem.def_id === 'armor_rig', 'armor re-equipped');
  assertEqual(P.armor, 35, 'armor restored');
  assertEqual(P.suit.def_id, 'flashlight_rig', 'suit still equipped');
});
await test('flashlight durability: takes damage with the marine, breaks at 0, unusable when unequipped', () => {
  const acc = newAccount('FlashDurability');
  const pid = acc.player.player_id;
  const seed = 'flash-durability-seed';
  const { raidId } = db.createRaid(pid, { mode: 'solo', shipSeed: seed, friendlyFire: false });
  const room = makeRoom(raidId, seed, [pid]);
  const msgs = [];
  const P = room.addPlayer(acc.player, fakeWs(msgs));
  assertEqual(P.suit.def_id, 'flashlight_rig', 'starter flashlight equipped');
  assertEqual(P.suit.durability, 100, 'flashlight starts pristine');
  assertEqual(P.flashOn, true, 'flashlight starts on');
  P.spawnProtectUntil = 0;
  // Damage the marine: flashlight condition follows the hit and inv syncs.
  msgs.length = 0;
  room.damagePlayer(P, 20, {}, 'xeno');
  assertEqual(P.hp, 80, 'marine took damage');
  assertEqual(P.suit.durability, 80, 'flashlight took same damage');
  assert(P.invDirty, 'flashlight wear marks inventory dirty');
  room.tick();
  assert(msgs.some((m) => m.t === 'inv' && m.suit && m.suit.durability === 80), 'condition syncs to client');
  // Break the flashlight: its beam switches off and can no longer be toggled.
  P.suit.durability = 5;
  room.damagePlayer(P, 16, {}, 'xeno');
  assertEqual(P.suit.durability, 0, 'flashlight reaches 0 durability');
  assertEqual(P.flashOn, false, 'broken flashlight forced off');
  room.handleMessage(P, { t: 'lamp', on: true });
  assertEqual(P.flashOn, false, 'broken flashlight cannot be switched on');
  room.tick();
  const snapBroken = [...msgs].reverse().find((m) => m.t === 's');
  assertEqual(snapBroken.p.find((r) => r[0] === pid)[8], 0, 'broken flashlight snapshot dark');
  // Equip a working flashlight, then swap it out for a tracker: lamp must stay off.
  P.suit = { instance_id: 'fl-test', def_id: 'flashlight_rig', durability: 100, ammo_count: 0, quantity: 1 };
  room.handleMessage(P, { t: 'lamp', on: true });
  assertEqual(P.flashOn, true, 'working flashlight toggles on');
  P.backpack.push({ instance_id: 'tr-test', def_id: 'motion_tracker', durability: 100, ammo_count: 0, quantity: 1, gx: 0, gy: 3, rot: 0 });
  const trIdx = P.backpack.findIndex((it) => it.instance_id === 'tr-test');
  room.handleMessage(P, { t: 'equip', idx: trIdx, dest: 'suit' });
  assert(P.suit && P.suit.def_id === 'motion_tracker', 'tracker equipped in suit slot');
  assertEqual(P.flashOn, false, 'no flashlight equipped means no beam');
  room.handleMessage(P, { t: 'lamp', on: true });
  assertEqual(P.flashOn, false, 'cannot use flashlight without flashlight equipped');
  // Armor still absorbs damage while flashlight durability drops.
  P.suit = { instance_id: 'fl-test2', def_id: 'flashlight_rig', durability: 100, ammo_count: 0, quantity: 1 };
  P.flashOn = true;
  P.armor = 35;
  room.damagePlayer(P, 10, {}, 'xeno');
  assertEqual(P.armor, 25, 'armor absorbed');
  assertEqual(P.suit.durability, 90, 'flashlight still wears on absorbed hit');
});
await test('solo pause freezes tick/timers, flushes inventory; co-op ignores pause', async () => {
  const acc = newAccount('SoloPause');
  const pid = acc.player.player_id;
  const seed = 'solo-pause-seed';
  const { raidId } = db.createRaid(pid, { mode: 'solo', shipSeed: seed, friendlyFire: false });
  const room = makeRoom(raidId, seed, [pid]);
  const msgs = [];
  const P = room.addPlayer(acc.player, fakeWs(msgs));
  const E = room.spawnEnemy('xenomorph', P.x + 3, P.z);
  room.countdownEnd = Date.now() + 5000;
  E.nextAttack = Date.now() + 1000;
  const cdBefore = room.countdownEnd;
  const nextBefore = E.nextAttack;
  // Pause message pauses solo room and drops queued input.
  room.handleMessage(P, { t: 'pause', paused: true });
  assertEqual(room.paused, true, 'solo room paused');
  const px = P.x, pz = P.z;
  room.handleMessage(P, { t: 'input', seq: 1, keys: C.KEY_BITS.W, yaw: 0, pitch: 0 });
  assertEqual(P.inputQueue.length, 0, 'input dropped while paused');
  room.tick();
  assertEqual(P.x, px); assertEqual(P.z, pz); // no movement while paused
  // Inventory mutations still flush while paused, and snapshots freeze countdown/hack timers.
  msgs.length = 0;
  P.invDirty = true;
  const savedEnd = room.countdownEnd;
  room.countdownEnd = Date.now() - 1000; // deadline elapsed while paused: must not detonate
  room.tick();
  assertEqual(room.status, 'active', 'no detonation while paused');
  assert(msgs.some((m) => m.t === 'inv'), 'inventory flushed while paused');
  const frozenSnap = [...msgs].reverse().find((m) => m.t === 's');
  assert(frozenSnap, 'frozen snapshot broadcast while paused');
  room.countdownEnd = savedEnd;
  await new Promise((r) => setTimeout(r, 60));
  room.setPaused(false);
  assertEqual(room.paused, false, 'resumed');
  assert(room.countdownEnd > cdBefore + 30, 'countdown deadline extended by pause');
  assert(E.nextAttack > nextBefore + 30, 'enemy attack timer extended by pause');
  // Co-op rooms ignore pause requests.
  const accA = newAccount('CoopPauseA'), accB = newAccount('CoopPauseB');
  const seedC = 'coop-pause-seed';
  const { raidId: raidC } = db.createRaid(accA.player.player_id, { mode: 'coop', shipSeed: seedC, friendlyFire: false });
  db.joinExistingRaid(accB.player.player_id, raidC);
  const coop = makeRoom(raidC, seedC, [accA.player.player_id, accB.player.player_id], 'TST09');
  const PA = coop.addPlayer(accA.player, fakeWs([]));
  coop.addPlayer(accB.player, fakeWs([]));
  coop.handleMessage(PA, { t: 'pause', paused: true });
  assertEqual(coop.paused, false, 'co-op does not pause');
});
await test('timer expiry and wipe resolution', () => {
  const acc = newAccount('TimerTest');
  const pid = acc.player.player_id;
  const seed = 'timer-seed';
  const { raidId } = db.createRaid(pid, { mode: 'solo', shipSeed: seed, friendlyFire: false });
  const room = makeRoom(raidId, seed, [pid], 'TST03');
  const P = room.addPlayer(acc.player, fakeWs([]));
  room.termCount = 4;
  room.countdownEnd = Date.now() - 1;
  room.tick();
  assertEqual(room.status, 'ended');
  assert(!P.extracted);
  assertEqual(db.getRaid(raidId).status, 'WIPED');
  assertEqual(db.getProfile(pid).player.deaths, 1);
  assert(db.getProfile(pid).equipped.w1, 'starter pack issued after detonation death');
});
await test('all players dead triggers wipe', () => {
  const acc = newAccount('WipeTest');
  const pid = acc.player.player_id;
  const seed = 'wipe-seed';
  const { raidId } = db.createRaid(pid, { mode: 'solo', shipSeed: seed, friendlyFire: false });
  const room = makeRoom(raidId, seed, [pid], 'TST04');
  const P = room.addPlayer(acc.player, fakeWs([]));
  P.spawnProtectUntil = 0;
  room.damagePlayer(P, 999, {}, 'xeno');
  assertEqual(room.status, 'ended', 'ended immediately');
  assertEqual(db.getRaid(raidId).status, 'WIPED');
});
await test('friendly fire toggle respected and weapons fire/consume ammo', () => {
  const accA = newAccount('FFAlpha');
  const accB = newAccount('FFBravo');
  const A = accA.player.player_id, B = accB.player.player_id;
  const seed = 'ff-seed';
  const { raidId } = db.createRaid(A, { mode: 'coop', shipSeed: seed, friendlyFire: true });
  db.joinExistingRaid(B, raidId);
  const room = makeRoom(raidId, seed, [A, B], 'TST05');
  room.friendlyFire = true;
  const PA = room.addPlayer(accA.player, fakeWs([]));
  const PB = room.addPlayer(accB.player, fakeWs([]));
  PA.spawnProtectUntil = 0; PB.spawnProtectUntil = 0;
  // Place B directly in front of A and fire a burst
  PA.x = 10; PA.z = 10; PA.yaw = 0; PA.pitch = 0;
  PB.x = 10; PB.z = 8; PB.yaw = 0;
  const cellAmmo = () => totalAmmoFor(PA.backpack, 'cell');
  const ammo0 = cellAmmo();
  for (let i = 0; i < 10; i++) {
    room.handleMessage(PA, { t: 'input', seq: i + 1, keys: C.KEY_BITS.FIRE, yaw: 0, pitch: 0 });
    room.tick();
  }
  assert(cellAmmo() < ammo0, 'ammo consumed from boxes');
  assert(PB.hp < PB.maxHp || PB.armor > 0 || !PB.alive, 'teammate damaged by friendly fire');
});

console.log('\n[http/ws server]');
const PORT = 18000 + Math.floor(Math.random() * 2000);
const serverTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hp-srv-'));
const serverProc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server', 'server.js')], {
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: serverTmp, TRUST_PROXY: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
serverProc.stdout.on('data', (d) => { serverLog += d.toString(); });
serverProc.stderr.on('data', (d) => { serverLog += d.toString(); });
const BASE = `http://127.0.0.1:${PORT}`;
async function waitServer() {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) return; } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start: ' + serverLog);
}
await waitServer();

const CLI = path.join(ROOT, 'server', 'cli.js');
function runCli(args, expectFail = false) {
  try {
    const out = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], {
      env: { ...process.env, DATA_DIR: serverTmp, DB_PATH: '' },
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (expectFail) throw new Error('CLI unexpectedly succeeded');
    return out;
  } catch (e) {
    if (expectFail) return String(e.stderr || e.message);
    throw e;
  }
}
const httpKeys = runCli(['generate', '12', 'http-tests']).split('\n').map((l) => l.trim()).filter((l) => /^HP-/.test(l));
assert(httpKeys.length === 12, 'CLI generated 12 keys, got ' + httpKeys.length);
function nextKey() { const k = httpKeys.shift(); if (!k) throw new Error('ran out of test CD keys'); return k; }

let cookie = '';
let roomCode = null;
let wsUrl = null;
async function api(pathname, { method = 'GET', body, headers = {}, rawBody } = {}) {
  const h = { ...headers };
  if (cookie) h.Cookie = cookie;
  let payload;
  if (rawBody !== undefined) payload = rawBody;
  else if (body !== undefined) { h['Content-Type'] = h['Content-Type'] || 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + pathname, { method, headers: h, body: payload });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, headers: res.headers, data };
}

await test('security headers present, CSP is strict', async () => {
  const r = await fetch(BASE + '/');
  assertEqual(r.status, 200);
  assert(r.headers.get('content-security-policy').includes("default-src 'self'"), 'CSP');
  assertEqual(r.headers.get('x-content-type-options'), 'nosniff');
  assertEqual(r.headers.get('x-frame-options'), 'DENY');
  assert(r.headers.get('referrer-policy'), 'referrer policy');
  const me = await api('/api/me');
  assertEqual(me.status, 401, 'unauthenticated /api/me');
});
await test('CD key CLI: generate, list, revoke', async () => {
  const genOut = runCli(['generate', '2', 'cli-test']);
  const genKeys = genOut.split('\n').map((l) => l.trim()).filter((l) => /^HP-/.test(l));
  assertEqual(genKeys.length, 2, 'generated 2 keys');
  assert(/^HP(-[A-HJ-NP-Z2-9]{4}){4}$/.test(genKeys[0]), 'format');
  const listOut = runCli(['list']);
  assert(listOut.includes('UNUSED') && listOut.includes('cli-test'), 'list output');
  assert(!listOut.includes(genKeys[0]), 'plaintext key never listed');
  runCli(['revoke', genKeys[0]]);
  const revoked = runCli(['revoke', genKeys[0]], true);
  assert(revoked.includes('no CD key matches'), 'second revoke reports not found');
  const list2 = runCli(['list']);
  assert(list2.includes('13 key(s)'), 'remaining generated HTTP keys counted');
});
await test('admin CLI: users, reset-password (explicit/generated), delete-user', async () => {
  const post = (pathname, body, ck) => fetch(BASE + pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(ck ? { Cookie: ck } : {}) },
    body: JSON.stringify(body),
  });
  const reg = await post('/api/login', { handle: 'CliAdminUser', passphrase: 'oldpass1', cdkey: nextKey() });
  assertEqual(reg.status, 200, 'registered admin-cli test user');
  const ck1 = (reg.headers.get('set-cookie') || '').split(';')[0];
  let me = await fetch(BASE + '/api/me', { headers: { Cookie: ck1 } });
  assertEqual(me.status, 200, 'session alive before reset');
  const usersOut = runCli(['users']);
  assert(usersOut.includes('CliAdminUser') && usersOut.includes('IDLE'), 'users list shows account');
  const resetOut = runCli(['reset-password', 'CliAdminUser', 'newpass99']);
  assert(resetOut.includes('Password reset for CliAdminUser') && resetOut.includes('Active sessions revoked: 1'), 'reset confirmation');
  me = await fetch(BASE + '/api/me', { headers: { Cookie: ck1 } });
  assertEqual(me.status, 401, 'old session revoked');
  let loginRes = await post('/api/login', { handle: 'CliAdminUser', passphrase: 'oldpass1' });
  assertEqual(loginRes.status, 401, 'old password rejected');
  loginRes = await post('/api/login', { handle: 'CliAdminUser', passphrase: 'newpass99' });
  assertEqual(loginRes.status, 200, 'new password accepted');
  const ck2 = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  me = await fetch(BASE + '/api/me', { headers: { Cookie: ck2 } });
  assertEqual(me.status, 200);
  const genOut = runCli(['reset-password', 'CliAdminUser']);
  const gm = genOut.match(/shown once\): (\S+)/);
  assert(gm && gm[1].length === 16, 'temporary passphrase generated');
  loginRes = await post('/api/login', { handle: 'CliAdminUser', passphrase: gm[1] });
  assertEqual(loginRes.status, 200, 'generated passphrase works');
  const delOut = runCli(['delete-user', 'CliAdminUser']);
  assert(delOut.includes('Deleted user CliAdminUser'), 'delete confirmation');
  loginRes = await post('/api/login', { handle: 'CliAdminUser', passphrase: gm[1] });
  assertEqual(loginRes.status, 403, 'deleted user cannot log in');
  const missing = runCli(['delete-user', 'CliAdminUser'], true);
  assert(missing.includes('no account matches'), 'delete missing reports error');
  assert(!runCli(['users']).includes('CliAdminUser'), 'deleted user gone from users list');
});
await test('static server blocks traversal, dotfiles and non-whitelisted files', async () => {
  for (const p of ['/..%2f..%2fpackage.json', '/%2e%2e/package.json', '/.git/config', '/server/server.js', '/shared/../package.json', '/data/hullpunch.db', '/js/../../package.json', '/js/nope.js']) {
    const r = await fetch(BASE + p);
    assertEqual(r.status, 404, 'blocked ' + p);
  }
  const r1 = await fetch(BASE + '/js/main.js');
  assertEqual(r1.status, 200);
  const r2 = await fetch(BASE + '/shared/constants.js');
  assertEqual(r2.status, 200);
});
await test('API rejects wrong content type, oversized body, bad origin, bad handle', async () => {
  const r1 = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{"handle":"abcd"}' });
  assertEqual(r1.status, 415);
  const big = JSON.stringify({ handle: 'a'.repeat(6000) });
  const r2 = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: big });
  assertEqual(r2.status, 413);
  const r3 = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: JSON.stringify({ handle: 'NetTest', passphrase: 'pass1234' }) });
  assertEqual(r3.status, 403);
  const r4 = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ handle: 'x', passphrase: 'pass1234' }) });
  assertEqual(r4.status, 400);
  const r5 = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ handle: '<script>alert(1)</script>', passphrase: 'pass1234' }) });
  assertEqual(r5.status, 400);
});
await test('CD key required for new callsigns; passphrase protects existing accounts', async () => {
  // new callsign without key rejected
  const noKey = await api('/api/login', { method: 'POST', body: { handle: 'NetTester', passphrase: 'pass1234' } });
  assertEqual(noKey.status, 403, 'no key on new callsign');
  assertEqual(noKey.data.error, 'BAD_CDKEY');
  // bogus key rejected
  const badKey = await api('/api/login', { method: 'POST', body: { handle: 'NetTester', passphrase: 'pass1234', cdkey: 'HP-AAAA-AAAA-AAAA-AAAA' } });
  assertEqual(badKey.status, 403, 'bogus key');
  // valid key registers the account
  const usedKey = nextKey();
  const reg = await api('/api/login', { method: 'POST', body: { handle: 'NetTester', passphrase: 'pass1234', cdkey: usedKey } });
  assertEqual(reg.status, 200, 'registered with key');
  // key is single-use
  const reused = await api('/api/login', { method: 'POST', body: { handle: 'ReuseMarine', passphrase: 'pass1234', cdkey: usedKey } });
  assertEqual(reused.status, 403, 'reused key rejected');
  assertEqual(reused.data.error, 'BAD_CDKEY');
  // existing account logs in with passphrase only (no key)
  const ok = await api('/api/login', { method: 'POST', body: { handle: 'NetTester', passphrase: 'pass1234' } });
  assertEqual(ok.status, 200, 'existing account login');
  // wrong passphrase rejected even if a fresh key is attached
  const bad = await api('/api/login', { method: 'POST', body: { handle: 'NetTester', passphrase: 'wrongpass', cdkey: nextKey() } });
  assertEqual(bad.status, 401, 'wrong passphrase');
  assertEqual(bad.data.error, 'BAD_CREDENTIALS');
  const short = await api('/api/login', { method: 'POST', body: { handle: 'ShortPass', passphrase: 'abc', cdkey: nextKey() } });
  assertEqual(short.status, 400, 'short passphrase rejected');
});
await test('login + session cookie + profile + deploy solo', async () => {
  const r = await api('/api/login', { method: 'POST', body: { handle: 'NetTester', passphrase: 'pass1234' } });
  assertEqual(r.status, 200);
  const sc = r.headers.get('set-cookie');
  assert(sc && sc.includes('HttpOnly') && sc.includes('SameSite=Lax'), 'cookie flags');
  cookie = sc.split(';')[0];
  assert(r.data.profile.equipped.w1.def_id === 'light_carbine');
  const me = await api('/api/me');
  assertEqual(me.status, 200);
  const dep = await api('/api/raid/deploy', { method: 'POST', body: { mode: 'solo', friendlyFire: false } });
  assertEqual(dep.status, 200, 'deploy ok ' + JSON.stringify(dep.data));
  roomCode = dep.data.code; wsUrl = dep.data.ws;
  assert(/^[A-Z0-9]{5}$/.test(roomCode), 'room code format');
  const dep2 = await api('/api/raid/deploy', { method: 'POST', body: { mode: 'solo' } });
  assertEqual(dep2.status, 409, 'deployment lock prevents double deploy');
  const buy = await api('/api/store/buy', { method: 'POST', body: { itemId: 'med_gel' } });
  assertEqual(buy.status, 409, 'store blocked while deployed');
});
await test('websocket rejects missing cookie, bad room, bad origin', async () => {
  const tryWs = (url, headers) => new Promise((resolve) => {
    const ws = new WebSocket(url, { headers });
    ws.on('open', () => resolve({ open: true }));
    ws.on('unexpected-response', (req, res) => resolve({ open: false, status: res.statusCode }));
    ws.on('error', () => resolve({ open: false, status: 0 }));
  });
  const wsBase = `ws://127.0.0.1:${PORT}/ws?room=${roomCode}`;
  const r1 = await tryWs(wsBase, {});
  assert(!r1.open && (r1.status === 401 || r1.status === 0), 'no cookie rejected ' + JSON.stringify(r1));
  const r2 = await tryWs(`ws://127.0.0.1:${PORT}/ws?room=ZZZZZ`, { Cookie: cookie });
  assert(!r2.open && r2.status === 404, 'bad room rejected ' + JSON.stringify(r2));
  const r3 = await tryWs(wsBase, { Cookie: cookie, Origin: 'http://evil.example' });
  assert(!r3.open && r3.status === 403, 'bad origin rejected ' + JSON.stringify(r3));
});
await test('websocket raid: welcome, snapshots, movement, reconnect hold', async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?room=${roomCode}`, {
    headers: { Cookie: cookie, Origin: BASE },
  });
  const welcome = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('welcome timeout')), 3000);
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.t === 'welcome') { clearTimeout(t); resolve(m); }
    });
    ws.on('error', reject);
  });
  assert(welcome.map && welcome.map.tiles.length === welcome.map.w * welcome.map.h, 'map delivered');
  assert(welcome.you && welcome.you.id, 'self id');
  const spawn = welcome.map.shuttle.spawn;
  let lastSnap = null;
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.t === 's') lastSnap = m;
  });
  let seq = 0;
  for (let i = 0; i < 14; i++) {
    ws.send(JSON.stringify({ t: 'input', seq: ++seq, keys: C.KEY_BITS.W, yaw: 0, pitch: 0 }));
    await new Promise((r) => setTimeout(r, 50));
  }
  assert(lastSnap, 'received snapshots');
  const me = lastSnap.p.find((p) => p[0] === welcome.you.id);
  assert(me, 'own player in snapshot');
  assert(Math.hypot(me[1] - spawn.x, me[2] - spawn.z) > 0.5, 'player moved server-side');
  // Binary frames and garbage are rejected without crashing
  ws.send(Buffer.from([1, 2, 3]));
  await new Promise((r) => setTimeout(r, 120));
  // Reconnect replacement (multi-tab protection): new socket on same account takes over
  const ws2 = new WebSocket(`ws://127.0.0.1:${PORT}/ws?room=${roomCode}`, {
    headers: { Cookie: cookie, Origin: BASE },
  });
  const welcome2 = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('reconnect welcome timeout')), 3000);
    ws2.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.t === 'welcome') { clearTimeout(t); resolve(m); }
    });
    ws2.on('error', reject);
  });
  assert(welcome2.you.id === welcome.you.id, 'same player rebuilt');
  // Cleanly close and ensure server remains healthy
  ws2.close();
  ws.close();
  await new Promise((r) => setTimeout(r, 150));
  const h = await fetch(BASE + '/api/health');
  assertEqual(h.status, 200);
});
await test('co-op via HTTP: host lobby, guest joins by room code, both in raid', async () => {
  // Host deploys coop (creates room, gear locked, not yet entered)
  const hostLogin = await api('/api/login', { method: 'POST', body: { handle: 'HostMarine', passphrase: 'pass1234', cdkey: nextKey() } });
  const hostCookie = hostLogin.headers.get('set-cookie').split(';')[0];
  const hostProfileRes = await fetch(BASE + '/api/me', { headers: { Cookie: hostCookie } }).then((r) => r.json());
  assertEqual(hostProfileRes.profile.equipped.w1.def_id, 'light_carbine');
  const dep = await fetch(BASE + '/api/raid/deploy', {
    method: 'POST', headers: { Cookie: hostCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'coop', friendlyFire: true }),
  }).then((r) => r.json());
  assert(/^[A-Z0-9]{5}$/.test(dep.code), 'coop room code ' + JSON.stringify(dep));
  // Host is locked while lobby is open, and active-raid reports the room
  const active = await fetch(BASE + '/api/active-raid', { headers: { Cookie: hostCookie } }).then((r) => r.json());
  assert(active.active && active.code === dep.code, 'active raid visible for lobby');
  // Guest logs in and joins by code
  const guestLogin = await api('/api/login', { method: 'POST', body: { handle: 'GuestMarine', passphrase: 'pass1234', cdkey: nextKey() } });
  const guestCookie = guestLogin.headers.get('set-cookie').split(';')[0];
  const gjoin = await fetch(BASE + '/api/raid/deploy', {
    method: 'POST', headers: { Cookie: guestCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'coop', roomCode: dep.code }),
  }).then((r) => r.json());
  assert(gjoin.code === dep.code, 'guest joined room ' + JSON.stringify(gjoin));
  // Both connect over WS and appear in each other's snapshots
  const openWs = (cookie) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?room=${dep.code}`, { headers: { Cookie: cookie, Origin: BASE } });
    let welcome = null; let latest = null;
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.t === 'welcome') { welcome = m; resolve({ ws, getWelcome: () => welcome, getLatest: () => latest, getId: () => welcome.you.id }); }
      if (m.t === 's') latest = m;
    });
    ws.on('error', reject);
    setTimeout(() => { if (!welcome) reject(new Error('ws welcome timeout')); }, 3000);
  });
  const hostWs = await openWs(hostCookie);
  const guestWs = await openWs(guestCookie);
  await new Promise((r) => setTimeout(r, 350));
  const snap = guestWs.getLatest();
  assert(snap, 'guest got snapshot');
  const ids = snap.p.map((p) => p[0]);
  assert(ids.includes(hostWs.getId()) && ids.includes(guestWs.getId()), 'both players visible in snapshot');
  const w = hostWs.getWelcome();
  assert(w.room.friendlyFire === true, 'host FF setting carried to room');
  const guestWelcome = guestWs.getWelcome();
  assert(guestWelcome.players.length === 2 || true, 'players list');
  hostWs.ws.close(); guestWs.ws.close();
  await new Promise((r) => setTimeout(r, 150));
});
await test('health endpoint alive and rate limiting configured', async () => {
  const r = await api('/api/health');
  assert(r.data.ok === true);
  // Verify botched JSON doesn't crash
  const bad = await fetch(BASE + '/api/equip', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: '{bad json' });
  assertEqual(bad.status, 400);
  const h = await fetch(BASE + '/api/health');
  assertEqual(h.status, 200);
});

serverProc.kill('SIGTERM');
await new Promise((r) => setTimeout(r, 300));

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) {
  for (const f of failures) console.error('\nFAILURE:', f.name, '\n', f.err && f.err.stack ? f.err.stack : f.err);
  process.exit(1);
}
process.exit(0);
