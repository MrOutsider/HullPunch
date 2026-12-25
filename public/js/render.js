// Three.js renderer for Hull Punch — overhauled high-detail pass:
// PBR procedural textures, instanced set dressing, hierarchical animated
// models, dynamic shadows, HDR bloom + post-processing, VFX pools and a
// separate lit viewmodel scene.
import * as THREE from '../vendor/three.module.js';
import { TILE, WALL_H, EYE_HEIGHT, SECTOR_DEFS, ENEMY_KEYS } from '/shared/constants.js';
import { cellToWorld } from '/shared/mapgen.js';
import { RNG } from '/shared/rng.js';
import { buildTextures } from './textures.js';
import { ModelKit } from './models.js';

const FACE_ROT = { N: 0, S: Math.PI, E: -Math.PI / 2, W: Math.PI / 2 };
const WALL_DIR_VEC = { N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0] };
const WEAPON_KIND = {
  pulse_sidearm: 'sidearm', light_carbine: 'carbine',
  scatter_blaster: 'scatter', rail_rifle: 'rail',
};

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();

const COLORS = {
  off: { wall: 0x596474, floor: 0x566171, ceil: 0x49535f, trim: 0x39414c, strip: 0x121822 },
  on: { wall: 0xd0d8e2, floor: 0xcbd3df, ceil: 0xb2bac7, trim: 0x9ba5b3, strip: 0xffedb8 },
  over: { wall: 0xffab97, floor: 0xe89282, ceil: 0xbe6b5f, trim: 0xdd9c8e, strip: 0xff3c2c },
  playerColors: [0x5fa8ff, 0xffb45f, 0x7dff9a, 0xff6fa8],
};

