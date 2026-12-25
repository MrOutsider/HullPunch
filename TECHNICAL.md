# HULL PUNCH — Technical Reference

Full reference for game mechanics, hosting, security and architecture. For the project overview and quick start, see [README.md](README.md).

---

## Table of contents

1. [CD keys (invite codes)](#cd-keys-invite-codes)
   - [How to generate a CD key](#how-to-generate-a-cd-key)
   - [Redeeming a key](#redeeming-a-key)
2. [How a raid plays](#how-a-raid-plays)
3. [Controls](#controls)
4. [Game mechanics reference](#game-mechanics-reference)
   - [The base hub economy](#the-base-hub-economy)
   - [Glass-cannon marines](#glass-cannon-marines)
   - [Weapons & ammo](#weapons--ammo)
   - [Movement & carry weight](#movement--carry-weight)
   - [Suit modules](#suit-modules)
   - [Item catalog](#item-catalog)
   - [Loot containers](#loot-containers)
   - [Sector progression & power](#sector-progression--power)
   - [Vents, enemies & the director](#vents-enemies--the-director)
   - [Reactor overload & extraction](#reactor-overload--extraction)
   - [Looting](#looting)
   - [Death, wipes & the starter pack](#death-wipes--the-starter-pack)
   - [Co-op rules](#co-op-rules)
5. [Visuals & audio](#visuals--audio)
6. [Operating the server](#operating-the-server)
   - [Local development](#local-development)
   - [Docker Compose](#docker-compose)
   - [Environment variables](#environment-variables)
   - [Admin CLI](#admin-cli)
   - [Reverse proxy & TLS](#reverse-proxy--tls)
   - [Backups, upgrades, resets & restarts](#backups-upgrades-resets--restarts)
   - [Capacity, scaling & limits](#capacity-scaling--limits)
   - [Troubleshooting](#troubleshooting)
7. [Landing page & GitHub Pages](#landing-page--github-pages)
8. [Security model](#security-model)
9. [Architecture](#architecture)
   - [Project layout](#project-layout)
   - [Networking & simulation](#networking--simulation)
   - [Database schema](#database-schema)
   - [HTTP API](#http-api)
   - [WebSocket protocol](#websocket-protocol)
10. [Testing](#testing)
11. [Known limitations & ideas](#known-limitations--ideas)

---

## Landing page & GitHub Pages

The repository root `index.html` and `media/` form a static showcase landing page for the game. It needs no server, no build step and no external CDNs — every path is relative, so it works unchanged from a GitHub Pages project URL such as `https://<user>.github.io/<repo>/`. The two interactive WebGL specimens are inlined directly in `index.html` (ordinary markup, CSS and JS mounted in Shadow DOM), so the page has no iframe or `models/` dependency at runtime.

1. Push the repository to GitHub.
2. Open **Settings → Pages** and deploy from the `master`/`main` branch, folder `/ (root)`. A `.nojekyll` file is included so Pages serves the assets as-is.
3. The page is a showcase only (static hero still, field captures, key art, and the two live WebGL specimen viewers inlined from the source files in `models/`). The game itself is not hosted publicly — run it locally or on your own server with Docker Compose above.

For rich link previews, set `og:image` in `index.html` to the absolute published URL (e.g. `https://<user>.github.io/<repo>/media/banner.jpg`).

---

## CD keys (invite codes)

New callsigns can only be created by redeeming an unused **CD key** (the game is invite-only). Existing marines log in with callsign + passphrase and leave the key field blank.

### How to generate a CD key

**Docker Compose deployment** — run this from the directory containing `docker-compose.yaml` while the stack is up (`docker compose up -d`). `exec` runs the admin CLI inside the container against the same `/data` volume the server uses:

```bash
cd /data/pi/HullPunch

# generate 1 key
docker compose exec hullpunch node --disable-warning=ExperimentalWarning server/cli.js generate

# generate 5 keys, with an optional label for bookkeeping
docker compose exec hullpunch node --disable-warning=ExperimentalWarning server/cli.js generate 5 squad-a
```

The plaintext keys are printed once, one per line:

```
HP-KTZV-UESA-NXHM-M6WH
HP-5E66-VLV3-9TBJ-MPHD
```

> `hullpunch` is the Compose **service name** (also the container name). If you run outside the project directory, use `docker compose -f /path/to/docker-compose.yaml exec hullpunch ...`, or `docker exec hullpunch ...`. The stack must be running for `exec` to find the container; `docker compose run --rm hullpunch node --disable-warning=ExperimentalWarning server/cli.js generate 5` also works and uses the same volume.

**Local development (no Docker)** — run from the project root. The CLI reads `DATA_DIR` / `DB_PATH`, so it must point at the same database as the running server (default `./data/hullpunch.db`):

```bash
cd /data/pi/HullPunch

npm run keys -- generate 5 squad-a        # npm alias
# or directly:
node --disable-warning=ExperimentalWarning server/cli.js generate 5 squad-a

# custom data location (must match the server's DATA_DIR):
DATA_DIR=/var/lib/hullpunch node --disable-warning=ExperimentalWarning server/cli.js generate 5
```

**Managing keys**

```bash
# list keys: USED/UNUSED, last-4 hint, label, created/used UTC timestamps
# (plaintext keys are never shown again)
docker compose exec hullpunch node --disable-warning=ExperimentalWarning server/cli.js list
npm run keys -- list

# revoke an unused key (used keys cannot be revoked; they stay as an audit record)
docker compose exec hullpunch node --disable-warning=ExperimentalWarning server/cli.js revoke HP-XXXX-XXXX-XXXX-XXXX
npm run keys -- revoke HP-XXXX-XXXX-XXXX-XXXX

# built-in help
docker compose exec hullpunch node --disable-warning=ExperimentalWarning server/cli.js help
```

### Redeeming a key

Give one key to each new player. On the login screen (`http://localhost:8080`) they enter:

1. **MARINE CALLSIGN** — 3–16 chars `A-Z a-z 0-9 _ -` (case-insensitive unique; displayed exactly with the casing you type)
2. **PASSPHRASE** — 4–64 chars, scrypt-hashed (existing players: this is all they need)
3. **CD KEY** — the `HP-XXXX-XXXX-XXXX-XXXX` key (new callsigns only; case-insensitive, dashes/spaces optional)

If the key is missing, already used, or revoked, registration is refused with `CD KEY REQUIRED OR INVALID — NEW CALLSIGNS NEED AN UNUSED KEY`. Keys are hashed at rest (SHA-256 + last-4 hint), single-use, and redemption happens in the same SQLite transaction as account creation, so a key can only ever create one account.

Useful facts:

- `generate` accepts a count `1–500` and an optional short label (max 48 chars) for bookkeeping.
- Lost a key before handing it out? Revoke it and generate a replacement.
- Keys, accounts and stash live in the `/data` volume (`DATA_DIR`), so back up that volume to preserve the key/account state.
- If `list` shows no keys and login says the key is invalid, you are almost certainly running the CLI against a different database/volume than the server (e.g. missing `DATA_DIR` locally, or running Docker commands outside the Compose project).

---

## How a raid plays

### 1. Base Hub (between raids)

Log in, then use the hub tabs:

| Tab | What it does |
| --- | --- |
| **LOADOUT** | Equip 2 weapons, 1 suit/utility module (flashlight, tracker), 1 armor rig, and fill your 5×4-cell / 30-weight grid backpack from the locker. Drag items onto W1 / W2 / SUIT / ARMOR to equip, drag equipped gear back into the backpack grid to unequip, drag to arrange; right-click or the interact key rotates. |
| **LOCKER** | Personal stash as an 8×3 grid (upgradeable one row at a time to 8×9). Drag to pack it tight, click an item to equip/pack/sell, upgrade capacity. |
| **QUARTERMASTER** | Store: buy weapons, ammo packs, armor, trackers and consumables with credits. |
| **DEPLOY** | Launch a solo raid, host a co-op room (room code + shareable link, friendly-fire toggle), join by code, or reconnect to an active raid. |
| **RANKINGS** | Global top-20 leaderboard (extractions, KIA, kills, lifetime credits earned, balance). |
| **SYSTEM** | Photosensitivity mode, resolution scale, color banding, mouse sensitivity, volume and a full **keybinding editor** (rebind movement, sprint, interact, lamp, med-gel, weapon slots and backpack; stored in browser `localStorage`). |

New accounts start with **150 credits** and a free auto-equipped **Starter Pack** (Light Carbine, Flashlight Rig, 2× Cell Box, 1× Med-Gel). At least one **equipped weapon** is required to deploy.

### 2. Breach Insertion

Deploying generates a fresh random ship seed and seeds the room simulation. Players spawn inside a small **docked Breach Shuttle** with a clean white interior and a sealed hatch door. The shuttle is attached to the main ship's **Beachhead** (first room) by a short hatch hallway; the mission stays dormant until a marine pulls the lever console inside the shuttle, which opens the sealed hatch, starts the simulation and opens the way into the main ship.

### 3. Power routing

The ship layout is a chain of 4 sectors plus the Reactor Core:

```
SHUTTLE (white interior, sealed hatch) → hatch hallway → BEACHHEAD (main ship, powered) → CARGO → MEDBAY → ENGINEERING → COMMAND → REACTOR CORE
```

Each sector's bulkhead door is magnetically sealed until the **Junction Breaker** upstream is flipped:

- The shuttle hatch is a dedicated door that starts **sealed** and is opened only by the hatch lever inside the shuttle. The Beachhead → Cargo bulkhead is fed by the shuttle tether (open once inside the main ship).
- Flipping the **Cargo** breaker powers Cargo and unseals the bulkhead to Medbay.
- Flipping **Medbay** unseals Engineering; **Engineering** unseals Command; **Command** unseals the Reactor Core and powers it.

Holding `R` on a breaker for **3 seconds** completes the flip. While powering a sector:

- Its walls/floors light up (dynamic point lights + fullbright ceiling strips), and searchable **lockers** become interactable.
- One **sentry turret** in the sector boots up with 150 rounds.
- The bulkhead to the next sector rises.
- **The alarm klaxon trips**, the xeno spawn rate accelerates, and a **new alien vent opens** in an already-visited sector behind you.

Side rooms are attached to sector rooms and inherit that sector's power state; they are where most of the extra loot and ambushes live.

### 4. Reactor Core

Inside the core are **4 cooling terminals** around a central reactor column. Hold `R` for **2.5 seconds** on each to disable it. Each disabled terminal increases the rumble/spawn pressure and vents steam; disabling the 4th:

- Arms **SELF-DESTRUCT** with a **90-second** authoritative countdown.
- Flips every sector to **OVERLOAD** (red-shifted lights, pulsing strobes, siren).
- Drives the xeno spawn director to **Frenzy** (maximum spawn rate).
- Unlocks the **Emergency Undock Lever** inside the shuttle (the same console used to open the hatch at mission start).

### 5. Reverse gauntlet

Sprint back through the collapsing, vent-infested ship to the Breach Shuttle. Hold `R` for **1.5 seconds** on the undock lever **while inside the shuttle zone** (3.4 m radius around the lever) to extract. The shuttle undocks immediately and ends the raid for the whole squad:

- The mission only begins after the hatch lever is pulled: before that, enemies, the spawn director and countdown are dormant; pulling the lever opens the hatch, wakes the director, and refreshes 2 s of spawn protection.
- Every alive marine inside the shuttle zone escapes with everything equipped + in their backpack.
- Anyone alive outside the zone is **LEFT BEHIND** (loses everything).
- When the timer hits zero, everyone still aboard is **VAPORIZED** (loses everything).

### 6. Resolution

Extracted gear (plus anything looted off teammates' bodies) returns to your **Personal Locker**. Locker overflow beyond your slot capacity is automatically sold to the Quartermaster at condition price and credited. Everything else brought into the raid is permanently deleted. If a dead marine has no weapon left anywhere, the server automatically issues a free **Starter Pack** (anti-softlock).

---

## Controls

| Input | Action |
| --- | --- |
| `W` `A` `S` `D` | Move |
| `Shift` | Sprint (forward only; slowed by heavy backpack weight) |
| Mouse | Look (click **DEPLOY INTO HULL** to lock the pointer) |
| `LMB` | Fire |
| `RMB` (hold) | Aim down sights — small FOV zoom, centered steady viewmodel, slower look sensitivity |
| `R` (hold) | Interact: shuttle hatch lever / emergency undock (1.5s), breakers (3s), terminals (2.5s), lockers (1.2s), armories (3s hack), open loot |
| `1` / `2` | Switch weapon slot |
| `F` | Toggle headlamp |
| `G` | Use Med-Gel from backpack (heals 45) |
| `Tab` | Open/close backpack panel (USE consumables, EQUIP weapons/suit/armor, DROP items) / close loot panel |
| `Esc` | Release pointer / pause overlay — **solo raids freeze simulation/timers**; co-op keeps simulating |

All keyboard bindings except `Esc`, mouse look, fire and right-click ADS can be rebound. Open **OPTIONS / CONTROLS** from the hub **SYSTEM** tab or directly in-game from the start/pause overlays; changes apply immediately and persist in `localStorage`. While the backpack or a loot panel is open the pointer is released and your marine holds position. In **solo raids** the pause menu, options modal, start overlay and inventory/loot panel all pause the authoritative simulation (enemies, director, turrets, countdown and all wall-clock timers freeze; inventory changes still process); resuming shifts active deadlines by the paused duration. In **co-op** the ship always keeps simulating while you're out. Click **RESUME** / press `Tab` to re-lock.

---

## Game mechanics reference

### The base hub economy

Everything between raids happens in the Base Hub and is persisted server-side in SQLite. The server enforces every rule below — the browser UI is only a view.

- **Credits**: new accounts start with **150 CR**. Credits are earned by selling locker items at the Quartermaster (the `SELL` buttons on the LOADOUT / LOCKER tabs) and by automatic overflow sales during extraction. `credits_earned` on the leaderboard is the lifetime total of those sales. Credits are spent on store purchases and locker upgrades. Credits are never lost on death.
- **Personal Locker**: stash of non-deployed items stored on a tetris-style **8-wide grid** (8×3 = 24 cells at start). Each item occupies a `w×h` block of cells (weapons are long bars, armor rigs and black boxes are 2×2, ammo/consumables are 1×1) and can be rotated 90° while dragging when non-square. Upgrades add **+1 row (+8 cells) for 300 CR**, up to **8×9 = 72 cells** (LOCKER tab). `lockerUsed` reports occupied cells; the item count is limited only by geometry. The locker is where extracted gear lands; items there are safe between raids and are the only items that can be sold.
- **Equipped loadout**: two weapon slots (`w1`, `w2`; `WEAPON` items only), one suit/utility slot (`suit`; non-consumable `SUIT` modules such as Flashlight Rig and Motion Tracker) and one dedicated armor slot (`armor`; armor rigs only). Armor no longer competes with the flashlight/tracker, so both can be equipped at once. Weapons keep their durability between raids; actual ammunition lives in matching ammo boxes carried in the backpack, and partially used boxes retain their remaining rounds through extraction.
- **Backpack**: what you carry into a raid beyond your equipped gear — a **5×4-cell grid (20 cells)** with a separate **30 weight** cap. Ammo boxes, consumables, salvage, spare weapons and spare suit modules all travel there. Each ammo box tracks its own remaining rounds (shown as a colored fill bar on the tetris block); weapons draw from matching boxes automatically while firing. Items are placed on exact grid cells (`gx`, `gy`, `rot`), so packing is a spatial puzzle: a 4×1 Rail Rifle leaves a 1×4 column that only a rotated 3×1 Scatter Blaster (or 1×1 items) can fill. Equipping/unequipping in the hub checks grid space and weight; if the displaced item cannot fit in the backpack, the server falls back to a free spot in the locker (or rejects the move if the locker has no room). The in-raid backpack panel (`Tab`) is the same grid: drag loot from the investigated container on the left into the grid to take and place it at the dropped cell (occupied/out-of-bounds cells fall back to the first free spot), drag to rearrange, right-click/interact key to rotate, click an item for USE / EQUIP / DROP. Drag a backpack weapon onto W1 / W2, a utility module onto SUIT, or an armor rig onto ARMOR to equip it into that exact slot; drag equipped gear back into the backpack grid to unequip, or drag one weapon slot onto the other to swap. Armor and suit/utility gear are separate slots and stay equipped independently. Rearrangements go through the server (`bpmove`), which re-validates the placement.
- **Deploy requirement**: at least one equipped weapon. Deploying is refused (`NO_WEAPON`) otherwise.
- **Deployment lock**: starting a raid (solo, host, or join) moves your equipped + backpack item instances into the raid inside one transaction (`raid_id` set). While locked, every hub mutation (`equip`, `buy`, `sell`, `upgrade`, a second `deploy`) returns `LOCKED_IN_RAID`. The lock is released only by the raid's atomic resolution or by an unstarted co-op lobby expiring. This prevents multi-tab selling/duplication.
- **Store (QUARTERMASTER tab)**: sells pristine (100% condition) gear delivered directly to your locker (auto-placed into free grid cells). Purchase fails if credits are insufficient (`NO_CREDITS`) or no valid placement fits for the whole purchase (`LOCKER_FULL`). You cannot buy while deployed. Selling is only possible from the locker, at `sellValue = round(baseValue × (0.4 + 0.6 × clamp(durability/100, 0.35, 1)) × quantity)`. Looted weapons have lower durability, so pristine store gear is worth more.
- **Starter Pack (anti-softlock)**: new accounts receive **Light Carbine + Flashlight Rig (auto-equipped) + 2× Cell Box + 1× Med-Gel** in the backpack. Any marine who finishes a raid dead (or MIA) with no `WEAPON` anywhere (equipped, backpack or locker) automatically receives the same pack after resolution: weapons/suit auto-equip into empty slots, ammo/consumables go to the backpack if they fit, else the locker, else are converted into credits.
- **Rankings**: leaderboard is ordered by extractions → lifetime credits earned → kills; the hub header shows your handle, extractions, KIA count, kills and current balance.

### Glass-cannon marines

- **100 vitality** + optional armor rig (absorbs 35 damage before HP).
- 2-second spawn protection at raid start (does not block friendly fire).
- Hitscan weapons aim in full 3D: yaw **and** pitch are applied, so looking up/down sends shots into the ceiling, floor, or xeno hitboxes at the matching height (vertical cylinder hitboxes raised from ground level). Friendly fire is enabled/disabled per room by the host; player-on-player weapon hits deal 60% damage; turrets hit marines for 8 damage when friendly fire is on and they have no xeno target.

### Weapons & ammo

- **Ammo boxes are the ammo pool**: each ammo box (`Cell Box`, `Shell Box`, `Slug Box`) carries its own remaining rounds in `ammo_count` (up to 90 / 18 / 6 respectively). New boxes start full; partial boxes persist through extraction.
- **Shooting consumes boxes automatically**: there is no reload animation or manual loading. Each shot consumes 1 round from the matching ammo box in your backpack with the **least remaining ammo**. When that box reaches 0 it is removed, freeing its grid cell and weight. Mismatched boxes are never touched.
- **Ammo count UI**: the HUD ammo number is the total remaining rounds across all matching ammo boxes in your backpack. Dry fire shows `OUT OF <TYPE> AMMO`. In the tetris inventory, each ammo box block shows its remaining count and a colored fill bar (olive/gold → orange → red as it empties) proportional to remaining/max rounds.
- **Scatter Blaster** fires 7 pellets per shell (still consumes 1 shell round); **Rail Rifle** pierces up to 2 targets (3 hits) along its hitscan path.
- Weapons found in loot have reduced condition (durability 45–100) which lowers their resale value; armory weapons come with a matching full ammo box.

### Movement & carry weight

- Walk **5.0 m/s**, sprint **7.6 m/s** (forward only).
- Carry weight = backpack item weights + 50% of equipped weapon weights.
- Above **12 weight**, sprint speed scales down proportionally, bottoming out at 58% near full capacity. Backpack hard limits: **5×4 grid cells** and **30 weight**.
- Collision is grid-based, axis-separated AABB against 4 m tiles, closed bulkheads, and solid props.

### Suit modules

One suit slot holds a non-consumable module:

| Module | Effect |
| --- | --- |
| Flashlight Rig | Headlamp (standard-issue; wide beam, ~36 m). Has durability and takes damage whenever the marine is hurt; at 0% it breaks and stops working. Without an equipped working Flashlight Rig the `F` key cannot turn on a beam. |
| Plasteel Armor Rig | +35 armor at raid start (and when equipped in-raid). |
| Motion Tracker | Shows xenos within 16 m as red blips on your minimap. |

Consumables (Med-Gel, Chem Flare) live in the backpack and are used from the backpack panel; `G` is a quick-heal for Med-Gel. Flares drop a bright cyan light where you stand for 30 seconds.

### Item catalog

All items are defined in `shared/items.js`. `durability` is 0–100; pristine gear sells for its full listed value, damaged gear less. Every item instance has a unique UUID and individual durability/ammo/quantity. Items marked *loot-only* never appear in the store. Each catalog entry has a dedicated inline-SVG icon (`public/js/icons.js`) shown in the hub cards, tetris grids, weapon HUD and split inventory window.

**Weapons** (`category: WEAPON`, hitscan, fire rate in shots/s, 1 shot consumes 1 round from the matching ammo type's boxes regardless of pellet count):

| Name | id | Dmg | Rate | Pellets | Ammo type (box size) | Spread / Range | Pierce | Wt / Cells | Store price | Base value | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Pulse Sidearm | `pulse_sidearm` | 14 | 6.0 | 1 | cell (90/box) | 0.012 / 46 m | 0 | 1 / 1×1 | — *(loot-only)* | 25 | Light, reliable; appears in loot rolls |
| Light Carbine | `light_carbine` | 11 | 9.0 | 1 | cell (90/box) | 0.020 / 52 m | 0 | 2 / 2×1 | 120 CR | 60 | Starter weapon; high rate of fire |
| Scatter Blaster | `scatter_blaster` | 7×7 | 1.8 | 7 | shell (18/box) | 0.085 / 26 m | 0 | 3 / 3×1 | 240 CR | 110 | Corridor shredder, hungry on shells |
| Rail Rifle | `rail_rifle` | 90 | 0.9 | 1 | slug (6/box) | 0.002 / 90 m | 2 (3 hits) | 3 / 4×1 | 420 CR | 190 | Hypervelocity slug, long range |

**Ammo boxes** (`category: AMMO`, weight 1, 1×1 cell; each box stores remaining rounds in `ammo_count`, is drawn from automatically while firing, and is removed at 0):

| Name | id | Rounds per full box (ammo type) | Used by | Store price | Base value |
| --- | --- | --- | --- | --- | --- |
| Cell Box | `cell_pack` | 90 (cell) | Pulse Sidearm, Light Carbine | 25 CR | 12 |
| Shell Box | `shell_pack` | 18 (shell) | Scatter Blaster | 30 CR | 14 |
| Slug Box | `slug_pack` | 6 (slug) | Rail Rifle | 45 CR | 20 |

**Suit modules & consumables** (`category: SUIT`; only non-consumable modules fit the suit slot):

| Name | id | Kind | Effect | Wt / Cells | Store price | Base value | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Flashlight Rig | `flashlight_rig` | module | Headlamp | 0.5 / 1×1 | — *(starter only)* | 15 | Auto-equipped on new accounts / starter pack |
| Plasteel Armor Rig | `armor_rig` | module | +35 armor | 2 / 2×2 | 180 CR | 85 | Absorbs damage before vitality |
| Motion Tracker | `motion_tracker` | module | 16 m enemy pings on minimap | 0.5 / 1×1 | 160 CR | 75 | Disabled 8 s when hacked |
| Med-Gel Patch | `med_gel` | consumable | Heal 45 vitality | 0.5 / 1×1 | 40 CR | 18 | `G` quick-use or backpack panel |
| Chem Flare | `flare` | consumable | Cyan light for 30 s at your feet | 0.5 / 1×1 | 20 CR | 8 | Backpack panel |

**Salvage** (`category: SALVAGE`, zero combat use — extract it, then sell it in the hub):

| Name | id | Base value | Wt / Cells | Flavor |
| --- | --- | --- | --- | --- |
| Crew ID Tag | `id_tag` | 25 CR | 0 / 1×1 | Dead crewman tag |
| Alien Tissue | `alien_tissue` | 70 CR | 1 / 1×1 | Bio-reactive xeno matter |
| Datacore | `datacore` | 140 CR | 2 / 2×1 | Encrypted ship records |
| Black Box | `black_box` | 220 CR | 3 / 2×2 | Armored flight recorder; heavy, slows your escape |

**Starter Pack** (new accounts, and dead weaponless marines after a raid): Light Carbine · Flashlight Rig · 2× full Cell Box (180 cell rounds total) · 1× Med-Gel.

### Loot containers

| Container | Hold time | Requires |
| --- | --- | --- |
| Security Locker | 1.2 s | Sector power + facing it within 2.4 m |
| Armory (hack) | 3.0 s | Sector power + facing it within 2.4 m |
| Corpse (dead marine) | Instant open (open panel) | Teammate's body |
| Dropped cache | Instant open | Items another marine dropped |

Searching an unpowered locker/armory shows `NO POWER — FLIP THE SECTOR BREAKER`. Opened containers stay open and can be reopened by anyone nearby (contents are shared, taking is first-come and server-validated against backpack capacity). The loot panel updates live as items are taken.

**Loot roll tables** (seeded per container from the raid seed, instance IDs are server-generated UUIDs). Rolls are **themed by the room's purpose** (medical/lab, cargo/storage, engineering, command/security, crew, armory) and **tiered by sector** — deeper sectors shift weapon weights toward scatter/rail, salvage toward datacores/black boxes, and late lockers roll 2–3 items:

- **Locker** — 1–3 items (2–3 from sector 3 onward), weighted by room theme; baseline: ammo 30%, suit/consumable 27%, salvage 28%, weapon 15%. Weapon condition 45–95%. Medical rooms favor med-gel/armor/tissue, cargo favors ammo, command favors datacores, crew rooms favor ID tags/flares.
- **Armory** — 1 guaranteed weapon (tier/theme-shifted; base Rail 28% / Scatter 34% / Carbine 26% / Sidearm 12%; condition 65–100%) + 1 guaranteed matching-type full ammo box + 0–2 extras (ammo / suit / salvage weighted by room theme and sector).
- **Corpse** — exact remaining loadout: equipped weapons, suit, and backpack contents of the dead marine.
- **Alien vents** are placed on wall-adjacent cells across all sectors and registered as `wall_vent` wall props; **meat moss** decals mark their vicinity. Both avoid bulkhead doors and already-reserved cells.
- **Placement** — containers are spread across rooms (max 1–2 per room, preferring corners/walls) and matched to room purpose (armories prefer ARMORY/SECURITY/STORAGE rooms, lockers prefer crew/storage/medical/lab rooms). Every run guarantees 17 lockers, 4–5 armories, 4 breakers, 4 cooling terminals and 4 turrets, and the generator rejects any layout where a gate can be bypassed or a floor cell is unreachable.

### Sector progression & power

- Each sector has three visual/logic states: **OFFLINE** (dim blue-grey tint, locked containers, dead turret, sealed gate), **ONLINE** (crisp PBR albedo, warm ceiling spotlight + emissive fixtures, unlocked features), **OVERLOAD** (red-shifted emissive, pulsing strobes, active after the detonation is armed).
- 4 **junction breakers** (one per sector 1–4). The core becomes powered when the Command breaker flips.
- 6 **doors**: the sealed **shuttle hatch** (opens via the interior lever) plus 5 ship bulkheads; bulkheads are powered by the sector behind them (`door 0` Beachhead → Cargo is open via the shuttle tether once the squad is aboard).
- 4 **sentry turrets** (one per powered sector): 150 rounds, range 15 m, line-of-sight only, 9 damage per shot, can kill xenos (kills are not credited to any marine) and can wound marines under friendly fire.
- Layout validation guarantees every gate is a true chokepoint and every prop/room is reachable; generation retries internally until this holds.

### Vents, enemies & the director

The ship can never be fully cleared. **16 wall vents** start active (2 beachhead, 3 per sector, 2 core); each powered breaker opens 1 additional wall vent behind the squad. Vents are rendered as wall-mounted louvered props and spawn xenos indefinitely from their wall face.

| Enemy | HP | Speed | Contact dmg | Notes |
| --- | --- | --- | --- | --- |
| **Xenomorph** | 70 | 3.5 m/s | 16 | Single enemy archetype. Rigged XX-121 model with dorsal tubes, segmented blade tail, inner jaw and digitigrade IK limbs; bites damage the marine and their equipped flashlight. |

Spawn director rules:

- Max alive = `14 + 7 × alive players`, capped at 40.
- Spawn interval = `4.8 / (1 + 0.35 × online sectors + 0.5 × frenzy)` seconds (0.85–1.2× random jitter); during detonation the base becomes 3.0 s and frenzy adds more. Furthest cooldown floor 0.55 s.
- Spawns avoid vents within 7 m of a marine 85% of the time; spawn attempts are retried briefly if all vents are crowded. Aliens emerge from the selected vent's wall face.
- All spawned aliens are the same Xenomorph archetype.
- Enemies pathfind on the 4 m grid with BFS (closed bulkheads block them), repathing every ~0.4–0.6 s, and switch to direct pursuit when they have line of sight within 4 m.

### Reactor overload & extraction

- Disabling the 4th cooling terminal starts the **90-second detonation timer** (server clock; clients interpolate the display from snapshots).
- Timer expiry cause `DETONATED`: every non-extracted marine dies; items are lost.
- The **shuttle hatch lever** opens the sealed shuttle door and starts the mission on first use. Once the 90-second countdown is active, holding the same lever for 1.5 s extracts everyone inside the shuttle room zone and ends the raid with cause `UNDOCKED`.
- Raid result cause values: `UNDOCKED`, `DETONATED`, `WIPED`, `ABANDONED`, `SERVER_SHUTDOWN`.

### Looting

- Every item is a unique server UUID instance with `def_id`, `durability`, `ammo_count`, `quantity`, location and owner (**ammo boxes**: `ammo_count` is remaining rounds in that box, 0..box capacity; weapons draw from matching boxes).
- Taking an item validates distance to the container, container open state, a free grid placement for the item's footprint on the 5×4 backpack grid and weight (30), then moves the instance into your backpack and assigns it the first-fit cells (rotate-aware). If the pack is too fragmented, the take is refused with `NO ROOM IN PACK — ARRANGE OR DROP SOMETHING`.
- **Corpse recovery**: items on a dead marine's body are ordinary container items. If a surviving teammate takes them and extracts, the exact same instance UUIDs are re-owned by the extractor in the database — no cloning is possible. Anything left on the corpse when the raid ends is deleted.
- Dropping an item from your backpack creates a world cache at your feet that anyone can pick up.
- The in-raid inventory is a **centered split window**: the looted container (locker, armory, body or dropped cache) appears on the left with item icons and TAKE buttons, while your equipped W1/W2/SUIT/ARMOR strip and 5×4 backpack grid stay on the right. Drag items from the container pane into the backpack grid to take and place them at the cursor cell (the `TAKE` button still auto-places), drag items between cells (server-validated `bpmove`), drag weapons onto W1/W2, suit/utility modules onto SUIT, or armor rigs onto ARMOR to equip into that slot; drag equipped gear back into the grid to unequip; drag between weapon slots to swap. Right-click or the interact key rotates, click for USE / EQUIP / DROP. Equipping a backpack weapon/suit/armor swaps the displaced item into the same cell. Opening `Tab` without a nearby container shows the same window with an empty container pane.
- Selling: only items in your **LOCKER** can be sold. Sell value = `round(baseValue × (0.4 + 0.6 × condition) × quantity)`, condition = durability/100 clamped to 0.35–1.0. Pristine gear fetches full value; battle-worn gear less.

### Death, wipes & the starter pack

- When HP hits 0 the marine dies immediately, dropping all equipped weapons, suit and backpack contents into a searchable **corpse** at that spot.
- A solo raid ends immediately (WIPED). In co-op the raid continues for teammates; a reconnect within **30 seconds** restores a disconnected marine (frozen in place and still vulnerable), otherwise they are declared **MIA** and drop a corpse.
- Raid row status is `EXTRACTED` if at least one marine extracted, otherwise `WIPED`; unstarted lobbies cancelled by expiry are `CANCELLED`.
- **Starter Pack anti-softlock** (Light Carbine, Flashlight Rig, 2× Cell Box, 1× Med-Gel): granted automatically to any dead marine who has no weapon left anywhere (equipped, backpack or locker). Weapons/suit auto-equip if those slots are empty, ammo/consumables go to the backpack if they fit, otherwise the locker, otherwise they are converted to credits. New accounts receive the same pack auto-equipped.

### Co-op rules

- Up to **4 marines** per room, drop-in via shareable link `/?room=CODE` or by entering the room code in the DEPLOY tab.
- Hosting a room locks your loadout immediately and shows the room code + copyable link. The ship simulation sleeps until the first marine connects. **Unstarted lobbies expire after 20 seconds** (gear is returned automatically via `cancelRaid`).
- Friendly fire is a per-room host setting (default on); turrets respect it too.
- The extraction lever ends the raid for the entire squad — make sure everyone is in the shuttle zone. Coordinate the handoff: one marine holds the breaker/terminal while others cover.
- Each marine's equipped/backpack items are locked to the raid at deploy; a deployment to a different raid is rejected while locked.
- One account can only be in one raid at a time. Opening a second tab on the same account takes over the existing session (the old socket is closed with code 4001).
- Disconnected players: 30-second hold window, then MIA. If every connected marine is dead and nobody can reconnect, the room wipes automatically.
- **Friendly-fire penalties**: all player damage goes through armor first.

---

## Visuals & audio

- **Modern PBR presentation**: smooth linear-filtered procedural textures at up to 256 px with derived normal + roughness maps, metalness/roughness materials, equirectangular environment reflections, ACES filmic tone mapping, HDR bloom, subtle film grain, chromatic aberration and vignette, all rendered through a linear HDR pipeline. Default internal resolution scale is 100% (crisp).
- **Zero raster assets**: every texture is generated at boot from fixed seeds with value noise/FBM: riveted hull plating with bevels, scratches, grime and rust drips; diamond-tread deck plating with raised lozenges and oil stains; worn hazard striping; vent grilles; power-armour plating; glossy alien chitin/flesh; emissive terminal screens; meat moss; muzzle flash, smoke, glow, blood decal and environment maps.
- **Detailed procedural models & rigs**: hierarchical animated meshes built from primitives — bulky StarCraft-inspired powered-armour marines with giant rounded pauldrons, gold visor domes, barrel chests, power packs, unit stencils, gauss rifles and nameplates; a single rigged Xenomorph XX-121 specimen ported from the procedural WebGL model (full bone hierarchy, 2-bone IK arms and digitigrade legs, ribbed chitin mesh, four dorsal tubes, banana skull dome, telescoping inner jaw and segmented blade tail) driven by idle, stalking walk and lunge/bite poses; four distinct first-person weapons (pulse sidearm, light carbine with holographic sight, scatter blaster with pump forend and shells, rail rifle with glowing accelerator coils and scope) with gloved hands, sway, head bob, sprint pose, per-shot recoil, slide/pump cycling, muzzle flash and brass casing ejection.
- **Architecture & set dressing**: a clean white docked **shuttle interior** (white deck/ceiling/wall panels, blue accent strips, overhead light panels, bench seats, cockpit console, white lockers, hazard threshold and hatch frame) connected by a short hallway through a sealed bulkhead hatch to the main ship; per-sector floors/ceilings/walls with baseboards and cornices; instanced wall pipework, brackets, conduits, structural ribs, hazard-banded pilasters, vent grilles, signage, ceiling cross-beams, corridor floor grates, ceiling pipes, droplet cables and detailed per-sector light fixtures with additive halos; **23 instanced prop kinds** generated deterministically per room theme (cargo crates/stacks, barrels, pallets, pipe stacks, cable spools, shelves, generators, tool carts, canister racks, med/coolant tanks, specimen jars, gurneys, consoles, desks, server racks, plus wall lockers, electrical panels, ventilation fans, pipe risers, extinguisher stations and dead screens) placed against walls and along corridors; detailed bulkhead doors that slide apart, junction breaker boxes with animated levers/gauges, cooling terminals with spinning fans and live screens, openable lockers/armouries with shelving and contents, wall sentry turrets with aim tracking and recoil, a multi-ring reactor core with rotating accelerators and coolant conduits, an armoured boarding shuttle with engines/struts/canopy/ramp lighting, and a pedestal undock console.
- **Dynamic lighting & shadows**: per-sector ceiling spotlights and emissive fixtures driven by authoritative power state; a shadow-casting view flashlight with volumetric-free clean falloff; muzzle flash light; flare lights; reactor glow; overload red pulse; power-state tint lerping across all sector materials. Fog, floating dust motes and additive bloom complete the atmosphere.
- **VFX**: HDR tracers, wall-impact sparks and smoke, blood spray + persistent floor decals, gib chunks with bounce physics, ejected casings, flare beacons, drifting dust motes, loot-pickup glow markers, camera shake and recoil.
- **Enemy/player interpolation & animation**: entity positions interpolated 110 ms behind snapshots; walk/idle/attack animations driven by sampled movement speed and bite events; viewmodel rendered in its own lit scene and composited into the post chain so it never clips into world geometry.
- **Synthesized audio**: Web Audio oscillators/noise bursts for all weapon classes (sidearm, carbine, scatter, rail, turret), impacts, kills, bites, hacks, breakers, terminal shutdowns, pickup/container sounds, countdown klaxon and alarm loop, plus a low engine/air ambient bed. Spatialized by distance and facing where applicable. No audio files ship with the game.
- **Accessibility & display toggles** (Hub → SYSTEM, stored in `localStorage`):
  - **Photosensitivity Mode** — clamps muzzle flash light/sprite brightness, disables alarm strobing and softens overload pulses.
  - **Resolution Scale** — 50% / 65% / 80% / 100% internal render scale (lower values use retro pixel upscaling; default 100% crisp).
  - **Color Banding** — optional retro contrast/saturation CRT filter (off by default).
  - Mouse sensitivity and master volume.
  - **Keybindings** — rebind move forward/back/left/right, sprint, interact, headlamp, med-gel, weapon slots 1/2 and backpack; reset to defaults. The same options panel (including keybindings) is available in-raid from **OPTIONS / CONTROLS** on the start and pause overlays.

**HUD**: ship status (sector power states, 4 cooling pips, detonation countdown, phase hint), squad list, minimap (layout, gate states, breakers, terminals, lever, reactor, teammates, motion-tracker blips), health/armor, weapon name / total matching-box ammo / slots, pack cells & weight (warns when heavy), hold-progress prompt bar, suit-damage banner, event feed, toast messages, damage vignette, loot panel, backpack panel, end-of-raid summary.

---

## Operating the server

### Local development

```bash
npm install                 # only dependency: ws
npm run keys -- generate 5  # mint CD keys (writes to ./data/hullpunch.db)
npm start                   # node server/server.js, listens on :8080
npm run dev                 # same with node --watch for server-side edits
```

The server serves everything itself: API (`/api/*`), static client (`/`, `/css`, `/js`, `/vendor`, `/shared`), and WebSockets (`/ws?room=CODE`). No database daemon, no build step, no external network calls at runtime.

### Docker Compose

`docker-compose.yaml` defines one service (`hullpunch`) built from the included `Dockerfile` (`node:22-alpine`, production deps only) with:

- named volume `hullpunch_data` → `/data` (SQLite DB)
- read-only root filesystem + `tmpfs /tmp`
- non-root `node` user, `cap_drop: ALL`, `no-new-privileges`
- healthcheck hitting `/api/health` every 30 s

```bash
docker compose up -d --build
docker compose logs -f hullpunch
docker compose ps
docker compose down            # keep data volume
docker compose down -v         # DESTROY data volume (full reset)
```

Put overrides in `.env` next to the compose file.

### Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8080` | Internal HTTP/WS listen port |
| `HOST` | `0.0.0.0` | Bind address inside the container/host |
| `HULLPUNCH_PORT` | `8080` | Compose-only: host port to publish |
| `HULLPUNCH_BIND` | `0.0.0.0` | Compose-only: host interface to publish on (use `127.0.0.1` behind a reverse proxy) |
| `DATA_DIR` | `./data` (local) / `/data` (Docker) | Directory containing `hullpunch.db` (+ WAL files) |
| `DB_PATH` | `$DATA_DIR/hullpunch.db` | Full SQLite path override (useful for custom volume layouts) |
| `TRUST_PROXY` | `0` | Set `1` **only** behind a trusted reverse proxy. Makes the server trust `X-Forwarded-For` / `X-Forwarded-Proto` / `X-Forwarded-Host`. Incorrect use lets clients spoof IPs and evade rate limits. |
| `COOKIE_SECURE` | `auto` | `auto` marks the session cookie `Secure` when the request is HTTPS (or `X-Forwarded-Proto: https` with `TRUST_PROXY=1`); `1` forces `Secure`; `0` disables. |
| `ALLOWED_ORIGINS` | *(empty)* | Comma-separated extra origins permitted for API/WS (same-host is always allowed via `Host`/`X-Forwarded-Host`). Normally unnecessary. |
| `MAX_ROOMS` | `80` | Maximum concurrent raid rooms |
| `MAX_WS_TOTAL` | `300` | Maximum concurrent WebSocket connections |
| `MAX_WS_PER_IP` | `8` | Maximum concurrent WebSocket connections per IP |

Server facts worth knowing:

- **Tick rate**: 20 Hz authoritative simulation; snapshots 20 Hz; inputs processed in fixed 1/20 s steps (up to 4 queued steps per tick per player, queue capped at 10).
- **Static assets**: `no-cache` + ETag revalidation; `three.module.js` is served from `/vendor/`.
- **Graceful shutdown** (`SIGTERM`/`SIGINT`): stops ticking, resolves active raids with cause `SERVER_SHUTDOWN` (hardcore wipe for those inside; extracted state is not possible mid-shutdown), cancels unstarted lobbies returning their gear, closes sockets, closes SQLite. The Docker stop timeout is short, so shutdown completes within 3 s.
- **Crash recovery**: on startup any raid still marked `ACTIVE` in SQLite (from a crash or killed container) is resolved as `WIPED`: its deployed items are deleted, deaths incremented, starter packs issued to weaponless marines. Lobby rooms only exist in memory, so their deployment locks are released as `CANCELLED` when `/api/me` or `/api/raid/deploy` detects an orphaned lock.
- **Logging**: single-line timestamped logs to stdout (`login`, `raid created`, room errors, shutdown). No access-log noise.

### Admin CLI

`server/cli.js` (also `npm run keys -- ...` / `npm run admin -- ...`) shares `DATA_DIR`/`DB_PATH` with the server and is safe to run while the server is up (SQLite WAL + busy timeout):

```bash
# CD keys
node --disable-warning=ExperimentalWarning server/cli.js generate [count] [label]
node --disable-warning=ExperimentalWarning server/cli.js list
node --disable-warning=ExperimentalWarning server/cli.js revoke <cd-key>

# Accounts
node --disable-warning=ExperimentalWarning server/cli.js users
node --disable-warning=ExperimentalWarning server/cli.js reset-password <handle> [new-passphrase]
node --disable-warning=ExperimentalWarning server/cli.js delete-user <handle> [--force]

node --disable-warning=ExperimentalWarning server/cli.js help
```

- `generate`: 1–500 keys, optional label for bookkeeping; prints plaintext keys once.
- `list`: status (`USED`/`UNUSED`), last-4 hint, label, created/used UTC timestamps, summary counts.
- `revoke`: deletes an unused key; errors if used or already gone.
- `users`: lists registered callsigns with IDLE / IN RAID status, credits, stats, locker capacity, last seen UTC and player UUID.
- `reset-password`: looks up the callsign case-insensitively, hashes the new passphrase with scrypt (4–128 chars) and **revokes all active login sessions** for that account. If no passphrase is supplied, a random 16-character temporary passphrase is generated and printed once. Players immediately log in with the new passphrase; the old one stops working.
- `delete-user`: permanently deletes the account, its sessions and all inventory items (equipped, backpack and locker). Refuses with an error if the account is currently locked in an active raid; pass `--force` to delete anyway (its empty raid is marked `CANCELLED`; any live connection is dropped by the server on next request/refresh). Deleted callsigns disappear from the leaderboard; CD keys already redeemed by the account stay marked used as an audit record.

Examples:

```bash
# Docker Compose
docker compose exec hullpunch node --disable-warning=ExperimentalWarning server/cli.js users
docker compose exec hullpunch node --disable-warning=ExperimentalWarning server/cli.js reset-password "OldCallsign" "new-passphrase"
docker compose exec hullpunch node --disable-warning=ExperimentalWarning server/cli.js reset-password "OldCallsign"   # generates temporary passphrase
docker compose exec hullpunch node --disable-warning=ExperimentalWarning server/cli.js delete-user "OldCallsign"
docker compose exec hullpunch node --disable-warning=ExperimentalWarning server/cli.js delete-user "OldCallsign" --force

# npm aliases
npm run admin -- users
npm run admin -- reset-password OldCallsign new-passphrase
npm run admin -- delete-user OldCallsign
```

### Reverse proxy & TLS

Expose the game through TLS in production. Example nginx config:

```nginx
server {
    listen 443 ssl http2;
    server_name hullpunch.example.com;
    ssl_certificate     /etc/letsencrypt/live/hullpunch.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/hullpunch.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
    }
}
```

Caddy equivalent:

```
hullpunch.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

Then set in `.env`:

```env
HULLPUNCH_BIND=127.0.0.1
HULLPUNCH_PORT=8080
TRUST_PROXY=1
COOKIE_SECURE=auto
```

- WebSocket upgrade headers are required (the game runs its realtime traffic on `/ws?room=CODE`).
- Keep `proxy_read_timeout` comfortably above the WebSocket idle interval (the server pings every 30 s).
- If exposing `HULLPUNCH_PORT` directly to the internet (no proxy), leave `TRUST_PROXY=0`; the session cookie auto-detects HTTPS, and you should still front it with TLS whenever possible.
- HSTS is sent automatically when the request is detected as HTTPS.

### Backups, upgrades, resets & restarts

- **What to back up**: the whole `/data` volume (`hullpunch.db`, `hullpunch.db-wal`, `hullpunch.db-shm`). The database is the single source of truth for accounts, keys, inventory, credits and leaderboard.
- **Safe backup**: `sqlite3 /data/hullpunch.db ".backup '/backup/hullpunch-$(date +%F).db'"` inside the container (or copy the volume while the container is stopped). Copying only the `.db` file while the server is running can miss WAL contents.
- **Docker volume copy**: `docker run --rm -v hullpunch_hullpunch_data:/data -v $(pwd):/backup alpine tar czf /backup/hullpunch-data.tgz -C /data .`
- **Upgrade**: `git pull && docker compose up -d --build` (or `npm install && npm start` locally). Schema additions are applied automatically on boot (`CREATE TABLE IF NOT EXISTS`, plus the `pass_hash` migration).
- **Restart behavior**: any raid in progress is resolved with cause `SERVER_SHUTDOWN` (hardcore rules apply — gear deployed in the raid is lost). Accounts, stash and CD keys are already committed in SQLite and survive. Unstarted lobby rooms are cancelled and their gear returned.
- **Reset**: `docker compose down -v` (all accounts/keys/stash gone) or delete `data/` locally.

### Capacity, scaling & limits

- The server is a **single Node process**: rooms are in memory and SQLite is local. Run **one replica** per database volume — do not scale horizontally behind a load balancer without adding shared room state.
- Rough capacity: each active room ticks 20 Hz and broadcasts snapshots to ≤4 sockets; a room is lightweight (~1–3 ms/tick worst case with heavy enemy counts). `MAX_ROOMS=80`, `MAX_WS_TOTAL=300`, `MAX_WS_PER_IP=8` are conservative defaults for a small VPS; adjust via env for larger hosts.
- Request limits: JSON API bodies max 4 KB; WebSocket frames max 8 KB.
- Rate limits (per IP, in-memory token buckets): API burst 120 / 2 per s; login burst 20 / 0.25 per s; WS handshake burst 10 / 0.25 per s; per-socket messages burst 120 / 60 per s. Repeat offenders are disconnected.

### Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| “CD KEY REQUIRED OR INVALID” on register | New callsigns need an unused key. Generate one: `docker compose exec hullpunch node --disable-warning=ExperimentalWarning server/cli.js generate 1` (or `npm run keys -- generate 1`). |
| “WRONG CALLSIGN OR PASSPHRASE” | Passphrase mismatch, or you're registering an existing callsign without its passphrase. Existing marines don't need a CD key. |
| “LOCKED IN RAID” when equipping/buying/deploying | You have a deployment lock. Reconnect from the hub banner / DEPLOY tab, or wait ~20 s for an unstarted lobby to expire and release your gear. |
| “ROOM NOT FOUND” from a shared link | Room codes expire 20 s after creation if nobody enters, and are removed shortly after the raid ends. Host a fresh room. |
| Player dropped; screen says CONNECTION LOST | Click RECONNECT within 30 s (the server holds your marine in place, still vulnerable). After 30 s you are MIA. |
| Everything is dark | Offline sectors are genuinely unlit beyond your headlamp (`F`). Flip a breaker to power lights, or drop a Chem Flare. |
| 429 responses | Rate limited. Slow down; login is limited to ~15 attempts/min per IP (shared NATs can hit this). |
| Can't lock mouse / no movement | Click the canvas to re-lock the pointer; `Esc` releases it and pauses input. |
| Black screen / no WebGL | Enable hardware acceleration or WebGL in the browser; try a Chromium/Firefox-based desktop browser. |
| `node:sqlite` error locally | Use Node.js 22+; the Docker image already includes it. |
| Container starts then restarts under `read_only` | Ensure the `/data` volume is writable and not overridden to a read-only mount. |
| Clients behind proxy all share one rate-limit bucket | Set `TRUST_PROXY=1` so `X-Forwarded-For` is honored (only behind a proxy that overwrites it). |

---

## Security model

**Authentication**
- Callsign (3–16 chars, `A-Z a-z 0-9 _ -`, case-insensitive unique) + passphrase (4–128 chars), stored as `scrypt` (N=16384, r=8, p=1) with a 16-byte random salt. Callsign casing is preserved exactly as typed: the login screen no longer forces uppercase, and a successful login updates the displayed casing (hub, leaderboard, squad/nameplates, feeds) to what was typed, while lookups remain case-insensitive.
- Registration requires a single-use hashed CD key; redemption + account creation is one SQLite transaction.
- Sessions: 32-byte random token, only its SHA-256 hash is stored; delivered as an `HttpOnly; SameSite=Lax; Path=/` cookie (plus `Secure` on HTTPS), 30-day expiry. Generic error messages avoid revealing whether a callsign exists or whether a passphrase/key was wrong.
- Login/registration is rate limited per IP; scrypt makes offline guessing of a leaked DB expensive.

**Transport & browser hardening**
- Strict CSP on every response: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self' ws: wss:; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`.
- `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, restrictive `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, HSTS when HTTPS.
- All UI text is inserted via `textContent`/DOM APIs (no `innerHTML` with user data); no inline scripts or styles; all client code same-origin.
- Static file server: allowlisted roots and extensions (`.html .js .css .json .svg .txt`), decode-once path normalization, rejection of `..`, backslashes, NULs, hidden segments, and any resolved path escaping its root.
- API: JSON content type required, 4 KB body cap (declared `Content-Length` checked early; runaway streams destroyed after 64 KB), origin check against `Host`/`X-Forwarded-Host` (plus `ALLOWED_ORIGINS`), no CORS headers, `Cache-Control: no-store`.
- WebSocket upgrades: must be `/ws`, valid session cookie at upgrade, valid shape room code, same-origin check, per-IP handshake rate limit + concurrent connection caps, global cap, 8 KB frame limit, permessage-deflate disabled, 30 s ping/pong heartbeat reaping dead sockets.
- Per-socket message budget with strike-based disconnect for floods; binary frames rejected; JSON validated and bounded.

**Server authority (anti-cheat)**
- Clients send **only inputs**: sequence number, 7-bit key mask, yaw/pitch, plus explicit requests (take/open/use/equip/drop/slot/lamp). They never send positions, damage, loot rolls, credits or state transitions.
- The server simulates movement with the shared collision code (fixed 20 Hz steps, ≤4 queued inputs/tick, queue capped at 10), validates fire rate and ammo, performs hitscan against its own entity state, and drives all AI, spawns, doors, power, loot and timers.
- Interaction requires proximity (≤2.4 m), facing, correct power state, and cumulative hold time achieved across validated movement ticks; any movement/release resets progress.
- Loot pickup validates container open state, distance, free grid cells for the item's footprint and weight; grid moves (`/api/grid/move`, `bpmove`) are re-validated server-side against bounds and overlap; store/equip endpoints validate ownership, slot type, grid capacity, credits and deployment lock.
- **Deployment lock**: entering a raid moves the chosen item instances into `EQUIPPED`/`BACKPACK` with `raid_id` set inside a transaction; all hub mutations reject while locked, preventing multi-tab selling/duplication.
- **Atomic resolution**: one SQLite `BEGIN IMMEDIATE` transaction deletes *all* items with that `raid_id`, then re-inserts only extracted items (with their original UUIDs and the extractor as owner), updates stats/credits, marks the raid, and issues starter packs. Corpse-looted items transfer by UUID; nothing can be duplicated. Items that cannot fit in the locker grid (no free cells) are auto-sold at condition price.
- **Stale state recovery**: active raids from a crashed process are resolved as WIPED on boot; orphaned locks from expired lobbies are released when next observed.
- Account bans/kicks are intentionally not implemented; to remove a player, revoke unused keys and edit the SQLite DB directly while stopped.

---

## Architecture

### Project layout

```
server/
  server.js   HTTP server, static assets, hardened API, WebSocket upgrade + room manager, 20 Hz room loop
  rooms.js    Authoritative Room simulation: players, input steps, weapons, enemies, director, loot, timers, extraction
  db.js       node:sqlite schema + queries, auth (scrypt/sessions/CD keys), inventory, store, deployment, raid resolution
  cli.js      Admin CLI for CD keys (generate/list/revoke)
shared/       Pure ESM shared by server and browser (same files, no duplication)
  mapgen.js   Deterministic ship generator + progression validation + themed prop/container placement
  physics.js  Grid AABB collision, DDA wall raycast, hitscan cylinder tests, deterministic player step
  constants.js Gameplay constants (speeds, capacities, grid dimensions, hold times, enemy stats)
  items.js    Global item catalog (with w×h grid footprints), pricing, helper predicates
  grid.js     Tetris grid helpers: footprint/rotation, occupancy bitmap, canPlace, findSpot, repack
  rng.js      Seedable PRNG (mulberry32) + string hash
public/
  index.html, css/style.css
  js/main.js       SPA entry: boot, auth, catalog, deploy/reconnect routing
  js/hub.js        Base hub UI (loadout, locker, quartermaster, deploy lobby, rankings, system)
  js/grid.js       Drag & drop tetris grid widget (item icons, ghost preview, rotation) shared by hub and raid
  js/icons.js      Inline-SVG vector icon set for every catalog item
  js/game.js       In-raid client: WS handlers, prediction/reconciliation, HUD, minimap, panels, events
  js/render.js     Three.js scene: geometry, dynamic lights, instanced map props, enemies, tracers, viewmodel, interpolation
  js/textures.js   Procedural Canvas2D texture synthesis
  js/audio.js      Web Audio synthesized SFX
  js/net.js        Minimal WebSocket JSON transport
  vendor/three.module.js   Three.js r160 (MIT), vendored
test/run.js    Automated test suite (no browser needed)
Dockerfile, docker-compose.yaml, .env.example, .dockerignore, .gitignore
```

### Networking & simulation

- **Client prediction**: the client runs the shared `stepPlayerMovement` at fixed 1/20 s steps, keeps a buffer of unacknowledged inputs, and reconciles on each snapshot (`ack` seq): it resets to the server's authoritative position, discards acked inputs, replays unacked inputs, and smooths the rendered camera. Remote players, enemies and tracers are interpolated ~110 ms behind snapshot receipt time.
- **Snapshot payload** (`t:'s'`): tick number, server timestamp, sector power array, door-open array, terminals-disabled count, detonation ms remaining (`-1` if not armed), frenzy level, player tuples, enemy tuples, turret tuples. Events (shots, impacts, spawns, kills, bites, hacks, breaker/terminal/countdown, container open/take/new, flares, death, join/leave) are pushed immediately as `t:'ev'` messages.
- **Room lifecycle**: created on `/api/raid/deploy` (rows in `raid_sessions`); one `Room` per code in memory. 20 Hz loop ticks all active rooms. Room codes expire: unstarted lobbies after 20 s, finished rooms tombstoned for 30 s, all-disconnected rooms cleaned up after ~30–45 s.
- **Seeded determinism**: map layout, loot and alien vent placement derive from the raid seed. Enemy spawns use a director RNG; combat spread uses a simulation RNG (server-side only).

### Database schema

SQLite (`node:sqlite`, WAL mode, `foreign_keys=ON`, `busy_timeout=5000`), file at `$DATA_DIR/hullpunch.db`:

```sql
players(
  player_id TEXT PRIMARY KEY,           -- UUID
  auth_handle TEXT NOT NULL,            -- display callsign
  handle_lower TEXT NOT NULL UNIQUE,    -- case-insensitive uniqueness
  pass_hash TEXT NOT NULL DEFAULT '',   -- scrypt salt:hash
  credits INTEGER NOT NULL DEFAULT 150,
  locker_slots_max INTEGER NOT NULL DEFAULT 24,
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER, last_seen INTEGER,
  extractions INTEGER DEFAULT 0, deaths INTEGER DEFAULT 0,
  kills INTEGER DEFAULT 0, credits_earned INTEGER DEFAULT 0
);
sessions(
  token_hash TEXT PRIMARY KEY,          -- SHA-256 of cookie token
  player_id TEXT REFERENCES players, created_at INTEGER, expires_at INTEGER
);
cd_keys(
  key_hash TEXT PRIMARY KEY,            -- SHA-256 of canonical key
  key_hint TEXT NOT NULL,               -- last 4 chars for admin display
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL, used_at INTEGER, used_by TEXT
);
inventory_items(
  instance_id TEXT PRIMARY KEY,         -- UUID live item instance
  owner_player_id TEXT REFERENCES players,
  item_def_id TEXT NOT NULL,            -- catalog key
  location TEXT NOT NULL,               -- LOCKER | EQUIPPED | BACKPACK | IN_RAID_CORPSE (in-memory)
  slot TEXT NOT NULL DEFAULT '',        -- w1 | w2 | suit | armor for EQUIPPED
  raid_id TEXT,                         -- non-null while deployed in a raid
  durability REAL DEFAULT 100,
  ammo_count INTEGER DEFAULT 0,
  quantity INTEGER DEFAULT 1,
  acquired_at INTEGER NOT NULL,
  gx INTEGER, gy INTEGER,               -- grid cell position inside LOCKER or BACKPACK
  rot INTEGER NOT NULL DEFAULT 0        -- 0 | 1 (footprint rotated 90°)
);
raid_sessions(
  raid_id TEXT PRIMARY KEY,             -- UUID
  ship_seed TEXT NOT NULL, mode TEXT NOT NULL,
  status TEXT NOT NULL,                 -- ACTIVE | EXTRACTED | WIPED | CANCELLED
  friendly_fire INTEGER DEFAULT 1,
  created_at INTEGER NOT NULL, ended_at INTEGER
);
```

Indexes on `inventory_items(owner_player_id)`, `inventory_items(raid_id)`, `raid_sessions(status)`.

### HTTP API

All responses JSON unless noted. Authentication is the `hp_sid` cookie. POST requests require `Content-Type: application/json` and same-origin (or `ALLOWED_ORIGINS`). Errors return `{ "error": "CODE" }`.

| Method | Path | Auth | Body / Notes |
| --- | --- | --- | --- |
| GET | `/api/health` | no | `{ ok, rooms }` — used by healthcheck |
| GET | `/api/leaderboard` | no | top 20: handle, credits, extractions, deaths, kills, creditsEarned |
| GET | `/api/catalog` | no | static item catalog + backpack/locker constants |
| POST | `/api/login` | no | `{ handle, passphrase, cdkey? }` → sets session cookie; `cdkey` required only to create a new callsign. Errors: `BAD_HANDLE`, `BAD_PASSPHRASE`, `BAD_CREDENTIALS` (401), `BAD_CDKEY` (403). |
| POST | `/api/logout` | cookie | clears session |
| GET | `/api/active-raid` | cookie | `{ active, code, seed, mode }` for a live room holding your deployment |
| GET | `/api/me` | cookie | `{ profile, activeRoom }` — profile includes `locked`, player stats, locker, equipped `{w1,w2,suit}`, backpack, capacities |
| POST | `/api/equip` | cookie | `{ instanceId, dest }`, dest ∈ `locker | backpack | weapon1 | weapon2 | suit | armor` — auto-places into the first free grid cells / swaps the slot occupant out |
| POST | `/api/grid/move` | cookie | `{ instanceId, dest, gx, gy, rot }`, dest ∈ `locker | backpack` — exact cell placement, validated for bounds/overlap (`NO_SPACE`) and weight |
| POST | `/api/store/buy` | cookie | `{ itemId, qty }` → into locker; errors `NO_CREDITS`, `LOCKER_FULL`, `NOT_FOR_SALE` |
| POST | `/api/store/sell` | cookie | `{ instanceId }` (locker only) → `{ value, profile }` |
| POST | `/api/store/upgrade` | cookie | upgrades locker by +1 row (+8 cells) for 300 CR up to 8×9 cells |
| POST | `/api/raid/deploy` | cookie | `{ mode: 'solo'|'coop', roomCode?, friendlyFire? }` → `{ code, seed, mode, ws }`. With `roomCode` joins an existing room; otherwise creates a room and locks gear. Errors include `LOCKED_IN_RAID` (409, may include `roomCode` for reconnect), `ROOM_NOT_FOUND`, `ROOM_FULL`, `NO_WEAPON`, `BUSY`. |
| POST | `/api/room/info` | cookie | `{ roomCode }` → public room summary |

Unknown POST routes: 404; wrong method on a known route: 405; oversized body: 413; non-JSON POST: 415; missing session: 401.

### WebSocket protocol

Endpoint: `ws(s)://host/ws?room=CODE`. Must carry the session cookie and same-host `Origin`. On failure the upgrade is rejected with an HTTP error before any WebSocket frame (`401` no/invalid session, `403` origin, `404` bad/ended room, `429` rate/connection limit, `503` server capacity).

**Client → server** (`t` type, all validated and bounded):

| Message | Payload | Description |
| --- | --- | --- |
| `input` | `{ seq, keys, yaw, pitch }` | 20 Hz input. `keys` bitmask: `1 W, 2 S, 4 A, 8 D, 16 Shift, 32 Fire, 64 Use`. Sequence numbers acked in snapshots. |
| `take` | `{ cid, idx, iid?, gx?, gy?, rot? }` | Take item `idx` (or matching `iid` instance id) from opened container `cid`; optional dropped cell `gx,gy,rot` places it there when free, otherwise first-fit fallback |
| `open` | `{ cid }` | Request contents panel for an opened container near you |
| `use` | `{ idx }` | Use backpack consumable: med-gel heal, flare drop (ammo boxes are consumed automatically while firing; using one is a no-op) |
| `equip` | `{ idx, dest? }` | Move a backpack weapon / suit-utility / armor rig into its matching equipment slot; `dest` (`w1`/`w2`/`suit`/`armor`) targets a specific slot (drag-drop), otherwise active weapon slot / matching suit or armor slot |
| `unequip` | `{ slot, gx?, gy?, rot? }` | Move an equipped item (`w1`/`w2`/`suit`/`armor`) back into the backpack at the dropped cell (falls back to first free spot; enforces grid + weight) |
| `swapEquipped` | `{ a, b }` | Swap two compatible equipped slots (e.g. `w1` ↔ `w2`) |
| `drop` | `{ idx }` | Drop backpack item as a world cache at your position |
| `bpmove` | `{ id, gx, gy, rot }` | Rearrange a backpack item on the 5×4 grid (validated for bounds/overlap; invalid moves are ignored) |
| `slot` | `{ n: 0|1 }` | Select weapon slot |
| `lamp` | `{ on }` | Toggle headlamp |
| `pause` | `{ paused }` | Solo only: freeze/resume the authoritative room simulation. Ignored in co-op. While paused, inputs are dropped but inventory actions still apply; active countdown/enemy/hack/flare deadlines are extended by the paused duration on resume. |
| `ping` | `{ c }` | Replies `{ t:'pong', c }` |

**Server → client**:

| Message | Payload |
| --- | --- |
| `welcome` | `{ you, room, players, map, state, inv }` — full map (tiles, rooms, doors, breakers, terminals, containers, turrets, vents, moss, shuttle including interior room/hatch door/lever/spawn/yaw, reactor), initial power/doors/terminals/mission-started flag (`ms`)/countdown/enemies/flares/opened containers, and your inventory |
| `s` | 20 Hz snapshot: `{ k, now, pw[6], dr[6], tm, ms, cd, fr, p[][16], e[][7], tu[][3] }` (`dr` = 6 door states incl. shuttle hatch; `ms` = mission started). Player tuple: `[id,x,z,yaw,pitch,hp,armor,alive,flashOn,lampHacked,trackerHacked,activeSlot,ack,kills,connected,interactProgress]`. Enemy tuple: `[id,typeIdx,x,z,yaw,hp,maxHp]`. Turret tuple: `[online,hasAmmo,targetId]`. |
| `inv` | Sent when your inventory changes: weapons, suit, backpack (public item views), hp/armor/active, carryWeight, kills |
| `container` | `{ cid, ctype, items }` — contents of a container you opened |
| `toast` | `{ text, err }` — transient HUD message |
| `ev` | Event: `shot`, `impact`, `kill`, `spawn`, `bite`, `hurt`, `hack`, `breaker`, `vent_new`, `terminal`, `countdown`, `mission_start`, `container_open`, `container_new`, `container_take`, `flare`, `death`, `join`, `raid_end` |
| `end` | Raid summary: `{ cause, seed, results, yourResult, yourItems }` |
| `error` | `{ code }` before closing on join failure |

Snapshots are intentionally compact tuples; the client interpolates remote entities against local receipt time. Input processing is capped at 4 queued steps per tick; excessive messages count toward a per-socket flood strike budget.

---

## Testing

```bash
npm test     # automated suite, ~5-10 s, no browser needed
```

The suite covers:

- **mapgen**: determinism for identical seeds; 100 seeds pass structural and reachability validation, gate counts, prop counts, alien vents as wall-mounted props.
- **physics**: collision stopping at walls, DDA raycast hits, cylinder hitscan.
- **persistence**: CD key generation format/hashing/single-use/revocation/list; starter pack auto-equip; equip/unequip validations; store buy/sell/upgrade + condition pricing; deployment lock; NO_WEAPON guard; KIA wipe + starter reissue; corpse instance-ID transfer + locker overflow auto-sell.
- **room simulation** (in-process, deterministic): full solo loop — pull hatch lever to start mission/open shuttle hatch, search locker, steal loot, open 4 breakers, verify gates/doors/new wall vent, disable 4 terminals, arm countdown, return to lever, extract, verify DB locker/instance/extraction stats; co-op corpse looting with ownership transfer; timer expiry; all-dead wipe; friendly fire damage + ammo consumption.
- **live server** (spawned on a random port with a temp DB): security headers/CSP; traversal/dotfile/extension blocking; wrong content type/oversized body/bad origin/bad handle; CD key CLI generate/list/revoke; CD-key gating and passphrase hijack protection; session cookie + profile + deploy lock + store lock; WebSocket rejection (no cookie / bad room / bad origin); live movement over WS, binary-frame resilience, same-account socket takeover; co-op host-lobby → guest-join → both visible in snapshots; health endpoint + malformed JSON resilience.

Browser UI and rendering were verified manually with Playwright (Chromium + SwiftShader): login/registration with CD keys, hub store/loadout/locker, solo deploy, pointer-lock overlay, walking to the Cargo breaker via scripted input, hold-to-interact progress, sector power-on visuals, locker loot panel, item pickup, backpack panel, and multiplayer message flow — with zero page errors or CSP violations.

---

## Known limitations & ideas

- Single-process server: rooms live in memory; horizontal scaling would require a shared room/state store.
- Handle-only identity: no email recovery, no account deletion UI, no admin web panel (CLI + SQLite only); moderation is manual.
- A deployment lock on a crashed raid is resolved as a hardcore wipe (asynchronous loot/state wasn't journaled mid-raid).
- No mobile/touch controls; desktop browsers with keyboard, mouse and WebGL are required.
- No voice/text chat; squad coordination relies on the shareable room link and HUD/minimap.
- Gore is stylized (blood particle bursts, gib chunks and persistent floor decals); there is no dismemberment or persistent ragdoll system.
- Screenshot/spectator mode, replay, private lobbies with passwords, keycard-locked armories, force-fences, and scientist NPCs from the original design doc are not implemented (armories use a timed hack + sector power instead of keycards).
- WebTransport/Colyseus/Nakama alternatives mentioned in the design doc were intentionally replaced by a dependency-light Node + `ws` server so the whole game runs from one process with zero native modules.

---

[← Back to README](README.md)
