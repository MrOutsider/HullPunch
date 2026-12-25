# HULL PUNCH

![HULL PUNCH key art — Breach. Loot. Overload. Escape.](media/banner.jpg)

<p align="center">
  <a href="https://mroutsider.github.io/HullPunch/#media"><kbd><b>▶ VISIT THE WEBSITE — HULL PUNCH</b></kbd></a>
</p>

**Browser-based 1–4 player co-op extraction horror FPS.** Dock a white-hulled **Breach Shuttle** into an infested derelict, pull the hatch lever, restore power sector by sector, strip the ship of everything that isn't bolted down, overload the reactor core and outrun a 90-second self-destruct.

No install, no build step, no runtime CDNs. Three.js is vendored locally and every texture, light state and sound effect is synthesized in code (WebGL, Canvas2D, Web Audio) — there are no raster assets.

**[Quick start](#quick-start)** · **[How a raid plays](#how-a-raid-plays)** · **[Field captures](#field-captures)** · **[Technical reference](TECHNICAL.md)**

---

## Highlights

- **1–4 player drop-in co-op** — host a room, share a code/link, and up to four breachers load into the same seeded ship. Friendly fire is a per-room host setting; co-op keeps simulating while you're down.
- **Seeded roguelike derelicts** — deterministic 33×33 ship layouts with power routing, bulkhead gates, wall vents, loot containers and armories. No two breaches are the same.
- **Hardcore permadeath economy** — whatever you carry stays on your corpse. Extract to keep your haul, sell it at the Quartermaster, upgrade your locker — or lose everything to a wipe.
- **Hold-to-interact survival horror** — 3-second breakers, 2.5-second cooling terminals, 1.2-second lockers and a 90-second self-destruct countdown keep the pressure on.
- **Tetris backpack & locker** — a 5×4 grid backpack and an expandable 8-wide locker; weapons, armor rigs and consumables take up the space they look like.
- **Zero-raster art pipeline** — procedural PBR textures, dynamic lights, synthesized audio and inline-SVG icons generated in code.
- **Batteries-included browser client** — vanilla ES modules + vendored Three.js; no bundler, no framework, no CDN dependencies.
- **Self-hosted and invite-only** — accounts require host-issued CD keys; state lives in a local SQLite file; ships with a Docker Compose setup.

## Field captures

Captured during a live four-breacher co-op raid.

| Hatch open — insertion | Reactor core reveal |
| --- | --- |
| ![Four breachers in the white breach shuttle with the hatch open](media/still-breach.jpg) | ![The reactor core chamber lit blue with breachers advancing](media/still-reactor.jpg) |
| **Specimen contact** | **Cooling terminal** |
| ![A Ripmaw silhouette in a lit doorway with the player's crosshair on it](media/still-ripmaw.jpg) | ![A cooling terminal console inside the reactor core](media/still-terminal.jpg) |

More stills, the key art and the two live interactive specimen viewers are on the [static showcase page](index.html).

## How a raid plays

1. **Dock** — host a co-op room or launch solo. The ship sleeps until the first breacher connects; unstarted lobbies expire after 20 seconds and return your gear.
2. **Breach** — pull the shuttle hatch lever to start the mission and open the sealed bulkhead into the derelict.
3. **Power** — hold `R` at junction breakers to bring sectors online, unlock bulkheads toward Command, and wake up lights, lockers, armories and sentry turrets — while the director opens new vents behind you.
4. **Overload** — disable all four Reactor Core cooling terminals to arm the 90-second self-destruct, survive the frenzy, and get the squad back to the shuttle lever to extract.

## Controls

| Input | Action |
| --- | --- |
| `W` `A` `S` `D` | Move |
| `Shift` | Sprint (forward only; heavier backpacks slow you down) |
| Mouse | Look (click **DEPLOY INTO HULL** to lock the pointer) |
| `LMB` / `RMB` | Fire / hold to aim down sights |
| `R` (hold) | Interact — hatch lever, breakers, cooling terminals, lockers, armories, loot |
| `1` / `2` | Switch weapon slot |
| `F` / `G` | Toggle headlamp / use Med-Gel |
| `Tab` | Backpack / loot panel (releases pointer) |
| `Esc` | Pause / release pointer (solo freezes the simulation; co-op keeps running) |

All bindings except `Esc`, mouse look, fire and ADS are rebindable from the options menu. Full details are in the [controls reference](TECHNICAL.md#controls).

## Quick start

Requires **Node.js 22+** (the server uses the built-in `node:sqlite` module; the only npm dependency is `ws` — no database server, no native modules, no compile step).

### Docker Compose (recommended for hosting)

```bash
cp .env.example .env          # optional: port, bind address, proxy settings
docker compose up -d --build

# Accounts are invite-only — mint CD keys before anyone can register:
docker compose exec hullpunch node --disable-warning=ExperimentalWarning server/cli.js generate 5
```

Open <http://localhost:8080>. State (accounts, stash, roster, keys) lives in the `hullpunch_data` named volume mounted at `/data`.

### Local development (no Docker)

```bash
npm install
npm run keys -- generate 3    # mint invite CD keys
npm start                     # http://localhost:8080
npm test                      # automated test suite, no browser needed
```

To reset local data, delete the `data/` directory.

> **Invite-only:** new callsigns need an unused CD key; existing accounts sign in with callsign + passphrase. See [CD keys](TECHNICAL.md#cd-keys-invite-codes) for the CLI and redemption rules.

## Landing page (GitHub Pages)

The repo root [`index.html`](index.html) + `media/` is a static showcase site — hero banner, field captures, key art, and two interactive WebGL specimen viewers inlined directly in the page (no iframes, no `models/` dependency at runtime). Every path is relative, so it works unchanged from a GitHub Pages project URL such as `https://<user>.github.io/<repo>/`.

1. Push the repository to GitHub.
2. Open **Settings → Pages** and deploy from the `main`/`master` branch, folder `/ (root)` (`.nojekyll` is included).
3. For rich link previews, set `og:image` in `index.html` to the absolute published URL.

The game itself needs a Node.js WebSocket server and is not hosted on Pages. See [Landing page & GitHub Pages](TECHNICAL.md#landing-page--github-pages) for details.

## Architecture at a glance

| Layer | Stack |
| --- | --- |
| Client | Vanilla ES modules, vendored Three.js r160 (WebGL), Canvas2D procedural textures, Web Audio synthesis |
| Server | Node.js 22+, `ws`; a single process serving HTTP, WebSocket and static files with an authoritative 20 Hz room simulation |
| Data | Built-in `node:sqlite` — accounts, sessions, inventory, raids, locker, leaderboard |
| Shared code | Pure ESM modules used unchanged by both server and browser (`shared/`) |
| Deployment | `Dockerfile` + `docker-compose.yaml` with a `/data` volume |

```
server/    HTTP + WebSocket server, authoritative rooms, SQLite layer, admin CLI
shared/    Map generator, grid/physics, item catalog, constants, seeded RNG
public/    Game client (vanilla JS + Three.js), hub, HUD, synthesis, styles
models/    Source HTML viewers for the two interactive specimens (inlined into index.html)
media/     Landing page art and field captures
test/      Automated Node test suite
```

Full details: [Architecture](TECHNICAL.md#architecture) · [Operating the server](TECHNICAL.md#operating-the-server) · [Security model](TECHNICAL.md#security-model)

## Technical reference

Everything technical lives in **[TECHNICAL.md](TECHNICAL.md)**:

- [CD keys (invite codes)](TECHNICAL.md#cd-keys-invite-codes)
- [How a raid plays](TECHNICAL.md#how-a-raid-plays)
- [Controls](TECHNICAL.md#controls)
- [Game mechanics reference](TECHNICAL.md#game-mechanics-reference)
- [Visuals & audio](TECHNICAL.md#visuals--audio)
- [Operating the server](TECHNICAL.md#operating-the-server) — environment variables, admin CLI, reverse proxy & TLS, backups, troubleshooting
- [Landing page & GitHub Pages](TECHNICAL.md#landing-page--github-pages)
- [Security model](TECHNICAL.md#security-model)
- [Architecture](TECHNICAL.md#architecture) — project layout, database schema, HTTP API, WebSocket protocol
- [Testing](TECHNICAL.md#testing)
- [Known limitations & ideas](TECHNICAL.md#known-limitations--ideas)

---

<sub>HULL PUNCH — browser co-op extraction horror FPS. Three.js vendored locally; every texture, light state and sound is generated in code.</sub>
