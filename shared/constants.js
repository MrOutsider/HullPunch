// Shared gameplay constants.

export const TILE = 4;            // world units per grid cell
export const WALL_H = 3.2;        // corridor / room height
export const GRID_W = 33;
export const GRID_H = 33;

export const PLAYER_RADIUS = 0.34;
export const EYE_HEIGHT = 1.62;
export const WALK_SPEED = 5.0;
export const SPRINT_SPEED = 7.6;
export const TICK_RATE = 20;
export const TICK_DT = 1 / TICK_RATE;

export const MAX_PLAYERS = 4;
// Tetris-style grid inventories. Backpack: 5×4 cells. Locker: 8 wide, rows added by upgrades.
export const BACKPACK_GRID_W = 5;
export const BACKPACK_GRID_H = 4;
export const BACKPACK_CELLS = BACKPACK_GRID_W * BACKPACK_GRID_H;
export const BACKPACK_WEIGHT = 30;
export const HEAVY_WEIGHT = 12;   // above this, sprint slows during meltdown
export const LOCKER_GRID_W = 8;
export const BASE_LOCKER_SLOTS = 24;   // 8×3
export const LOCKER_SLOT_STEP = 8;     // upgrade adds one row
export const LOCKER_UPGRADE_COST = 300;
export const LOCKER_MAX_SLOTS = 72;    // 8×9

export const PLAYER_HP = 100;
export const REACTOR_TERMINALS = 4;
export const COUNTDOWN_MS = 90_000;
export const HOLD_TIMES = {
  breaker: 3.0,
  terminal: 2.5,
  lever: 1.5,
  locker: 1.2,
  armory: 3.0,
  corpse: 0.9,
  dropped: 0.3,
};

export const INTERACT_RANGE = 2.4;

export const SECTOR_DEFS = [
  { id: 0, key: 'beachhead', name: 'BEACHHEAD' },
  { id: 1, key: 'cargo', name: 'CARGO' },
  { id: 2, key: 'medbay', name: 'MEDBAY' },
  { id: 3, key: 'engineering', name: 'ENGINEERING' },
  { id: 4, key: 'command', name: 'COMMAND' },
  { id: 5, key: 'reactor', name: 'REACTOR CORE' },
];

export const KEY_BITS = {
  W: 1, S: 2, A: 4, D: 8, SPRINT: 16, FIRE: 32, USE: 64,
};

// Enemy archetypes. Xenomorphs use the rigged XX-121 model; latchlings are
// small crawlers that pounce at players — quick, but fragile.
export const ENEMY_TYPES = {
  xenomorph: { name: 'Xenomorph', hp: 70, speed: 5.25, radius: 0.44, height: 2.0, dmg: 16, attackCd: 1.1, xp: 2 },
  latchling: { name: 'Latchling', hp: 22, speed: 5.5, radius: 0.30, height: 0.55, dmg: 12, attackCd: 1.5, xp: 1 },
};
export const ENEMY_KEYS = Object.keys(ENEMY_TYPES);

export const MAX_ENEMIES_BASE = 14;
export const MAX_ENEMIES_PER_PLAYER = 7;
export const MAX_ENEMIES = 40;
