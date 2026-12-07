/* symbols.js — device-type classification + SVG marker icons for the floor-plan tool */

// Ordered list of classifiers: first regex match wins. Each has a key, color, label, and an svg-body function.
const DEVICE_TYPES = [
  { key: 'camera',    color: '#2563eb', label: 'Camera',      test: /\b(camera|cctv|nvr|dvr|turret|bullet|ptz|hikvision|poe switch|network switch|router|access point|wifi|cat6|cable|cabinet|rack)\b/i },
  { key: 'lock',      color: '#7c3aed', label: 'Lock/Access', test: /\b(lock|striker|access control|magnetic lock|bracket)\b/i },
  { key: 'sensor',    color: '#ea580c', label: 'Sensor',      test: /\b(detector|sensor|sounder|contact|fire|smoke|pir|motion)\b/i },
  { key: 'panel',     color: '#059669', label: 'Touch Panel', test: /\b(touch panel|touch screen|knx.*(touch|panel)|thermostat|room control|scene control|keypad|in wall|indoor unit)\b/i },
  { key: 'curtain',   color: '#0891b2', label: 'Curtain/Blind',test: /\b(curtain|blind|motor|shutter)\b/i },
  { key: 'intercom',  color: '#be185d', label: 'Intercom',    test: /\b(intercom|door phone|video door|sip indoor)\b/i },
  { key: 'audio',     color: '#9333ea', label: 'Audio',       test: /\b(speaker|amplifier|audio|music|ceiling.*speaker)\b/i },
  { key: 'dimmer',    color: '#d97706', label: 'Dimmer',      test: /\b(dimmer|fan.*switch|heater switch)\b/i },
  { key: 'socket',    color: '#16a34a', label: 'Socket',      test: /\b(socket|outlet|usb)\b/i },
  { key: 'switch',    color: '#2563eb', label: 'Switch',      test: /\b(switch|push|zigbee.*push)\b/i },
  { key: 'frame',     color: '#64748b', label: 'Frame/Plate', test: /\b(frame|plate|cover)\b/i },
  { key: 'service',   color: '#475569', label: 'Service',     test: /\b(drawing|commissioning|programming|installation|site visit|advance payment|warranty|service)\b/i },
];
const DEFAULT_TYPE = { key: 'other', color: '#334155', label: 'Device' };

