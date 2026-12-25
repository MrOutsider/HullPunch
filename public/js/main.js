// Hull Punch SPA entry: auth, base hub, raid boot.
import { Hub } from './hub.js';
import { Game } from './game.js';
import { DEFAULT_KEYBINDS, getKeybinds } from './keybinds.js';

const $ = (id) => document.getElementById(id);
const DEFAULT_SETTINGS = {
  photosensitivity: false, banding: false, pixelScale: 1, sens: 0.0022, volume: 0.55,
  keybinds: { ...DEFAULT_KEYBINDS },
};
// CD keys are validated server-side; existing accounts log in without one.

const ERROR_TEXT = {
  LOCKED_IN_RAID: 'Deployment lock active: finish or reconnect to your raid first.',
  ROOM_NOT_FOUND: 'No such room. It may have ended.',
  ROOM_FULL: 'That squad is full (4 max).',
  NO_WEAPON: 'Equip a weapon before deploying.',
  BUSY: 'Server is at capacity, try again shortly.',
  RATE_LIMITED: 'Slow down a moment.',
  NETWORK: 'Network error — check your connection.',
};

class App {
  constructor() {
    this.settings = this.loadSettings();
    this.catalog = [];
    this.constants = {};
    this.profile = null;
    this.activeRoom = null;
    this.hub = null;
    this.game = null;
    this.pendingRoom = null;
  }

