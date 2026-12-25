// Procedural zero-raster texture synthesis for Hull Punch.
// Generates tiling PBR surfaces (albedo + normal + roughness) plus decals,
// emissive screens, organic growth and VFX sprites. Everything is synthesized
// in code from fixed seeds; no image assets ship with the game.
import * as THREE from '../vendor/three.module.js';
import { RNG } from '/shared/rng.js';

// ---------------- Canvas / texture helpers ----------------
function makeCanvas(w, h = w) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

// Tileable value noise (periodic lattice).
function makeNoise(rng, freq) {
  const grid = new Float32Array(freq * freq);
  for (let i = 0; i < grid.length; i++) grid[i] = rng.next();
  return (u, v) => {
    const x = u * freq, y = v * freq;
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const fx = x - x0, fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const w = (ix, iy) => grid[((iy % freq + freq) % freq) * freq + ((ix % freq + freq) % freq)];
    const a = w(x0, y0), b = w(x0 + 1, y0), c = w(x0, y0 + 1), d = w(x0 + 1, y0 + 1);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };
}

function fbm(rng, baseFreq, octaves = 3) {
  const ns = [];
  for (let i = 0; i < octaves; i++) ns.push(makeNoise(rng, baseFreq << i));
  return (u, v) => {
    let sum = 0, amp = 1, norm = 0;
    for (let i = 0; i < octaves; i++) { sum += ns[i](u, v) * amp; norm += amp; amp *= 0.5; }
    return sum / norm;
  };
}

// Ridged/billowy noise for organic surfaces and torn metal.
function ridged(rng, baseFreq, octaves = 2) {
  const f = fbm(rng, baseFreq, octaves);
  return (u, v) => {
    let sum = 0, amp = 1, norm = 0;
    let uu = u, vv = v;
    for (let i = 0; i < octaves; i++) {
      const n = f(uu, vv);
      sum += Math.abs(n * 2 - 1) * amp;
      norm += amp; amp *= 0.55;
      uu = u * (i + 1.7) + 0.13; vv = v * (i + 1.7) + 0.37;
    }
    return sum / norm;
  };
}

function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
function clamp255(v) { return v < 0 ? 0 : v > 255 ? 255 : v | 0; }
function lerp(a, b, t) { return a + (b - a) * t; }
function smoothstep(a, b, x) {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}
function mix3(a, b, t) {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

function makeTex(canvas, { repeat = true, srgb = true, anisotropy = 8 } = {}) {
  const t = new THREE.CanvasTexture(canvas);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = anisotropy;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  if (repeat) { t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.RepeatWrapping; }
  else { t.wrapS = THREE.ClampToEdgeWrapping; t.wrapT = THREE.ClampToEdgeWrapping; }
  t.needsUpdate = true;
  return t;
}

// Sample a per-pixel surface generator into albedo + roughness canvases and a
// float heightfield; derive a tangent-space normal map from the heightfield.
function buildSurface(size, sampler, { normalStrength = 4.2, wrap = true } = {}) {
  const cA = makeCanvas(size), ctxA = cA.getContext('2d');
  const cR = makeCanvas(size), ctxR = cR.getContext('2d');
  const imgA = ctxA.createImageData(size, size);
  const imgR = ctxR.createImageData(size, size);
  const H = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      const s = sampler(u, v, x, y);
      const i = (y * size + x) * 4;
      imgA.data[i] = clamp255(s.r);
      imgA.data[i + 1] = clamp255(s.g);
      imgA.data[i + 2] = clamp255(s.b);
      imgA.data[i + 3] = 255;
      H[y * size + x] = clamp01(s.h ?? 0.5);
      const rv = clamp255(clamp01(s.rough ?? 0.55) * 255);
      imgR.data[i] = rv; imgR.data[i + 1] = rv; imgR.data[i + 2] = rv; imgR.data[i + 3] = 255;
    }
  }
  ctxA.putImageData(imgA, 0, 0);
  ctxR.putImageData(imgR, 0, 0);

  // Normal map via wrapped Sobel of the heightfield.
  const cN = makeCanvas(size), ctxN = cN.getContext('2d');
  const imgN = ctxN.createImageData(size, size);
  const scale = normalStrength * size / 128;
  const at = (x, y) => {
    if (wrap) return H[((y % size + size) % size) * size + ((x % size + size) % size)];
    const xx = clamp(x, 0, size - 1), yy = clamp(y, 0, size - 1);
    return H[yy * size + xx];
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = at(x - 1, y - 1), t = at(x, y - 1), tr = at(x + 1, y - 1);
      const l = at(x - 1, y), r = at(x + 1, y);
      const bl = at(x - 1, y + 1), b = at(x, y + 1), br = at(x + 1, y + 1);
      const dx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const dy = (bl + 2 * b + br) - (tl + 2 * t + tr);
      let nx = -dx * scale, ny = dy * scale, nz = 1;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= inv; ny *= inv; nz *= inv;
      const i = (y * size + x) * 4;
      imgN.data[i] = clamp255((nx * 0.5 + 0.5) * 255);
      imgN.data[i + 1] = clamp255((ny * 0.5 + 0.5) * 255);
      imgN.data[i + 2] = clamp255((nz * 0.5 + 0.5) * 255);
      imgN.data[i + 3] = 255;
    }
  }
  ctxN.putImageData(imgN, 0, 0);
  return { cA, cN, cR };
}