// One entry per actual system/بند row in the Customize modal (ZIGBEE SWITCHES, GATWAY G32...).
// Unlike DEVICE_TYPES above (a handful of generic, regex-guessed categories), every entry here
// has its own shape AND its own color, so no two systems can ever look alike on the plan — that's
// the whole point: assign one of these to a system and every product placed from it always draws
// with that exact symbol. label_ar is matched case/whitespace-insensitively against a system's own
// label_ar to auto-suggest the right icon for any of today's known systems with zero clicks; a
// brand-new system (not in this list) simply falls back to DEFAULT_TYPE until someone picks one.
const SYSTEM_TYPES = [
  { key: 'switch',         color: '#2563eb', label: 'ZIGBEE SWITCHES',       label_ar: 'ZIGBEE SWITCHES' },
  { key: 'gateway32',      color: '#ca8a04', label: 'GATWAY G32',            label_ar: 'GATWAY G32' },
  { key: 'panel',          color: '#059669', label: 'AKUBELA HYPANEL',       label_ar: 'AKUBELA HYPANEL' },
  { key: 'waterheater',    color: '#dc2626', label: 'ZIGBEE WATER HEATER',   label_ar: 'ZIGBEE WATER HEATER' },
  { key: 'curtain',        color: '#0891b2', label: 'ZIGBEE CURTAIN',        label_ar: 'ZIGBEE CURTAIN' },
  { key: 'thermostat',     color: '#92400e', label: 'ZIGBEE THERMOSTAT',     label_ar: 'ZIGBEE THERMOSTAT' },
  { key: 'acfan',          color: '#0ea5e9', label: 'ZIGBEE AC CONTROL',     label_ar: 'ZIGBEE AC CONTROL' },
  { key: 'gateway31',      color: '#65a30d', label: 'GATWAY G31',            label_ar: 'GATWAY G31' },
  { key: 'sensor',         color: '#ea580c', label: 'ZIGBEE SENSORS',        label_ar: 'ZIGBEE SENSORS' },
  { key: 'standalone',     color: '#a16207', label: 'STAND ALONE SENSORS',   label_ar: 'STAND ALONE SENSORS' },
  { key: 'lock',           color: '#7c3aed', label: 'ZIGBEE SMART LOCK',     label_ar: 'ZIGBEE SMART LOCK' },
  { key: 'accesspoint',    color: '#4338ca', label: 'ACCESS POINT',          label_ar: 'ACCESS POINT' },
  { key: 'poeswitch',      color: '#475569', label: 'POE SWITHES',           label_ar: 'POE SWITHES' },
  { key: 'camera',         color: '#0d9488', label: 'OUTDOOR CAMERA',        label_ar: 'OUTDOOR CAMERA' },
  { key: 'indoorcam',      color: '#a21caf', label: 'INDOOR CAMERA',         label_ar: 'INDOOR CAMERA' },
  { key: 'accessories',    color: '#78716c', label: 'ACCESSORIES',           label_ar: 'ACCESSORIES' },
  { key: 'intercom',       color: '#be185d', label: 'INTERCOM OUTDOOR UNIT', label_ar: 'INTERCOM OUTDOOR UNIT' },
  { key: 'intercomscreen', color: '#e11d48', label: 'INTERCOM SCREEN',       label_ar: 'INTERCOM SCREEN' },
  { key: 'intercomlock',   color: '#9d174d', label: 'INTERCOM LOCKS',        label_ar: 'INTERCOM LOCKS' },
  { key: 'amplifier',      color: '#7e22ce', label: 'AMPLIFIRE',             label_ar: 'AMPLIFIRE' },
  { key: 'audio',          color: '#9333ea', label: 'SPEAKERS',              label_ar: 'SPEAKERS' },
  { key: 'cable',          color: '#57534e', label: 'CABLE',                 label_ar: 'CABLE' },
];

function classify(name) {
  const n = (name || '').toLowerCase();
  for (const t of DEVICE_TYPES) if (t.test.test(n)) return t;
  return DEFAULT_TYPE;
}

