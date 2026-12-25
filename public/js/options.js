// Shared options panel renderer: accessibility/system settings + keybinding editor.
// Used by the base hub SYSTEM tab and by the in-raid pause/start OPTIONS modal.
import { KEY_ACTIONS, DEFAULT_KEYBINDS, getKeybinds, keyLabel } from './keybinds.js';

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

export function renderSettings(container, settings, onChange = () => {}) {
  let capture = null;

  const cancelCapture = () => {
    if (!capture) return;
    window.removeEventListener('keydown', capture.handler, true);
    capture = null;
  };
  const cleanup = () => { cancelCapture(); };

  const save = () => { onChange(); };

  const build = () => {
    cancelCapture();
    container.textContent = '';

    // ---------- SYSTEM / ACCESSIBILITY ----------
    container.appendChild(el('div', 'section-title', 'SYSTEM / ACCESSIBILITY'));
    const panel = el('div', 'panel');
    panel.style.maxWidth = '620px';

    const mkCheck = (label, key, desc) => {
      const wrap = el('div');
      wrap.style.margin = '10px 0';
      const l = el('label', 'check');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!settings[key];
      cb.addEventListener('change', () => { settings[key] = cb.checked; save(); });
      l.appendChild(cb);
      l.appendChild(document.createTextNode(label));
      wrap.appendChild(l);
      if (desc) {
        const d = el('div', 'tiny', desc);
        d.style.marginLeft = '24px';
        wrap.appendChild(d);
      }
      return wrap;
    };
    panel.appendChild(mkCheck('PHOTOSENSITIVITY MODE', 'photosensitivity',
      'Clamps muzzle-flash brightness, disables alarm strobing and softens countdown pulses.'));
    panel.appendChild(mkCheck('RETRO COLOR FILTER', 'banding',
      'Optional contrast/saturation crunch for an old-CRT look (off by default).'));

    const resRow = el('div');
    resRow.style.margin = '14px 0';
    resRow.appendChild(el('div', 'slot-label', 'RETRO RESOLUTION SCALE'));
    const sel = document.createElement('select');
    sel.style.background = '#05080c';
    sel.style.color = '#e6ebf2';
    sel.style.border = '1px solid #3a4656';
    sel.style.padding = '6px 10px';
    sel.style.marginTop = '6px';
    for (const [v, label] of [['0.5', '50% — CHUNKY'], ['0.65', '65% — RETRO'], ['0.8', '80% — SOFT'], ['1', '100% — DEFAULT / CRISP']]) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = label;
      if (String(settings.pixelScale ?? 1) === v) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener('change', () => { settings.pixelScale = parseFloat(sel.value); save(); });
    resRow.appendChild(sel);
    panel.appendChild(resRow);

    const sensRow = el('div');
    sensRow.style.margin = '14px 0';
    const sensLabel = el('div', 'slot-label', `MOUSE SENSITIVITY — ${Number(settings.sens ?? 0.0022).toFixed(4)}`);
    sensRow.appendChild(sensLabel);
    const range = document.createElement('input');
    range.type = 'range';
    range.min = '0.0008';
    range.max = '0.006';
    range.step = '0.0002';
    range.value = String(settings.sens ?? 0.0022);
    range.style.width = '100%';
    range.style.marginTop = '8px';
    range.addEventListener('input', () => {
      settings.sens = parseFloat(range.value);
      sensLabel.textContent = `MOUSE SENSITIVITY — ${Number(settings.sens).toFixed(4)}`;
      save();
    });
    sensRow.appendChild(range);
    panel.appendChild(sensRow);

    const volRow = el('div');
    volRow.style.margin = '14px 0';
    const volLabel = el('div', 'slot-label', `MASTER VOLUME — ${Math.round((settings.volume ?? 0.55) * 100)}%`);
    volRow.appendChild(volLabel);
    const vr = document.createElement('input');
    vr.type = 'range';
    vr.min = '0';
    vr.max = '1';
    vr.step = '0.05';
    vr.value = String(settings.volume ?? 0.55);
    vr.style.width = '100%';
    vr.style.marginTop = '8px';
    vr.addEventListener('input', () => {
      settings.volume = parseFloat(vr.value);
      volLabel.textContent = `MASTER VOLUME — ${Math.round(settings.volume * 100)}%`;
      save();
    });
    volRow.appendChild(vr);
    panel.appendChild(volRow);
    container.appendChild(panel);

    // ---------- CONTROLS / KEYBINDINGS ----------
    container.appendChild(el('div', 'section-title', 'CONTROLS / KEYBINDINGS'));
    const kpanel = el('div', 'panel');
    kpanel.style.maxWidth = '620px';
    kpanel.appendChild(el('div', 'tiny',
      'Click a binding, then press the new key. ESC cancels. Right Shift always sprints when sprint is bound to Shift. Mouse look, fire, right-click aim-down-sights and ESC pause are fixed.'));
    const binds = getKeybinds(settings.keybinds);
    const grid = el('div');
    grid.style.display = 'grid';
    grid.style.gridTemplateColumns = 'repeat(auto-fill, minmax(250px, 1fr))';
    grid.style.gap = '8px 14px';
    grid.style.marginTop = '12px';
    for (const a of KEY_ACTIONS) {
      const row = el('div');
      row.style.display = 'flex';
      row.style.alignItems = 'center';
      row.style.justifyContent = 'space-between';
      row.style.gap = '10px';
      row.style.padding = '6px 8px';
      row.style.border = '1px solid rgba(140, 170, 205, 0.16)';
      row.style.borderRadius = '6px';
      row.style.background = 'rgba(5, 9, 14, 0.35)';
      const lab = el('div', 'slot-label', a.label);
      lab.style.letterSpacing = '1.2px';
      row.appendChild(lab);
      const btn = el('button', 'btn small');
      btn.type = 'button';
      btn.textContent = keyLabel(binds[a.id]);
      btn.dataset.action = a.id;
      btn.style.minWidth = '92px';
      btn.title = `Rebind ${a.label}`;
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (capture) cancelCapture();
        btn.textContent = 'PRESS KEY...';
        btn.classList.add('capturing');
        const actionId = a.id;
        const handler = (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          if (ev.repeat) return;
          if (ev.code === 'Escape') {
            cancelCapture();
            build();
            return;
          }
          const next = getKeybinds(settings.keybinds);
          const oldCode = next[actionId];
          const conflict = KEY_ACTIONS.find((x) => x.id !== actionId && next[x.id] === ev.code);
          if (conflict) next[conflict.id] = oldCode;
          next[actionId] = ev.code;
          settings.keybinds = next;
          capture = null;
          window.removeEventListener('keydown', handler, true);
          save();
          build();
        };
        capture = { actionId, handler };
        window.addEventListener('keydown', handler, true);
      });
      row.appendChild(btn);
      grid.appendChild(row);
    }
    kpanel.appendChild(grid);
    const resetRow = el('div');
    resetRow.style.marginTop = '12px';
    const reset = el('button', 'btn small danger');
    reset.type = 'button';
    reset.textContent = 'RESET TO DEFAULTS';
    reset.addEventListener('click', (e) => {
      e.preventDefault();
      settings.keybinds = { ...DEFAULT_KEYBINDS };
      save();
      build();
    });
    resetRow.appendChild(reset);
    kpanel.appendChild(resetRow);
    container.appendChild(kpanel);
  };

  build();
  return cleanup;
}