function pbrSet(surf, anisotropy) {
  return {
    map: makeTex(surf.cA, { srgb: true, anisotropy }),
    normalMap: makeTex(surf.cN, { srgb: false, anisotropy }),
    roughnessMap: makeTex(surf.cR, { srgb: false, anisotropy }),
  };
}

function mapSet(canvas, opts = {}) {
  return makeTex(canvas, { srgb: true, ...opts });
}

// ---------------- Surface generators ----------------

// Riveted / welded hull plating with beveled seams, rust drips, grime and
// brushed-metal grain. Used for walls, ceilings, shuttle hull and reactor shell.
function surfaceHull({
  seed = 'hp-hull', size = 256, cells = 2, base = [150, 158, 168],
  rust = 0.45, bright = 1, bolts = true, normalStrength = 2.6,
  seamDark = 0.24, grimeAmt = 1, stripe = null, dark = false,
} = {}) {
  const rng = new RNG(seed);
  const nLarge = fbm(rng, 3, 3);
  const nFine = fbm(rng, 18, 2);
  const nBrushed = fbm(rng, 7, 2);
  const streak = makeNoise(rng, 9);
  const scratchN = makeNoise(rng, 52);
  const chipN = fbm(rng, 12, 2);
  const plateVar = [];
  for (let i = 0; i < cells * cells; i++) plateVar.push(0.9 + rng.next() * 0.19);
  const boltUV = [[0.09, 0.09], [0.91, 0.09], [0.09, 0.91], [0.91, 0.91], [0.5, 0.08], [0.5, 0.92]];
  const boltR = Math.max(1.6, size / cells * 0.018);
  const cellSize = size / cells;
  const rustPale = [168, 108, 62];
  const rustDark = [104, 58, 32];
  return buildSurface(size, (u, v, x, y) => {
    const col = Math.floor(u * cells) % cells;
    const row = Math.floor(v * cells) % cells;
    const pv = plateVar[row * cells + col];
    const lx = u * cells - Math.floor(u * cells); // 0..1 inside plate
    const ly = v * cells - Math.floor(v * cells);
    const px = lx * cellSize, py = ly * cellSize;
    const ex = Math.min(px, cellSize - px), ey = Math.min(py, cellSize - py);
    const edge = Math.min(ex, ey);

    let shade = pv * bright;
    let h = 0.56;
    let rough = 0.4;

    // Plate seams + bevel catchlights.
    if (edge < 1.1) { shade *= seamDark; h = 0.1; rough = 0.86; }
    else if (edge < 2.2) { shade *= 1.17; h = 0.78; rough = 0.26; }
    else if (edge < 4.2) { shade *= 0.9; h = 0.48; rough = 0.5; }
    else {
      // subtle dished plate surface
      const dish = Math.min(1, edge / 18) * 0.04;
      h += dish;
    }

    // Brushed / rolled grain (directional per plate by row)
    const horizontal = (col + row) % 2 === 0;
    const g1 = nBrushed(horizontal ? u * 2.2 : u * 1.2, horizontal ? v * 1.2 : v * 2.2) - 0.5;
    const g2 = nFine(u * 2, v * 2) - 0.5;
    shade *= 0.93 + g1 * 0.10 + g2 * 0.07;
    h += g1 * 0.016 + g2 * 0.003;

    // Micro-scratches catch the light.
    const sc = Math.max(0, scratchN(u * 3.1, v * 11.7 + row * 0.7) - 0.74) * 3.2;
    if (sc > 0) { shade *= 1 + sc * 0.16; h += sc * 0.035; rough = Math.max(0.3, rough - sc * 0.10); }

    let r = base[0] * shade, g = base[1] * shade, b = base[2] * shade;

    // Painted stripe band (e.g. hazard/ID stripes on hull).
    if (stripe && ly > stripe.y && ly < stripe.y + stripe.h) {
      const st = ((lx * (stripe.freq || 4) + ly * 0.4) % 1) < 0.5;
      const pc = st ? stripe.a : stripe.b;
      const wear = Math.max(0, chipN(u * 1.7, v * 1.7) - 0.48) * 2.2;
      const amt = clamp01(1 - wear * 0.85);
      r = lerp(r, pc[0], amt * (stripe.opacity ?? 0.9));
      g = lerp(g, pc[1], amt * (stripe.opacity ?? 0.9));
      b = lerp(b, pc[2], amt * (stripe.opacity ?? 0.9));
      h += 0.03 * amt;
    }

    // Rust drips from the top seam of each plate.
    if (rust > 0) {
      const drip = Math.max(0, streak(u * cells * 2, v * 0.16 + row * 0.37) - 0.54) * 2.7;
      const fade = Math.max(0, 1 - ly * 1.75) * (edge > 2.1 ? 1 : 0.35);
      const rustAmt = Math.min(0.62, drip * fade * rust);
      if (rustAmt > 0.01) {
        const rc = mix3(rustDark, rustPale, nFine(u * 3, v * 3));
        r = r * (1 - rustAmt) + rc[0] * rustAmt * 0.85;
        g = g * (1 - rustAmt) + rc[1] * rustAmt * 0.85;
        b = b * (1 - rustAmt) + rc[2] * rustAmt * 0.85;
        rough = lerp(rough, 0.92, rustAmt);
        h -= rustAmt * 0.12;
      }
    }

    // Grime / soot accumulation (large patches + lower plate shadow).
    const grime = clamp01(
      Math.max(0, nLarge(u, v) - 0.42) * 0.85 * grimeAmt +
      Math.max(0, ly - 0.78) * 0.45 * grimeAmt
    );
    const gk = 1 - grime * 0.42;
    r *= gk; g *= gk; b *= gk;
    rough = lerp(rough, 0.86, grime * 0.5);

    // Bolts / rivets.
    if (bolts) {
      for (let i = 0; i < boltUV.length; i++) {
        const bx = (boltUV[i][0] - lx) * cellSize;
        const by = (boltUV[i][1] - ly) * cellSize;
        const d = Math.sqrt(bx * bx + by * by);
        if (d < boltR) {
          const t = d / boltR;
          if (t > 0.78) { // dark washer ring
            r *= 0.45; g *= 0.45; b *= 0.45; h = Math.max(h, 0.72);
          } else { // raised head + highlight
            const hv = 1.18 - t * 0.35;
            r *= hv; g *= hv; b *= hv;
            h = Math.max(h, 0.96 - t * 0.2);
            rough = 0.28;
          }
        }
      }
    }

    if (dark) { r *= 0.82; g *= 0.82; b *= 0.84; }
    return { r, g, b, h, rough };
  }, { normalStrength });
}