  loadSettings() {
    try {
      const raw = localStorage.getItem('hp_settings');
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          ...DEFAULT_SETTINGS,
          ...parsed,
          keybinds: getKeybinds(parsed && parsed.keybinds),
        };
      }
    } catch { /* ignore */ }
    return { ...DEFAULT_SETTINGS, keybinds: { ...DEFAULT_KEYBINDS } };
  }
  saveSettings() {
    this.settings.keybinds = getKeybinds(this.settings.keybinds);
    try { localStorage.setItem('hp_settings', JSON.stringify(this.settings)); } catch { /* ignore */ }
    if (this.game) {
      if (this.game.audio) this.game.audio.setVolume(this.settings.volume ?? 0.55);
      if (this.game.renderer) {
        this.game.renderer.setOptions({
          photosensitivity: !!this.settings.photosensitivity,
          pixelScale: this.settings.pixelScale ?? 1,
          banding: !!this.settings.banding,
        });
      }
      this.game.$game.classList.toggle('photosens', !!this.settings.photosensitivity);
      this.game.opts = { ...this.game.opts, ...this.settings, keybinds: getKeybinds(this.settings.keybinds) };
      if (this.game.refreshControlHints) this.game.refreshControlHints();
    }
  }

  async api(path, body = null, method = 'POST') {
    const opt = { method, credentials: 'same-origin', headers: {} };
    if (method === 'POST') {
      opt.headers['Content-Type'] = 'application/json';
      opt.body = JSON.stringify(body || {});
    }
    try {
      const res = await fetch(path, opt);
      let data = {};
      try { data = await res.json(); } catch { data = { error: 'BAD_RESPONSE' }; }
      if (!res.ok && data && !data.error) data.error = 'HTTP_' + res.status;
      return data || {};
    } catch {
      return { error: 'NETWORK' };
    }
  }

  async boot() {
    const params = new URLSearchParams(location.search);
    const room = (params.get('room') || '').trim().toUpperCase();
    if (/^[A-Z0-9]{4,8}$/.test(room)) this.pendingRoom = room;

    await this.loadCatalog();
    const me = await this.api('/api/me', null, 'GET');
    if (me.error === 'UNAUTHENTICATED') {
      this.showAuth();
      return;
    }
    if (me.error) {
      this.showAuth('Could not reach server: ' + me.error);
      return;
    }
    this.profile = me.profile;
    this.activeRoom = me.activeRoom;
    this.activeRaid = this.activeRoom && this.activeRoom.code
      ? { code: this.activeRoom.code, mode: this.activeRoom.mode, seed: this.activeRoom.seed }
      : null;
    if (this.pendingRoom) {
      $('boot').classList.remove('hidden');
      const done = await this.processRoomParam(this.pendingRoom);
      if (done) return;
    }
    this.showHub();
  }

  async loadCatalog() {
    const res = await this.api('/api/catalog', null, 'GET');
    if (res && res.catalog) {
      this.catalog = res.catalog;
      this.constants = res.constants || {};
    }
  }

  showAuth(err) {
    $('boot').classList.add('hidden');
    $('hub').classList.add('hidden');
    $('auth').classList.remove('hidden');
    $('auth-err').textContent = err || '';
    setTimeout(() => $('handle-input').focus(), 50);
  }

  async login() {
    const input = $('handle-input');
    const handle = input.value.trim();
    const passphrase = $('pass-input').value;
    const cdkey = $('cdkey-input').value.trim();
    if (!/^[A-Za-z0-9_-]{3,16}$/.test(handle)) {
      $('auth-err').textContent = 'CALLSIGN MUST BE 3-16 CHARS: A-Z a-z 0-9 _ -';
      return;
    }
    if (passphrase.length < 4 || passphrase.length > 128) {
      $('auth-err').textContent = 'PASSPHRASE MUST BE 4-128 CHARS';
      return;
    }
    $('auth-err').textContent = '';
    $('login-btn').disabled = true;
    const res = await this.api('/api/login', { handle, passphrase, cdkey });
    $('login-btn').disabled = false;
    if (res.error) {
      let msg = ERROR_TEXT[res.error] || res.error;
      if (res.error === 'BAD_CREDENTIALS') msg = 'WRONG CALLSIGN OR PASSPHRASE';
      else if (res.error === 'BAD_CDKEY') msg = 'CD KEY REQUIRED OR INVALID — NEW CALLSIGNS NEED AN UNUSED KEY';
      $('auth-err').textContent = msg;
      return;
    }
    this.profile = res.profile;
    await this.loadCatalog();
    await this.refreshProfile();
    if (this.pendingRoom) {
      $('auth').classList.add('hidden');
      $('boot').classList.remove('hidden');
      const done = await this.processRoomParam(this.pendingRoom);
      if (done) return;
    }
    this.showHub();
  }

  async logout() {
    await this.api('/api/logout', {});
    location.href = '/';
  }

  async refreshProfile() {
    const [me, active] = await Promise.all([
      this.api('/api/me', null, 'GET'),
      this.api('/api/active-raid', null, 'GET'),
    ]);
    if (me && me.profile) {
      this.profile = me.profile;
      this.activeRoom = me.activeRoom;
    }
    if (active && active.active) {
      this.activeRaid = { code: active.code, mode: active.mode, seed: active.seed };
    } else {
      this.activeRaid = null;
    }
  }

  showHub() {
    $('boot').classList.add('hidden');
    $('auth').classList.add('hidden');
    $('game').classList.add('hidden');
    $('hub').classList.remove('hidden');
    if (!this.hub) {
      this.hub = new Hub(this, {
        profile: this.profile,
        activeRoom: this.activeRoom,
        activeRaid: this.activeRaid,
        catalog: this.catalog,
        constants: this.constants,
        settings: this.settings,
      });
    } else {
      this.hub.profile = this.profile;
      this.hub.activeRoom = this.activeRoom;
      this.hub.activeRaid = this.activeRaid;
      this.hub.settings = this.settings;
    }
    this.hub.render();
  }

  async processRoomParam(code) {
    // Auto-deploy/join straight into the shared room. If already locked to that
    // room (reload during raid), the server returns LOCKED_IN_RAID + roomCode.
    const res = await this.api('/api/raid/deploy', { mode: 'coop', roomCode: code });
    if (res.code) {
      this.pendingRoom = null;
      this.startGame(res.ws, res.code);
      return true;
    }
    if (res.error === 'LOCKED_IN_RAID' && res.roomCode) {
      this.pendingRoom = null;
      this.startGame(`/ws?room=${res.roomCode}`, res.roomCode);
      return true;
    }
    this.pendingRoom = null;
    await this.refreshProfile();
    $('boot').classList.add('hidden');
    this.showHub();
    if (this.hub) this.hub.showMsg(ERROR_TEXT[res.error] || ('Could not join room: ' + res.error), true);
    return false;
  }

  startGame(wsPath, code) {
    $('boot').classList.add('hidden');
    $('hub').classList.add('hidden');
    $('auth').classList.add('hidden');
    this.game = new Game({
      wsPath, code,
      opts: { ...this.settings, keybinds: getKeybinds(this.settings.keybinds) },
      settings: this.settings,
      onSettingsChanged: () => this.saveSettings(),
      onExit: () => { location.href = '/'; },
    });
    this.game.start();
    if (this.game.audio) this.game.audio.setVolume(this.settings.volume ?? 0.55);
  }
}

const app = new App();
window.__hpApp = app; // debugging hook (no secrets)

$('login-btn').addEventListener('click', () => app.login());
$('handle-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') app.login(); });
$('pass-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') app.login(); });
window.addEventListener('beforeunload', () => { if (app.game && app.game.net) app.game.closingIntentionally = true; });

app.boot();
