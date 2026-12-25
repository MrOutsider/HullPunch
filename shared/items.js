// Global item catalog. Static definitions shared by server and client.

export const CATALOG = {
  // --- WEAPONS (ammo is drawn from carried ammo boxes of the matching ammoType) ---
  pulse_sidearm: {
    id: 'pulse_sidearm', name: 'Pulse Sidearm', category: 'WEAPON', price: 0, value: 25,
    weight: 1, w: 1, h: 1, starter: true,
    desc: 'Standard-issue sidearm. Reliable and light; feeds directly from carried cell boxes.',
    weapon: { ammoType: 'cell', ammoMax: 180, dmg: 14, pellets: 1, rate: 6.0, spread: 0.012, range: 46, pierce: 0, sound: 'sidearm' },
  },
  light_carbine: {
    id: 'light_carbine', name: 'Light Carbine', category: 'WEAPON', price: 120, value: 60,
    weight: 2, w: 2, h: 1, starter: true,
    desc: 'High rate of fire, manageable recoil. The marine workhorse.',
    weapon: { ammoType: 'cell', ammoMax: 240, dmg: 11, pellets: 1, rate: 9.0, spread: 0.02, range: 52, pierce: 0, sound: 'carbine' },
  },
  scatter_blaster: {
    id: 'scatter_blaster', name: 'Scatter Blaster', category: 'WEAPON', price: 240, value: 110,
    weight: 3, w: 3, h: 1, starter: false,
    desc: 'Seven-pellet breaching shotgun. Devastating in corridors, hungry on shells.',
    weapon: { ammoType: 'shell', ammoMax: 36, dmg: 7, pellets: 7, rate: 1.8, spread: 0.085, range: 26, pierce: 0, sound: 'scatter' },
  },
  rail_rifle: {
    id: 'rail_rifle', name: 'Rail Rifle', category: 'WEAPON', price: 420, value: 190,
    weight: 3, w: 4, h: 1, starter: false,
    desc: 'Hypervelocity slug. Pierces up to two targets.',
    weapon: { ammoType: 'slug', ammoMax: 24, dmg: 90, pellets: 1, rate: 0.9, spread: 0.002, range: 90, pierce: 2, sound: 'rail' },
  },

  // --- AMMO ---
  cell_pack: {
    id: 'cell_pack', name: 'Cell Box', category: 'AMMO', price: 25, value: 12,
    weight: 1, w: 1, h: 1, starter: true,
    desc: 'Cell box. Holds 90 cell rounds; consumed automatically while firing.',
    ammo: { ammoType: 'cell', amount: 90 },
  },
  shell_pack: {
    id: 'shell_pack', name: 'Shell Box', category: 'AMMO', price: 30, value: 14,
    weight: 1, w: 1, h: 1, starter: false,
    desc: 'Shell box. Holds 18 shotgun shells; consumed automatically while firing.',
    ammo: { ammoType: 'shell', amount: 18 },
  },
  slug_pack: {
    id: 'slug_pack', name: 'Slug Box', category: 'AMMO', price: 45, value: 20,
    weight: 1, w: 1, h: 1, starter: false,
    desc: 'Slug box. Holds 6 rail slugs; consumed automatically while firing.',
    ammo: { ammoType: 'slug', amount: 6 },
  },

  // --- SUIT / UTILITY / CONSUMABLES ---
  flashlight_rig: {
    id: 'flashlight_rig', name: 'Flashlight Rig', category: 'SUIT', price: 0, value: 15,
    weight: 0.5, w: 1, h: 1, starter: true,
    desc: 'Standard headlamp. Long, steady beam.',
    suit: { kind: 'flashlight', lampRange: 34 },
  },
  armor_rig: {
    id: 'armor_rig', name: 'Plasteel Armor Rig', category: 'SUIT', price: 180, value: 85,
    weight: 2, w: 2, h: 2, starter: false,
    desc: 'Chest rig plating. Absorbs 35 damage before flesh.',
    suit: { kind: 'armor', armor: 35 },
  },
  motion_tracker: {
    id: 'motion_tracker', name: 'Motion Tracker', category: 'SUIT', price: 160, value: 75,
    weight: 0.5, w: 1, h: 1, starter: false,
    desc: 'Short-range radar sweep. Marks xenos within 16m.',
    suit: { kind: 'tracker' },
  },
  med_gel: {
    id: 'med_gel', name: 'Med-Gel Patch', category: 'SUIT', price: 40, value: 18,
    weight: 0.5, w: 1, h: 1, starter: true, consumable: true,
    desc: 'Emergency coagulant gel. Restores 45 vitality.',
    consumable: { heal: 45 },
  },
  flare: {
    id: 'flare', name: 'Chem Flare', category: 'SUIT', price: 20, value: 8,
    weight: 0.5, w: 1, h: 1, starter: false, consumable: true,
    desc: 'Throw at your feet. Burns bright cyan for 30 seconds.',
    consumable: { flare: 30 },
  },

  // --- SALVAGE ---
  id_tag: {
    id: 'id_tag', name: 'Crew ID Tag', category: 'SALVAGE', price: 0, value: 25,
    weight: 0, w: 1, h: 1, starter: false,
    desc: 'Dead crewman tag. Proof of what happened here.',
  },
  alien_tissue: {
    id: 'alien_tissue', name: 'Alien Tissue', category: 'SALVAGE', price: 0, value: 70,
    weight: 1, w: 1, h: 1, starter: false,
    desc: 'Bio-reactive xeno matter. Quartermaster pays well.',
  },
  datacore: {
    id: 'datacore', name: 'Datacore', category: 'SALVAGE', price: 0, value: 140,
    weight: 2, w: 2, h: 1, starter: false,
    desc: 'Encrypted ship records. High-value, zero-combat.',
  },
  black_box: {
    id: 'black_box', name: 'Black Box', category: 'SALVAGE', price: 0, value: 220,
    weight: 3, w: 2, h: 2, starter: false,
    desc: 'Armored flight recorder. Heavy; costs sprint speed.',
  },
};