// Diamond-tread deck plating with oil, scuffs and seams.
function surfaceDeck({ seed = 'hp-deck', size = 256 } = {}) {
  const rng = new RNG(seed);
  const nLarge = fbm(rng, 3, 3);
  const nFine = fbm(rng, 20, 2);
  const scratchN = makeNoise(rng, 46);
  const cellSize = size / 2;
  const p = 16;
  return buildSurface(size, (u, v, x, y) => {
    const px = x % cellSize, py = y % cellSize;
    const ex = Math.min(px, cellSize - px), ey = Math.min(py, cellSize - py);
    const edge = Math.min(ex, ey);
    let shade = 1;
    let h = 0.42;
    let rough = 0.5;
    if (edge < 1.1) { shade = 0.28; h = 0.08; rough = 0.88; }
    else if (edge < 2.3) { shade = 1.14; h = 0.62; rough = 0.32; }
    else if (edge < 4.4) { shade = 0.88; h = 0.4; rough = 0.55; }

    // Raised diamond lozenges (alternating diagonal).
    const bx = Math.floor(x / p), by = Math.floor(y / p);
    const lx = (x % p) / p - 0.5, ly = (y % p) / p - 0.5;
    const alt = (bx + by) & 1;
    const a = alt ? (lx * 0.707 + ly * 0.707) : (lx * 0.707 - ly * 0.707);
    const bv = alt ? (-lx * 0.707 + ly * 0.707) : (lx * 0.707 + ly * 0.707);
    const loz = 1 - Math.max(Math.abs(a) / 0.30, Math.abs(bv) / 0.10);
    if (loz > 0 && edge > 4) {
      const k = clamp01(loz * 1.3);
      shade += k * 0.14;
      h = Math.max(h, 0.5 + k * 0.42);
      rough = lerp(rough, 0.26, k * 0.7);
    }

    const n1 = nLarge(u, v), n2 = nFine(u * 2, v * 2);
    shade *= 0.9 + n1 * 0.12 + n2 * 0.07;
    const sc = Math.max(0, scratchN(u * 3, v * 9) - 0.76) * 3;
    if (sc > 0) { shade *= 1 + sc * 0.24; h += sc * 0.06; rough -= sc * 0.14; }

    // Scattered stains / oil.
    const stain = Math.max(0, nLarge(u + 0.37, v + 0.61) - 0.5) * 1.4;
    const r = 142 * shade * (1 - stain * 0.28);
    const g = 149 * shade * (1 - stain * 0.26);
    const b = 158 * shade * (1 - stain * 0.22);
    rough = lerp(rough, 0.22, clamp01(stain * 0.5));
    return { r, g, b, h, rough };
  }, { normalStrength: 3.0 });
}