// Returns an inline SVG <g> markup string for a marker of the given type, centered at 0,0, radius ~14
function markerSvg(typeKey, color) {
  const c = color || '#334155';
  const icons = {
    camera: `<path d="M-9,-3 L9,-3 L9,6 L-9,6 Z" fill="#fff"/><circle cx="2" cy="1.5" r="4" fill="${c}"/><rect x="-9" y="-6" width="7" height="4" rx="1" fill="#fff"/>`,
    lock: `<rect x="-6" y="-1" width="12" height="9" rx="1.5" fill="#fff"/><path d="M-4,-1 v-3 a4,4 0 0 1 8,0 v3" fill="none" stroke="#fff" stroke-width="2"/>`,
    sensor: `<circle cx="0" cy="0" r="8" fill="none" stroke="#fff" stroke-width="2"/><circle cx="0" cy="0" r="3" fill="#fff"/>`,
    panel: `<rect x="-8" y="-8" width="16" height="16" rx="2" fill="#fff"/><rect x="-5" y="-5" width="4" height="4" fill="${c}"/><rect x="1" y="-5" width="4" height="4" fill="${c}"/><rect x="-5" y="1" width="4" height="4" fill="${c}"/><rect x="1" y="1" width="4" height="4" fill="${c}"/>`,
    curtain: `<path d="M-9,-8 h18 M-6,-8 v16 M0,-8 v16 M6,-8 v16" stroke="#fff" stroke-width="2" fill="none"/>`,
    intercom: `<rect x="-6" y="-9" width="12" height="18" rx="2" fill="#fff"/><circle cx="0" cy="-4" r="2" fill="${c}"/><rect x="-3" y="0" width="6" height="4" fill="${c}"/>`,
    audio: `<path d="M-2,-6 L-2,6 L-7,3 L-7,-3 Z" fill="#fff"/><path d="M2,-5 a7,7 0 0 1 0,10" stroke="#fff" stroke-width="2" fill="none"/>`,
    dimmer: `<circle cx="0" cy="0" r="8" fill="none" stroke="#fff" stroke-width="2"/><path d="M0,-6 L0,0 L4,3" stroke="#fff" stroke-width="2" fill="none"/>`,
    socket: `<circle cx="0" cy="0" r="8" fill="none" stroke="#fff" stroke-width="2"/><circle cx="-3" cy="-1" r="1.4" fill="#fff"/><circle cx="3" cy="-1" r="1.4" fill="#fff"/><path d="M0,1.5 v3" stroke="#fff" stroke-width="2"/>`,
    switch: `<rect x="-6" y="-9" width="12" height="18" rx="2" fill="#fff"/><rect x="-3.5" y="-6" width="7" height="7" rx="1" fill="${c}"/>`,
    frame: `<rect x="-7" y="-9" width="14" height="18" rx="1.5" fill="none" stroke="#fff" stroke-width="2"/>`,
    service: `<path d="M-7,7 L7,-7 M-7,-7 h5 v5 M7,7 h-5 v-5" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`,
    // ---- new shapes, one per system that didn't already have a good match above ----
    gateway32: `<rect x="-8" y="-3" width="16" height="8" rx="2" fill="#fff"/><circle cx="-4" cy="1" r="1" fill="${c}"/><circle cx="0" cy="1" r="1" fill="${c}"/><circle cx="4" cy="1" r="1" fill="${c}"/><path d="M-5,-3 L-6,-8 M5,-3 L6,-8" stroke="#fff" stroke-width="1.8" fill="none" stroke-linecap="round"/>`,
    gateway31: `<path d="M-7,3 a7,6.5 0 0 1 14,0 z" fill="#fff"/><rect x="-7" y="2.6" width="14" height="2.6" rx="1" fill="#fff"/><circle cx="0" cy="-1.3" r="1.3" fill="${c}"/><path d="M4,-4.3 L6.5,-8.3" stroke="#fff" stroke-width="1.8" fill="none" stroke-linecap="round"/><circle cx="6.5" cy="-8.3" r="1.2" fill="#fff"/>`,
    waterheater: `<path d="M-6,-7 h7 v3 h-2.3 v1.5 a3.3,3.3 0 1 1 -2.4,0 v-1.5 h-2.3 z" fill="#fff"/><path d="M5,-5 q2.2,2.2 0,4.4 M5,0.2 q2.2,2.2 0,4.4" stroke="#fff" stroke-width="1.6" fill="none" stroke-linecap="round"/>`,
    thermostat: `<circle cx="0" cy="0" r="8.5" fill="none" stroke="#fff" stroke-width="2"/><path d="M0,0 L3.5,-5.5" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round"/><circle cx="0" cy="0" r="1.8" fill="#fff"/>`,
    acfan: `<g fill="#fff"><ellipse cx="0" cy="-4.3" rx="2" ry="4.3"/></g><g fill="#fff" transform="rotate(120)"><ellipse cx="0" cy="-4.3" rx="2" ry="4.3"/></g><g fill="#fff" transform="rotate(240)"><ellipse cx="0" cy="-4.3" rx="2" ry="4.3"/></g><circle cx="0" cy="0" r="1.8" fill="${c}" stroke="#fff" stroke-width="1"/>`,
    standalone: `<circle cx="0" cy="0" r="8" fill="#fff"/><circle cx="-3" cy="-2.2" r="1" fill="${c}"/><circle cx="3" cy="-2.2" r="1" fill="${c}"/><circle cx="-3" cy="3" r="1" fill="${c}"/><circle cx="3" cy="3" r="1" fill="${c}"/><circle cx="0" cy="0.4" r="1.4" fill="${c}"/>`,
    accesspoint: `<circle cx="0" cy="6" r="1.4" fill="#fff"/><path d="M-3,2.5 a4.3,4.3 0 0 1 6,0" stroke="#fff" stroke-width="1.8" fill="none" stroke-linecap="round"/><path d="M-6,-1 a8.5,8.5 0 0 1 12,0" stroke="#fff" stroke-width="1.8" fill="none" stroke-linecap="round"/>`,
    poeswitch: `<rect x="-9" y="-4" width="18" height="8" rx="1.5" fill="#fff"/><rect x="-7" y="-1.5" width="2.6" height="3" fill="${c}"/><rect x="-3" y="-1.5" width="2.6" height="3" fill="${c}"/><rect x="1" y="-1.5" width="2.6" height="3" fill="${c}"/><rect x="5" y="-1.5" width="2.6" height="3" fill="${c}"/>`,
    indoorcam: `<circle cx="0" cy="-1" r="6.5" fill="#fff"/><circle cx="0" cy="-1" r="3" fill="${c}"/><rect x="-4" y="5" width="8" height="2.4" rx="1" fill="#fff"/>`,
    accessories: `<rect x="-8" y="-3" width="16" height="10" rx="1.5" fill="#fff"/><rect x="-3" y="-6.2" width="6" height="3" rx="1" fill="#fff"/><circle cx="-4.6" cy="-1" r="0.9" fill="${c}"/><circle cx="4.6" cy="-1" r="0.9" fill="${c}"/><rect x="-1.3" y="0" width="2.6" height="2.6" fill="${c}"/>`,
    intercomscreen: `<rect x="-8" y="-6" width="16" height="11" rx="1.5" fill="#fff"/><circle cx="-4" cy="7.5" r="1" fill="#fff"/><circle cx="0" cy="7.5" r="1" fill="#fff"/><circle cx="4" cy="7.5" r="1" fill="#fff"/><rect x="-5" y="-3.5" width="10" height="6" rx="1" fill="${c}"/>`,
    intercomlock: `<rect x="-7" y="-8" width="14" height="16" rx="1.5" fill="#fff"/><rect x="-7" y="-1.5" width="14" height="3" fill="${c}"/><circle cx="4" cy="0" r="1.2" fill="#fff"/>`,
    amplifier: `<rect x="-9" y="-5" width="18" height="10" rx="1.5" fill="#fff"/><circle cx="-3.5" cy="0" r="2.3" fill="none" stroke="${c}" stroke-width="1.4"/><circle cx="3.5" cy="0" r="2.3" fill="none" stroke="${c}" stroke-width="1.4"/><path d="M-3.5,0 l0,-1.8 M3.5,0 l1.6,-1" stroke="${c}" stroke-width="1.4" fill="none" stroke-linecap="round"/>`,
    cable: `<path d="M-8,6 C-10,2 -9,-2 -6,-3 C-3,-4 -2,-1 -4,0 C-6,1 -6,-2 -3,-2" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/><rect x="1" y="-3" width="7" height="7" rx="1" fill="#fff"/><rect x="2.3" y="-5" width="1.6" height="2.4" fill="#fff"/><rect x="5.1" y="-5" width="1.6" height="2.4" fill="#fff"/>`,
    other: `<circle cx="0" cy="0" r="4" fill="#fff"/>`,
  };
  return icons[typeKey] || icons.other;
}

// Full marker group, ready to position with a transform
function markerGroup(typeKey, color) {
  const c = color || '#334155';
  return `<circle r="13" fill="${c}" stroke="#fff" stroke-width="2"/>${markerSvg(typeKey, c)}`;
}

if (typeof module !== 'undefined') module.exports = { DEVICE_TYPES, DEFAULT_TYPE, SYSTEM_TYPES, classify, markerSvg, markerGroup };
