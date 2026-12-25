// Rebindable control actions shared by the hub options and the in-raid options modal.
export const KEY_ACTIONS = [
  { id: 'forward', label: 'MOVE FORWARD', def: 'KeyW' },
  { id: 'back', label: 'MOVE BACK', def: 'KeyS' },
  { id: 'left', label: 'STRAFE LEFT', def: 'KeyA' },
  { id: 'right', label: 'STRAFE RIGHT', def: 'KeyD' },
  { id: 'sprint', label: 'SPRINT', def: 'ShiftLeft' },
  { id: 'interact', label: 'INTERACT / USE', def: 'KeyR' },
  { id: 'lamp', label: 'HEADLAMP', def: 'KeyF' },
  { id: 'medgel', label: 'USE MED-GEL', def: 'KeyG' },
  { id: 'slot1', label: 'WEAPON SLOT 1', def: 'Digit1' },
  { id: 'slot2', label: 'WEAPON SLOT 2', def: 'Digit2' },
  { id: 'backpack', label: 'BACKPACK / INVENTORY', def: 'Tab' },
];

export const DEFAULT_KEYBINDS = Object.freeze(
  KEY_ACTIONS.reduce((out, a) => { out[a.id] = a.def; return out; }, {}),
);

export function getKeybinds(raw) {
  const out = { ...DEFAULT_KEYBINDS };
  if (raw && typeof raw === 'object') {
    for (const a of KEY_ACTIONS) {
      const v = raw[a.id];
      if (typeof v === 'string' && v) out[a.id] = v;
    }
  }
  return out;
}

const CODE_LABELS = {
  ShiftLeft: 'SHIFT', ShiftRight: 'SHIFT', ControlLeft: 'CTRL', ControlRight: 'CTRL',
  AltLeft: 'ALT', AltRight: 'ALT', MetaLeft: 'META', MetaRight: 'META',
  Tab: 'TAB', Space: 'SPACE', Escape: 'ESC', Backspace: 'BKSP', Delete: 'DEL',
  Enter: 'ENTER', CapsLock: 'CAPS', Insert: 'INS', Home: 'HOME', End: 'END',
  PageUp: 'PGUP', PageDown: 'PGDN',
  ArrowUp: 'UP', ArrowDown: 'DOWN', ArrowLeft: 'LEFT', ArrowRight: 'RIGHT',
  Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Semicolon: ';',
  Quote: "'", BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=',
  Backquote: '`', NumpadAdd: 'NUM +', NumpadSubtract: 'NUM -',
  NumpadMultiply: 'NUM *', NumpadDivide: 'NUM /', NumpadEnter: 'NUM ENTER',
  NumpadDecimal: 'NUM .',
};

export function keyLabel(code) {
  if (!code) return '—';
  if (CODE_LABELS[code]) return CODE_LABELS[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'NUM ' + code.slice(6);
  if (code.startsWith('Mouse')) return 'MOUSE ' + code.slice(5);
  return String(code).toUpperCase();
}

// Populates a .controls-grid element with the currently bound keys.
export function renderControlsGrid(el, rawBinds) {
  if (!el) return;
  const b = getKeybinds(rawBinds);
  const k = (id) => keyLabel(b[id]);
  const rows = [
    [`${k('forward')} ${k('left')} ${k('back')} ${k('right')}`, 'move'],
    [k('sprint'), 'sprint'],
    ['MOUSE', 'look'],
    ['LMB', 'fire'],
    ['RMB', 'aim down sights'],
    [k('interact'), 'interact / rotate'],
    [`${k('slot1')} / ${k('slot2')}`, 'weapon slot'],
    [k('lamp'), 'headlamp'],
    [k('medgel'), 'med-gel'],
    [k('backpack'), 'backpack'],
    ['ESC', 'pause / close'],
  ];
  el.textContent = '';
  for (const [keyText, desc] of rows) {
    const row = document.createElement('div');
    const bEl = document.createElement('b');
    bEl.textContent = keyText;
    row.appendChild(bEl);
    row.appendChild(document.createTextNode(' ' + desc));
    el.appendChild(row);
  }
}

// Maps a KeyboardEvent.code to an action id using the current bindings.
// Right Shift also counts as sprint when sprint is bound to either Shift key.
export function actionForCode(code, rawBinds) {
  const b = getKeybinds(rawBinds);
  for (const a of KEY_ACTIONS) {
    if (b[a.id] === code) return a.id;
  }
  if ((code === 'ShiftLeft' || code === 'ShiftRight') && (b.sprint === 'ShiftLeft' || b.sprint === 'ShiftRight')) return 'sprint';
  return null;
}