// Diagonal hazard striping, worn and chipped.
function surfaceHazard({ seed = 'hp-hazard', size = 128 } = {}) {
  const rng = new RNG(seed);
  const nFine = fbm(rng, 14, 2);
  const chip = fbm(rng, 8, 2);
  const scratchN = makeNoise(rng, 40);
  const yellow = [212, 164, 38], darkC = [26, 27, 31], metal = [96, 100, 106];
  return buildSurface(size, (u, v, x, y) => {
    const period = 32;
    const stripe = (((x + y) % period) + period) % period < period / 2;
    const base = stripe ? yellow : darkC;
    const n = nFine(u * 2, v * 2);
    const wear = clamp01((chip(u * 1.6, v * 1.6) - 0.44) * 2.6 + Math.max(0, n - 0.62) * 0.6);
    let col = mix3(base, metal, wear * 0.92);
    const sc = Math.max(0, scratchN(u * 2, v * 6) - 0.75) * 2.8;
    const shade = (0.82 + n * 0.34) * (1 + sc * 0.25);
    col = [col[0] * shade, col[1] * shade, col[2] * shade];
    const h = stripe ? 0.62 - wear * 0.28 + sc * 0.05 : 0.5 - wear * 0.2;
    const rough = lerp(stripe ? 0.52 : 0.62, 0.85, wear);
    return { r: col[0], g: col[1], b: col[2], h, rough };
  }, { normalStrength: 2.2 });
}

// Generic painted / worn industrial metal for props, lockers and crates.
function surfacePainted({
  seed = 'hp-prop', size = 128, base = [102, 110, 121], accent = null,
  panelSize = 64, rust = 0.35, normalStrength = 2.4,
} = {}) {
  const rng = new RNG(seed);
  const nLarge = fbm(rng, 4, 3);
  const nFine = fbm(rng, 16, 2);
  const chipN = fbm(rng, 10, 2);
  const scratchN = makeNoise(rng, 42);
  return buildSurface(size, (u, v, x, y) => {
    const lx = (x % panelSize) / panelSize, ly = (y % panelSize) / panelSize;
    const ex = Math.min(x % panelSize, panelSize - (x % panelSize));
    const ey = Math.min(y % panelSize, panelSize - (y % panelSize));
    const edge = Math.min(ex, ey);
    let shade = 0.92;
    let h = 0.52, rough = 0.48;
    if (edge < 1.0) { shade *= 0.42; h = 0.16; rough = 0.8; }
    else if (edge < 2.0) { shade *= 1.12; h = 0.68; rough = 0.34; }
    const n = nLarge(u, v), nf = nFine(u * 2, v * 2);
    shade *= 0.86 + n * 0.16 + nf * 0.08;
    let r = base[0] * shade, g = base[1] * shade, b = base[2] * shade;

    // Chipped paint revealing primer/metal and small rust blooms.
    const chip = clamp01((chipN(u * 1.7, v * 1.7) - 0.55) * 3.4 + Math.max(0, edge < 3 ? 0.4 : 0));
    if (chip > 0.01) {
      const rc = mix3([112, 118, 126], [126, 78, 44], nf);
      r = lerp(r, rc[0], chip * 0.85);
      g = lerp(g, rc[1], chip * 0.85);
      b = lerp(b, rc[2], chip * 0.85);
      h -= chip * 0.1;
      rough = lerp(rough, 0.88, chip);
    }
    // Rust gradients.
    const rustAmt = clamp01((nLarge(u + 0.3, v + 0.7) - 0.55) * 1.7) * rust;
    if (rustAmt > 0) {
      r = lerp(r, 124, rustAmt); g = lerp(g, 76, rustAmt); b = lerp(b, 44, rustAmt);
      rough = lerp(rough, 0.9, rustAmt);
    }
    // Painted accent band.
    if (accent && ly > 0.18 && ly < 0.36) {
      const strip = (((lx * 8) | 0) % 2) === 0 ? accent : [base[0] * 0.6, base[1] * 0.6, base[2] * 0.6];
      const wa = clamp01(1 - chip * 0.7);
      r = lerp(r, strip[0] * shade, wa); g = lerp(g, strip[1] * shade, wa); b = lerp(b, strip[2] * shade, wa);
    }
    const sc = Math.max(0, scratchN(u * 2.5, v * 8) - 0.76) * 2.8;
    if (sc > 0) { r = r * (1 + sc * 0.14); g = g * (1 + sc * 0.14); b = b * (1 + sc * 0.14); h += sc * 0.02; rough -= sc * 0.07; }
    return { r, g, b, h, rough };
  }, { normalStrength });
}

