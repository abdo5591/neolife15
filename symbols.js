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
    other: `<circle cx="0" cy="0" r="4" fill="#fff"/>`,
  };
  return icons[typeKey] || icons.other;
}

// Full marker group, ready to position with a transform
function markerGroup(typeKey, color) {
  const c = color || '#334155';
  return `<circle r="13" fill="${c}" stroke="#fff" stroke-width="2"/>${markerSvg(typeKey, c)}`;
}

if (typeof module !== 'undefined') module.exports = { DEVICE_TYPES, DEFAULT_TYPE, classify, markerSvg, markerGroup };
