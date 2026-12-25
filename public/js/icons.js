// Procedural vector item icons (inline SVG, zero raster assets).
// Every catalog item gets a distinct pictogram; unknown ids fall back to a crate glyph.

const SVG_ATTRS = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"';

const ICONS = {
  // ---------- WEAPONS ----------
  pulse_sidearm: `
    <path d="M2.5 7.5h12.5l1.6 2.6h4.4v2.2h-5.1l-1.4 2.1h-3.7l-1 5.6H6.1l1-5.6H2.5z" fill="currentColor" fill-opacity=".16"/>
    <path d="M2.5 7.5h12.5l1.6 2.6h4.4v2.2h-5.1l-1.4 2.1h-3.7l-1 5.6H6.1l1-5.6H2.5z"/>
    <path d="M7.4 12.2c0 1.4.7 2.1 2 2.1" stroke-width="1.1"/>
    <circle cx="14.6" cy="9.5" r="1" fill="currentColor" stroke="none"/>
  `,
  light_carbine: `
    <path d="M1.5 10.2h4.2l1.7-2.2h9.3l2 2.6h3.8v2.1h-4.8l-2.2 1.7h-3.2l-.9 4.8H8.6l.7-4.8H6.9l-1.2-1.6H1.5z" fill="currentColor" fill-opacity=".16"/>
    <path d="M1.5 10.2h4.2l1.7-2.2h9.3l2 2.6h3.8v2.1h-4.8l-2.2 1.7h-3.2l-.9 4.8H8.6l.7-4.8H6.9l-1.2-1.6H1.5z"/>
    <path d="M9.8 8v2.1M12.2 8v2.1M14.6 8v2.1"/>
    <rect x="10.6" y="5.3" width="5.2" height="1.8" rx=".6"/>
    <path d="M3.2 13.4h3" stroke-width="1.1"/>
  `,
  scatter_blaster: `
    <path d="M2 9.8h4.4l1.4-1.7h11.8v2.4h-2.2v1.5h-5.2l-.7 4.9H8.3l.5-4.9H5.6l-1.1-1.2H2z" fill="currentColor" fill-opacity=".18"/>
    <path d="M2 9.8h4.4l1.4-1.7h11.8v2.4h-2.2v1.5h-5.2l-.7 4.9H8.3l.5-4.9H5.6l-1.1-1.2H2z"/>
    <path d="M9.2 12.3h4.8v2.1H9.6z"/>
    <circle cx="4.3" cy="5.2" r=".85" fill="currentColor" stroke="none"/>
    <circle cx="7.4" cy="4.1" r=".85" fill="currentColor" stroke="none"/>
    <circle cx="10.6" cy="5.2" r=".85" fill="currentColor" stroke="none"/>
  `,
  rail_rifle: `
    <path d="M1 10.4h3.2l1.6-1.9h5.4V6.7h1.9v1.8h6.2l1.4 2.2h2.3v1.9h-4l-1.3 1.4h-2.6l-.6 4.9h-2.3l.3-4.9H7.3l-1.3-1.4H1z" fill="currentColor" fill-opacity=".16"/>
    <path d="M1 10.4h3.2l1.6-1.9h5.4V6.7h1.9v1.8h6.2l1.4 2.2h2.3v1.9h-4l-1.3 1.4h-2.6l-.6 4.9h-2.3l.3-4.9H7.3l-1.3-1.4H1z"/>
    <path d="M12.2 9.1v2.6M14.4 9.1v2.6M16.6 9.1v2.6" stroke-width="1.1"/>
    <circle cx="12.9" cy="5.7" r="1.1"/>
    <path d="M13 6.8v1.7" stroke-width="1.1"/>
    <path d="M5.8 12.6v2.9M8.7 12.6v2.9" stroke-width="1.1"/>
  `,

  // ---------- AMMO ----------
  cell_pack: `
    <rect x="6.3" y="3.2" width="11.4" height="17.6" rx="1.7" fill="currentColor" fill-opacity=".16"/>
    <rect x="6.3" y="3.2" width="11.4" height="17.6" rx="1.7"/>
    <path d="M9 3.2V1.8h6v1.4M9 20.8v1.4h6v-1.4"/>
    <path d="M13 6.6l-3.4 5.6h2.8l-1.2 5.1 3.6-5.8h-2.9z" fill="currentColor" stroke="none"/>
    <path d="M8.2 5.9h2" stroke-width="1.1"/>
  `,
  shell_pack: `
    <g fill="currentColor" fill-opacity=".18">
      <rect x="4.4" y="5.6" width="4.4" height="14.6" rx="1.4"/>
      <rect x="9.8" y="4.6" width="4.4" height="15.6" rx="1.4"/>
      <rect x="15.2" y="5.6" width="4.4" height="14.6" rx="1.4"/>
    </g>
    <g>
      <rect x="4.4" y="5.6" width="4.4" height="14.6" rx="1.4"/>
      <rect x="9.8" y="4.6" width="4.4" height="15.6" rx="1.4"/>
      <rect x="15.2" y="5.6" width="4.4" height="14.6" rx="1.4"/>
      <path d="M4.4 10.4h4.4M9.8 9.4h4.4M15.2 10.4h4.4"/>
      <path d="M5.2 20.2h2.8M10.6 20.2h2.8M16 20.2h2.8"/>
    </g>
  `,
  slug_pack: `
    <g fill="currentColor" fill-opacity=".18">
      <path d="M4 20V10.6c0-2 1.1-3.6 2.4-3.6s2.4 1.6 2.4 3.6V20z"/>
      <path d="M9.6 20V9.6c0-2 1.1-3.6 2.4-3.6s2.4 1.6 2.4 3.6V20z"/>
      <path d="M15.2 20V10.6c0-2 1.1-3.6 2.4-3.6s2.4 1.6 2.4 3.6V20z"/>
    </g>
    <g>
      <path d="M4 20V10.6c0-2 1.1-3.6 2.4-3.6s2.4 1.6 2.4 3.6V20z"/>
      <path d="M9.6 20V9.6c0-2 1.1-3.6 2.4-3.6s2.4 1.6 2.4 3.6V20z"/>
      <path d="M15.2 20V10.6c0-2 1.1-3.6 2.4-3.6s2.4 1.6 2.4 3.6V20z"/>
      <path d="M4 20h4.8M9.6 20h4.8M15.2 20h4.8"/>
      <path d="M4.6 15.2h3.6M10.2 14.2h3.6M15.8 15.2h3.6" stroke-width="1.1"/>
      <path d="M10.4 8.4l1.6-2 1.6 2" stroke-width="1.1"/>
    </g>
  `,

  // ---------- SUIT / UTILITY / CONSUMABLES ----------
  flashlight_rig: `
    <path d="M5.2 9.4h5l2.2-2h6.4v9.2h-6.4l-2.2-2h-5z" fill="currentColor" fill-opacity=".18"/>
    <path d="M5.2 9.4h5l2.2-2h6.4v9.2h-6.4l-2.2-2h-5z"/>
    <rect x="2.9" y="10.4" width="2.3" height="3.2" rx=".7"/>
    <path d="M19.6 7.7l2.2-1.3M19.6 12l2.6.4M19.6 16.3l2.2 1.3" stroke-width="1.3"/>
    <path d="M10.2 10.1h5.6v3.8h-5.6z" fill="currentColor" stroke="none" fill-opacity=".35"/>
  `,
  armor_rig: `
    <path d="M7.8 3.2l2.2 1.6h4l2.2-1.6 3 2.1-1.1 4.3-1.5.5v6.2l-2 3.5H9.4l-2-3.5v-6.2l-1.5-.5-1.1-4.3z" fill="currentColor" fill-opacity=".18"/>
    <path d="M7.8 3.2l2.2 1.6h4l2.2-1.6 3 2.1-1.1 4.3-1.5.5v6.2l-2 3.5H9.4l-2-3.5v-6.2l-1.5-.5-1.1-4.3z"/>
    <path d="M12 4.8v12M8.5 10.2h7M8.7 14h6.6" stroke-width="1.2"/>
    <path d="M10.2 8.2h3.6v2.2h-3.6z" fill="currentColor" stroke="none" fill-opacity=".3"/>
  `,
  motion_tracker: `
    <circle cx="12" cy="12" r="8.6" fill="currentColor" fill-opacity=".1"/>
    <circle cx="12" cy="12" r="8.6"/>
    <circle cx="12" cy="12" r="5.2" stroke-width="1.1" stroke-dasharray="1.8 2.1"/>
    <circle cx="12" cy="12" r="1.7"/>
    <path d="M12 12l5.6-5.2" stroke-width="1.4"/>
    <circle cx="15.6" cy="8.1" r="1" fill="currentColor" stroke="none"/>
    <circle cx="7.5" cy="15" r=".8" fill="currentColor" stroke="none"/>
    <path d="M12 3.4v1.6M12 19v1.6M3.4 12H5M19 12h1.6" stroke-width="1.1"/>
  `,
  med_gel: `
    <rect x="4.2" y="4.2" width="15.6" height="15.6" rx="3.6" fill="currentColor" fill-opacity=".14"/>
    <rect x="4.2" y="4.2" width="15.6" height="15.6" rx="3.6"/>
    <path d="M12 8v8M8 12h8" stroke-width="2.4"/>
    <path d="M7.1 7.1l1.2 1.2M16.9 7.1l-1.2 1.2" stroke-width="1.1"/>
  `,
  flare: `
    <path d="M13.4 7.4l3.2 3.2-7.4 10.2-4.4-1 1-4.4z" fill="currentColor" fill-opacity=".18"/>
    <path d="M13.4 7.4l3.2 3.2-7.4 10.2-4.4-1 1-4.4z"/>
    <path d="M10.8 10l3.2 3.2" stroke-width="1.1"/>
    <path d="M14.6 6.2c.2-1.9 1.7-2.8 4.2-2.8-.6 1.9-1.5 3.2-3 3.9"/>
    <path d="M17.6 3.4l1.6-.8M18.8 7.4l2 .2M15.5 2.2l-.2-1.2" stroke-width="1.2"/>
  `,

  // ---------- SALVAGE ----------
  id_tag: `
    <path d="M4.7 6.6h6.8l2.4 2.3-2.4 2.3H4.7L2.8 8.9z" fill="currentColor" fill-opacity=".18"/>
    <path d="M4.7 6.6h6.8l2.4 2.3-2.4 2.3H4.7L2.8 8.9z"/>
    <circle cx="6" cy="8.9" r=".9"/>
    <path d="M3.2 5.8C4 2.8 7.6 2 10.2 3.2c2.4 1.1 4 3.6 6.3 4.3" stroke-width="1.1" stroke-dasharray="1.5 1.5"/>
    <path d="M9.4 14.2h8.4l2 2-2 2H9.4l-2-2z" fill="currentColor" fill-opacity=".12"/>
    <path d="M9.4 14.2h8.4l2 2-2 2H9.4l-2-2z"/>
    <circle cx="10.8" cy="16.2" r=".9"/>
    <path d="M13 15.4h4.2M13 17h3" stroke-width="1.1"/>
  `,
  alien_tissue: `
    <path d="M12 3.1c3.1 0 4.4 2.1 6.4 3.3 2 1.2 2.7 3.6 1.7 5.8-.9 2.1.4 3.6-1 5.8-1.5 2.2-4.2 2.3-6.6 2.9-2.3.6-4.7-.4-6-2.6-1.2-2.1-3-3.3-2.8-5.9.2-2.5 2.2-3.9 3.1-5.8C7.7 4.7 9 3.1 12 3.1z" fill="currentColor" fill-opacity=".16"/>
    <path d="M12 3.1c3.1 0 4.4 2.1 6.4 3.3 2 1.2 2.7 3.6 1.7 5.8-.9 2.1.4 3.6-1 5.8-1.5 2.2-4.2 2.3-6.6 2.9-2.3.6-4.7-.4-6-2.6-1.2-2.1-3-3.3-2.8-5.9.2-2.5 2.2-3.9 3.1-5.8C7.7 4.7 9 3.1 12 3.1z"/>
    <ellipse cx="11.8" cy="11.6" rx="2.7" ry="2.1" fill="currentColor" stroke="none" fill-opacity=".4"/>
    <circle cx="6.6" cy="8" r=".8" fill="currentColor" stroke="none"/>
    <circle cx="17.2" cy="7.4" r=".9" fill="currentColor" stroke="none"/>
    <circle cx="15.8" cy="16.1" r=".8" fill="currentColor" stroke="none"/>
    <path d="M8.4 17.1c1.4 1.4 3 2.2 5.1 2.2" stroke-width="1.1"/>
  `,
  datacore: `
    <rect x="5.2" y="5.2" width="13.6" height="13.6" rx="1.8" fill="currentColor" fill-opacity=".16"/>
    <rect x="5.2" y="5.2" width="13.6" height="13.6" rx="1.8"/>
    <rect x="8.4" y="8.4" width="7.2" height="7.2" rx="1" stroke-width="1.2"/>
    <path d="M8.2 2.4v2.8M12 2.4v2.8M15.8 2.4v2.8M8.2 18.8v2.8M12 18.8v2.8M15.8 18.8v2.8M2.4 8.2h2.8M2.4 12h2.8M2.4 15.8h2.8M18.8 8.2h2.8M18.8 12h2.8M18.8 15.8h2.8" stroke-width="1.2"/>
    <path d="M10.3 11.2h1.6l-.6 1.7h1.8l-2.1 2.7.5-2.1h-1.6z" fill="currentColor" stroke="none"/>
  `,
  black_box: `
    <path d="M4 6.8h16v11.4h-16z" fill="currentColor" fill-opacity=".2"/>
    <path d="M4 6.8h16v11.4h-16z"/>
    <path d="M4 10.3h16M4 13.7h16" stroke-width="1.2"/>
    <path d="M6.4 6.8V5.2h11.2v1.6M7.6 18.2v1.4M16.4 18.2v1.4"/>
    <circle cx="17.2" cy="8.5" r=".85" fill="currentColor" stroke="none"/>
    <path d="M8 15.8h4.2" stroke-width="1.1"/>
    <path d="M18.2 3.1l1 .1M18.5 3.3v1.4" stroke-width="1.1"/>
  `,
};

const FALLBACK = `
  <path d="M3.4 7.8L12 3.3l8.6 4.5v8.4L12 20.7l-8.6-4.5z" fill="currentColor" fill-opacity=".14"/>
  <path d="M3.4 7.8L12 3.3l8.6 4.5v8.4L12 20.7l-8.6-4.5z"/>
  <path d="M3.4 7.8L12 12.3l8.6-4.5M12 12.3v8.4"/>
  <path d="M12 7.8v3" stroke-width="1.5"/>
`;

export function iconSvg(defId, { size = 20, cls = '' } = {}) {
  const body = ICONS[defId] || FALLBACK;
  return `<svg ${SVG_ATTRS} width="${size}" height="${size}" class="item-icon${cls ? ' ' + cls : ''}" aria-hidden="true">${body}</svg>`;
}

export function iconEl(defId, { size = 20, cls = '' } = {}) {
  const span = document.createElement('span');
  span.className = 'item-icon-wrap' + (cls ? ' ' + cls : '');
  span.innerHTML = iconSvg(defId, { size });
  return span;
}

export function hasIcon(defId) { return !!ICONS[defId]; }