// Dark bare gunmetal with fine machining marks, oil and edge wear.
function surfaceGunmetal({ seed = 'hp-gun', size = 128, base = [76, 84, 96] } = {}) {
  const rng = new RNG(seed);
  const nLarge = fbm(rng, 5, 2);
  const nFine = fbm(rng, 32, 2);
  const scratchN = makeNoise(rng, 54);
  return buildSurface(size, (u, v) => {
    const n = nLarge(u, v), nf = nFine(u * 2, v * 2);
    const sc = Math.max(0, scratchN(u * 2.2, v * 12) - 0.72) * 3.2;
    const shade = (0.8 + n * 0.2 + nf * 0.06) * (1 + sc * 0.14);
    let r = base[0] * shade, g = base[1] * shade, b = base[2] * shade;
    // faint brown oil tarnish
    const oil = clamp01((nLarge(u + 0.4, v + 0.2) - 0.5) * 1.5);
    r = lerp(r, 52, oil * 0.18); g = lerp(g, 48, oil * 0.18); b = lerp(b, 44, oil * 0.18);
    const h = 0.5 + nf * 0.025 + sc * 0.02 - oil * 0.03;
    const rough = clamp01(0.46 + oil * 0.22 - sc * 0.06 + nf * 0.04);
    return { r, g, b, h, rough };
  }, { normalStrength: 2.0 });
}

// Square grille / vent mesh.
function surfaceGrate({ seed = 'hp-grate', size = 128 } = {}) {
  const rng = new RNG(seed);
  const n = fbm(rng, 8, 2);
  const period = 16;
  return buildSurface(size, (u, v, x, y) => {
    const lx = x % period, ly = y % period;
    const barX = lx < 4, barY = ly < 4;
    let r, g, b, h, rough;
    const nn = n(u * 1.5, v * 1.5);
    if (barX || barY) {
      const edgeHi = (lx === 1 || ly === 1) ? 1.25 : 1;
      const shade = (0.82 + nn * 0.3) * edgeHi;
      r = 112 * shade; g = 120 * shade; b = 130 * shade;
      h = 0.82; rough = 0.42;
    } else {
      const shade = 0.12 + nn * 0.1;
      r = 62 * shade; g = 68 * shade; b = 78 * shade;
      h = 0.1; rough = 0.9;
    }
    const rust = clamp01((n(u + 0.2, v + 0.4) - 0.58) * 1.9);
    r = lerp(r, 120, rust * 0.5); g = lerp(g, 76, rust * 0.5); b = lerp(b, 46, rust * 0.5);
    rough = lerp(rough, 0.9, rust * 0.5);
    return { r, g, b, h, rough };
  }, { normalStrength: 2.8 });
}

// Sci-fi power armour plating (marine suits, weapon housings).
function surfaceArmor({ seed = 'hp-armor', size = 128 } = {}) {
  const rng = new RNG(seed);
  const nLarge = fbm(rng, 4, 3);
  const nFine = fbm(rng, 20, 2);
  const scratchN = makeNoise(rng, 48);
  const base = [126, 136, 150];
  const cells = 2, cellSize = size / cells;
  return buildSurface(size, (u, v, x, y) => {
    const col = Math.floor(u * cells) % cells, row = Math.floor(v * cells) % cells;
    const lx = u * cells - Math.floor(u * cells), ly = v * cells - Math.floor(v * cells);
    const px = lx * cellSize, py = ly * cellSize;
    const ex = Math.min(px, cellSize - px), ey = Math.min(py, cellSize - py);
    const edge = Math.min(ex, ey);
    let shade = 0.94 + ((col + row) & 1) * 0.05;
    let h = 0.56, rough = 0.38;
    if (edge < 1.4) { shade *= 0.3; h = 0.12; rough = 0.82; }
    else if (edge < 3.0) { shade *= 1.18; h = 0.8; rough = 0.25; }
    else if (edge < 5.0) { shade *= 0.9; h = 0.5; rough = 0.48; }
    const n = nLarge(u, v), nf = nFine(u * 2, v * 2);
    shade *= 0.93 + n * 0.1 + nf * 0.06;
    const sc = Math.max(0, scratchN(u * 2, v * 8) - 0.74) * 3;
    if (sc > 0) { shade *= 1 + sc * 0.16; h += sc * 0.025; rough -= sc * 0.08; }
    // dark panel accents / vents
    if (lx > 0.42 && lx < 0.58 && ly > 0.45 && ly < 0.62) {
      shade *= 0.55; h = 0.3;
    }
    const r = base[0] * shade, g = base[1] * shade, b = base[2] * shade;
    return { r, g, b, h, rough };
  }, { normalStrength: 2.4 });
}