function angleDiff(to, from) {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function lerp(a, b, t) { return a + (b - a) * t; }

function sampleBuf(samples, t) {
  if (!samples || !samples.length) return null;
  if (t <= samples[0].t) return samples[0];
  const last = samples[samples.length - 1];
  if (t >= last.t) return last;
  for (let i = samples.length - 1; i >= 0; i--) {
    if (samples[i].t <= t) {
      if (i === samples.length - 1) return samples[i];
      const a = samples[i], b = samples[i + 1];
      const f = Math.min(1, Math.max(0, (t - a.t) / Math.max(1, b.t - a.t)));
      return {
        ...a,
        x: a.x + (b.x - a.x) * f,
        z: a.z + (b.z - a.z) * f,
        yaw: a.yaw + angleDiff(b.yaw, a.yaw) * f,
        y: (a.y || 0) + ((b.y || 0) - (a.y || 0)) * f,
        act: (a.act || 0) + ((b.act || 0) - (a.act || 0)) * f,
      };
    }
  }
  return samples[0];
}

function makeStateColors() {
  const mk = (hex) => new THREE.Color(hex);
  const out = {};
  for (const k of ['off', 'on', 'over']) {
    out[k] = {
      wall: mk(COLORS[k].wall), floor: mk(COLORS[k].floor), ceil: mk(COLORS[k].ceil),
      trim: mk(COLORS[k].trim), strip: mk(COLORS[k].strip),
    };
  }
  // HDR emissive strip targets (feed bloom pass).
  out.on.strip.multiplyScalar(2.8);
  out.over.strip.multiplyScalar(3.4);
  out.off.strip.multiplyScalar(0.8);
  return out;
}

const POST_VERT = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const BRIGHT_FRAG = `
precision highp float;
uniform sampler2D tScene;
uniform float uThreshold;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tScene, vUv).rgb;
  float l = max(c.r, max(c.g, c.b));
  float k = smoothstep(uThreshold, uThreshold + 0.8, l);
  gl_FragColor = vec4(c * k, 1.0);
}`;

const BLUR_FRAG = `
precision highp float;
uniform sampler2D tInput;
uniform vec2 uDir;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tInput, vUv).rgb * 0.227027;
  c += (texture2D(tInput, vUv + uDir * 1.3846).rgb + texture2D(tInput, vUv - uDir * 1.3846).rgb) * 0.316216;
  c += (texture2D(tInput, vUv + uDir * 3.2308).rgb + texture2D(tInput, vUv - uDir * 3.2308).rgb) * 0.070270;
  gl_FragColor = vec4(c, 1.0);
}`;

const COMPOSITE_FRAG = `
precision highp float;
uniform sampler2D tScene;
uniform sampler2D tBloom;
uniform vec2 uRes;
uniform float uTime;
uniform float uBloom;
uniform float uExposure;
uniform float uVignette;
uniform float uGrain;
uniform float uChroma;
varying vec2 vUv;
vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
float hash(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453123);
}
void main() {
  vec2 uv = vUv;
  vec2 c = uv - 0.5;
  float r2 = dot(c, c);
  vec2 off = c * r2 * uChroma;
  vec3 col;
  col.r = texture2D(tScene, uv + off).r;
  col.g = texture2D(tScene, uv).g;
  col.b = texture2D(tScene, uv - off).b;
  vec3 bloom = texture2D(tBloom, uv).rgb;
  col += bloom * uBloom;
  col *= uExposure;
  col = aces(col);
  float vig = smoothstep(0.14, 1.02, r2 * 2.1);
  col *= 1.0 - uVignette * vig;
  col = pow(max(col, vec3(0.0)), vec3(1.0 / 2.2));
  float g = hash(uv * uRes + vec2(uTime * 13.7, uTime * 29.1)) - 0.5;
  col += g * uGrain;
  gl_FragColor = vec4(col, 1.0);
}`;

const BEAM_VERT = `
varying float vT;
void main() {
  vT = clamp(-position.z / 16.0, 0.0, 1.0);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const BEAM_FRAG = `
precision highp float;
uniform vec3 uColor;
uniform float uOpacity;
varying float vT;
void main() {
  float fade = smoothstep(0.02, 0.16, vT) * pow(max(0.0, 1.0 - vT), 1.5);
  gl_FragColor = vec4(uColor * uOpacity * fade, 1.0);
}`;

export class Renderer {
  constructor(canvas, map, opts = {}) {
    this.canvas = canvas;
    this.map = map;
    this.opts = {
      photosensitivity: false,
      pixelScale: 1.0,
      banding: false,
      ...opts,
    };
    this.selfId = null;
    this.nowLocal = performance.now();
    this.overload = false;
    this.pow = [true, false, false, false, false, false];
    this.lastTime = 0;
    this.shake = 0;
    this.adsAmt = 0;
    this.recoil = 0;
    this.bobPhase = 0;
    this.vmBob = 0;
    this.vmSwayX = 0; this.vmSwayY = 0;
    this.vmSprint = 0;
    this.lastYaw = 0; this.lastPitch = 0;
    this.muzzleTime = 0; this.muzzlePeak = 0;

    // Renderer first so textures can query anisotropy / capabilities.
    this.renderer = new THREE.WebGLRenderer({
      canvas, antialias: false, powerPreference: 'high-performance', stencil: false,
    });
    this.renderer.setPixelRatio(1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setClearColor(0x02030a, 1);

    this.tex = buildTextures(this.renderer);
    this.kit = new ModelKit(this.tex);
    this.M = this.kit.mats;
    this.stateColors = makeStateColors();
    // floor grate geometry with tiled UVs (used during level build)
    const gg = new THREE.PlaneGeometry(TILE * 0.92, TILE * 0.92);
    const ggUv = gg.attributes.uv;
    for (let i = 0; i < ggUv.count; i++) ggUv.setXY(i, ggUv.getX(i) * 3, ggUv.getY(i) * 3);
    this.grateFloorGeo = gg;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x04060a);
    this.scene.fog = new THREE.FogExp2(0x060a10, 0.03);
    this.camera = new THREE.PerspectiveCamera(76, 1, 0.05, 180);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);
    this.buildEnvironment();
    this.buildSectorMaterials();
    this.sectorOfCell = this.computeSectorMap();

    // Entity / VFX state (some build steps push into these)
    this.enemies = new Map();
    this.remotePlayers = new Map();
    this.playersMeta = new Map();
    this.openedContainers = new Set();
    this.disabledTerminals = new Set();
    this.flares = [];
    this.mossClusters = [];
    this.dynamicContainers = new Map();
    this.tracers = [];
    this.particles = [];
    this.gibs = [];
    this.casings = [];
    this.bloodDecals = [];
    this.bloodDecalIdx = 0;

    this.buildLevelGeometry();
    this.buildLights();
    this.buildDoors();
    this.buildProps();
    this.buildMapProps();
    this.buildReactor();
    this.buildShuttle();
    this.buildMoss();

    // Flashlight
    this.flash = new THREE.SpotLight(0xfff1d8, 0, 44, 0.60, 0.55, 0.75);
    this.flash.castShadow = true;
    this.flash.shadow.mapSize.set(1024, 1024);
    this.flash.shadow.camera.near = 0.25;
    this.flash.shadow.camera.far = 42;
    this.flash.shadow.bias = -0.0012;
    this.flash.shadow.normalBias = 0.02;
    this.scene.add(this.flash);
    this.scene.add(this.flash.target);
    this.flashOn = true;
    this.lampHacked = false;

    // Muzzle flash light (world)
    this.muzzleLight = new THREE.PointLight(0xffc074, 0, 12, 2);
    this.scene.add(this.muzzleLight);
    this.worldMuzzleFlash = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this.tex.muzzle, transparent: true, opacity: 0, depthTest: false, depthWrite: false,
      blending: THREE.AdditiveBlending,
    }));
    this.worldMuzzleFlash.material.color.setHex(0xffd28a).multiplyScalar(2.4);
    this.worldMuzzleFlash.scale.setScalar(0.30);
    this.worldMuzzleFlash.visible = false;
    this.worldMuzzleFlash.renderOrder = 15;
    this.scene.add(this.worldMuzzleFlash);

    this.buildAtmosphere();
    this.buildViewmodelScene();
    this.buildPools();
    this.buildPost();
    this.updateSize();
  }

  // ---------------- setup helpers ----------------
  buildEnvironment() {
    const envTex = new THREE.CanvasTexture(this.tex.envCanvas);
    envTex.mapping = THREE.EquirectangularReflectionMapping;
    envTex.colorSpace = THREE.SRGBColorSpace;
    envTex.needsUpdate = true;
    this.scene.environment = envTex;
    this.envTex = envTex;
  }

  computeSectorMap() {
    const m = this.map;
    const out = new Int8Array(m.w * m.h);
    for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) {
      const idx = y * m.w + x;
      if (m.tiles[idx] !== 1) continue;
      let best = 1e9, sec = 0;
      for (const r of m.rooms) {
        const d = Math.abs(r.cx - x) + Math.abs(r.cy - y);
        if (d < best) { best = d; sec = r.sector; }
      }
      out[idx] = sec;
    }
    return out;
  }

  buildSectorMaterials() {
    this.sectorMats = [];
    const mkPbr = (set, color, metal = 0.58, ns = 1.05) => new THREE.MeshStandardMaterial({
      map: set.map, normalMap: set.normalMap, roughnessMap: set.roughnessMap,
      roughness: 1, metalness: metal, color, envMapIntensity: 0.5,
      normalScale: new THREE.Vector2(ns, ns), side: THREE.DoubleSide,
    });
    for (let s = 0; s < SECTOR_DEFS.length; s++) {
      this.sectorMats.push({
        wall: mkPbr(this.tex.wall, COLORS.off.wall, 0.34, 0.9),
        floor: mkPbr(this.tex.floor, COLORS.off.floor, 0.5, 1.0),
        ceil: mkPbr(this.tex.ceiling, COLORS.off.ceil, 0.28, 0.85),
        trim: mkPbr(this.tex.gunmetal, COLORS.off.trim, 0.58, 0.85),
        strip: new THREE.MeshBasicMaterial({ color: 0x121822 }),
        halo: new THREE.MeshBasicMaterial({
          map: this.tex.glow, transparent: true, opacity: 0.5,
          blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
          color: 0x121822,
        }),
      });
    }
  }

  addQuad(pos, uvs, a, b, c, d, ua, ub, uc, ud) {
    pos.push(...a, ...b, ...c, ...a, ...c, ...d);
    uvs.push(...ua, ...ub, ...uc, ...ua, ...uc, ...ud);
  }

  // ---------------- level geometry + set dressing ----------------
  buildLevelGeometry() {
    const m = this.map, T = m.tile;
    const perSector = SECTOR_DEFS.map(() => ({
      floor: { pos: [], uv: [] }, ceil: { pos: [], uv: [] },
      wall: { pos: [], uv: [] }, trim: { pos: [], uv: [] },
    }));
    const isFloor = (x, y) => x >= 0 && y >= 0 && x < m.w && y < m.h && m.tiles[y * m.w + x] === 1;
    const rr = m.reactor;
    const isReactorPillar = (x, y) => !!rr && x >= rr.x && x < rr.x + 2 && y >= rr.y && y < rr.y + 2;
    const roomOf = new Int16Array(m.w * m.h).fill(-1);
    const shuttleRoomObj = m.rooms.find((r) => r.kind === 'shuttle');
    const shuttleRoomId = shuttleRoomObj ? shuttleRoomObj.id : -1;
    for (const r of m.rooms) {
      for (let yy = r.y; yy < r.y + r.h; yy++) for (let xx = r.x; xx < r.x + r.w; xx++) {
        if (xx >= 0 && yy >= 0 && xx < m.w && yy < m.h) roomOf[yy * m.w + xx] = r.id;
      }
    }
    this.roomOf = roomOf;
    const rng = new RNG((m.seed || 'hp-level') + ':decor');

    const inst = new Map();
    const pushInst = (key, geo, mat, pos, rot = [0, 0, 0], scale = [1, 1, 1], cast = true, receive = true) => {
      let e = inst.get(key);
      if (!e) { e = { geo, mat, list: [], cast, receive }; inst.set(key, e); }
      const mat4 = new THREE.Matrix4();
      mat4.compose(
        new THREE.Vector3(pos[0], pos[1], pos[2]),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2])),
        new THREE.Vector3(scale[0], scale[1], scale[2])
      );
      e.list.push(mat4);
    };
    const unitBox = this.kit.box(1, 1, 1);
    const pipeGeo = this.kit.cyl(0.075, 0.075, 1, 8);
    const conduitGeo = this.kit.cyl(0.045, 0.045, 1, 7);
    const bracketMat = this.M.steelDark;
    const collectFace = (s, dir, x0, x1, z0, z1) => {
      let nx = 0, nz = 0, axis = 'x';
      let cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
      if (dir === 'N') { nz = 1; cz = z0; axis = 'x'; }
      else if (dir === 'S') { nz = -1; cz = z1; axis = 'x'; }
      else if (dir === 'W') { nx = 1; cx = x0; axis = 'z'; }
      else { nx = -1; cx = x1; axis = 'z'; }
      const len = axis === 'x' ? (x1 - x0) : (z1 - z0);
      const rotAlong = axis === 'x' ? [0, 0, Math.PI / 2] : [Math.PI / 2, 0, 0];
      // pipework near ceiling
      if (rng.chance(0.74)) {
        const off = 0.10 + rng.next() * 0.04;
        const y = 2.62 + rng.float(-0.05, 0.05);
        pushInst('wallPipe', pipeGeo, this.M.gunmetal,
          [cx + nx * off, y, cz + nz * off], rotAlong, [1, len - 0.28, 1], true, true);
        // bracket
        pushInst('wallBracket', unitBox, bracketMat,
          [cx + nx * 0.075, y, cz + nz * 0.075],
          [0, 0, 0],
          axis === 'x' ? [0.20, 0.42, 0.26] : [0.26, 0.42, 0.20], true, true);
        if (rng.chance(0.4)) {
          pushInst('wallConduit', conduitGeo, this.M.steelDark,
            [cx + nx * 0.17, y - 0.24, cz + nz * 0.17], rotAlong, [1, len - 0.4, 1], true, true);
        }
      }
      // vertical structural rib
      if (rng.chance(0.5)) {
        pushInst('wallRib', unitBox, this.M.gunmetal,
          [cx + nx * 0.065, WALL_H / 2, cz + nz * 0.065],
          [0, 0, 0],
          axis === 'x' ? [0.18, WALL_H, 0.13] : [0.13, WALL_H, 0.18], true, true);
        pushInst('wallRibBand', unitBox, this.M.hazard,
          [cx + nx * 0.14, 0.45, cz + nz * 0.14],
          [0, 0, 0],
          axis === 'x' ? [0.20, 0.16, 0.045] : [0.045, 0.16, 0.20], false, true);
      }
      // vent grille
      if (rng.chance(0.17)) {
        pushInst('wallVentFrame', unitBox, this.M.steelDark,
          [cx + nx * 0.045, 1.94, cz + nz * 0.045],
          [0, 0, 0],
          axis === 'x' ? [1.02, 0.66, 0.055] : [0.055, 0.66, 1.02], false, true);
        pushInst('wallVent', unitBox, this.M.grate,
          [cx + nx * 0.075, 1.94, cz + nz * 0.075],
          [0, 0, 0],
          axis === 'x' ? [0.90, 0.54, 0.035] : [0.035, 0.54, 0.90], false, true);
      }
      // accent / signage panel
      if (rng.chance(0.13)) {
        const mat = rng.chance(0.4) ? this.M.hazard : this.M.accent;
        pushInst('wallSign', unitBox, mat,
          [cx + nx * 0.055, 1.40, cz + nz * 0.055],
          [0, 0, 0],
          axis === 'x' ? [0.72, 0.36, 0.035] : [0.035, 0.36, 0.72], false, true);
        pushInst('wallSignLight', unitBox, this.M.glowGreen,
          [cx + nx * 0.085, 1.52, cz + nz * 0.085],
          [0, 0, 0],
          axis === 'x' ? [0.09, 0.045, 0.02] : [0.02, 0.045, 0.09], false, false);
      }
    };

    for (let y = 0; y < m.h; y++) {
      for (let x = 0; x < m.w; x++) {
        if (!isFloor(x, y)) continue;
        const s = this.sectorOfCell[y * m.w + x];
        const inShuttleRoom = shuttleRoomId >= 0 && roomOf[y * m.w + x] === shuttleRoomId;
        const g = perSector[s];
        const x0 = x * T, x1 = x0 + T, z0 = y * T, z1 = z0 + T;
        // floor
        this.addQuad(g.floor.pos, g.floor.uv,
          [x0, 0, z0], [x0, 0, z1], [x1, 0, z1], [x1, 0, z0],
          [x0 / T, z0 / T], [x0 / T, z1 / T], [x1 / T, z1 / T], [x1 / T, z0 / T]);
        // ceiling
        this.addQuad(g.ceil.pos, g.ceil.uv,
          [x0, WALL_H, z0], [x1, WALL_H, z0], [x1, WALL_H, z1], [x0, WALL_H, z1],
          [x0 / T, z0 / T], [x1 / T, z0 / T], [x1 / T, z1 / T], [x0 / T, z1 / T]);
        const tr = 0.26;
        if (!isFloor(x, y - 1) && !isReactorPillar(x, y - 1)) {
          const z = z0, zt = z0 + 0.045;
          this.addQuad(g.wall.pos, g.wall.uv,
            [x0, 0, z], [x1, 0, z], [x1, WALL_H, z], [x0, WALL_H, z],
            [x0 / T, 0], [x1 / T, 0], [x1 / T, WALL_H / T], [x0 / T, WALL_H / T]);
          this.addQuad(g.trim.pos, g.trim.uv,
            [x0, 0, zt], [x1, 0, zt], [x1, tr, zt], [x0, tr, zt],
            [x0 / T, 0], [x1 / T, 0], [x1 / T, tr / T], [x0 / T, tr / T]);
          this.addQuad(g.trim.pos, g.trim.uv,
            [x0, WALL_H - tr, zt], [x1, WALL_H - tr, zt], [x1, WALL_H, zt], [x0, WALL_H, zt],
            [x0 / T, 0], [x1 / T, 0], [x1 / T, tr / T], [x0 / T, tr / T]);
          if (!inShuttleRoom) collectFace(s, 'N', x0, x1, z0, z1);
        }
        if (!isFloor(x, y + 1) && !isReactorPillar(x, y + 1)) {
          const z = z1, zt = z1 - 0.045;
          this.addQuad(g.wall.pos, g.wall.uv,
            [x1, 0, z], [x0, 0, z], [x0, WALL_H, z], [x1, WALL_H, z],
            [x1 / T, 0], [x0 / T, 0], [x0 / T, WALL_H / T], [x1 / T, WALL_H / T]);
          this.addQuad(g.trim.pos, g.trim.uv,
            [x1, 0, zt], [x0, 0, zt], [x0, tr, zt], [x1, tr, zt],
            [x1 / T, 0], [x0 / T, 0], [x0 / T, tr / T], [x1 / T, tr / T]);
          this.addQuad(g.trim.pos, g.trim.uv,
            [x1, WALL_H - tr, zt], [x0, WALL_H - tr, zt], [x0, WALL_H, zt], [x1, WALL_H, zt],
            [x1 / T, 0], [x0 / T, 0], [x0 / T, tr / T], [x1 / T, tr / T]);
          if (!inShuttleRoom) collectFace(s, 'S', x0, x1, z0, z1);
        }
        if (!isFloor(x - 1, y) && !isReactorPillar(x - 1, y)) {
          const xx = x0, xt = x0 + 0.045;
          this.addQuad(g.wall.pos, g.wall.uv,
            [xx, 0, z1], [xx, 0, z0], [xx, WALL_H, z0], [xx, WALL_H, z1],
            [z1 / T, 0], [z0 / T, 0], [z0 / T, WALL_H / T], [z1 / T, WALL_H / T]);
          this.addQuad(g.trim.pos, g.trim.uv,
            [xt, 0, z1], [xt, 0, z0], [xt, tr, z0], [xt, tr, z1],
            [z1 / T, 0], [z0 / T, 0], [z0 / T, tr / T], [z1 / T, tr / T]);
          this.addQuad(g.trim.pos, g.trim.uv,
            [xt, WALL_H - tr, z1], [xt, WALL_H - tr, z0], [xt, WALL_H, z0], [xt, WALL_H, z1],
            [z1 / T, 0], [z0 / T, 0], [z0 / T, tr / T], [z1 / T, tr / T]);
          if (!inShuttleRoom) collectFace(s, 'W', x0, x1, z0, z1);
        }
        if (!isFloor(x + 1, y) && !isReactorPillar(x + 1, y)) {
          const xx = x1, xt = x1 - 0.045;
          this.addQuad(g.wall.pos, g.wall.uv,
            [xx, 0, z0], [xx, 0, z1], [xx, WALL_H, z1], [xx, WALL_H, z0],
            [z0 / T, 0], [z1 / T, 0], [z1 / T, WALL_H / T], [z0 / T, WALL_H / T]);
          this.addQuad(g.trim.pos, g.trim.uv,
            [xt, 0, z0], [xt, 0, z1], [xt, tr, z1], [xt, tr, z0],
            [z0 / T, 0], [z1 / T, 0], [z1 / T, tr / T], [z0 / T, tr / T]);
          this.addQuad(g.trim.pos, g.trim.uv,
            [xt, WALL_H - tr, z0], [xt, WALL_H - tr, z1], [xt, WALL_H, z1], [xt, WALL_H, z0],
            [z0 / T, 0], [z1 / T, 0], [z1 / T, tr / T], [z0 / T, tr / T]);
          if (!inShuttleRoom) collectFace(s, 'E', x0, x1, z0, z1);
        }
      }
    }

    // Ceiling slab over the reactor pillar footprint (cells are non-floor).
    if (rr) {
      for (let yy = rr.y; yy < rr.y + 2; yy++) for (let xx = rr.x; xx < rr.x + 2; xx++) {
        const x0 = xx * T, x1 = x0 + T, z0 = yy * T, z1 = z0 + T;
        const g = perSector[5];
        this.addQuad(g.ceil.pos, g.ceil.uv,
          [x0, WALL_H, z0], [x1, WALL_H, z0], [x1, WALL_H, z1], [x0, WALL_H, z1],
          [x0 / T, z0 / T], [x1 / T, z0 / T], [x1 / T, z1 / T], [x0 / T, z1 / T]);
      }
    }

    // Per-sector architectural meshes.
    for (let s = 0; s < SECTOR_DEFS.length; s++) {
      const g = perSector[s], mats = this.sectorMats[s];
      for (const [key, mat, cast] of [
        ['floor', mats.floor, false], ['ceil', mats.ceil, false],
        ['wall', mats.wall, true], ['trim', mats.trim, true],
      ]) {
        const arr = g[key];
        if (!arr.pos.length) continue;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(arr.pos, 3));
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(arr.uv, 2));
        geo.computeVertexNormals();
        const mesh = new THREE.Mesh(geo, mat);
        mesh.frustumCulled = false;
        mesh.castShadow = cast;
        mesh.receiveShadow = true;
        this.scene.add(mesh);
      }
    }

    // Ceiling fixtures (instanced per sector) + room/corridor halos.
    const fix = SECTOR_DEFS.map(() => ({ housing: [], panel: [], halo: [] }));
    const pushM = (list, pos, rot, scale) => {
      const mat4 = new THREE.Matrix4();
      mat4.compose(
        new THREE.Vector3(pos[0], pos[1], pos[2]),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2])),
        new THREE.Vector3(scale[0], scale[1], scale[2])
      );
      list.push(mat4);
    };
    for (const r of m.rooms) {
      if (r.kind === 'shuttle') continue;
      const s = r.sector ?? 0;
      const cx = (r.x + r.w / 2) * T, cz = (r.y + r.h / 2) * T;
      const lx = Math.min(r.w * T * 0.52, 6.6), lz = Math.min(r.h * T * 0.52, 6.6);
      const yH = WALL_H - 0.15, yP = WALL_H - 0.215;
      pushM(fix[s].housing, [cx, yH, cz], [0, 0, 0], [lx + 0.18, 0.10, 0.28]);
      pushM(fix[s].panel, [cx, yP, cz], [0, 0, 0], [lx, 0.05, 0.15]);
      pushM(fix[s].housing, [cx, yH, cz], [0, 0, 0], [0.28, 0.10, lz + 0.18]);
      pushM(fix[s].panel, [cx, yP, cz], [0, 0, 0], [0.15, 0.05, lz]);
      const hs = Math.max(lx, lz) * 1.28;
      pushM(fix[s].halo, [cx, WALL_H - 0.24, cz], [-Math.PI / 2, 0, 0], [hs, hs, 1]);
    }

    const corridorCells = [];
    for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) {
      if (m.tiles[y * m.w + x] !== 1) continue;
      if (roomOf[y * m.w + x] >= 0) continue;
      const s = this.sectorOfCell[y * m.w + x];
      const cx = x * T + T / 2, cz = y * T + T / 2;
      const nL = isFloor(x - 1, y), nR = isFloor(x + 1, y), nU = isFloor(x, y - 1), nD = isFloor(x, y + 1);
      const alongX = (nL || nR) && !(nU || nD) ? true : ((nU || nD) && !(nL || nR) ? false : ((x + y) % 2 === 0));
      corridorCells.push({ x, y, cx, cz, s, alongX, nL, nR, nU, nD });
      // floor grate
      pushInst('corridorGrate', this.grateFloorGeo, this.M.grate,
        [cx, 0.016, cz], [-Math.PI / 2, 0, 0], [1, 1, 1], false, true);
      // ceiling pipes run continuously along the corridor
      if (nL || nR || nU || nD) {
        const rot = alongX ? [0, 0, Math.PI / 2] : [Math.PI / 2, 0, 0];
        const off = alongX ? [0, 0.32] : [0.32, 0];
        pushInst('ceilingPipe', pipeGeo, this.M.gunmetal,
          [cx + off[0], WALL_H - 0.36, cz + off[1]], rot, [1, T + 0.12, 1], true, true);
        pushInst('ceilingConduit', conduitGeo, this.M.steelDark,
          [cx - off[0], WALL_H - 0.27, cz - off[1]], rot, [1, T + 0.12, 1], true, true);
      }
      // sparse corridor light fixture
      if ((x * 7 + y * 11) % 4 === 0) {
        const yH = WALL_H - 0.15, yP = WALL_H - 0.215;
        if (alongX) {
          pushM(fix[s].housing, [cx, yH, cz], [0, 0, 0], [2.4, 0.10, 0.24]);
          pushM(fix[s].panel, [cx, yP, cz], [0, 0, 0], [2.05, 0.05, 0.13]);
        } else {
          pushM(fix[s].housing, [cx, yH, cz], [0, 0, 0], [0.24, 0.10, 2.4]);
          pushM(fix[s].panel, [cx, yP, cz], [0, 0, 0], [0.13, 0.05, 2.05]);
        }
        pushM(fix[s].halo, [cx, WALL_H - 0.24, cz], [-Math.PI / 2, 0, 0], [2.8, 2.8, 1]);
      }
    }
    this.corridorCells = corridorCells;

    // Ceiling cross beams in rooms.
    for (const r of m.rooms) {
      if (r.kind === 'shuttle') continue;
      const x0 = r.x * T, z0 = r.y * T, x1 = (r.x + r.w) * T, z1 = (r.y + r.h) * T;
      const wx = x1 - x0, wz = z1 - z0;
      const longX = wx >= wz;
      const span = longX ? wz : wx;
      const longLen = longX ? wx : wz;
      const count = Math.max(1, Math.floor(longLen / (T * 1.35)));
      for (let i = 0; i < count; i++) {
        const along = (longX ? x0 : z0) + (i + 0.5) * (longLen / count);
        const pos = longX
          ? [along, WALL_H - 0.27, (z0 + z1) / 2]
          : [(x0 + x1) / 2, WALL_H - 0.27, along];
        const scale = longX ? [0.18, 0.22, span - 0.24] : [span - 0.24, 0.22, 0.18];
        pushInst('ceilBeam', unitBox, this.M.steelDark, pos, [0, 0, 0], scale, true, true);
        // small hanging brackets every other beam
        if (i % 2 === 0) {
          const bp = longX ? [along, WALL_H - 0.42, (z0 + z1) / 2] : [(x0 + x1) / 2, WALL_H - 0.42, along];
          pushInst('ceilBracket', unitBox, this.M.gunmetal, bp, [0, 0, 0],
            longX ? [0.34, 0.10, 0.34] : [0.34, 0.10, 0.34], true, true);
        }
      }
    }

    // Build instanced decoration meshes.
    for (const e of inst.values()) {
      if (!e.list.length) continue;
      const mesh = new THREE.InstancedMesh(e.geo, e.mat, e.list.length);
      for (let i = 0; i < e.list.length; i++) mesh.setMatrixAt(i, e.list[i]);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.castShadow = e.cast;
      mesh.receiveShadow = e.receive;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
    }
    // Fixture instanced meshes per sector.
    for (let s = 0; s < SECTOR_DEFS.length; s++) {
      const mats = this.sectorMats[s], lists = fix[s];
      for (const [key, geo, mat, cast, order] of [
        ['housing', unitBox, this.M.steelDark, false, 0],
        ['panel', unitBox, mats.strip, false, 0],
        ['halo', this.kit.plane(1, 1), mats.halo, false, 2],
      ]) {
        const list = lists[key];
        if (!list.length) continue;
        const mesh = new THREE.InstancedMesh(geo, mat, list.length);
        for (let i = 0; i < list.length; i++) mesh.setMatrixAt(i, list[i]);
        mesh.instanceMatrix.needsUpdate = true;
        mesh.castShadow = cast;
        mesh.receiveShadow = false;
        mesh.frustumCulled = false;
        mesh.renderOrder = order;
        this.scene.add(mesh);
      }
    }

    // Drooping cables in larger rooms.
    for (const r of m.rooms) {
      if (r.kind === 'shuttle' || r.w < 3 || r.h < 3 || !rng.chance(0.55)) continue;
      const x0 = r.x * T + 0.5, z0 = r.y * T + 0.5;
      const x1 = (r.x + r.w) * T - 0.5, z1 = (r.y + r.h) * T - 0.5;
      const longX = (x1 - x0) >= (z1 - z0);
      const a = longX ? [x0, WALL_H - 0.12, lerp(z0, z1, rng.float(0.25, 0.75))] : [lerp(x0, x1, rng.float(0.25, 0.75)), WALL_H - 0.12, z0];
      const b = longX ? [x1, WALL_H - 0.12, lerp(z0, z1, rng.float(0.25, 0.75))] : [lerp(x0, x1, rng.float(0.25, 0.75)), WALL_H - 0.12, z1];
      const mid = [(a[0] + b[0]) / 2 + rng.float(-0.6, 0.6), WALL_H - rng.float(0.55, 1.05), (a[2] + b[2]) / 2 + rng.float(-0.6, 0.6)];
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(...a), new THREE.Vector3(...mid), new THREE.Vector3(...b),
      ]);
      const deg = rng.chance(0.5);
      const geo = new THREE.TubeGeometry(curve, 12, 0.032, 5, false);
      const mesh = new THREE.Mesh(geo, this.M.cable);
      mesh.castShadow = true;
      this.scene.add(mesh);
    }
  }

  buildLights() {
    this.hemi = new THREE.HemisphereLight(0x88a2cc, 0x1c2634, 0.9);
    this.scene.add(this.hemi);
    this.sectorLights = [];
    for (let s = 0; s < SECTOR_DEFS.length; s++) {
      const room = s === 0
        ? this.map.rooms.find((r) => r.kind === 'start')
        : s === 5
          ? this.map.rooms.find((r) => r.kind === 'core')
          : this.map.rooms.find((r) => r.kind === 'sector' && r.sector === s);
      const cx = room ? (room.x + room.w / 2) * this.map.tile : 0;
      const cz = room ? (room.y + room.h / 2) * this.map.tile : 0;
      const light = new THREE.SpotLight(0xfff1df, 0, 30, 1.28, 0.85, 1.2);
      light.position.set(cx, WALL_H - 0.12, cz);
      light.target.position.set(cx, 0, cz);
      this.scene.add(light);
      this.scene.add(light.target);
      this.sectorLights.push(light);
    }
  }

  wallMount(wallDir, renderWx, renderWz) {
    const g = new THREE.Group();
    g.position.set(renderWx, 0, renderWz);
    g.rotation.y = FACE_ROT[wallDir] || 0;
    this.scene.add(g);
    return g;
  }

  buildDoors() {
    this.doors = [];
    for (const d of this.map.doors) {
      const c = cellToWorld(d.x, d.y);
      const model = this.kit.createDoor();
      model.root.position.set(c.x, 0, c.z);
      if (d.axis !== 'z') model.root.rotation.y = Math.PI / 2;
      this.scene.add(model.root);
      this.doors.push({
        ...model,
        open: !!d.open,
        openAmt: d.open ? 1 : 0,
      });
    }
  }

  wallVentRecipe() {
    const M = this.M;
    const box = (w, h, d) => this.kit.box(w, h, d);
    const cyl = (rt, rb, h, seg = 10) => this.kit.cyl(rt, rb, h, seg);
    const parts = [
      // wall backplate + deep dark throat
      [box(1.38, 1.04, 0.09), M.steelDark, [0, 1.95, 0.045]],
      [box(1.10, 0.76, 0.05), M.rubber, [0, 1.95, 0.095]],
      // frame
      [box(1.30, 0.08, 0.12), M.gunmetal, [0, 2.43, 0.10]],
      [box(1.30, 0.08, 0.12), M.gunmetal, [0, 1.47, 0.10]],
      [box(0.10, 0.90, 0.12), M.gunmetal, [-0.62, 1.95, 0.10]],
      [box(0.10, 0.90, 0.12), M.gunmetal, [0.62, 1.95, 0.10]],
      // hazard corners + bolts
      [box(0.15, 0.16, 0.03), M.hazard, [-0.55, 2.36, 0.14]],
      [box(0.15, 0.16, 0.03), M.hazard, [0.55, 2.36, 0.14]],
      [cyl(0.035, 0.035, 0.06, 8), M.steel, [-0.58, 1.54, 0.13], [Math.PI / 2, 0, 0]],
      [cyl(0.035, 0.035, 0.06, 8), M.steel, [0.58, 1.54, 0.13], [Math.PI / 2, 0, 0]],
      // tiny alien-sensor LED above the grille
      [box(0.09, 0.045, 0.025), M.glowGreen, [0.50, 2.50, 0.12], [0, 0, 0], [1, 1, 1], false],
    ];
    // Angled louver slats across the opening
    for (let i = 0; i < 6; i++) {
      parts.push([box(1.04, 0.06, 0.11), i % 2 ? M.steel : M.gunmetal,
        [0, 1.61 + i * 0.136, 0.145], [0.48, 0, 0]]);
    }
    // dark inner vanes so it reads as a deep duct
    for (const x of [-0.42, -0.14, 0.14, 0.42]) {
      parts.push([box(0.05, 0.72, 0.08), M.steelDark, [x, 1.95, 0.10], [0, 0, 0], [1, 1, 1], false]);
    }
    return parts;
  }

  buildProps() {
    // Junction breakers
    this.breakers = [];
    for (const b of this.map.breakers) {
      const model = this.kit.createBreaker();
      const g = this.wallMount(b.wallDir, b.renderWx, b.renderWz);
      g.add(model.root);
      this.breakers.push({
        sector: b.sector, ledMat: model.ledMat, leverPivot: model.leverPivot,
        powered: false, leverAngle: -0.5,
      });
    }
    // Core cooling terminals
    this.terminals = [];
    for (const t of this.map.terminals) {
      const model = this.kit.createTerminal();
      const g = this.wallMount(t.wallDir || 'N', t.renderWx, t.renderWz);
      g.add(model.root);
      this.terminals.push({
        id: t.id, screenMat: model.screenMat, fan: model.fan, group: g,
        disabled: false,
      });
    }
    // Lockers / armories + dynamic corpses/caches present on join
    this.containers = new Map();
    for (const c of this.map.containers) {
      if (c.type === 'corpse' || c.type === 'dropped') this.addDynamicContainer({ ...c, ctype: c.type });
      else this.addContainerMesh(c);
    }
    // Turrets
    this.turrets = [];
    for (const t of this.map.turrets) {
      const model = this.kit.createTurret();
      const g = new THREE.Group();
      g.position.set(t.renderWx, 0, t.renderWz);
      const baseRot = FACE_ROT[t.wallDir] || 0;
      g.rotation.y = baseRot;
      g.add(model.root);
      this.scene.add(g);
      this.turrets.push({
        id: t.id, sector: t.sector, wx: t.wx, wz: t.wz,
        ...model, online: false, baseRot, flashT: 0,
      });
    }
  }

  buildMapProps() {
    const props = this.map.props || [];
    if (!props.length) return;
    const kit = this.kit, M = this.M;
    const box = (w, h, d) => kit.box(w, h, d);
    const cyl = (rt, rb, h, seg = 10) => kit.cyl(rt, rb, h, seg);
    const sph = (r, ws = 10, hs = 7) => kit.sphere(r, ws, hs);
    const tor = (r, tube, rs = 6, ts = 16) => kit.torus(r, tube, rs, ts);
    const scrMat = new THREE.MeshBasicMaterial({ map: this.tex.screen, color: 0xffffff });
    scrMat.color.setRGB(1.2, 1.2, 1.2);
    const scrRedMat = new THREE.MeshBasicMaterial({ map: this.tex.screenRed, color: 0xffffff });
    scrRedMat.color.setRGB(1.1, 1.1, 1.1);

    // Piece entries: [geometry, material, pos, rot, scale, castShadow?]
    // Floor props are authored with origin at the wall face and +Z pointing
    // into the room; wall props start at the wall surface (Z≈0).
    const R = {};
    const crate = (cx, cy, cz, w, h, d) => [
      [box(w, h, d), M.prop, [cx, cy, cz]],
      [box(w + 0.05, 0.07, d + 0.05), M.steel, [cx, cy + h / 2 + 0.03, cz]],
      [box(w + 0.10, 0.075, d + 0.10), M.steelDark, [cx, cy - h / 2 + 0.02, cz]],
      [box(0.075, h * 0.96, d + 0.05), M.steelDark, [cx - w * 0.32, cy, cz]],
      [box(0.075, h * 0.96, d + 0.05), M.steelDark, [cx + w * 0.32, cy, cz]],
      [box(w * 0.62, 0.10, 0.025), M.hazard, [cx, cy + h * 0.08, cz + d / 2 + 0.015]],
      [box(0.24, 0.14, 0.025), M.accent, [cx + w * 0.20, cy - h * 0.22, cz + d / 2 + 0.015]],
      [box(0.10, 0.10, 0.045), M.steel, [cx, cy + h * 0.32, cz + d / 2 + 0.02]],
    ];
    const barrel = (cx, cz, mat = M.prop, h = 0.92, r = 0.27) => [
      [cyl(r, r, h, 12), mat, [cx, h / 2 + 0.05, cz]],
      [cyl(r + 0.02, r + 0.02, 0.10, 12), M.hazard, [cx, h * 0.58, cz]],
      [tor(r + 0.01, 0.035, 6, 14), M.steelDark, [cx, h + 0.04, cz], [Math.PI / 2, 0, 0]],
      [cyl(r * 0.80, r * 0.80, 0.035, 12), M.steel, [cx, h + 0.055, cz]],
      [cyl(0.055, 0.055, 0.09, 8), M.steelDark, [cx + r * 0.48, h + 0.10, cz - r * 0.2]],
      [tor(r + 0.015, 0.03, 6, 14), M.steel, [cx, h * 0.16, cz], [Math.PI / 2, 0, 0]],
    ];
    R.crate = crate(0, 0.41, 0.43, 0.90, 0.72, 0.72);
    R.crate_stack = [
      ...crate(0, 0.35, 0.42, 0.98, 0.60, 0.68),
      ...crate(0.06, 0.92, 0.42, 0.68, 0.48, 0.52),
    ];
    R.barrel = barrel(0, 0.44, M.accent);
    R.barrel_pair = [...barrel(-0.30, 0.42, M.prop), ...barrel(0.30, 0.46, M.steelDark, 0.86, 0.25)];
    R.med_tank = [
      [cyl(0.34, 0.34, 0.12, 14), M.steelDark, [0, 0.06, 0.48]],
      [cyl(0.28, 0.28, 0.16, 14), M.steel, [0, 1.52, 0.48]],
      [cyl(0.24, 0.24, 1.25, 14), M.glass, [0, 0.82, 0.48], [0, 0, 0], [1, 1, 1], false],
      [cyl(0.18, 0.18, 1.02, 12), M.glowGreen, [0, 0.80, 0.48], [0, 0, 0], [1, 1, 1], false],
      [cyl(0.055, 0.055, 0.45, 8), M.steel, [0, 1.78, 0.48]],
      [tor(0.09, 0.025, 6, 12), M.gunmetal, [0, 1.96, 0.48], [Math.PI / 2, 0, 0]],
      [box(0.055, 1.3, 0.06), M.steelDark, [-0.30, 0.82, 0.35]],
      [box(0.055, 1.3, 0.06), M.steelDark, [0.30, 0.82, 0.35]],
      [cyl(0.035, 0.035, 0.60, 7), M.cable, [0.22, 0.36, 0.70], [0.7, 0, 0.35]],
      [box(0.10, 0.16, 0.03), M.glowCyan, [0, 1.22, 0.735], [0, 0, 0], [1, 1, 1], false],
    ];
    R.specimen_tank = [
      [cyl(0.22, 0.24, 0.10, 12), M.steelDark, [0, 0.05, 0.34]],
      [cyl(0.16, 0.16, 0.56, 12), M.glass, [0, 0.39, 0.34], [0, 0, 0], [1, 1, 1], false],
      [sph(0.10, 10, 7), M.glowPurple, [0, 0.37, 0.34], [0, 0, 0], [1, 1.35, 1], false],
      [cyl(0.18, 0.18, 0.06, 12), M.steel, [0, 0.70, 0.34]],
      [cyl(0.04, 0.04, 0.18, 7), M.gunmetal, [0, 0.82, 0.34]],
      [box(0.26, 0.025, 0.025), M.hazard, [0, 0.16, 0.50]],
    ];
    R.generator = [
      [box(1.04, 0.80, 0.76), M.prop, [0, 0.48, 0.44]],
      [box(1.10, 0.08, 0.82), M.steel, [0, 0.92, 0.44]],
      [box(1.06, 0.10, 0.78), M.steelDark, [0, 0.08, 0.44]],
      [box(0.88, 0.12, 0.80), M.hazard, [0, 0.30, 0.44]],
      [box(0.70, 0.30, 0.04), M.rubber, [0, 0.56, 0.83]],
      [box(0.12, 0.26, 0.04), M.steel, [-0.42, 0.56, 0.83]],
      [box(0.12, 0.26, 0.04), M.steel, [0.42, 0.56, 0.83]],
      [cyl(0.07, 0.07, 0.60, 8), M.steelDark, [-0.32, 1.24, 0.30]],
      [cyl(0.10, 0.07, 0.10, 8), M.gunmetal, [-0.32, 1.58, 0.30]],
      [box(0.16, 0.08, 0.03), M.glowAmber, [0.34, 0.78, 0.835], [0, 0, 0], [1, 1, 1], false],
      [cyl(0.028, 0.028, 0.85, 6), M.cable, [0.52, 0.44, 0.70], [0.25, 0, 0.25]],
    ];
    R.console_stand = [
      [box(0.72, 0.12, 0.54), M.steelDark, [0, 0.06, 0.32]],
      [box(0.38, 0.72, 0.34), M.gunmetal, [0, 0.46, 0.32]],
      [box(0.78, 0.10, 0.56), M.steel, [0, 0.86, 0.40], [0.10, 0, 0]],
      [box(0.64, 0.07, 0.30), M.rubber, [0, 0.91, 0.42], [0.10, 0, 0]],
      [box(0.76, 0.46, 0.09), M.steelDark, [0, 1.26, 0.26], [-0.32, 0, 0]],
      [kit.plane(0.62, 0.34), scrMat, [0, 1.26, 0.31], [-0.32, 0, 0], [1, 1, 1], false],
      [box(0.05, 0.04, 0.02), M.glowGreen, [-0.30, 1.45, 0.30], [0, 0, 0], [1, 1, 1], false],
      [box(0.05, 0.04, 0.02), M.glowCyan, [-0.23, 1.45, 0.30], [0, 0, 0], [1, 1, 1], false],
      [cyl(0.025, 0.025, 0.74, 6), M.cable, [0.28, 0.30, 0.52], [0.2, 0, -0.2]],
    ];
    R.server_rack = [
      [box(0.78, 1.78, 0.56), M.steelDark, [0, 0.90, 0.33]],
      [box(0.68, 1.62, 0.04), M.reactor, [0, 0.90, 0.62]],
      [box(0.82, 0.10, 0.60), M.steel, [0, 1.83, 0.33]],
      [box(0.78, 0.10, 0.58), M.steelDark, [0, 0.06, 0.33]],
    ];
    for (let i = 0; i < 7; i++) {
      const y = 0.32 + i * 0.20;
      R.server_rack.push([box(0.58, 0.045, 0.03), M.rubber, [0, y, 0.645]]);
      R.server_rack.push([box(0.05, 0.035, 0.025), i % 3 === 0 ? M.glowGreen : i % 3 === 1 ? M.glowCyan : M.glowAmber, [-0.22, y + 0.075, 0.655], [0, 0, 0], [1, 1, 1], false]);
      R.server_rack.push([box(0.05, 0.035, 0.025), i % 2 ? M.glowGreen : M.steel, [0.22, y + 0.075, 0.655], [0, 0, 0], [1, 1, 1], false]);
    }
    R.desk = [
      [box(1.12, 0.08, 0.58), M.prop, [0, 0.78, 0.36]],
      [box(0.08, 0.76, 0.52), M.steelDark, [-0.48, 0.39, 0.36]],
      [box(0.08, 0.76, 0.52), M.steelDark, [0.48, 0.39, 0.36]],
      [box(0.42, 0.56, 0.46), M.gunmetal, [0.27, 0.34, 0.38]],
      [box(0.36, 0.04, 0.03), M.hazard, [0.27, 0.44, 0.62]],
      [box(0.36, 0.04, 0.03), M.hazard, [0.27, 0.26, 0.62]],
      [box(0.56, 0.38, 0.08), M.steelDark, [-0.14, 1.08, 0.30]],
      [kit.plane(0.46, 0.28), scrMat, [-0.14, 1.08, 0.345], [0, 0, 0], [1, 1, 1], false],
      [box(0.38, 0.05, 0.16), M.rubber, [-0.10, 0.845, 0.52]],
      [box(0.16, 0.12, 0.12), M.accent, [0.38, 0.88, 0.42]],
    ];
    R.gurney = [
      [box(0.78, 0.07, 1.22), M.steelDark, [0, 0.55, 0.68]],
      [box(0.72, 0.10, 1.14), M.rubber, [0, 0.63, 0.68]],
      [box(0.72, 0.045, 0.16), M.hazard, [0, 0.69, 0.34]],
      [box(0.72, 0.045, 0.16), M.hazard, [0, 0.69, 1.02]],
      [box(0.62, 0.05, 0.80), M.prop, [0, 0.50, 0.68]],
      [cyl(0.035, 0.035, 0.50, 7), M.gunmetal, [-0.33, 0.28, 0.20]],
      [cyl(0.035, 0.035, 0.50, 7), M.gunmetal, [0.33, 0.28, 0.20]],
      [cyl(0.035, 0.035, 0.50, 7), M.gunmetal, [-0.33, 0.28, 1.14]],
      [cyl(0.035, 0.035, 0.50, 7), M.gunmetal, [0.33, 0.28, 1.14]],
      [cyl(0.07, 0.07, 0.05, 10), M.rubber, [-0.33, 0.07, 0.20], [0, 0, Math.PI / 2]],
      [cyl(0.07, 0.07, 0.05, 10), M.rubber, [0.33, 0.07, 0.20], [0, 0, Math.PI / 2]],
      [box(0.30, 0.12, 0.22), M.accent, [0, 0.76, 0.24]],
    ];
    R.shelf_unit = [
      [box(1.04, 0.08, 0.44), M.steelDark, [0, 0.06, 0.26]],
      [box(0.08, 1.72, 0.42), M.steelDark, [-0.46, 0.90, 0.26]],
      [box(0.08, 1.72, 0.42), M.steelDark, [0.46, 0.90, 0.26]],
      [box(1.02, 0.07, 0.44), M.steel, [0, 1.78, 0.26]],
      [box(0.94, 1.55, 0.03), M.gunmetal, [0, 0.90, 0.07]],
      [box(0.96, 0.05, 0.44), M.gunmetal, [0, 0.58, 0.26]],
      [box(0.96, 0.05, 0.44), M.gunmetal, [0, 1.04, 0.26]],
      [box(0.96, 0.05, 0.44), M.gunmetal, [0, 1.50, 0.26]],
      [box(0.34, 0.26, 0.30), M.prop, [-0.26, 0.76, 0.27]],
      [box(0.26, 0.20, 0.26), M.accent, [0.20, 0.73, 0.27]],
      [cyl(0.10, 0.10, 0.30, 10), M.hazard, [-0.24, 1.22, 0.27]],
      [box(0.30, 0.22, 0.26), M.steelDark, [0.18, 1.20, 0.27]],
      [box(0.42, 0.18, 0.24), M.prop, [-0.12, 1.66, 0.27]],
    ];
    R.pipe_stack = [
      [box(1.0, 0.10, 0.72), M.steelDark, [0, 0.06, 0.42]],
      [box(0.92, 0.06, 0.08), M.steel, [0, 0.14, 0.14]],
      [box(0.92, 0.06, 0.08), M.steel, [0, 0.14, 0.70]],
    ];
    for (let i = 0; i < 4; i++) {
      R.pipe_stack.push([cyl(0.085, 0.085, 0.96, 9), i % 2 ? M.gunmetal : M.steel, [0, 0.27, 0.18 + i * 0.17], [0, 0, Math.PI / 2]]);
    }
    R.pipe_stack.push([cyl(0.085, 0.085, 0.96, 9), M.prop, [-0.12, 0.44, 0.26], [0, 0, Math.PI / 2]]);
    R.pipe_stack.push([cyl(0.085, 0.085, 0.96, 9), M.gunmetal, [0.10, 0.44, 0.44], [0, 0, Math.PI / 2]]);
    R.pallet_boxes = [
      [box(1.02, 0.10, 0.80), M.steelDark, [0, 0.06, 0.44]],
      [box(0.92, 0.05, 0.10), M.steel, [0, 0.15, 0.18]],
      [box(0.92, 0.05, 0.10), M.steel, [0, 0.15, 0.70]],
      [box(0.46, 0.38, 0.42), M.prop, [-0.23, 0.42, 0.40]],
      [box(0.36, 0.30, 0.34), M.accent, [0.24, 0.37, 0.36]],
      [box(0.30, 0.26, 0.28), M.hazard, [0.20, 0.65, 0.42]],
      [box(0.18, 0.08, 0.18), M.steel, [-0.23, 0.65, 0.40]],
    ];
    R.cable_spool = [
      [box(0.94, 0.09, 0.74), M.steelDark, [0, 0.06, 0.42]],
      [cyl(0.42, 0.42, 0.07, 18), M.prop, [-0.02, 0.53, 0.26], [Math.PI / 2, 0, 0]],
      [cyl(0.42, 0.42, 0.07, 18), M.prop, [-0.02, 0.53, 0.62], [Math.PI / 2, 0, 0]],
      [cyl(0.24, 0.24, 0.34, 14), M.steelDark, [-0.02, 0.53, 0.44], [Math.PI / 2, 0, 0]],
      [tor(0.30, 0.08, 8, 18), M.cable, [-0.02, 0.53, 0.44]],
      [tor(0.30, 0.06, 8, 18), M.cable, [-0.02, 0.53, 0.50]],
      [cyl(0.05, 0.05, 0.30, 8), M.steel, [-0.02, 0.53, 0.82], [Math.PI / 2, 0, 0]],
    ];
    R.tool_cart = [
      [box(0.64, 0.70, 0.44), M.accent, [0, 0.50, 0.34]],
      [box(0.68, 0.06, 0.48), M.steelDark, [0, 0.88, 0.34]],
      [box(0.68, 0.08, 0.48), M.steelDark, [0, 0.13, 0.34]],
      [box(0.50, 0.04, 0.03), M.steel, [0, 0.68, 0.57]],
      [box(0.50, 0.04, 0.03), M.steel, [0, 0.48, 0.57]],
      [box(0.50, 0.04, 0.03), M.steel, [0, 0.28, 0.57]],
      [box(0.60, 0.045, 0.045), M.gunmetal, [0, 1.02, 0.12]],
      [box(0.045, 0.26, 0.045), M.gunmetal, [-0.28, 0.90, 0.12]],
      [box(0.045, 0.26, 0.045), M.gunmetal, [0.28, 0.90, 0.12]],
      [box(0.20, 0.07, 0.14), M.steel, [-0.16, 0.95, 0.38]],
      [box(0.12, 0.10, 0.10), M.hazard, [0.20, 0.96, 0.38]],
      [cyl(0.075, 0.075, 0.05, 10), M.rubber, [-0.25, 0.08, 0.18], [0, 0, Math.PI / 2]],
      [cyl(0.075, 0.075, 0.05, 10), M.rubber, [0.25, 0.08, 0.18], [0, 0, Math.PI / 2]],
    ];
    R.canister_cluster = [
      [box(0.62, 0.08, 0.34), M.steelDark, [0, 0.05, 0.26]],
      [box(0.06, 0.72, 0.30), M.gunmetal, [-0.28, 0.42, 0.10]],
      [box(0.06, 0.72, 0.30), M.gunmetal, [0.28, 0.42, 0.10]],
      [cyl(0.12, 0.12, 0.64, 12), M.accent, [-0.15, 0.40, 0.26]],
      [cyl(0.12, 0.12, 0.74, 12), M.prop, [0.14, 0.45, 0.26]],
      [cyl(0.10, 0.10, 0.52, 12), M.hazard, [0.0, 0.34, 0.46]],
      [cyl(0.035, 0.035, 0.12, 8), M.steel, [-0.15, 0.78, 0.26]],
      [cyl(0.035, 0.035, 0.12, 8), M.steel, [0.14, 0.88, 0.26]],
      [tor(0.07, 0.02, 6, 12), M.gunmetal, [-0.15, 0.86, 0.26]],
      [tor(0.07, 0.02, 6, 12), M.gunmetal, [0.14, 0.96, 0.26]],
    ];
    // --- Wall-mounted props (origin on the wall plane, +Z into the room) ---
    R.wall_locker = [
      [box(0.82, 1.52, 0.08), M.steelDark, [0, 1.46, 0.04]],
      [box(0.72, 1.34, 0.07), M.prop, [0, 1.46, 0.11]],
      [box(0.76, 0.12, 0.09), M.hazard, [0, 0.84, 0.11]],
      [box(0.52, 0.045, 0.035), M.rubber, [0, 1.82, 0.155]],
      [box(0.52, 0.045, 0.035), M.rubber, [0, 1.72, 0.155]],
      [box(0.52, 0.045, 0.035), M.rubber, [0, 1.62, 0.155]],
      [box(0.06, 0.24, 0.06), M.steel, [0.27, 1.34, 0.16]],
      [box(0.14, 0.10, 0.025), M.accent, [-0.22, 1.30, 0.155]],
      [box(0.30, 0.035, 0.03), M.glowGreen, [0, 2.16, 0.07], [0, 0, 0], [1, 1, 1], false],
    ];
    R.wall_panel = [
      [box(0.68, 0.88, 0.07), M.steelDark, [0, 1.46, 0.035]],
      [box(0.54, 0.68, 0.06), M.gunmetal, [0, 1.46, 0.085]],
      [box(0.58, 0.10, 0.08), M.hazard, [0, 1.06, 0.08]],
      [cyl(0.04, 0.04, 0.62, 8), M.gunmetal, [-0.22, 2.08, 0.08]],
      [cyl(0.035, 0.035, 0.62, 8), M.cable, [0.20, 2.08, 0.08]],
      [box(0.10, 0.07, 0.04), M.glowGreen, [-0.16, 1.72, 0.12], [0, 0, 0], [1, 1, 1], false],
      [box(0.10, 0.07, 0.04), M.glowAmber, [0.16, 1.72, 0.12], [0, 0, 0], [1, 1, 1], false],
      [box(0.16, 0.22, 0.04), M.steel, [0, 1.36, 0.12]],
      [box(0.10, 0.06, 0.045), M.glowRed, [0.16, 1.22, 0.12], [0, 0, 0], [1, 1, 1], false],
    ];
    R.wall_fan = [
      [box(0.96, 0.96, 0.10), M.steelDark, [0, 1.92, 0.05]],
      [box(0.78, 0.78, 0.04), M.rubber, [0, 1.92, 0.11]],
      [tor(0.35, 0.065, 8, 20), M.gunmetal, [0, 1.92, 0.13]],
      [cyl(0.09, 0.09, 0.10, 12), M.steel, [0, 1.92, 0.15], [Math.PI / 2, 0, 0]],
      [box(0.62, 0.11, 0.025), M.steel, [0, 1.92, 0.15], [0, 0, 0.0]],
      [box(0.62, 0.11, 0.025), M.steel, [0, 1.92, 0.15], [0, 0, Math.PI / 3]],
      [box(0.62, 0.11, 0.025), M.steel, [0, 1.92, 0.15], [0, 0, Math.PI * 2 / 3]],
      [box(0.90, 0.035, 0.025), M.gunmetal, [0, 2.20, 0.155]],
      [box(0.90, 0.035, 0.025), M.gunmetal, [0, 2.04, 0.155]],
      [box(0.90, 0.035, 0.025), M.gunmetal, [0, 1.88, 0.155]],
      [box(0.90, 0.035, 0.025), M.gunmetal, [0, 1.72, 0.155]],
    ];
    R.wall_vent = this.wallVentRecipe();
    R.wall_pipes = [
      [cyl(0.075, 0.075, 2.30, 10), M.gunmetal, [-0.18, 1.48, 0.11]],
      [cyl(0.060, 0.060, 2.30, 10), M.steel, [0.00, 1.48, 0.11]],
      [cyl(0.048, 0.048, 2.30, 10), M.steelDark, [0.17, 1.48, 0.11]],
      [box(0.62, 0.07, 0.10), M.steelDark, [0, 1.18, 0.11]],
      [box(0.62, 0.07, 0.10), M.steelDark, [0, 2.20, 0.11]],
      [tor(0.10, 0.025, 6, 14), M.hazard, [-0.18, 1.52, 0.19], [0, 0, 0]],
      [box(0.24, 0.09, 0.06), M.glowCyan, [0, 2.40, 0.09], [0, 0, 0], [1, 1, 1], false],
    ];
    R.wall_extinguisher = [
      [box(0.46, 0.74, 0.07), M.steelDark, [0, 1.34, 0.035]],
      [cyl(0.13, 0.13, 0.56, 12), M.accent, [0, 1.34, 0.19]],
      [cyl(0.14, 0.14, 0.10, 12), M.hazard, [0, 1.48, 0.19]],
      [cyl(0.04, 0.04, 0.16, 8), M.steel, [0, 1.69, 0.19]],
      [box(0.16, 0.06, 0.06), M.gunmetal, [0.02, 1.78, 0.19]],
      [cyl(0.025, 0.025, 0.42, 6), M.cable, [0.16, 1.24, 0.22], [0, 0, -0.45]],
      [box(0.26, 0.14, 0.025), M.prop, [0, 1.13, 0.21]],
    ];
    R.wall_screen = [
      [box(0.98, 0.66, 0.07), M.steelDark, [0, 1.72, 0.035]],
      [box(0.86, 0.52, 0.04), M.gunmetal, [0, 1.72, 0.08]],
      [kit.plane(0.76, 0.42), scrMat, [0, 1.72, 0.105], [0, 0, 0], [1, 1, 1], false],
      [box(0.90, 0.08, 0.06), M.hazard, [0, 1.36, 0.06]],
      [box(0.08, 0.05, 0.03), M.glowGreen, [-0.34, 1.40, 0.10], [0, 0, 0], [1, 1, 1], false],
      [box(0.08, 0.05, 0.03), M.glowCyan, [0.34, 1.40, 0.10], [0, 0, 0], [1, 1, 1], false],
      [cyl(0.035, 0.035, 0.42, 7), M.cable, [0.30, 1.10, 0.06]],
    ];

    const buckets = new Map();
    const euler = new THREE.Euler();
    const quat = new THREE.Quaternion();
    const vecP = new THREE.Vector3();
    const vecS = new THREE.Vector3();
    const addPiece = (piece, world) => {
      const [geo, mat, pos = [0, 0, 0], rot = [0, 0, 0], scale = [1, 1, 1], cast = true] = piece;
      euler.set(rot[0], rot[1], rot[2]);
      quat.setFromEuler(euler);
      vecP.set(pos[0], pos[1], pos[2]);
      vecS.set(scale[0], scale[1], scale[2]);
      const local = new THREE.Matrix4().compose(vecP, quat, vecS);
      const m4 = new THREE.Matrix4().multiplyMatrices(world, local);
      const key = geo.uuid + ':' + mat.uuid + ':' + (cast ? 1 : 0);
      let b = buckets.get(key);
      if (!b) { b = { geo, mat, list: [], cast }; buckets.set(key, b); }
      b.list.push(m4);
    };
    const worldM = new THREE.Matrix4();
    for (const p of props) {
      const recipe = R[p.kind];
      if (!recipe) continue;
      const yaw = p.wallDir ? (FACE_ROT[p.wallDir] || 0) : 0;
      euler.set(0, yaw, 0);
      quat.setFromEuler(euler);
      vecP.set(p.renderWx ?? p.wx, 0, p.renderWz ?? p.wz);
      vecS.set(1, 1, 1);
      worldM.compose(vecP, quat, vecS);
      for (const piece of recipe) addPiece(piece, worldM);
    }
    for (const b of buckets.values()) {
      const mesh = new THREE.InstancedMesh(b.geo, b.mat, b.list.length);
      for (let i = 0; i < b.list.length; i++) mesh.setMatrixAt(i, b.list[i]);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.castShadow = b.cast;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
    }
  }

  addContainerMesh(c) {
    if (this.containers.has(c.id)) return;
    const model = this.kit.createContainer(c.type);
    model.root.position.set(c.renderWx ?? c.wx, 0, c.renderWz ?? c.wz);
    model.root.rotation.y = FACE_ROT[c.wallDir] || 0;
    this.scene.add(model.root);
    this.containers.set(c.id, {
      id: c.id, type: c.type, sector: c.sector ?? 0, group: model.root,
      stripMat: model.stripMat, panels: model.panels, isArmory: model.isArmory,
      opened: false, isDynamic: false, openAmt: 0,
    });
  }

  addDynamicContainer(c) {
    let model;
    if (c.ctype === 'corpse') model = this.kit.createCorpse();
    else model = this.kit.createCache();
    model.root.position.set(c.wx, 0, c.wz);
    model.root.rotation.y = ((c.id ? String(c.id).charCodeAt(2) : 1) * 1.7) % (Math.PI * 2);
    this.scene.add(model.root);
    const entry = {
      id: c.id, type: c.ctype, group: model.root, stripMat: null,
      opened: true, isDynamic: true, wx: c.wx, wz: c.wz, glowSprite: model.glowSprite,
    };
    this.containers.set(c.id, entry);
    this.dynamicContainers.set(c.id, entry);
  }

  buildReactor() {
    const r = this.map.reactor;
    this.reactorModel = this.kit.createReactor();
    this.reactorModel.root.position.set(r.wx, 0, r.wz);
    this.scene.add(this.reactorModel.root);
    this.reactorLight = new THREE.PointLight(0x33d8e8, 0, 28, 1.45);
    this.reactorLight.position.set(r.wx, 2.3, r.wz);
    this.scene.add(this.reactorLight);
    this.reactorNormalStrip = new THREE.Color(0x3fe8ff).multiplyScalar(3.1);
    this.reactorOverStrip = new THREE.Color(0xff3a28).multiplyScalar(3.4);
  }

  buildShuttle() {
    const sh = this.map.shuttle;
    const room = this.map.rooms.find((r) => r.id === sh.roomId) || sh.room;
    this.shuttleRoom = room;
    this.shuttleDoorIndex = sh.doorIndex;
    const model = this.kit.createShuttleInterior({ room, door: sh.door });
    const cx = (room.x + room.w / 2) * this.map.tile;
    const cz = (room.y + room.h / 2) * this.map.tile;
    model.root.position.set(cx, 0, cz);
    this.scene.add(model.root);
    this.shuttleModel = model;

    // Bright sterile white cabin light
    const light = new THREE.PointLight(0xffffff, 0, 20, 1.35);
    light.position.set(cx, WALL_H - 0.35, cz);
    this.scene.add(light);
    this.shuttleLight = light;

    // Hatch / undock lever console inside the shuttle
    const lv = sh.lever;
    this.leverModel = this.kit.createLever();
    this.leverModel.root.position.set(lv.wx, 0, lv.wz);
    this.leverModel.root.rotation.y = FACE_ROT[lv.wallDir || sh.wallDir] || 0;
    this.scene.add(this.leverModel.root);
    this.leverArmed = 0;
  }

  buildMoss() {
    if (!this.map.moss || !this.map.moss.length) return;
    const planeGeo = this.kit.plane(TILE * 0.86, TILE * 0.86);
    const podGeo = this.kit.sphere(0.09, 8, 6);
    const rng = new RNG((this.map.seed || 'hp-moss') + ':moss');
    for (const cell of this.map.moss) {
      const c = cellToWorld(cell.x, cell.y);
      const g = new THREE.Group();
      g.position.set(c.x, 0.028, c.z);
      for (let i = 0; i < 3; i++) {
        const m = new THREE.Mesh(planeGeo, this.M.moss);
        m.rotation.x = -Math.PI / 2;
        m.rotation.z = rng.float(0, Math.PI * 2);
        m.position.set(rng.float(-0.45, 0.45), 0.005 + i * 0.004, rng.float(-0.45, 0.45));
        m.scale.setScalar(rng.float(0.7, 1.15));
        m.receiveShadow = false;
        g.add(m);
      }
      for (let i = 0; i < 2; i++) {
        const pod = new THREE.Mesh(podGeo, i % 2 ? this.M.flesh : this.M.fleshDark);
        pod.position.set(rng.float(-1.1, 1.1), 0.06 + i * 0.03, rng.float(-1.1, 1.1));
        pod.scale.set(rng.float(0.7, 1.5), rng.float(0.5, 0.9), rng.float(0.7, 1.5));
        pod.castShadow = false;
        g.add(pod);
      }
      this.scene.add(g);
      this.mossClusters.push({ group: g, phase: rng.float(0, Math.PI * 2) });
    }
  }

  addVent(v) {
    if (!v) return;
    const g = new THREE.Group();
    g.position.set(v.renderWx ?? v.wx, 0, v.renderWz ?? v.wz);
    g.rotation.y = FACE_ROT[v.wallDir] || 0;
    for (const piece of this.wallVentRecipe()) {
      const [geo, mat, pos = [0, 0, 0], rot = [0, 0, 0], scale = [1, 1, 1], cast = true] = piece;
      this.kit.add(g, geo, mat, pos, rot, scale, { cast });
    }
    this.scene.add(g);
  }

  // ---------------- atmosphere / post / viewmodel / pools ----------------
  buildAtmosphere() {
    // Floating dust motes around the camera.
    const N = 220;
    const pos = new Float32Array(N * 3);
    const seeds = [];
    const rng = new RNG('hp-dust');
    for (let i = 0; i < N; i++) {
      pos[i * 3] = rng.float(-7, 7);
      pos[i * 3 + 1] = rng.float(0.2, 3.0);
      pos[i * 3 + 2] = rng.float(-7, 7);
      seeds.push({ vx: rng.float(-0.04, 0.04), vy: rng.float(-0.015, 0.03), vz: rng.float(-0.04, 0.04) });
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({
      map: this.tex.glow, color: 0xffe6c4, size: 0.038, transparent: true,
      opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false,
      sizeAttenuation: true,
    });
    mat.color.multiplyScalar(1.2);
    this.dust = new THREE.Points(geo, mat);
    this.dust.frustumCulled = false;
    this.dust.renderOrder = 6;
    this.scene.add(this.dust);
    this.dustSeeds = seeds;
    this.dustN = N;

  }

  buildViewmodelScene() {
    this.vmScene = new THREE.Scene();
    this.vmCamera = new THREE.PerspectiveCamera(52, 1, 0.01, 12);
    // Dedicated, tuned lighting so weapons stay readable regardless of world state.
    this.vmHemi = new THREE.HemisphereLight(0xb8d0ee, 0x1a1f28, 0.5);
    this.vmScene.add(this.vmHemi);
    const key = new THREE.DirectionalLight(0xe9f0ff, 1.35);
    key.position.set(-1.6, 2.2, 1.4);
    this.vmScene.add(key);
    const rim = new THREE.DirectionalLight(0x64b8ff, 0.5);
    rim.position.set(2.0, 0.6, -1.5);
    this.vmScene.add(rim);
    const front = new THREE.DirectionalLight(0xdfe8f5, 0.75);
    front.position.set(0.4, 0.9, 2.6);
    this.vmScene.add(front);
    this.vmFill = new THREE.PointLight(0xffc58a, 0.2, 3, 2);
    this.vmFill.position.set(0.15, -0.1, -0.35);
    this.vmScene.add(this.vmFill);

    this.viewmodels = this.kit.createViewmodels();
    for (const w of Object.values(this.viewmodels)) {
      w.root.visible = false;
      this.vmScene.add(w.root);
    }
    this.activeWeaponKind = 'sidearm';
    this.viewWeapon = this.viewmodels.sidearm;
    this.viewWeapon.root.visible = true;

    this.vmMuzzleLight = new THREE.PointLight(0xffc070, 0, 3.5, 2);
    this.vmMuzzleLight.position.set(0.18, -0.07, -0.66);
    this.vmScene.add(this.vmMuzzleLight);
  }

  buildPools() {
    // Tracer beams
    const trGeo = new THREE.CylinderGeometry(0.0045, 0.0045, 1, 5, 1, true);
    for (let i = 0; i < 24; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
      });
      mat.color.setHex(0xffd898).multiplyScalar(1.75);
      const mesh = new THREE.Mesh(trGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 9;
      this.scene.add(mesh);
      this.tracers.push({ mesh, mat, life: 0, maxLife: 0.085 });
    }
    // Particle sprites (shared pool, per-particle material for opacity/color)
    for (let i = 0; i < 150; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.tex.glow, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false,
      });
      const sp = new THREE.Sprite(mat);
      sp.visible = false;
      sp.renderOrder = 7;
      this.scene.add(sp);
      this.particles.push({
        sp, mat, active: false, life: 0, maxLife: 1,
        vx: 0, vy: 0, vz: 0, grav: 0, drag: 0, rot: 0, spin: 0,
        size0: 0.1, size1: 0.1, op0: 1, add: true,
      });
    }
    // Blood decals (persist, cycled)
    for (let i = 0; i < 34; i++) {
      const m = new THREE.Mesh(this.kit.plane(1, 1), this.M.bloodDecal);
      m.rotation.x = -Math.PI / 2;
      m.visible = false;
      m.receiveShadow = false;
      m.renderOrder = 1;
      this.scene.add(m);
      this.bloodDecals.push(m);
    }
    // Gib chunks
    const gibGeo = this.kit.ico(0.075, 0);
    for (let i = 0; i < 60; i++) {
      const mesh = new THREE.Mesh(gibGeo, this.M.fleshDark);
      mesh.visible = false;
      mesh.castShadow = true;
      this.scene.add(mesh);
      this.gibs.push({
        mesh, active: false, life: 0, maxLife: 1,
        vx: 0, vy: 0, vz: 0, sx: 0, sy: 0, sz: 0, scale: 1, bounces: 0,
      });
    }
    // Brass casings
    const casingGeo = this.kit.cyl(0.008, 0.010, 0.042, 6);
    const brass = new THREE.MeshBasicMaterial({ color: 0x9c7a3a });
    for (let i = 0; i < 22; i++) {
      const mesh = new THREE.Mesh(casingGeo, brass);
      mesh.visible = false;
      mesh.castShadow = true;
      this.scene.add(mesh);
      this.casings.push({
        mesh, active: false, life: 0,
        vx: 0, vy: 0, vz: 0, rx: 0, ry: 0, rz: 0, bounces: 0,
      });
    }
  }

  buildPost() {
    this.postScene = new THREE.Scene();
    this.postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.postQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial());
    this.postQuad.frustumCulled = false;
    this.postScene.add(this.postQuad);

    this.brightMat = new THREE.ShaderMaterial({
      vertexShader: POST_VERT, fragmentShader: BRIGHT_FRAG,
      uniforms: { tScene: { value: null }, uThreshold: { value: 1.15 } },
      depthTest: false, depthWrite: false,
    });
    this.blurMat = new THREE.ShaderMaterial({
      vertexShader: POST_VERT, fragmentShader: BLUR_FRAG,
      uniforms: { tInput: { value: null }, uDir: { value: new THREE.Vector2() } },
      depthTest: false, depthWrite: false,
    });
    this.compositeMat = new THREE.ShaderMaterial({
      vertexShader: POST_VERT, fragmentShader: COMPOSITE_FRAG,
      uniforms: {
        tScene: { value: null }, tBloom: { value: null },
        uRes: { value: new THREE.Vector2(1, 1) },
        uTime: { value: 0 }, uBloom: { value: 0.55 },
        uExposure: { value: 1.2 }, uVignette: { value: 0.14 },
        uGrain: { value: 0.014 }, uChroma: { value: 0.004 },
      },
      depthTest: false, depthWrite: false,
    });
    this.rtScene = null;
    this.rtBloomA = null;
    this.rtBloomB = null;
  }

  // ---------------- options / resize ----------------
  setOptions(opts) {
    Object.assign(this.opts, opts);
    this.updateSize();
    this.applyBanding();
  }
  applyBanding() {
    this.canvas.style.filter = this.opts.banding ? 'contrast(1.18) saturate(0.82) brightness(0.97)' : 'none';
  }
  updateSize() {
    const w = Math.max(320, window.innerWidth), h = Math.max(200, window.innerHeight);
    const scale = clamp(this.opts.pixelScale || 1.0, 0.35, 1);
    const pw = Math.max(1, Math.round(w * scale)), ph = Math.max(1, Math.round(h * scale));
    this.pixelW = pw; this.pixelH = ph;
    this.renderer.setSize(pw, ph, false);
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.imageRendering = scale < 0.99 ? 'pixelated' : 'auto';
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.vmCamera.aspect = w / h;
    this.vmCamera.updateProjectionMatrix();
    const bw = Math.max(1, Math.floor(pw / 2)), bh = Math.max(1, Math.floor(ph / 2));
    this.bloomW = bw; this.bloomH = bh;
    if (!this.rtScene) {
      this.rtScene = new THREE.WebGLRenderTarget(pw, ph, {
        type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
        depthBuffer: true, stencilBuffer: false, samples: 2,
      });
      this.rtScene.texture.colorSpace = THREE.NoColorSpace;
      this.rtScene.texture.generateMipmaps = false;
      const opts = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, stencilBuffer: false };
      this.rtBloomA = new THREE.WebGLRenderTarget(bw, bh, opts);
      this.rtBloomB = new THREE.WebGLRenderTarget(bw, bh, opts);
      for (const rt of [this.rtBloomA, this.rtBloomB]) {
        rt.texture.colorSpace = THREE.NoColorSpace;
        rt.texture.generateMipmaps = false;
      }
    } else {
      this.rtScene.setSize(pw, ph);
      this.rtBloomA.setSize(bw, bh);
      this.rtBloomB.setSize(bw, bh);
    }
  }

  // ---------------- events from Game ----------------
  setSelf(id) { this.selfId = id; }
  setPlayersMeta(list) {
    this.playersMeta = new Map(list.map((p, i) => [p.id, {
      name: p.name, color: COLORS.playerColors[i % COLORS.playerColors.length],
    }]));
  }
  addPlayerMeta(p) {
    if (!this.playersMeta.has(p.id)) {
      const idx = this.playersMeta.size;
      this.playersMeta.set(p.id, {
        name: p.name, color: COLORS.playerColors[idx % COLORS.playerColors.length],
      });
    }
  }
  setActiveWeapon(defId) {
    const kind = defId ? (WEAPON_KIND[defId] || 'sidearm') : null;
    if (kind === this.activeWeaponKind) return;
    if (this.viewWeapon) this.viewWeapon.root.visible = false;
    this.activeWeaponKind = kind;
    this.viewWeapon = kind ? this.viewmodels[kind] : null;
    if (this.viewWeapon) this.viewWeapon.root.visible = true;
  }
  markOpened(cid) {
    this.openedContainers.add(cid);
    const c = this.containers.get(cid);
    if (c) c.opened = true;
  }
  markTerminalDisabled(id) {
    this.disabledTerminals.add(id);
    const t = this.terminals.find((x) => x.id === id);
    if (t) t.disabled = true;
  }
  enemyAttack(eid) {
    const e = this.enemies.get(eid);
    if (e) e.attack = 1;
  }
  camShake(a = 0.5) {
    this.shake = Math.max(this.shake, a);
  }
  addFlare(ev) {
    const g = new THREE.Group();
    const coreMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    coreMat.color.setHex(0x8ef0ff).multiplyScalar(3.4);
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 6), coreMat);
    core.position.y = 0.30;
    g.add(core);
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.04, 0.24, 7), this.M.steelDark);
    body.position.y = 0.12;
    g.add(body);
    const spriteMat = new THREE.SpriteMaterial({
      map: this.tex.glow, color: 0x66d8ff, transparent: true, opacity: 0.8,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    spriteMat.color.multiplyScalar(1.6);
    const sprite = new THREE.Sprite(spriteMat);
    sprite.scale.setScalar(1.5);
    sprite.position.y = 0.34;
    g.add(sprite);
    g.position.set(ev.x, 0, ev.z);
    this.scene.add(g);
    const light = new THREE.PointLight(0x66d8ff, 0, 18, 1.6);
    light.position.set(ev.x, 0.95, ev.z);
    this.scene.add(light);
    this.flares.push({ id: ev.id, group: g, coreMat, sprite, spriteMat, light, until: ev.until, phase: Math.random() * 6.28 });
  }

  pushSnapshot(snap) {
    this.nowLocal = performance.now();
    this.lastSnap = snap;
    // Remote players
    for (const p of snap.p) {
      const [id, x, z, yaw, pitch, hp, armor, alive] = p;
      if (id === this.selfId) continue;
      let entry = this.remotePlayers.get(id);
      if (!entry) {
        const meta = this.playersMeta.get(id) || { name: 'MARINE', color: 0x5fa8ff };
        const rig = this.kit.createMarine(meta);
        entry = {
          group: rig.root, rig, samples: [], seen: this.nowLocal,
          alive: !!alive, armor, hp, lastX: x, lastZ: z, speed: 0,
        };
        entry.group.position.set(x, 0, z);
        entry.group.rotation.y = yaw;
        this.scene.add(entry.group);
        this.remotePlayers.set(id, entry);
      }
      entry.seen = this.nowLocal;
      entry.alive = !!alive;
      entry.hp = hp;
      entry.samples.push({ t: this.nowLocal, x, z, yaw });
      if (entry.samples.length > 14) entry.samples.shift();
    }
    // Enemies
    const seenThis = new Set();
    for (const e of snap.e) {
      const [id, typeIdx, x, z, yaw, hp, maxHp, y = 0, act = 0] = e;
      seenThis.add(id);
      let entry = this.enemies.get(id);
      if (!entry || entry.dead) {
        const type = ENEMY_KEYS[typeIdx] || 'xenomorph';
        const rig = this.kit.createEnemy(type, id);
        entry = {
          group: rig.root, rig, samples: [], seen: this.nowLocal, dead: false,
          type, maxHp, hp, attack: 0, hit: 0, speed: 0, lastX: x, lastZ: z, fresh: true,
        };
        entry.group.position.set(x, y || 0, z);
        entry.group.rotation.y = yaw;
        this.scene.add(entry.group);
        this.enemies.set(id, entry);
      }
      entry.seen = this.nowLocal;
      entry.hp = hp; entry.maxHp = maxHp;
      entry.samples.push({ t: this.nowLocal, x, z, yaw, y, act });
      if (entry.samples.length > 14) entry.samples.shift();
    }
    // Remove stale entities
    for (const [id, entry] of this.enemies) {
      if (!seenThis.has(id) && this.nowLocal - entry.seen > 700) {
        this.scene.remove(entry.group);
        this.disposeGroup(entry.group);
        this.enemies.delete(id);
      }
    }
    for (const [id, entry] of this.remotePlayers) {
      if (this.nowLocal - entry.seen > 1400) {
        this.scene.remove(entry.group);
        this.disposeGroup(entry.group);
        this.remotePlayers.delete(id);
      }
    }
  }

  disposeGroup(g) {
    g.traverse((o) => {
      if (o.userData && o.userData.ownGeo && o.geometry) o.geometry.dispose();
      if (o.userData && o.userData.ownMat && o.material) o.material.dispose();
    });
  }

  // ---------------- VFX ----------------
  spawnParticle(o) {
    let p = null;
    for (const q of this.particles) if (!q.active) { p = q; break; }
    if (!p) p = this.particles[0];
    p.active = true;
    p.life = p.maxLife = o.life ?? 0.4;
    p.vx = o.vx ?? 0; p.vy = o.vy ?? 0; p.vz = o.vz ?? 0;
    p.grav = o.grav ?? 0; p.drag = o.drag ?? 0;
    p.rot = o.rot ?? Math.random() * 6.28; p.spin = o.spin ?? (Math.random() - 0.5) * 4;
    p.size0 = o.size0 ?? 0.12; p.size1 = o.size1 ?? p.size0;
    p.op0 = o.opacity ?? 1;
    p.add = !!o.additive;
    p.sp.position.set(o.x, o.y, o.z);
    p.sp.visible = true;
    p.sp.material.map = o.map || this.tex.glow;
    p.sp.material.blending = p.add ? THREE.AdditiveBlending : THREE.NormalBlending;
    p.sp.material.depthWrite = false;
    p.sp.material.color.setHex(o.color ?? 0xffffff);
    if (o.hdr) p.sp.material.color.multiplyScalar(o.hdr);
    p.sp.material.opacity = p.op0;
    p.sp.material.rotation = p.rot;
    p.sp.scale.setScalar(p.size0);
    return p;
  }

  spawnBurst(x, z, kind, y = 0.95, count = 10) {
    if (kind === 'blood') {
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2, sp = 1.2 + Math.random() * 4.2;
        this.spawnParticle({
          x, y: y + (Math.random() - 0.5) * 0.7, z,
          vx: Math.cos(a) * sp, vy: 1.2 + Math.random() * 2.6, vz: Math.sin(a) * sp,
          life: 0.35 + Math.random() * 0.4, grav: 7.5, drag: 1.4,
          size0: 0.10 + Math.random() * 0.14, size1: 0.28 + Math.random() * 0.25,
          color: [0x6a1519, 0x8a1c20, 0x4a1014][i % 3],
          map: this.tex.smoke, additive: false, opacity: 0.92,
        });
      }
    } else if (kind === 'spark') {
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2, el = Math.random() * 1.4 - 0.25, sp = 3.5 + Math.random() * 5.5;
        this.spawnParticle({
          x, y, z,
          vx: Math.cos(a) * Math.cos(el) * sp, vy: Math.sin(el) * sp + 1.2, vz: Math.sin(a) * Math.cos(el) * sp,
          life: 0.16 + Math.random() * 0.26, grav: 12, drag: 1.1,
          size0: 0.025 + Math.random() * 0.04, size1: 0.008,
          color: 0xffc06a, map: this.tex.glow, additive: true, opacity: 1, hdr: 2.0,
        });
      }
      this.spawnParticle({
        x, y, z, life: 0.07, size0: 0.5, size1: 0.28,
        color: 0xffd59a, map: this.tex.glow, additive: true, opacity: 0.95, hdr: 2.6,
      });
      for (let i = 0; i < 2; i++) {
        this.spawnParticle({
          x: x + (Math.random() - 0.5) * 0.2, y: y + 0.05, z: z + (Math.random() - 0.5) * 0.2,
          vx: (Math.random() - 0.5) * 0.5, vy: 0.35 + Math.random() * 0.4, vz: (Math.random() - 0.5) * 0.5,
          life: 0.5 + Math.random() * 0.35, grav: -0.35, drag: 1.4,
          size0: 0.22, size1: 0.8, color: 0x8a8578, map: this.tex.smoke,
          additive: false, opacity: 0.32,
        });
      }
    } else if (kind === 'dust') {
      for (let i = 0; i < count; i++) {
        this.spawnParticle({
          x: x + (Math.random() - 0.5) * 0.6, y: 0.25 + Math.random() * 0.6, z: z + (Math.random() - 0.5) * 0.6,
          vx: (Math.random() - 0.5) * 1.0, vy: 0.25 + Math.random() * 0.5, vz: (Math.random() - 0.5) * 1.0,
          life: 0.6 + Math.random() * 0.5, grav: -0.2, drag: 1.6,
          size0: 0.26, size1: 0.95, color: 0x7e848c, map: this.tex.smoke,
          additive: false, opacity: 0.28,
        });
      }
    } else if (kind === 'smoke') {
      for (let i = 0; i < count; i++) {
        this.spawnParticle({
          x: x + (Math.random() - 0.5) * 0.2, y, z: z + (Math.random() - 0.5) * 0.2,
          vx: (Math.random() - 0.5) * 0.4, vy: 0.3 + Math.random() * 0.4, vz: (Math.random() - 0.5) * 0.4,
          life: 0.45 + Math.random() * 0.4, grav: -0.3, drag: 1.5,
          size0: 0.16, size1: 0.55, color: 0x8b9097, map: this.tex.smoke,
          additive: false, opacity: 0.35,
        });
      }
    }
  }

  spawnBloodDecal(x, z, size = 1.0) {
    const m = this.bloodDecals[this.bloodDecalIdx];
    this.bloodDecalIdx = (this.bloodDecalIdx + 1) % this.bloodDecals.length;
    m.position.set(x, 0.024 + (this.bloodDecalIdx % 5) * 0.0015, z);
    m.rotation.z = Math.random() * Math.PI * 2;
    m.scale.setScalar(size * (0.75 + Math.random() * 0.7));
    m.visible = true;
  }

  spawnGobs(x, z, y, count) {
    for (let i = 0; i < count; i++) {
      let g = null;
      for (const q of this.gibs) if (!q.active) { g = q; break; }
      if (!g) g = this.gibs[0];
      g.active = true;
      g.life = g.maxLife = 1.1 + Math.random() * 1.0;
      g.mesh.material = Math.random() < 0.65 ? this.M.fleshDark : this.M.flesh;
      g.mesh.position.set(x, y, z);
      g.mesh.rotation.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
      const a = Math.random() * Math.PI * 2, sp = 1.5 + Math.random() * 4.5;
      g.vx = Math.cos(a) * sp; g.vy = 1.8 + Math.random() * 3.4; g.vz = Math.sin(a) * sp;
      g.sx = (Math.random() - 0.5) * 10; g.sy = (Math.random() - 0.5) * 10; g.sz = (Math.random() - 0.5) * 10;
      g.scale = 0.6 + Math.random() * 0.9;
      g.bounces = 0;
      g.mesh.scale.setScalar(g.scale);
      g.mesh.visible = true;
    }
  }

  spawnCasing(cam, listener) {
    let c = null;
    for (const q of this.casings) if (!q.active) { c = q; break; }
    if (!c) c = this.casings[0];
    c.active = true; c.life = 1.6; c.bounces = 0;
    const fx = -Math.sin(listener.yaw), fz = -Math.cos(listener.yaw);
    const rx = Math.cos(listener.yaw), rz = -Math.sin(listener.yaw);
    c.mesh.position.set(
      listener.x + fx * 0.68 + rx * 0.24,
      EYE_HEIGHT - 0.24,
      listener.z + fz * 0.68 + rz * 0.24
    );
    c.vx = rx * (2.0 + Math.random() * 0.9) + fx * 0.15;
    c.vy = 1.2 + Math.random() * 0.6;
    c.vz = rz * (2.0 + Math.random() * 0.9) + fz * 0.15;
    c.rx = (Math.random() - 0.5) * 16; c.ry = (Math.random() - 0.5) * 14; c.rz = (Math.random() - 0.5) * 16;
    c.mesh.rotation.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
    c.mesh.visible = true;
  }

  // World-space point on the ray the player sees through the *viewmodel*
  // muzzle. Used so self-shot tracers, smoke and muzzle light originate from
  // the visible gun barrel (which lives in a separate 52° FOV scene).
  getMuzzleWorld(listener, dist = 1.25) {
    const w = this.viewWeapon;
    if (w && w.muzzle) {
      this.vmCamera.updateMatrixWorld(true);
      w.root.updateMatrixWorld(true);
      const ndc = new THREE.Vector3().setFromMatrixPosition(w.muzzle.matrixWorld).project(this.vmCamera);
      if (Number.isFinite(ndc.x) && Number.isFinite(ndc.y) && ndc.z < 1) {
        this.camera.updateMatrixWorld(true);
        const camPos = new THREE.Vector3().setFromMatrixPosition(this.camera.matrixWorld);
        const far = new THREE.Vector3(
          clamp(ndc.x, -1, 1), clamp(ndc.y, -1, 1), 0.5
        ).unproject(this.camera);
        const dir = far.sub(camPos).normalize();
        return camPos.add(dir.multiplyScalar(dist));
      }
    }
    // Fallback (no viewmodel): right-hand side of the camera forward axis.
    const yaw = listener ? listener.yaw : 0;
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const lx = listener ? listener.x : 0, lz = listener ? listener.z : 0;
    return new THREE.Vector3(lx + fx * dist + rx * 0.16, EYE_HEIGHT - 0.14, lz + fz * dist + rz * 0.16);
  }

  renderShot(ev, listener) {
    const isSelf = ev.pid === this.selfId;
    const turretPid = String(ev.pid).startsWith('turret:');
    let ox = ev.ox, oz = ev.oz, ex = ev.ex, ez = ev.ez;
    let oy = Number.isFinite(ev.oy) ? ev.oy : 1.35;
    let ey = Number.isFinite(ev.ey) ? ev.ey : 1.05;
    let selfMuzzle = null;
    if (isSelf && listener) {
      // Start the tracer / flash at the actual animated viewmodel barrel.
      selfMuzzle = this.getMuzzleWorld(listener, 1.25);
      ox = selfMuzzle.x; oy = selfMuzzle.y; oz = selfMuzzle.z;
    }
    if (turretPid) oy = 2.35;
    // Tracer
    const tracer = this.tracers.find((t) => t.life <= 0) || this.tracers[0];
    _v1.set(ox, oy, oz);
    _v2.set(ex, ey, ez);
    const dir = _v2.clone().sub(_v1);
    const len = dir.length();
    if (len > 0.05) {
      tracer.mesh.position.copy(_v1).add(_v2).multiplyScalar(0.5);
      tracer.mesh.quaternion.setFromUnitVectors(Y_AXIS, dir.clone().normalize());
      const thick = ev.w === 'rail' ? 1.5 : ev.w === 'scatter' ? 0.8 : ev.w === 'turret' ? 1.2 : 1.0;
      tracer.mesh.scale.set(thick, len, thick);
      tracer.life = tracer.maxLife;
      tracer.mat.opacity = turretPid ? 0.75 : 1;
      tracer.mesh.visible = true;
    }
    // Muzzle light + flash
    const peak = this.opts.photosensitivity ? 8 : 48;
    this.muzzlePeak = isSelf ? peak : peak * 0.65;
    this.muzzleTime = 0.075;
    if (isSelf && listener) {
      const mp = selfMuzzle || this.getMuzzleWorld(listener, 1.25);
      this.muzzleLight.position.copy(mp);
      this.worldMuzzleFlash.position.copy(mp);
      this.worldMuzzleFlash.scale.setScalar(0.30);
    } else {
      this.muzzleLight.position.set(ox, oy, oz);
      this.worldMuzzleFlash.position.set(ox, oy, oz);
      this.worldMuzzleFlash.scale.setScalar(turretPid ? 0.38 : 0.30);
    }
    this.worldMuzzleFlash.visible = true;
    this.worldMuzzleFlash.material.opacity = 1;
    this.worldMuzzleFlash.material.rotation = Math.random() * 6.28;
    // Muzzle smoke
    if (!this.opts.photosensitivity) this.spawnBurst(ox, oz, 'smoke', oy, 1);
    // Self: weapon recoil, casing, viewmodel flash
    if (isSelf) {
      const kick = ev.w === 'scatter' ? 0.95 : ev.w === 'rail' ? 0.85 : ev.w === 'sidearm' ? 0.5 : 0.3;
      this.recoil = Math.min(1.5, this.recoil + kick);
      this.vmKick = 1;
      if (this.viewWeapon) {
        this.viewWeapon.recoil = 1;
        this.viewWeapon.flashT = ev.w === 'rail' ? 0.09 : 0.06;
        this.viewWeapon.flash.visible = true;
        this.viewWeapon.flash.rotation.z = Math.random() * 6.28;
      }
      if (listener) this.spawnCasing(null, listener);
    } else {
      // remote muzzle flash could be brief world sprite already placed
    }
    if (turretPid) {
      const tid = String(ev.pid).slice(7);
      const t = this.turrets.find((tt) => tt.id === tid);
      if (t) {
        t.flashT = 0.085;
        t.flash.visible = true;
        t.flash.rotation.z = Math.random() * 6.28;
      }
    }
    // World impact sparks (walls, floor, ceiling)
    if (ev.hit && ev.hit !== 'enemy' && ev.hit !== 'player') {
      this.spawnBurst(ex, ez, 'spark', ey, 9);
    }
  }

  spawnImpact(x, z, kind, y = 1.05) {
    if (kind === 'blood') {
      this.spawnBurst(x, z, 'blood', y, 9);
      // Nearest enemy flinch
      let best = null, bestD = 1.6;
      for (const e of this.enemies.values()) {
        const d = Math.hypot(e.group.position.x - x, e.group.position.z - z);
        if (d < bestD) { bestD = d; best = e; }
      }
      if (best) best.hit = 1;
      void bestD;
    } else {
      this.spawnBurst(x, z, 'spark', y, 8);
    }
  }

  killEnemy(id, x, z, type) {
    const entry = this.enemies.get(id);
    const px = entry ? entry.group.position.x : x;
    const pz = entry ? entry.group.position.z : z;
    const etype = entry ? entry.type : type;
    if (entry) {
      this.scene.remove(entry.group);
      this.disposeGroup(entry.group);
      this.enemies.delete(id);
    }
    if (px === undefined || Number.isNaN(px)) return;
    void etype;
    this.spawnBurst(px, pz, 'blood', 1.1, 14);
    this.spawnBloodDecal(px, pz, 1.05);
    this.spawnGobs(px, pz, 0.95, 7);
    this.camShake(0.14);
  }

  // ---------------- frame update ----------------
  update(dt, time, cam, snap) {
    dt = Math.min(dt, 0.06);
    this.lastTime = time;
    this.nowLocal = performance.now();
    if (snap) this.snap = snap;

    // ---- camera + shake + head bob ----
    const speed = cam.speed || 0;
    const moving = Math.min(1, speed / 3.2);
    this.bobPhase += dt * (3.0 + speed * 1.6);
    this.recoil *= Math.exp(-dt * 13);
    this.shake = Math.max(0, this.shake - dt * 2.8);
    // ADS: smooth transition into a modest zoom (76° -> 58° FOV).
    const adsTarget = cam.ads ? 1 : 0;
    this.adsAmt += (adsTarget - this.adsAmt) * Math.min(1, dt * 12);
    if (this.adsAmt < 0.001) this.adsAmt = 0;
    const targetFov = 76 - 18 * this.adsAmt;
    if (Math.abs(this.camera.fov - targetFov) > 0.01) {
      this.camera.fov = targetFov;
      this.camera.updateProjectionMatrix();
    }
    const sh = this.shake * this.shake;
    const shX = (Math.sin(time * 57.1) + Math.sin(time * 91.7)) * 0.02 * sh;
    const shY = (Math.sin(time * 63.3) + Math.sin(time * 107.9)) * 0.022 * sh;
    const shRoll = Math.sin(time * 49.7) * 0.03 * sh;
    const bobY = Math.sin(this.bobPhase * 2) * 0.022 * moving;
    const bobRoll = Math.sin(this.bobPhase) * 0.006 * moving;
    this.camera.position.set(
      cam.x + shX,
      EYE_HEIGHT + bobY + shY,
      cam.z + shY * 0.6
    );
    this.camera.rotation.set(
      cam.pitch + this.recoil * 0.02 + shX * 0.4,
      cam.yaw + shY * 0.4,
      bobRoll + shRoll + this.recoil * 0.004
    );

    // ---- flashlight ----
    const fx = -Math.sin(cam.yaw) * Math.cos(cam.pitch);
    const fy = Math.sin(cam.pitch);
    const fz = -Math.cos(cam.yaw) * Math.cos(cam.pitch);
    const rx = Math.cos(cam.yaw), rz = -Math.sin(cam.yaw);
    this.flash.position.set(cam.x + rx * 0.14, EYE_HEIGHT - 0.10, cam.z + rz * 0.14);
    this.flash.target.position.set(cam.x + fx * 16, EYE_HEIGHT + fy * 16, cam.z + fz * 16);
    let lampMul = 1;
    if (!cam.lampOn) lampMul = 0;
    else if (cam.lampHack) {
      const fl = (Math.sin(time * 31) + Math.sin(time * 17.3)) > 0.3 ? 1 : 0.12;
      lampMul = fl * 0.75;
    }
    const flashBase = this.opts.photosensitivity ? 9 : 12;
    this.flash.intensity = flashBase * lampMul;
    this.flash.distance = cam.lampRange || 38;

    // ---- dust motes follow camera ----
    if (this.dust) {
      const arr = this.dust.geometry.attributes.position.array;
      const cx = cam.x, cz = cam.z;
      for (let i = 0; i < this.dustN; i++) {
        const sd = this.dustSeeds[i];
        let px = arr[i * 3] + sd.vx * dt;
        let py = arr[i * 3 + 1] + sd.vy * dt;
        let pz = arr[i * 3 + 2] + sd.vz * dt;
        // keep cloud centred on camera with wrapping
        if (px - cx > 7) px -= 14; else if (px - cx < -7) px += 14;
        if (pz - cz > 7) pz -= 14; else if (pz - cz < -7) pz += 14;
        if (py > 3.1) py -= 2.9; else if (py < 0.18) py += 2.9;
        arr[i * 3] = px; arr[i * 3 + 1] = py; arr[i * 3 + 2] = pz;
      }
      this.dust.geometry.attributes.position.needsUpdate = true;
      this.dust.material.opacity = 0.22 * (0.65 + 0.35 * lampMul);
    }

    // ---- power-state materials/lights ----
    const pow = snap ? snap.pw : this.pow;
    const overload = !!(snap && snap.cd >= 0);
    this.overload = overload;
    const ahead = Math.min(1, dt * 7);
    const SC = this.stateColors;
    for (let s = 0; s < SECTOR_DEFS.length; s++) {
      const mats = this.sectorMats[s];
      const online = !!pow[s];
      const st = overload && online ? SC.over : online ? SC.on : SC.off;
      mats.wall.color.lerp(st.wall, ahead);
      mats.floor.color.lerp(st.floor, ahead);
      mats.ceil.color.lerp(st.ceil, ahead);
      mats.trim.color.lerp(st.trim, ahead);
      const stripMat = mats.strip;
      if (!online) {
        stripMat.color.lerp(SC.off.strip, ahead);
      } else if (overload) {
        const k = this.opts.photosensitivity ? 0.75 : 0.6 + 0.4 * Math.sin(time * 9 + s);
        stripMat.color.setRGB(1.0, 0.18 + 0.08 * k, 0.12).multiplyScalar(1.1 + 1.8 * k);
      } else {
        stripMat.color.lerp(SC.on.strip, ahead);
      }
      mats.halo.color.copy(stripMat.color).multiplyScalar(0.42);
      const light = this.sectorLights[s];
      if (!online) {
        light.intensity += (0 - light.intensity) * ahead;
      } else if (overload) {
        const pulse = this.opts.photosensitivity ? 0.75 : 0.65 + 0.35 * Math.sin(time * 7 + s);
        light.color.setHex(0xff5a42);
        light.intensity += (42 * pulse - light.intensity) * ahead;
      } else {
        light.color.setHex(0xfff1df);
        light.intensity += (40 - light.intensity) * ahead;
      }
    }

    // ---- reactor ----
    if (this.reactorModel) {
      const rm = this.reactorModel;
      for (let i = 0; i < rm.rings.length; i++) {
        rm.rings[i].rotation.y += dt * rm.ringsSpin[i];
      }
      let pulse;
      if (overload) {
        pulse = this.opts.photosensitivity ? 0.8 : 0.65 + 0.35 * Math.sin(time * 12);
        rm.stripMat.color.copy(this.reactorOverStrip).multiplyScalar(0.65 + 0.45 * pulse);
        rm.coreMat.color.setRGB(2.8 * pulse, 0.55 * pulse, 0.35 * pulse);
        rm.outerMat.color.setRGB(1.7 * pulse, 0.35 * pulse, 0.22 * pulse);
        rm.outerMat.opacity = 0.14 + 0.07 * pulse;
        this.reactorLight.color.setHex(0xff3a2a);
        this.reactorLight.intensity = 46 + 26 * pulse;
      } else {
        pulse = 0.85 + 0.15 * Math.sin(time * 2.6);
        rm.stripMat.color.copy(this.reactorNormalStrip).multiplyScalar(0.85 + 0.2 * pulse);
        rm.coreMat.color.setRGB(0.45 * pulse, 2.5 * pulse, 3.1 * pulse);
        rm.outerMat.color.setRGB(0.25 * pulse, 1.4 * pulse, 1.9 * pulse);
        rm.outerMat.opacity = 0.15 + 0.05 * pulse;
        this.reactorLight.color.setHex(0x33d8e8);
        this.reactorLight.intensity = 34 + 10 * pulse;
      }
    }

    // ---- shuttle interior ----
    if (this.shuttleModel) {
      const sm = this.shuttleModel;
      const pulse = 1.55 + 0.12 * Math.sin(time * 1.8);
      for (const m of sm.glowMats || []) m.color.setRGB(pulse, pulse * 1.03, pulse * 1.1);
      const sd = this.snap && Number.isInteger(this.shuttleDoorIndex) ? !!this.snap.dr?.[this.shuttleDoorIndex] : false;
      this.shuttleDoorOpen = sd;
      if (sm.beaconMat) {
        const bk = sd ? 1.8 : ((Math.sin(time * 4.2) > 0.55) ? 2.6 : 0.35);
        sm.beaconMat.color.setHex(sd ? 0x44ff88 : 0xff3b28).multiplyScalar(bk);
      }
      this.shuttleLight.intensity = (this.opts.photosensitivity ? 14 : 17) + (this.opts.photosensitivity ? 0 : Math.sin(time * 2.1) * 1.2);
    }

    // ---- doors ----
    if (snap && snap.dr) {
      for (let i = 0; i < this.doors.length; i++) {
        const d = this.doors[i];
        const open = !!snap.dr[i];
        d.open = open;
        const target = open ? 1 : 0;
        d.openAmt += (target - d.openAmt) * Math.min(1, dt * 9);
        for (const p of d.panels) {
          p.pivot.position.z = p.sign * d.openAmt * 1.16;
        }
        if (open) d.ledMat.color.setHex(0x3fe88f).multiplyScalar(2.2);
        else d.ledMat.color.setHex(0xff3a2a).multiplyScalar(2.1);
      }
    }

    // ---- breakers ----
    for (const b of this.breakers) {
      const on = !!pow[b.sector];
      b.powered = on;
      const target = on ? 0.62 : -0.5;
      b.leverAngle += (target - b.leverAngle) * Math.min(1, dt * 7);
      b.leverPivot.rotation.x = b.leverAngle;
      if (on) b.ledMat.color.setHex(0x44ff88).multiplyScalar(2.2);
      else b.ledMat.color.setHex(0xff3a2a).multiplyScalar(2.0);
    }

    // ---- terminals ----
    for (const t of this.terminals) {
      const off = this.disabledTerminals.has(t.id) || t.disabled;
      const wantMap = off ? this.tex.screenRed : this.tex.screen;
      if (t.screenMat.map !== wantMap) t.screenMat.map = wantMap;
      const flick = 0.92 + 0.08 * Math.sin(time * 21 + t.id.charCodeAt(t.id.length - 1));
      if (off) t.screenMat.color.setRGB(0.75 * flick, 0.55 * flick, 0.5 * flick);
      else t.screenMat.color.setRGB(1.55 * flick, 1.55 * flick, 1.55 * flick);
      if (t.fan) t.fan.rotation.z += dt * (off ? 0.6 : 7.5);
    }

    // ---- containers ----
    for (const c of this.containers.values()) {
      if (c.isDynamic) continue;
      if (!c.isDynamic) {
        const powered = !!pow[c.sector === 5 ? 4 : c.sector];
        const opened = this.openedContainers.has(c.id) || c.opened;
        let targetColor, targetOpen;
        if (opened) { targetColor = 0x1c1f24; targetOpen = 1; }
        else if (!powered) { targetColor = c.isArmory ? 0x0d2a2e : 0x3a2a10; targetOpen = 0; }
        else { targetColor = c.isArmory ? 0x22d6e0 : 0xe0a020; targetOpen = 0; }
        c.stripMat.color.setHex(targetColor);
        if (c.isArmory) c.stripMat.color.multiplyScalar(opened ? 0.6 : powered ? 2.4 : 0.8);
        else c.stripMat.color.multiplyScalar(opened ? 0.6 : powered ? 2.4 : 0.8);
        c.openAmt += (targetOpen - c.openAmt) * Math.min(1, dt * 8);
        for (const p of c.panels) p.pivot.rotation.y = p.sign * c.openAmt * 1.55;
      }
    }
    // dynamic container glow pulse
    for (const c of this.dynamicContainers.values()) {
      if (c.glowSprite) {
        const s = 0.30 + 0.05 * Math.sin(time * 3.4 + (c.wx || 0));
        c.glowSprite.scale.set(s, s, 1);
        c.glowSprite.material.opacity = 0.38 + 0.14 * Math.sin(time * 3.4 + (c.wz || 0));
      }
    }

    // ---- turrets ----
    if (snap && snap.tu) {
      for (let i = 0; i < this.turrets.length; i++) {
        const t = this.turrets[i];
        const st = snap.tu[i];
        if (!st) continue;
        t.online = !!st[0] && !!st[1];
        if (t.online) {
          t.ledMat.color.setHex(0x44ff88).multiplyScalar(2.2);
          t.sensorMat.color.setHex(0xff5a3c).multiplyScalar(2.4);
        } else {
          t.ledMat.color.setHex(0x551111);
          t.sensorMat.color.setHex(0x5a1410);
        }
        const tid = st[2];
        let tx = null, tz = null;
        if (t.online && tid !== '' && tid !== null && tid !== undefined) {
          if (typeof tid === 'number') {
            const en = this.enemies.get(tid);
            if (en) { tx = en.group.position.x; tz = en.group.position.z; }
          } else {
            const rp = this.remotePlayers.get(tid);
            if (rp) { tx = rp.group.position.x; tz = rp.group.position.z; }
            else if (tid === this.selfId) { tx = cam.x; tz = cam.z; }
          }
        }
        if (tx !== null) {
          const want = Math.atan2(tx - t.wx, tz - t.wz) - t.baseRot;
          const cur = t.barrelPivot.rotation.y;
          t.barrelPivot.rotation.y = cur + angleDiff(want, cur) * Math.min(1, dt * 10);
          t.barrelPivot.rotation.x += (0 - t.barrelPivot.rotation.x) * Math.min(1, dt * 6);
        } else if (t.online) {
          const scan = Math.sin(time * 0.55 + i * 1.7) * 0.55;
          const cur = t.barrelPivot.rotation.y;
          t.barrelPivot.rotation.y = cur + angleDiff(scan, cur) * Math.min(1, dt * 1.8);
          t.barrelPivot.rotation.x += (Math.sin(time * 1.1 + i) * 0.07 - t.barrelPivot.rotation.x) * Math.min(1, dt * 2);
        } else {
          t.barrelPivot.rotation.x += (0.35 - t.barrelPivot.rotation.x) * Math.min(1, dt * 2);
          t.barrelPivot.rotation.y *= Math.max(0, 1 - dt * 3);
        }
        // flash decay
        if (t.flashT > 0) {
          t.flashT -= dt;
          t.flashMat.opacity = Math.max(0, t.flashT / 0.085);
          t.flash.visible = t.flashT > 0;
          t.barrelPivot.position.z = 0.18 - Math.max(0, t.flashT / 0.085) * 0.045;
        } else {
          t.flash.visible = false;
          t.barrelPivot.position.z += (0.18 - t.barrelPivot.position.z) * Math.min(1, dt * 10);
        }
      }
    }

    // ---- lever ----
    if (this.leverModel) {
      const lm = this.leverModel;
      const doorOpen = !!(snap && Number.isInteger(this.shuttleDoorIndex) && snap.dr && snap.dr[this.shuttleDoorIndex]);
      const target = overload ? 0.75 : doorOpen ? 0.18 : -0.45;
      this.leverArmed += (target - this.leverArmed) * Math.min(1, dt * 6);
      lm.leverPivot.rotation.x = this.leverArmed;
      if (overload || doorOpen) lm.ledMat.color.setHex(0x44ff88).multiplyScalar(2.4);
      else lm.ledMat.color.setHex(0xff3a2a).multiplyScalar(2.0);
      const wantMap = overload ? this.tex.screenRed : this.tex.screen;
      if (lm.screenMat.map !== wantMap) lm.screenMat.map = wantMap;
      const flick = 0.9 + 0.1 * Math.sin(time * 17);
      lm.screenMat.color.setRGB(1.4 * flick, 1.4 * flick, 1.4 * flick);
    }

    // Moss pulse
    for (const m of this.mossClusters) {
      m.group.scale.setScalar(1 + 0.022 * Math.sin(time * 1.4 + m.phase));
    }

    // ---- entities ----
    const renderTime = this.nowLocal - 110;
    for (const entry of this.enemies.values()) {
      const s = sampleBuf(entry.samples, renderTime);
      if (!s) continue;
      const dx = s.x - entry.lastX, dz = s.z - entry.lastZ;
      const rawSpeed = Math.hypot(dx, dz) / Math.max(dt, 1e-3);
      entry.speed += (Math.min(12, rawSpeed) - entry.speed) * Math.min(1, dt * 8);
      entry.lastX = s.x; entry.lastZ = s.z;
      entry.group.position.set(s.x, s.y || 0, s.z);
      entry.group.rotation.y = s.yaw;
      if (entry.fresh) {
        entry.fresh = false;
        if (Math.hypot(s.x - cam.x, s.z - cam.z) < 22) this.spawnBurst(s.x, s.z, 'dust', 0.5, 4);
      }
      entry.attack = Math.max(0, entry.attack - dt * 1.7);
      entry.hit = Math.max(0, entry.hit - dt * 5);
      entry.rig.anim(dt, time, { speed: entry.speed, attack: entry.attack, hit: entry.hit, leap: s.act || 0 });
      // subtle flinch scale
      const hitK = entry.hit * 0.06;
      entry.group.scale.setScalar(1 + hitK);
    }
    for (const [id, entry] of this.remotePlayers) {
      const s = sampleBuf(entry.samples, renderTime);
      entry.group.visible = entry.alive;
      if (!s) continue;
      const dx = s.x - entry.lastX, dz = s.z - entry.lastZ;
      const rawSpeed = Math.hypot(dx, dz) / Math.max(dt, 1e-3);
      entry.speed += (Math.min(9, rawSpeed) - entry.speed) * Math.min(1, dt * 8);
      entry.lastX = s.x; entry.lastZ = s.z;
      entry.group.position.set(s.x, 0, s.z);
      entry.group.rotation.y = s.yaw;
      entry.rig.anim(dt, time, { speed: entry.speed, alive: entry.alive });
      entry.group.visible = entry.alive;
    }

    // ---- tracers ----
    for (const t of this.tracers) {
      if (t.life > 0) {
        t.life -= dt;
        t.mat.opacity = Math.max(0, t.life / t.maxLife);
        if (t.life <= 0) { t.mesh.visible = false; t.mat.opacity = 0; }
      }
    }
    // ---- particles ----
    for (const p of this.particles) {
      if (!p.active) continue;
      p.life -= dt;
      if (p.life <= 0) { p.active = false; p.sp.visible = false; continue; }
      const t = 1 - p.life / p.maxLife;
      const damp = Math.max(0, 1 - p.drag * dt);
      p.vx *= damp; p.vz *= damp; p.vy = p.vy * damp - p.grav * dt;
      p.sp.position.x += p.vx * dt;
      p.sp.position.y += p.vy * dt;
      p.sp.position.z += p.vz * dt;
      if (p.sp.position.y < 0.03) { p.sp.position.y = 0.03; p.vy = Math.abs(p.vy) * 0.15; }
      p.rot += p.spin * dt;
      p.sp.material.rotation = p.rot;
      const sz = lerp(p.size0, p.size1, t);
      p.sp.scale.setScalar(sz);
      const fade = p.add ? (1 - t * t) : Math.sin(Math.min(1, (1 - t) * 2.2) * Math.PI * 0.5);
      p.sp.material.opacity = Math.max(0, p.op0 * fade * (1 - Math.max(0, t - 0.55) / 0.45));
    }
    // ---- gibs ----
    for (const g of this.gibs) {
      if (!g.active) continue;
      g.life -= dt;
      if (g.life <= 0) { g.active = false; g.mesh.visible = false; continue; }
      g.vy -= 15 * dt;
      g.mesh.position.x += g.vx * dt;
      g.mesh.position.y += g.vy * dt;
      g.mesh.position.z += g.vz * dt;
      if (g.mesh.position.y < 0.09) {
        g.mesh.position.y = 0.09;
        if (g.bounces < 1) {
          g.vy = Math.abs(g.vy) * 0.32;
          g.vx *= 0.55; g.vz *= 0.55;
          g.sx *= 0.6; g.sy *= 0.6; g.sz *= 0.6;
          g.bounces++;
        } else {
          g.vy = 0; g.vx *= 0.8; g.vz *= 0.8; g.sx = 0; g.sy = 0; g.sz = 0;
        }
      }
      g.mesh.rotation.x += g.sx * dt; g.mesh.rotation.y += g.sy * dt; g.mesh.rotation.z += g.sz * dt;
      const fade = Math.min(1, g.life / 0.45);
      g.mesh.scale.setScalar(g.scale * fade);
    }
    // ---- casings ----
    for (const c of this.casings) {
      if (!c.active) continue;
      c.life -= dt;
      if (c.life <= 0) { c.active = false; c.mesh.visible = false; continue; }
      c.vy -= 14 * dt;
      c.mesh.position.x += c.vx * dt;
      c.mesh.position.y += c.vy * dt;
      c.mesh.position.z += c.vz * dt;
      if (c.mesh.position.y < 0.025) {
        c.mesh.position.y = 0.025;
        if (c.bounces < 2) {
          c.vy = Math.abs(c.vy) * 0.35;
          c.vx *= 0.6; c.vz *= 0.6;
          c.rx *= 0.5; c.ry *= 0.5; c.rz *= 0.5;
          c.bounces++;
        } else { c.vy = 0; c.vx *= 0.7; c.vz *= 0.7; c.rx = 0; c.ry = 0; c.rz = 0; }
      }
      c.mesh.rotation.x += c.rx * dt; c.mesh.rotation.y += c.ry * dt; c.mesh.rotation.z += c.rz * dt;
    }

    // ---- muzzle flash decay ----
    if (this.muzzleTime > 0) {
      this.muzzleTime -= dt;
      const k = Math.max(0, this.muzzleTime / 0.075);
      this.muzzleLight.intensity = this.muzzlePeak * k;
      this.vmMuzzleLight.intensity = (this.opts.photosensitivity ? 0.6 : 2.2) * k;
      this.worldMuzzleFlash.material.opacity = k;
      if (this.muzzleTime <= 0) {
        this.muzzleLight.intensity = 0;
        this.vmMuzzleLight.intensity = 0;
        this.worldMuzzleFlash.visible = false;
      }
    }

    // ---- viewmodel ----
    const w = this.viewWeapon;
    if (w) {
      w.recoil = Math.max(0, w.recoil - dt * 8.5);
      if (w.flashT > 0) {
        w.flashT -= dt;
        w.flash.visible = true;
        w.flashMat.opacity = Math.max(0, w.flashT / 0.06) * (this.opts.photosensitivity ? 0.55 : 1);
      } else {
        w.flash.visible = false;
        w.flashMat.opacity = 0;
      }
      if (w.slide) w.slide.position.z = -0.065 + w.recoil * 0.032;
      if (w.pump) w.pump.position.z = -0.34 + w.recoil * 0.075;

      // look sway (smoothed)
      const dyaw = angleDiff(cam.yaw, this.lastYaw);
      const dpitch = cam.pitch - this.lastPitch;
      this.lastYaw = cam.yaw; this.lastPitch = cam.pitch;
      const tx = clamp(-dyaw * 1.7, -0.045, 0.045);
      const ty = clamp(dpitch * 1.9, -0.035, 0.035);
      this.vmSwayX += (tx - this.vmSwayX) * Math.min(1, dt * 11);
      this.vmSwayY += (ty - this.vmSwayY) * Math.min(1, dt * 11);
      const sprintTarget = cam.sprinting && moving > 0.35 ? 1 : 0;
      this.vmSprint += (sprintTarget - this.vmSprint) * Math.min(1, dt * 7);
      const mv = Math.min(1, speed / 3.0);
      this.vmBob += dt * (2.2 + speed * 1.75);
      const bx = Math.sin(this.vmBob) * 0.011 * mv;
      const by = Math.abs(Math.sin(this.vmBob * 2)) * 0.0095 * mv + Math.sin(time * 1.65) * 0.0028;
      const kick = w.recoil;
      const base = w.basePos, rot = w.baseRot;
      const ads = this.adsAmt;
      const swayScale = 1 - ads * 0.72;
      w.root.position.set(
        base[0] - ads * 0.225 + (bx + this.vmSwayX * 0.65 - this.vmSprint * 0.035) * swayScale,
        base[1] + ads * 0.060 + (by + this.vmSwayY * 0.55 - this.vmSprint * 0.055) * swayScale,
        base[2] - ads * 0.035 + kick * 0.055
      );
      w.root.rotation.set(
        rot[0] + kick * 0.11 + (this.vmSwayY * 1.3 - this.vmSprint * 0.12) * swayScale - ads * 0.015,
        rot[1] + (this.vmSwayX * 1.9 + this.vmSprint * 0.26) * swayScale + ads * 0.01,
        rot[2] + (Math.sin(this.vmBob) * 0.014 * mv + this.vmSwayX * 0.9 + this.vmSprint * 0.14) * swayScale
      );
      // put the point light near the weapon muzzle so flashes wrap the gun
      if (w.muzzle) {
        w.root.updateMatrixWorld(true);
        _v1.setFromMatrixPosition(w.muzzle.matrixWorld);
        this.vmMuzzleLight.position.copy(_v1);
      }
    }

    // ---- flares ----
    const nowMs = Date.now();
    for (let i = this.flares.length - 1; i >= 0; i--) {
      const f = this.flares[i];
      if (nowMs > f.until) {
        this.scene.remove(f.group); this.scene.remove(f.light);
        this.flares.splice(i, 1);
      } else {
        const rem = (f.until - nowMs) / 1000;
        const flick = 0.82 + 0.18 * Math.sin(time * 23 + i * 1.7) * Math.sin(time * 7.3 + i);
        f.light.intensity = Math.min(34, rem * 7 + 7) * flick;
        f.coreMat.color.setHex(0x8ef0ff).multiplyScalar(2.4 + flick * 1.4);
        f.spriteMat.opacity = 0.55 + 0.3 * flick;
        f.sprite.scale.setScalar(1.25 + 0.35 * flick);
      }
    }

    this.renderFrame(time);
  }

  // ---------------- post-processing render ----------------
  renderFrame(time) {
    const r = this.renderer;
    // Scene to HDR target
    r.setRenderTarget(this.rtScene);
    r.autoClear = true;
    r.clear();
    r.render(this.scene, this.camera);
    // Viewmodel overlay (depth cleared, colour preserved)
    r.autoClear = false;
    r.clearDepth();
    r.render(this.vmScene, this.vmCamera);
    r.autoClear = true;

    // Bright extraction -> half-res bloom
    r.setRenderTarget(this.rtBloomA);
    this.postQuad.material = this.brightMat;
    this.brightMat.uniforms.tScene.value = this.rtScene.texture;
    r.render(this.postScene, this.postCam);
    // Separable blur, two iterations
    this.postQuad.material = this.blurMat;
    for (let i = 0; i < 2; i++) {
      this.blurMat.uniforms.tInput.value = this.rtBloomA.texture;
      this.blurMat.uniforms.uDir.value.set(1 / this.bloomW, 0);
      r.setRenderTarget(this.rtBloomB);
      r.render(this.postScene, this.postCam);
      this.blurMat.uniforms.tInput.value = this.rtBloomB.texture;
      this.blurMat.uniforms.uDir.value.set(0, 1 / this.bloomH);
      r.setRenderTarget(this.rtBloomA);
      r.render(this.postScene, this.postCam);
    }

    // Composite to canvas
    r.setRenderTarget(null);
    this.postQuad.material = this.compositeMat;
    const u = this.compositeMat.uniforms;
    u.tScene.value = this.rtScene.texture;
    u.tBloom.value = this.rtBloomA.texture;
    u.uTime.value = time;
    u.uRes.value.set(this.pixelW, this.pixelH);
    u.uBloom.value = this.opts.photosensitivity ? 0.40 : 0.55;
    r.render(this.postScene, this.postCam);
  }
}