export const STARTER_PACK = [
  { defId: 'light_carbine', durability: 100 },
  { defId: 'flashlight_rig', durability: 100 },
  { defId: 'cell_pack', durability: 100, quantity: 2 },
  { defId: 'med_gel', durability: 100, quantity: 1 },
];

export function isWeapon(def) { return def.category === 'WEAPON'; }
export function isAmmo(def) { return def.category === 'AMMO'; }
export function isSalvage(def) { return def.category === 'SALVAGE'; }
export function isConsumable(def) { return !!def.consumable; }
// Armor rigs occupy their own dedicated ARMOR slot; other non-consumable SUIT
// items (flashlight, motion tracker) live in the SUIT / utility slot.
export function isArmorModule(def) { return !!(def && def.suit && def.suit.kind === 'armor'); }
export function isSuitModule(def) { return def.category === 'SUIT' && !def.consumable && !isArmorModule(def); }

// Each ammo box instance stores its remaining rounds in `ammo_count`
// (0..def.ammo.amount). Weapons share the pool of matching boxes in the backpack.
export function ammoBoxMax(def) {
  return def && def.ammo && Number.isFinite(def.ammo.amount) ? def.ammo.amount : 0;
}
export function totalAmmoFor(items, ammoType) {
  let total = 0;
  for (const it of items || []) {
    const def = CATALOG[it.def_id];
    if (!def || !def.ammo || def.ammo.ammoType !== ammoType) continue;
    total += Math.max(0, Number(it.ammo_count) || 0);
  }
  return total;
}
// Index of the matching ammo box with the least remaining ammo (consumed first).
export function findAmmoBoxIndex(items, ammoType) {
  let bestIdx = -1, bestAmt = Infinity;
  for (let i = 0; i < (items || []).length; i++) {
    const it = items[i];
    const def = CATALOG[it.def_id];
    if (!def || !def.ammo || def.ammo.ammoType !== ammoType) continue;
    const amt = Math.max(0, Number(it.ammo_count) || 0);
    if (amt <= 0) continue;
    if (amt < bestAmt) { bestAmt = amt; bestIdx = i; }
  }
  return bestIdx;
}

// Price a pristine instance sells for; damaged gear sells for less.
export function sellValue(item) {
  const def = CATALOG[item.def_id];
  if (!def) return 0;
  const durability = typeof item.durability === 'number' ? item.durability : 100;
  const qty = item.quantity || 1;
  const cond = Math.max(0.35, Math.min(1, durability / 100));
  return Math.max(1, Math.round(def.value * (0.4 + 0.6 * cond) * qty));
}

export function itemWeight(item) {
  const def = CATALOG[item.def_id];
  if (!def) return 0;
  return def.weight * (item.quantity || 1);
}

// Grid footprint in cells (quantity 1 items only — no stacking).
export function itemSize(item) {
  const def = CATALOG[item.def_id];
  if (!def) return { w: 1, h: 1 };
  return { w: def.w || 1, h: def.h || 1 };
}

export function newItem(defId, opts = {}) {
  const def = CATALOG[defId];
  if (!def) throw new Error('unknown item ' + defId);
  const item = {
    def_id: defId,
    durability: opts.durability ?? 100,
    quantity: opts.quantity ?? 1,
    ammo_count: opts.ammo_count ?? (def.weapon ? def.weapon.ammoMax : def.ammo ? def.ammo.amount : 0),
  };
  return item;
}

export function publicItem(item) {
  const def = CATALOG[item.def_id];
  return {
    instance_id: item.instance_id,
    def_id: item.def_id,
    name: def ? def.name : item.def_id,
    category: def ? def.category : 'UNKNOWN',
    durability: item.durability ?? 100,
    quantity: item.quantity ?? 1,
    ammo_count: item.ammo_count ?? 0,
    weight: def ? def.weight : 0,
    w: def ? def.w : 0,
    h: def ? def.h : 0,
    gx: Number.isInteger(item.gx) ? item.gx : null,
    gy: Number.isInteger(item.gy) ? item.gy : null,
    rot: item.rot ? 1 : 0,
    value: def ? def.value : 0,
    desc: def ? def.desc : '',
    sell: sellValue(item),
  };
}