// Alien chitin: mottled dark violet/brown plates with pores and wet sheen.
function surfaceChitin({ seed = 'hp-chitin', size = 128, base = [38, 33, 44], tone = [78, 64, 86], normalStrength = 2.2 } = {}) {
  const rng = new RNG(seed);
  const nLarge = fbm(rng, 4, 3);
  const nVein = ridged(rng, 6, 2);
  const nFine = fbm(rng, 22, 2);
  return buildSurface(size, (u, v) => {
    const n1 = nLarge(u, v), nv = nVein(u * 1.2, v * 1.2), nf = nFine(u * 2, v * 2);
    // Segmented scale sheen.
    const seg = 0.5 + 0.5 * Math.sin((v * 9 + n1 * 3.2) * Math.PI * 2);
    const ridge = Math.pow(clamp01(1 - Math.abs(nv - 0.5) * 2.3), 5);
    const m = clamp01(n1 * 0.62 + nf * 0.28 + seg * 0.1);
    const c = mix3(base, tone, m);
    const r = c[0] * (0.84 + seg * 0.14) + ridge * 26;
    const g = c[1] * (0.84 + seg * 0.13) + ridge * 12;
    const b = c[2] * (0.86 + seg * 0.15) + ridge * 30;
    const h = clamp01(0.38 + seg * 0.18 + ridge * 0.22 + nf * 0.05);
    const rough = clamp01(0.46 + (1 - seg) * 0.24 - ridge * 0.08 + nf * 0.06);
    return { r, g, b, h, rough };
  }, { normalStrength });
}

// Wet alien flesh / biomass: crimson, purple and ochre tissue with veins.
function surfaceFlesh({ seed = 'hp-flesh', size = 128 } = {}) {
  const rng = new RNG(seed);
  const nLarge = fbm(rng, 4, 3);
  const nVein = ridged(rng, 7, 2);
  const nFine = fbm(rng, 18, 2);
  const deep = [44, 10, 16], mid = [108, 32, 36], pale = [148, 80, 72], purple = [66, 28, 82];
  return buildSurface(size, (u, v) => {
    const n1 = nLarge(u, v), nv = nVein(u * 1.3 + 0.1, v * 1.3 + 0.2), nf = nFine(u * 2, v * 2);
    const l = clamp01(n1 * 0.8 + nf * 0.3);
    let c = mix3(deep, mid, smoothstep(0.25, 0.72, l));
    c = mix3(c, pale, smoothstep(0.62, 0.95, l) * 0.75);
    const vein = Math.pow(clamp01(1 - Math.abs(nv - 0.5) * 2.2), 4);
    c = mix3(c, purple, vein * 0.55);
    const h = clamp01(0.36 + n1 * 0.24 + vein * 0.20 + nf * 0.05);
    const rough = clamp01(0.45 + (1 - l) * 0.25 - vein * 0.06);
    return { r: c[0], g: c[1], b: c[2], h, rough };
  }, { normalStrength: 2.4 });
}

// ---------------- Single / emissive / decal maps ----------------

