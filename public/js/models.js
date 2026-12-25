// Procedural high-detail models, rigs and animation helpers for Hull Punch.
// Everything is assembled from primitives + procedural PBR materials, with
// hierarchical joints so entities and viewmodels can be animated cheaply.
import * as THREE from '../vendor/three.module.js';
import { TILE, WALL_H } from '/shared/constants.js';
import { RNG } from '/shared/rng.js';
import { createXenomorphRig } from './xenomorph.js';
import { createLatchlingRig } from './latchling.js';

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const X_AXIS = new THREE.Vector3(1, 0, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();

function round3(v) { return Math.round(v * 1000) / 1000; }

export class ModelKit {
  constructor(tex) {
    this.tex = tex;
    this.geoCache = new Map();
    this.mats = this.buildMaterials();
  }

  // ---------------- geometry cache ----------------
  geo(key, make) {
    let g = this.geoCache.get(key);
    if (!g) { g = make(); this.geoCache.set(key, g); }
    return g;
  }
  box(w, h, d) { const k = `b:${round3(w)},${round3(h)},${round3(d)}`; return this.geo(k, () => new THREE.BoxGeometry(w, h, d)); }
  cyl(rt, rb, h, seg = 10, open = false) {
    const k = `c:${round3(rt)},${round3(rb)},${round3(h)},${seg},${open ? 1 : 0}`;
    return this.geo(k, () => new THREE.CylinderGeometry(rt, rb, h, seg, 1, open));
  }
  sphere(r, ws = 12, hs = 8) { const k = `s:${round3(r)},${ws},${hs}`; return this.geo(k, () => new THREE.SphereGeometry(r, ws, hs)); }
  capsule(r, len, cap = 4, rad = 8) { const k = `p:${round3(r)},${round3(len)},${cap},${rad}`; return this.geo(k, () => new THREE.CapsuleGeometry(r, len, cap, rad)); }
  cone(r, h, seg = 10) { const k = `k:${round3(r)},${round3(h)},${seg}`; return this.geo(k, () => new THREE.ConeGeometry(r, h, seg)); }
  torus(r, tube, rs = 10, ts = 22, arc = Math.PI * 2) {
    const k = `t:${round3(r)},${round3(tube)},${rs},${ts},${round3(arc)}`;
    return this.geo(k, () => new THREE.TorusGeometry(r, tube, rs, ts, arc));
  }
  plane(w, h) { const k = `pl:${round3(w)},${round3(h)}`; return this.geo(k, () => new THREE.PlaneGeometry(w, h)); }
  ico(r, detail = 0) { const k = `i:${round3(r)},${detail}`; return this.geo(k, () => new THREE.IcosahedronGeometry(r, detail)); }

  add(parent, geo, mat, pos = [0, 0, 0], rot = [0, 0, 0], scale = [1, 1, 1], opts = {}) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(pos[0], pos[1], pos[2]);
    m.rotation.set(rot[0], rot[1], rot[2]);
    m.scale.set(scale[0], scale[1], scale[2]);
    m.castShadow = opts.cast !== false;
    m.receiveShadow = opts.receive !== false;
    if (opts.renderOrder !== undefined) m.renderOrder = opts.renderOrder;
    parent.add(m);
    return m;
  }
  pivot(parent, pos = [0, 0, 0], rot = [0, 0, 0], name = '') {
    const g = new THREE.Group();
    g.position.set(pos[0], pos[1], pos[2]);
    g.rotation.set(rot[0], rot[1], rot[2]);
    if (name) g.name = name;
    parent.add(g);
    return g;
  }
  limb(parent, a, b, r, mat, plateMat = null, plateScale = 0.55, seg = 8) {
    _v1.set(a[0], a[1], a[2]); _v2.set(b[0], b[1], b[2]);
    const dir = _v2.clone().sub(_v1);
    const len = dir.length();
    const g = new THREE.Group();
    g.position.copy(_v1).add(_v2).multiplyScalar(0.5);
    g.quaternion.setFromUnitVectors(Y_AXIS, dir.clone().normalize());
    parent.add(g);
    const cap = new THREE.Mesh(this.capsule(r, Math.max(0.02, len - r * 2), 4, seg), mat);
    cap.castShadow = true; cap.receiveShadow = true;
    g.add(cap);
    if (plateMat) {
      const pl = new THREE.Mesh(this.box(r * 2.05, len * plateScale, r * 2.15), plateMat);
      pl.position.y = len * 0.1;
      pl.castShadow = true; pl.receiveShadow = true;
      g.add(pl);
      const stripe = new THREE.Mesh(this.box(r * 2.12, len * 0.12, r * 1.3), this.mats.steelDark);
      stripe.position.set(0, len * 0.16, -r * 0.45);
      stripe.castShadow = true;
      g.add(stripe);
    }
    return g;
  }

  // ---------------- materials ----------------
  buildMaterials() {
    const t = this.tex;
    const pbr = (set, {
      metalness = 0.55, roughness = 1, color = 0xffffff, envMapIntensity = 0.55,
      normalScale = 1, side = THREE.FrontSide, transparent = false, opacity = 1,
      emissive = null, emissiveIntensity = 0, vertexColors = false,
    } = {}) => new THREE.MeshStandardMaterial({
      map: set.map, normalMap: set.normalMap, roughnessMap: set.roughnessMap,
      metalness, roughness, color, envMapIntensity,
      normalScale: new THREE.Vector2(normalScale, normalScale),
      side, transparent, opacity, vertexColors,
      emissive: emissive ?? 0x000000, emissiveIntensity,
    });
    const glow = (hex, mul = 2.6) => {
      const m = new THREE.MeshBasicMaterial({ color: 0xffffff });
      m.color.setHex(hex).multiplyScalar(mul);
      return m;
    };
    const solid = (hex, opts = {}) => new THREE.MeshStandardMaterial({
      color: hex, roughness: opts.roughness ?? 0.72, metalness: opts.metalness ?? 0.15,
      envMapIntensity: opts.env ?? 0.35, side: opts.side ?? THREE.FrontSide,
    });

    const mats = {
      steel: pbr(t.steel, { metalness: 0.48, envMapIntensity: 0.3, normalScale: 0.8, color: 0xc8ced8 }),
      steelDark: pbr(t.gunmetal, { metalness: 0.78, envMapIntensity: 0.65, color: 0x9aa2ae }),
      gunmetal: pbr(t.gunmetal, { metalness: 0.44, envMapIntensity: 0.26, normalScale: 0.7, color: 0xc0c8d4 }),
      hull: pbr(t.hull, { metalness: 0.3, envMapIntensity: 0.22 }),
      reactor: pbr(t.reactor, { metalness: 0.5, envMapIntensity: 0.35 }),
      prop: pbr(t.prop, { metalness: 0.3, envMapIntensity: 0.3 }),
      accent: pbr(t.propAccent, { metalness: 0.32, envMapIntensity: 0.4 }),
      hazard: pbr(t.hazard, { metalness: 0.25, envMapIntensity: 0.35 }),
      grate: pbr(t.grate, { metalness: 0.7, envMapIntensity: 0.5, side: THREE.DoubleSide }),
      armor: pbr(t.armor, { metalness: 0.4, envMapIntensity: 0.35, color: 0xd0d6de, normalScale: 0.9 }),
      armorDark: pbr(t.armor, { metalness: 0.36, envMapIntensity: 0.22, color: 0x3d4754, normalScale: 0.75 }),
      marineBlue: pbr(t.armor, { metalness: 0.46, envMapIntensity: 0.34, color: 0x3c67a8, normalScale: 0.85 }),
      chitin: pbr(t.chitin, { metalness: 0.16, envMapIntensity: 0.25, normalScale: 0.9 }),
      chitinDark: pbr(t.chitin, { metalness: 0.2, envMapIntensity: 0.22, color: 0xb0a4b8, normalScale: 0.9 }),
      carapace: pbr(t.chitin, { metalness: 0.22, envMapIntensity: 0.25, color: 0xa89ab0, normalScale: 1.0 }),
      flesh: pbr(t.flesh, { metalness: 0.05, envMapIntensity: 0.16, normalScale: 0.95 }),
      fleshDark: pbr(t.flesh, { metalness: 0.05, envMapIntensity: 0.14, color: 0x9a8a92, normalScale: 0.95 }),
      suit: solid(0x1b2029, { roughness: 0.86, metalness: 0.12 }),
      rubber: solid(0x101216, { roughness: 0.96, metalness: 0.02, env: 0.1 }),
      polymer: solid(0x242a33, { roughness: 0.72, metalness: 0.18 }),
      bone: solid(0x948d7b, { roughness: 0.68, metalness: 0.05, env: 0.18 }),
      wood: solid(0x4a3b2a, { roughness: 0.9, metalness: 0.02, env: 0.1 }),
      cable: solid(0x14171c, { roughness: 0.84, metalness: 0.05, env: 0.1 }),
      glass: new THREE.MeshStandardMaterial({
        color: 0x0c1b24, roughness: 0.16, metalness: 0.55, envMapIntensity: 1.1,
        transparent: true, opacity: 0.62, depthWrite: false,
      }),
      glassGlow: new THREE.MeshBasicMaterial({
        color: 0x35c8e0, transparent: true, opacity: 0.35,
        blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
      }),
      hullDark: pbr(t.reactor, { metalness: 0.6, envMapIntensity: 0.55, color: 0x7a8492 }),
    };

    // Xenomorph biomechanical materials: glossy black-blue chitin, smooth skull domes,
    // sickly green Runner plates, exposed rib/tube metal-bone and wet inner maw flesh.
    const xenoTex = t.xeno || t.chitin;
    mats.xenoChitin = pbr(xenoTex, { metalness: 0.55, roughness: 0.34, envMapIntensity: 1.15, color: 0xcdd9e4, normalScale: 0.72, vertexColors: true });
    mats.xenoDark = pbr(xenoTex, { metalness: 0.52, roughness: 0.38, envMapIntensity: 1.05, color: 0x8b98a6, normalScale: 0.68, vertexColors: true });
    mats.xenoDome = pbr(xenoTex, { metalness: 0.75, roughness: 0.2, envMapIntensity: 1.3, color: 0xd0e4f2, normalScale: 0.3, vertexColors: true });
    mats.xenoGreen = pbr(xenoTex, { metalness: 0.5, roughness: 0.46, envMapIntensity: 0.85, color: 0xa8c596, normalScale: 0.72, vertexColors: true });
    mats.xenoBlade = pbr(xenoTex, { metalness: 0.82, roughness: 0.22, envMapIntensity: 1.35, color: 0xdceaf4, normalScale: 0.28, vertexColors: true });
    mats.xenoGlass = pbr(xenoTex, { metalness: 0.78, roughness: 0.17, envMapIntensity: 1.45, color: 0x9fc0a4, normalScale: 0.25, vertexColors: true });
    mats.xenoSteel = pbr(xenoTex, { metalness: 0.85, roughness: 0.24, envMapIntensity: 1.3, color: 0x93a2b0, normalScale: 0.3, vertexColors: true });
    mats.xenoBone = new THREE.MeshStandardMaterial({
      color: 0xb7a486, roughness: 0.48, metalness: 0.1, envMapIntensity: 0.5, vertexColors: true,
    });
    mats.xenoRib = pbr(t.steel, { metalness: 0.7, roughness: 0.44, envMapIntensity: 0.75, color: 0x7a8a90, normalScale: 0.45 });
    mats.xenoFlesh = pbr(t.flesh, { metalness: 0.08, roughness: 0.72, envMapIntensity: 0.35, color: 0x8a4e62, normalScale: 0.9 });
    mats.xenoTeeth = solid(0xa9a998, { roughness: 0.32, metalness: 0.28, env: 0.4 });
    mats.xenoTendon = solid(0x1b232b, { roughness: 0.62, metalness: 0.28, env: 0.45 });

    // Latchling Stage I: pale wet flesh, dark membranes, hooked bone claws.
    mats.latchFlesh = pbr(t.flesh, { metalness: 0.06, roughness: 0.64, envMapIntensity: 0.4, color: 0x9c6a56, normalScale: 0.85, vertexColors: true });
    mats.latchPale = pbr(t.flesh, { metalness: 0.04, roughness: 0.58, envMapIntensity: 0.42, color: 0xc69a7c, normalScale: 0.8, vertexColors: true });
    mats.latchMembrane = pbr(t.flesh, { metalness: 0.08, roughness: 0.56, envMapIntensity: 0.45, color: 0x7e2a22, normalScale: 0.9, vertexColors: true });
    mats.latchLung = pbr(t.flesh, { metalness: 0.05, roughness: 0.62, envMapIntensity: 0.4, color: 0xb05c4c, normalScale: 0.9, vertexColors: true });
    mats.latchClaw = pbr(t.chitin, { metalness: 0.32, roughness: 0.36, envMapIntensity: 0.55, color: 0xcdb898, normalScale: 0.5, vertexColors: true });
    mats.latchTendon = pbr(t.chitin, { metalness: 0.18, roughness: 0.68, envMapIntensity: 0.35, color: 0x4a3a34, normalScale: 0.8, vertexColors: true });

    // Clean white shuttle interior materials
    mats.shuttleWhite = solid(0xeef2f6, { roughness: 0.46, metalness: 0.12, env: 0.48 });
    mats.shuttlePanel = solid(0xcfd8e2, { roughness: 0.52, metalness: 0.2, env: 0.42 });
    mats.shuttleFloor = pbr(t.armor, { metalness: 0.25, roughness: 0.6, envMapIntensity: 0.5, color: 0xe6ebf1, normalScale: 0.5 });
    mats.shuttleDark = solid(0x2c3541, { roughness: 0.55, metalness: 0.32, env: 0.4 });
    mats.shuttleSeat = solid(0x394655, { roughness: 0.72, metalness: 0.12, env: 0.3 });

    // Shared emissive materials (HDR values feed the bloom pass).
    mats.glowCyan = glow(0x3fe8ff, 3.0);
    mats.glowAmber = glow(0xffb347, 3.0);
    mats.glowRed = glow(0xff3a28, 3.2);
    mats.glowGreen = glow(0x4dff9a, 2.7);
    mats.glowWhite = glow(0xfff2d8, 3.2);
    mats.glowPurple = glow(0xb566ff, 2.6);
    mats.xenoGlow = glow(0x66ffd2, 1.9);
    mats.ledRed = new THREE.MeshBasicMaterial({ color: 0xff2a1c });
    mats.ledGreen = new THREE.MeshBasicMaterial({ color: 0x44ff88 });
    mats.ledOff = new THREE.MeshBasicMaterial({ color: 0x3a0a08 });

    // Organic growth / masonry
    mats.moss = new THREE.MeshStandardMaterial({
      map: t.moss, transparent: true, alphaTest: 0.04, roughness: 0.88, metalness: 0.02,
      side: THREE.DoubleSide, depthWrite: false, envMapIntensity: 0.2,
    });
    mats.bloodDecal = new THREE.MeshBasicMaterial({
      map: t.bloodDecal, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    mats.smoke = new THREE.MeshBasicMaterial({
      map: t.smoke, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
    });
    return mats;
  }

  // ---------------- viewmodel helpers ----------------
  buildRifleHands(root, gripR, foreL, accentMat) {
    const suit = this.mats.suit, blue = this.mats.marineBlue, dark = this.mats.armorDark, rubber = this.mats.rubber, steel = this.mats.steel;
    // right power-armoured gauntlet + forearm
    this.add(root, this.box(0.082, 0.086, 0.105), rubber, gripR, [0.15, 0, 0]);
    this.add(root, this.box(0.06, 0.03, 0.075), blue, [gripR[0] + 0.016, gripR[1] + 0.042, gripR[2] - 0.008]);
    for (let i = -1; i <= 1; i++) {
      this.add(root, this.box(0.022, 0.022, 0.036), steel,
        [gripR[0] + 0.038, gripR[1] + 0.028, gripR[2] - 0.03 + i * 0.03], [0.1, 0, 0]);
    }
    this.add(root, this.box(0.09, 0.045, 0.10), dark, [gripR[0] + 0.03, gripR[1] - 0.035, gripR[2] + 0.005], [0.12, 0, 0]);
    this.limb(root,
      [gripR[0] + 0.055, gripR[1] - 0.055, gripR[2] + 0.04],
      [gripR[0] + 0.17, gripR[1] - 0.40, gripR[2] + 0.08],
      0.044, suit, blue, 0.52);
    // left gauntlet + forearm
    this.add(root, this.box(0.088, 0.082, 0.105), rubber, foreL, [-0.2, 0, 0.25]);
    this.add(root, this.box(0.066, 0.028, 0.075), blue, [foreL[0], foreL[1] + 0.040, foreL[2]]);
    for (let i = -1; i <= 1; i++) {
      this.add(root, this.box(0.022, 0.022, 0.034), steel,
        [foreL[0] - 0.02, foreL[1] - 0.012, foreL[2] - 0.03 + i * 0.03], [0.1, 0, 0]);
    }
    this.add(root, this.box(0.095, 0.045, 0.10), dark, [foreL[0] - 0.02, foreL[1] - 0.035, foreL[2] + 0.005], [0.12, 0, 0]);
    this.limb(root,
      [foreL[0] - 0.055, foreL[1] - 0.055, foreL[2] + 0.04],
      [foreL[0] - 0.15, foreL[1] - 0.38, foreL[2] + 0.08],
      0.043, suit, blue, 0.52);
  }

  makeViewWeapon(kind) {
    const root = new THREE.Group();
    const M = this.mats;
    const gm = M.gunmetal, st = M.steel, pol = M.polymer, rub = M.rubber, suit = M.suit;
    const accent = kind === 'rail' ? M.glowCyan : M.glowAmber;
    const accentStandard = new THREE.MeshStandardMaterial({
      color: kind === 'rail' ? 0x6fe8ff : 0xffc060,
      emissive: kind === 'rail' ? 0x2a9ab8 : 0xb86a14,
      emissiveIntensity: 0.9, roughness: 0.45, metalness: 0.5,
    });
    const muzzle = new THREE.Object3D();
    const eject = new THREE.Object3D();
    let slide = null;
    let pump = null;
    let basePos, baseRot;

    if (kind === 'sidearm') {
      basePos = [0.26, -0.20, -0.56]; baseRot = [0.03, 0.05, 0.02];
      // receiver + slide
      this.add(root, this.box(0.048, 0.056, 0.24), gm, [0, 0.02, -0.06]);
      slide = this.add(root, this.box(0.056, 0.032, 0.25), gm, [0, 0.06, -0.065]);
      this.add(root, this.box(0.012, 0.014, 0.20), gm, [0.0, 0.082, -0.08]);
      this.add(root, this.box(0.016, 0.012, 0.02), st, [0, 0.095, -0.17]);
      this.add(root, this.box(0.026, 0.012, 0.02), st, [0, 0.095, 0.035]);
      // barrel + muzzle
      this.add(root, this.cyl(0.013, 0.013, 0.14, 10), st, [0, 0.03, -0.22], [Math.PI / 2, 0, 0]);
      this.add(root, this.cyl(0.02, 0.017, 0.045, 8), gm, [0, 0.03, -0.30], [Math.PI / 2, 0, 0]);
      // grip
      this.add(root, this.box(0.046, 0.145, 0.068), rub, [0, -0.085, 0.048], [0.28, 0, 0]);
      this.add(root, this.box(0.054, 0.09, 0.06), gm, [0, -0.07, 0.04], [0.28, 0, 0]);
      // trigger guard
      this.add(root, this.box(0.008, 0.008, 0.085), gm, [0, -0.092, -0.035]);
      this.add(root, this.box(0.008, 0.04, 0.008), gm, [0, -0.075, -0.072]);
      this.add(root, this.box(0.008, 0.028, 0.012), st, [0, -0.062, -0.02], [0.2, 0, 0]);
      // energy cell + status
      this.add(root, this.box(0.006, 0.011, 0.045), accentStandard, [0.029, 0.015, -0.05]);
      this.add(root, this.box(0.003, 0.004, 0.008), accentStandard, [0.0, 0.09, 0.055]);
      this.add(root, this.box(0.006, 0.02, 0.06), gm, [-0.027, 0.03, -0.07]);
      // hammer
      this.add(root, this.box(0.016, 0.024, 0.018), st, [0, 0.07, 0.055]);
      eject.position.set(0.05, 0.07, -0.06);
      muzzle.position.set(0, 0.03, -0.335);
      this.buildRifleHands(root, [0, -0.095, 0.05], [-0.03, -0.115, 0.03], accentStandard);
    } else if (kind === 'carbine') {
      basePos = [0.30, -0.21, -0.63]; baseRot = [0.015, 0.05, 0.015];
      // receiver
      this.add(root, this.box(0.062, 0.088, 0.36), gm, [0, 0.02, -0.10]);
      this.add(root, this.box(0.068, 0.04, 0.16), gm, [0, 0.055, -0.02]);
      this.add(root, this.box(0.05, 0.032, 0.14), pol, [-0.004, -0.025, 0.0]);
      // stock
      this.add(root, this.box(0.055, 0.095, 0.20), pol, [0, 0.005, 0.19]);
      this.add(root, this.box(0.06, 0.125, 0.045), rub, [0, -0.01, 0.30]);
      this.add(root, this.box(0.05, 0.035, 0.10), gm, [0, -0.045, 0.20]);
      // handguard + vents
      this.add(root, this.box(0.058, 0.072, 0.27), M.steelDark, [0, 0.03, -0.415]);
      for (let i = 0; i < 4; i++) {
        const z = -0.33 - i * 0.055;
        this.add(root, this.box(0.062, 0.016, 0.03), M.rubber, [0, 0.03, z]);
        this.add(root, this.box(0.012, 0.026, 0.026), M.gunmetal, [0.031, 0.035, z]);
        this.add(root, this.box(0.012, 0.026, 0.026), M.gunmetal, [-0.031, 0.035, z]);
      }
      // barrel + brake
      this.add(root, this.cyl(0.015, 0.015, 0.24, 10), gm, [0, 0.03, -0.63], [Math.PI / 2, 0, 0]);
      this.add(root, this.cyl(0.024, 0.02, 0.075, 8), st, [0, 0.03, -0.77], [Math.PI / 2, 0, 0]);
      for (let i = 0; i < 3; i++) this.add(root, this.box(0.056, 0.012, 0.012), M.rubber, [0, 0.03, -0.755 - i * 0.02]);
      this.add(root, this.cyl(0.008, 0.008, 0.24, 6), st, [0, 0.066, -0.42], [Math.PI / 2, 0, 0]);
      // magazine
      this.add(root, this.box(0.046, 0.17, 0.085), gm, [0, -0.125, -0.075], [-0.16, 0, 0]);
      this.add(root, this.box(0.052, 0.03, 0.09), st, [0, -0.205, -0.045]);
      this.add(root, this.box(0.006, 0.05, 0.022), accentStandard, [0.029, -0.09, -0.12]);
      // grip + guard
      this.add(root, this.box(0.048, 0.15, 0.07), rub, [0, -0.11, 0.05], [0.26, 0, 0]);
      this.add(root, this.box(0.008, 0.008, 0.09), gm, [0, -0.105, -0.035]);
      this.add(root, this.box(0.008, 0.04, 0.008), gm, [0, -0.085, -0.075]);
      this.add(root, this.box(0.008, 0.03, 0.012), st, [0, -0.075, -0.02], [0.2, 0, 0]);
      // top rail + holo sight
      this.add(root, this.box(0.032, 0.022, 0.34), pol, [0, 0.096, -0.14]);
      for (let i = 0; i < 7; i++) this.add(root, this.box(0.034, 0.008, 0.018), gm, [0, 0.11, 0.0 - i * 0.045]);
      const sight = this.pivot(root, [0, 0.15, -0.17]);
      this.add(sight, this.box(0.07, 0.07, 0.045), gm, [0, 0, 0]);
      this.add(sight, this.box(0.045, 0.05, 0.048), M.rubber, [0, 0, 0.002]);
      this.add(sight, this.box(0.085, 0.015, 0.06), pol, [0, -0.04, 0]);
      const ret = new THREE.Mesh(
        this.plane(0.032, 0.032),
        new THREE.MeshBasicMaterial({
          map: this.tex.glow, color: 0xff5a3c, transparent: true, opacity: 0.9,
          blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
        })
      );
      ret.position.set(0, 0.004, 0.026);
      sight.add(ret);
      this.add(sight, this.box(0.003, 0.003, 0.002), M.glowRed, [0, 0.004, 0.028]);
      // foregrip + glow strip
      this.add(root, this.box(0.045, 0.12, 0.055), pol, [0, -0.07, -0.36], [0.32, 0, 0]);
      this.add(root, this.box(0.006, 0.016, 0.13), accentStandard, [0.034, 0.045, -0.42]);
      this.add(root, this.box(0.005, 0.010, 0.04), accentStandard, [-0.034, 0.0, -0.13]);
      // sling ring
      this.add(root, this.torus(0.017, 0.004, 5, 10), gm, [-0.045, -0.03, 0.14], [0, Math.PI / 2, 0]);
      eject.position.set(0.045, 0.055, -0.04);
      muzzle.position.set(0, 0.03, -0.815);
      this.buildRifleHands(root, [0, -0.12, 0.05], [0, -0.095, -0.36], accentStandard);
    } else if (kind === 'scatter') {
      basePos = [0.29, -0.21, -0.60]; baseRot = [0.02, 0.05, 0.015];
      // chunky receiver
      this.add(root, this.box(0.078, 0.10, 0.27), gm, [0, 0.02, -0.08]);
      this.add(root, this.box(0.084, 0.055, 0.13), st, [0, 0.045, -0.03]);
      // stock
      this.add(root, this.box(0.06, 0.11, 0.22), pol, [0, -0.005, 0.20], [-0.08, 0, 0]);
      this.add(root, this.box(0.068, 0.14, 0.05), rub, [0, -0.035, 0.32], [-0.08, 0, 0]);
      this.add(root, this.box(0.052, 0.03, 0.16), M.hazard, [0, 0.062, 0.15]);
      // twin barrels with heat shield
      this.add(root, this.box(0.082, 0.062, 0.30), st, [0, 0.042, -0.355]);
      for (const sx of [-0.021, 0.021]) {
        this.add(root, this.cyl(0.022, 0.022, 0.36, 12), M.gunmetal, [sx, 0.062, -0.43], [Math.PI / 2, 0, 0]);
        this.add(root, this.cyl(0.027, 0.024, 0.055, 8), st, [sx, 0.062, -0.615], [Math.PI / 2, 0, 0]);
      }
      for (let i = 0; i < 3; i++) {
        const z = -0.28 - i * 0.085;
        this.add(root, this.box(0.086, 0.012, 0.045), M.rubber, [0, 0.072, z]);
      }
      // pump forend
      pump = this.pivot(root, [0, -0.015, -0.34]);
      this.add(pump, this.box(0.082, 0.062, 0.17), pol, [0, 0, 0]);
      for (let i = 0; i < 3; i++) this.add(pump, this.box(0.086, 0.012, 0.025), rub, [0, 0.02, -0.05 + i * 0.05]);
      this.add(pump, this.box(0.086, 0.010, 0.022), accentStandard, [0, -0.022, 0.03]);
      // shell tube
      this.add(root, this.cyl(0.025, 0.025, 0.27, 10), st, [0, -0.045, -0.31], [Math.PI / 2, 0, 0]);
      this.add(root, this.cyl(0.031, 0.031, 0.035, 10), gm, [0, -0.045, -0.455], [Math.PI / 2, 0, 0]);
      // side shell carrier with red shells
      for (let i = 0; i < 3; i++) {
        const z = -0.03 - i * 0.06;
        this.add(root, this.cyl(0.016, 0.016, 0.055, 8), M.accent, [-0.052, -0.015, z], [0, 0, 0.08]);
        this.add(root, this.cyl(0.017, 0.017, 0.016, 8), accentStandard, [-0.052, -0.04, z]);
      }
      this.add(root, this.box(0.02, 0.065, 0.22), gm, [-0.046, -0.015, -0.09]);
      // grip + guard
      this.add(root, this.box(0.05, 0.15, 0.072), rub, [0, -0.105, 0.055], [0.28, 0, 0]);
      this.add(root, this.box(0.008, 0.008, 0.09), gm, [0, -0.105, -0.03]);
      this.add(root, this.box(0.008, 0.04, 0.008), gm, [0, -0.085, -0.07]);
      // glow strip + sights
      this.add(root, this.box(0.007, 0.014, 0.11), accentStandard, [0.042, 0.05, -0.32]);
      this.add(root, this.box(0.016, 0.02, 0.03), st, [0, 0.105, -0.15]);
      this.add(root, this.box(0.028, 0.016, 0.02), st, [0, 0.105, 0.02]);
      eject.position.set(0.055, 0.07, 0.0);
      muzzle.position.set(0, 0.062, -0.655);
      this.buildRifleHands(root, [0, -0.115, 0.055], [0, -0.035, -0.34], accentStandard);
    } else {
      // rail rifle
      basePos = [0.31, -0.215, -0.65]; baseRot = [0.015, 0.045, 0.012];
      this.add(root, this.box(0.058, 0.09, 0.40), gm, [0, 0.02, -0.10]);
      this.add(root, this.box(0.07, 0.035, 0.18), gm, [0, 0.06, -0.02]);
      // stock
      this.add(root, this.box(0.055, 0.10, 0.21), pol, [0, 0.0, 0.21]);
      this.add(root, this.box(0.064, 0.135, 0.05), rub, [0, -0.02, 0.33]);
      this.add(root, this.box(0.04, 0.04, 0.12), gm, [0, -0.055, 0.2]);
      // twin long rails
      for (const sx of [-0.024, 0.024]) {
        this.add(root, this.box(0.018, 0.05, 0.56), st, [sx, 0.03, -0.57]);
        this.add(root, this.box(0.024, 0.028, 0.05), gm, [sx, 0.03, -0.86]);
      }
      // glowing barrel core
      this.add(root, this.cyl(0.008, 0.008, 0.56, 8), accentStandard, [0, 0.03, -0.57], [Math.PI / 2, 0, 0]);
      // accelerator coil rings
      for (let i = 0; i < 6; i++) {
        const z = -0.34 - i * 0.095;
        this.add(root, this.torus(0.041, 0.011, 8, 16), gm, [0, 0.03, z]);
        this.add(root, this.torus(0.036, 0.0045, 6, 16), M.glowCyan, [0, 0.03, z - 0.02]);
      }
      // capacitor pack
      this.add(root, this.box(0.06, 0.14, 0.16), gm, [0, -0.105, -0.12], [-0.08, 0, 0]);
      this.add(root, this.box(0.064, 0.022, 0.13), st, [0, -0.17, -0.10]);
      for (let i = 0; i < 3; i++) this.add(root, this.box(0.056, 0.007, 0.012), accentStandard, [0, -0.12 + i * -0.03, -0.155]);
      // scope
      this.add(root, this.cyl(0.036, 0.036, 0.21, 12), gm, [0, 0.145, -0.19], [Math.PI / 2, 0, 0]);
      this.add(root, this.cyl(0.042, 0.038, 0.045, 12), st, [0, 0.145, -0.075], [Math.PI / 2, 0, 0]);
      this.add(root, this.cyl(0.042, 0.038, 0.045, 12), st, [0, 0.145, -0.305], [Math.PI / 2, 0, 0]);
      for (const dz of [-0.11, -0.27]) this.add(root, this.box(0.025, 0.08, 0.025), st, [0, 0.10, dz]);
      const lens = new THREE.Mesh(this.cyl(0.032, 0.032, 0.008, 14), accentStandard);
      lens.position.set(0, 0.145, -0.308); lens.rotation.x = Math.PI / 2; root.add(lens);
      // folded bipod
      for (const sx of [-0.045, 0.045]) {
        this.add(root, this.cyl(0.008, 0.008, 0.26, 6), gm, [sx, -0.015, -0.47], [1.25, 0, 0]);
      }
      // grip + guard + glow
      this.add(root, this.box(0.048, 0.15, 0.07), rub, [0, -0.11, 0.05], [0.26, 0, 0]);
      this.add(root, this.box(0.008, 0.008, 0.09), gm, [0, -0.105, -0.035]);
      this.add(root, this.box(0.008, 0.04, 0.008), gm, [0, -0.085, -0.075]);
      this.add(root, this.box(0.008, 0.03, 0.012), st, [0, -0.075, -0.02], [0.2, 0, 0]);
      this.add(root, this.box(0.007, 0.014, 0.20), accentStandard, [0.034, 0.04, -0.38]);
      this.add(root, this.box(0.007, 0.014, 0.12), accentStandard, [-0.034, 0.04, -0.38]);
      this.add(root, this.box(0.010, 0.008, 0.035), accentStandard, [0, 0.092, 0.01]);
      eject.position.set(0.045, 0.055, -0.03);
      muzzle.position.set(0, 0.03, -0.91);
      this.buildRifleHands(root, [0, -0.12, 0.05], [0, -0.06, -0.30], accentStandard);
    }

    root.add(muzzle);
    root.add(eject);

    // Muzzle flash billboard (child of muzzle, facing back toward camera).
    const fMat = new THREE.MeshBasicMaterial({
      map: this.tex.muzzle, transparent: true, opacity: 0, depthTest: false, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    const fsize = kind === 'sidearm' ? 0.26 : kind === 'rail' ? 0.36 : kind === 'scatter' ? 0.4 : 0.3;
    const flash = new THREE.Mesh(this.plane(fsize, fsize), fMat);
    flash.position.set(0, 0.02, -0.04);
    flash.renderOrder = 20;
    flash.visible = false;
    muzzle.add(flash);

    return {
      root, muzzle, eject, slide, pump, flash, flashMat: fMat,
      basePos, baseRot, kind,
      recoil: 0, flashT: 0,
    };
  }

  createViewmodels() {
    return {
      sidearm: this.makeViewWeapon('sidearm'),
      carbine: this.makeViewWeapon('carbine'),
      scatter: this.makeViewWeapon('scatter'),
      rail: this.makeViewWeapon('rail'),
    };
  }

  // ---------------- marine (StarCraft-style powered armour) ----------------
  createMarine(meta = {}) {
    const root = new THREE.Group();
    const M = this.mats;
    const accentHex = meta.color ?? 0x5fa8ff;
    const paint = M.armor.clone();
    paint.color.setHex(accentHex).multiplyScalar(0.38);
    paint.color.lerp(new THREE.Color(0x15263f), 0.32);
    paint.metalness = 0.12;
    paint.roughness = 1.6;
    paint.envMapIntensity = 0.15;
    const dark = M.gunmetal.clone();
    dark.color.setHex(0x3f4652);
    dark.metalness = 0.26;
    dark.roughness = 1.55;
    dark.envMapIntensity = 0.12;
    const steel = M.steel.clone();
    steel.color.setHex(0x58616e);
    steel.metalness = 0.3;
    steel.roughness = 1.45;
    steel.envMapIntensity = 0.14;
    const gun = dark;
    const suit = M.suit, rubber = M.rubber, cable = M.cable;
    const visorMat = new THREE.MeshStandardMaterial({
      color: 0xffb42e, emissive: 0xff9418, emissiveIntensity: 1.15,
      metalness: 0.5, roughness: 0.16, envMapIntensity: 1.0,
    });
    const trimLight = new THREE.MeshBasicMaterial({ color: 0xffffff });
    trimLight.color.setHex(0xfff1cc).multiplyScalar(2.2);
    const accentGlow = new THREE.MeshBasicMaterial({ color: 0xffffff });
    accentGlow.color.setHex(accentHex).multiplyScalar(2.0);

    const hips = this.pivot(root, [0, 0.96, 0]);
    // pelvis / belt / codpiece
    this.add(hips, this.box(0.44, 0.20, 0.30), suit, [0, 0.0, 0]);
    this.add(hips, this.box(0.48, 0.14, 0.34), dark, [0, 0.07, 0]);
    this.add(hips, this.box(0.26, 0.20, 0.13), paint, [0, -0.03, -0.17], [-0.12, 0, 0]);
    this.add(hips, this.box(0.20, 0.10, 0.06), steel, [0, -0.05, -0.245], [-0.12, 0, 0]);
    this.add(hips, this.box(0.40, 0.17, 0.10), dark, [0, 0.03, 0.19]);
    for (const sx of [-1, 1]) {
      this.add(hips, this.box(0.09, 0.12, 0.08), gun, [sx * 0.255, 0.01, -0.02]);
      this.add(hips, this.box(0.07, 0.14, 0.16), dark, [sx * 0.23, 0.04, 0.14]);
    }

    // massive armoured legs
    const legs = [];
    for (const sx of [-1, 1]) {
      const hip = this.pivot(hips, [sx * 0.17, -0.02, 0]);
      this.add(hip, this.sphere(0.115, 10, 8), dark, [0, 0, 0], [0, 0, 0], [1.05, 0.92, 1.0]);
      // thigh block + plating
      this.add(hip, this.capsule(0.092, 0.24, 4, 9), suit, [0, -0.21, 0]);
      this.add(hip, this.box(0.228, 0.30, 0.242), paint, [sx * 0.015, -0.20, -0.005]);
      this.add(hip, this.box(0.17, 0.15, 0.07), dark, [sx * 0.01, -0.13, -0.125]);
      this.add(hip, this.box(0.09, 0.20, 0.245), dark, [sx * 0.122, -0.18, 0.005]);
      this.add(hip, this.box(0.12, 0.10, 0.05), steel, [sx * 0.005, -0.30, -0.12]);
      this.add(hip, this.cyl(0.026, 0.026, 0.28, 7), steel, [sx * 0.045, -0.22, 0.125]);
      // knee
      const knee = this.pivot(hip, [0, -0.42, 0]);
      this.add(knee, this.sphere(0.115, 10, 8), dark, [0, 0, 0], [0, 0, 0], [1.08, 0.94, 1.0]);
      this.add(knee, this.box(0.245, 0.17, 0.145), paint, [0, 0.0, -0.105], [0.14, 0, 0]);
      this.add(knee, this.box(0.11, 0.06, 0.055), steel, [0, 0.02, -0.185]);
      // shin / greave
      this.add(knee, this.capsule(0.086, 0.23, 4, 9), suit, [0, -0.22, 0]);
      this.add(knee, this.box(0.242, 0.33, 0.245), paint, [0, -0.21, 0.0], [0.02, 0, 0]);
      this.add(knee, this.box(0.205, 0.19, 0.065), paint, [0, -0.14, -0.135]);
      this.add(knee, this.box(0.175, 0.14, 0.055), dark, [0, -0.27, -0.135]);
      this.add(knee, this.box(0.07, 0.30, 0.20), dark, [sx * 0.122, -0.20, 0.01]);
      // big power boot
      this.add(knee, this.box(0.255, 0.16, 0.32), dark, [0, -0.43, -0.035]);
      this.add(knee, this.box(0.28, 0.15, 0.23), paint, [0, -0.405, -0.10]);
      this.add(knee, this.box(0.285, 0.10, 0.17), steel, [0, -0.455, -0.21]);
      this.add(knee, this.box(0.30, 0.035, 0.38), rubber, [0, -0.50, -0.055]);
      for (const cx of [-0.075, 0.075]) {
        this.add(knee, this.box(0.055, 0.06, 0.07), steel, [cx, -0.47, -0.245]);
      }
      legs.push({ hip, knee });
    }

    // torso / barrel chest
    const torso = this.pivot(hips, [0, 0.12, 0]);
    this.add(torso, this.cyl(0.17, 0.20, 0.22, 14), suit, [0, 0.06, 0.01]);
    this.add(torso, this.torus(0.185, 0.03, 6, 16), dark, [0, 0.02, 0.01], [Math.PI / 2, 0, 0]);
    this.add(torso, this.torus(0.175, 0.028, 6, 16), steel, [0, 0.13, 0.01], [Math.PI / 2, 0, 0]);
    // underbody + main chest ball
    this.add(torso, this.sphere(0.30, 16, 12), paint, [0, 0.36, 0], [0.04, 0, 0], [1.22, 0.95, 0.86]);
    this.add(torso, this.box(0.50, 0.17, 0.36), dark, [0, 0.22, 0.01]);
    this.add(torso, this.box(0.37, 0.10, 0.06), dark, [0, 0.20, -0.20]);
    // chest armour slabs
    this.add(torso, this.box(0.52, 0.24, 0.14), paint, [0, 0.43, -0.175], [0.10, 0, 0]);
    this.add(torso, this.box(0.22, 0.20, 0.10), paint, [-0.165, 0.31, -0.205], [0.05, 0, 0.07]);
    this.add(torso, this.box(0.22, 0.20, 0.10), paint, [0.165, 0.31, -0.205], [0.05, 0, -0.07]);
    this.add(torso, this.box(0.17, 0.10, 0.07), paint, [-0.04, 0.20, -0.215], [0.02, 0, 0.2]);
    this.add(torso, this.box(0.17, 0.10, 0.07), paint, [0.04, 0.20, -0.215], [0.02, 0, -0.2]);
    // central chest intake / vent grille
    this.add(torso, this.torus(0.085, 0.030, 8, 18), steel, [0, 0.40, -0.255]);
    this.add(torso, this.cyl(0.070, 0.070, 0.045, 14), dark, [0, 0.40, -0.245], [Math.PI / 2, 0, 0]);
    for (let i = -1; i <= 1; i++) this.add(torso, this.box(0.11, 0.014, 0.02), gun, [0, 0.40 + i * 0.03, -0.278]);
    // side chest vent ports
    for (const sx of [-1, 1]) {
      this.add(torso, this.cyl(0.048, 0.054, 0.09, 10), dark, [sx * 0.205, 0.39, -0.165], [Math.PI / 2, 0, sx * 0.25]);
      this.add(torso, this.torus(0.052, 0.015, 6, 12), steel, [sx * 0.205, 0.39, -0.212], [0, 0, 0]);
      this.add(torso, this.box(0.055, 0.18, 0.20), dark, [sx * 0.265, 0.33, 0.01]);
    }
    // collar ring
    this.add(torso, this.torus(0.138, 0.046, 8, 18), dark, [0, 0.585, 0.0], [Math.PI / 2, 0, 0]);
    this.add(torso, this.torus(0.125, 0.016, 6, 18), steel, [0, 0.615, 0.0], [Math.PI / 2, 0, 0]);

    // power pack
    this.add(torso, this.box(0.46, 0.44, 0.22), gun, [0, 0.42, 0.25]);
    this.add(torso, this.box(0.40, 0.22, 0.06), paint, [0, 0.47, 0.37]);
    this.add(torso, this.box(0.30, 0.10, 0.05), dark, [0, 0.30, 0.375]);
    for (const sx of [-1, 1]) {
      this.add(torso, this.cyl(0.055, 0.068, 0.26, 10), dark, [sx * 0.145, 0.68, 0.27], [-0.18, 0, 0]);
      this.add(torso, this.cyl(0.048, 0.055, 0.06, 10), steel, [sx * 0.145, 0.82, 0.245], [-0.18, 0, 0]);
      this.add(torso, this.cyl(0.045, 0.045, 0.22, 9), steel, [sx * 0.255, 0.37, 0.17], [0, 0, 0]);
      this.add(torso, this.torus(0.055, 0.016, 6, 12), dark, [sx * 0.255, 0.48, 0.17], [Math.PI / 2, 0, 0]);
      this.add(torso, this.cyl(0.022, 0.022, 0.24, 6), cable, [sx * 0.20, 0.24, 0.24], [0.5, 0, sx * 0.4]);
    }
    this.add(torso, this.box(0.07, 0.05, 0.04), trimLight, [0.16, 0.58, 0.37]);
    this.add(torso, this.cyl(0.008, 0.008, 0.34, 6), steel, [-0.19, 0.66, 0.35]);

    // shoulder pauldrons + arms
    const arms = [];
    let stencilTex = null;
    try {
      const sc = document.createElement('canvas'); sc.width = 128; sc.height = 64;
      const sx2 = sc.getContext('2d');
      sx2.clearRect(0, 0, 128, 64);
      sx2.font = 'bold 46px monospace'; sx2.textAlign = 'center'; sx2.textBaseline = 'middle';
      sx2.fillStyle = 'rgba(232,236,242,0.9)';
      const tag = String(meta.name || 'HP').replace(/[^A-Za-z0-9]/g, '').slice(0, 3) || 'HP';
      sx2.fillText(tag, 64, 35);
      stencilTex = new THREE.CanvasTexture(sc);
      stencilTex.colorSpace = THREE.SRGBColorSpace;
      stencilTex.magFilter = THREE.LinearFilter;
    } catch { /* ignore */ }

    for (const sx of [-1, 1]) {
      const shoulder = this.pivot(torso, [sx * 0.37, 0.50, 0]);
      this.add(shoulder, this.sphere(0.135, 12, 9), dark, [0, 0, 0]);
      // huge rounded pauldron
      this.add(shoulder, this.sphere(0.195, 14, 10), paint, [sx * 0.055, 0.065, 0], [0, 0, sx * -0.12], [1.05, 0.94, 1.08]);
      this.add(shoulder, this.box(0.155, 0.07, 0.29), dark, [sx * 0.055, 0.165, 0]);
      this.add(shoulder, this.box(0.07, 0.23, 0.24), steel, [sx * 0.205, 0.02, 0]);
      this.add(shoulder, this.box(0.11, 0.05, 0.21), dark, [sx * 0.06, -0.095, 0]);
      this.add(shoulder, this.torus(0.115, 0.022, 6, 14), gun, [sx * 0.20, 0.02, 0], [0, Math.PI / 2, 0]);
      if (stencilTex) {
        const sm = new THREE.MeshBasicMaterial({ map: stencilTex, transparent: true, depthWrite: false });
        const decal = new THREE.Mesh(this.plane(0.17, 0.085), sm);
        decal.position.set(sx * 0.06, 0.075, -0.205);
        decal.rotation.y = Math.PI;
        decal.renderOrder = 2;
        shoulder.add(decal);
      }
      // upper arm
      this.add(shoulder, this.capsule(0.095, 0.15, 4, 9), suit, [0, -0.16, 0]);
      this.add(shoulder, this.box(0.17, 0.20, 0.17), paint, [sx * 0.015, -0.16, 0]);
      const elbow = this.pivot(shoulder, [0, -0.31, 0]);
      this.add(elbow, this.sphere(0.095, 10, 7), dark, [0, 0, 0]);
      this.add(elbow, this.box(0.13, 0.12, 0.12), steel, [0, 0.02, -0.06]);
      // bulky forearm gauntlet
      this.add(elbow, this.box(0.17, 0.28, 0.19), paint, [0, -0.16, 0]);
      this.add(elbow, this.box(0.19, 0.10, 0.21), dark, [0, -0.075, 0]);
      this.add(elbow, this.box(0.125, 0.075, 0.08), steel, [0, -0.13, -0.11]);
      this.add(elbow, this.box(0.115, 0.095, 0.10), rubber, [0, -0.33, -0.02]);
      for (let f = -1; f <= 1; f++) {
        this.add(elbow, this.box(0.028, 0.07, 0.045), steel, [f * 0.034, -0.385, -0.04], [-0.3, 0, 0]);
      }
      arms.push({ shoulder, elbow });
    }
    // pose arms to cradle the gauss rifle
    arms[1].shoulder.rotation.set(0.78, -0.22, -0.14);
    arms[1].elbow.rotation.set(-1.16, 0, 0.12);
    arms[0].shoulder.rotation.set(0.96, 0.30, 0.17);
    arms[0].elbow.rotation.set(-0.95, -0.2, -0.16);

    // heavy gauss rifle held across the chest
    const rifle = this.pivot(torso, [0.10, 0.33, -0.30], [0.02, -0.05, 0.02]);
    this.add(rifle, this.box(0.16, 0.20, 0.42), gun, [0, 0, -0.08]);
    this.add(rifle, this.box(0.145, 0.125, 0.30), dark, [0, 0.025, -0.10]);
    this.add(rifle, this.box(0.135, 0.15, 0.46), gun, [0, 0.0, -0.52]);
    this.add(rifle, this.box(0.10, 0.055, 0.42), dark, [0, 0.095, -0.52]);
    for (let i = 0; i < 4; i++) {
      this.add(rifle, this.box(0.148, 0.024, 0.05), rubber, [0, 0.045, -0.37 - i * 0.085]);
      this.add(rifle, this.box(0.148, 0.024, 0.05), rubber, [0, -0.045, -0.37 - i * 0.085]);
    }
    this.add(rifle, this.cyl(0.05, 0.056, 0.22, 12), dark, [0, 0.0, -0.82], [Math.PI / 2, 0, 0]);
    this.add(rifle, this.cyl(0.068, 0.062, 0.11, 10), steel, [0, 0.0, -0.94], [Math.PI / 2, 0, 0]);
    this.add(rifle, this.box(0.185, 0.095, 0.15), dark, [0, 0.0, -0.91]);
    this.add(rifle, this.box(0.12, 0.06, 0.44), rubber, [0, -0.075, -0.50]);
    this.add(rifle, this.box(0.12, 0.18, 0.14), gun, [0, -0.17, -0.12], [-0.15, 0, 0]);
    this.add(rifle, this.cyl(0.075, 0.075, 0.11, 12), steel, [0.105, -0.15, -0.11], [0, 0, Math.PI / 2]);
    this.add(rifle, this.box(0.135, 0.17, 0.17), M.polymer, [0, 0.0, 0.22]);
    this.add(rifle, this.box(0.155, 0.23, 0.06), rubber, [0, -0.02, 0.32]);
    this.add(rifle, this.box(0.10, 0.13, 0.10), rubber, [0, -0.10, 0.03], [0.26, 0, 0]);
    this.add(rifle, this.box(0.085, 0.10, 0.22), M.polymer, [0, -0.095, -0.37]);
    this.add(rifle, this.box(0.06, 0.14, 0.07), gun, [0, 0.115, -0.02]);
    this.add(rifle, this.box(0.04, 0.05, 0.05), gun, [0, 0.13, -0.44]);
    this.add(rifle, this.box(0.022, 0.05, 0.20), accentGlow, [0.086, 0.02, -0.40]);
    this.add(rifle, this.box(0.022, 0.05, 0.20), accentGlow, [-0.086, 0.02, -0.40]);
    this.add(rifle, this.box(0.04, 0.03, 0.03), trimLight, [0, 0.15, -0.03]);

    // helmet with gold visor dome
    const head = this.pivot(torso, [0, 0.61, 0.0]);
    this.add(head, this.cyl(0.088, 0.108, 0.11, 12), dark, [0, 0.0, 0]);
    this.add(head, this.sphere(0.155, 14, 10), paint, [0, 0.12, 0.0], [0, 0, 0], [1.0, 0.98, 1.05]);
    this.add(head, this.box(0.26, 0.07, 0.19), paint, [0, 0.205, -0.02]);
    this.add(head, this.box(0.10, 0.07, 0.14), dark, [0, 0.235, 0.02]);
    // visor rim + glowing golden dome
    this.add(head, this.torus(0.118, 0.028, 8, 18), dark, [0, 0.115, -0.105], [0, 0, 0], [1.0, 0.86, 1.0]);
    this.add(head, this.sphere(0.115, 14, 10), visorMat, [0, 0.125, -0.115], [0.04, 0, 0], [0.98, 0.80, 0.58]);
    // respirator faceplate + side filters + hoses
    this.add(head, this.box(0.17, 0.095, 0.12), dark, [0, 0.025, -0.10]);
    this.add(head, this.cyl(0.036, 0.046, 0.075, 8), steel, [0, -0.005, -0.165], [0.3, 0, 0]);
    for (const sx of [-1, 1]) {
      this.add(head, this.cyl(0.032, 0.036, 0.085, 8), steel, [sx * 0.10, 0.04, -0.08], [0, 0, sx * 0.8]);
      this.add(head, this.cyl(0.022, 0.022, 0.23, 6), cable, [sx * 0.13, 0.015, 0.10], [0.7, 0, sx * 0.5]);
    }
    this.add(head, this.box(0.05, 0.08, 0.09), steel, [0.145, 0.13, 0.01]);
    this.add(head, this.cyl(0.008, 0.008, 0.24, 5), steel, [0.15, 0.29, 0.02]);

    // name sprite
    try {
      const nc = document.createElement('canvas'); nc.width = 256; nc.height = 48;
      const ctx = nc.getContext('2d');
      ctx.font = 'bold 26px monospace';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(0,0,0,0.62)'; ctx.fillRect(0, 0, 256, 48);
      ctx.fillStyle = '#' + accentHex.toString(16).padStart(6, '0');
      ctx.fillText(String(meta.name || 'MARINE').slice(0, 14), 128, 25);
      const t = new THREE.CanvasTexture(nc);
      t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearFilter;
      t.colorSpace = THREE.SRGBColorSpace;
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthTest: false }));
      sp.scale.set(1.55, 0.29, 1);
      sp.position.y = 2.22;
      root.add(sp);
    } catch { /* ignore */ }

    const state = { phase: 0 };
    return {
      root,
      anim: (dt, time, s = {}) => {
        const speed = s.speed || 0;
        const moving = Math.min(1, speed / 2.2);
        state.phase += dt * (1.3 + speed * 2.1);
        const ph = state.phase;
        const sw = Math.sin(ph), cw = Math.cos(ph);
        const amp = 0.48 * moving;
        legs[0].hip.rotation.x = sw * amp;
        legs[1].hip.rotation.x = -sw * amp;
        legs[0].knee.rotation.x = -Math.max(0, cw) * amp * 1.7 - 0.07;
        legs[1].knee.rotation.x = -Math.max(0, -cw) * amp * 1.7 - 0.07;
        torso.position.y = 0.12 + Math.abs(Math.sin(ph * 2)) * 0.018 * moving + Math.sin(time * 1.6) * 0.005;
        torso.rotation.z = Math.sin(ph) * 0.028 * moving;
        torso.rotation.x = 0.02 + moving * 0.06;
        hips.rotation.y = Math.sin(ph) * 0.045 * moving;
        head.rotation.y = Math.sin(time * 0.8) * 0.05 - Math.sin(ph) * 0.03 * moving;
        head.rotation.x = moving * -0.025;
        arms[1].shoulder.rotation.x = 0.78 + Math.sin(ph) * 0.03 * moving;
        arms[0].shoulder.rotation.x = 0.96 - Math.sin(ph) * 0.03 * moving;
        root.visible = s.alive !== false;
      },
    };
  }

  // ---------------- enemies ----------------
  // Rigged specimen enemies: Xenomorph XX-121 and Latchling Stage I.
  createEnemy(type = 'xenomorph', id = 1) {
    if (type === 'latchling') return createLatchlingRig(this.mats, id);
    return createXenomorphRig(this.mats, id);
  }

  // ---------------- architecture / props ----------------

  createDoor() {
    const root = new THREE.Group();
    const M = this.mats;
    const W = TILE - 0.16;
    const ledMat = new THREE.MeshBasicMaterial({ color: 0xff3a2a });
    // frame: posts + header + threshold
    for (const sz of [-1, 1]) {
      const z = sz * (TILE / 2 - 0.09);
      this.add(root, this.box(0.50, WALL_H, 0.18), M.steel, [0, WALL_H / 2, z]);
      this.add(root, this.box(0.56, 0.26, 0.22), M.gunmetal, [0, 0.13, z]);
      this.add(root, this.box(0.54, 0.22, 0.20), M.hazard, [0, 0.42, z]);
      this.add(root, this.box(0.56, 0.16, 0.22), M.gunmetal, [0, WALL_H - 0.14, z]);
    }
    this.add(root, this.box(0.46, 0.24, TILE), M.steel, [0, WALL_H - 0.16, 0]);
    this.add(root, this.box(0.52, 0.10, TILE - 0.2), M.hazard, [0, WALL_H - 0.34, 0]);
    this.add(root, this.box(0.50, 0.06, TILE - 0.1), M.gunmetal, [0, 0.035, 0]);
    // status lamps on both faces
    this.add(root, this.box(0.05, 0.10, 0.34), ledMat, [0.265, WALL_H - 0.16, 0]);
    this.add(root, this.box(0.05, 0.10, 0.34), ledMat, [-0.265, WALL_H - 0.16, 0]);
    // hazard threshold strip inside hallway
    this.add(root, this.box(0.60, 0.015, TILE - 0.5), M.hazard, [0, 0.04, 0]);

    const panels = [];
    const panelW = TILE / 2 - 0.16;
    for (const sz of [-1, 1]) {
      const p = this.pivot(root, [0, 0, 0]);
      const pz = sz * (TILE / 4);
      // main slab
      this.add(p, this.box(0.20, WALL_H - 0.55, panelW), M.steelDark, [0, 1.47, pz]);
      // raised ribs
      for (const ry of [0.55, 1.42, 2.4]) {
        this.add(p, this.box(0.25, 0.11, panelW + 0.02), M.gunmetal, [0, ry, pz]);
      }
      // hazard band + edge seal
      this.add(p, this.box(0.235, 0.24, panelW), M.hazard, [0, 1.02, pz]);
      this.add(p, this.box(0.26, WALL_H - 0.62, 0.055), M.rubber, [0, 1.47, pz - sz * (panelW / 2 - 0.01)]);
      // window slot
      this.add(p, this.box(0.27, 0.13, 0.42), M.glass, [0, 1.86, pz]);
      this.add(p, this.box(0.275, 0.035, 0.46), M.gunmetal, [0, 1.94, pz]);
      // bolts / handles
      this.add(p, this.box(0.30, 0.055, 0.22), M.steelDark, [0, 0.28, pz]);
      panels.push({ pivot: p, sign: sz });
    }
    // hydraulic rams tucked under header
    for (const sz of [-1, 1]) {
      this.add(root, this.cyl(0.045, 0.045, 0.34, 8), M.steel, [0.20, WALL_H - 0.48, sz * (TILE / 3)], [0, 0, Math.PI / 2]);
    }
    return { root, panels, ledMat, openAmt: 0 };
  }

  createBreaker() {
    const root = new THREE.Group();
    const M = this.mats;
    // wall backplate + main casing
    this.add(root, this.box(0.78, 1.18, 0.08), M.steelDark, [0, 1.38, 0.05]);
    this.add(root, this.box(0.60, 0.92, 0.22), M.prop, [0, 1.38, 0.18]);
    this.add(root, this.box(0.64, 0.14, 0.24), M.hazard, [0, 0.94, 0.18]);
    this.add(root, this.box(0.64, 0.10, 0.24), M.steel, [0, 1.84, 0.18]);
    // vents + side latches
    for (let i = 0; i < 3; i++) this.add(root, this.box(0.40, 0.025, 0.03), M.rubber, [0, 1.62 + i * 0.045, 0.30]);
    for (const sx of [-1, 1]) {
      this.add(root, this.box(0.06, 0.16, 0.10), M.steel, [sx * 0.305, 1.38, 0.22]);
      // heavy conduits up to the ceiling
      this.add(root, this.cyl(0.042, 0.042, 1.05, 8), M.gunmetal, [sx * 0.19, 2.38, 0.10]);
      this.add(root, this.torus(0.065, 0.018, 6, 12), M.steel, [sx * 0.19, 1.94, 0.10], [Math.PI / 2, 0, 0]);
      this.add(root, this.box(0.10, 0.07, 0.10), M.steelDark, [sx * 0.19, 2.80, 0.10]);
    }
    // analog gauge
    this.add(root, this.cyl(0.105, 0.105, 0.035, 16), M.steelDark, [-0.17, 1.70, 0.305], [Math.PI / 2, 0, 0]);
    this.add(root, this.cyl(0.085, 0.085, 0.012, 16), M.glowGreen, [-0.17, 1.70, 0.325], [Math.PI / 2, 0, 0]);
    this.add(root, this.box(0.015, 0.07, 0.012), M.rubber, [-0.17, 1.725, 0.333], [0, 0, 0.5]);
    // lever pivot + handle
    const leverPivot = this.pivot(root, [0.12, 1.34, 0.31]);
    this.add(leverPivot, this.cyl(0.055, 0.055, 0.10, 10), M.steelDark, [0, 0, 0], [0, 0, Math.PI / 2]);
    this.add(leverPivot, this.box(0.075, 0.34, 0.075), M.steel, [0, 0.15, 0.02]);
    this.add(leverPivot, this.box(0.11, 0.13, 0.11), M.accent, [0, 0.33, 0.025]);
    this.add(leverPivot, this.box(0.12, 0.03, 0.12), M.hazard, [0, 0.405, 0.025]);
    // warning labels
    this.add(root, this.box(0.24, 0.13, 0.02), M.prop, [-0.15, 1.18, 0.30]);
    this.add(root, this.box(0.06, 0.06, 0.025), M.glowAmber, [-0.08, 1.18, 0.315]);
    // status LED
    const ledMat = new THREE.MeshBasicMaterial({ color: 0xff3a2a });
    this.add(root, this.box(0.16, 0.08, 0.04), ledMat, [0.15, 1.82, 0.29]);
    // dangling cable
    this.add(root, this.cyl(0.022, 0.022, 0.50, 6), M.cable, [-0.29, 0.62, 0.25], [0.1, 0, 0.35]);
    return { root, leverPivot, ledMat };
  }

  createTerminal() {
    const root = new THREE.Group();
    const M = this.mats;
    // cabinet
    this.add(root, this.box(0.86, 0.72, 0.48), M.prop, [0, 0.38, 0.24]);
    this.add(root, this.box(0.90, 0.08, 0.52), M.steelDark, [0, 0.05, 0.24]);
    this.add(root, this.box(0.90, 0.10, 0.54), M.steel, [0, 0.78, 0.24]);
    this.add(root, this.box(0.84, 0.16, 0.04), M.gunmetal, [0, 0.28, 0.49]);
    for (let i = 0; i < 4; i++) this.add(root, this.box(0.58, 0.025, 0.03), M.rubber, [0, 0.22 + i * 0.035, 0.505]);
    // side pipes and vents
    for (const sx of [-1, 1]) {
      this.add(root, this.cyl(0.04, 0.04, 0.72, 8), M.gunmetal, [sx * 0.49, 1.15, 0.14]);
      this.add(root, this.box(0.05, 0.10, 0.34), M.steelDark, [sx * 0.46, 1.5, 0.22]);
    }
    // console desk
    this.add(root, this.box(0.94, 0.10, 0.56), M.steel, [0, 0.91, 0.36], [0.12, 0, 0]);
    this.add(root, this.box(0.82, 0.07, 0.34), M.rubber, [0, 0.975, 0.40], [0.12, 0, 0]);
    // keys
    for (let r = 0; r < 3; r++) for (let c = 0; c < 9; c++) {
      const keyMat = (r === 1 && c === 6) ? M.glowAmber : M.steelDark;
      this.add(root, this.box(0.045, 0.018, 0.045), keyMat,
        [-0.253 + c * 0.063, 0.995 + (r - 1) * 0.027, 0.29 + r * 0.075 + Math.abs(c - 4) * 0.004], [0.12, 0, 0], [1, 1, 1], { cast: false });
    }
    // tilted screen housing
    const tilt = this.pivot(root, [0, 1.36, 0.16], [-0.36, 0, 0]);
    this.add(tilt, this.box(0.86, 0.56, 0.09), M.steelDark, [0, 0, 0]);
    this.add(tilt, this.box(0.94, 0.10, 0.12), M.steel, [0, -0.29, 0]);
    this.add(tilt, this.box(0.90, 0.07, 0.11), M.prop, [0, 0.30, 0]);
    for (const sx of [-1, 1]) this.add(tilt, this.box(0.06, 0.54, 0.13), M.gunmetal, [sx * 0.45, 0, 0]);
    const screenMat = new THREE.MeshBasicMaterial({ map: this.tex.screen, color: 0xffffff });
    screenMat.color.setRGB(1.55, 1.55, 1.55);
    const screen = new THREE.Mesh(this.plane(0.68, 0.42), screenMat);
    screen.position.set(0, 0.0, 0.051);
    tilt.add(screen);
    // tiny status lights
    this.add(tilt, this.box(0.03, 0.03, 0.02), M.glowGreen, [-0.34, -0.20, 0.06]);
    this.add(tilt, this.box(0.03, 0.03, 0.02), M.glowCyan, [-0.29, -0.20, 0.06]);
    // cooling pump / fan on top
    const fan = this.pivot(root, [0, 1.82, 0.17], [Math.PI / 2, 0, 0]);
    this.add(fan, this.torus(0.15, 0.035, 6, 16), M.gunmetal, [0, 0, 0]);
    for (let i = 0; i < 4; i++) {
      this.add(fan, this.box(0.26, 0.055, 0.02), M.steel, [0, 0, 0], [0, 0, (i * Math.PI) / 4]);
    }
    this.add(root, this.cyl(0.19, 0.19, 0.12, 16), M.steelDark, [0, 1.82, 0.17]);
    // dangling cables
    for (const sx of [-1, 1]) {
      this.add(root, this.cyl(0.02, 0.02, 0.44, 6), M.cable, [sx * 0.34, 0.13, 0.44], [0.2, 0, sx * 0.1]);
    }
    return { root, screenMat, fan };
  }

  createContainer(type) {
    const root = new THREE.Group();
    const M = this.mats;
    const isArmory = type === 'armory';
    const w = isArmory ? 1.28 : 0.96;
    const h = isArmory ? 2.06 : 1.78;
    const depth = isArmory ? 0.56 : 0.46;
    const cy = h / 2 + 0.06;
    const zFront = 0.06 + depth;
    // open-front cabinet shell
    const shell = M.gunmetal;
    this.add(root, this.box(w, h, 0.06), shell, [0, cy, 0.09]);
    for (const sx of [-1, 1]) {
      this.add(root, this.box(0.06, h, depth), shell, [sx * (w / 2 - 0.03), cy, 0.09 + depth / 2]);
      this.add(root, this.box(0.08, h + 0.04, 0.10), M.steel, [sx * (w / 2 - 0.01), cy, zFront + 0.01]);
    }
    this.add(root, this.box(w, 0.07, depth), M.steel, [0, h + 0.09, 0.09 + depth / 2]);
    this.add(root, this.box(w, 0.09, depth + 0.02), M.steelDark, [0, 0.06, 0.09 + depth / 2]);
    // interior back panel + shelves
    this.add(root, this.box(w - 0.12, h - 0.14, 0.03), M.reactor, [0, cy, 0.125]);
    this.add(root, this.box(w - 0.12, 0.035, depth - 0.10), M.gunmetal, [0, cy + 0.12, 0.09 + depth / 2 - 0.02]);
    this.add(root, this.box(w - 0.12, 0.035, depth - 0.10), M.gunmetal, [0, cy - 0.42, 0.09 + depth / 2 - 0.02]);
    // interior contents silhouettes
    if (isArmory) {
      for (let i = 0; i < 3; i++) {
        const sx = -0.36 + i * 0.36;
        this.add(root, this.box(0.07, 0.62, 0.06), M.gunmetal, [sx, cy + 0.30, 0.17], [0, 0, 0.06 * (i - 1)]);
        this.add(root, this.box(0.12, 0.10, 0.08), M.steel, [sx, cy + 0.62, 0.17]);
        this.add(root, this.box(0.05, 0.25, 0.06), M.gunmetal, [sx, cy - 0.02, 0.17]);
      }
      this.add(root, this.box(0.46, 0.26, 0.36), M.prop, [0, cy - 0.66, 0.20]);
      this.add(root, this.box(0.10, 0.06, 0.10), M.hazard, [0, cy - 0.52, 0.40]);
    } else {
      for (let i = 0; i < 3; i++) {
        const sx = -0.25 + i * 0.25;
        this.add(root, this.box(0.16, 0.22, 0.26), i === 1 ? M.accent : M.prop, [sx, cy + 0.28, 0.16 + depth / 2 - 0.05]);
        this.add(root, this.box(0.12, 0.18, 0.20), M.steel, [sx * 0.8, cy - 0.30, 0.18 + depth / 2 - 0.05]);
      }
    }
    // top housing / vent / label
    this.add(root, this.box(w + 0.10, 0.12, depth + 0.08), M.prop, [0, h + 0.15, 0.09 + depth / 2]);
    for (let i = 0; i < 4; i++) this.add(root, this.box(w * 0.55, 0.022, 0.03), M.rubber, [0, h + 0.28 + i * 0.032, zFront - 0.10]);
    this.add(root, this.box(0.34, 0.10, 0.03), isArmory ? M.hazard : M.prop, [0, h * 0.72, zFront + 0.055]);
    // status strip (unique material)
    const stripMat = new THREE.MeshBasicMaterial({ color: 0xe0a020 });
    this.add(root, this.box(isArmory ? 0.78 : 0.62, 0.075, 0.04), stripMat, [0, h * (isArmory ? 0.82 : 0.76), zFront + 0.06]);
    // doors
    const panels = [];
    if (isArmory) {
      for (const sx of [-1, 1]) {
        const piv = this.pivot(root, [sx * (w / 2 - 0.015), cy, zFront]);
        const halfW = w / 2 - 0.05;
        const px = -sx * (halfW / 2 + 0.02);
        this.add(piv, this.box(halfW, h - 0.10, 0.085), M.armorDark, [px, 0, 0.02]);
        this.add(piv, this.box(halfW * 0.86, (h - 0.10) * 0.72, 0.03), M.hull, [px, 0, 0.07]);
        this.add(piv, this.box(halfW * 0.92, 0.16, 0.05), M.hazard, [px, -h * 0.30, 0.075]);
        for (let i = 0; i < 3; i++) this.add(piv, this.box(halfW * 0.7, 0.025, 0.04), M.rubber, [px, h * 0.25 - i * 0.05, 0.09]);
        this.add(piv, this.box(0.07, 0.22, 0.07), M.steel, [px - sx * (halfW * 0.32), 0.02, 0.09]);
        panels.push({ pivot: piv, sign: sx });
      }
    } else {
      const piv = this.pivot(root, [-(w / 2 - 0.015), cy, zFront]);
      const pw = w - 0.07;
      this.add(piv, this.box(pw, h - 0.10, 0.08), M.prop, [pw / 2 + 0.01, 0, 0.02]);
      this.add(piv, this.box(pw * 0.82, (h - 0.10) * 0.68, 0.035), M.steel, [pw / 2 + 0.01, 0.04, 0.07]);
      this.add(piv, this.box(pw * 0.86, 0.15, 0.05), M.hazard, [pw / 2 + 0.01, -h * 0.32, 0.075]);
      for (let i = 0; i < 4; i++) this.add(piv, this.box(pw * 0.62, 0.028, 0.04), M.rubber, [pw / 2 + 0.01, h * 0.22 - i * 0.055, 0.09]);
      this.add(piv, this.box(0.065, 0.24, 0.07), M.steel, [pw - 0.10, 0.02, 0.10]);
      this.add(piv, this.box(0.085, 0.06, 0.08), M.gunmetal, [pw - 0.10, 0.16, 0.10]);
      panels.push({ pivot: piv, sign: -1 });
    }
    return { root, stripMat, panels, isArmory, openAmt: 0 };
  }

  createTurret() {
    const root = new THREE.Group();
    const M = this.mats;
    // wall bracket reaching back 0.5m toward wall
    this.add(root, this.box(0.72, 0.9, 0.10), M.steelDark, [0, 2.45, -0.43]);
    this.add(root, this.box(0.58, 0.16, 0.10), M.hazard, [0, 2.82, -0.42]);
    this.add(root, this.box(0.22, 0.22, 0.44), M.gunmetal, [0, 2.42, -0.22]);
    this.add(root, this.cyl(0.075, 0.075, 0.30, 10), M.steel, [0, 2.35, -0.30], [Math.PI / 2, 0, 0]);
    // housing
    this.add(root, this.box(0.56, 0.44, 0.48), M.prop, [0, 2.35, 0.02]);
    this.add(root, this.box(0.48, 0.10, 0.52), M.steel, [0, 2.57, 0.02]);
    this.add(root, this.box(0.48, 0.08, 0.52), M.steelDark, [0, 2.13, 0.02]);
    for (const sx of [-1, 1]) {
      this.add(root, this.box(0.08, 0.34, 0.34), M.armorDark, [sx * 0.305, 2.35, 0.04]);
      this.add(root, this.box(0.04, 0.20, 0.26), M.hazard, [sx * 0.35, 2.37, 0.04]);
    }
    // ammo drum + feed
    this.add(root, this.cyl(0.14, 0.14, 0.18, 14), M.gunmetal, [-0.36, 2.30, -0.06], [0, 0, Math.PI / 2]);
    this.add(root, this.torus(0.15, 0.025, 6, 18), M.steel, [-0.40, 2.30, -0.06], [0, Math.PI / 2, 0]);
    this.add(root, this.box(0.10, 0.07, 0.26), M.accent, [-0.32, 2.43, 0.05]);
    // status LED
    const ledMat = new THREE.MeshBasicMaterial({ color: 0x551111 });
    this.add(root, this.box(0.12, 0.07, 0.04), ledMat, [0.16, 2.20, 0.27]);
    // gimbal head
    const barrelPivot = this.pivot(root, [0, 2.35, 0.18]);
    this.add(barrelPivot, this.cyl(0.11, 0.13, 0.16, 12), M.steelDark, [0, -0.02, 0.02], [Math.PI / 2, 0, 0]);
    this.add(barrelPivot, this.box(0.34, 0.28, 0.36), M.gunmetal, [0, 0.02, 0.14]);
    this.add(barrelPivot, this.box(0.25, 0.08, 0.30), M.steel, [0, 0.16, 0.14]);
    // sensor eye
    this.add(barrelPivot, this.sphere(0.055, 10, 7), M.chitinDark, [0.0, 0.105, 0.32]);
    const sensorMat = new THREE.MeshBasicMaterial({ color: 0x661510 });
    this.add(barrelPivot, this.sphere(0.036, 8, 6), sensorMat, [0, 0.105, 0.35]);
    // twin barrels + shrouds
    for (const sx of [-0.085, 0.085]) {
      this.add(barrelPivot, this.box(0.09, 0.10, 0.26), M.steelDark, [sx, -0.01, 0.40]);
      this.add(barrelPivot, this.cyl(0.032, 0.032, 0.52, 10), M.gunmetal, [sx, -0.01, 0.68], [Math.PI / 2, 0, 0]);
      this.add(barrelPivot, this.cyl(0.044, 0.038, 0.09, 8), M.steel, [sx, -0.01, 0.96], [Math.PI / 2, 0, 0]);
      for (let i = 0; i < 3; i++) this.add(barrelPivot, this.torus(0.045, 0.015, 6, 12), M.steelDark, [sx, -0.01, 0.56 + i * 0.10]);
    }
    // central muzzle sensor / laser
    this.add(barrelPivot, this.cyl(0.022, 0.026, 0.22, 8), M.steel, [0, 0.06, 0.72], [Math.PI / 2, 0, 0]);
    // muzzle flashes (unique material per turret)
    const flashMat = new THREE.MeshBasicMaterial({
      map: this.tex.muzzle, transparent: true, opacity: 0, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    const flash = new THREE.Mesh(this.plane(0.6, 0.6), flashMat);
    flash.position.set(0, -0.01, 1.03);
    flash.visible = false;
    barrelPivot.add(flash);
    return { root, barrelPivot, ledMat, sensorMat, flash, flashMat };
  }

  createShuttleInterior({ room, door }) {
    const root = new THREE.Group();
    const M = this.mats;
    const T = TILE, H = WALL_H;
    const W = M.shuttleWhite, P = M.shuttlePanel, F = M.shuttleFloor;
    const D = M.shuttleDark, Seat = M.shuttleSeat;
    const w = room.w * T, d = room.h * T;
    const side = door && door.side ? door.side : 'N';
    // Corridor opening spans one cell on the exit wall.
    let openA, openB;
    if (side === 'W' || side === 'E') {
      openA = door.y * T - (room.y + room.h / 2) * T;
      openB = openA + T;
    } else {
      openA = door.x * T - (room.x + room.w / 2) * T;
      openB = openA + T;
    }
    const accentMat = new THREE.MeshBasicMaterial({ color: 0x9bd8ff });
    const lightMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    lightMat.color.setRGB(1.55, 1.62, 1.78);
    const screenMat = new THREE.MeshBasicMaterial({ color: 0x6fd8ff });

    // White deck + ceiling shell
    this.add(root, this.box(w - 0.08, 0.05, d - 0.08), F, [0, 0.025, 0]);
    this.add(root, this.box(Math.min(2.2, w * 0.26), 0.02, d - 1.8), D, [0, 0.058, 0]);
    // aisle edge strips
    for (const sx of [-1, 1]) {
      this.add(root, this.box(0.06, 0.02, d - 1.8), accentMat, [sx * Math.min(1.1, w * 0.13), 0.062, 0]);
    }
    this.add(root, this.box(w - 0.08, 0.06, d - 0.08), W, [0, H - 0.03, 0]);

    const addWall = (s, a0, a1) => {
      const len = a1 - a0;
      if (len <= 0.08) return;
      const mid = (a0 + a1) / 2;
      const horiz = s === 'N' || s === 'S';
      const zOff = s === 'N' ? -d / 2 + 0.06 : d / 2 - 0.06;
      const xOff = s === 'W' ? -w / 2 + 0.06 : w / 2 - 0.06;
      // main white panel
      if (horiz) this.add(root, this.box(len, H, 0.12), W, [mid, H / 2, zOff]);
      else this.add(root, this.box(0.12, H, len), W, [xOff, H / 2, mid]);
      // mid rail + blue accent strip + lower kick panel
      const inward = horiz ? (s === 'N' ? 0.035 : -0.035) : (s === 'W' ? 0.035 : -0.035);
      if (horiz) {
        this.add(root, this.box(len, 0.16, 0.045), P, [mid, 0.72, zOff + Math.sign(inward) * 0.075]);
        this.add(root, this.box(len, 0.05, 0.04), accentMat, [mid, 1.72, zOff + Math.sign(inward) * 0.08]);
        this.add(root, this.box(len, 0.13, 0.05), D, [mid, H - 0.42, zOff + Math.sign(inward) * 0.075]);
      } else {
        this.add(root, this.box(0.045, 0.16, len), P, [xOff + Math.sign(inward) * 0.075, 0.72, mid]);
        this.add(root, this.box(0.04, 0.05, len), accentMat, [xOff + Math.sign(inward) * 0.08, 1.72, mid]);
        this.add(root, this.box(0.05, 0.13, len), D, [xOff + Math.sign(inward) * 0.075, H - 0.42, mid]);
      }
      // vertical structural seams
      const seams = Math.max(1, Math.floor(len / 2.4));
      for (let i = 1; i <= seams; i++) {
        const a = a0 + (len * i) / (seams + 1);
        if (horiz) this.add(root, this.box(0.07, H - 0.12, 0.055), P, [a, H / 2, zOff + Math.sign(inward) * 0.08]);
        else this.add(root, this.box(0.055, H - 0.12, 0.07), P, [xOff + Math.sign(inward) * 0.08, H / 2, a]);
      }
    };

    for (const s of ['N', 'S', 'W', 'E']) {
      const half = (s === 'N' || s === 'S') ? w / 2 : d / 2;
      if (s === side) {
        const a0 = Math.max(-half, Math.min(half, openA));
        const a1 = Math.max(-half, Math.min(half, openB));
        addWall(s, -half, a0);
        addWall(s, a1, half);
        const horiz = s === 'N' || s === 'S';
        const zOff = s === 'N' ? -d / 2 + 0.06 : d / 2 - 0.06;
        const xOff = s === 'W' ? -w / 2 + 0.06 : w / 2 - 0.06;
        // Header above hatch + white/grey door frame posts
        if (horiz) {
          this.add(root, this.box(Math.max(0.12, a1 - a0), 0.55, 0.16), W, [(a0 + a1) / 2, H - 0.275, zOff]);
          this.add(root, this.box(Math.max(0.12, a1 - a0), 0.12, 0.19), D, [(a0 + a1) / 2, 2.52, zOff]);
          for (const ex of [a0, a1]) this.add(root, this.box(0.16, H, 0.19), P, [ex, H / 2, zOff]);
          this.add(root, this.box(Math.max(0.12, a1 - a0), 0.035, 0.36), M.hazard,
            [(a0 + a1) / 2, 0.075, s === 'N' ? -d / 2 + 0.46 : d / 2 - 0.46]);
        } else {
          this.add(root, this.box(0.16, 0.55, Math.max(0.12, a1 - a0)), W, [xOff, H - 0.275, (a0 + a1) / 2]);
          this.add(root, this.box(0.19, 0.12, Math.max(0.12, a1 - a0)), D, [xOff, 2.52, (a0 + a1) / 2]);
          for (const ez of [a0, a1]) this.add(root, this.box(0.19, H, 0.16), P, [xOff, H / 2, ez]);
          this.add(root, this.box(0.36, 0.035, Math.max(0.12, a1 - a0)), M.hazard,
            [s === 'W' ? -w / 2 + 0.46 : w / 2 - 0.46, 0.075, (a0 + a1) / 2]);
        }
      } else {
        addWall(s, -half, half);
      }
    }

    // Overhead light panels
    const longX = w >= d;
    const lightCount = (longX ? w : d) >= 15 ? 3 : 2;
    for (let i = 0; i < lightCount; i++) {
      const f = (i + 0.5) / lightCount - 0.5;
      if (longX) {
        const lx = f * w * 0.6;
        this.add(root, this.box(1.5, 0.075, 0.42), D, [lx, H - 0.095, 0]);
        this.add(root, this.box(1.34, 0.035, 0.27), lightMat, [lx, H - 0.135, 0]);
      } else {
        const lz = f * d * 0.6;
        this.add(root, this.box(0.42, 0.075, 1.5), D, [0, H - 0.095, lz]);
        this.add(root, this.box(0.27, 0.035, 1.34), lightMat, [0, H - 0.135, lz]);
      }
    }

    // Bench seats along the wall opposite the hatch
    const opp = { N: 'S', S: 'N', W: 'E', E: 'W' }[side];
    const benchSide = (s, along) => {
      const horiz = s === 'N' || s === 'S';
      const sign = s === 'N' ? 1 : s === 'S' ? -1 : s === 'W' ? 1 : -1;
      if (horiz) {
        const zb = (s === 'N' ? -d / 2 : d / 2) - sign * 0.0;
        const zSeat = zb + sign * 0.44;
        const zBack = zb + sign * 0.12;
        this.add(root, this.box(1.75, 0.16, 0.56), Seat, [along, 0.44, zSeat]);
        this.add(root, this.box(1.75, 0.58, 0.14), Seat, [along, 0.78, zBack]);
        this.add(root, this.box(1.75, 0.10, 0.58), P, [along, 0.34, zSeat]);
        this.add(root, this.box(1.55, 0.09, 0.20), Seat, [along, 1.12, zBack + sign * 0.06]);
        for (const sx of [-0.55, 0.55]) this.add(root, this.box(0.08, 0.42, 0.04), D, [along + sx, 0.80, zBack + sign * 0.09]);
      } else {
        const xb = (s === 'W' ? -w / 2 : w / 2);
        const xSeat = xb + sign * 0.44;
        const xBack = xb + sign * 0.12;
        this.add(root, this.box(0.56, 0.16, 1.75), Seat, [xSeat, 0.44, along]);
        this.add(root, this.box(0.14, 0.58, 1.75), Seat, [xBack, 0.78, along]);
        this.add(root, this.box(0.58, 0.10, 1.75), P, [xSeat, 0.34, along]);
        this.add(root, this.box(0.20, 0.09, 1.55), Seat, [xBack + sign * 0.06, 1.12, along]);
        for (const sz of [-0.55, 0.55]) this.add(root, this.box(0.04, 0.42, 0.08), D, [xBack + sign * 0.09, 0.80, along + sz]);
      }
    };
    if (opp === 'N' || opp === 'S') {
      const off = w * 0.27;
      if (w > 9) { benchSide(opp, -off); benchSide(opp, off); } else benchSide(opp, 0);
    } else {
      const off = d * 0.27;
      if (d > 9) { benchSide(opp, -off); benchSide(opp, off); } else benchSide(opp, 0);
    }

    // Small cockpit console / equipment locker on a side wall
    const consoleSide = (side === 'N' || side === 'S') ? 'W' : 'N';
    const csx = consoleSide === 'W' ? -w / 2 + 0.42 : 0;
    if (consoleSide === 'W') {
      const zc = d * 0.28;
      this.add(root, this.box(0.55, 0.86, 1.9), D, [csx, 0.45, zc]);
      this.add(root, this.box(0.62, 0.10, 2.0), W, [csx + 0.02, 0.94, zc]);
      this.add(root, this.box(0.06, 0.34, 0.44), screenMat, [csx + 0.29, 1.12, zc - 0.42]);
      this.add(root, this.box(0.06, 0.34, 0.44), screenMat, [csx + 0.29, 1.12, zc + 0.08]);
      this.add(root, this.box(0.08, 0.12, 1.4), accentMat, [csx + 0.30, 0.88, zc - 0.2]);
    } else {
      const xc = w * 0.26;
      const zc = (consoleSide === 'N' ? -d / 2 : d / 2);
      const zIn = zc + (consoleSide === 'N' ? 0.42 : -0.42);
      this.add(root, this.box(1.9, 0.86, 0.55), D, [xc, 0.45, zIn]);
      this.add(root, this.box(2.0, 0.10, 0.62), W, [xc, 0.94, zIn + (consoleSide === 'N' ? 0.02 : -0.02)]);
      this.add(root, this.box(0.44, 0.34, 0.06), screenMat, [xc - 0.42, 1.12, zIn + (consoleSide === 'N' ? 0.29 : -0.29)]);
      this.add(root, this.box(0.44, 0.34, 0.06), screenMat, [xc + 0.08, 1.12, zIn + (consoleSide === 'N' ? 0.29 : -0.29)]);
      this.add(root, this.box(1.4, 0.12, 0.08), accentMat, [xc - 0.2, 0.88, zIn + (consoleSide === 'N' ? 0.30 : -0.30)]);
    }
    // White equipment lockers on a free wall corner
    const lockerSide = consoleSide === 'W' ? 'N' : 'W';
    if (lockerSide === 'N') {
      const lx = w * 0.30;
      this.add(root, this.box(0.95, 1.72, 0.42), P, [lx, 0.88, -d / 2 + 0.30]);
      this.add(root, this.box(0.88, 1.55, 0.05), W, [lx, 0.88, -d / 2 + 0.52]);
      this.add(root, this.box(0.06, 0.28, 0.05), D, [lx + 0.27, 0.85, -d / 2 + 0.55]);
    } else {
      const lz = d * 0.30;
      this.add(root, this.box(0.42, 1.72, 0.95), P, [-w / 2 + 0.30, 0.88, lz]);
      this.add(root, this.box(0.05, 1.55, 0.88), W, [-w / 2 + 0.52, 0.88, lz]);
      this.add(root, this.box(0.05, 0.28, 0.06), D, [-w / 2 + 0.55, 0.85, lz + 0.27]);
    }

    const statusMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    statusMat.color.setRGB(2.2, 0.55, 0.25);
    // Small status beacon above the hatch opening
    if (side === 'N' || side === 'S') {
      this.add(root, this.box(0.42, 0.10, 0.05), statusMat,
        [(openA + openB) / 2, 2.72, side === 'N' ? -d / 2 + 0.18 : d / 2 - 0.18]);
    } else {
      this.add(root, this.box(0.05, 0.10, 0.42), statusMat,
        [side === 'W' ? -w / 2 + 0.18 : w / 2 - 0.18, 2.72, (openA + openB) / 2]);
    }
    return { root, glowMats: [lightMat], screenMats: [screenMat, accentMat], beaconMat: statusMat, engineMats: [], beacons: [] };
  }

  createShuttle() {
    const root = new THREE.Group();
    const M = this.mats;
    const hull = M.hull, st = M.steel, gm = M.gunmetal;
    // main fuselage (rear at z=-0.55, front ~+1.45)
    this.add(root, this.box(2.92, 1.62, 1.68), hull, [0, 1.30, 0.35]);
    this.add(root, this.box(2.5, 0.5, 1.2), hull, [0, 2.24, 0.28]);
    this.add(root, this.box(2.98, 0.14, 1.5), st, [0, 2.14, 0.36]);
    this.add(root, this.box(2.98, 0.12, 1.5), M.steelDark, [0, 0.52, 0.36]);
    // lower belly/skid plate
    this.add(root, this.box(2.4, 0.34, 1.5), M.reactor, [0, 0.58, 0.35]);
    // front board/intake wedge
    this.add(root, this.box(2.3, 0.95, 0.5), hull, [0, 0.98, 1.34]);
    this.add(root, this.box(1.7, 0.28, 0.42), st, [0, 1.48, 1.32]);
    // cockpit canopy
    this.add(root, this.box(1.5, 0.55, 0.85), M.reactor, [0, 1.95, 0.98], [-0.18, 0, 0]);
    this.add(root, this.box(1.28, 0.36, 0.42), M.glass, [0, 1.97, 1.27], [-0.22, 0, 0]);
    // canopy frames
    for (const sx of [-0.42, 0.42]) this.add(root, this.box(0.06, 0.44, 0.46), gm, [sx, 1.97, 1.27], [-0.22, 0, 0]);
    this.add(root, this.box(1.32, 0.05, 0.48), gm, [0, 2.15, 1.25], [-0.22, 0, 0]);
    // interior cockpit glow
    const canopyGlow = new THREE.MeshBasicMaterial({ color: 0xffffff });
    canopyGlow.color.setHex(0x53d8ff).multiplyScalar(1.6);
    this.add(root, this.box(0.9, 0.12, 0.04), canopyGlow, [0, 1.90, 1.17], [-0.2, 0, 0]);
    // ramp / boarding door (front lower center)
    this.add(root, this.box(1.12, 1.22, 0.10), st, [0, 0.95, 1.50]);
    this.add(root, this.box(0.92, 1.02, 0.06), gm, [0, 0.93, 1.56]);
    this.add(root, this.box(0.08, 1.02, 0.08), M.rubber, [0, 0.93, 1.58]);
    this.add(root, this.box(0.92, 0.16, 0.075), M.hazard, [0, 0.42, 1.575]);
    this.add(root, this.box(0.92, 0.06, 0.075), st, [0, 1.45, 1.575]);
    const rampGlow = new THREE.MeshBasicMaterial({ color: 0xffffff });
    rampGlow.color.setHex(0xffb347).multiplyScalar(2.7);
    for (const sx of [-0.53, 0.53]) {
      this.add(root, this.box(0.07, 1.04, 0.04), rampGlow, [sx, 0.94, 1.58]);
    }
    this.add(root, this.box(0.80, 0.045, 0.04), rampGlow, [0, 1.54, 1.58]);
    // side armour + thruster nacelles
    const engineMats = [];
    for (const sx of [-1, 1]) {
      this.add(root, this.box(0.32, 1.05, 1.55), hull, [sx * 1.47, 1.28, 0.24]);
      this.add(root, this.box(0.36, 0.16, 1.25), st, [sx * 1.50, 0.70, 0.28]);
      this.add(root, this.box(0.30, 0.2, 0.9), M.hazard, [sx * 1.50, 0.84, 0.30]);
      // engine pod
      this.add(root, this.box(0.54, 0.72, 0.78), M.reactor, [sx * 1.44, 1.42, -0.18]);
      this.add(root, this.cyl(0.26, 0.30, 0.52, 12), gm, [sx * 1.44, 1.42, -0.66], [Math.PI / 2, 0, 0]);
      this.add(root, this.cyl(0.22, 0.25, 0.16, 12), st, [sx * 1.44, 1.42, -0.88], [Math.PI / 2, 0, 0]);
      const eMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
      eMat.color.setHex(0xffb04a).multiplyScalar(2.2);
      this.add(root, this.cyl(0.20, 0.20, 0.025, 14), eMat, [sx * 1.44, 1.42, -0.95], [Math.PI / 2, 0, 0]);
      this.add(root, this.torus(0.25, 0.035, 6, 18), st, [sx * 1.44, 1.42, -0.88], [0, 0, 0]);
      engineMats.push(eMat);
      // side windows
      this.add(root, this.box(0.03, 0.22, 0.34), M.glass, [sx * 1.635, 1.52, 0.62]);
      this.add(root, this.box(0.04, 0.05, 0.40), gm, [sx * 1.64, 1.66, 0.62]);
      // landing struts
      this.add(root, this.box(0.16, 0.56, 0.18), gm, [sx * 1.10, 0.28, 0.90]);
      this.add(root, this.box(0.38, 0.10, 0.55), st, [sx * 1.10, 0.06, 0.92]);
      this.add(root, this.box(0.15, 0.52, 0.17), gm, [sx * 1.10, 0.28, -0.22]);
      this.add(root, this.box(0.38, 0.10, 0.55), st, [sx * 1.10, 0.06, -0.24]);
      // hydraulics / pipes
      this.add(root, this.cyl(0.03, 0.03, 0.52, 6), st, [sx * 1.20, 0.95, 1.28], [0, 0, sx * 0.25]);
    }
    // top details: antenna, sensor pod, beacon
    this.add(root, this.cyl(0.05, 0.07, 0.24, 8), st, [0, 2.45, 0.20]);
    this.add(root, this.cyl(0.02, 0.02, 0.62, 6), gm, [-0.5, 2.70, 0.08]);
    this.add(root, this.box(0.18, 0.15, 0.32), gm, [0.55, 2.44, 0.30]);
    this.add(root, this.box(0.10, 0.06, 0.12), M.glass, [0.55, 2.44, 0.47]);
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    beaconMat.color.setHex(0xff3b28).multiplyScalar(2.4);
    for (const sx of [-1, 1]) {
      this.add(root, this.sphere(0.055, 8, 6), beaconMat, [sx * 1.55, 2.02, 0.80]);
    }
    // top hatch / panel lines / rivets
    this.add(root, this.box(0.85, 0.06, 0.80), st, [0, 2.52, 0.42]);
    this.add(root, this.torus(0.26, 0.035, 6, 18), gm, [0, 2.55, 0.42], [Math.PI / 2, 0, 0]);
    // docking clamp arms toward wall
    for (const sx of [-1, 1]) {
      this.add(root, this.box(0.14, 0.14, 0.62), gm, [sx * 0.9, 1.85, -0.55]);
      this.add(root, this.box(0.22, 0.22, 0.18), st, [sx * 0.9, 1.85, -0.86]);
    }
    // twin canted tail fins + side stabiliser winglets + brow armour
    for (const sx of [-1, 1]) {
      this.add(root, this.box(0.10, 0.56, 0.72), hull, [sx * 0.95, 2.58, -0.26], [0.12, 0, sx * 0.16]);
      this.add(root, this.box(0.12, 0.10, 0.76), M.hazard, [sx * 0.99, 2.30, -0.26], [0.12, 0, sx * 0.16]);
      this.add(root, this.box(0.30, 0.18, 0.92), M.steelDark, [sx * 1.72, 1.28, 0.30]);
      this.add(root, this.box(0.34, 0.10, 0.74), M.hazard, [sx * 1.74, 1.20, 0.30]);
      this.add(root, this.cyl(0.025, 0.025, 0.55, 6), gm, [sx * 1.76, 1.50, -0.10], [Math.PI / 2, 0, 0]);
    }
    this.add(root, this.box(1.28, 0.20, 0.38), M.hullDark, [0, 1.70, 1.42], [-0.32, 0, 0]);
    // small under-hull work lights
    const workMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    workMat.color.setHex(0xfff0c8).multiplyScalar(2.2);
    this.add(root, this.box(0.35, 0.05, 0.08), workMat, [0, 0.39, 1.35]);

    return {
      root,
      glowMats: [rampGlow, canopyGlow, workMat],
      engineMats,
      beaconMat,
      beacons: [],
    };
  }

  createReactor() {
    const root = new THREE.Group();
    const M = this.mats;
    const stripMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    stripMat.color.setHex(0x3fe8ff).multiplyScalar(3.0);
    // floor plinth filling the reactor footprint + circular base
    this.add(root, this.box(7.98, 0.14, 7.98), M.reactor, [0, 0.07, 0]);
    this.add(root, this.cyl(3.50, 3.62, 0.32, 40), M.reactor, [0, 0.16, 0]);
    this.add(root, this.cyl(3.20, 3.38, 0.20, 40), M.steel, [0, 0.40, 0]);
    this.add(root, this.torus(3.55, 0.085, 6, 44), M.hazard, [0, 0.32, 0], [Math.PI / 2, 0, 0]);
    this.add(root, this.torus(2.95, 0.07, 6, 40), M.gunmetal, [0, 0.50, 0], [Math.PI / 2, 0, 0]);
    // outer pylons + containment rings
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      const px = Math.cos(a) * 3.02, pz = Math.sin(a) * 3.02;
      this.add(root, this.cyl(0.17, 0.20, 2.50, 10), M.reactor, [px, 1.78, pz]);
      this.add(root, this.box(0.42, 0.18, 0.42), M.steel, [px, 0.56, pz]);
      this.add(root, this.box(0.38, 0.20, 0.38), M.steel, [px, 2.96, pz]);
      this.add(root, this.box(0.12, 1.95, 0.10), M.gunmetal, [px * 0.88, 1.78, pz * 0.88], [0, -a, 0]);
      // pylon warning stripe
      this.add(root, this.box(0.26, 0.18, 0.26), M.hazard, [px, 1.15, pz]);
    }
    for (const ry of [0.95, 1.75, 2.55]) {
      this.add(root, this.torus(3.02, 0.10, 8, 48), M.gunmetal, [0, ry, 0], [Math.PI / 2, 0, 0]);
    }
    // coolant conduits at 4 diagonal corners
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + i * Math.PI / 2;
      const px = Math.cos(a) * 2.25, pz = Math.sin(a) * 2.25;
      this.add(root, this.cyl(0.14, 0.14, 2.42, 10), M.steel, [px, 1.66, pz]);
      this.add(root, this.cyl(0.085, 0.085, 1.80, 10), stripMat, [px, 1.66, pz]);
      for (const ry of [0.72, 1.40, 2.08, 2.70]) {
        this.add(root, this.torus(0.16, 0.035, 5, 14), M.steelDark, [px, ry, pz], [Math.PI / 2, 0, 0]);
      }
      this.add(root, this.box(0.42, 0.22, 0.42), M.hazard, [px, 0.62, pz]);
      this.add(root, this.cyl(0.22, 0.22, 0.12, 12), M.steelDark, [px, 1.32, pz]);
    }
    // central containment vessel
    this.add(root, this.cyl(1.62, 1.78, 0.46, 28), M.reactor, [0, 0.68, 0]);
    this.add(root, this.torus(1.65, 0.09, 6, 36), M.steel, [0, 0.94, 0], [Math.PI / 2, 0, 0]);
    // glowing plasma core (inner bright + outer translucent)
    const coreMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    coreMat.color.setRGB(0.45, 2.5, 3.1);
    this.add(root, this.cyl(0.52, 0.52, 2.15, 18), coreMat, [0, 1.98, 0]);
    const outerMat = new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0.18,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    outerMat.color.setRGB(0.25, 1.4, 1.9);
    this.add(root, this.cyl(0.95, 0.95, 2.28, 24, true), outerMat, [0, 1.98, 0]);
    // inner graphite ribs around core
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      this.add(root, this.box(0.10, 2.12, 0.16), M.steelDark,
        [Math.cos(a) * 0.82, 1.98, Math.sin(a) * 0.82], [0, -a + Math.PI / 2, 0]);
    }
    // rotating accelerator rings
    const rings = [];
    for (let i = 0; i < 3; i++) {
      const rg = this.pivot(root, [0, 1.25 + i * 0.72, 0], [i === 1 ? 0.28 : -0.18, 0, i === 2 ? 0.34 : 0.12]);
      this.add(rg, this.torus(1.42 - i * 0.06, 0.085, 8, 40), M.steel, [0, 0, 0]);
      this.add(rg, this.torus(1.41 - i * 0.06, 0.028, 6, 40), stripMat, [0, 0, 0]);
      for (let k = 0; k < 4; k++) {
        const a = k * Math.PI / 2;
        this.add(rg, this.box(0.26, 0.22, 0.30), M.gunmetal,
          [Math.cos(a) * 1.42, 0, Math.sin(a) * 1.42], [0, -a, 0]);
        this.add(rg, this.box(0.12, 0.06, 0.12), stripMat,
          [Math.cos(a) * 1.55, 0.12, Math.sin(a) * 1.55]);
      }
      rings.push(rg);
    }
    // top emitter cap + ceiling column
    this.add(root, this.cyl(1.72, 1.56, 0.42, 28), M.reactor, [0, 3.0, 0]);
    this.add(root, this.torus(1.62, 0.08, 6, 36), M.steel, [0, 2.82, 0], [Math.PI / 2, 0, 0]);
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2 + Math.PI / 4;
      this.add(root, this.box(0.34, 0.30, 0.34), M.gunmetal,
        [Math.cos(a) * 1.48, 3.0, Math.sin(a) * 1.48], [0, -a, 0]);
      this.add(root, this.cyl(0.16, 0.22, 0.42, 10), M.steel,
        [Math.cos(a) * 1.48, 3.28, Math.sin(a) * 1.48]);
    }
    this.add(root, this.cyl(0.70, 0.90, 0.55, 18), M.steelDark, [0, 3.12, 0]);
    this.add(root, this.sphere(0.26, 12, 8), stripMat, [0, 2.96, 0]);
    // ceiling umbilicals
    for (const [x, z] of [[1.15, 0.55], [-1.05, 0.7], [0.35, -1.2], [-0.7, -0.9]]) {
      this.add(root, this.cyl(0.09, 0.09, 0.45, 8), M.cable, [x, 3.05, z]);
    }
    return { root, coreMat, outerMat, stripMat, rings, ringsSpin: [0.35, -0.42, 0.55] };
  }

  createCorpse() {
    const root = new THREE.Group();
    const M = this.mats;
    // blood pool
    const pool = new THREE.Mesh(this.plane(1.5, 1.5), M.bloodDecal);
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(0.05, 0.02, 0.1);
    pool.receiveShadow = false;
    root.add(pool);
    // torso
    this.add(root, this.box(0.46, 0.26, 0.62), M.armorDark, [0, 0.18, -0.05], [0.06, 0.1, 0.04]);
    this.add(root, this.box(0.36, 0.16, 0.34), M.armor, [0, 0.30, -0.10], [0.1, 0.05, 0]);
    this.add(root, this.box(0.18, 0.10, 0.16), M.flesh, [0.06, 0.32, -0.02], [0.05, 0, 0]);
    // head/helmet
    this.add(root, this.sphere(0.145, 10, 8), M.armor, [0.16, 0.17, -0.48], [0.3, 0.5, 0.8]);
    this.add(root, this.box(0.18, 0.05, 0.06), M.glass, [0.13, 0.22, -0.58], [0.2, 0.5, 0.8]);
    // legs splayed
    this.limb(root, [0.13, 0.13, 0.28], [0.24, 0.09, 0.86], 0.09, M.suit, M.armorDark, 0.55);
    this.limb(root, [-0.13, 0.13, 0.26], [-0.34, 0.10, 0.80], 0.09, M.suit, M.armorDark, 0.55);
    this.add(root, this.box(0.16, 0.13, 0.24), M.armorDark, [0.27, 0.08, 0.98], [0, 0.2, 0]);
    this.add(root, this.box(0.16, 0.13, 0.24), M.armorDark, [-0.38, 0.08, 0.91], [0, -0.3, 0]);
    // arms
    this.limb(root, [0.26, 0.17, -0.22], [0.62, 0.10, -0.34], 0.065, M.suit, M.armorDark, 0.5);
    this.limb(root, [-0.26, 0.17, -0.20], [-0.56, 0.10, 0.15], 0.065, M.suit, M.armorDark, 0.5);
    this.add(root, this.box(0.11, 0.09, 0.14), M.rubber, [0.68, 0.09, -0.36]);
    this.add(root, this.box(0.11, 0.09, 0.14), M.rubber, [-0.62, 0.09, 0.18]);
    // loot glow on chest
    this.add(root, this.sphere(0.026, 8, 6), M.glowAmber, [0.06, 0.37, -0.06]);
    const gl = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this.tex.glow, color: 0xffb347, transparent: true, opacity: 0.75,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    gl.scale.set(0.32, 0.32, 1);
    gl.position.set(0.06, 0.40, -0.06);
    gl.material.opacity = 0.45;
    root.add(gl);
    return { root, glowSprite: gl };
  }

  createCache() {
    const root = new THREE.Group();
    const M = this.mats;
    this.add(root, this.box(0.62, 0.42, 0.58), M.prop, [0, 0.21, 0]);
    this.add(root, this.box(0.66, 0.06, 0.62), M.steelDark, [0, 0.44, 0]);
    this.add(root, this.box(0.66, 0.05, 0.62), M.steelDark, [0, 0.03, 0]);
    for (const sx of [-1, 1]) {
      this.add(root, this.box(0.055, 0.44, 0.62), M.hazard, [sx * 0.26, 0.23, 0]);
      this.add(root, this.box(0.10, 0.10, 0.10), M.steel, [sx * 0.28, 0.43, 0.22]);
      this.add(root, this.box(0.10, 0.10, 0.10), M.steel, [sx * 0.28, 0.43, -0.22]);
    }
    this.add(root, this.box(0.48, 0.30, 0.04), M.steel, [0, 0.22, 0.30]);
    this.add(root, this.box(0.16, 0.10, 0.05), M.gunmetal, [0, 0.25, 0.33]);
    // beacon
    this.add(root, this.cyl(0.06, 0.08, 0.10, 8), M.gunmetal, [0.18, 0.52, 0.14]);
    this.add(root, this.sphere(0.032, 8, 6), M.glowAmber, [0.18, 0.59, 0.14]);
    const gl = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this.tex.glow, color: 0xffb347, transparent: true, opacity: 0.7,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    gl.scale.set(0.34, 0.34, 1); gl.position.set(0.18, 0.60, 0.14);
    gl.material.opacity = 0.45;
    root.add(gl);
    return { root, glowSprite: gl };
  }

  createLever() {
    const root = new THREE.Group();
    const M = this.mats;
    // floor pedestal console
    this.add(root, this.box(0.85, 0.16, 0.72), M.steelDark, [0, 0.08, 0]);
    this.add(root, this.box(0.62, 0.78, 0.48), M.prop, [0, 0.56, 0]);
    this.add(root, this.box(0.72, 0.12, 0.58), M.hazard, [0, 0.96, 0]);
    this.add(root, this.box(0.56, 0.20, 0.50), M.steel, [0, 1.06, 0.02]);
    // side rails / cage
    for (const sx of [-1, 1]) {
      this.add(root, this.cyl(0.022, 0.022, 0.42, 6), M.gunmetal, [sx * 0.27, 1.22, -0.10]);
      this.add(root, this.cyl(0.022, 0.022, 0.42, 6), M.gunmetal, [sx * 0.27, 1.22, 0.18]);
      this.add(root, this.cyl(0.022, 0.022, 0.28, 6), M.gunmetal, [sx * 0.27, 1.43, 0.04], [Math.PI / 2, 0, 0]);
    }
    // hazard chevrons + label
    for (let i = 0; i < 3; i++) this.add(root, this.box(0.50, 0.09, 0.03), M.hazard, [0, 0.26 + i * 0.17, 0.255]);
    // screen
    const screenMat = new THREE.MeshBasicMaterial({ map: this.tex.screen, color: 0xffffff });
    screenMat.color.setRGB(1.35, 1.35, 1.35);
    const scr = this.pivot(root, [0, 1.14, 0.25], [-0.55, 0, 0]);
    this.add(scr, this.box(0.50, 0.32, 0.06), M.steelDark, [0, 0, 0]);
    const sm = new THREE.Mesh(this.plane(0.38, 0.22), screenMat);
    sm.position.set(0, 0, 0.035); scr.add(sm);
    // big lever
    const leverPivot = this.pivot(root, [0, 1.12, 0.10], [0, 0, 0]);
    this.add(leverPivot, this.cyl(0.075, 0.075, 0.16, 10), M.steelDark, [0, 0, 0], [0, 0, Math.PI / 2]);
    this.add(leverPivot, this.box(0.06, 0.44, 0.09), M.steel, [0, 0.22, 0]);
    this.add(leverPivot, this.box(0.14, 0.12, 0.16), M.glowRed, [0, 0.46, 0]);
    this.add(leverPivot, this.box(0.16, 0.05, 0.18), M.hazard, [0, 0.52, 0]);
    // status LED
    const ledMat = new THREE.MeshBasicMaterial({ color: 0xff3a2a });
    this.add(root, this.box(0.22, 0.08, 0.04), ledMat, [0, 0.90, 0.30]);
    return { root, leverPivot, ledMat, screenMat };
  }
}
