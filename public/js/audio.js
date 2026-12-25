// Procedural Web Audio SFX. No audio files ship with the game.

export class GameAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.enabled = true;
    this.loopNodes = {};
    this.lastPlay = {};
  }

  init() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { this.enabled = false; return; }
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.55;
    this.master.connect(this.ctx.destination);
    // noise buffer for percussive sounds
    const len = this.ctx.sampleRate * 1.0;
    this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  }

  resume() { if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {}); }
  setVolume(v) { if (this.master) this.master.gain.value = Math.max(0, Math.min(1, v)); }

  throttle(key, ms) {
    const now = performance.now();
    if (this.lastPlay[key] && now - this.lastPlay[key] < ms) return true;
    this.lastPlay[key] = now;
    return false;
  }

  tone({ freq = 440, endFreq = null, dur = 0.15, type = 'sine', vol = 0.2, delay = 0, pan = 0 }) {
    if (!this.ctx || !this.enabled) return;
    if (!Number.isFinite(freq) || !Number.isFinite(dur) || !Number.isFinite(vol)) return;
    const t = this.ctx.currentTime + delay;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (endFreq !== null) o.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0001, vol), t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    if (this.ctx.createStereoPanner) {
      const p = this.ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan || 0));
      g.connect(p); p.connect(this.master);
    } else g.connect(this.master);
    o.start(t); o.stop(t + dur + 0.02);
  }

  noise({ dur = 0.18, vol = 0.25, filterFreq = 1200, filterType = 'lowpass', delay = 0, pan = 0, sweepTo = null }) {
    if (!this.ctx || !this.enabled) return;
    if (!Number.isFinite(dur) || !Number.isFinite(vol) || !Number.isFinite(filterFreq)) return;
    const t = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter();
    f.type = filterType;
    f.frequency.setValueAtTime(filterFreq, t);
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(Math.max(60, sweepTo), t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g);
    if (this.ctx.createStereoPanner) {
      const p = this.ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan || 0));
      g.connect(p); p.connect(this.master);
    } else g.connect(this.master);
    src.start(t); src.stop(t + dur + 0.02);
  }

  // Positional-ish attenuation relative to listener
  spatial(x, z, listener) {
    if (!listener) return { vol: 1, pan: 0 };
    if (!Number.isFinite(x) || !Number.isFinite(z)) return { vol: 0.5, pan: 0 };
    const dx = x - listener.x, dz = z - listener.z;
    const d = Math.hypot(dx, dz);
    const vol = Math.max(0.05, Math.min(1, 1 - d / 34));
    // project onto listener right vector (yaw)
    const yaw = listener.yaw || 0;
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const pan = d > 0.01 ? ((dx * rx + dz * rz) / d) * 0.7 : 0;
    return { vol, pan };
  }

  play(name, opts = {}) {
    if (!this.ctx || !this.enabled) return;
    const vol = Number.isFinite(opts.vol) ? opts.vol : 1;
    const pan = Number.isFinite(opts.pan) ? opts.pan : 0;
    switch (name) {
      case 'sidearm':
        if (this.throttle(name, 50)) return;
        this.noise({ dur: 0.09, vol: 0.28 * vol, filterFreq: 2200, filterType: 'bandpass', pan, sweepTo: 700 });
        this.tone({ freq: 260, endFreq: 80, dur: 0.09, type: 'square', vol: 0.14 * vol, pan });
        break;
      case 'carbine':
        if (this.throttle(name, 45)) return;
        this.noise({ dur: 0.07, vol: 0.24 * vol, filterFreq: 3000, filterType: 'bandpass', pan, sweepTo: 900 });
        this.tone({ freq: 330, endFreq: 120, dur: 0.06, type: 'sawtooth', vol: 0.1 * vol, pan });
        break;
      case 'scatter':
        if (this.throttle(name, 55)) return;
        this.noise({ dur: 0.22, vol: 0.42 * vol, filterFreq: 1100, filterType: 'lowpass', pan, sweepTo: 220 });
        this.tone({ freq: 140, endFreq: 45, dur: 0.18, type: 'square', vol: 0.18 * vol, pan });
        break;
      case 'rail':
        if (this.throttle(name, 55)) return;
        this.tone({ freq: 1600, endFreq: 140, dur: 0.22, type: 'sawtooth', vol: 0.2 * vol, pan });
        this.noise({ dur: 0.16, vol: 0.22 * vol, filterFreq: 5200, filterType: 'highpass', pan });
        break;
      case 'turret':
        if (this.throttle(name, 55)) return;
        this.noise({ dur: 0.06, vol: 0.16 * vol, filterFreq: 2400, filterType: 'bandpass', pan });
        this.tone({ freq: 420, endFreq: 200, dur: 0.05, type: 'square', vol: 0.06 * vol, pan });
        break;
      case 'dry':
        if (this.throttle(name, 250)) return;
        this.tone({ freq: 900, endFreq: 500, dur: 0.04, type: 'square', vol: 0.06 * vol, pan });
        break;
      case 'hit':
        if (this.throttle(name, 35)) return;
        this.noise({ dur: 0.06, vol: 0.18 * vol, filterFreq: 900, filterType: 'bandpass', pan });
        break;
      case 'kill':
        if (this.throttle(name, 60)) return;
        this.tone({ freq: 520, endFreq: 160, dur: 0.16, type: 'sawtooth', vol: 0.14 * vol, pan });
        this.noise({ dur: 0.18, vol: 0.2 * vol, filterFreq: 600, filterType: 'lowpass', pan });
        break;
      case 'bite':
        if (this.throttle(name, 120)) return;
        this.tone({ freq: 90, endFreq: 55, dur: 0.2, type: 'sawtooth', vol: 0.24 * vol, pan });
        this.noise({ dur: 0.12, vol: 0.16 * vol, filterFreq: 420, filterType: 'lowpass', pan });
        break;
      case 'hurt':
        if (this.throttle(name, 120)) return;
        this.tone({ freq: 180, endFreq: 70, dur: 0.22, type: 'triangle', vol: 0.22 * vol });
        this.noise({ dur: 0.1, vol: 0.16 * vol, filterFreq: 500, filterType: 'lowpass' });
        break;
      case 'spawn':
        if (this.throttle(name, 120)) return;
        this.tone({ freq: 130, endFreq: 320, dur: 0.35, type: 'sawtooth', vol: 0.12 * vol, pan });
        this.noise({ dur: 0.35, vol: 0.14 * vol, filterFreq: 700, filterType: 'bandpass', pan, sweepTo: 1800 });
        break;
      case 'hack':
        this.tone({ freq: 760, endFreq: 220, dur: 0.18, type: 'square', vol: 0.12 * vol });
        break;
      case 'breaker':
        this.noise({ dur: 0.12, vol: 0.3, filterFreq: 1600, filterType: 'lowpass' });
        this.tone({ freq: 110, endFreq: 55, dur: 0.3, type: 'square', vol: 0.22 });
        break;
      case 'powerup':
        this.tone({ freq: 220, endFreq: 660, dur: 0.4, type: 'sawtooth', vol: 0.14 });
        this.tone({ freq: 330, endFreq: 880, dur: 0.45, type: 'triangle', vol: 0.1, delay: 0.05 });
        break;
      case 'terminal':
        this.tone({ freq: 520, endFreq: 140, dur: 0.3, type: 'square', vol: 0.16 });
        this.noise({ dur: 0.22, vol: 0.2, filterFreq: 2000, filterType: 'bandpass', sweepTo: 500 });
        break;
      case 'countdown':
        this.tone({ freq: 180, endFreq: 180, dur: 0.7, type: 'sawtooth', vol: 0.28 });
        this.tone({ freq: 270, endFreq: 270, dur: 0.7, type: 'square', vol: 0.14, delay: 0.12 });
        break;
      case 'tick':
        this.tone({ freq: 880, endFreq: 880, dur: 0.05, type: 'square', vol: 0.07 });
        break;
      case 'pickup':
        this.tone({ freq: 620, endFreq: 940, dur: 0.1, type: 'triangle', vol: 0.12 });
        break;
      case 'ui':
        this.tone({ freq: 320, endFreq: 420, dur: 0.05, type: 'square', vol: 0.05 });
        break;
      case 'container':
        this.noise({ dur: 0.14, vol: 0.2, filterFreq: 1200, filterType: 'bandpass', sweepTo: 400 });
        this.tone({ freq: 240, endFreq: 160, dur: 0.12, type: 'square', vol: 0.09 });
        break;
      case 'explode':
        this.noise({ dur: 1.4, vol: 0.6, filterFreq: 600, filterType: 'lowpass', sweepTo: 60 });
        this.tone({ freq: 70, endFreq: 28, dur: 1.2, type: 'sawtooth', vol: 0.35 });
        break;
      case 'join':
        this.tone({ freq: 440, endFreq: 660, dur: 0.12, type: 'triangle', vol: 0.1 });
        break;
      default: break;
    }
  }

  startAmbient() {
    if (!this.ctx || this.loopNodes.ambient) return;
    // Deep engine-room rumble + air hiss
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = 150;
    const g = this.ctx.createGain(); g.gain.value = 0.09;
    src.connect(f); f.connect(g); g.connect(this.master);
    src.start();
    this.loopNodes.ambient = { src, g };
  }

  setAlarm(on) {
    if (!this.ctx) return;
    if (on && !this.loopNodes.alarm) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      const lfo = this.ctx.createOscillator();
      lfo.frequency.value = 0.9;
      const lfoGain = this.ctx.createGain();
      lfoGain.gain.value = 130;
      osc.frequency.value = 440;
      lfo.connect(lfoGain); lfoGain.connect(osc.frequency);
      const g = this.ctx.createGain(); g.gain.value = 0.07;
      osc.connect(g); g.connect(this.master);
      osc.start(); lfo.start();
      this.loopNodes.alarm = { osc, lfo, g };
    } else if (!on && this.loopNodes.alarm) {
      try { this.loopNodes.alarm.osc.stop(); this.loopNodes.alarm.lfo.stop(); } catch { /* ignore */ }
      this.loopNodes.alarm = null;
    }
  }

  stopAllLoops() {
    this.setAlarm(false);
    if (this.loopNodes.ambient) {
      try { this.loopNodes.ambient.src.stop(); } catch { /* ignore */ }
      this.loopNodes.ambient = null;
    }
  }
}