function genScreen(seed, hue = [90, 220, 240], size = 128) {
  const rng = new RNG(seed);
  const c = makeCanvas(size), ctx = c.getContext('2d');
  const h = hue;
  ctx.fillStyle = 'rgb(5,9,13)';
  ctx.fillRect(0, 0, size, size);
  // subtle vertical gradient
  const g = ctx.createLinearGradient(0, 0, 0, size);
  g.addColorStop(0, `rgba(${h[0] * 0.25},${h[1] * 0.28},${h[2] * 0.3},0.5)`);
  g.addColorStop(1, 'rgba(0,0,0,0.1)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, size, size);
  // scanlines
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  for (let y = 0; y < size; y += 4) ctx.fillRect(0, y, size, 1);
  // header
  ctx.fillStyle = `rgba(${h[0]},${h[1]},${h[2]},0.9)`;
  ctx.fillRect(5, 3, size - 10, 4);
  ctx.globalAlpha = 0.55;
  ctx.fillRect(5, 9, size * 0.4, 2);
  ctx.globalAlpha = 1;
  // data rows
  for (let i = 0; i < 16; i++) {
    const y = 18 + i * 6;
    ctx.fillStyle = `rgba(${h[0]},${h[1]},${h[2]},${0.25 + rng.next() * 0.6})`;
    const blocks = 1 + rng.int(1, 3);
    let x = 7;
    for (let b = 0; b < blocks; b++) {
      const w = rng.int(8, 36), hh = rng.next() < 0.25 ? 4 : 2;
      ctx.fillRect(x, y, Math.min(w, size - x - 6), hh);
      x += w + 4;
      if (x > size - 16) break;
    }
  }
  // graph box
  ctx.strokeStyle = `rgba(${h[0]},${h[1]},${h[2]},0.6)`;
  ctx.lineWidth = 1;
  ctx.strokeRect(8, size - 44, size - 16, 30);
  ctx.beginPath();
  for (let i = 0; i <= 40; i++) {
    const x = 10 + (i / 40) * (size - 20);
    const y = size - 29 + Math.sin(i * 0.65 + rng.next() * 0.6) * 7 + (rng.next() - 0.5) * 4;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();
  // alert bar
  ctx.fillStyle = `rgba(${h[0]},${h[1]},${h[2]},0.85)`;
  ctx.fillRect(7, size - 9, size - 14, 4);
  // border glow
  ctx.strokeStyle = `rgba(${h[0]},${h[1]},${h[2]},0.75)`;
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, size - 2, size - 2);
  return c;
}

function genGlowSprite(size = 128) {
  const c = makeCanvas(size), ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.18, 'rgba(255,255,255,0.85)');
  g.addColorStop(0.42, 'rgba(255,255,255,0.35)');
  g.addColorStop(0.72, 'rgba(255,255,255,0.08)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return c;
}

function genMuzzleFlash(size = 128) {
  const c = makeCanvas(size), ctx = c.getContext('2d');
  const cx = size / 2, cy = size / 2;
  ctx.globalCompositeOperation = 'lighter';
  // hot core
  let g = ctx.createRadialGradient(cx, cy, 0, cx, cy, size * 0.28);
  g.addColorStop(0, 'rgba(255,255,240,1)');
  g.addColorStop(0.35, 'rgba(255,232,160,0.9)');
  g.addColorStop(1, 'rgba(255,140,40,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  // spikes
  const spikes = 7;
  for (let i = 0; i < spikes; i++) {
    const ang = (i / spikes) * Math.PI * 2 + 0.25;
    const len = size * (i % 2 === 0 ? 0.48 : 0.32);
    const wid = size * 0.055;
    ctx.save(); ctx.translate(cx, cy); ctx.rotate(ang);
    const grd = ctx.createLinearGradient(0, 0, len, 0);
    grd.addColorStop(0, 'rgba(255,248,210,0.95)');
    grd.addColorStop(0.5, 'rgba(255,196,92,0.65)');
    grd.addColorStop(1, 'rgba(255,120,30,0)');
    ctx.fillStyle = grd;
    ctx.beginPath();
    ctx.moveTo(0, -wid); ctx.lineTo(len, 0); ctx.lineTo(0, wid); ctx.closePath();
    ctx.fill(); ctx.restore();
  }
  return c;
}

function genSmokeSprite(size = 64) {
  const rng = new RNG('hp-smoke');
  const n = fbm(rng, 4, 3);
  const c = makeCanvas(size), ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size;
    const dx = u - 0.5, dy = v - 0.5;
    const r = Math.sqrt(dx * dx + dy * dy) * 2;
    const nn = n(u * 1.4, v * 1.4);
    const a = clamp01((1 - r) * 1.4 - 0.2) * (0.45 + nn * 0.65);
    const i = (y * size + x) * 4;
    img.data[i] = 210; img.data[i + 1] = 214; img.data[i + 2] = 220;
    img.data[i + 3] = clamp255(clamp01(a) * 190);
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function genBloodDecal(size = 128) {
  const rng = new RNG('hp-blood');
  const n = fbm(rng, 5, 3);
  const c = makeCanvas(size), ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size;
    const dx = u - 0.5, dy = v - 0.5;
    const ang = Math.atan2(dy, dx);
    const dist = Math.sqrt(dx * dx + dy * dy);
    const jag = 0.28 + 0.09 * Math.sin(ang * 3) + 0.05 * Math.sin(ang * 7 + 1.2) + (n(u, v) - 0.5) * 0.22;
    // satellite droplets
    const drops = Math.max(0, n(u * 2.2 + 0.4, v * 2.2 + 0.7) - 0.62) * 0.8;
    const a = clamp01((jag + drops - dist) * 16);
    const edge = clamp01((dist / (jag + 0.001)) * 0.8);
    const r = lerp(96, 44, edge);
    const g = lerp(18, 10, edge);
    const b = lerp(22, 12, edge);
    const i = (y * size + x) * 4;
    img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b;
    img.data[i + 3] = clamp255(a * 235);
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function genMoss(seed = 'hp-moss', size = 128) {
  const rng = new RNG(seed);
  const n = fbm(rng, 4, 3);
  const n2 = ridged(rng, 8, 2);
  const c = makeCanvas(size), ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size;
    const dx = u - 0.5, dy = v - 0.5;
    const radial = 1 - Math.min(1, Math.sqrt(dx * dx + dy * dy) * 2.05);
    const nn = n(u, v) * 0.65 + n2(u * 1.3, v * 1.3) * 0.35;
    const alpha = clamp01((nn * 1.35 + radial * 0.62 - 0.68) * 3.8);
    const cell = n2(u * 2.6, v * 2.6);
    const vein = Math.pow(clamp01(1 - Math.abs(cell - 0.5) * 2.2), 3);
    const c1 = mix3([24, 36, 16], [70, 82, 32], clamp01(nn * 1.05));
    const c2 = mix3(c1, [86, 30, 26], vein * 0.42);
    const i = (y * size + x) * 4;
    img.data[i] = c2[0]; img.data[i + 1] = c2[1]; img.data[i + 2] = c2[2];
    img.data[i + 3] = clamp255(alpha * 225);
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function genEnvironment() {
  const w = 512, h = 256;
  const c = makeCanvas(w, h), ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, '#141c28');
  g.addColorStop(0.45, '#0b1119');
  g.addColorStop(0.62, '#161d26');
  g.addColorStop(1, '#04060a');
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  for (const [x, ww, col] of [[70, 110, 'rgba(190,215,245,0.34)'], [300, 75, 'rgba(120,190,235,0.26)'], [430, 60, 'rgba(200,205,215,0.22)']]) {
    const rg = ctx.createRadialGradient(x, h * 0.18, 4, x, h * 0.18, ww);
    rg.addColorStop(0, col);
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = rg;
    ctx.fillRect(x - ww, 0, ww * 2, h * 0.6);
  }
  return c;
}

// ---------------- Public builder ----------------
export function buildTextures(renderer) {
  const anisotropy = renderer && renderer.capabilities
    ? Math.min(8, renderer.capabilities.getMaxAnisotropy())
    : 4;
  const tex = {};

  // Architecture PBR sets
  tex.wall = pbrSet(surfaceHull({
    seed: 'hp-wall-v2', size: 256, cells: 2, base: [146, 154, 164], rust: 0.46, normalStrength: 2.7,
  }), anisotropy);
  tex.floor = pbrSet(surfaceDeck({ seed: 'hp-floor-v2', size: 256 }), anisotropy);
  tex.ceiling = pbrSet(surfaceHull({
    seed: 'hp-ceil-v2', size: 128, cells: 3, base: [102, 110, 120], rust: 0.32,
    bolts: false, bright: 0.82, seamDark: 0.22, grimeAmt: 0.8, dark: true, normalStrength: 2.2,
  }), anisotropy);
  tex.hull = pbrSet(surfaceHull({
    seed: 'hp-hull-v2', size: 256, cells: 3, base: [86, 92, 92], rust: 0.24, bright: 0.96,
    normalStrength: 2.7,
    stripe: { y: 0.4, h: 0.075, freq: 3, a: [188, 84, 38], b: [32, 34, 38], opacity: 0.85 },
  }), anisotropy);
  tex.reactor = pbrSet(surfaceHull({
    seed: 'hp-reactor-v2', size: 128, cells: 4, base: [72, 82, 96], rust: 0.2, bright: 0.9,
    seamDark: 0.3, dark: true, normalStrength: 2.4,
  }), anisotropy);

  // Props / materials
  tex.prop = pbrSet(surfacePainted({
    seed: 'hp-prop-v2', size: 256, base: [96, 104, 116], panelSize: 128, rust: 0.35,
  }), anisotropy);
  tex.propAccent = pbrSet(surfacePainted({
    seed: 'hp-prop2-v2', size: 256, base: [118, 108, 88], accent: [224, 168, 52],
    panelSize: 64, rust: 0.3,
  }), anisotropy);
  tex.steel = pbrSet(surfacePainted({
    seed: 'hp-steel-v2', size: 256, base: [124, 132, 144], panelSize: 128, rust: 0.06,
  }), anisotropy);
  tex.gunmetal = pbrSet(surfaceGunmetal({ seed: 'hp-gun-v2', size: 256, base: [66, 74, 88] }), anisotropy);
  tex.grate = pbrSet(surfaceGrate({ seed: 'hp-grate-v2', size: 128 }), anisotropy);
  tex.hazard = pbrSet(surfaceHazard({ seed: 'hp-hazard-v2', size: 128 }), anisotropy);
  tex.armor = pbrSet(surfaceArmor({ seed: 'hp-armor-v2', size: 256 }), anisotropy);
  tex.chitin = pbrSet(surfaceChitin({ seed: 'hp-chitin-v2', size: 256 }), anisotropy);
  // Xenomorph biomechanical chitin: near-black blue/teal with wet specular ribs and veins.
  tex.xeno = pbrSet(surfaceChitin({
    seed: 'hp-xeno-v1', size: 256, base: [16, 23, 33], tone: [74, 108, 128], normalStrength: 1.35,
  }), anisotropy);
  tex.flesh = pbrSet(surfaceFlesh({ seed: 'hp-flesh-v2', size: 256 }), anisotropy);

  // Emissive / screen / decal maps
  tex.screen = mapSet(genScreen('hp-screen-v2', [90, 224, 240]), { repeat: false, anisotropy });
  tex.screenRed = mapSet(genScreen('hp-screen2-v2', [255, 82, 66]), { repeat: false, anisotropy });
  tex.glow = mapSet(genGlowSprite(128), { repeat: false, anisotropy: 1 });
  tex.muzzle = mapSet(genMuzzleFlash(128), { repeat: false, anisotropy: 1 });
  tex.smoke = mapSet(genSmokeSprite(64), { repeat: false, anisotropy: 1 });
  tex.bloodDecal = mapSet(genBloodDecal(128), { repeat: false, anisotropy });
  tex.moss = mapSet(genMoss('hp-moss-v2', 128), { repeat: false, anisotropy });

  // Environment map canvas (wrapped by renderer)
  tex.envCanvas = genEnvironment();

  return tex;
}
