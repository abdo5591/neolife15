/* app.js — NEO LIFE floor-plan device placement tool */
(() => {
  'use strict';
  // Replaced with the deploy's git SHA by .github/workflows/deploy.yml (same cache-busting
  // trick already used for the app.js/symbols.js <script> tags) — the host's CDN serves
  // catalog.json and the image bundles with its own fixed week-long cache regardless of our
  // own Cache-Control headers, so a static "catalog.json" URL can keep returning a stale,
  // pre-deploy copy (e.g. missing a just-added product) for days. Appending ?v=BUILD_V makes
  // every deploy a brand-new URL for these fetches, which is never a stale cache hit.
  const BUILD_V = 'DEV_BUILD';
  // The product-photo bundles (~50MB in total) get a version of their own: the hash of the
  // bundles/ folder's contents, also filled in by deploy.yml. It only changes when a photo is
  // actually added or changed, so an ordinary code deploy no longer makes every browser download
  // all 50MB again — which, for minutes after each deploy, also held up every other request the
  // page made (the Export preview, a Customize save) behind those downloads.
  const BUNDLES_V = 'DEV_BUNDLES';
  // Read-only account (see AUTH_VIEWERS in auth.php): can open projects, look at every device,
  // the legend and prints, but not change anything. The server refuses every write from such an
  // account; this flag only hides/locks the editing controls so the page doesn't offer them.
  const READONLY = window.NEOLIFE_READONLY === true;
  const readonlyNotice = () => toast('حساب للعرض فقط — لا يمكن التعديل');
  const pdfAvailable = typeof pdfjsLib !== 'undefined';
  if (pdfAvailable) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  }

  // ---------- state ----------
  let catalog = [];          // [{code,name,price,image,category,...}]
  let catalogByCode = {};
  let sources = {};           // srcId -> {bytes: Uint8Array, pdfDoc: pdfjs document (rebuilt at runtime)}
  let floors = [];            // [{id, name, srcId, pageNum, placements:[{id,code,qty,x,y}]}]
  let currentFloorId = null;
  let armedCode = null;       // code currently "in hand" for placing
  let replaceTargetPlacement = null; // placement object being replaced, or null when armed = new placement
  let selectedMarkerId = null;
  let zoom = 1, panX = 0, panY = 0;
  let pageNaturalW = 0, pageNaturalH = 0;
  let markerScale = 1; // keeps marker icons a constant on-screen size regardless of zoom or the PDF's native point scale (see updateMarkerScale)
  const MARKER_BASE_DIAM = 26; // symbols.js draws the marker circle at r=13 (diameter 26 SVG units) at scale(1)
  const MARKER_TARGET_PX = 24; // desired on-screen diameter in CSS pixels, at any zoom level, on any PDF
  let downloadsCap = null;
  let srcCounter = 0, floorCounter = 0, placementCounter = 0;
  let imageMap = {};           // filename -> data: URI (loaded from bundles/*.json)
  const IMAGE_BUNDLE_COUNT = 8;
  let systemsData = { groups: [] }; // loaded from systems.json — the "Systems" categories
  let catalogMode = 'systems';       // 'systems' | 'full'
  let openSystemIds = new Set();     // which system rows are expanded in the sidebar
  let customizeDraft = null;         // working copy of systemsData while the Customize modal is open
  let markerDrag = null;             // in-progress drag of a placed marker: {floor, placement, startX, startY, startPx, startPy, moved, g}
  let openGroupIconPicker = null;    // the currently-open group-icon picker popover, if any (Customize modal)

  // ---------- undo/redo (Ctrl+Z / Ctrl+Y) ----------
  // Snapshot-based: before any edit to placements/zones we push a JSON snapshot of `floors` onto
  // undoStack; Ctrl+Z pops it back, pushing the current state onto redoStack so Ctrl+Y can restore it.
  let undoStack = [];
  let redoStack = [];
  const MAX_HISTORY = 60;

  // ---------- zones (rooms/spaces — for assigning placed devices to a room later) ----------
  // floor.zones: [{ id, name, shapes: [ [{x,y},...], ... ] }]  (shapes: normally one ring; more than
  // one after a merge — e.g. an L-shaped room made of two rectangles kept under one name)
  let sidebarMode = 'devices';  // 'devices' | 'zones'
  // Zones are an editing aid, not something that should clutter the drawing while placing
  // devices — hidden by default (fresh load/refresh included), shown only while the
  // "الفراغات" tab is active, and hidden again the moment you switch back to "الأجهزة".
  let zonesVisible = false;
  let zoneCounter = 0;
  let zoneMode = null;           // null | 'rect' | 'poly' — which tool is armed
  let zoneArmedName = null;      // name that will be given to the next shape drawn
  let zoneRectStart = null;      // {x,y} normalized — first corner of an in-progress rectangle
  let zonePolyPoints = null;     // [{x,y}, ...] normalized — points of an in-progress free-form shape
  let selectedZoneIds = new Set();
  let zoneVertexEdit = null;    // id of the zone currently showing draggable corner/vertex handles (double-click to enter)
  let vertexDrag = null;        // in-progress drag of a single vertex handle: {zone, ri, pi, startX, startY, startPoint}
  let zoneShapeDrag = null;     // in-progress plain drag-to-move of a whole zone (no Alt): {zone, startX, startY, startShapes, moved}

  // Preset room names with keyboard shortcuts (typed with no modifier key, while the canvas has
  // focus and no text field is active). Two-letter codes (DI, MB, LO) disambiguate from a
  // single-letter code that shares the same first letter (D/Dress vs DI/Dining, M/Majlis vs
  // MB/Master Bed, L/LIVING vs LO/LOBBY) — see armZoneByShortcut().
  const ZONE_PRESETS = [
    { name: 'Entrance', code: 'E' }, { name: 'Hall', code: 'H' }, { name: 'Dining', code: 'DI' },
    { name: 'Majlis', code: 'M' }, { name: 'Guest Room', code: 'G' }, { name: 'KITCHEN', code: 'K' },
    { name: 'Stairs', code: 'S' }, { name: 'Master Bed', code: 'MB' }, { name: 'Dress', code: 'D' },
    { name: 'TOILET', code: 'T' }, { name: 'Bedroom', code: 'B' }, { name: 'OFFICE', code: 'O' },
    { name: 'LIVING', code: 'L' }, { name: 'WASH', code: 'W' }, { name: 'CORRIDOR', code: 'C' },
    { name: 'LOBBY', code: 'LO' },
  ];

  const $ = (sel) => document.querySelector(sel);
  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money = (n) => 'OMR ' + Number(n || 0).toFixed(3);
  const clamp01 = (v) => Math.min(Math.max(v, 0), 1);

  function toast(msg) {
    const t = el('div', 'toast', escapeHtml(msg));
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2400);
  }

  // ---------- init ----------
  async function loadImageBundles() {
    const idxs = Array.from({ length: IMAGE_BUNDLE_COUNT }, (_, i) => i);
    await Promise.all(idxs.map(async (i) => {
      try {
        const res = await fetch(`bundles/img_bundle_${i}.json?v=${BUNDLES_V}`);
        const obj = await res.json();
        Object.assign(imageMap, obj);
      } catch (e) { /* that bundle just won't have images available */ }
    }));
  }

  // false = the systems config could not be fetched (as opposed to: fetched, and really empty).
  // The two must never be confused — an unloaded config looks like "no systems at all", and
  // saving THAT from Customize would wipe the real one on the server for everybody.
  let systemsLoadFailed = false;
  async function loadSystems() {
    // goes through save_systems.php (a dynamic PHP response, never cached by the host's CDN)
    // rather than the static systems.json file, so a save made via the Customize modal is
    // reflected immediately on the next load for everyone. A slow or dropped request is retried
    // a few times before giving up.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch('save_systems.php', { cache: 'no-store' });
        if (res.status === 401) { location.href = '/login.php'; return false; } // session ended
        if (res.status === 404) { systemsData = { groups: [] }; systemsLoadFailed = false; rebuildCodeToMarkerTypeMap(); return true; }
        if (!res.ok) throw new Error('status ' + res.status);
        const data = await res.json();
        if (!data || !Array.isArray(data.groups)) throw new Error('unexpected response');
        systemsData = data;
        systemsLoadFailed = false;
        rebuildCodeToMarkerTypeMap();
        return true;
      } catch (e) {
        if (attempt < 2) await new Promise(r => setTimeout(r, 900 * (attempt + 1)));
      }
    }
    systemsLoadFailed = true;
    if (!systemsData || !Array.isArray(systemsData.groups)) systemsData = { groups: [] }; // keep an earlier good copy if there is one
    rebuildCodeToMarkerTypeMap();
    return false;
  }

  async function init() {
    try {
      const res = await fetch(`catalog.json?v=${BUILD_V}`);
      catalog = await res.json();
    } catch (e) {
      catalog = [];
      toast('Could not load product catalog');
    }
    catalogByCode = {};
    catalog.forEach(c => catalogByCode[c.code] = c);
    await loadPriceOverrides();
    await loadSystems();
    renderSidebar();
    bindUI();
    const draft = await loadDraft();
    if (draft && (draft.floors || []).length) {
      restoreDraftPayload(draft);
      toast('تم استرجاع آخر مسودة لم تُحفظ');
    }
    if (window.claude && window.claude.use) {
      try { downloadsCap = await window.claude.use('downloads'); } catch (e) { downloadsCap = null; }
    }
    // product photos load in the background as a handful of bundled data files;
    // re-render once they're in so thumbnails pop in rather than blocking startup
    loadImageBundles().then(() => {
      renderSidebar();
      if (currentFloorId) renderMarkers();
      // an Export preview opened before the photos arrived was drawn without them — redraw it
      const csvOv = $('#csvOverlay');
      if (csvOv && !csvOv.classList.contains('hidden')) renderQuotePreview(quotationRows());
    });
  }

  // ---------- catalog sidebar ----------
  function imgTag(imgFile, cls) {
    const uri = imgFile && imageMap[imgFile];
    if (uri) return `<img src="${uri}" class="${cls||''}" loading="lazy" onerror="this.outerHTML='<div class=&quot;noimg ${cls||''}&quot;><i class=&quot;fa-solid fa-image&quot;></i></div>'">`;
    return `<div class="noimg ${cls||''}"><i class="fa-solid fa-image"></i></div>`;
  }

  // ---------- manual price corrections (edit a product's price inside the tool) ----------
  // catalog.json is a snapshot of Daftra's product list, so when a price changes in Daftra the
  // tool keeps showing the old one until the catalog is refreshed. A user can correct a single
  // product's price here; the correction is stored on the server (save_prices.php) as an override
  // on top of the catalog and is applied for everyone on load — c.price becomes the corrected
  // price everywhere (popup, totals, legend, proposal, quotation preview), c.catalogPrice keeps
  // what catalog.json says, c.priceEdit says who changed it and when.
  // An override only applies while catalog.json still shows the price it was correcting: once the
  // catalog itself is refreshed from a new Daftra export, the fresh catalog price wins.
  // This never changes anything in Daftra.
  const samePrice = (a, b) => Math.abs((parseFloat(a) || 0) - (parseFloat(b) || 0)) < 0.0005;
  function applyPriceOverride(code, o) {
    const c = catalogByCode[code];
    if (!c) return;
    if (c.catalogPrice === undefined) c.catalogPrice = c.price;
    if (o && samePrice(o.base_price, c.catalogPrice) && !samePrice(o.price, c.catalogPrice)) {
      c.price = String(o.price);
      c.priceEdit = { by: o.updated_by || '', at: o.updated_at || '' };
    } else {
      c.price = c.catalogPrice;
      delete c.priceEdit;
    }
  }
  async function loadPriceOverrides() {
    try {
      const res = await fetch('save_prices.php', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      Object.keys((data && data.overrides) || {}).forEach(code => applyPriceOverride(code, data.overrides[code]));
    } catch (e) { /* no server-side store (e.g. the standalone copy): catalog prices as they are */ }
  }
  // The price as a small button: shows the price, marks a corrected one, opens the editor.
  function priceButton(c, extraCls) {
    const edited = !!c.priceEdit;
    const title = edited
      ? `عُدّل يدويًا${c.priceEdit.by ? ' بواسطة ' + c.priceEdit.by : ''} — سعر الكتالوج ${money(c.catalogPrice)} · اضغط للتعديل`
      : 'اضغط لتعديل السعر';
    return `<button type="button" class="price-edit-btn${edited ? ' edited' : ''} ${extraCls || ''}" data-price-code="${escapeHtml(c.code)}" title="${escapeHtml(title)}">${money(c.price)}<i class="fa-solid fa-pen"></i></button>`;
  }
  let priceEditCode = null;
  function openPriceEditor(code) {
    if (READONLY) return;
    const c = catalogByCode[code];
    if (!c) { toast('هذا المنتج غير موجود في الكتالوج'); return; }
    priceEditCode = code;
    const base = c.catalogPrice === undefined ? c.price : c.catalogPrice;
    $('#peName').textContent = c.name;
    $('#peCode').textContent = c.code;
    $('#peCatalogPrice').textContent = money(base);
    $('#peEditedNote').textContent = c.priceEdit
      ? `السعر الحالي ${money(c.price)} — عُدّل يدويًا${c.priceEdit.by ? ' بواسطة ' + c.priceEdit.by : ''}${c.priceEdit.at ? ' بتاريخ ' + String(c.priceEdit.at).slice(0, 10) : ''}`
      : '';
    $('#peEditedNote').classList.toggle('hidden', !c.priceEdit);
    $('#btnPriceRestore').classList.toggle('hidden', !c.priceEdit);
    $('#peError').classList.add('hidden');
    const input = $('#peInput');
    input.value = Number(parseFloat(c.price) || 0).toFixed(3);
    $('#priceEditOverlay').classList.remove('hidden');
    setTimeout(() => { input.focus(); input.select(); }, 30);
  }
  function closePriceEditor() { $('#priceEditOverlay').classList.add('hidden'); priceEditCode = null; }
  async function savePriceEdit(restore) {
    const code = priceEditCode, c = catalogByCode[code];
    if (!c) return;
    const base = c.catalogPrice === undefined ? c.price : c.catalogPrice;
    const showError = (t) => { $('#peError').textContent = t; $('#peError').classList.remove('hidden'); };
    let payload;
    if (restore) payload = { code, price: null };
    else {
      const raw = $('#peInput').value.trim().replace(',', '.');
      const val = Number(raw);
      if (raw === '' || !isFinite(val) || val < 0) { showError('أدخل سعرًا صحيحًا (رقم موجب)'); return; }
      // typing the catalog's own price back is the same as removing the correction
      payload = samePrice(val, base) ? { code, price: null } : { code, price: val, base_price: parseFloat(base) || 0 };
    }
    const btns = [$('#btnPriceSave'), $('#btnPriceRestore')];
    btns.forEach(b => b.disabled = true);
    try {
      const res = await fetch('save_prices.php', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !data.ok) { showError('تعذّر الحفظ — لم يتغيّر السعر. حاول مرة أخرى.'); return; }
      applyPriceOverride(code, data.override);
      closePriceEditor();
      refreshAfterPriceChange(code);
      toast(data.override ? `تم تعديل السعر إلى ${money(c.price)}` : 'رجع السعر إلى سعر الكتالوج');
    } catch (e) {
      showError('تعذّر الاتصال بالسيرفر — لم يتغيّر السعر.');
    } finally {
      btns.forEach(b => b.disabled = false);
    }
  }
  // Every price button for this product that is on screen (catalog list, device popup, accessory
  // rows) is swapped in place — the sidebar keeps its search / open groups / scroll position —
  // and the things computed from prices (popup total, open legend, open Export) are redrawn.
  function refreshAfterPriceChange(code) {
    const c = catalogByCode[code];
    if (c) {
      document.querySelectorAll('.price-edit-btn').forEach(btn => {
        if (btn.dataset.priceCode !== code) return;
        btn.outerHTML = priceButton(c, btn.classList.contains('pprice') ? 'pprice' : '');
      });
    }
    if (!$('#popupOverlay').classList.contains('hidden') && selectedMarkerId) {
      floors.forEach(f => f.placements.forEach(p => { if (p.id === selectedMarkerId) updateAccessoriesTotal(p); }));
    }
    refreshLegendIfOpen();
    if (!$('#csvOverlay').classList.contains('hidden')) openCsv();
  }

  function buildCatItem(c, onPick) {
    const row = el('div', 'catItem');
    row.dataset.code = c.code;
    if (!onPick && armedCode === c.code) row.classList.add('selected');
    row.innerHTML = `${imgTag(c.image)}
      <div class="meta"><div class="pname">${escapeHtml(c.name)}</div><div class="pcode">${escapeHtml(c.code)}</div></div>
      ${onPick ? `<div class="pprice">${money(c.price)}</div>` : priceButton(c, 'pprice')}`;
    row.addEventListener('click', (e) => {
      if (e.target.closest('.price-edit-btn')) return; // the price opens its editor (delegated), not the device
      if (onPick) onPick(c);
      else armDevice(c.code);
    });
    return row;
  }

  function renderCatalogList(filterText, targetListEl, onPick) {
    const list = targetListEl || $('#catList');
    const q = (filterText || '').trim().toLowerCase();
    list.innerHTML = '';
    let items = catalog;
    if (q) {
      items = catalog.filter(c => catalogItemMatches(c, q));
    }
    items = items.slice(0, 200); // cap render for perf
    if (!items.length) {
      list.appendChild(el('div', '', '')).id = 'catEmptyInner';
      list.innerHTML = '<div id="catEmpty">No matching products</div>';
      return;
    }
    const frag = document.createDocumentFragment();
    items.forEach(c => frag.appendChild(buildCatItem(c, onPick)));
    list.appendChild(frag);
  }

  // ---------- accessories (per-placement, picked from the "ACCESSORIES" system) ----------
  // Looked up live by label every time (not a fixed id) so it always tracks whatever system the
  // user has named "ACCESSORIES" from the Customize screen — no hardcoded id to keep in sync.
  function accessorySystemCodes() {
    for (const g of (systemsData.groups || [])) {
      for (const s of (g.systems || [])) {
        if ((s.label_ar || '').trim().toLowerCase() === 'accessories') return s.codes || [];
      }
    }
    return null; // null = no such system configured yet (vs. [] = configured but empty)
  }

  // ---------- mandatory accessory rule: every outdoor camera always carries its cam box ----------
  // Looked up live by label every time (same pattern as accessorySystemCodes() above) so it always
  // tracks whatever system the user has named "OUTDOOR CAMERA" from the Customize screen.
  function outdoorCameraCodeSet() {
    const set = new Set();
    for (const g of (systemsData.groups || [])) {
      for (const s of (g.systems || [])) {
        if ((s.label_ar || '').trim().toLowerCase() === 'outdoor camera') (s.codes || []).forEach(c => set.add(c));
      }
    }
    return set;
  }
  const OUTDOOR_CAMERA_MANDATORY_ACCESSORY_CODE = 'CAMBCA13W'; // CAM BOX CA-13W (PLASTIC) — always required, 100%
  // Makes sure a placement that's an outdoor camera always carries its mandatory cam-box accessory
  // (added automatically, never left to the engineer to remember). Called wherever a placement's
  // code is set or changed (new placement, Replace) and as a backfill when a project is loaded, so
  // it's never missing even on projects saved before this rule existed.
  function ensureMandatoryAccessories(placement) {
    if (!placement || !outdoorCameraCodeSet().has(placement.code)) return;
    if (!placement.accessories) placement.accessories = [];
    if (!placement.accessories.some(a => a.code === OUTDOOR_CAMERA_MANDATORY_ACCESSORY_CODE)) {
      placement.accessories.push({ code: OUTDOOR_CAMERA_MANDATORY_ACCESSORY_CODE, qty: 1 });
    }
  }
  function renderAccessoryPickerList(filterText, targetListEl, onPick) {
    const codes = accessorySystemCodes();
    const list = targetListEl;
    const emptyNote = $('#accessoryEmptyNote');
    if (codes === null) {
      list.innerHTML = '';
      if (emptyNote) emptyNote.classList.remove('hidden');
      return;
    }
    if (emptyNote) emptyNote.classList.add('hidden');
    const q = (filterText || '').trim().toLowerCase();
    let items = codes.map(code => catalogByCode[code]).filter(Boolean);
    if (q) items = items.filter(c => catalogItemMatches(c, q));
    list.innerHTML = '';
    if (!items.length) { list.innerHTML = '<div id="catEmpty">No matching accessories</div>'; return; }
    const frag = document.createDocumentFragment();
    items.forEach(c => frag.appendChild(buildCatItem(c, onPick)));
    list.appendChild(frag);
  }

  // ---------- marker-type icons (same marker symbols used for devices on the plan) ----------
  // A top-level group ("التحكم والإضاءة"...) picks from the small generic DEVICE_TYPES set (just a
  // rough label badge — uniqueness doesn't matter there, there are only 2-3 of them).
  // Each individual system/بند row ("ZIGBEE SWITCHES"...) instead picks from SYSTEM_TYPES — a much
  // larger, purpose-built set (symbols.js) with one bespoke shape+color per real system, so no two
  // systems can look alike. Assigning one isn't just a label badge either: it becomes the actual
  // symbol drawn on the plan (and in the legend/printed plan) for every product placed from that
  // system — see rebuildCodeToMarkerTypeMap()/markerTypeForCode() below — so the drawing and the
  // device catalog always speak the same visual language. DEVICE_TYPES, SYSTEM_TYPES and
  // DEFAULT_TYPE all come from symbols.js (loaded before this file).
  const GROUP_ICON_OPTIONS = [...DEVICE_TYPES, DEFAULT_TYPE];
  const SYSTEM_ICON_OPTIONS = [...SYSTEM_TYPES, DEFAULT_TYPE];
  function deviceTypeByKey(key) {
    return GROUP_ICON_OPTIONS.find(t => t.key === key) || DEFAULT_TYPE;
  }
  function systemTypeByKey(key) {
    return SYSTEM_ICON_OPTIONS.find(t => t.key === key) || DEFAULT_TYPE;
  }
  function groupIconKey(g) {
    // Not yet assigned by someone? Guess a sensible default from the group's own name rather
    // than always falling back to the plain "other" dot — but don't persist the guess until
    // the user actually picks one via the picker.
    if (g && g.icon) return g.icon;
    return classify((g && g.label_ar) || '').key;
  }
  // A system's icon: an explicit pick always wins. Otherwise, match its own label against
  // SYSTEM_TYPES' built-in label_ar (exact, case/whitespace-insensitive) — this instantly gives
  // every one of today's known systems its correct bespoke icon with zero clicks needed. A system
  // with a name we don't recognize (a brand-new one) falls back to the neutral "other" dot until
  // someone assigns it a real icon via the picker.
  function systemIconKey(s) {
    if (s && s.markerType) return s.markerType;
    const norm = ((s && s.label_ar) || '').trim().toLowerCase();
    const known = SYSTEM_TYPES.find(t => t.label_ar.trim().toLowerCase() === norm);
    return known ? known.key : 'other';
  }
  function groupIconSvg(iconKey, size) {
    const sz = size || 24;
    const t = deviceTypeByKey(iconKey);
    return `<svg width="${sz}" height="${sz}" viewBox="-14 -14 28 28">${markerGroup(t.key, t.color)}</svg>`;
  }
  function systemIconSvg(iconKey, size) {
    const sz = size || 24;
    const t = systemTypeByKey(iconKey);
    return `<svg width="${sz}" height="${sz}" viewBox="-14 -14 28 28">${markerGroup(t.key, t.color)}</svg>`;
  }
  function closeGroupIconPicker() {
    if (!openGroupIconPicker) return;
    openGroupIconPicker.remove();
    openGroupIconPicker = null;
    document.removeEventListener('mousedown', onDocClickCloseGroupIconPicker, true);
  }
  function onDocClickCloseGroupIconPicker(e) {
    if (openGroupIconPicker && !openGroupIconPicker.contains(e.target)) closeGroupIconPicker();
  }
  // Which systems (other than `excludeSystemId`) currently resolve to each icon key, so the picker
  // can warn "this symbol is already used by X" — the neutral "other"/unassigned icon is exempt,
  // since several not-yet-assigned systems sharing it is expected and fine.
  function systemsUsingIconKeys(excludeSystemId) {
    const map = {};
    const groups = (customizeDraft && customizeDraft.groups) || [];
    groups.forEach(g => {
      (g.systems || []).forEach(s => {
        if (s.id === excludeSystemId) return;
        const key = systemIconKey(s);
        if (key === 'other') return;
        (map[key] = map[key] || []).push(s.label_ar || s.id);
      });
    });
    return map;
  }
  // Generic popover: `currentKey` highlights the active option, `onSelect(key)` is called with the
  // chosen type's key, `containerEl` is the positioned (position:relative) element the popover is
  // anchored inside of, `options`/`renderSvg` pick the icon set and renderer (the small generic set
  // for a top-level group, or the big bespoke per-system set), and `usedBy` (optional) maps a key to
  // the names of systems already using it, to flag a collision before one is made.
  function toggleIconTypePicker(anchorBtn, currentKey, onSelect, containerEl, options, renderSvg, usedBy) {
    const wasOpenForThis = openGroupIconPicker && openGroupIconPicker._anchor === anchorBtn;
    closeGroupIconPicker();
    if (wasOpenForThis) return;
    const pop = el('div', 'icon-picker');
    pop._anchor = anchorBtn;
    (options || GROUP_ICON_OPTIONS).forEach(t => {
      const usedByNames = usedBy && usedBy[t.key];
      const opt = document.createElement('button');
      opt.type = 'button';
      opt.className = 'icon-picker-opt' + (currentKey === t.key ? ' active' : '') + (usedByNames ? ' used' : '');
      if (usedByNames) opt.title = 'مستخدم في: ' + usedByNames.join('، ');
      opt.innerHTML = `${(renderSvg || groupIconSvg)(t.key, 24)}<span>${escapeHtml(t.label)}</span>${usedByNames ? '<i class="fa-solid fa-triangle-exclamation used-flag"></i>' : ''}`;
      opt.addEventListener('click', (e) => {
        e.stopPropagation();
        closeGroupIconPicker();
        onSelect(t.key);
        if (usedByNames) toast(`تنبيه: هذا الرمز مستخدم بالفعل في: ${usedByNames.join('، ')}`);
      });
      pop.appendChild(opt);
    });
    containerEl.appendChild(pop);
    openGroupIconPicker = pop;
    setTimeout(() => document.addEventListener('mousedown', onDocClickCloseGroupIconPicker, true), 0);
  }

  // ---------- which marker symbol to actually draw for a placed product ----------
  // Once a product's code has been filed under some system/بند, that system's icon (explicit or
  // name-matched guess, via systemIconKey) decides the symbol — always, for every product in it —
  // so nothing inside an organized system can ever show a different symbol than its own group.
  // Only a code not yet filed under any system at all falls back to the old per-name guess
  // (classify()), so a brand-new, not-yet-organized product still gets a reasonable icon.
  let codeToMarkerType = {};
  function rebuildCodeToMarkerTypeMap() {
    codeToMarkerType = {};
    const groups = (systemsData && systemsData.groups) || [];
    groups.forEach(g => {
      (g.systems || []).forEach(s => {
        const key = systemIconKey(s);
        (s.codes || []).forEach(code => { codeToMarkerType[code] = key; });
      });
    });
  }
  function markerTypeForCode(code, fallbackName) {
    const key = code && codeToMarkerType[code];
    return key ? systemTypeByKey(key) : classify(fallbackName || '');
  }

  // ---------- catalog search matching (name, code, category, price, description) ----------
  function catalogItemMatches(c, q) {
    const ql = (q || '').trim().toLowerCase();
    if (!ql) return true;
    return (c.name || '').toLowerCase().includes(ql) ||
      (c.code || '').toLowerCase().includes(ql) ||
      (c.category || '').toLowerCase().includes(ql) ||
      String(c.price || '').toLowerCase().includes(ql) ||
      (c.description_ar || '').toLowerCase().includes(ql) ||
      (c.description_en || '').toLowerCase().includes(ql);
  }

  // ---------- Systems (categories) view ----------
  function renderSidebar() {
    const bar = $('#btnToggleCatalogMode');
    if (catalogMode === 'full') {
      $('#searchWrap').classList.remove('hidden');
      bar.textContent = '← عرض الأنظمة بدل الكتالوج الكامل';
      renderCatalogList($('#searchBox').value);
    } else {
      $('#searchWrap').classList.add('hidden');
      bar.textContent = 'عرض كامل الكتالوج →';
      renderSystemsList();
    }
  }

  function renderSystemsList() {
    const list = $('#catList');
    list.innerHTML = '';
    const groups = (systemsData && systemsData.groups) || [];
    if (!groups.length) {
      if (systemsLoadFailed) {
        // the request failed (slow/dropped connection) — the systems still exist on the server
        list.innerHTML = '<div id="catEmpty">تعذّر تحميل الأنظمة من السيرفر<br><button type="button" class="btn primary" id="btnRetrySystems" style="margin-top:12px"><i class="fa-solid fa-rotate-right"></i> إعادة المحاولة</button><div style="margin-top:10px;font-size:12px">أو استخدم «عرض كامل الكتالوج» مؤقتًا</div></div>';
        $('#btnRetrySystems').addEventListener('click', async (e) => {
          e.currentTarget.disabled = true;
          e.currentTarget.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i> جارٍ التحميل…';
          const ok = await loadSystems();
          renderSidebar();
          if (ok) renderMarkers(); else toast('ما زال التحميل متعذّرًا — تحقق من الاتصال');
        });
      } else {
        list.innerHTML = '<div id="catEmpty">لا توجد أنظمة محفوظة — أضفها من «تخصيص»، أو استخدم «عرض كامل الكتالوج»</div>';
      }
      return;
    }
    const frag = document.createDocumentFragment();
    groups.forEach(g => {
      const headHtml = `<span class="group-icon-badge">${groupIconSvg(groupIconKey(g), 20)}</span><span>${escapeHtml(g.label_ar || g.id)}</span>`;
      frag.appendChild(el('div', 'sysgroup-head', headHtml));
      (g.systems || []).forEach(s => {
        const isOpen = openSystemIds.has(s.id);
        const row = el('div', 'sysrow' + (isOpen ? ' open' : ''));
        row.innerHTML = `<img src="${s.icon}" onerror="this.outerHTML='<div class=&quot;noimg&quot;><i class=&quot;fa-solid fa-image&quot;></i></div>'">
          <div class="sysname">${escapeHtml(s.label_ar || s.id)}</div>
          <span class="sys-marker-badge" title="نفس الرمز الذي يظهر في الرسمة لمنتجات هذا البند">${systemIconSvg(systemIconKey(s), 18)}</span>
          <div class="syscount">${(s.codes || []).length}</div>
          <i class="fa-solid fa-chevron-left chev"></i>`;
        const panel = el('div', 'sysproducts hidden');
        row.addEventListener('click', () => {
          const wasOpen = openSystemIds.has(s.id);
          openSystemIds.clear(); // accordion: only one system expanded at a time
          if (!wasOpen) openSystemIds.add(s.id);
          renderSystemsList();
        });
        frag.appendChild(row);
        if (isOpen) {
          panel.classList.remove('hidden');
          renderCodeItems(s.codes || [], panel);
        }
        frag.appendChild(panel);
      });
    });
    list.appendChild(frag);
  }

  // renders a fixed list of product codes (used by the systems view) using
  // the same item markup/behavior as the full catalog list
  function renderCodeItems(codes, container) {
    container.innerHTML = '';
    const items = (codes || []).map(code => catalogByCode[code]).filter(Boolean);
    if (!items.length) {
      container.innerHTML = '<div class="sysempty">لم يتم تحديد منتجات لهذا البند بعد — استخدمها من صفحة "تخصيص"</div>';
      return;
    }
    const listWrap = el('div', 'sysproducts-list');
    // A system with many products (44 switches, say) is slow to scan by eye — a live filter
    // by name, price or description finds the one item fast without leaving the accordion.
    if (items.length > 6) {
      const searchWrap = el('div', 'sysproducts-search');
      searchWrap.innerHTML = '<input type="text" placeholder="بحث سريع: اسم أو سعر أو وصف…">';
      container.appendChild(searchWrap);
      const input = searchWrap.querySelector('input');
      const renderFiltered = (q) => {
        listWrap.innerHTML = '';
        const filtered = q ? items.filter(c => catalogItemMatches(c, q)) : items;
        if (!filtered.length) {
          listWrap.innerHTML = '<div class="sysempty">لا نتائج مطابقة</div>';
          return;
        }
        const frag = document.createDocumentFragment();
        filtered.forEach(c => frag.appendChild(buildCatItem(c)));
        listWrap.appendChild(frag);
      };
      input.addEventListener('input', () => renderFiltered(input.value));
      renderFiltered('');
    } else {
      const frag = document.createDocumentFragment();
      items.forEach(c => frag.appendChild(buildCatItem(c)));
      listWrap.appendChild(frag);
    }
    container.appendChild(listWrap);
  }

  // ---------- Customize (systems) modal ----------
  async function openCustomize() {
    if (READONLY) { readonlyNotice(); return; }
    // Never open on a config that failed to load: it would show (and could then save) an empty
    // list over the real one. Try once more first; if it still can't be fetched, stay closed.
    if (systemsLoadFailed) {
      toast('جارٍ تحميل الأنظمة…');
      const ok = await loadSystems();
      renderSidebar();
      if (!ok) { toast('تعذّر تحميل الأنظمة من السيرفر — لا يمكن فتح «تخصيص» الآن'); return; }
      renderMarkers();
    }
    customizeDraft = JSON.parse(JSON.stringify(systemsData || { groups: [] }));
    customizeSavedJson = JSON.stringify(customizeDraft);
    renderCustomizeBody();
    setSaveStatus('');
    $('#customizeOverlay').classList.remove('hidden');
  }
  // Every add/remove is auto-saved (debounced) as it happens — see scheduleCustomizeSave() — so
  // closing the panel any way (X, "إغلاق", clicking outside) only needs to flush whatever hasn't
  // been saved yet, never discard it.
  // Closing never waits on the server, though: the panel shuts at once and any flush runs in the
  // background. And when nothing was changed (the panel was just opened and closed), nothing is
  // sent at all — a slow connection can no longer hold the panel open, and an untouched copy can
  // no longer overwrite changes someone else saved in the meantime.
  function closeCustomize() {
    clearTimeout(customizeSaveTimer);
    const draft = customizeDraft;
    customizeDraft = null;
    $('#customizeOverlay').classList.add('hidden');
    if (draft && JSON.stringify(draft) !== customizeSavedJson) {
      persistSystems(draft).then(ok => { if (!ok) toast('تعذّر حفظ آخر تعديلات التخصيص — افتح "تخصيص" وأعدها'); });
    }
  }
  let customizeSaveTimer = null;
  let customizeSavedJson = ''; // what the server has, as far as this panel knows — see closeCustomize()
  function scheduleCustomizeSave() {
    clearTimeout(customizeSaveTimer);
    setSaveStatus('pending');
    customizeSaveTimer = setTimeout(() => saveCustomize(true), 700);
  }
  function setSaveStatus(state) {
    const el2 = $('#customizeSaveStatus');
    if (!el2) return;
    el2.className = 'savestatus' + (state ? ' ' + state : '');
    el2.innerHTML = state === 'pending' ? '<i class="fa-solid fa-circle-notch fa-spin"></i> جارِ التحضير للحفظ...'
      : state === 'saving' ? '<i class="fa-solid fa-circle-notch"></i> جارِ الحفظ...'
      : state === 'saved' ? '<i class="fa-solid fa-check"></i> تم الحفظ'
      : state === 'error' ? '<i class="fa-solid fa-triangle-exclamation"></i> تعذر الحفظ — سيُعاد المحاولة'
      : '';
  }
  // Downscale+compress an uploaded photo to a small square JPEG data URL (fits on a white
  // background, contain-style) so a system's custom header icon doesn't bloat systems.json —
  // a phone photo can be several MB; this keeps each icon to a few KB regardless of source size.
  function resizeImageToDataUrl(file, size) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error || new Error('read failed'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('bad image'));
        img.onload = () => {
          const canvas = document.createElement('canvas');
          canvas.width = size; canvas.height = size;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, size, size);
          const scale = Math.min(size / img.width, size / img.height, 1);
          const w = img.width * scale, h = img.height * scale;
          ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.85));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }
  function addGroup() {
    if (!customizeDraft) return;
    const label = (prompt('اسم المجموعة الجديدة:') || '').trim();
    if (!label) return;
    const id = 'grp_' + Date.now().toString(36);
    customizeDraft.groups = customizeDraft.groups || [];
    customizeDraft.groups.push({ id, label_ar: label, systems: [] });
    renderCustomizeBody();
    scheduleCustomizeSave();
  }
  function addSystem(group) {
    const label = (prompt('اسم البند الجديد (مثال: Smart Lock):') || '').trim();
    if (!label) return;
    const id = 'sys_' + Date.now().toString(36);
    group.systems = group.systems || [];
    group.systems.push({ id, label_ar: label, icon: '', codes: [] });
    renderCustomizeBody();
    scheduleCustomizeSave();
  }
  function renameGroup(group) {
    const label = (prompt('اسم المجموعة:', group.label_ar || '') || '').trim();
    if (!label || label === group.label_ar) return;
    group.label_ar = label;
    renderCustomizeBody();
    scheduleCustomizeSave();
  }
  function renameSystem(system) {
    const label = (prompt('اسم البند:', system.label_ar || '') || '').trim();
    if (!label || label === system.label_ar) return;
    system.label_ar = label;
    renderCustomizeBody();
    scheduleCustomizeSave();
  }
  function deleteGroup(group) {
    if (!customizeDraft) return;
    const n = (group.systems || []).length;
    const warn = n ? ` وكل بنودها الـ${n}` : '';
    if (!confirm(`حذف مجموعة "${group.label_ar || group.id}"${warn}؟ لا يمكن التراجع.`)) return;
    customizeDraft.groups = (customizeDraft.groups || []).filter(g => g.id !== group.id);
    renderCustomizeBody();
    scheduleCustomizeSave();
  }
  function deleteSystem(group, system) {
    if (!confirm(`حذف بند "${system.label_ar || system.id}"؟ لا يمكن التراجع.`)) return;
    group.systems = (group.systems || []).filter(s => s.id !== system.id);
    renderCustomizeBody();
    scheduleCustomizeSave();
  }

  function renderCustomizeBody() {
    const body = $('#customizeBody');
    body.innerHTML = '';
    const groups = (customizeDraft && customizeDraft.groups) || [];
    if (!groups.length) {
      body.appendChild(el('div', 'sysempty', 'لا توجد مجموعات بعد — اضغط "إضافة مجموعة جديدة" أعلاه'));
      return;
    }
    groups.forEach(g => {
      const gWrap = el('div', 'cz-group');
      const titleRow = el('div', 'cz-group-title');
      const iconBtn = document.createElement('button');
      iconBtn.type = 'button';
      iconBtn.className = 'group-icon-btn';
      iconBtn.title = 'اختر رمز المجموعة';
      iconBtn.innerHTML = groupIconSvg(groupIconKey(g), 26);
      iconBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleIconTypePicker(iconBtn, groupIconKey(g), (key) => {
          g.icon = key;
          renderCustomizeBody();
          scheduleCustomizeSave();
        }, titleRow);
      });
      titleRow.appendChild(iconBtn);
      titleRow.appendChild(el('span', 'label', escapeHtml(g.label_ar || g.id)));
      const renameGroupBtn = el('button', 'btn-sm ghost');
      renameGroupBtn.title = 'إعادة تسمية المجموعة';
      renameGroupBtn.innerHTML = '<i class="fa-solid fa-pen"></i>';
      renameGroupBtn.addEventListener('click', () => renameGroup(g));
      titleRow.appendChild(renameGroupBtn);
      const addSysBtn = el('button', 'btn-sm');
      addSysBtn.innerHTML = '<i class="fa-solid fa-plus"></i> بند جديد';
      addSysBtn.addEventListener('click', () => addSystem(g));
      titleRow.appendChild(addSysBtn);
      const delGroupBtn = el('button', 'btn-sm danger');
      delGroupBtn.title = 'حذف المجموعة';
      delGroupBtn.innerHTML = '<i class="fa-solid fa-trash"></i>';
      delGroupBtn.addEventListener('click', () => deleteGroup(g));
      titleRow.appendChild(delGroupBtn);
      gWrap.appendChild(titleRow);
      if (!(g.systems || []).length) {
        gWrap.appendChild(el('div', 'sysempty', 'لا توجد بنود بعد في هذه المجموعة'));
      }
      (g.systems || []).forEach(s => {
        const card = el('div', 'cz-card');
        card.innerHTML = `
          <div class="cz-card-head">
            <div class="cz-icon-wrap">
              ${s.icon ? `<img src="${s.icon}" class="cz-sys-icon" onerror="this.outerHTML='<div class=&quot;noimg cz-sys-icon&quot;><i class=&quot;fa-solid fa-image&quot;></i></div>'">` : `<div class="noimg cz-sys-icon"><i class="fa-solid fa-image"></i></div>`}
              <button class="icon-upload-btn" title="رفع صورة للبند"><i class="fa-solid fa-camera"></i></button>
              <input type="file" accept="image/*" class="icon-file-input" hidden>
            </div>
            <div class="sys-marker-wrap">
              <button class="sys-marker-btn" title="رمز هذا البند على المخطط — نفس الرمز يُرسم تلقائيًا لأي منتج منه">${systemIconSvg(systemIconKey(s), 24)}</button>
            </div>
            <div class="name">${escapeHtml(s.label_ar || s.id)}</div>
            <button class="btn-sm ghost rename-sys" title="إعادة تسمية البند"><i class="fa-solid fa-pen"></i></button>
            <button class="btn-sm danger del-sys" title="حذف البند"><i class="fa-solid fa-trash"></i></button>
          </div>
          <div class="cz-chips"></div>
          <div class="cz-addwrap">
            <input placeholder="ابحث لإضافة منتج (اسم، كود، سعر أو وصف)…">
            <div class="cz-results hidden"></div>
          </div>`;
        const sysMarkerBtn = card.querySelector('.sys-marker-btn');
        sysMarkerBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          toggleIconTypePicker(sysMarkerBtn, systemIconKey(s), (key) => {
            s.markerType = key;
            renderCustomizeBody();
            scheduleCustomizeSave();
          }, card.querySelector('.sys-marker-wrap'), SYSTEM_ICON_OPTIONS, systemIconSvg, systemsUsingIconKeys(s.id));
        });
        card.querySelector('.rename-sys').addEventListener('click', () => renameSystem(s));
        card.querySelector('.del-sys').addEventListener('click', () => deleteSystem(g, s));
        const iconFileInput = card.querySelector('.icon-file-input');
        card.querySelector('.icon-upload-btn').addEventListener('click', () => iconFileInput.click());
        iconFileInput.addEventListener('change', async () => {
          const file = iconFileInput.files && iconFileInput.files[0];
          iconFileInput.value = '';
          if (!file) return;
          if (!file.type.startsWith('image/')) { toast('اختر ملف صورة'); return; }
          try {
            s.icon = await resizeImageToDataUrl(file, 160);
            renderCustomizeBody();
            scheduleCustomizeSave();
          } catch (e) {
            toast('تعذرت معالجة الصورة');
          }
        });
        const chipsWrap = card.querySelector('.cz-chips');
        const renderChips = () => {
          chipsWrap.innerHTML = '';
          if (!s.codes.length) {
            chipsWrap.appendChild(el('div', 'sysempty', 'لا توجد منتجات محددة بعد'));
            return;
          }
          s.codes.forEach(code => {
            const c = catalogByCode[code];
            const tile = el('div', 'cz-tile');
            tile.innerHTML = `${imgTag(c ? c.image : null, 'cz-tile-img')}
              <div class="tname">${escapeHtml(c ? c.name : code)}</div>
              <button class="tile-remove" title="إزالة"><i class="fa-solid fa-xmark"></i></button>`;
            tile.querySelector('.tile-remove').addEventListener('click', () => {
              s.codes = s.codes.filter(x => x !== code);
              renderChips();
              scheduleCustomizeSave();
            });
            chipsWrap.appendChild(tile);
          });
        };
        renderChips();
        const input = card.querySelector('.cz-addwrap input');
        const results = card.querySelector('.cz-results');
        input.addEventListener('input', () => {
          const q = input.value.trim();
          if (!q) { results.classList.add('hidden'); results.innerHTML = ''; return; }
          const matches = catalog.filter(c =>
            !s.codes.includes(c.code) && catalogItemMatches(c, q)
          ).slice(0, 30);
          results.innerHTML = '';
          if (!matches.length) {
            results.innerHTML = '<div class="cz-result-item">لا نتائج</div>';
          } else {
            matches.forEach(c => {
              const item = el('div', 'cz-result-item');
              item.innerHTML = `${imgTag(c.image)}
                <div class="cz-result-meta">
                  <div class="cz-result-name">${escapeHtml(c.name)}</div>
                  <div class="cz-result-code">${escapeHtml(c.code)}</div>
                </div>
                <div class="cz-result-price">${money(c.price)}</div>`;
              item.addEventListener('click', () => {
                s.codes.push(c.code);
                input.value = '';
                results.classList.add('hidden'); results.innerHTML = '';
                renderChips();
                scheduleCustomizeSave();
              });
              results.appendChild(item);
            });
          }
          results.classList.remove('hidden');
        });
        input.addEventListener('blur', () => setTimeout(() => results.classList.add('hidden'), 150));
        gWrap.appendChild(card);
      });
      body.appendChild(gWrap);
    });
  }

  // Sends one snapshot of the systems config to the server and, on success, makes it the live
  // config. Works on the snapshot it is given, so it is safe to finish after the panel has closed.
  async function persistSystems(draft) {
    const json = JSON.stringify(draft);
    try {
      const res = await fetch('save_systems.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: json,
      });
      if (!res.ok) throw new Error('bad status');
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'unknown error');
      systemsData = JSON.parse(json);
      customizeSavedJson = json;
      rebuildCodeToMarkerTypeMap();
      renderSidebar();
      renderMarkers(); // a changed marker-type for a system should repaint already-placed devices right away
      return true;
    } catch (e) {
      return false;
    }
  }
  async function saveCustomize(silent) {
    const draft = customizeDraft;
    if (!draft) return;
    setSaveStatus('saving');
    const ok = await persistSystems(draft);
    if (customizeDraft === draft) setSaveStatus(ok ? 'saved' : 'error'); // panel still open on this draft
    if (!silent) toast(ok ? 'تم حفظ التحديث' : 'تعذر حفظ التحديث — تأكد من رفع save_systems.php على السيرفر');
  }

  function armDevice(code) {
    if (READONLY) { readonlyNotice(); return; }
    armedCode = code;
    replaceTargetPlacement = null;
    renderSidebar();
    const c = catalogByCode[code];
    $('#armedLabel').textContent = `Click on the plan to place: ${c ? c.name : code}`;
    $('#armedBanner').classList.remove('hidden');
    $('#viewport').classList.add('armed');
  }
  function disarm() {
    armedCode = null;
    $('#armedBanner').classList.add('hidden');
    $('#viewport').classList.remove('armed');
    renderSidebar();
  }

  // ---------- floors ----------
  function currentFloor() { return floors.find(f => f.id === currentFloorId); }

  // A floor is one PDF page, optionally turned (floor.rotation: 0/90/180/270, added to the page's
  // own rotation) and optionally cut down to one part of it (floor.crop: {x,y,w,h} as fractions of
  // the TURNED page — used when one sheet holds several floors side by side). Everything that
  // draws a floor goes through these two helpers, so the screen, the page picker and prints agree.
  // Placements and zones are stored as fractions of the floor as shown (turned + cropped).
  function floorGeometry(page, floor, scale) {
    const rotation = (((page.rotate || 0) + ((floor && floor.rotation) || 0)) % 360 + 360) % 360;
    const full = page.getViewport({ scale, rotation });
    const c = (floor && floor.crop) || { x: 0, y: 0, w: 1, h: 1 };
    const vp = page.getViewport({ scale, rotation, offsetX: -c.x * full.width, offsetY: -c.y * full.height });
    return { vp, width: c.w * full.width, height: c.h * full.height };
  }
  async function renderFloorPage(page, floor, scale, canvas) {
    const g = floorGeometry(page, floor, scale);
    canvas.width = Math.max(1, Math.round(g.width));
    canvas.height = Math.max(1, Math.round(g.height));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: g.vp }).promise;
    return g;
  }
  // Turns a floor a quarter-turn clockwise, carrying its devices, zones and crop with it.
  function rotateFloorClockwise(floor) {
    floor.rotation = (((floor.rotation || 0) + 90) % 360);
    const turn = (pt) => ({ x: 1 - pt.y, y: pt.x });
    (floor.placements || []).forEach(p => { const t = turn(p); p.x = t.x; p.y = t.y; });
    (floor.zones || []).forEach(z => { z.shapes = (z.shapes || []).map(ring => ring.map(turn)); });
    if (floor.crop) {
      const c = floor.crop;
      floor.crop = { x: 1 - (c.y + c.h), y: c.x, w: c.h, h: c.w };
    }
  }

  // ---------- undo/redo ----------
  function snapshotFloors() {
    return JSON.stringify(floors.map(f => ({ id: f.id, name: f.name, srcId: f.srcId, pageNum: f.pageNum, rotation: f.rotation || 0, crop: f.crop || null, placements: f.placements, zones: f.zones || [] })));
  }
  // Call BEFORE mutating placements/zones. Pass a snapshot taken earlier (e.g. at drag-start) when
  // the edit spans a whole drag gesture; otherwise it snapshots the current (pre-edit) state itself.
  function pushHistory(snap) {
    undoStack.push(snap != null ? snap : snapshotFloors());
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
    redoStack = [];
  }
  function restoreFloorsSnapshot(json) {
    const prevFloor = currentFloor();
    const prevSrcId = prevFloor ? prevFloor.srcId : null;
    const prevPageNum = prevFloor ? prevFloor.pageNum : null;
    const prevGeom = prevFloor ? JSON.stringify([prevFloor.rotation || 0, prevFloor.crop || null]) : null;
    closePopup();
    disarmZone();
    selectedZoneIds = new Set();
    zoneVertexEdit = null;
    floors = JSON.parse(json);
    if (!floors.find(f => f.id === currentFloorId)) currentFloorId = floors.length ? floors[0].id : null;
    const floor = currentFloor();
    if (floor && (floor.srcId !== prevSrcId || floor.pageNum !== prevPageNum ||
        JSON.stringify([floor.rotation || 0, floor.crop || null]) !== prevGeom)) {
      switchFloor(currentFloorId);
    } else {
      renderFloorTabs();
      renderZones();
      renderMarkers();
      renderFloorStats();
    }
    updateSidebarTabs();
    renderZonesPanel();
    refreshLegendIfOpen();
    scheduleDraftSave();
  }
  function undo() {
    if (!undoStack.length) { toast('لا يوجد ما يمكن التراجع عنه'); return; }
    const current = snapshotFloors();
    const prev = undoStack.pop();
    redoStack.push(current);
    if (redoStack.length > MAX_HISTORY) redoStack.shift();
    restoreFloorsSnapshot(prev);
  }
  function redo() {
    if (!redoStack.length) { toast('لا يوجد ما يمكن الإعادة إليه'); return; }
    const current = snapshotFloors();
    const next = redoStack.pop();
    undoStack.push(current);
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
    restoreFloorsSnapshot(next);
  }

  async function bytesToPdfDoc(srcId) {
    const src = sources[srcId];
    if (!src.pdfDoc) {
      src.pdfDoc = await pdfjsLib.getDocument({ data: src.bytes.slice(0) }).promise;
    }
    return src.pdfDoc;
  }

  // ---------- PDF page picker (choose which pages of an uploaded PDF become floors) ----------
  // Shown instead of importing every page automatically. Nothing is added to `floors` (or saved)
  // until the user confirms; a `sources` entry is registered per file up front (so bytesToPdfDoc
  // can parse it once and reuse the cached pdfjs doc for every thumbnail), but is torn back out on
  // cancel or for any file that ends up with zero pages picked.
  let pdfPickerItems = null; // [{srcId, baseName, numPages, selected: Set<pageNum>}]
  async function openPdfPicker(fileList) {
    if (READONLY) { readonlyNotice(); return; }
    const files = Array.from(fileList);
    if (!files.length) return;
    $('#pdfPickerOverlay').classList.remove('hidden');
    $('#pdfPickerBody').innerHTML = '<div class="pdfpicker-loading">جارِ تحميل معاينة الصفحات…</div>';
    const items = [];
    for (const file of files) {
      const buf = new Uint8Array(await file.arrayBuffer());
      const srcId = 's' + (++srcCounter);
      sources[srcId] = { bytes: buf, pdfDoc: null };
      let doc;
      try { doc = await bytesToPdfDoc(srcId); }
      catch (e) { toast(`تعذّرت قراءة الملف "${file.name}" كـ PDF`); delete sources[srcId]; continue; }
      const baseName = file.name.replace(/\.pdf$/i, '');
      items.push({ srcId, baseName, numPages: doc.numPages, selected: new Set(Array.from({ length: doc.numPages }, (_, i) => i + 1)),
        rot: {},    // pageNum -> extra quarter-turns in degrees (0/90/180/270)
        parts: {}   // pageNum -> [{x,y,w,h,name}] when one sheet is split into several floors
      });
    }
    pdfPickerItems = items;
    if (!items.length) { closePdfPicker(); return; }
    await renderPdfPickerBody();
  }
  async function renderPdfPickerBody() {
    const body = $('#pdfPickerBody');
    body.innerHTML = '';
    for (const item of pdfPickerItems) {
      const sec = el('div', 'pdfpicker-file');
      sec.innerHTML = `<div class="fname">${escapeHtml(item.baseName)} (${item.numPages} ${item.numPages === 1 ? 'صفحة' : 'صفحات'})</div>`;
      const grid = el('div', 'pdfpicker-grid');
      sec.appendChild(grid);
      body.appendChild(sec);
      const doc = await bytesToPdfDoc(item.srcId);
      for (let p = 1; p <= item.numPages; p++) {
        const cell = el('div', 'pdfpicker-page' + (item.selected.has(p) ? ' checked' : ''),
          `<div class="pcheck"><i class="fa-solid fa-check"></i></div>
           <div class="ptools">
             <button type="button" class="ptool prot" title="تدوير 90°"><i class="fa-solid fa-rotate-right"></i></button>
             <button type="button" class="ptool psplit" title="تقسيم الصفحة إلى أكثر من طابق"><i class="fa-solid fa-scissors"></i></button>
           </div>
           <div class="pthumb"><canvas></canvas><div class="pparts"></div></div>
           <div class="pname">صفحة ${p}</div>`);
        grid.appendChild(cell);
        cell.addEventListener('click', (e) => {
          if (e.target.closest('.ptool')) return;
          if (item.selected.has(p)) item.selected.delete(p); else item.selected.add(p);
          cell.classList.toggle('checked');
        });
        cell.querySelector('.prot').addEventListener('click', () => {
          item.rot[p] = ((item.rot[p] || 0) + 90) % 360;
          // a split drawn on the old orientation no longer lines up — turn its boxes too
          if (item.parts[p]) item.parts[p] = item.parts[p].map(c => ({ name: c.name, x: 1 - (c.y + c.h), y: c.x, w: c.h, h: c.w }));
          drawPickerThumb(item, p, cell);
        });
        cell.querySelector('.psplit').addEventListener('click', () => openSplitEditor(item, p, cell));
        drawPickerThumb(item, p, cell);
      }
    }
  }
  // Thumbnail of one page in the picker, turned as chosen, with the split boxes drawn over it.
  async function drawPickerThumb(item, p, cell) {
    try {
      const doc = await bytesToPdfDoc(item.srcId);
      const page = await doc.getPage(p);
      const pseudo = { rotation: item.rot[p] || 0 };
      const g1 = floorGeometry(page, pseudo, 1);
      await renderFloorPage(page, pseudo, 220 / g1.width, cell.querySelector('canvas'));
    } catch (e) { /* unreadable page: leave the blank thumbnail */ }
    const parts = item.parts[p] || [];
    const box = cell.querySelector('.pparts');
    box.innerHTML = parts.map((c, i) => `<div class="ppart" style="left:${c.x * 100}%;top:${c.y * 100}%;width:${c.w * 100}%;height:${c.h * 100}%"><span>${i + 1}</span></div>`).join('');
    cell.querySelector('.pname').textContent = parts.length ? `صفحة ${p} — ${parts.length} طوابق` : `صفحة ${p}`;
    cell.classList.toggle('split', parts.length > 0);
  }

  // ---------- split one sheet into several floors ----------
  // Shows the page large; the user drags a box around each floor drawn on it and names it. Each
  // box becomes its own floor (cropped from the original PDF, so it stays sharp when zoomed).
  let splitState = null; // {item, p, cell, parts:[{x,y,w,h,name}], drag}
  async function openSplitEditor(item, p, cell) {
    splitState = { item, p, cell, parts: (item.parts[p] || []).map(c => ({ ...c })), drag: null };
    $('#splitOverlay').classList.remove('hidden');
    $('#splitTitle').textContent = `تقسيم ${item.baseName} — صفحة ${p}`;
    const canvas = $('#splitCanvas');
    const doc = await bytesToPdfDoc(item.srcId);
    const page = await doc.getPage(p);
    const pseudo = { rotation: item.rot[p] || 0 };
    const g1 = floorGeometry(page, pseudo, 1);
    const wrap = $('#splitStageWrap');
    const maxW = Math.max(300, wrap.clientWidth - 4), maxH = Math.max(300, window.innerHeight * 0.62);
    const fit = Math.min(maxW / g1.width, maxH / g1.height);
    await renderFloorPage(page, pseudo, fit * (window.devicePixelRatio || 1) * 1.5, canvas);
    canvas.style.width = Math.round(g1.width * fit) + 'px';
    canvas.style.height = Math.round(g1.height * fit) + 'px';
    renderSplitParts();
  }
  function renderSplitParts() {
    if (!splitState) return;
    const layer = $('#splitBoxes');
    layer.innerHTML = splitState.parts.map((c, i) =>
      `<div class="sbox" style="left:${c.x * 100}%;top:${c.y * 100}%;width:${c.w * 100}%;height:${c.h * 100}%"><span>${i + 1}</span></div>`).join('') +
      (splitState.drag && splitState.drag.cur ? (() => { const c = splitState.drag.cur; return `<div class="sbox drawing" style="left:${c.x * 100}%;top:${c.y * 100}%;width:${c.w * 100}%;height:${c.h * 100}%"></div>`; })() : '');
    const list = $('#splitList');
    if (!splitState.parts.length) {
      list.innerHTML = '<div class="split-empty">اسحب بالماوس على المخطط لتحديد كل طابق</div>';
      return;
    }
    list.innerHTML = '';
    splitState.parts.forEach((c, i) => {
      const row = el('div', 'split-row', `<span class="snum">${i + 1}</span><input type="text" placeholder="اسم الطابق (مثال: Ground Floor)" value="${escapeHtml(c.name || '')}"><button type="button" title="حذف"><i class="fa-solid fa-trash"></i></button>`);
      row.querySelector('input').addEventListener('input', (e) => { c.name = e.target.value; });
      row.querySelector('button').addEventListener('click', () => { splitState.parts.splice(i, 1); renderSplitParts(); });
      list.appendChild(row);
    });
  }
  function splitPointFromEvent(e) {
    const r = $('#splitCanvas').getBoundingClientRect();
    return { x: Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1), y: Math.min(Math.max((e.clientY - r.top) / r.height, 0), 1) };
  }
  function initSplitEditor() {
    const stage = $('#splitStage');
    stage.addEventListener('mousedown', (e) => {
      if (!splitState || e.button !== 0) return;
      e.preventDefault();
      splitState.drag = { start: splitPointFromEvent(e), cur: null };
    });
    window.addEventListener('mousemove', (e) => {
      if (!splitState || !splitState.drag) return;
      const a = splitState.drag.start, b = splitPointFromEvent(e);
      splitState.drag.cur = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
      renderSplitParts();
    });
    window.addEventListener('mouseup', () => {
      if (!splitState || !splitState.drag) return;
      const c = splitState.drag.cur;
      splitState.drag = null;
      if (c && c.w > 0.02 && c.h > 0.02) {
        splitState.parts.push({ ...c, name: '' });
        renderSplitParts();
        const inputs = $('#splitList').querySelectorAll('input');
        if (inputs.length) inputs[inputs.length - 1].focus();
      } else renderSplitParts();
    });
    const close = () => { splitState = null; $('#splitOverlay').classList.add('hidden'); };
    $('#splitCancel').addEventListener('click', close);
    $('#closeSplit').addEventListener('click', close);
    $('#splitClear').addEventListener('click', () => { if (splitState) { splitState.parts = []; renderSplitParts(); } });
    $('#splitSave').addEventListener('click', () => {
      if (!splitState) return;
      const { item, p, cell, parts } = splitState;
      if (parts.length) item.parts[p] = parts; else delete item.parts[p];
      if (parts.length && !item.selected.has(p)) { item.selected.add(p); cell.classList.add('checked'); }
      close();
      drawPickerThumb(item, p, cell);
    });
  }
  function closePdfPicker() {
    if (pdfPickerItems) pdfPickerItems.forEach(item => { delete sources[item.srcId]; }); // nothing was confirmed — discard
    pdfPickerItems = null;
    $('#pdfPickerOverlay').classList.add('hidden');
    $('#pdfPickerBody').innerHTML = '';
  }
  function confirmPdfPicker() {
    if (!pdfPickerItems) return;
    let added = 0;
    pdfPickerItems.forEach(item => {
      const pages = Array.from(item.selected).sort((a, b) => a - b);
      pages.forEach(p => {
        const name = item.numPages > 1 ? `${item.baseName} — Page ${p}` : item.baseName;
        const rotation = item.rot[p] || 0;
        const parts = item.parts[p] || [];
        if (parts.length) {
          // one sheet, several floors: each box is its own floor, cropped from the page
          parts.forEach((c, i) => {
            floors.push({ id: 'f' + (++floorCounter), name: (c.name || '').trim() || `${name} — ${i + 1}`, srcId: item.srcId, pageNum: p,
              rotation, crop: { x: c.x, y: c.y, w: c.w, h: c.h }, placements: [], zones: [] });
            added++;
          });
        } else {
          floors.push({ id: 'f' + (++floorCounter), name, srcId: item.srcId, pageNum: p, rotation, crop: null, placements: [], zones: [] });
          added++;
        }
      });
      if (!pages.length) delete sources[item.srcId]; // none of this file's pages were picked
    });
    pdfPickerItems = null;
    $('#pdfPickerOverlay').classList.add('hidden');
    $('#pdfPickerBody').innerHTML = '';
    if (!added) return;
    renderFloorTabs();
    if (!currentFloorId && floors.length) switchFloor(floors[0].id);
    $('#emptyState').classList.add('hidden');
    $('#viewport').classList.remove('hidden');
    $('#zoomCtrl').classList.remove('hidden');
    scheduleDraftSave();
  }

  // Floor tabs. A click anywhere on a tab opens that floor. The name is NOT editable by a plain
  // click (that used to swallow the click meant for switching floors): rename by double-clicking
  // the name or with the small pencil. Tabs can be dragged left/right to change the floors'
  // order — the order is the project's, so it carries into the legend, the proposal and prints.
  let floorDragId = null;
  function startRenameFloorTab(tab, f) {
    if (READONLY) return;
    const name = tab.querySelector('.tabname');
    if (name.isContentEditable) return;
    tab.draggable = false;
    name.contentEditable = 'true';
    name.focus();
    const range = document.createRange(); range.selectNodeContents(name);
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
    const finish = (save) => {
      name.removeEventListener('blur', onBlur);
      name.removeEventListener('keydown', onKey);
      name.contentEditable = 'false';
      tab.draggable = true;
      const v = name.textContent.trim();
      if (save && v && v !== f.name) { f.name = v; scheduleDraftSave(); refreshLegendIfOpen(); }
      name.textContent = f.name;
    };
    const onBlur = () => finish(true);
    const onKey = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); name.blur(); }
      else if (e.key === 'Escape') { e.preventDefault(); name.textContent = f.name; name.blur(); }
      e.stopPropagation();
    };
    name.addEventListener('blur', onBlur);
    name.addEventListener('keydown', onKey);
  }
  function renderFloorTabs() {
    const bar = $('#floorbar');
    bar.querySelectorAll('.floortab').forEach(e => e.remove());
    const addBtn = $('#addFloorTab');
    floors.forEach(f => {
      const tab = el('div', 'floortab' + (f.id === currentFloorId ? ' active' : ''));
      tab.draggable = !READONLY;
      tab.dataset.floorId = f.id;
      tab.title = READONLY ? 'اضغط للفتح' : 'اضغط للفتح · اضغط مرتين على الاسم لتعديله · اسحب لتغيير الترتيب';
      tab.innerHTML = `<span class="tabname" spellcheck="false">${escapeHtml(f.name)}</span>` +
        `<span class="renameTab" title="تعديل الاسم"><i class="fa-solid fa-pen"></i></span>` +
        `<span class="closeTab" title="حذف الطابق"><i class="fa-solid fa-xmark"></i></span>`;
      tab.querySelector('.tabname').addEventListener('dblclick', (e) => { e.stopPropagation(); startRenameFloorTab(tab, f); });
      tab.querySelector('.tabname').addEventListener('click', (e) => { if (e.currentTarget.isContentEditable) e.stopPropagation(); });
      tab.querySelector('.renameTab').addEventListener('click', (e) => { e.stopPropagation(); startRenameFloorTab(tab, f); });
      tab.querySelector('.closeTab').addEventListener('click', (e) => {
        e.stopPropagation();
        if (!confirm(`Remove floor "${f.name}" and all its placed devices?`)) return;
        floors = floors.filter(x => x.id !== f.id);
        if (currentFloorId === f.id) {
          currentFloorId = null;
          if (floors.length) switchFloor(floors[0].id);
          else { $('#viewport').classList.add('hidden'); $('#zoomCtrl').classList.add('hidden'); $('#emptyState').classList.remove('hidden'); }
        }
        renderFloorTabs();
        scheduleDraftSave();
      });
      tab.addEventListener('click', () => { if (f.id !== currentFloorId) switchFloor(f.id); });

      // ---- drag to reorder ----
      tab.addEventListener('dragstart', (e) => {
        floorDragId = f.id;
        tab.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/plain', f.id); } catch (_) {}
      });
      tab.addEventListener('dragend', () => {
        floorDragId = null;
        bar.querySelectorAll('.floortab').forEach(t => t.classList.remove('dragging', 'drop-before', 'drop-after'));
      });
      tab.addEventListener('dragover', (e) => {
        if (!floorDragId || floorDragId === f.id) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const r = tab.getBoundingClientRect();
        const after = e.clientX > r.left + r.width / 2;
        bar.querySelectorAll('.floortab').forEach(t => { if (t !== tab) t.classList.remove('drop-before', 'drop-after'); });
        tab.classList.toggle('drop-after', after);
        tab.classList.toggle('drop-before', !after);
      });
      tab.addEventListener('dragleave', () => tab.classList.remove('drop-before', 'drop-after'));
      tab.addEventListener('drop', (e) => {
        if (!floorDragId || floorDragId === f.id) return;
        e.preventDefault();
        const r = tab.getBoundingClientRect();
        const after = e.clientX > r.left + r.width / 2;
        const moving = floors.find(x => x.id === floorDragId);
        if (!moving) return;
        const rest = floors.filter(x => x.id !== floorDragId);
        let idx = rest.findIndex(x => x.id === f.id);
        if (after) idx += 1;
        rest.splice(idx, 0, moving);
        floors = rest;
        floorDragId = null;
        renderFloorTabs();
        refreshLegendIfOpen();
        scheduleDraftSave();
      });
      bar.insertBefore(tab, addBtn);
    });
  }

  async function switchFloor(id) {
    currentFloorId = id;
    renderFloorTabs();
    disarmZone(); // in-progress shape draft & keyboard-armed name don't carry across a floor switch
    selectedZoneIds = new Set();
    zoneVertexEdit = null;
    const floor = currentFloor();
    if (!floor) return;
    const doc = await bytesToPdfDoc(floor.srcId);
    const page = await doc.getPage(floor.pageNum);
    const g1 = floorGeometry(page, floor, 1);
    pageNaturalW = g1.width; pageNaturalH = g1.height;

    // crisp raster; a cropped part of a sheet is drawn finer so it stays sharp when zoomed in
    const renderScale = Math.min(6, Math.max(2, 2 / Math.max(floor.crop ? Math.max(floor.crop.w, floor.crop.h) : 1, 0.34)));
    const canvas = $('#planCanvas');
    await renderFloorPage(page, floor, renderScale, canvas);
    canvas.style.width = pageNaturalW + 'px';
    canvas.style.height = pageNaturalH + 'px';

    const svg = $('#markerSvg');
    svg.setAttribute('viewBox', `0 0 ${pageNaturalW} ${pageNaturalH}`);
    svg.setAttribute('width', pageNaturalW);
    svg.setAttribute('height', pageNaturalH);
    const zsvg = $('#zonesSvg');
    zsvg.setAttribute('viewBox', `0 0 ${pageNaturalW} ${pageNaturalH}`);
    zsvg.setAttribute('width', pageNaturalW);
    zsvg.setAttribute('height', pageNaturalH);

    fitToContainer();
    renderZones();
    renderMarkers();
    renderFloorStats();
  }

  function fitToContainer() {
    const stage = $('#stage');
    const pad = 48;
    const availW = stage.clientWidth - pad, availH = stage.clientHeight - pad;
    const fit = Math.min(availW / pageNaturalW, availH / pageNaturalH, 2);
    zoom = Math.max(fit, 0.05);
    panX = (stage.clientWidth - pageNaturalW * zoom) / 2;
    panY = (stage.clientHeight - pageNaturalH * zoom) / 2;
    applyTransform();
    updateMarkerScale();
  }
  // Markers live inside #canvasWrap, which gets CSS-scaled by `zoom` along with the whole plan —
  // so without this, a marker's apparent size would change with both the zoom level AND this
  // PDF's own native point scale (some plans are a few hundred points wide, others tens of
  // thousands), which is what made icons look right on one plan and way too big/small on another.
  // Counter-scaling by 1/zoom here cancels that out, so every marker is always MARKER_TARGET_PX
  // CSS pixels across, on any PDF, at any zoom level — call this whenever `zoom` changes.
  function updateMarkerScale() {
    markerScale = (MARKER_TARGET_PX / MARKER_BASE_DIAM) / zoom;
    document.querySelectorAll('#markerSvg .marker').forEach(g => {
      const nx = parseFloat(g.dataset.nx), ny = parseFloat(g.dataset.ny);
      if (Number.isFinite(nx) && Number.isFinite(ny)) {
        g.setAttribute('transform', `translate(${nx * pageNaturalW},${ny * pageNaturalH}) scale(${markerScale})`);
      }
    });
  }
  let markerScaleRaf = null;
  function scheduleMarkerScaleUpdate() {
    // mouse-wheel zoom fires many events per second; coalesce into one update per frame
    if (markerScaleRaf) return;
    markerScaleRaf = requestAnimationFrame(() => { markerScaleRaf = null; updateMarkerScale(); });
  }
  function applyTransform() {
    $('#canvasWrap').style.transform = `translate(${panX}px,${panY}px) scale(${zoom})`;
  }
  // screen (clientX/Y) -> normalized (0-1) page coordinates, shared by device placement and zone drawing
  function pageCoordsFromEvent(e) {
    const wrapRect = $('#canvasWrap').getBoundingClientRect();
    const localX = (e.clientX - wrapRect.left) / zoom;
    const localY = (e.clientY - wrapRect.top) / zoom;
    const inBounds = pageNaturalW > 0 && pageNaturalH > 0 && localX >= 0 && localY >= 0 && localX <= pageNaturalW && localY <= pageNaturalH;
    return { x: pageNaturalW ? localX / pageNaturalW : 0, y: pageNaturalH ? localY / pageNaturalH : 0, inBounds };
  }

  // ---------- markers ----------
  function renderMarkers() {
    const floor = currentFloor();
    const svg = $('#markerSvg');
    svg.innerHTML = '';
    if (!floor) return;
    floor.placements.forEach(p => {
      const cat = catalogByCode[p.code];
      const type = markerTypeForCode(p.code, cat ? cat.name : '');
      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.setAttribute('class', 'marker');
      g.dataset.nx = p.x; g.dataset.ny = p.y; g.dataset.pid = p.id;
      g.setAttribute('transform', `translate(${p.x * pageNaturalW},${p.y * pageNaturalH}) scale(${markerScale})`);
      let inner = markerGroup(type.key, type.color);
      if (p.qty > 1) {
        inner += `<circle class="qtybadge" cx="10" cy="-10" r="8" stroke="${type.color}" stroke-width="1.5"/><text class="qtytext" x="10" y="-10">${p.qty}</text>`;
      }
      g.innerHTML = inner;
      let hoverTimer = null;
      g.addEventListener('mouseenter', (e) => {
        clearTimeout(hoverTimer);
        hoverTimer = setTimeout(() => showMarkerTooltip(p, e), 800);
      });
      g.addEventListener('mousemove', (e) => {
        if (!$('#markerTooltip').classList.contains('hidden')) positionTooltip(e);
      });
      g.addEventListener('mouseleave', () => {
        clearTimeout(hoverTimer);
        hideMarkerTooltip();
      });
      g.addEventListener('mousedown', (e) => {
        if (zoneMode) return; // let it fall through to placing the next zone point instead
        e.stopPropagation();
        e.preventDefault();
        clearTimeout(hoverTimer);
        hideMarkerTooltip();
        markerDrag = { floor, placement: p, startX: e.clientX, startY: e.clientY, startPx: p.x, startPy: p.y, moved: false, g, historySnap: snapshotFloors() };
        g.classList.add('dragging');
      });
      svg.appendChild(g);
    });
    refreshLegendIfOpen();
  }
  // The legend card shows a live snapshot of what's placed — whenever a device is added, removed,
  // moved or its quantity changes, renderMarkers() runs right after, so hooking in here keeps the
  // table in sync immediately instead of only updating the next time someone clicks into it.
  function refreshLegendIfOpen() {
    const panel = $('#legendPanel');
    if (panel && !panel.classList.contains('legend-peek-hidden')) { renderLegendTabs(); renderLegendBody(); }
  }

  // ---------- marker hover tooltip (shows device specs without clicking) ----------
  function showMarkerTooltip(p, evt) {
    const c = catalogByCode[p.code] || { name: p.code, code: p.code, price: 0 };
    const accQty = (p.accessories || []).reduce((s, a) => s + a.qty, 0);
    const tip = $('#markerTooltip');
    tip.innerHTML = `<div class="mt-name">${escapeHtml(c.name)}</div>
      <div class="mt-code">${escapeHtml(c.code)}</div>
      <div class="mt-price">${money(c.price)}${p.qty > 1 ? ' × ' + p.qty : ''}</div>
      ${accQty ? `<div class="mt-acc">+${accQty} accessories</div>` : ''}`;
    tip.classList.remove('hidden');
    positionTooltip(evt);
  }
  function positionTooltip(evt) {
    const tip = $('#markerTooltip');
    const pad = 16;
    let x = evt.clientX + pad, y = evt.clientY + pad;
    const maxX = window.innerWidth - tip.offsetWidth - 8;
    const maxY = window.innerHeight - tip.offsetHeight - 8;
    if (x > maxX) x = evt.clientX - tip.offsetWidth - pad;
    if (y > maxY) y = evt.clientY - tip.offsetHeight - pad;
    tip.style.left = Math.max(4, x) + 'px';
    tip.style.top = Math.max(4, y) + 'px';
  }
  function hideMarkerTooltip() { $('#markerTooltip').classList.add('hidden'); }

  // ---------- zones (rooms/spaces) ----------
  function polygonArea(ring) { // shoelace formula; works fine in normalized 0-1 units since we only compare areas, never need real units
    let a = 0;
    for (let i = 0; i < ring.length; i++) {
      const p1 = ring[i], p2 = ring[(i + 1) % ring.length];
      a += p1.x * p2.y - p2.x * p1.y;
    }
    return Math.abs(a) / 2;
  }
  function pointInRing(px, py, ring) { // standard ray-casting point-in-polygon test
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i].x, yi = ring[i].y, xj = ring[j].x, yj = ring[j].y;
      const intersect = ((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }
  function zoneCentroid(ring) {
    let sx = 0, sy = 0;
    ring.forEach(p => { sx += p.x; sy += p.y; });
    return { x: sx / ring.length, y: sy / ring.length };
  }
  function rectCorners(a, b) {
    const x1 = Math.min(a.x, b.x), x2 = Math.max(a.x, b.x);
    const y1 = Math.min(a.y, b.y), y2 = Math.max(a.y, b.y);
    return [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }];
  }

  // ---------- zone shape union (used by mergeSelectedZones) ----------
  // Merging used to just keep every selected shape's own ring, so an overlap or a shared wall
  // between two merged shapes still showed its own border down the middle. These compute the
  // real union outline instead — the shared/overlapping edge disappears, and two shapes that sit
  // flush against each other (no gap) come out as one seamless shape. Exact for axis-aligned
  // rectangles (the common case, from the rect tool); a free-form shape (poly tool) falls back to
  // a fine-grid rasterize + boundary trace, which is an approximation but seamless at normal zoom.
  function ringIsAxisRect(ring) {
    if (!ring || ring.length < 4) return false;
    let pts = ring;
    if (pts.length === 5 && Math.abs(pts[0].x - pts[4].x) < 1e-9 && Math.abs(pts[0].y - pts[4].y) < 1e-9) pts = pts.slice(0, 4);
    if (pts.length !== 4) return false;
    const xs = [...new Set(pts.map(p => Math.round(p.x * 1e6)))];
    const ys = [...new Set(pts.map(p => Math.round(p.y * 1e6)))];
    if (xs.length !== 2 || ys.length !== 2) return false;
    for (let i = 0; i < 4; i++) {
      const a = pts[i], b = pts[(i + 1) % 4];
      if (Math.abs(a.x - b.x) > 1e-9 && Math.abs(a.y - b.y) > 1e-9) return false; // edge not axis-aligned
    }
    return true;
  }
  // Walks the boundary of the "inside" cells of a cols x rows grid (column/row lines at the given
  // x/y coordinates — need not be evenly spaced) and returns the resulting ring(s). A shared edge
  // between two inside cells is never emitted, which is what removes the internal seam.
  function traceGrid(inside, cols, rows, xs, ys) {
    const at = (cx, cy) => (cx < 0 || cy < 0 || cx >= cols || cy >= rows) ? 0 : inside[cy * cols + cx];
    const edges = []; // [[cx0,cy0],[cx1,cy1]] in corner grid-index space, walked clockwise around each inside cell
    for (let cy = 0; cy < rows; cy++) {
      for (let cx = 0; cx < cols; cx++) {
        if (!at(cx, cy)) continue;
        if (!at(cx, cy - 1)) edges.push([[cx, cy], [cx + 1, cy]]);
        if (!at(cx + 1, cy)) edges.push([[cx + 1, cy], [cx + 1, cy + 1]]);
        if (!at(cx, cy + 1)) edges.push([[cx + 1, cy + 1], [cx, cy + 1]]);
        if (!at(cx - 1, cy)) edges.push([[cx, cy + 1], [cx, cy]]);
      }
    }
    if (!edges.length) return [];
    const key = (p) => p[0] + ',' + p[1];
    const startMap = new Map();
    edges.forEach((e, i) => { const k = key(e[0]); if (!startMap.has(k)) startMap.set(k, []); startMap.get(k).push(i); });
    const used = new Array(edges.length).fill(false);
    const loops = [];
    for (let i = 0; i < edges.length; i++) {
      if (used[i]) continue;
      const loop = [];
      let cur = i;
      while (!used[cur]) {
        used[cur] = true;
        loop.push(edges[cur][0]);
        const options = (startMap.get(key(edges[cur][1])) || []).filter(idx => !used[idx]);
        if (!options.length) break;
        cur = options[0];
      }
      if (loop.length >= 3) loops.push(loop);
    }
    return loops.map(loop => simplifyRing(loop.map(([cx, cy]) => ({ x: xs[cx], y: ys[cy] }))));
  }
  function simplifyRing(ring) { // drops points that sit exactly between their neighbors (collinear runs)
    const out = [], n = ring.length;
    for (let i = 0; i < n; i++) {
      const prev = ring[(i - 1 + n) % n], cur = ring[i], next = ring[(i + 1) % n];
      const dx1 = cur.x - prev.x, dy1 = cur.y - prev.y, dx2 = next.x - cur.x, dy2 = next.y - cur.y;
      if (Math.abs(dx1 * dy2 - dy1 * dx2) > 1e-12) out.push(cur);
    }
    return out.length >= 3 ? out : ring;
  }
  function unionRects(rects) { // exact union for axis-aligned rectangles, via their own edge coordinates as the grid
    const xs = [...new Set(rects.flatMap(r => [r.x1, r.x2]))].sort((a, b) => a - b);
    const ys = [...new Set(rects.flatMap(r => [r.y1, r.y2]))].sort((a, b) => a - b);
    const cols = xs.length - 1, rows = ys.length - 1;
    if (cols < 1 || rows < 1) return [];
    const inside = new Uint8Array(cols * rows);
    for (let cy = 0; cy < rows; cy++) {
      const my = (ys[cy] + ys[cy + 1]) / 2;
      for (let cx = 0; cx < cols; cx++) {
        const mx = (xs[cx] + xs[cx + 1]) / 2;
        if (rects.some(r => mx > r.x1 && mx < r.x2 && my > r.y1 && my < r.y2)) inside[cy * cols + cx] = 1;
      }
    }
    return traceGrid(inside, cols, rows, xs, ys);
  }
  function unionRingsApprox(rings) { // fine-grid rasterize fallback for shapes that aren't plain rectangles
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    rings.forEach(r => r.forEach(p => { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }));
    const pad = 0.004;
    minX -= pad; minY -= pad; maxX += pad; maxY += pad;
    const RES = 500, w = maxX - minX, h = maxY - minY, longer = Math.max(w, h);
    const cols = Math.max(2, Math.round(RES * w / longer)), rows = Math.max(2, Math.round(RES * h / longer));
    const xs = Array.from({ length: cols + 1 }, (_, i) => minX + (i / cols) * w);
    const ys = Array.from({ length: rows + 1 }, (_, i) => minY + (i / rows) * h);
    const inside = new Uint8Array(cols * rows);
    for (let cy = 0; cy < rows; cy++) {
      const my = (ys[cy] + ys[cy + 1]) / 2;
      for (let cx = 0; cx < cols; cx++) {
        const mx = (xs[cx] + xs[cx + 1]) / 2;
        if (rings.some(r => pointInRing(mx, my, r))) inside[cy * cols + cx] = 1;
      }
    }
    return traceGrid(inside, cols, rows, xs, ys);
  }
  function unionRings(rings) {
    rings = rings.filter(r => r && r.length >= 3);
    if (!rings.length) return [];
    if (rings.every(ringIsAxisRect)) {
      const rects = rings.map(r => {
        const xs = r.map(p => p.x), ys = r.map(p => p.y);
        return { x1: Math.min(...xs), x2: Math.max(...xs), y1: Math.min(...ys), y2: Math.max(...ys) };
      });
      return unionRects(rects);
    }
    return unionRingsApprox(rings);
  }

  // Which zone a normalized (x,y) point falls in, if any — the smallest-area match wins when
  // shapes overlap. Not wired into exports yet, but this is what a future "room per device" report
  // would call per placement.
  function zoneForPoint(floor, x, y) {
    let best = null, bestArea = Infinity;
    (floor.zones || []).forEach(z => {
      (z.shapes || []).forEach(ring => {
        if (ring.length >= 3 && pointInRing(x, y, ring)) {
          const a = polygonArea(ring);
          if (a < bestArea) { bestArea = a; best = z; }
        }
      });
    });
    return best;
  }
  // "Bedroom" -> "Bedroom" if free, else "Bedroom 2", "Bedroom 3"... — computed fresh from this
  // floor's current zones each time, so deleting a numbered zone frees its number back up.
  function nextZoneName(floor, base) {
    const existing = (floor.zones || []).map(z => z.name);
    if (!existing.includes(base)) return base;
    let n = 2;
    while (existing.includes(`${base} ${n}`)) n++;
    return `${base} ${n}`;
  }
  function addZone(floor, name, points) {
    pushHistory();
    floor.zones = floor.zones || [];
    const zone = { id: 'z' + (++zoneCounter), name: nextZoneName(floor, name || 'Zone'), shapes: [points] };
    floor.zones.push(zone);
    selectedZoneIds = new Set([zone.id]);
    renderZones(); renderZonesPanel(); scheduleDraftSave();
    return zone;
  }
  function deleteZone(id) {
    const floor = currentFloor(); if (!floor) return;
    pushHistory();
    floor.zones = (floor.zones || []).filter(z => z.id !== id);
    selectedZoneIds.delete(id);
    renderZones(); renderZonesPanel(); scheduleDraftSave();
  }
  function renameZone(id, name) {
    const floor = currentFloor(); if (!floor) return;
    const z = (floor.zones || []).find(z => z.id === id);
    if (z && name && name.trim() && name.trim() !== z.name) { pushHistory(); z.name = name.trim(); renderZones(); scheduleDraftSave(); }
  }
  function selectZone(id, additive) {
    if (!additive) selectedZoneIds = new Set([id]);
    else { if (selectedZoneIds.has(id)) selectedZoneIds.delete(id); else selectedZoneIds.add(id); }
    renderZones(); renderZonesPanel();
  }
  function mergeSelectedZones() {
    const floor = currentFloor();
    if (!floor || selectedZoneIds.size < 2) return;
    pushHistory();
    const ids = Array.from(selectedZoneIds);
    const target = floor.zones.find(z => z.id === ids[0]);
    if (!target) return;
    const allRings = target.shapes.slice();
    for (let i = 1; i < ids.length; i++) {
      const src = floor.zones.find(z => z.id === ids[i]);
      if (!src) continue;
      allRings.push(...src.shapes);
      floor.zones = floor.zones.filter(z => z.id !== src.id);
    }
    // Real union, not just a bag of each shape's own ring: an overlap between merged shapes, or
    // two that sit flush with no gap, comes out as one seamless outline with no internal border.
    const merged = unionRings(allRings);
    target.shapes = merged.length ? merged : allRings;
    selectedZoneIds = new Set([target.id]);
    renderZones(); renderZonesPanel(); scheduleDraftSave();
    toast(`تم الدمج ضمن "${target.name}"`);
  }

  function armZoneTool(tool, name) {
    if (READONLY) { readonlyNotice(); return; }
    if (!currentFloor()) { toast('ارفعي مخطط أولاً'); return; }
    cancelZoneDraft();
    zoneMode = tool;
    zoneArmedName = name || null;
    $('#viewport').classList.add('zonedrawing');
    sidebarMode = 'zones';
    zonesVisible = true;
    renderZones();
    updateSidebarTabs();
  }
  function disarmZone() {
    cancelZoneDraft();
    zoneMode = null;
    zoneArmedName = null;
    $('#viewport').classList.remove('zonedrawing');
    renderZonesPanel();
  }
  function cancelZoneDraft() {
    zoneRectStart = null;
    zonePolyPoints = null;
    renderZoneDraftPreview();
  }
  function finalizePolygon() {
    if (zonePolyPoints && zonePolyPoints.length >= 3) addZone(currentFloor(), zoneArmedName, zonePolyPoints);
    zonePolyPoints = null;
    renderZoneDraftPreview();
  }

  // Typeahead keyboard shortcuts for the preset room names (see ZONE_PRESETS). Codes that share a
  // first letter (D=Dress vs DI=Dining) fire INSTANTLY on every exact match — no waiting — and a
  // quick second letter just re-arms to the longer code (D then I re-arms Dress -> Dining).
  let shortcutBuf = '', shortcutBufTime = 0;
  function handleZoneShortcutKey(letter) {
    const now = Date.now();
    if (now - shortcutBufTime > 900) shortcutBuf = ''; // too long since last key: start a fresh sequence
    shortcutBufTime = now;
    shortcutBuf += letter;
    let candidates = ZONE_PRESETS.filter(p => p.code.startsWith(shortcutBuf));
    if (!candidates.length) {
      shortcutBuf = letter;
      candidates = ZONE_PRESETS.filter(p => p.code.startsWith(shortcutBuf));
      if (!candidates.length) { shortcutBuf = ''; return; }
    }
    const exact = candidates.find(p => p.code === shortcutBuf);
    if (exact) armZoneTool('rect', exact.name); // arm immediately — never wait to see if a longer code follows
    if (!candidates.some(p => p.code.length > shortcutBuf.length)) shortcutBuf = '';
  }

  function buildZoneGroupEl(z) {
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('class', 'zone-group' + (selectedZoneIds.has(z.id) ? ' selected' : ''));
    g.dataset.zoneId = z.id;
    (z.shapes || []).forEach(ring => {
      const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
      poly.setAttribute('class', 'zone-shape');
      poly.setAttribute('points', ring.map(p => `${p.x * pageNaturalW},${p.y * pageNaturalH}`).join(' '));
      poly.addEventListener('mousedown', (e) => {
        if (zoneMode) return; // a shape under the cursor while drawing shouldn't block placing the next point
        if (READONLY) return;
        if (e.altKey) { e.stopPropagation(); startZoneClone(z, e); return; }
        e.stopPropagation();
        if (zoneVertexEdit && zoneVertexEdit !== z.id) zoneVertexEdit = null; // switching zones exits corner-edit on the old one
        selectZone(z.id, e.shiftKey);
        // plain drag (no Alt) moves the whole zone; a click with no movement just selects it (see mouseup below)
        zoneShapeDrag = { zone: z, startX: e.clientX, startY: e.clientY, startShapes: JSON.parse(JSON.stringify(z.shapes)), moved: false, historySnap: snapshotFloors() };
      });
      poly.addEventListener('dblclick', (e) => {
        if (zoneMode || READONLY) return;
        e.stopPropagation();
        zoneVertexEdit = z.id;
        renderZones();
      });
      g.appendChild(poly);
    });
    const rings = (z.shapes || []).slice().sort((a, b) => polygonArea(b) - polygonArea(a));
    if (rings[0] && rings[0].length) {
      const c = zoneCentroid(rings[0]);
      const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      label.setAttribute('class', 'zone-label');
      label.setAttribute('x', c.x * pageNaturalW);
      label.setAttribute('y', c.y * pageNaturalH);
      label.textContent = z.name;
      g.appendChild(label);
    }
    // Double-click a zone to show draggable corner/vertex handles for reshaping it (see zoneVertexEdit)
    if (zoneVertexEdit === z.id) {
      (z.shapes || []).forEach((ring, ri) => {
        ring.forEach((p, pi) => {
          const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
          c.setAttribute('class', 'zone-vertex');
          c.setAttribute('cx', p.x * pageNaturalW);
          c.setAttribute('cy', p.y * pageNaturalH);
          c.setAttribute('r', 5);
          c.addEventListener('mousedown', (e) => {
            e.stopPropagation();
            vertexDrag = { zone: z, ri, pi, startX: e.clientX, startY: e.clientY, startPoint: { x: p.x, y: p.y }, historySnap: snapshotFloors() };
          });
          g.appendChild(c);
        });
      });
    }
    return g;
  }
  function renderZones() {
    const svg = $('#zonesSvg');
    const floor = currentFloor();
    if (!floor) { svg.innerHTML = ''; return; }
    svg.setAttribute('viewBox', `0 0 ${pageNaturalW} ${pageNaturalH}`);
    svg.innerHTML = '';
    if (zonesVisible) (floor.zones || []).forEach(z => svg.appendChild(buildZoneGroupEl(z)));
    const draftG = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    draftG.id = 'zoneDraftG';
    svg.appendChild(draftG);
  }
  function renderZoneDraftPreview(cursor) {
    const g = $('#zoneDraftG');
    if (!g) return;
    g.innerHTML = '';
    if (zoneMode === 'rect' && zoneRectStart && cursor) {
      const pts = rectCorners(zoneRectStart, cursor).map(p => `${p.x * pageNaturalW},${p.y * pageNaturalH}`).join(' ');
      g.innerHTML = `<polygon class="zone-draft" points="${pts}"/>`;
    } else if (zoneMode === 'poly' && zonePolyPoints && zonePolyPoints.length) {
      const pts = cursor ? [...zonePolyPoints, cursor] : zonePolyPoints;
      const ptsStr = pts.map(p => `${p.x * pageNaturalW},${p.y * pageNaturalH}`).join(' ');
      g.innerHTML = `<polyline class="zone-draft" points="${ptsStr}" fill="none"/>` +
        zonePolyPoints.map(p => `<circle class="zone-draft" cx="${p.x * pageNaturalW}" cy="${p.y * pageNaturalH}" r="4" vector-effect="non-scaling-stroke"/>`).join('');
    }
  }
  function renderZoneClonePreview(shapes) {
    const g = $('#zoneDraftG');
    if (!g) return;
    g.innerHTML = shapes ? shapes.map(ring =>
      `<polygon class="zone-draft" points="${ring.map(p => `${p.x * pageNaturalW},${p.y * pageNaturalH}`).join(' ')}"/>`
    ).join('') : '';
  }

  function handleZoneMouseDown(e) {
    if (!currentFloor()) return;
    const pc = pageCoordsFromEvent(e);
    const x = clamp01(pc.x), y = clamp01(pc.y);
    if (zoneMode === 'rect') {
      if (!zoneRectStart) { zoneRectStart = { x, y }; renderZoneDraftPreview({ x, y }); }
      else {
        const corners = rectCorners(zoneRectStart, { x, y });
        zoneRectStart = null;
        addZone(currentFloor(), zoneArmedName, corners);
      }
    } else if (zoneMode === 'poly') {
      if (!zonePolyPoints) zonePolyPoints = [];
      if (zonePolyPoints.length >= 3) {
        const first = zonePolyPoints[0];
        const screenDistSq = ((x - first.x) * pageNaturalW * zoom) ** 2 + ((y - first.y) * pageNaturalH * zoom) ** 2;
        if (screenDistSq <= 100) { finalizePolygon(); return; } // clicked back near the start — close the shape
      }
      zonePolyPoints.push({ x, y });
      renderZoneDraftPreview();
    }
  }

  // Alt+drag an existing zone shape to duplicate it (for identical/similar rooms) — the clone gets
  // an auto-numbered name ("Bedroom" -> "Bedroom 2") rather than colliding with the original's.
  let zoneCloneDrag = null;
  function startZoneClone(zone, e) {
    const floor = currentFloor(); if (!floor) return;
    zoneCloneDrag = {
      floor, startX: e.clientX, startY: e.clientY,
      shapes: JSON.parse(JSON.stringify(zone.shapes)),
      baseName: zone.name.replace(/\s+\d+$/, ''),
      moved: false,
    };
  }

  function updateSidebarTabs() {
    $('#tabDevices').classList.toggle('active', sidebarMode === 'devices');
    $('#tabZones').classList.toggle('active', sidebarMode === 'zones');
    $('#devicePanel').classList.toggle('hidden', sidebarMode !== 'devices');
    $('#zonesPanel').classList.toggle('hidden', sidebarMode !== 'zones');
    if (sidebarMode === 'zones') renderZonesPanel();
  }
  function renderZonesPanel() {
    $('#zoneToolRect').classList.toggle('active', zoneMode === 'rect');
    $('#zoneToolPoly').classList.toggle('active', zoneMode === 'poly');
    $('#zoneMerge').disabled = selectedZoneIds.size < 2;
    $('#btnZonesVisible').classList.toggle('off', !zonesVisible);

    const presetsEl = $('#zonePresets');
    presetsEl.innerHTML = '';
    ZONE_PRESETS.forEach(p => {
      const b = el('button', 'zonepreset' + (zoneArmedName === p.name ? ' armed' : ''));
      b.innerHTML = `${escapeHtml(p.name)} <span class="k">${escapeHtml(p.code)}</span>`;
      b.addEventListener('click', () => {
        // A shape is auto-selected the instant it's closed, so clicking a preset right after
        // drawing relabels it immediately (draw first, name it after, for speed) — whether or
        // not the tool is still armed from "stay armed" — and still arms for the next shape.
        const floor = currentFloor();
        if (floor && selectedZoneIds.size > 0) {
          selectedZoneIds.forEach(id => {
            const z = (floor.zones || []).find(zz => zz.id === id);
            if (z) z.name = nextZoneName(floor, p.name);
          });
          renderZones(); scheduleDraftSave();
        }
        armZoneTool(zoneMode === 'poly' ? 'poly' : 'rect', p.name);
      });
      presetsEl.appendChild(b);
    });

    const floor = currentFloor();
    const listEl = $('#zoneList');
    listEl.innerHTML = '';
    const zones = (floor && floor.zones) || [];
    if (!zones.length) { listEl.innerHTML = '<div id="zoneEmpty">لم تُرسم فراغات بعد في هذا الطابق</div>'; return; }
    zones.forEach(z => {
      const row = el('div', 'zonerow' + (selectedZoneIds.has(z.id) ? ' selected' : ''));
      row.innerHTML = `<span class="dot"></span><span class="zname" contenteditable="true" spellcheck="false">${escapeHtml(z.name)}</span><button class="zdel"><i class="fa-solid fa-xmark"></i></button>`;
      row.addEventListener('click', (e) => { if (e.target.closest('.zname') || e.target.closest('.zdel')) return; selectZone(z.id, e.shiftKey); });
      const nameEl = row.querySelector('.zname');
      nameEl.addEventListener('click', (e) => e.stopPropagation());
      nameEl.addEventListener('blur', (e) => renameZone(z.id, e.target.textContent));
      nameEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } });
      row.querySelector('.zdel').addEventListener('click', (e) => { e.stopPropagation(); if (confirm(`حذف الفراغ "${z.name}"؟`)) deleteZone(z.id); });
      listEl.appendChild(row);
    });
  }

  function renderFloorStats() {
    const floor = currentFloor();
    const box = $('#floorStats');
    if (!floor) { box.innerHTML = ''; return; }
    const count = floor.placements.reduce((s, p) => s + p.qty, 0);
    box.innerHTML = `<b>${floor.placements.length}</b> device types · <b>${count}</b> total units on this floor`;
  }

  // ---------- popup ----------
  function openPopup(floor, placement) {
    hideMarkerTooltip();
    selectedMarkerId = placement.id;
    ensureMandatoryAccessories(placement); // self-healing backfill, in case an older save predates this rule
    const c = catalogByCode[placement.code] || { name: placement.code, code: placement.code, price: 0 };
    $('#dpImgWrap').innerHTML = imgTag(c.image);
    $('#dpName').textContent = c.name;
    $('#dpCode').textContent = c.code;
    if (catalogByCode[c.code]) $('#dpPrice').innerHTML = priceButton(c);
    else $('#dpPrice').textContent = money(c.price);
    $('#qtyVal').textContent = placement.qty;
    $('#popupMain').classList.remove('hidden');
    $('#popupReplace').classList.add('hidden');
    $('#popupAccessory').classList.add('hidden');
    $('#popupOverlay').classList.remove('hidden');
    renderAccessoriesList(placement);

    // Hovering the device's own image/header shows the same floating preview, but — when this
    // placement has accessories attached — with a full price breakdown (each accessory's own price
    // plus a grand total: this device's own catalog price times its placed quantity, plus every
    // accessory's price times its own quantity) instead of just this device's own details.
    const headEl = document.querySelector('#devicePopup .dp-head');
    if (headEl) {
      headEl.onmouseenter = () => {
        const accs = placement.accessories || [];
        let breakdown = null;
        if (accs.length) {
          const items = accs.map(a => {
            const ac = catalogByCode[a.code] || { name: a.code, price: 0 };
            return { name: ac.name, qty: a.qty, price: parseFloat(ac.price) || 0 };
          });
          const ownTotal = (parseFloat(c.price) || 0) * placement.qty;
          const accTotal = items.reduce((s, it) => s + it.price * it.qty, 0);
          breakdown = { items, total: ownTotal + accTotal };
        }
        showAccHoverPreview(headEl, c, breakdown);
      };
      headEl.onmouseleave = hideAccHoverPreview;
    }

    $('#qtyMinus').onclick = () => { if (placement.qty > 1) pushHistory(); placement.qty = Math.max(1, placement.qty - 1); $('#qtyVal').textContent = placement.qty; updateAccessoriesTotal(placement); renderMarkers(); renderFloorStats(); scheduleDraftSave(); refreshLegendIfOpen(); };
    $('#qtyPlus').onclick = () => { pushHistory(); placement.qty += 1; $('#qtyVal').textContent = placement.qty; updateAccessoriesTotal(placement); renderMarkers(); renderFloorStats(); scheduleDraftSave(); refreshLegendIfOpen(); };
    $('#btnDelete').onclick = () => {
      pushHistory();
      floor.placements = floor.placements.filter(p => p.id !== placement.id);
      closePopup(); renderMarkers(); renderFloorStats(); scheduleDraftSave(); refreshLegendIfOpen();
    };
    $('#btnReplace').onclick = () => {
      $('#popupMain').classList.add('hidden');
      $('#popupReplace').classList.remove('hidden');
      $('#replaceSearch').value = '';
      renderCatalogList('', $('#replaceList'), (newC) => {
        pushHistory();
        placement.code = newC.code;
        ensureMandatoryAccessories(placement);
        closePopup(); renderMarkers(); renderFloorStats(); scheduleDraftSave(); refreshLegendIfOpen();
      });
      $('#replaceSearch').oninput = (e) => renderCatalogList(e.target.value, $('#replaceList'), (newC) => {
        pushHistory();
        placement.code = newC.code;
        ensureMandatoryAccessories(placement);
        closePopup(); renderMarkers(); renderFloorStats(); scheduleDraftSave(); refreshLegendIfOpen();
      });
    };
    $('#btnAddAccessory').onclick = () => {
      $('#popupMain').classList.add('hidden');
      $('#popupAccessory').classList.remove('hidden');
      $('#accessorySearch').value = '';
      const pick = (newC) => {
        pushHistory();
        if (!placement.accessories) placement.accessories = [];
        const existing = placement.accessories.find(a => a.code === newC.code);
        if (existing) existing.qty += 1;
        else placement.accessories.push({ code: newC.code, qty: 1 });
        $('#popupAccessory').classList.add('hidden');
        $('#popupMain').classList.remove('hidden');
        renderAccessoriesList(placement);
        scheduleDraftSave(); refreshLegendIfOpen();
      };
      renderAccessoryPickerList('', $('#accessoryList'), pick);
      $('#accessorySearch').oninput = (e) => renderAccessoryPickerList(e.target.value, $('#accessoryList'), pick);
    };
  }
  // Renders the list of accessories currently attached to this one placement (not a catalog-wide
  // thing — each placed device keeps its own accessories array), each with its own qty stepper,
  // its own catalog price shown right in the row, and a remove button; hides the whole section
  // when there are none. Hovering a row still shows the bigger-image/more-details floating preview
  // (showAccHoverPreview()) — this is just the always-visible pricing, no hover needed for that.
  function renderAccessoriesList(placement) {
    const wrap = $('#dpAccessoriesWrap');
    const list = $('#dpAccessoriesList');
    const accs = placement.accessories || [];
    if (!accs.length) { wrap.classList.add('hidden'); list.innerHTML = ''; return; }
    wrap.classList.remove('hidden');
    list.innerHTML = '';
    accs.forEach((a) => {
      const c = catalogByCode[a.code] || { name: a.code, code: a.code, price: 0 };
      const row = el('div', 'dp-accessory-row');
      row.innerHTML = `${imgTag(c.image, 'accimg')}
        <div class="meta">
          <div class="pname">${escapeHtml(c.name)}</div>
          <div class="pcode">${escapeHtml(c.code)} · ${catalogByCode[c.code] ? priceButton(c, 'pprice') : `<span class="pprice">${money(c.price)}</span>`}</div>
        </div>
        <div class="qtystepper">
          <button class="accMinus">−</button>
          <span class="accQty">${a.qty}</span>
          <button class="accPlus">+</button>
        </div>
        <button class="removeAcc" title="Remove"><i class="fa-solid fa-xmark"></i></button>`;
      row.querySelector('.accMinus').onclick = () => {
        if (a.qty > 1) pushHistory();
        a.qty = Math.max(1, a.qty - 1);
        row.querySelector('.accQty').textContent = a.qty;
        updateAccessoriesTotal(placement);
        scheduleDraftSave(); refreshLegendIfOpen();
      };
      row.querySelector('.accPlus').onclick = () => {
        pushHistory();
        a.qty += 1;
        row.querySelector('.accQty').textContent = a.qty;
        updateAccessoriesTotal(placement);
        scheduleDraftSave(); refreshLegendIfOpen();
      };
      row.querySelector('.removeAcc').onclick = () => {
        pushHistory();
        placement.accessories = accs.filter(x => x !== a);
        renderAccessoriesList(placement);
        scheduleDraftSave(); refreshLegendIfOpen();
      };
      row.addEventListener('mouseenter', () => showAccHoverPreview(row, c));
      row.addEventListener('mouseleave', hideAccHoverPreview);
      list.appendChild(row);
    });
    updateAccessoriesTotal(placement);
  }
  // Always-visible grand total for the device popup: this placement's own catalog price times its
  // placed quantity, plus every attached accessory's price times its own quantity — the same total
  // shown with more detail in the device-header hover preview, and the same total that lands in the
  // 000031 line for a bundle/enclosure device. Kept in sync on every qty change (accessory or the
  // device's own), not just when the popup first opens.
  function updateAccessoriesTotal(placement) {
    const totalEl = $('#dpAccessoriesTotal');
    if (!totalEl) return;
    const accs = placement.accessories || [];
    if (!accs.length) { totalEl.classList.add('hidden'); totalEl.innerHTML = ''; return; }
    const cat = catalogByCode[placement.code] || { price: 0 };
    const ownTotal = (parseFloat(cat.price) || 0) * placement.qty;
    const accTotal = accs.reduce((s, a) => {
      const ac = catalogByCode[a.code] || { price: 0 };
      return s + (parseFloat(ac.price) || 0) * a.qty;
    }, 0);
    totalEl.classList.remove('hidden');
    totalEl.innerHTML = `<span>الإجمالي (الجهاز + الملحقات)</span><span>${money(ownTotal + accTotal)}</span>`;
  }
  // Floating larger-image + details preview, for an accessory row or for the popup's own device
  // header (see index.php for the always-present #accHoverPreview element and its CSS transition).
  // Always anchored to the LEFT of the popup, beside its own thumbnails, never flipped to the right.
  // When `breakdown` is given (device header hover, when that placement has accessories attached)
  // the card also lists each accessory's own price and a grand total — the same total that lands in
  // the 000031 line for a bundle/enclosure device, or just the accessories' own sum otherwise —
  // instead of only the hovered item's own name/code/price/description.
  function showAccHoverPreview(anchorEl, c, breakdown) {
    const prev = $('#accHoverPreview');
    if (!prev) return;
    const desc = c.description_ar || c.description_en || '';
    let html = `${imgTag(c.image, 'ahp-img')}
      <div class="ahp-name">${escapeHtml(c.name || c.code)}</div>
      <div class="ahp-code">${escapeHtml(c.code)}</div>
      ${c.price != null ? `<div class="ahp-price">${money(c.price)}</div>` : ''}`;
    if (breakdown && breakdown.items.length) {
      html += `<div class="ahp-divider"></div><div class="ahp-section-title">الملحقات المرفقة</div>` +
        breakdown.items.map(it => `<div class="ahp-line"><span>${escapeHtml(it.name)} x${it.qty}</span><span>${money(it.price * it.qty)}</span></div>`).join('') +
        `<div class="ahp-total"><span>الإجمالي</span><span>${money(breakdown.total)}</span></div>`;
    } else if (desc) {
      html += `<div class="ahp-desc">${escapeHtml(desc)}</div>`;
    }
    prev.innerHTML = html;
    const popupRect = ($('#devicePopup') || anchorEl).getBoundingClientRect();
    const w = prev.offsetWidth || 230, h = prev.offsetHeight || 260;
    let left = popupRect.left - w - 14;
    if (left < 8) left = 8;
    const rowRect = anchorEl.getBoundingClientRect();
    let top = rowRect.top;
    if (top + h > window.innerHeight - 8) top = window.innerHeight - h - 8;
    if (top < 8) top = 8;
    prev.style.left = left + 'px';
    prev.style.top = top + 'px';
    requestAnimationFrame(() => prev.classList.add('show'));
  }
  function hideAccHoverPreview() {
    const prev = $('#accHoverPreview');
    if (prev) prev.classList.remove('show');
  }
  function closePopup() { $('#popupOverlay').classList.add('hidden'); selectedMarkerId = null; hideAccHoverPreview(); }

  // ---------- legend ----------
  // code -> qty, folding in every attached accessory's own code — so a PDU attached to 3
  // cameras and also placed on its own elsewhere sums to one correct total line for Daftra.
  function aggregateAllFloors() {
    const totals = {};
    floors.forEach(f => f.placements.forEach(p => {
      totals[p.code] = (totals[p.code] || 0) + p.qty;
      (p.accessories || []).forEach(a => { totals[a.code] = (totals[a.code] || 0) + a.qty; });
    }));
    return totals;
  }
  function aggregateFloor(floor) {
    const totals = {};
    floor.placements.forEach(p => {
      totals[p.code] = (totals[p.code] || 0) + p.qty;
      (p.accessories || []).forEach(a => { totals[a.code] = (totals[a.code] || 0) + a.qty; });
    });
    return totals;
  }

  let legendActiveTab = 'all';
  // Engineer-entered prices for the two "COMMISSIONING - PROGRAMMING - INSTALLATION" quotation
  // lines (same Daftra product, code 000002, used twice with its own price each time: once after
  // the Control & Lighting system's items, once after Security & Networks'). Persisted with the
  // project like everything else; not catalog items, so there's no price to pull automatically.
  let commissioningPrices = { lighting: '', security: '' };
  const COMMISSIONING_DAFTRA_CODE = '000002';
  const SHOP_DRAWINGS_CODE = '86881'; // DETAILED SHOP DRAWINGS — real catalog item, always-mandatory last line
  // CAMERA ACCESSORIES — a fixed Daftra product code (not a real catalog item, like the
  // COMMISSIONING code above), used for ONE combined line summing every bundle/enclosure device's
  // lumped accessories across the whole project (see below). Qty is always 1; price is the real
  // summed catalog price of every such accessory. Placed as the last real line before the always-
  // mandatory DETAILED SHOP DRAWINGS line, only when there's at least one such accessory anywhere.
  const CAMERA_ACCESSORIES_DAFTRA_CODE = '000031';

  // ---------- bundle (rack/cabinet) vs. normal accessories ----------
  // A placed device is an enclosure/bundle device (a rack or cabinet, e.g. "CABINET 6U",
  // "9U-600X450", "4U ... Wall Mount Rack") only when its OWN catalog name matches the rack/cabinet
  // pattern below. NOTE: being listed in the "+ Add Accessories" picker's own codes
  // (accessorySystemCodes()) is NOT this signal — that pool also holds speakers, Wi-Fi access
  // points, intercoms and their own accessories, which must stay "normal" devices (reported after a
  // first attempt used that pool and wrongly swept those in too). Only a real rack/cabinet
  // enclosure's accessories (switches, shelves, PDUs, cable managers...) are never priced/itemized
  // as their own quotation lines, and never folded into its own row's price either: their real
  // catalog prices are summed, across every such device in the whole project, into the single
  // CAMERA_ACCESSORIES_DAFTRA_CODE line described above, and a copy-paste-ready summary of their
  // names (grouped per device, for readability) is offered separately in the export modal — never
  // spliced into the pasteable CSV rows themselves (see openCsv()/renderCsvBundleNotes()).
  // Every other device (a camera, speaker, Wi-Fi access point, intercom, door phone...) is a
  // "normal" device — its own accessories stay individual, real, itemized quotation lines; this
  // file only changes WHERE those lines sit (grouped directly under their own parent device,
  // instead of wherever systemOrderKey would otherwise scatter them).
  const BUNDLE_ENCLOSURE_NAME_RE = /\bcabinet\b|\b\d+u\b/i;
  function bundleAccessoryCodeSet() {
    const set = new Set();
    Object.keys(catalogByCode).forEach(code => {
      const name = (catalogByCode[code] && catalogByCode[code].name) || '';
      if (BUNDLE_ENCLOSURE_NAME_RE.test(name)) set.add(code);
    });
    return set;
  }
  // Finds a top-level system group by its Arabic label (live systemsData, not the committed
  // baseline file — Customize-screen edits only exist in the live config fetched at runtime).
  function groupIndexByLabelAr(label) {
    const groups = (systemsData && systemsData.groups) || [];
    for (let gi = 0; gi < groups.length; gi++) {
      if ((groups[gi].label_ar || '').trim() === label) return gi;
    }
    return -1;
  }
  // ---------- legend panel: pin / auto-hide-on-hover + persisted size ----------
  // "Pinned" (opened via the toolbar button) stays visible regardless of the mouse. Otherwise the
  // panel idles slid off-screen to the left and peeks in as soon as the cursor nears the left edge
  // (or touches the panel itself), sliding back out a moment after the mouse leaves both — keeps it
  // out of the way on small screens without losing one-click access.
  const LEGEND_UI_KEY = 'neolife_legend_ui_v1';
  let legendPinned = false;
  let legendHoverTimer = null;
  function saveLegendUiState() {
    const panel = $('#legendPanel');
    const state = { collapsed: panel.classList.contains('legend-collapsed'), width: panel.style.width || '' };
    if (panel.style.left && panel.style.top && panel.style.bottom === 'auto') {
      state.left = panel.style.left; state.top = panel.style.top;
    }
    try { localStorage.setItem(LEGEND_UI_KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
  }
  function applyLegendUiState() {
    let s = null;
    try { s = JSON.parse(localStorage.getItem(LEGEND_UI_KEY) || 'null'); } catch (e) { /* ignore */ }
    if (!s) return;
    const panel = $('#legendPanel');
    if (s.width) panel.style.width = s.width;
    if (s.left && s.top) { panel.style.left = s.left; panel.style.top = s.top; panel.style.bottom = 'auto'; }
    if (s.collapsed) {
      panel.classList.add('legend-collapsed');
      const icon = $('#minimizeLegend i');
      if (icon) icon.className = 'fa-solid fa-chevron-up';
    }
  }
  function cancelLegendAutoHide() { clearTimeout(legendHoverTimer); }
  function scheduleLegendAutoHide() {
    if (legendPinned) return;
    clearTimeout(legendHoverTimer);
    legendHoverTimer = setTimeout(() => { $('#legendPanel').classList.add('legend-peek-hidden'); }, 350);
  }
  function revealLegendPeek() {
    if (!floors.length) return; // nothing to show yet — stay out of the way
    cancelLegendAutoHide();
    if (!legendActiveTab || (legendActiveTab !== 'all' && !floors.find(f => f.id === legendActiveTab))) {
      legendActiveTab = floors[0].id;
    }
    renderLegendTabs();
    renderLegendBody();
    $('#legendPanel').classList.remove('legend-peek-hidden');
  }
  function openLegend() {
    if (!floors.length) { toast('Add a floor plan first'); return; }
    legendPinned = true;
    revealLegendPeek();
  }
  function closeLegendPanel() {
    legendPinned = false;
    $('#legendPanel').classList.add('legend-peek-hidden');
  }
  function toggleLegendMinimized() {
    const panel = $('#legendPanel');
    panel.classList.toggle('legend-collapsed');
    const icon = $('#minimizeLegend i');
    if (icon) icon.className = panel.classList.contains('legend-collapsed') ? 'fa-solid fa-chevron-up' : 'fa-solid fa-chevron-down';
    saveLegendUiState();
  }
  // Small card is draggable by its header — lets the user tuck it anywhere over the drawing
  // instead of it being pinned to one spot. Switches from the initial left/bottom anchor to an
  // explicit left/top position (in px, clamped to stay on screen) on the first drag.
  function initLegendDrag() {
    const panel = $('#legendPanel');
    const handle = $('#legendDragHandle');
    let dragging = false, startX = 0, startY = 0, startLeft = 0, startTop = 0;
    handle.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return; // let the minimize/close buttons work normally
      dragging = true;
      const r = panel.getBoundingClientRect();
      const parentR = panel.offsetParent.getBoundingClientRect();
      startLeft = r.left - parentR.left; startTop = r.top - parentR.top;
      startX = e.clientX; startY = e.clientY;
      // Freeze the current rendered height before dropping the CSS top+bottom anchor that was
      // producing it (the panel's default "docked, full height" shape) — otherwise it would
      // collapse to its content height the instant a drag starts.
      panel.style.height = r.height + 'px';
      panel.style.left = startLeft + 'px'; panel.style.top = startTop + 'px'; panel.style.bottom = 'auto';
      e.preventDefault();
    });
    document.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const parentR = panel.offsetParent.getBoundingClientRect();
      let left = startLeft + (e.clientX - startX), top = startTop + (e.clientY - startY);
      left = Math.max(0, Math.min(left, parentR.width - panel.offsetWidth));
      top = Math.max(0, Math.min(top, parentR.height - panel.offsetHeight));
      panel.style.left = left + 'px'; panel.style.top = top + 'px';
    });
    document.addEventListener('mouseup', () => { if (dragging) { dragging = false; saveLegendUiState(); } });
    // The CSS `resize:horizontal` handle (bottom corner) doesn't fire any JS event of its own —
    // watch the panel's own box for width changes instead, debounced so we don't write on every pixel.
    if (window.ResizeObserver) {
      let saveT = null;
      new ResizeObserver(() => { clearTimeout(saveT); saveT = setTimeout(saveLegendUiState, 400); }).observe(panel);
    }
    // Hover-to-peek: nearing the left edge (or the panel itself, once visible) reveals it; leaving
    // both slides it back out, unless it's pinned open via the toolbar button.
    const edgeZone = $('#legendEdgeZone');
    if (edgeZone) {
      edgeZone.addEventListener('mouseenter', revealLegendPeek);
      edgeZone.addEventListener('mouseleave', scheduleLegendAutoHide);
    }
    panel.addEventListener('mouseenter', cancelLegendAutoHide);
    panel.addEventListener('mouseleave', scheduleLegendAutoHide);
    applyLegendUiState();
  }
  function toggleLegendPanel() {
    if (legendPinned) closeLegendPanel();
    else openLegend();
  }
  // The floor chooser is one dropdown line, however many floors the project has: a row of chips
  // used to wrap onto several lines and push the table itself out of the panel.
  function renderLegendTabs() {
    const bar = $('#legendTabs'); bar.innerHTML = '';
    const sel = el('select', 'legend-floor-select');
    const opt = (value, label) => { const o = document.createElement('option'); o.value = value; o.textContent = label; return o; };
    sel.appendChild(opt('all', `كل الطوابق (مجمّع) — ${floors.length}`));
    floors.forEach(f => sel.appendChild(opt(f.id, f.name)));
    if (legendActiveTab !== 'all' && !floors.some(f => f.id === legendActiveTab)) legendActiveTab = 'all';
    sel.value = legendActiveTab;
    sel.addEventListener('change', () => { legendActiveTab = sel.value; renderLegendBody(); });
    bar.appendChild(sel);
  }
  // Groups a floor's placements by (code, room/zone), using the already-existing zoneForPoint()
  // lookup — a placement that doesn't land inside any drawn zone gets '' (shown as "-").
  function aggregateFloorByZoneRows(floor) {
    const totals = {}; // `${code}||${zoneName}` -> {code, zoneName, qty, accessoriesQty}
    floor.placements.forEach(p => {
      const z = zoneForPoint(floor, p.x, p.y);
      const zoneName = z ? z.name : '';
      const key = p.code + '||' + zoneName;
      if (!totals[key]) totals[key] = { code: p.code, zoneName, qty: 0, accessoriesQty: 0 };
      totals[key].qty += p.qty;
      totals[key].accessoriesQty += (p.accessories || []).reduce((s, a) => s + a.qty, 0);
    });
    return Object.values(totals);
  }
  // One row per product: the same product is one line with its total quantity, however many
  // rooms (zones) — and, in the combined "All Floors" tab, however many floors — it was placed in.
  // (It used to be one row per product per room, which looked like duplicate lines on screen
  // since the room isn't a column there.) The rooms/floors it appears in are kept in `location`
  // for the printed legend's Location column.
  function legendRowsFor(tabId) {
    const isAll = tabId === 'all';
    const srcFloors = isAll ? floors : floors.filter(f => f.id === tabId);
    const byCode = new Map();
    srcFloors.forEach(f => {
      aggregateFloorByZoneRows(f).forEach(r => {
        let row = byCode.get(r.code);
        if (!row) {
          row = { code: r.code, qty: 0, accessoriesQty: 0, c: catalogByCode[r.code], floorIds: [], places: [] };
          byCode.set(r.code, row);
        }
        row.qty += r.qty;
        row.accessoriesQty += r.accessoriesQty;
        if (!row.floorIds.includes(f.id)) row.floorIds.push(f.id);
        const place = isAll ? (r.zoneName ? `${f.name} — ${r.zoneName}` : f.name) : (r.zoneName || '-');
        if (!row.places.includes(place)) row.places.push(place);
      });
    });
    const rows = Array.from(byCode.values()).map(r => {
      // the floor a click jumps to: the one on screen if the product is there, else the first
      r.floorId = r.floorIds.includes(currentFloorId) ? currentFloorId : r.floorIds[0];
      const named = r.places.filter(p => p !== '-');
      r.location = (named.length ? named : r.places).join('، ');
      r.zoneName = null; // highlight every placement of it on that floor, in any room
      return r;
    });
    // Same order as the Customize screen (and the quotation): group, then system, then the
    // product's place inside its system; anything not filed under a system goes last, by name.
    return rows.sort((a, b) => {
      const ka = systemOrderKey(a.code), kb = systemOrderKey(b.code);
      for (let i = 0; i < 3; i++) if (ka[i] !== kb[i]) return ka[i] < kb[i] ? -1 : 1;
      return (a.c?.name || a.code).localeCompare(b.c?.name || b.code);
    });
  }
  function renderLegendBody() {
    const rows = legendRowsFor(legendActiveTab);
    const isAll = legendActiveTab === 'all';
    const body = $('#legendBody');
    body.innerHTML = '';
    if (!rows.length && !isAll) { body.innerHTML = '<div style="padding:30px;text-align:center;color:var(--ink-2)">No devices placed yet.</div>'; return; }
    const table = el('table', 'legend');
    table.innerHTML = `<thead><tr><th>Symbol</th><th>Photo</th><th>Product</th><th>Qty</th></tr></thead>`;
    const tbody = el('tbody');
    // In the combined tab the fixed quotation lines sit where the quotation puts them: each
    // COMMISSIONING line right after the last product of its own system group (lighting &
    // control / security & networks), SHOP DRAWINGS at the very end.
    const lightingGi = groupIndexByLabelAr('التحكم والإضاءة');
    const securityGi = groupIndexByLabelAr('الأمن والشبكات');
    const fixedRow = (label, note, priceInline) => {
      const tr = el('tr', 'legend-row legend-fixed-row');
      tr.innerHTML = `
        <td class="symcell"><i class="fa-solid fa-thumbtack"></i></td>
        <td></td>
        <td><b>${escapeHtml(label)}</b><div style="font-size:11px;color:var(--ink-2)">${escapeHtml(note)}</div>${priceInline}</td>
        <td><b>1</b></td>`;
      tbody.appendChild(tr);
      return tr;
    };
    const commissioningRow = (key, note) => {
      const tr = fixedRow('COMMISSIONING - PROGRAMMING - INSTALLATION', note,
        `<div class="fixedrow-price">السعر: <input type="text" class="commissioning-price-input" data-key="${key}" placeholder="سعر المهندس" value="${escapeHtml(commissioningPrices[key] || '')}"></div>`);
      tr.querySelector('.commissioning-price-input').addEventListener('input', (e) => {
        commissioningPrices[key] = e.target.value;
        scheduleDraftSave();
      });
    };
    const groupOf = (r) => systemOrderKey(r.code)[0];
    const lastIdxOf = (gi) => { let k = -1; rows.forEach((r, i) => { if (gi !== -1 && groupOf(r) === gi) k = i; }); return k; };
    const lightingLast = isAll ? lastIdxOf(lightingGi) : -1;
    const securityLast = isAll ? lastIdxOf(securityGi) : -1;
    rows.forEach((r, i) => {
      const name = r.c ? r.c.name : r.code;
      const type = markerTypeForCode(r.code, name);
      const tr = el('tr', 'legend-row');
      tr.title = 'اضغط لتحديد مكانه في الرسمة';
      tr.innerHTML = `
        <td class="symcell"><svg width="26" height="26" viewBox="-14 -14 28 28">${markerGroup(type.key, type.color)}</svg></td>
        <td>${imgTag(r.c ? r.c.image : null)}</td>
        <td>${escapeHtml(name)}</td>
        <td><b>${r.qty}</b>${r.accessoriesQty ? `<span class="legend-acc-badge">+${r.accessoriesQty} accessories</span>` : ''}</td>`;
      tr.addEventListener('click', () => highlightLegendRow(r.floorId, r.code, r.zoneName));
      tbody.appendChild(tr);
      if (i === lightingLast) commissioningRow('lighting', 'تركيب وبرمجة نظام التحكم والإضاءة');
      if (i === securityLast) commissioningRow('security', 'تركيب وبرمجة نظام الأمن والشبكات');
    });
    if (isAll) fixedRow('DETAILED SHOP DRAWINGS', 'بند إجباري — آخر القائمة', `<div class="fixedrow-price">السعر: 200 <span style="opacity:.7">(خصم 100%)</span></div>`);
    table.appendChild(tbody);
    body.appendChild(table);
  }
  // Clicking a legend row jumps the live canvas to that floor (if needed), centers the view on
  // that device's placement(s), and pulses a highlight on every matching marker — "which one(s) is
  // this row talking about, and where are they".
  // Smoothly moves the view to (zoom, panX, panY) — interpolated in a way that keeps the motion
  // straight on screen even while the zoom changes.
  let viewAnim = null;
  function animateView(z1, x1, y1, ms = 420) {
    if (viewAnim) cancelAnimationFrame(viewAnim);
    const z0 = zoom, x0 = panX, y0 = panY, t0 = performance.now();
    return new Promise(resolve => {
      const step = (now) => {
        const t = Math.min((now - t0) / ms, 1);
        const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; // ease in-out
        zoom = z0 * Math.pow(z1 / z0, e);
        // keep the page point under the screen centre moving linearly
        const f = (zoom - z0) / ((z1 - z0) || 1);
        panX = (z1 === z0) ? x0 + (x1 - x0) * e : x0 + (x1 - x0) * f;
        panY = (z1 === z0) ? y0 + (y1 - y0) * e : y0 + (y1 - y0) * f;
        applyTransform();
        scheduleMarkerScaleUpdate();
        if (t < 1) viewAnim = requestAnimationFrame(step);
        else { viewAnim = null; zoom = z1; panX = x1; panY = y1; applyTransform(); updateMarkerScale(); resolve(); }
      };
      viewAnim = requestAnimationFrame(step);
    });
  }
  async function highlightLegendRow(floorId, code, zoneName) {
    const floor = floors.find(f => f.id === floorId);
    if (!floor) return;
    if (currentFloorId !== floorId) await switchFloor(floorId);
    // zoneName null = every placement of this product on the floor, whatever room it is in
    const matches = floor.placements.filter(p => p.code === code &&
      (zoneName == null || (zoneForPoint(floor, p.x, p.y)?.name || '') === zoneName));
    if (!matches.length) return;
    // Zoom in on the matching marker(s) and centre them in the part of the plan the legend panel
    // does NOT cover. The panel floats over the stage (docked left by default, but it can be
    // dragged/resized anywhere), so the free area is worked out from where it actually is.
    const stage = $('#stage');
    const sr = stage.getBoundingClientRect();
    let free = { x: 0, y: 0, w: sr.width, h: sr.height };
    const panelEl = $('#legendPanel');
    if (panelEl && !panelEl.classList.contains('hidden') && !panelEl.classList.contains('legend-peek-hidden')) {
      const pr = panelEl.getBoundingClientRect();
      const L = pr.left - sr.left, R = pr.right - sr.left, T = pr.top - sr.top, B = pr.bottom - sr.top;
      const sides = [
        { x: Math.max(R, 0), y: 0, w: sr.width - Math.max(R, 0), h: sr.height },   // right of the panel
        { x: 0, y: 0, w: Math.min(L, sr.width), h: sr.height },                     // left of it
        { x: 0, y: Math.max(B, 0), w: sr.width, h: sr.height - Math.max(B, 0) },    // below it
        { x: 0, y: 0, w: sr.width, h: Math.min(T, sr.height) }                      // above it
      ].filter(r => r.w > 120 && r.h > 120);
      if (sides.length) free = sides.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a));
    }
    const xs = matches.map(p => p.x * pageNaturalW), ys = matches.map(p => p.y * pageNaturalH);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const cxPx = (minX + maxX) / 2, cyPx = (minY + maxY) / 2;
    // a single device (or a tight group) shows a close-up of about a sixth of the sheet around
    // it; a spread-out group is fitted with a margin so every match stays on screen
    const span = Math.max(maxX - minX, maxY - minY, Math.max(pageNaturalW, pageNaturalH) / 6);
    const pad = 0.7; // use 70% of the free area
    let targetZoom = Math.min((free.w * pad) / Math.max(maxX - minX, span), (free.h * pad) / Math.max(maxY - minY, span));
    targetZoom = Math.min(Math.max(targetZoom, 0.05), 8);
    const targetPanX = free.x + free.w / 2 - cxPx * targetZoom;
    const targetPanY = free.y + free.h / 2 - cyPx * targetZoom;
    await animateView(targetZoom, targetPanX, targetPanY);
    document.querySelectorAll('#markerSvg .marker.highlight').forEach(g => g.classList.remove('highlight', 'highlight-acc'));
    const ids = new Set(matches.map(p => p.id));
    // When this row's placements aren't all identical (some carry accessories, some don't —
    // the whole reason the row shows a "+N accessories" note), a plain blue pulse on all of
    // them is ambiguous: which pulsing marker is the one that actually has them? Give those
    // specific placements their own amber pulse so they stand out from the rest of the group.
    const accIds = new Set(matches.filter(p => (p.accessories || []).length).map(p => p.id));
    document.querySelectorAll('#markerSvg .marker').forEach(g => {
      if (ids.has(g.dataset.pid)) {
        g.classList.add('highlight');
        if (accIds.has(g.dataset.pid)) g.classList.add('highlight-acc');
      }
    });
  }
  // ---------- plan + legend printing (full drawing with icons, legend table right under it) ----------
  function legendTableHtml(tabId) {
    const rows = legendRowsFor(tabId);
    if (!rows.length) return '<div style="padding:10px;color:#64748b;font-size:12.5px">لا توجد أجهزة في هذا الطابق</div>';
    let html = '<table class="ptable"><thead><tr><th>Symbol</th><th>Photo</th><th>Product</th><th>Code</th><th>Qty</th><th>Location</th></tr></thead><tbody>';
    rows.forEach(r => {
      const name = r.c ? r.c.name : r.code;
      const type = markerTypeForCode(r.code, name);
      html += `<tr>
        <td><svg width="22" height="22" viewBox="-20 -20 40 40">${markerGroup(type.key, type.color)}</svg></td>
        <td class="imgcell">${r.c && r.c.image && imageMap[r.c.image] ? `<img src="${imageMap[r.c.image]}">` : ''}</td>
        <td>${escapeHtml(name)}</td>
        <td>${escapeHtml(r.code)}</td>
        <td><b>${r.qty}</b>${r.accessoriesQty ? `<span style="color:#d97706;font-weight:600;font-size:10px;margin-inline-start:5px;white-space:nowrap">+${r.accessoriesQty} accessories</span>` : ''}</td>
        <td>${escapeHtml(r.location)}</td>
      </tr>`;
    });
    html += '</tbody></table>';
    return html;
  }
  // A marker, rasterized as a standalone image (cached by type+color+qty) — used to stamp device
  // icons onto the flattened plan image at print time, since that image is a single flat bitmap
  // (not live SVG like the on-screen markers are).
  const markerImageCache = new Map();
  function markerImageFor(typeKey, color, qty) {
    const key = typeKey + '|' + color + '|' + (qty > 1 ? qty : 1);
    if (markerImageCache.has(key)) return markerImageCache.get(key);
    let inner = markerGroup(typeKey, color);
    if (qty > 1) {
      inner += `<circle cx="10" cy="-10" r="8" fill="#fff" stroke="${color}" stroke-width="1.5"/><text x="10" y="-10" text-anchor="middle" dominant-baseline="central" font-family="Arial,sans-serif" font-weight="700" font-size="10" fill="#0f172a">${qty}</text>`;
    }
    const svgStr = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-20 -20 40 40">${inner}</svg>`;
    const url = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svgStr)));
    const promise = new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    });
    markerImageCache.set(key, promise);
    return promise;
  }
  // Renders one floor's PDF page + its placed device icons onto an off-screen canvas (never
  // touches the live on-screen viewport/floor switch) at high resolution, for a crisp print.
  async function renderFloorToImageDataUrl(floor, targetLongSidePx) {
    const doc = await bytesToPdfDoc(floor.srcId);
    const page = await doc.getPage(floor.pageNum);
    const g1 = floorGeometry(page, floor, 1);
    const scale = targetLongSidePx / Math.max(g1.width, g1.height);
    const canvas = document.createElement('canvas');
    const g = await renderFloorPage(page, floor, scale, canvas);
    const vp = { width: canvas.width, height: canvas.height };
    const ctx = canvas.getContext('2d');
    const markerDiam = Math.max(20, Math.min(60, vp.width * 0.016));
    for (const p of floor.placements) {
      const cat = catalogByCode[p.code];
      const type = markerTypeForCode(p.code, cat ? cat.name : '');
      const img = await markerImageFor(type.key, type.color, p.qty);
      if (!img) continue;
      const px = p.x * vp.width, py = p.y * vp.height;
      ctx.drawImage(img, px - markerDiam / 2, py - markerDiam / 2, markerDiam, markerDiam);
    }
    return canvas.toDataURL('image/png');
  }
  async function printFloorsWithLegend(mode) {
    if (!floors.length) { toast('أضف طابقاً أولاً'); return; }
    const btn = $('#btnPrintLegendPdf');
    const origHtml = btn.innerHTML;
    btn.disabled = true;
    const projectName = $('#projectName').value || 'Project';
    let sheets = '';
    try {
      for (let i = 0; i < floors.length; i++) {
        const f = floors[i];
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> جارِ التحضير (${i + 1}/${floors.length})...`;
        let imgUrl = null;
        try { imgUrl = await renderFloorToImageDataUrl(f, 3300); } catch (e) { imgUrl = null; }
        sheets += `<section class="sheet">
          <div class="sheet-title">${escapeHtml(projectName)} — ${escapeHtml(f.name)}</div>
          ${imgUrl ? `<img src="${imgUrl}">` : `<div class="missing">تعذر عرض هذا الطابق</div>`}
          ${mode === 'per-floor' ? legendTableHtml(f.id) : ''}
        </section>`;
      }
      if (mode === 'combined') {
        sheets += `<section class="sheet legend-only">
          <div class="sheet-title">${escapeHtml(projectName)} — All Floors (combined)</div>
          ${legendTableHtml('all')}
        </section>`;
      }
    } finally {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(projectName)} — Print</title>
    <style>
      @page{ size: A3 landscape; margin: 10mm; }
      *{box-sizing:border-box}
      body{font-family:Arial,sans-serif;margin:0;color:#0f172a}
      .sheet{page-break-after:always;padding:6mm 4mm}
      .sheet:last-child{page-break-after:auto}
      .sheet-title{font-size:16px;font-weight:700;margin-bottom:6mm}
      .sheet img{width:100%;height:auto;display:block;margin-bottom:6mm;max-height:52vh;object-fit:contain}
      .missing{padding:20px;color:#b91c1c;text-align:center}
      /* A clean table, not a broken one: a row is never split across a page break — if a row
         doesn't fit in what's left of the current page, the WHOLE table (or, once it's too tall
         for one page on its own, the rest of it) moves to start cleanly at the top of the next
         page instead of leaving one orphaned row under the image with a mostly-blank page after
         it. If a table is ever too long to fit on a single page, it still continues onto further
         pages — but the header row repeats at the top of each one, so every page reads as a
         proper table of its own rather than a stray continuation. */
      table.ptable{width:100%;border-collapse:collapse;page-break-inside:auto}
      table.ptable thead{display:table-header-group}
      table.ptable tr{page-break-inside:avoid;page-break-after:auto}
      table.ptable th,table.ptable td{border-bottom:1px solid #e2e8f0;padding:4px 7px;text-align:left;font-size:11px;vertical-align:middle}
      table.ptable th{color:#64748b;text-transform:uppercase;font-size:9.5px}
      table.ptable td.imgcell img{width:26px;height:26px;object-fit:cover;border-radius:5px;background:#f1f5f9}
    </style></head><body>${sheets}</body></html>`;

    const w = window.open('', '_blank');
    if (!w) { toast('المتصفح منع فتح نافذة جديدة — فعّل النوافذ المنبثقة لهذا الموقع وحاول مرة أخرى'); return; }
    w.document.open();
    w.document.write(html);
    w.document.close();
    w.addEventListener('load', () => setTimeout(() => w.print(), 400));
  }

  // ---------- CSV ----------
  // Tab-separated (not comma) so pasting this straight into Excel/Sheets drops each value into
  // its own cell — exactly like copying two columns out of a spreadsheet — rather than landing as
  // one comma-joined string in a single cell.
  // Where a code sits in the live Customize order: [group index, system index, code's own
  // index within that system's code list]. Read fresh off `systemsData` every call (not
  // hardcoded) so re-ordering groups/systems from Customize is reflected immediately, with no
  // code change needed here. A code that isn't in any system sorts after every placed code
  // that is, keeping its original (placement-order) position relative to other such codes —
  // Array#sort is stable, so that fallback ordering is preserved rather than scrambled.
  function systemOrderKey(code) {
    const groups = (systemsData && systemsData.groups) || [];
    for (let gi = 0; gi < groups.length; gi++) {
      const systems = groups[gi].systems || [];
      for (let si = 0; si < systems.length; si++) {
        const idx = (systems[si].codes || []).indexOf(code);
        if (idx !== -1) return [gi, si, idx];
      }
    }
    return [Infinity, Infinity, Infinity];
  }
  // Groups every placement by its own top-level code (qty summed across all floors, same as
  // before), and — per parent code — splits its attached accessories into the bundle vs. normal
  // buckets described above: bundleAccSum/bundleAccItems (lumped, for the parent's own merged
  // price + the separate copy-paste note) and normalAcc (code -> qty, kept as real itemized lines
  // of their own, grouped under this same parent).
  function groupPlacementsByParent() {
    const bundleSet = bundleAccessoryCodeSet();
    const parents = {};
    floors.forEach(f => f.placements.forEach(p => {
      if (!parents[p.code]) parents[p.code] = { qty: 0, bundleAccSum: 0, bundleAccItems: [], normalAcc: {} };
      const g = parents[p.code];
      g.qty += p.qty;
      const isBundle = bundleSet.has(p.code);
      (p.accessories || []).forEach(a => {
        if (a.code === SHOP_DRAWINGS_CODE) return; // never let the mandatory fixed line double up
        const c = catalogByCode[a.code];
        if (isBundle) {
          g.bundleAccSum += (c ? (parseFloat(c.price) || 0) : 0) * a.qty;
          const existing = g.bundleAccItems.find(x => x.code === a.code);
          if (existing) existing.qty += a.qty;
          else g.bundleAccItems.push({ code: a.code, name: c ? c.name : a.code, qty: a.qty });
        } else {
          g.normalAcc[a.code] = (g.normalAcc[a.code] || 0) + a.qty;
        }
      });
    }));
    return parents;
  }
  // Builds the quotation rows in order: one row per parent device (sorted by live system/Customize
  // order), immediately followed by its own "normal" accessory rows (so they sit right under their
  // device instead of being scattered by catalog order), with the two fixed "COMMISSIONING" lines
  // spliced in right after the last item of each relevant system group (only when that group
  // actually has items); then — if any bundle/enclosure device anywhere in the project has its own
  // lumped accessories — ONE combined CAMERA_ACCESSORIES_DAFTRA_CODE line (qty 1, price = the real
  // summed catalog price of every such accessory project-wide); and DETAILED SHOP DRAWINGS always
  // appended last of all, ignoring any manual placement of it on a floor. A bundle/enclosure device
  // (rack, cabinet) does NOT get its own row at all — the whole assembly shown in its placement
  // popup (the enclosure itself plus every accessory attached to it) is folded entirely into that
  // one CAMERA_ACCESSORIES_DAFTRA_CODE line's price: the enclosure's own catalog price (times its
  // placed quantity) plus the real summed catalog price of its accessories. A separate (not
  // spliced into these rows) copy-paste note per bundle device — enclosure name included, so the
  // full assembly is described — is returned via the result's `.bundleNotes`, for the export modal
  // to offer on its own.
  // A "camera system" line, for positioning CAMERA_ACCESSORIES_DAFTRA_CODE as the very last line
  // of the camera system: any code that sits in a Customize system whose label mentions "camera"
  // (Outdoor Camera 4MP, Indoor Camera 4MP, OUTDOOR CAMERA, ...), plus everything that belongs
  // to the camera system by its own catalog name wherever it is filed or however it got onto the
  // plan — the cameras themselves, the cam box (also when it was placed on its own rather than
  // as a camera's accessory), camera stands/connectors, the NVR/DVR and its hard disk.
  const CAMERA_LABEL_RE = /camera|كامير/i;
  const CAMERA_SYSTEM_NAME_RE = /\bcam(era)?s?\b|كامير|\b[nd]vr\b|hard\s*disk|\bhdd\b/i;
  function cameraCodeSet() {
    const set = new Set();
    for (const g of ((systemsData && systemsData.groups) || [])) {
      for (const s of (g.systems || [])) {
        if (CAMERA_LABEL_RE.test(s.label_ar || '')) (s.codes || []).forEach(c => set.add(c));
      }
    }
    return set;
  }
  function isCameraSystemCode(code, camSet) {
    if (camSet.has(code) || code === OUTDOOR_CAMERA_MANDATORY_ACCESSORY_CODE) return true;
    const c = catalogByCode[code];
    return !!(c && CAMERA_SYSTEM_NAME_RE.test(c.name || ''));
  }
  function quotationRows() {
    const parents = groupPlacementsByParent();
    const bundleSet = bundleAccessoryCodeSet();
    const camSet = cameraCodeSet();
    const sortByOrder = (a, b) => {
      const ka = systemOrderKey(a), kb = systemOrderKey(b);
      return ka[0] - kb[0] || ka[1] - kb[1] || ka[2] - kb[2];
    };
    const codes = Object.keys(parents).filter(c => c !== SHOP_DRAWINGS_CODE).sort(sortByOrder);
    const lightingGi = groupIndexByLabelAr('التحكم والإضاءة');
    const securityGi = groupIndexByLabelAr('الأمن والشبكات');
    const hasLighting = lightingGi !== -1 && codes.some(c => systemOrderKey(c)[0] === lightingGi);
    const hasSecurity = securityGi !== -1 && codes.some(c => systemOrderKey(c)[0] === securityGi);
    const commissioningRow = (price) => ({ code: COMMISSIONING_DAFTRA_CODE, qty: 1, price: price || '' });

    const rows = [];
    const bundleNotes = [];
    let bundleAccessoriesTotal = 0;
    let lightingDone = false, securityDone = false, lastGi = null;
    codes.forEach(code => {
      const gi = systemOrderKey(code)[0];
      if (hasLighting && !lightingDone && lastGi === lightingGi && gi !== lightingGi) {
        rows.push(commissioningRow(commissioningPrices.lighting)); lightingDone = true;
      }
      if (hasSecurity && !securityDone && lastGi === securityGi && gi !== securityGi) {
        rows.push(commissioningRow(commissioningPrices.security)); securityDone = true;
      }
      const g = parents[code];
      const cat = catalogByCode[code];
      if (bundleSet.has(code)) {
        // The whole enclosure — itself plus its accessories — is represented only inside
        // CAMERA_ACCESSORIES_DAFTRA_CODE below; it never gets a row of its own.
        const ownPrice = (cat ? (parseFloat(cat.price) || 0) : 0) * g.qty;
        bundleAccessoriesTotal += ownPrice + g.bundleAccSum;
        const parts = [`${cat ? cat.name : code} x${g.qty}`].concat(g.bundleAccItems.map(a => `${a.name} x${a.qty}`));
        bundleNotes.push({ code, qty: g.qty, name: (cat ? cat.name : code), text: parts.join(', ') });
      } else {
        rows.push({ code, qty: g.qty, price: '', kind: 'device' });
      }
      Object.keys(g.normalAcc).sort(sortByOrder).forEach(accCode => {
        rows.push({ code: accCode, qty: g.normalAcc[accCode], price: '', kind: 'acc' });
      });
      lastGi = gi;
    });
    if (hasLighting && !lightingDone) rows.push(commissioningRow(commissioningPrices.lighting));
    if (hasSecurity && !securityDone) rows.push(commissioningRow(commissioningPrices.security));
    mergeDuplicateRows(rows);
    // The lumped enclosure line closes the camera system: it goes under the LAST line that
    // belongs to that system — a camera, a camera's accessory, a cam box placed on its own, the
    // NVR, its hard disk — so that the only thing beneath it is the next system (intercom, ...)
    // or the security COMMISSIONING line. Only a project with no camera-system lines at all
    // keeps it at the end, just above the shop-drawings line.
    let afterCamerasIdx = -1;
    rows.forEach((r, i) => { if (isCameraSystemCode(r.code, camSet)) afterCamerasIdx = i + 1; });
    let bundleLineUnderCameras = false;
    if (bundleAccessoriesTotal > 0) {
      const line = { code: CAMERA_ACCESSORIES_DAFTRA_CODE, qty: 1, price: String(Math.round(bundleAccessoriesTotal * 100) / 100) };
      if (afterCamerasIdx !== -1) { rows.splice(afterCamerasIdx, 0, line); bundleLineUnderCameras = true; }
      else rows.push(line);
    }
    rows.push({ code: SHOP_DRAWINGS_CODE, qty: 1, price: '200' });
    rows.bundleNotes = bundleNotes;
    rows.bundleLineUnderCameras = bundleLineUnderCameras;
    return rows;
  }
  // One product = one line. The same code can come out several times — e.g. a CAM BOX under each
  // camera model that carries one, plus one placed on its own — so all its lines are folded into
  // a single line with the quantities added up. Where it lands: if the product is also placed as
  // a device in its own right, at that device's line (the first one); if it only ever appears as
  // an accessory, at its LAST accessory line — i.e. below every device that carries it, still
  // inside that system. The fixed service lines (COMMISSIONING per system) are never merged.
  function mergeDuplicateRows(rows) {
    const byCode = {};
    rows.forEach((r, i) => {
      if (r.code === COMMISSIONING_DAFTRA_CODE || !r.kind) return;
      (byCode[r.code] = byCode[r.code] || []).push(i);
    });
    const drop = new Set();
    Object.keys(byCode).forEach(code => {
      const idx = byCode[code];
      if (idx.length < 2) return;
      const deviceIdx = idx.find(i => rows[i].kind === 'device');
      const keep = deviceIdx !== undefined ? deviceIdx : idx[idx.length - 1];
      rows[keep].qty = idx.reduce((sum, i) => sum + (Number(rows[i].qty) || 0), 0);
      idx.forEach(i => { if (i !== keep) drop.add(i); });
    });
    for (let i = rows.length - 1; i >= 0; i--) if (drop.has(i)) rows.splice(i, 1);
  }
  function csvText() {
    return quotationRows().map(r => `${r.code}\t${r.qty}\t${r.price}`).join('\n');
  }
  // Renders the per-bundle-device copy-paste note list under the CSV textarea — each one its own
  // "Copy" action, kept entirely separate from the pasteable CSV text above (never spliced into
  // one of its rows): the engineer copies a note on its own, when needed, to paste alongside that
  // item's line in Daftra (e.g. into its description/notes field).
  function renderCsvBundleNotes(notes, underCameras) {
    const wrap = $('#csvBundleNotes');
    if (!wrap) return;
    if (!notes || !notes.length) { wrap.innerHTML = ''; wrap.classList.add('hidden'); return; }
    wrap.classList.remove('hidden');
    wrap.innerHTML = `<div class="sub" style="margin:12px 0 6px">منظومات مُدمجة بالكامل (الكابينة + ملحقاتها) ضمن بند "${CAMERA_ACCESSORIES_DAFTRA_CODE}" ${underCameras ? 'أسفل الكاميرات مباشرة' : 'في آخر الكوتيشن'} — انسخ كل ملخص على حدة عند الحاجة</div>` +
      notes.map((n, i) => `
        <div class="csv-bundle-note" data-i="${i}">
          <div class="csv-bundle-note-head"><b>${escapeHtml(n.name)}</b></div>
          <div class="csv-bundle-note-text">${escapeHtml(n.text)}</div>
          <button type="button" class="btn ghost btn-copy-bundle-note" data-i="${i}"><i class="fa-regular fa-copy"></i> نسخ</button>
        </div>`).join('');
    wrap.querySelectorAll('.btn-copy-bundle-note').forEach(btn => {
      btn.addEventListener('click', async () => {
        const n = notes[parseInt(btn.dataset.i)];
        try { await navigator.clipboard.writeText(n.text); toast('تم نسخ ملخص الملحقات'); }
        catch (e) { toast('تعذّر النسخ'); }
      });
    });
  }
  function openCsv() {
    if (READONLY) { readonlyNotice(); return; }
    const rows = quotationRows();
    $('#csvOut').value = rows.map(r => `${r.code}\t${r.qty}\t${r.price}`).join('\n');
    renderCsvBundleNotes(rows.bundleNotes, rows.bundleLineUnderCameras);
    $('#csvOverlay').classList.remove('hidden');
    renderQuotePreview(rows);
  }

  // ---------- Daftra quotation preview (inside the Export modal) ----------
  // A replica of the quotation Daftra will print from the exported rows, so the engineer can
  // check the whole thing before pasting. It is rendered from NEO LIFE's real Daftra print
  // template (daftra_preview/template.html — the same HTML/CSS/script that is installed in
  // Daftra, kept verbatim) inside an iframe: the {%...%} placeholders Daftra normally fills are
  // filled here from the same rows the CSV is built from, and the template's own script then
  // does exactly what it does in Daftra (Arabic description under the English one, SERVICE /
  // INCLUDED tags, the "Professional services" cards). If the Daftra template is ever changed,
  // replace that one file and the preview follows.
  //
  // What the tool cannot know — and so the preview cannot show — is anything typed in Daftra
  // itself after pasting: per-line discounts, a price edited by hand, the estimate number.
  // The two Daftra-only lines that are not in catalog.json (wording copied from Daftra):
  const DAFTRA_FIXED_ITEMS = {
    '000002': {
      name: 'COMMISSIONING - PROGRAMMING - INSTALLATION',
      description_en: 'Includes installation verification, configuration, and functional testing to ensure systems meet design specifications and operate as intended. Covers integration, performance checks, and handover documentation.',
      description_ar: 'تشمل التحقق من التركيب والإعداد والاختبار الوظيفي للتأكد أن الأنظمة تعمل كما صُممت، مع الربط وفحص الأداء ومستندات التسليم.',
      img: 'daftra_preview/000002.png'
    },
    '000031': {
      name: 'CAMERA ACCESSORIES',
      description_en: '...SHELF - POU- CAMERA BOX - ETC.',
      description_ar: 'ملحقات الانتركم: رفوف، علب تركيب، صناديق كاميرات وغيرها.',
      img: 'daftra_preview/000031.png'
    }
  };
  const DAFTRA_BUSINESS_LINES = ['AMAN TECHNOLOGY LLC', 'CR 1590328 · VAT IN OM1100531929', 'Muscat, Al Hail · +968 94475556'];
  const DAFTRA_VAT_RATE = 0.05;
  // The template text is inlined into the page by index.php (window.NEOLIFE_DAFTRA_TEMPLATE), so
  // the preview never waits on the network: fetched on demand, it had to queue behind the ~50MB
  // of product-photo bundles that every visitor re-downloads right after a deploy, and sat on
  // "preparing…" for as long as those took. The fetch below is only a fallback for a page that
  // somehow has no inlined copy.
  let daftraTemplatePromise = null;
  function inlineDaftraTemplate() {
    const t = window.NEOLIFE_DAFTRA_TEMPLATE;
    return (typeof t === 'string' && t.indexOf('{%items_list%}') !== -1) ? t : null;
  }
  function loadDaftraTemplate() {
    if (!daftraTemplatePromise) {
      daftraTemplatePromise = fetch(`daftra_preview/template.html?v=${BUILD_V}`)
        .then(r => { if (!r.ok) throw new Error('template ' + r.status); return r.text(); })
        .catch(e => { daftraTemplatePromise = null; throw e; });
    }
    return daftraTemplatePromise;
  }
  // Pure: template text + quotation rows + header context -> { html, warnings, total }.
  // Price of one quotation line, exactly as Daftra will show it. Shared by the preview and by the
  // project total saved with the project, so the "الملفات السابقة" list and the quotation agree.
  function quotationLine(r) {
    const cat = catalogByCode[r.code];
    // Same rule Daftra applies on paste: an explicit price in the row wins, a blank one
    // means "use the product's own price".
    const rawPrice = (r.price !== '' && r.price != null) ? r.price : (cat ? cat.price : '');
    const unit = parseFloat(rawPrice);
    const hasPrice = isFinite(unit);
    // Lines the team discounts by hand in Daftra after pasting — mirrored here so totals match
    // the real quotation: DETAILED SHOP DRAWINGS is listed at 200 and given 100%.
    const discountPct = r.code === SHOP_DRAWINGS_CODE ? 100 : 0;
    const sub = hasPrice ? unit * r.qty * (1 - discountPct / 100) : 0;
    return { unit, hasPrice, discountPct, sub };
  }
  function quotationTotals(rows) {
    const itemTotal = rows.reduce((sum, r) => sum + quotationLine(r).sub, 0);
    const vat = itemTotal * DAFTRA_VAT_RATE;
    return { itemTotal, vat, total: itemTotal + vat };
  }
  function buildDaftraPreview(tpl, rows, ctx) {
    const num = (n) => Number(n).toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
    const multiline = (t) => escapeHtml(String(t || '').replace(/\r/g, '').trim()).replace(/\n/g, '<br>');
    const warnings = [];
    let itemTotal = 0;
    const body = rows.map((r, i) => {
      const fixed = DAFTRA_FIXED_ITEMS[r.code];
      const cat = catalogByCode[r.code];
      const info = fixed || cat;
      if (!info) warnings.push(`الكود ${r.code} غير موجود في الكتالوج — سيظهر في دفترة باسمه وسعره هناك`);
      const { unit, hasPrice, discountPct, sub } = quotationLine(r);
      if (!hasPrice && r.code === COMMISSIONING_DAFTRA_CODE) warnings.push('بند COMMISSIONING بدون سعر — أدخل سعر المهندس قبل التصدير');
      else if (!hasPrice && info) warnings.push(`${info.name} (${r.code}) بدون سعر في الكتالوج`);
      else if (hasPrice && unit === 0 && info) warnings.push(`${info.name} (${r.code}) سعره صفر في الكتالوج`);
      itemTotal += sub;
      const imgSrc = fixed ? (ctx.baseUrl + fixed.img) : (cat && cat.image && imageMap[cat.image]) || '';
      return `<tr class="${i % 2 ? 'dynamic_even' : 'dynamic_odd'}">` +
        `<td class="col-1">${escapeHtml(info ? info.name : r.code)}</td>` +
        `<td class="col-2">${multiline(info && info.description_en)}</td>` +
        `<td class="col-3">${imgSrc ? `<img src="${escapeHtml(imgSrc)}" alt="">` : ''}</td>` +
        `<td class="col-4">${multiline(info && info.description_ar)}</td>` +
        `<td class="col-7">${hasPrice ? num(unit) : '—'}</td>` +
        `<td class="col-6">${escapeHtml(r.qty)}</td>` +
        `<td class="col-9">${discountPct ? discountPct + '%' : ''}</td>` +
        `<td class="col-11">${hasPrice ? num(sub) : '—'}</td></tr>`;
    }).join('');
    const vat = itemTotal * DAFTRA_VAT_RATE;
    const total = itemTotal + vat;
    const totalRow = (label, value, cls) => `<tr${cls ? ` class="${cls}"` : ''}><td style="width:415px"></td><td style="width:85px">${label}</td><td style="width:140px">${value}</td></tr>`;
    const itemsList =
      `<table id="listing_table" width="100%" border="0" cellspacing="0" cellpadding="0"><thead><tr>` +
      `<th class="col-1">Item</th><th class="col-2">Description</th><th class="col-3"></th><th class="col-4"></th>` +
      `<th class="col-7">Unit Price</th><th class="col-6">Quantity</th><th class="col-9">Discount</th><th class="col-11">Subtotal</th>` +
      `</tr></thead><tbody>${body}</tbody></table>` +
      `<table class="total-table" width="100%" border="0" cellspacing="0" cellpadding="0"><tbody>` +
      totalRow('Item Total', num(itemTotal) + ' OMR') +
      totalRow(`VAT (${Math.round(DAFTRA_VAT_RATE * 100)}%)`, num(vat) + ' OMR') +
      totalRow('Total', num(total) + ' OMR', 'total-row') +
      `</tbody></table>`;
    const business = DAFTRA_BUSINESS_LINES.concat(ctx.preparedBy ? ['Prepared by: ' + ctx.preparedBy] : []);
    const fill = {
      html_sticky_header: '', html_sticky_footer: '', custom_fields: '', footer: '',
      logo: ctx.baseUrl + 'daftra_preview/logo.png', 'logo-width': '240', 'logo-height': '106',
      business_info: business.map(escapeHtml).join('<br>'),
      label_invoice_no: 'Estimate No', invoice_number: 'PREVIEW',
      label_date: 'Estimate Date', invoice_date: escapeHtml(ctx.date),
      refund_invoice_number_condition: 'style="display:none"', refund_invoice_no_title: '', refund_invoice_number: '',
      field1: 'Bill To:', client_info: escapeHtml(ctx.client),
      label_ship: '', ship_info: '',
      items_list: itemsList
    };
    // split/join (not String#replace) so a "$" in a product description is never read as a
    // replacement pattern; any placeholder this preview has no value for is simply blanked.
    let html = tpl;
    Object.keys(fill).forEach(k => { html = html.split('{%' + k + '%}').join(fill[k]); });
    html = html.replace(/\{%[a-zA-Z0-9_\-]+%\}/g, '');
    // Measured on a real Daftra PDF (word positions in Estimate draft-2068): Daftra prints the
    // sheet with a 640px-wide content column (10px side margins), not the 600px this template
    // file would give on its own — which is what makes the description column 166px wide there.
    // Same for the totals block (415 / 85 / 140px, set inline above).
    html = html.replace('<body>', '<style type="text/css">.invoice-inner{margin:0 10px !important}</style><body>');
    return { html, warnings: Array.from(new Set(warnings)), total };
  }
  let quotePreviewRun = 0;
  async function renderQuotePreview(rows) {
    const frame = $('#quotePreviewFrame'), warnEl = $('#quotePreviewWarnings');
    if (!frame) return;
    const run = ++quotePreviewRun; // a newer render always wins over an older one still waiting
    const message = (t) => { frame.srcdoc = `<body style="font:14px sans-serif;color:#64748b;padding:28px;direction:rtl">${t}</body>`; };
    warnEl.classList.add('hidden'); warnEl.innerHTML = '';
    let tpl = inlineDaftraTemplate();
    if (!tpl) {
      message('جارٍ تجهيز المعاينة…');
      try { tpl = await loadDaftraTemplate(); }
      catch (e) { if (run === quotePreviewRun) message('تعذّر تحميل قالب الكوتيشن — أغلق النافذة وافتحها مرة أخرى.'); return; }
      if (run !== quotePreviewRun) return;
    }
    let out;
    try {
      const d = new Date(), two = (n) => String(n).padStart(2, '0');
      out = buildDaftraPreview(tpl, rows, {
        baseUrl: new URL('.', location.href).href,
        client: ($('#projectName').value || '').trim(),
        preparedBy: (($('#userChip') && $('#userChip').textContent) || '').trim(),
        date: `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()}`
      });
    } catch (e) {
      // never leave the pane stuck on a waiting message — say that it failed, and why
      console.error('quotation preview failed', e);
      message('تعذّر إنشاء المعاينة: ' + escapeHtml(e && e.message ? e.message : String(e)));
      return;
    }
    frame.srcdoc = out.html;
    if (out.warnings.length) {
      warnEl.classList.remove('hidden');
      warnEl.innerHTML = `<b><i class="fa-solid fa-triangle-exclamation"></i> راجع قبل التصدير:</b><ul>${out.warnings.map(w => `<li>${escapeHtml(w)}</li>`).join('')}</ul>`;
    }
  }

  // ---------- downloads ----------
  // On the Claude Artifacts platform, downloadsCap handles saving. On a plain
  // website (like the self-hosted copy) there is no downloadsCap, so fall back
  // to a normal browser download via a temporary <a download> link.
  function browserDownload(filename, blob) {
    const url = URL.createObjectURL(blob);
    const a = el('a'); a.href = url; a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  async function downloadBlob(filename, blob) {
    if (downloadsCap) {
      try { await downloadsCap.save({ filename, data: blob }); return true; }
      catch (e) { /* fall through to plain browser download */ }
    }
    try { browserDownload(filename, blob); return true; }
    catch (e) { return false; }
  }

  // ---------- save / load project ----------
  function u8ToB64(u8) {
    let s = ''; const chunk = 0x8000;
    for (let i = 0; i < u8.length; i += chunk) s += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
    return btoa(s);
  }
  function b64ToU8(b64) {
    const s = atob(b64); const u8 = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
    return u8;
  }
  function buildProjectPayload() {
    const srcPayload = {};
    for (const [id, s] of Object.entries(sources)) srcPayload[id] = u8ToB64(s.bytes);
    return {
      app: 'neolife-plan-placement', version: 1,
      name: $('#projectName').value || 'Untitled Project',
      sources: srcPayload,
      floors: floors.map(f => ({ id: f.id, name: f.name, srcId: f.srcId, pageNum: f.pageNum, rotation: f.rotation || 0, crop: f.crop || null, placements: f.placements, zones: f.zones || [] })),
      commissioningPrices,
    };
  }
  function applyProjectPayload(payload) {
    sources = {}; floors = []; srcCounter = 0; floorCounter = 0; currentFloorId = null;
    for (const [id, b64] of Object.entries(payload.sources || {})) {
      sources[id] = { bytes: b64ToU8(b64), pdfDoc: null };
      const n = parseInt(id.slice(1)); if (n > srcCounter) srcCounter = n;
    }
    floors = (payload.floors || []).map(f => {
      const n = parseInt(f.id.slice(1)); if (n > floorCounter) floorCounter = n;
      (f.placements || []).forEach(p => { if (!p.id) p.id = 'p' + (++placementCounter); ensureMandatoryAccessories(p); });
      (f.zones || []).forEach(z => { const zn = parseInt((z.id || 'z0').slice(1)); if (zn > zoneCounter) zoneCounter = zn; });
      return f;
    });
    commissioningPrices = Object.assign({ lighting: '', security: '' }, payload.commissioningPrices || {});
    $('#projectName').value = payload.name || 'Untitled Project';
    renderFloorTabs();
    if (floors.length) {
      $('#emptyState').classList.add('hidden');
      $('#viewport').classList.remove('hidden');
      $('#zoomCtrl').classList.remove('hidden');
      return switchFloor(floors[0].id);
    } else {
      $('#emptyState').classList.remove('hidden');
    }
    scheduleDraftSave();
  }
  async function downloadProjectLocal() {
    const payload = buildProjectPayload();
    const json = JSON.stringify(payload);
    const filename = (payload.name || 'project').replace(/[^\w\- ]+/g, '').trim() + '.neoplan.json';
    const ok = await downloadBlob(filename, new Blob([json], { type: 'application/json' }));
    toast(ok ? 'تم تنزيل نسخة محلية' : 'Download isn\'t available here — try again, or use Export CSV / Legend to keep your work');
  }
  async function loadProjectFile(file) {
    const text = await file.text();
    let payload;
    try { payload = JSON.parse(text); } catch (e) { toast('That file is not a valid project file'); return; }
    currentServerProjectId = null;
    showBusy('جارِ فتح الملف…');
    try { await applyProjectPayload(payload); } finally { hideBusy(); }
    toast('Project loaded');
  }
  function startNewProject() {
    if (floors.length && !confirm('بدء مشروع جديد سيفرغ الشاشة الحالية. إن لم تكن قد حفظت عملك على السيرفر، سيُفقد. متابعة؟')) return;
    sources = {}; floors = []; srcCounter = 0; floorCounter = 0; currentFloorId = null;
    currentServerProjectId = null;
    selectedZoneIds = new Set(); selectedMarkerId = null;
    commissioningPrices = { lighting: '', security: '' };
    closeLegendPanel();
    $('#projectName').value = 'Untitled Project';
    renderFloorTabs();
    $('#emptyState').classList.remove('hidden');
    $('#viewport').classList.add('hidden');
    $('#zoomCtrl').classList.add('hidden');
    renderFloorStats();
    scheduleDraftSave();
    toast('تم إنشاء مشروع جديد');
  }

  // ---------- server-side project storage ("الملفات السابقة") ----------
  let currentServerProjectId = null;
  // A full-screen "please wait" while a project loads, so nobody clicks on a half-loaded plan.
  function showBusy(text) {
    $('#busyText').textContent = text || 'جارِ التحميل…';
    $('#busyOverlay').classList.remove('hidden');
  }
  function hideBusy() { $('#busyOverlay').classList.add('hidden'); }

  // The quotation total (incl. VAT) of what's on screen — the figure the list shows.
  function currentQuotationTotal() {
    try { return Math.round(quotationTotals(quotationRows()).total * 1000) / 1000; } catch (e) { return null; }
  }
  async function saveProjectToServer(asCopy) {
    if (READONLY) { readonlyNotice(); return; }
    if (asCopy === true) {
      const base = ($('#projectName').value || 'Untitled Project').trim();
      const name = prompt('اسم النسخة الجديدة:', base + ' (نسخة)');
      if (name === null) return;
      $('#projectName').value = name.trim() || base + ' (نسخة)';
      currentServerProjectId = null; // saved as a new project from here on
    } else asCopy = false;
    const btn = $('#btnSaveProject');
    const origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> جارِ الحفظ...';
    try {
      const payload = buildProjectPayload();
      const res = await fetch('/projects.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: currentServerProjectId, name: payload.name, data: payload, total: currentQuotationTotal() }),
      });
      if (res.status === 401) { toast('انتهت الجلسة — يرجى تسجيل الدخول من جديد'); setTimeout(() => location.reload(), 1200); return; }
      const result = await res.json();
      if (!res.ok || !result.ok) { toast('تعذر الحفظ على السيرفر: ' + (result.error || res.status)); return; }
      currentServerProjectId = result.id;
      scheduleDraftSave(); // remember the project id in the local copy too
      toast(asCopy ? 'تم الحفظ كمشروع جديد' : 'تم الحفظ على السيرفر');
    } catch (e) {
      toast('تعذر الحفظ على السيرفر — تحقق من الاتصال وحاول مرة أخرى');
    } finally {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }
  // {text, today} — "today" (same local calendar day as now) shows just the time, in
  // green, since the date itself would be redundant; anything older shows date+time.
  function fmtProjectDate(iso) {
    try {
      const d = new Date(iso);
      const now = new Date();
      const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
      if (sameDay) {
        return { text: d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }), today: true };
      }
      return { text: d.toLocaleString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }), today: false };
    } catch (e) { return { text: iso, today: false }; }
  }
  let projectsPollTimer = null;
  let projectsListCache = []; // last list fetched from the server — filtered client-side by the search box, no re-fetch needed
  function toggleProjectsPanel() {
    if ($('#projectsPanel').classList.contains('hidden')) openProjectsPanel();
    else closeProjectsPanel();
  }
  async function openProjectsPanel() {
    $('#projectsPanel').classList.remove('hidden');
    await refreshProjectsList();
    // "Live" updates — if a teammate saves while this is open, the list picks it up
    // on its own without having to close and reopen the dropdown. Silent: this is a
    // background refresh, so it must not flash the loading spinner over the list every
    // 7 seconds (and every poll is now cheap — see the `data`-less query in projects.php).
    clearInterval(projectsPollTimer);
    projectsPollTimer = setInterval(() => refreshProjectsList(true), 7000);
  }
  function filterProjectsList(list, q) {
    q = (q || '').trim().toLowerCase();
    if (!q) return list;
    return list.filter(p => (p.name || '').toLowerCase().includes(q));
  }
  async function refreshProjectsList(silent) {
    const body = $('#projectsBody');
    if (!silent) body.innerHTML = '<div class="projects-loading"><i class="fa-solid fa-spinner fa-spin"></i> جارِ التحميل...</div>';
    try {
      const res = await fetch('/projects.php?action=list');
      if (res.status === 401) { body.innerHTML = '<div class="projects-error">انتهت الجلسة — يرجى تسجيل الدخول من جديد</div>'; return; }
      const result = await res.json();
      if (!res.ok || !result.ok) { if (!silent) body.innerHTML = '<div class="projects-error">تعذر التحميل</div>'; return; }
      projectsListCache = result.projects || [];
      renderProjectsList(filterProjectsList(projectsListCache, $('#projectsSearch').value));
    } catch (e) {
      if (!silent) body.innerHTML = '<div class="projects-error">تعذر الاتصال بالسيرفر</div>';
    }
  }
  function renderProjectsList(list) {
    const body = $('#projectsBody');
    body.innerHTML = '';
    if (!list.length) {
      body.innerHTML = `<div class="projects-empty">${projectsListCache.length ? 'لا توجد نتائج مطابقة' : 'لا توجد مشاريع محفوظة بعد'}</div>`;
      return;
    }
    list.forEach(p => {
      const when = fmtProjectDate(p.updated_at);
      const card = el('div', 'projcard');
      card.innerHTML = `
        <div class="pname">${escapeHtml(p.name)}</div>
        <div class="prow">
          <span class="ptime${when.today ? ' today' : ''}">${escapeHtml(when.text)}</span>
          <span class="pby">${escapeHtml(p.updated_by)}</span>
        </div>
        <div class="prow">${p.versions ? `<button type="button" class="pv-toggle"><i class="fa-solid fa-clock-rotate-left"></i> النسخ السابقة (${p.versions})</button>` : '<span></span>'}<span class="ptotal">${money(p.total)}</span></div>
        <div class="pversions hidden"></div>`;
      card.addEventListener('click', (e) => { if (e.target.closest('.pversions')) return; openServerProject(p.id); });
      const vt = card.querySelector('.pv-toggle');
      if (vt) vt.addEventListener('click', (e) => { e.stopPropagation(); toggleProjectVersions(p, card); });
      body.appendChild(card);
    });
  }
  async function openServerProject(id) {
    if (floors.length && !confirm('فتح مشروع آخر سيستبدل العمل الحالي في الشاشة (نسختك المحلية المحفوظة تبقى في المتصفح حتى تحفظ أو تبدأ مشروعًا جديدًا). متابعة؟')) return;
    showBusy('جارِ فتح المشروع…');
    try {
      const res = await fetch('/projects.php?action=get&id=' + encodeURIComponent(id));
      if (res.status === 401) { toast('انتهت الجلسة — يرجى تسجيل الدخول من جديد'); return; }
      const result = await res.json();
      if (!res.ok || !result.ok) { toast('تعذر فتح المشروع'); return; }
      closeProjectsPanel();
      showBusy('جارِ عرض المخطط…');
      currentServerProjectId = result.project.id;
      await applyProjectPayload(result.project.data);
      scheduleDraftSave();
      toast('تم فتح المشروع');
      // a project saved before totals followed the quotation shows a different figure in the
      // list — correct the stored total (only the total) so the list matches the quotation
      const t = currentQuotationTotal();
      if (!READONLY && t != null && Math.abs(t - (result.project.total || 0)) > 0.0005) {
        fetch('/projects.php', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: result.project.id, total: t, total_only: true }) }).catch(() => {});
      }
    } catch (e) {
      toast('تعذر فتح المشروع — تحقق من الاتصال');
    } finally {
      hideBusy();
    }
  }
  // An earlier save of a project: opened on screen as that project, so Save makes it the
  // current version again (the version it replaces is kept in the history too).
  async function openProjectVersion(projectId, vid, label) {
    if (!confirm(`فتح النسخة المحفوظة ${label}؟ ستظهر في الشاشة، ولن تصبح هي النسخة الحالية إلا إذا ضغطت Save.`)) return;
    showBusy('جارِ فتح النسخة…');
    try {
      const res = await fetch('/projects.php?action=version&vid=' + encodeURIComponent(vid));
      const result = await res.json();
      if (!res.ok || !result.ok) { toast('تعذر فتح النسخة'); return; }
      closeProjectsPanel();
      showBusy('جارِ عرض المخطط…');
      currentServerProjectId = projectId;
      await applyProjectPayload(result.version.data);
      scheduleDraftSave();
      toast(`فُتحت نسخة ${label} — اضغط Save لاعتمادها كنسخة حالية`);
    } catch (e) {
      toast('تعذر فتح النسخة — تحقق من الاتصال');
    } finally {
      hideBusy();
    }
  }
  async function toggleProjectVersions(p, card) {
    const box = card.querySelector('.pversions');
    if (!box.classList.contains('hidden')) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    box.innerHTML = '<div class="pv-loading"><i class="fa-solid fa-spinner fa-spin"></i></div>';
    try {
      const res = await fetch('/projects.php?action=versions&id=' + encodeURIComponent(p.id));
      const result = await res.json();
      const list = (result && result.versions) || [];
      if (!list.length) { box.innerHTML = '<div class="pv-empty">لا توجد نسخ سابقة بعد</div>'; return; }
      box.innerHTML = '';
      list.forEach(v => {
        const when = fmtProjectDate(v.saved_at);
        const row = el('div', 'pv-row', `<span>${escapeHtml(when.text)}</span><span class="pby">${escapeHtml(v.saved_by)}</span><span class="pv-total">${v.total != null ? money(v.total) : ''}</span><button type="button">فتح</button>`);
        row.querySelector('button').addEventListener('click', (e) => { e.stopPropagation(); openProjectVersion(p.id, v.vid, when.text); });
        box.appendChild(row);
      });
    } catch (e) { box.innerHTML = '<div class="pv-empty">تعذر تحميل النسخ</div>'; }
  }
  function closeProjectsPanel() {
    $('#projectsPanel').classList.add('hidden');
    clearInterval(projectsPollTimer);
    projectsPollTimer = null;
  }

  // ---------- draft autosave (survives refresh/close without an explicit Save) ----------
  const DRAFT_DB_NAME = 'neolife_draft_db', DRAFT_STORE = 'draft', DRAFT_KEY = 'current';
  let draftSaveTimer = null;
  function openDraftDb() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error('indexedDB unavailable')); return; }
      const req = indexedDB.open(DRAFT_DB_NAME, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore(DRAFT_STORE); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function saveDraftNow() {
    try {
      const db = await openDraftDb();
      const payload = {
        name: ($('#projectName') && $('#projectName').value) || 'Untitled Project',
        sources: Object.fromEntries(Object.entries(sources).map(([id, s]) => [id, s.bytes])),
        floors: floors.map(f => ({ id: f.id, name: f.name, srcId: f.srcId, pageNum: f.pageNum, rotation: f.rotation || 0, crop: f.crop || null, placements: f.placements, zones: f.zones || [] })),
        commissioningPrices,
        // which saved project this work is, so Save after a refresh updates it instead of
        // creating a second copy of it in "الملفات السابقة"
        serverProjectId: currentServerProjectId,
        savedAt: Date.now(),
      };
      await new Promise((resolve, reject) => {
        const tx = db.transaction(DRAFT_STORE, 'readwrite');
        tx.objectStore(DRAFT_STORE).put(payload, DRAFT_KEY);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } catch (e) { /* best effort — private browsing / quota / no indexedDB: ignore */ }
  }
  function scheduleDraftSave() {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = setTimeout(saveDraftNow, 600);
  }
  async function loadDraft() {
    try {
      const db = await openDraftDb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(DRAFT_STORE, 'readonly');
        const req = tx.objectStore(DRAFT_STORE).get(DRAFT_KEY);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch (e) { return null; }
  }
  function restoreDraftPayload(payload) {
    currentServerProjectId = payload.serverProjectId || null;
    sources = {}; floors = []; srcCounter = 0; floorCounter = 0; currentFloorId = null;
    for (const [id, bytes] of Object.entries(payload.sources || {})) {
      sources[id] = { bytes: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), pdfDoc: null };
      const n = parseInt(id.slice(1)); if (n > srcCounter) srcCounter = n;
    }
    floors = (payload.floors || []).map(f => {
      const n = parseInt(f.id.slice(1)); if (n > floorCounter) floorCounter = n;
      (f.placements || []).forEach(p => { if (!p.id) p.id = 'p' + (++placementCounter); ensureMandatoryAccessories(p); });
      (f.zones || []).forEach(z => { const zn = parseInt((z.id || 'z0').slice(1)); if (zn > zoneCounter) zoneCounter = zn; });
      return f;
    });
    commissioningPrices = Object.assign({ lighting: '', security: '' }, payload.commissioningPrices || {});
    if ($('#projectName')) $('#projectName').value = payload.name || 'Untitled Project';
    renderFloorTabs();
    if (floors.length) {
      $('#emptyState').classList.add('hidden');
      $('#viewport').classList.remove('hidden');
      $('#zoomCtrl').classList.remove('hidden');
      return switchFloor(floors[0].id);
    }
  }

  // ---------- UI binding ----------
  function bindUI() {
    $('#searchBox').addEventListener('input', (e) => renderCatalogList(e.target.value));
    $('#btnDisarm').addEventListener('click', disarm);

    $('#btnToggleCatalogMode').addEventListener('click', () => {
      catalogMode = catalogMode === 'full' ? 'systems' : 'full';
      renderSidebar();
    });

    $('#tabDevices').addEventListener('click', () => {
      sidebarMode = 'devices';
      if (zoneMode) disarmZone(); // leaving the zones tab also puts away an armed drawing tool
      zonesVisible = false;
      renderZones();
      updateSidebarTabs();
    });
    $('#tabZones').addEventListener('click', () => {
      sidebarMode = 'zones';
      zonesVisible = true;
      renderZones();
      updateSidebarTabs();
    });
    $('#btnZonesVisible').addEventListener('click', () => { zonesVisible = !zonesVisible; renderZones(); renderZonesPanel(); });
    $('#zoneToolRect').addEventListener('click', () => { if (zoneMode === 'rect') disarmZone(); else armZoneTool('rect', zoneArmedName); });
    $('#zoneToolPoly').addEventListener('click', () => { if (zoneMode === 'poly') disarmZone(); else armZoneTool('poly', zoneArmedName); });
    $('#zoneMerge').addEventListener('click', mergeSelectedZones);

    $('#btnCustomize').addEventListener('click', openCustomize);
    $('#closeCustomize').addEventListener('click', closeCustomize);
    $('#btnCloseCustomize2').addEventListener('click', closeCustomize);
    $('#customizeOverlay').addEventListener('click', (e) => { if (e.target.id === 'customizeOverlay') closeCustomize(); });
    $('#btnSaveCustomize').addEventListener('click', () => { clearTimeout(customizeSaveTimer); saveCustomize(false); });
    $('#btnAddGroup').addEventListener('click', addGroup);

    if (!pdfAvailable) {
      toast('The PDF engine failed to load from the network — plan upload is unavailable this session');
    }
    $('#btnEmptyUpload').addEventListener('click', () => { if (!pdfAvailable) { toast('PDF engine unavailable — try reloading the page'); return; } $('#fileInputFloor').click(); });
    $('#addFloorTab').addEventListener('click', () => { if (!pdfAvailable) { toast('PDF engine unavailable — try reloading the page'); return; } $('#fileInputFloor').click(); });
    $('#fileInputFloor').addEventListener('change', (e) => { openPdfPicker(e.target.files); e.target.value = ''; });
    $('#closePdfPicker').addEventListener('click', closePdfPicker);
    $('#pdfPickerCancel').addEventListener('click', closePdfPicker);
    $('#pdfPickerOverlay').addEventListener('click', (e) => { if (e.target.id === 'pdfPickerOverlay') closePdfPicker(); });
    $('#pdfPickerConfirm').addEventListener('click', confirmPdfPicker);
    initSplitEditor();
    $('#pdfPickerAll').addEventListener('click', () => {
      if (!pdfPickerItems) return;
      pdfPickerItems.forEach(item => { for (let p = 1; p <= item.numPages; p++) item.selected.add(p); });
      renderPdfPickerBody();
    });
    $('#pdfPickerNone').addEventListener('click', () => {
      if (!pdfPickerItems) return;
      pdfPickerItems.forEach(item => item.selected.clear());
      renderPdfPickerBody();
    });

    $('#btnSaveProject').addEventListener('click', () => saveProjectToServer(false));
    $('#btnSaveCopy').addEventListener('click', () => saveProjectToServer(true));
    $('#btnDownloadLocal').addEventListener('click', downloadProjectLocal);
    $('#btnLoadProject').addEventListener('click', () => $('#fileInputProject').click());
    $('#fileInputProject').addEventListener('change', (e) => { if (e.target.files[0]) loadProjectFile(e.target.files[0]); e.target.value = ''; });
    $('#projectName').addEventListener('input', scheduleDraftSave);

    $('#btnNewProject').addEventListener('click', startNewProject);
    $('#btnProjectsPanel').addEventListener('click', (e) => { e.stopPropagation(); toggleProjectsPanel(); });
    $('#closeProjectsPanel').addEventListener('click', closeProjectsPanel);
    $('#projectsSearch').addEventListener('input', (e) => renderProjectsList(filterProjectsList(projectsListCache, e.target.value)));
    // Corner dropdown, not a modal — a click anywhere outside it (and outside its toggle
    // button) closes it, same feel as any other dropdown menu.
    document.addEventListener('click', (e) => {
      const panel = $('#projectsPanel');
      if (panel.classList.contains('hidden')) return;
      if (panel.contains(e.target) || e.target.closest('#btnProjectsPanel')) return;
      closeProjectsPanel();
    });

    $('#closePopup').addEventListener('click', closePopup);
    $('#popupOverlay').addEventListener('click', (e) => { if (e.target.id === 'popupOverlay') closePopup(); });
    $('#btnCancelReplace').addEventListener('click', () => { $('#popupReplace').classList.add('hidden'); $('#popupMain').classList.remove('hidden'); });
    $('#btnCancelAccessory').addEventListener('click', () => { $('#popupAccessory').classList.add('hidden'); $('#popupMain').classList.remove('hidden'); });

    $('#btnLegend').addEventListener('click', toggleLegendPanel);
    $('#closeLegend').addEventListener('click', closeLegendPanel);
    $('#minimizeLegend').addEventListener('click', toggleLegendMinimized);
    initLegendDrag();
    document.querySelectorAll('#legendPrintMode .seg-btn').forEach(b => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#legendPrintMode .seg-btn').forEach(o => o.classList.remove('active'));
        b.classList.add('active');
      });
    });
    $('#btnPrintLegendPdf').addEventListener('click', () => {
      const mode = $('#legendPrintMode .seg-btn.active')?.dataset.mode || 'per-floor';
      printFloorsWithLegend(mode);
    });
    document.querySelectorAll('#proposalColorMode .seg-btn').forEach(b => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#proposalColorMode .seg-btn').forEach(o => o.classList.remove('active'));
        b.classList.add('active');
      });
    });
    const btnGenerateProposal = $('#btnGenerateProposal');
    if (btnGenerateProposal) btnGenerateProposal.addEventListener('click', openProposalModal);
    $('#closeProposalModal').addEventListener('click', closeProposalModal);
    $('#proposalOverlay').addEventListener('click', (e) => { if (e.target.id === 'proposalOverlay') closeProposalModal(); });
    $('#btnProposalConfirm').addEventListener('click', confirmGenerateProposal);

    // any price shown as a button (catalog list, device popup, accessory rows) opens the editor
    document.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('.price-edit-btn');
      if (!b) return;
      e.preventDefault(); e.stopPropagation();
      hideAccHoverPreview();
      openPriceEditor(b.dataset.priceCode);
    }, true);
    $('#closePriceEdit').addEventListener('click', closePriceEditor);
    $('#btnPriceCancel').addEventListener('click', closePriceEditor);
    $('#btnPriceSave').addEventListener('click', () => savePriceEdit(false));
    $('#btnPriceRestore').addEventListener('click', () => savePriceEdit(true));
    $('#peInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); savePriceEdit(false); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePriceEditor(); }
    });
    $('#priceEditOverlay').addEventListener('click', (e) => { if (e.target.id === 'priceEditOverlay') closePriceEditor(); });

    $('#btnExportCsv').addEventListener('click', openCsv);
    $('#closeCsv').addEventListener('click', () => $('#csvOverlay').classList.add('hidden'));
    $('#csvOverlay').addEventListener('click', (e) => { if (e.target.id === 'csvOverlay') $('#csvOverlay').classList.add('hidden'); });
    $('#btnCopyCsv').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText($('#csvOut').value); toast('CSV copied — paste into Daftra'); } catch (e) { toast('Could not copy'); }
    });
    $('#btnPrintQuotePreview').addEventListener('click', () => {
      const w = $('#quotePreviewFrame').contentWindow;
      if (w) { w.focus(); w.print(); }
    });
    $('#btnDownloadCsv').addEventListener('click', async () => {
      const filename = ($('#projectName').value || 'project').replace(/[^\w\- ]+/g, '').trim() + '.csv';
      const ok = await downloadBlob(filename, new Blob([$('#csvOut').value], { type: 'text/csv' }));
      toast(ok ? 'CSV downloaded' : 'Download was not completed — use Copy instead');
    });

    // zoom controls
    $('#zoomIn').addEventListener('click', () => { zoom *= 1.2; applyTransform(); updateMarkerScale(); });
    $('#zoomOut').addEventListener('click', () => { zoom /= 1.2; applyTransform(); updateMarkerScale(); });
    $('#zoomReset').addEventListener('click', fitToContainer);
    // turn the floor on screen a quarter-turn clockwise — devices and zones turn with it
    $('#rotateFloor').addEventListener('click', async () => {
      if (READONLY) { readonlyNotice(); return; }
      const floor = currentFloor();
      if (!floor) return;
      pushHistory();
      rotateFloorClockwise(floor);
      await switchFloor(floor.id);
      scheduleDraftSave();
    });
    window.addEventListener('resize', () => { if (currentFloor()) fitToContainer(); });

    const viewport = $('#viewport');
    viewport.addEventListener('wheel', (e) => {
      if (!currentFloor()) return;
      e.preventDefault();
      const stageRect = $('#stage').getBoundingClientRect();
      const mx = e.clientX - stageRect.left, my = e.clientY - stageRect.top;
      const before = zoom;
      zoom *= (e.deltaY < 0 ? 1.1 : 1 / 1.1);
      zoom = Math.min(Math.max(zoom, 0.05), 8);
      // keep point under cursor stable
      panX = mx - ((mx - panX) * (zoom / before));
      panY = my - ((my - panY) * (zoom / before));
      applyTransform();
      scheduleMarkerScaleUpdate();
    }, { passive: false });

    // click-to-place / drag-to-pan
    let dragging = false, dragStart = null, movedFar = false;
    viewport.addEventListener('mousedown', (e) => {
      if (zoneMode) { handleZoneMouseDown(e); return; }
      if (e.target.closest('.marker') || e.target.closest('.zone-shape')) return;
      if (zoneVertexEdit) { zoneVertexEdit = null; renderZones(); } // clicking empty space exits corner-edit mode
      dragging = true; movedFar = false;
      dragStart = { x: e.clientX, y: e.clientY, panX, panY };
    });
    viewport.addEventListener('mousemove', (e) => {
      if (!zoneMode) return;
      if (zoneMode === 'rect' && !zoneRectStart) return;
      if (zoneMode === 'poly' && !(zonePolyPoints && zonePolyPoints.length)) return;
      const pc = pageCoordsFromEvent(e);
      renderZoneDraftPreview({ x: clamp01(pc.x), y: clamp01(pc.y) });
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - dragStart.x, dy = e.clientY - dragStart.y;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) movedFar = true;
      if (movedFar && !armedCode) { panX = dragStart.panX + dx; panY = dragStart.panY + dy; applyTransform(); }
    });
    window.addEventListener('mouseup', (e) => {
      if (!dragging) return;
      dragging = false;
      if (!movedFar && armedCode && currentFloor()) {
        const pc = pageCoordsFromEvent(e);
        if (!pc.inBounds) return;
        pushHistory();
        const floor = currentFloor();
        const newPlacement = { id: 'p' + (++placementCounter), code: armedCode, qty: 1, x: pc.x, y: pc.y };
        ensureMandatoryAccessories(newPlacement);
        floor.placements.push(newPlacement);
        renderMarkers(); renderFloorStats(); scheduleDraftSave();
      }
    });

    // drag an already-placed marker to reposition it, without deleting/replacing it
    window.addEventListener('mousemove', (e) => {
      if (!markerDrag) return;
      const dx = (e.clientX - markerDrag.startX) / zoom;
      const dy = (e.clientY - markerDrag.startY) / zoom;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) markerDrag.moved = true;
      if (READONLY) return; // view-only: markers never move
      if (markerDrag.moved && pageNaturalW && pageNaturalH) {
        const nx = Math.min(Math.max(markerDrag.startPx + dx / pageNaturalW, 0), 1);
        const ny = Math.min(Math.max(markerDrag.startPy + dy / pageNaturalH, 0), 1);
        markerDrag.placement.x = nx;
        markerDrag.placement.y = ny;
        markerDrag.g.dataset.nx = nx; markerDrag.g.dataset.ny = ny;
        markerDrag.g.setAttribute('transform', `translate(${nx * pageNaturalW},${ny * pageNaturalH}) scale(${markerScale})`);
      }
    });
    window.addEventListener('mouseup', (e) => {
      if (!markerDrag) return;
      const md = markerDrag;
      markerDrag = null;
      md.g.classList.remove('dragging');
      if (READONLY) { if (!md.moved) openPopup(md.floor, md.placement); return; }
      if (md.moved) {
        pushHistory(md.historySnap);
        renderMarkers(); renderFloorStats(); scheduleDraftSave();
      } else {
        openPopup(md.floor, md.placement);
      }
    });

    // Alt+drag an existing zone shape to duplicate it
    window.addEventListener('mousemove', (e) => {
      if (!zoneCloneDrag) return;
      const dx = (e.clientX - zoneCloneDrag.startX) / zoom / pageNaturalW;
      const dy = (e.clientY - zoneCloneDrag.startY) / zoom / pageNaturalH;
      if (Math.abs(dx) > 0.001 || Math.abs(dy) > 0.001) zoneCloneDrag.moved = true;
      if (zoneCloneDrag.moved) {
        renderZoneClonePreview(zoneCloneDrag.shapes.map(ring => ring.map(p => ({ x: clamp01(p.x + dx), y: clamp01(p.y + dy) }))));
      }
    });
    window.addEventListener('mouseup', (e) => {
      if (!zoneCloneDrag) return;
      const zc = zoneCloneDrag;
      zoneCloneDrag = null;
      renderZoneClonePreview(null);
      if (zc.moved) {
        const dx = (e.clientX - zc.startX) / zoom / pageNaturalW;
        const dy = (e.clientY - zc.startY) / zoom / pageNaturalH;
        const shapes = zc.shapes.map(ring => ring.map(p => ({ x: clamp01(p.x + dx), y: clamp01(p.y + dy) })));
        const name = nextZoneName(zc.floor, zc.baseName);
        pushHistory();
        const zone = { id: 'z' + (++zoneCounter), name, shapes };
        zc.floor.zones = zc.floor.zones || [];
        zc.floor.zones.push(zone);
        selectedZoneIds = new Set([zone.id]);
        renderZones(); renderZonesPanel(); scheduleDraftSave();
        toast(`تم إنشاء نسخة: ${name}`);
      }
    });

    // Plain drag (no Alt) on an existing zone moves the whole thing to a new spot
    window.addEventListener('mousemove', (e) => {
      if (!zoneShapeDrag) return;
      const dx = (e.clientX - zoneShapeDrag.startX) / zoom / pageNaturalW;
      const dy = (e.clientY - zoneShapeDrag.startY) / zoom / pageNaturalH;
      if (Math.abs(dx) > 0.001 || Math.abs(dy) > 0.001) zoneShapeDrag.moved = true;
      if (zoneShapeDrag.moved && !READONLY) {
        zoneShapeDrag.zone.shapes = zoneShapeDrag.startShapes.map(ring => ring.map(p => ({ x: p.x + dx, y: p.y + dy })));
        renderZones();
      }
    });
    window.addEventListener('mouseup', () => {
      if (!zoneShapeDrag) return;
      const moved = zoneShapeDrag.moved;
      const snap = zoneShapeDrag.historySnap;
      zoneShapeDrag = null;
      if (moved) { pushHistory(snap); scheduleDraftSave(); }
    });

    // Drag a corner/vertex handle (double-click a zone first) to reshape it
    window.addEventListener('mousemove', (e) => {
      if (!vertexDrag) return;
      const dx = (e.clientX - vertexDrag.startX) / zoom / pageNaturalW;
      const dy = (e.clientY - vertexDrag.startY) / zoom / pageNaturalH;
      vertexDrag.zone.shapes[vertexDrag.ri][vertexDrag.pi] = {
        x: clamp01(vertexDrag.startPoint.x + dx), y: clamp01(vertexDrag.startPoint.y + dy)
      };
      renderZones();
    });
    window.addEventListener('mouseup', () => {
      if (!vertexDrag) return;
      const snap = vertexDrag.historySnap;
      vertexDrag = null;
      pushHistory(snap);
      scheduleDraftSave();
    });

    function overlayOpen() {
      // Note: #legendPanel and #projectsPanel are deliberately NOT included here — they're
      // non-blocking docked panels, not modals, so shortcuts/pan/zoom/placement should keep
      // working while either is open.
      return !$('#popupOverlay').classList.contains('hidden') ||
             !$('#csvOverlay').classList.contains('hidden') ||
             !$('#customizeOverlay').classList.contains('hidden') ||
             !$('#pdfPickerOverlay').classList.contains('hidden');
    }
    document.addEventListener('keydown', (e) => {
      const active = document.activeElement;
      const typing = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable);
      if (READONLY && e.key !== 'Escape') return; // no editing shortcuts for a view-only account

      // Ctrl/Cmd+Z = undo, Ctrl/Cmd+Y (or Ctrl/Cmd+Shift+Z) = redo — placements & zones only.
      if (!typing && (e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
        return;
      }
      if (!typing && (e.ctrlKey || e.metaKey) && (e.key === 'y' || e.key === 'Y')) {
        e.preventDefault();
        redo();
        return;
      }

      if (e.key === 'Escape') {
        shortcutBuf = '';
        if (zoneVertexEdit) { zoneVertexEdit = null; renderZones(); return; }
        if (zoneMode === 'poly' && zonePolyPoints && zonePolyPoints.length) { cancelZoneDraft(); return; }
        if (zoneMode) { disarmZone(); return; }
        if (selectedZoneIds.size) { selectedZoneIds = new Set(); renderZones(); renderZonesPanel(); return; }
        if (armedCode) disarm();
        else if (!$('#popupOverlay').classList.contains('hidden')) closePopup();
        else if (!$('#pdfPickerOverlay').classList.contains('hidden')) closePdfPicker();
        else if (!$('#projectsPanel').classList.contains('hidden')) closeProjectsPanel();
        else if (legendPinned) closeLegendPanel();
        return;
      }
      // Delete/Backspace while a zone is selected (and not typing in a field) removes it immediately
      if (!typing && !overlayOpen() && (e.key === 'Delete' || e.key === 'Backspace') && selectedZoneIds.size) {
        e.preventDefault();
        const floor = currentFloor();
        if (floor) {
          const ids = Array.from(selectedZoneIds);
          if (zoneVertexEdit && ids.includes(zoneVertexEdit)) zoneVertexEdit = null;
          ids.forEach(id => deleteZone(id));
        }
        return;
      }
      if (!typing && zoneMode === 'poly' && e.key === 'Enter') { e.preventDefault(); finalizePolygon(); return; }
      if (typing || overlayOpen()) return;
      if (/^[a-zA-Z]$/.test(e.key)) handleZoneShortcutKey(e.key.toUpperCase());
    });
  }


  // =====================================================================================
  // ---------- Smart Home Proposal generator (client-facing branded PDF) ----------------
  // Builds the branded multi-page proposal document straight from THIS project's own live
  // data: systems.json's categorisation (rolled up into 12 client-facing categories below),
  // every placed device, and the rooms/zones they were dropped into (zoneForPoint, same as
  // the legend). Opens it in a new window and triggers print — the same pattern already
  // used by printFloorsWithLegend() for the A3 legend PDF.
  // =====================================================================================
  const PROPOSAL_LOGO_WHITE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAfQAAAA1CAYAAAC3FRkvAAAJzklEQVR4Xu3diXKbOAAGYGMb30eSvv8jNonv2+yIFS5gCXRLwP/NdLazjQ2SiX90IEVJkvQAuuR+f/SGw0HthX+93aJRHLe+an63u97HallbH8fTOZpNJ97r4/F49gaDfu35OhQ5PFbB8XTuzaaTYOri+3cbfX2sfFVH50UIdOgYlS8/b1/YDjSxPlTO2Tbn10iANzZ5zusDer0+KgEAGiTEMO8djifnVXi93ZwfE8KGQAcA0HS+XDXfAUAfAh0AAKAFhr1eoQtLZtxDputL5n3BEtJFN4pj0c8NnxkAQIPIttBJGGR/ZKi+zqf8OVf+ncw0DdX+cCSnlp6/RJi/XlO64QMAgECJBrrJL3aT72Wa0o0HfWwkfa2PyTEsdEwvWcxnoi3yKiF/ZgAAIDjLvTIQNrs96Zrl/akLiVAYC6z5bJq+189m57NsyWQ8MhHkZcl2f/BZLgAA4OC20Hf7V1ctyyvA18tFVeXmg57FRujIqAvyqpuV7N+YPtfpQh1Oy0fDtu6YImXijp+vFnPn5QII3Xg0Cv0UoQOYgU66a5eL967aw/FUGWI1eK9NyMpdHvCCr+4mpCz9+dP5wgtBVwGY0LCtvAGTqOe6z7ruxgGgMxbzaWfKWud3u5P5ngGDyEpx+S/m7INgfVmb/pDKxzD9/jxVQW6Ki2PkMY93vlyjydhYy8F1mWzhlaOKq2vTh6bVh8r52ubl+jidL73pZIz6gBdWC91FmJP1tMu/BC4uTFehVNVaN4oOjbCYDHPCWZkALBAdalL5uaZRKaPMa7x7Pp/kHPKTnAt/p/+uhfYsc49hYln1yzVdsIh5jO/fTa98jHKgOwlzYjgcpC3IUo1aC3XOSk513co6ou3+wAtBY1hDIxXhqwuhDgBBI0HX71dv3kP+XTNwk7oNnqIo0s2zZDziT27++lgn5Bj5ctQ9tmY1kAx2B9dizPq2WjZitZizzkv3Q85zdgOWY73eAExycWMNYdhs92nQiZwNCcPb7S7yowXbndSTPkLnUkZ2QBSVv3HgBnrFJC/TXLTSC5X6s3E6aeMtAA090vZ2odzud1dhyzqO0oULAGAC6UZfrxZS30NxPEwk1+FPVsv0SR8ZyeMhNfE7EdnOuCRtqXMDfToZy5ywFtd30J/rpdb5KigEIH2kzbh4SFbydeYt1OmqdAAAztV1s/OQ3lvBFrFskL8MBgOh1+oMA5CWOjPQGRPWrCp3Tf/92Zg8nq/Z9Db56GqvZWhVOgAAKTpBSNAWcbLbH9KJaLf7Pf1TmpRmne64O7NJRyas+fTnMx0DcdV97AopTz6ITZbRV12VywQA4JxuEGaW/y+c1Vh1k+JcshFKrWudk7vGwDX6FwIAoKlYgW4jWKUZmjgWGu26jYfD0G5StMsEAAD6QmqhF9iaOBYSwYkYAAAmcRdDqVqMpfRvQdnu7K/50QRBBfrz+bTW2qPr0AdF4dGEpkC3OwSjYo8DUBfU7/hqyVzzQ9rxdI5oDqWLjpEJ4i5vFujupcrKgW4tUEX0++buLx6PdOm/l/mslZsneP28ckI5DwCeoAKoDSqWnW6iNMBn00khh8gEcXqzEJGwVy3Y9+9W6LU1u5dW2h+OkbkEDcz+mG7/2ir7w6lV5QFwTKZL+e1nsc5CEWfZaZ+EQrPs8XjbV4SJhP3tprZ419fHSrheGEuiC1nMZ9zd1nzK30krfUCU8OQxcqfp8eKUKaNwmTwI+dzyVFpqMp9R0zStPlTO16RgroVAdlsLpj4I0jM7GFSv4174MkjIcuhyRSDLxZIV5iQuKrkD9HrKxwi6ha67WAAAgEkt62ZuncEgjTTRAJUOcyKOhzKLr4meSwE5xvlyEX3t6+eCDnRXz1xL3qABQEd57MkDORGv6/p6u6Xj5XJvV0QXX4t4e548HukEb61jTMbp8uvcSXm5yXsvQQd6eWKbLWTsgVZ+9iG4/C8AABhGd/N8+y4fxfHbkUhvMBnC4D22t9ntmXlE9zx5OwbtKSggxyBLy1Ydg7VPezYpr5xRrEnkgQe61A41rSc6UxIAAMSRpWOnkzF3XHy9XCRkbJ4EuwoS1OQYVUvLkmOQDWZ0Jl8GHegysw7KdJ/nC5HL/eMBADpCOGpI6MrWSbqtaV98op7OJldhB3oiXXcvi1najd4q5LEJAIBAaI0RB0IlZNJd2USQfdAVN45ROa+wA10HawyjbVS7f0y73zE0At3QomEvE/OEGk1n0jXtOq8L3UR0H3SWzVa+ez/oFrphdZXfOCrdPzYMh4OmPIMOoEVmgZCAtaFlrc3QI4jpAkTH4zk9H3qTkC1KpGW9ku/eZ+6HDgAA0GZfHytjjbzZbJK+Vzz0G6ldaqG3ReHu+nD0vhyssV8KAMs6380M7db2QC93LYUSPvl1orXMZ9NQypRBdx6ECNcltF7bAz1ExgP478/GVzmNlwXAtN3+iDCHTuhCoIfaSidUv2gKr/vzuQ4iWLf7g2p5AKzB0s7AQpeA1bI/nJjDOJfrVfu78O/PRvo9uhDobzw+7mUzeG2+N8vb8VaLudYvR8Bc1y0AWMZaAlYU2XucNMgW8ynzJePRKG2wkd3cRN+z7M/nWvqlXQn0QqX6eNzrZ7MrfDi8Rf0lsC4UV8HDOo7yhdsQ+XkPRv7ucagEAP7fblX6e4uEOd3/oxbZmlVlf3PVG4GuBDorQF2FX+pzvSwcjy7qr8tHqDuttzYLZagEuuV8uXarwBXIAmT3+0Mq1EXDPEOW7JbYCjUdupTdoz3TmUDnBGjiYEc31iIDUhdQFc6EH1uhy3tfY+Xpmuvt1rUig2eT8chIDxNv17CmXdPZVqgCH0s2Xi4t2wpV4IWRztBlZwKdeqtQsoMOvTBtsN41vVxw16xPDN6JV9WRyEUKHDr7FQCEaBTHthoUtqWBTcfHX1j7jmt4O8b37yYba9f+LvW7rI0fpNJYFxz5f9oVSrluyTLLRO/ECZ1yVf1y6rwvAEBwaJf667uNte+4rvwxvj7kJ7/xdK2FnuEFkc6CL3Wv5R3TlKjisTGVXoi619guDwAASOhqoGet1qpQqgtoQuRnlMddZNGxF9Ey1Y2jMdExe4Q5AEBguhzoGZHA5YVfHV/BFxl4LI4lqhizBwAAjxDo/4gEu4jsfXyFeYrO6n+b4KHIVN0AAIAlQQf6cDCwVOxK+UCuDeUdXTGITjyr/XnXcpMvosv1JnR+v9udVB0AAIB/ZLq8/7MAcCeoC56s+UyXifRFpT6Ebgwtadr5WnM6X0hPnEp9uODzGumsoFvoAG0XD+O2F9Eo7Jz2Tzzs4lPHUAWBDp2isq6yTf2+34ZMeRENAV5PGJMy/6ErnIXI6zXSZf8B2ECq95ISKEMAAAAASUVORK5CYII=';
  const PROPOSAL_LOGO_NAVY = 'data:image/png;base64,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';

  // 12 client-facing categories, each rolled up from one or more systems.json "systems" ids.
  // A system id not listed here (or a code not filed under any system yet) is left out of
  // the proposal — same philosophy as the legend's "organized systems" rule.
  const PROPOSAL_CATEGORIES = [
      {
          "key": "lighting",
          "group": "knx",
          "label": {
              "ar": "الإضاءة والمفاتيح الذكية",
              "en": "Lighting & Smart Switches"
          },
          "icon": "<path d=\"M9 21h6v-1H9v1zm3-19a6 6 0 00-3.4 10.9c.6.4.9 1.1.9 1.9v.2h5v-.2c0-.8.3-1.5.9-1.9A6 6 0 0012 2z\"/>",
          "systems": [
              "sys_cl_4gang_a",
              "sys_cl_g32",
              "sys_cl_4gang_b",
              "sys_cl_g31"
          ]
      },
      {
          "key": "fans_heaters",
          "group": "knx",
          "label": {
              "ar": "المراوح والسخانات",
              "en": "Fans & Water Heaters"
          },
          "icon": "<path d=\"M12 2a4 4 0 00-4 4c0 1.9 1.2 3 2 3.5L12 12l2-2.5c.8-.5 2-1.6 2-3.5a4 4 0 00-4-4zM4 12a4 4 0 004 4c1.9 0 3-1.2 3.5-2L12 12l-2.5-2c-.5-.8-1.6-2-3.5-2a4 4 0 00-4 4zm16 0a4 4 0 00-4-4c-1.9 0-3 1.2-3.5 2L12 12l2.5 2c.5.8 1.6 2 3.5 2a4 4 0 004-4zM12 22a4 4 0 004-4c0-1.9-1.2-3-2-3.5L12 12l-2 2.5c-.8.5-2 1.6-2 3.5a4 4 0 004 4z\"/>",
          "systems": [
              "sys_cl_waterheater"
          ]
      },
      {
          "key": "curtains",
          "group": "knx",
          "label": {
              "ar": "التحكم بالستائر",
              "en": "Curtain Control"
          },
          "icon": "<path d=\"M4 5h16v12H4z\" opacity=\".3\"/><path d=\"M8 20h8M9 17v3M15 17v3\" stroke=\"currentColor\" stroke-width=\"1.6\" fill=\"none\"/>",
          "systems": [
              "sys_cl_curtain",
              "sys_cl_curtaintrack"
          ]
      },
      {
          "key": "ac",
          "group": "knx",
          "label": {
              "ar": "التحكم بالتكييف",
              "en": "AC Control"
          },
          "icon": "<path d=\"M12 3v4M12 17v4M3 12h4M17 12h4\" stroke=\"currentColor\" stroke-width=\"1.6\"/><circle cx=\"12\" cy=\"12\" r=\"5\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.6\"/>",
          "systems": [
              "sys_cl_screenthermo",
              "sys_cl_thermo",
              "sys_cl_ir22"
          ]
      },
      {
          "key": "motion",
          "group": "knx",
          "label": {
              "ar": "حساسات الحركة والسلامة",
              "en": "Motion & Safety Sensors"
          },
          "icon": "<path d=\"M12 2a10 10 0 00-7 17l2-2a7 7 0 1110 0l2 2a10 10 0 00-7-17z\"/><circle cx=\"12\" cy=\"12\" r=\"2.3\"/>",
          "systems": [
              "sys_cl_motionsensor",
              "sys_cl_gassensor",
              "sys_cl_smokesensor"
          ]
      },
      {
          "key": "lock",
          "group": "knx",
          "label": {
              "ar": "القفل الذكي للباب الرئيسي",
              "en": "Smart Main Door Lock"
          },
          "icon": "<path d=\"M6 10V8a6 6 0 1112 0v2\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.6\"/><rect x=\"5\" y=\"10\" width=\"14\" height=\"10\" rx=\"2\"/>",
          "systems": [
              "sys_cl_sl50lock"
          ]
      },
      {
          "key": "gate",
          "group": "knx",
          "label": {
              "ar": "التحكم بالبوابات الخارجية",
              "en": "Outdoor Gate Control"
          },
          "icon": "<path d=\"M3 21V5l9-2 9 2v16\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.6\"/><path d=\"M12 3v18M3 21h18\" stroke=\"currentColor\" stroke-width=\"1.6\"/>",
          "systems": [
              "sys_sn_strikerlock"
          ]
      },
      {
          "key": "screens",
          "group": "knx",
          "label": {
              "ar": "الشاشات ولوحات التحكم",
              "en": "Control Screens & Keypads"
          },
          "icon": "<rect x=\"5\" y=\"3\" width=\"14\" height=\"18\" rx=\"2\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.6\"/><line x1=\"10\" y1=\"19\" x2=\"14\" y2=\"19\" stroke=\"currentColor\" stroke-width=\"1.6\"/>",
          "systems": [
              "sys_cl_hypanel8",
              "sys_cl_hypanel10",
              "sys_cl_hypanel12"
          ]
      },
      {
          "key": "surveillance",
          "group": "elv",
          "label": {
              "ar": "نظام المراقبة",
              "en": "CCTV Surveillance"
          },
          "icon": "<path d=\"M4 7h3l1.5-2h7L17 7h3a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1V8a1 1 0 011-1z\"/><circle cx=\"12\" cy=\"13\" r=\"3\"/>",
          "systems": [
              "sys_sn_outdoorcam4mp",
              "sys_sn_outdoorcam8mp",
              "sys_sn_indoorcam4mp"
          ]
      },
      {
          "key": "intercom",
          "group": "elv",
          "label": {
              "ar": "الاتصال الداخلي الذكي",
              "en": "Smart IP Intercom"
          },
          "icon": "<rect x=\"7\" y=\"3\" width=\"10\" height=\"18\" rx=\"2\"/><circle cx=\"12\" cy=\"8\" r=\"1.3\"/>",
          "systems": [
              "sys_sn_outdoorintercom",
              "sys_sn_screenintercom"
          ]
      },
      {
          "key": "wifi",
          "group": "elv",
          "label": {
              "ar": "تغطية الواي فاي",
              "en": "Wi-Fi Coverage"
          },
          "icon": "<path d=\"M3 9a13 13 0 0118 0\" fill=\"none\" stroke-width=\"1.6\" stroke=\"currentColor\"/><path d=\"M6.5 12.5a8 8 0 0111 0\" fill=\"none\" stroke-width=\"1.6\" stroke=\"currentColor\"/><circle cx=\"12\" cy=\"17\" r=\"1.4\"/>",
          "systems": [
              "sys_sn_accesspoint",
              "sys_sn_wallaccesspoint"
          ]
      },
      {
          "key": "sound",
          "group": "elv",
          "label": {
              "ar": "النظام الصوتي",
              "en": "Sound System"
          },
          "icon": "<path d=\"M9 18V6l10-2v12\"/><circle cx=\"6.5\" cy=\"18\" r=\"2.4\"/><circle cx=\"16.5\" cy=\"16\" r=\"2.4\"/>",
          "systems": [
              "sys_sn_amplifier",
              "sys_sn_speaker"
          ]
      }
  ];
  const proposalCategoryBySystemId = {};
  PROPOSAL_CATEGORIES.forEach(c => c.systems.forEach(sid => { proposalCategoryBySystemId[sid] = c.key; }));

  function proposalSystemIdForCode(code) {
    const groups = (systemsData && systemsData.groups) || [];
    for (const g of groups) {
      for (const s of (g.systems || [])) {
        if ((s.codes || []).includes(code)) return s.id;
      }
    }
    return null;
  }
  function proposalCategoryForCode(code) {
    const sid = proposalSystemIdForCode(code);
    return sid ? proposalCategoryBySystemId[sid] : null;
  }

  // Walks every floor's placements, resolves each to a category + room (via zoneForPoint,
  // the same lookup the legend uses), and totals everything project-wide.
  function buildProposalData(clientName, lang, svcInput) {
    const svc = svcInput || {};
    const catTotals = {}, catPrice = {}, catItems = {};
    PROPOSAL_CATEGORIES.forEach(c => { catTotals[c.key] = 0; catPrice[c.key] = 0; catItems[c.key] = {}; });
    const matrix = [];
    let grandTotal = 0;
    const addItem = (cat, code, qty, price, name) => {
      if (!catItems[cat][code]) catItems[cat][code] = { code, name, price, qty: 0 };
      catItems[cat][code].qty += qty;
    };
    floors.forEach(floor => {
      const roomsMap = {};
      const zoneOrder = (floor.zones || []).map(z => z.name);
      (floor.placements || []).forEach(p => {
        const cat = proposalCategoryForCode(p.code);
        if (cat) {
          const c = catalogByCode[p.code];
          const price = c && c.price ? (Number(c.price) || 0) : 0;
          catTotals[cat] += p.qty;
          catPrice[cat] += price * p.qty;
          grandTotal += price * p.qty;
          addItem(cat, p.code, p.qty, price, c ? c.name : p.code);
          const z = zoneForPoint(floor, p.x, p.y);
          const zoneName = z ? z.name : (lang === 'en' ? 'Unassigned' : 'غير مخصص');
          if (!roomsMap[zoneName]) roomsMap[zoneName] = {};
          roomsMap[zoneName][cat] = (roomsMap[zoneName][cat] || 0) + p.qty;
        }
        // Accessories attached to this placement (brackets, converters, etc.) count toward
        // the same category's price/total — they're billable extras of the parent device —
        // but aren't broken out as their own room-matrix cells, same simplification the
        // legend's own "+N accessories" badge already makes.
        (p.accessories || []).forEach(a => {
          const accCat = proposalCategoryForCode(a.code) || cat;
          if (!accCat) return;
          const ac = catalogByCode[a.code];
          const accPrice = ac && ac.price ? (Number(ac.price) || 0) : 0;
          catPrice[accCat] += accPrice * a.qty;
          grandTotal += accPrice * a.qty;
          addItem(accCat, a.code, a.qty, accPrice, ac ? ac.name : a.code);
        });
      });
      const roomNames = Object.keys(roomsMap).sort((a, b) => {
        const ia = zoneOrder.indexOf(a), ib = zoneOrder.indexOf(b);
        if (ia === -1 && ib === -1) return a.localeCompare(b);
        if (ia === -1) return 1;
        if (ib === -1) return -1;
        return ia - ib;
      });
      if (roomNames.length) {
        matrix.push({ floorName: floor.name, rows: roomNames.map(name => ({ zoneName: name, counts: roomsMap[name] })) });
      }
    });
    // Flat, project-level professional-services charges (shop drawings, KNX/ELV commissioning)
    // — not tied to any room or system, so they don't belong in catTotals/catPrice/the matrix.
    // Commissioning only makes sense (and is only offered in the modal) for a system group the
    // project actually uses; shop-drawings' price comes from the catalog, commissioning's is
    // typed in per project by the engineer, so it's taken as-is from the caller.
    const hasKnx = PROPOSAL_CATEGORIES.some(c => c.group === 'knx' && catTotals[c.key] > 0);
    const hasElv = PROPOSAL_CATEGORIES.some(c => c.group === 'elv' && catTotals[c.key] > 0);
    const services = [];
    if (svc.shopDrawings) {
      const sd = catalogByCode['86881'];
      const price = sd && sd.price ? (Number(sd.price) || 0) : 200;
      services.push({ key: 'svcShopDrawings', price });
      grandTotal += price;
    }
    if (hasKnx && svc.commissionKnx > 0) {
      services.push({ key: 'svcCommissionKnx', price: svc.commissionKnx });
      grandTotal += svc.commissionKnx;
    }
    if (hasElv && svc.commissionElv > 0) {
      services.push({ key: 'svcCommissionElv', price: svc.commissionElv });
      grandTotal += svc.commissionElv;
    }
    const vat = grandTotal * 0.05;
    return {
      clientName: clientName || '', lang: (lang === 'en' ? 'en' : 'ar'), catTotals, catPrice, catItems, matrix, services,
      subtotal: grandTotal, vat, total: grandTotal + vat, date: new Date()
    };
  }

  function propEsc(s) { return escapeHtml(String(s == null ? '' : s)); }
  function propMoney(n) { return (Math.round(n * 1000) / 1000).toFixed(3); }
  function propEnDate(d) {
    const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
    return `${String(d.getDate()).padStart(2, '0')} ${months[d.getMonth()]} ${d.getFullYear()}`;
  }

  function proposalCss() {
    return `
  :root{
    --navy:#14213D; --navy2:#0D1830; --gold:#D4A84B; --goldL:#E8C878;
    --pale:#F1E6CC; --paper:#FAF7F0; --ink:#1f2937; --gray:#8d93a3; --line:#eceef2;
  }
  *{box-sizing:border-box}
  body{margin:0;background:#dfe3e9;font-family:'IBM Plex Sans Arabic','Plus Jakarta Sans',sans-serif;color:var(--ink)}
  .notice{max-width:900px;margin:22px auto 0;background:#fffbea;border:1px solid #f3dd9a;color:#7a5b06;padding:12px 18px;border-radius:10px;font-size:13.5px;text-align:center}
  .pagewrap{max-width:900px;margin:0 auto;padding:30px 0 80px}
  .sheet{width:210mm;min-height:297mm;margin:28px auto;background:#fff;box-shadow:0 10px 40px rgba(15,23,42,.18);position:relative;overflow:hidden}
  /* unicode-bidi:isolate (not display:inline-block) keeps this class LTR-correct on plain
     spans while leaving table cells (devtbl's name/code columns) as real table-cell boxes —
     inline-block on a <td> pulls it out of the column grid and shifts every cell after it. */
  .en{font-family:'Plus Jakarta Sans',sans-serif;direction:ltr;unicode-bidi:isolate}
  .pagefoot{position:absolute;bottom:12mm;left:18mm;right:18mm;display:flex;justify-content:space-between;align-items:center;font-size:9.5px;color:var(--gray)}

  .logo{display:inline-flex;align-items:center;gap:7px}
  .logo .ic{width:18px;height:18px;border-radius:50%;background:radial-gradient(circle at 35% 30%,var(--goldL),var(--gold));flex:0 0 auto}
  .logo .wd{font-family:'Plus Jakarta Sans',sans-serif;font-weight:600;font-size:13px;color:var(--gray);direction:ltr}
  .logo .wd b{color:var(--navy);font-weight:800}
  .logo.white .wd{color:rgba(255,255,255,.65)}
  .logo.white .wd b{color:#fff}
  .logo-block{display:flex;flex-direction:column;align-items:flex-end}
  .logo-tagline{font-family:'Plus Jakarta Sans',sans-serif;font-size:10px;letter-spacing:.16em;color:rgba(255,255,255,.45);margin-top:6px;direction:ltr}
  .logo-tagline.dark{color:var(--gray)}

  /* ===== CLIENT CARD (prominent, on cover) ===== */
  .client-card{position:absolute;z-index:3;left:20mm;right:20mm;bottom:40mm;background:#fff;border-radius:8px;
    box-shadow:0 20px 50px rgba(0,0,0,.35);padding:14px 20px;display:flex;align-items:center;justify-content:space-between}
  .client-card .lbl{font-family:'Plus Jakarta Sans',sans-serif;font-size:10.5px;letter-spacing:.13em;color:var(--gold);font-weight:700}
  .client-card .name{font-size:28px;font-weight:700;color:var(--navy2);margin-top:4px}
  .client-card .meta{text-align:left;font-family:'Plus Jakarta Sans',sans-serif;font-size:11px;color:var(--gray);line-height:1.85;direction:ltr}

  .contact-footer{font-family:'Plus Jakarta Sans',sans-serif;font-size:9px;color:rgba(255,255,255,.55);direction:ltr;line-height:1.75}
  .contact-footer.dark{color:var(--gray)}

  /* ===== PAGE 1 — COVER ===== */
  .cover{background:var(--navy2);color:#fff;position:relative}
  .cover-lines{position:absolute;right:0;bottom:0;width:90mm;height:140mm;opacity:.12;background:repeating-linear-gradient(45deg,var(--gold) 0 1px,transparent 1px 10px)}
  .cover-top{padding:22mm 20mm 0;position:relative;z-index:2}
  .cover-mid{padding:36mm 20mm 0;position:relative;z-index:2;max-width:140mm}
  .cover-eyebrow{font-size:12.5px;letter-spacing:.2em;color:var(--goldL);font-weight:800;font-family:'Plus Jakarta Sans',sans-serif}
  .cover-title{font-size:46px;font-weight:700;line-height:1.3;margin:16px 0 12px}
  .cover-title .accent{color:var(--gold)}
  .cover-sub{font-size:15px;color:rgba(255,255,255,.6);max-width:120mm;line-height:1.9}
  .cover-bottom{position:absolute;bottom:0;left:0;right:0;padding:16mm 20mm;border-top:1px solid rgba(255,255,255,.15);z-index:2;display:flex;justify-content:space-between;align-items:center;font-size:9.5px;color:rgba(255,255,255,.5)}
  .cover-bottom b{color:#fff}

  /* ===== PAGE 2 — NETWORK OVERVIEW (approved) ===== */
  .ov-head{padding:20mm 20mm 0}
  .ov-head .eyebrow{font-size:11.5px;letter-spacing:.16em;color:var(--gold);font-weight:800;font-family:'Plus Jakarta Sans',sans-serif}
  .ov-head h1{font-size:27px;font-weight:700;color:var(--navy2);margin:10px 0 4px}
  .ov-head p{font-size:13px;color:var(--gray)}
  .net-wrap{position:relative;width:480px;height:480px;margin:4mm auto 0}
  .net-center{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:120px;height:120px;border-radius:50%;background:#fff;border:2px solid var(--navy2);box-shadow:0 14px 30px -6px rgba(13,24,48,.3);display:flex;flex-direction:column;align-items:center;justify-content:center;z-index:6}
  .net-center svg{width:36px;height:36px}
  .net-center b{font-family:'Plus Jakarta Sans',sans-serif;font-size:11.5px;font-weight:700;color:var(--navy2);margin-top:6px;text-align:center;line-height:1.3}
  .net-node{position:absolute;width:108px;text-align:center;z-index:4}
  .net-node .circ{width:64px;height:64px;border-radius:50%;background:#fff;border:2px solid var(--gold);box-shadow:0 10px 22px -6px rgba(13,24,48,.2);display:flex;align-items:center;justify-content:center;margin:0 auto 8px;position:relative}
  .net-node .circ svg{width:26px;height:26px}
  .net-node .cnt{position:absolute;top:-9px;left:50%;transform:translateX(-50%);background:var(--navy2);color:#fff;font-size:8.5px;font-weight:700;padding:2px 8px;border-radius:999px;white-space:nowrap;font-family:'Plus Jakarta Sans',sans-serif}
  .net-node b{display:block;font-size:12px;font-weight:700;color:var(--navy2)}
  /* .net-wrap's nodes are absolutely positioned and the bottom node's icon+label can run a
     few px past its 480px box, so this gets real clearance (not a negative margin) to avoid
     colliding with that bottom node's label. */
  .net-bullets{padding:0 20mm;margin-top:14mm}

  /* ===== PAGE 3 — SYSTEMS LIST (merged card 9+12+8 in Midnight Gold) ===== */
  .sl-page-head{padding:20mm 20mm 0}
  .sl-head{padding:14px 20mm 0}
  .sl-head .eyebrow{font-size:11.5px;letter-spacing:.16em;color:var(--gold);font-weight:800;font-family:'Plus Jakarta Sans',sans-serif}
  .sl-head h1{font-size:27px;font-weight:700;color:var(--navy2);margin:10px 0 14px}
  .sl-sub{font-size:13px;line-height:1.7;color:var(--ink-2,#6b7280);max-width:150mm;margin-bottom:16px}
  .sl-list{padding:0 20mm}
  .mcard{border-radius:9px;padding:15px;display:flex;align-items:center;gap:14px;position:relative;overflow:hidden;background:var(--navy2);box-shadow:0 8px 18px rgba(0,0,0,.2);margin-bottom:11px}
  .mcard .num{position:absolute;left:-4px;bottom:-16px;font-size:58px;font-weight:800;line-height:1;color:rgba(255,255,255,.06);font-family:'Plus Jakarta Sans',sans-serif}
  .mcard .ic{width:40px;height:40px;border-radius:9px;background:rgba(212,168,75,.2);display:flex;align-items:center;justify-content:center;flex:0 0 auto;position:relative;z-index:1}
  .mcard .ic svg{width:21px;height:21px;fill:var(--goldL)}
  .mcard .tx{position:relative;z-index:1;flex:1}
  .mcard .tx b{display:block;font-size:15px;color:#fff;font-weight:700;margin-bottom:3px}
  .mcard .tx span{display:block;font-size:11.5px;line-height:1.5;color:#9aa3b5;max-width:120mm}
  .mcard .cnt{position:relative;z-index:1;background:rgba(212,168,75,.2);color:var(--goldL);font-size:11.5px;font-weight:700;padding:5px 13px;border-radius:999px;white-space:nowrap;font-family:'Plus Jakarta Sans',sans-serif}

  /* ===== PAGE 4 — SYSTEM DETAIL ===== */
  .sd-hero{background:var(--navy2);color:#fff;padding:18mm 20mm 14mm;display:flex;align-items:center;gap:16px}
  .sd-hero .ic{width:60px;height:60px;border-radius:50%;background:rgba(212,168,75,.2);display:flex;align-items:center;justify-content:center;flex:0 0 auto}
  .sd-hero .ic svg{width:30px;height:30px;fill:var(--goldL)}
  .sd-hero h2{font-size:23px;font-weight:700;margin:0}
  .sd-hero .meta{font-size:12px;color:#9aa3b5;margin-top:4px;font-family:'Plus Jakarta Sans',sans-serif}
  .sd-body{padding:16mm 20mm}
  .sd-bullet{display:flex;gap:10px;align-items:flex-start;font-size:13.5px;color:#334155;padding:9px 0;border-bottom:1px solid var(--line)}
  .sd-bullet .chk{width:18px;height:18px;border-radius:50%;background:var(--gold);color:#fff;display:flex;align-items:center;justify-content:center;font-size:9px;flex:0 0 auto;margin-top:1px}
  table.devtbl{width:100%;border-collapse:collapse;font-size:12.5px;margin-top:16px}
  table.devtbl thead th{background:var(--navy2);color:#fff;font-size:10.5px;text-transform:uppercase;padding:10px 10px;text-align:right;font-family:'Plus Jakarta Sans',sans-serif}
  table.devtbl td{padding:8px 9px;border-bottom:1px solid var(--line);text-align:right}
  .sd-total{margin-top:12px;text-align:left;font-size:15px;color:var(--navy2);font-weight:700;font-family:'Plus Jakarta Sans',sans-serif}
  .sd-sep{height:1px;background:var(--line);margin:0 20mm}

  /* ===== PAGE 5 — PRICE SUMMARY ===== */
  .pr-head{padding:20mm 20mm 0}
  .pr-head .eyebrow{font-size:11.5px;letter-spacing:.16em;color:var(--gold);font-weight:800;font-family:'Plus Jakarta Sans',sans-serif}
  .pr-head h1{font-size:27px;font-weight:700;color:var(--navy2);margin:10px 0 20px}
  .pr-table{margin:0 20mm;border-top:2px solid var(--navy2)}
  .pr-row{display:flex;justify-content:space-between;padding:11px 0;border-bottom:1px solid var(--line);font-size:14px}
  .pr-row.total{background:var(--navy2);color:#fff;font-weight:700;padding:14px 16px;border-radius:4px;margin-top:9px;font-size:16px;font-family:'Plus Jakarta Sans',sans-serif}
  .pr-subhead{font-size:11px;letter-spacing:.1em;color:var(--gold);font-weight:800;margin:16px 0 2px;font-family:'Plus Jakarta Sans',sans-serif}
  .thanks{margin:10mm 20mm 0;padding:14px 20px;border:1px solid var(--line);border-radius:4px;font-size:13px;color:var(--gray);line-height:1.7}
  .thanks b{color:var(--navy2)}
  /* Sits right under the thank-you line on the price-summary page; kept deliberately small
     since that page's own content (one row per used category, plus services/subtotal/VAT/total)
     can run long on a project using most systems, and .sheet clips anything past 297mm in print. */
  .closing-logo{margin:2mm 20mm 0;display:flex;flex-direction:column;align-items:center;gap:3px}
  .closing-logo img{height:14px}
  .closing-logo .en{font-size:9.5px;letter-spacing:.14em;color:var(--gray)}

  /* ===== PAGE — INTRODUCTION & SCOPE OF WORK ===== */
  .intro-head{padding:20mm 20mm 0}
  .intro-head .eyebrow{font-size:11.5px;letter-spacing:.16em;color:var(--gold);font-weight:800;font-family:'Plus Jakarta Sans',sans-serif}
  .intro-head h1{font-size:27px;font-weight:700;color:var(--navy2);margin:10px 0 14px}
  .intro-text{padding:0 20mm;font-size:13.5px;color:#475169;line-height:2;max-width:170mm}
  .scope-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px;padding:14mm 20mm 0}
  .scope-col{background:var(--paper);border:1px solid var(--line);border-radius:10px;padding:16px 18px}
  .scope-col h3{font-size:14.5px;color:var(--navy2);margin:0 0 12px;display:flex;align-items:center;gap:8px}
  .scope-col h3 .tag{background:var(--navy2);color:var(--goldL);font-size:10.5px;padding:3px 9px;border-radius:999px;font-family:'Plus Jakarta Sans',sans-serif;font-weight:700}
  .scope-item{display:flex;gap:10px;align-items:flex-start;font-size:12.5px;color:#334155;padding:7px 0;border-bottom:1px dashed var(--line)}
  .scope-item:last-child{border-bottom:none}
  .scope-item .ltr{width:20px;height:20px;border-radius:50%;background:rgba(212,168,75,.18);color:var(--gold);display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;flex:0 0 auto;margin-top:1px;font-family:'Plus Jakarta Sans',sans-serif}

  /* ===== PAGE — DEVICE LOCATION MATRIX ===== */
  .dlm-head{padding:16mm 20mm 0}
  .dlm-head .eyebrow{font-size:11.5px;letter-spacing:.16em;color:var(--gold);font-weight:800;font-family:'Plus Jakarta Sans',sans-serif}
  .dlm-head h1{font-size:24px;font-weight:700;color:var(--navy2);margin:8px 0 12px}
  .dlm-wrap{padding:0 14mm}
  table.dlm{width:100%;border-collapse:collapse;font-size:9.5px}
  table.dlm thead th{background:var(--navy2);color:#fff;font-size:8.5px;font-weight:600;padding:6px 4px;text-align:center;font-family:'Plus Jakarta Sans',sans-serif;line-height:1.3}
  table.dlm thead th.area-h{text-align:right;padding-right:8px}
  table.dlm tbody td{padding:5px 4px;text-align:center;border-bottom:1px solid var(--line);color:#334155}
  table.dlm tbody td.area{text-align:right;padding-right:8px;font-weight:600;color:var(--navy2)}
  table.dlm tbody tr:nth-child(even){background:#faf8f3}
  table.dlm tbody tr.floor-row td{background:var(--gold);color:#fff;font-weight:700;text-align:right;padding-right:8px;font-family:'Plus Jakarta Sans',sans-serif;font-size:10px}
  table.dlm tbody tr.total-row td{background:var(--navy2);color:#fff;font-weight:700}
  table.dlm td.val{color:var(--navy2);font-weight:700}

  *{-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important;color-adjust:exact!important}
  .prn-only{display:none}
  /* Two different printed outputs, both reached through the browser's print dialog ("Print" or
     "Save as PDF"): plain print/PDF keeps the full-color design below (right for sharing online
     or by email); choosing "ink-saving" in the generator modal adds body.ink-light, which is the
     only thing these overrides key on. On paper, the design's solid navy/gold fills are a
     full-bleed band of ink repeated on every page — heavy, slow to print and quick to drain a
     cartridge — so ink-light swaps each one for the same navy/gold used as text and a thin
     border instead: same brand colors, a fraction of the ink. */
  @media print{
    body{background:#fff}
    .pagewrap{padding:0;max-width:none;margin:0}
    .sheet{height:297mm;min-height:0;overflow:hidden;box-shadow:none;margin:0 auto;page-break-after:always}
    .sheet:last-child{page-break-after:auto}

    body.ink-light .scr-only{display:none}
    body.ink-light .prn-only{display:inline-block}

    body.ink-light .cover{background:#fff;color:var(--navy2);border:1px solid var(--line)}
    body.ink-light .cover-lines{opacity:.06}
    body.ink-light .cover-sub{color:#5b6472}
    body.ink-light .cover-bottom{border-top:1px solid var(--line);color:var(--gray)}
    body.ink-light .cover-bottom b{color:var(--navy2)}
    body.ink-light .logo-tagline{color:var(--gray)}

    body.ink-light .sd-hero{background:#fff;color:var(--navy2);border-bottom:2px solid var(--navy2);padding:14mm 20mm 10mm}
    body.ink-light .sd-hero .ic{background:transparent;border:1.5px solid var(--gold)}
    body.ink-light .sd-hero .ic svg{fill:var(--navy2)}
    body.ink-light .sd-hero .meta{color:var(--gray)}

    body.ink-light .mcard{background:#fff;color:var(--navy2);border:1px solid var(--navy2);box-shadow:none}
    body.ink-light .mcard .tx b{color:var(--navy2)}
    body.ink-light .mcard .ic{background:transparent;border:1.5px solid var(--gold)}
    body.ink-light .mcard .ic svg{fill:var(--navy2)}
    body.ink-light .mcard .cnt{background:transparent;border:1px solid var(--gold);color:var(--navy2)}
    body.ink-light .mcard .num{color:rgba(13,24,48,.07)}

    body.ink-light table.devtbl thead th{background:#fff;color:var(--navy2);border-bottom:2px solid var(--navy2)}
    body.ink-light table.dlm thead th{background:#fff;color:var(--navy2);border-bottom:2px solid var(--navy2)}
    body.ink-light table.dlm tbody tr.floor-row td{background:#fff;color:var(--navy2);border-top:1px solid var(--gold);border-bottom:1px solid var(--gold)}
    body.ink-light table.dlm tbody tr.total-row td{background:#fff;color:var(--navy2);border-top:2px solid var(--navy2)}
    body.ink-light table.dlm tbody tr:nth-child(even){background:#fff}

    body.ink-light .pr-row.total{background:#fff;color:var(--navy2);border:2px solid var(--navy2);box-shadow:none}

    body.ink-light .scope-col{background:#fff;border:1px solid var(--navy2)}
    body.ink-light .scope-col h3 .tag{background:#fff;border:1px solid var(--navy2);color:var(--navy2)}

    body.ink-light .closing-logo .en{color:var(--gray)}
  }
  @page{size:A4;margin:0}
`;
  }

  // Static per-language strings used across the document's pages (headings, labels, static
  // scope-of-work copy, price-summary labels, etc). A category's own label and its bullets
  // live alongside it in PROPOSAL_CATEGORIES / PROPOSAL_BULLETS instead, each keyed the same way.
  const PROPOSAL_STR = {
      "ar": {
          "dir": "rtl",
          "htmlLang": "ar",
          "bodyFont": "'IBM Plex Sans Arabic','Plus Jakarta Sans',sans-serif",
          "coverTitleHtml": "حماية ورفاهية<br>منزلكم <span class=\"accent\">الذكي</span>",
          "coverSub": "عرض تقديمي متكامل لحلول المنزل الذكي، مُعدّ خصيصًا وفق مخطط مشروعكم واحتياجاتكم.",
          "preparedFor": "PREPARED FOR",
          "projectLabel": "PROJECT",
          "dateLabel": "DATE",
          "introEyebrow": "INTRODUCTION &amp; SCOPE OF WORK",
          "introH1": "مقدمة ونطاق العمل",
          "introText": "بالإشارة إلى استفساركم بخصوص متطلبات أتمتة المنزل الذكي لفيلتكم الخاصة، يسرّنا أن نقدّم لكم عرضنا لتوريد وتركيب وبرمجة نظام منزل ذكي متكامل. يهدف الحل المقترح إلى الارتقاء بأسلوب حياتكم من خلال مستويات أعلى من الراحة والرفاهية والأمان، مع تحكّم فعّال في مختلف أنظمة المنزل عبر منصة مركزية متكاملة وسهلة الاستخدام.",
          "knxScopeTitle": "نظام المنزل الذكي KNX",
          "knxScopeTag": "WIRED SYSTEM",
          "knxScopeItems": [
              "التحكم بالإضاءة الداخلية والخارجية (تشغيل / إيقاف)",
              "التحكم بالمراوح والسخانات",
              "التحكم بالستائر (باستثناء توريد المحرك)",
              "التحكم بالتكييف",
              "حساسات الحركة",
              "قفل الباب الرئيسي الذكي",
              "التحكم بالبوابات الخارجية",
              "توريد كابلات KNX الذكية"
          ],
          "elvScopeTitle": "أنظمة ELV",
          "elvScopeTag": "LOW CURRENT",
          "elvScopeItems": [
              "نظام المراقبة (كاميرات داخلية وخارجية)",
              "نظام الاتصال الداخلي عبر IP",
              "نظام تغطية الواي فاي",
              "نظام الصوت المحيطي",
              "توريد كابلات ELV (CAT6 وكابلات الصوت)"
          ],
          "netEyebrow": "PROJECT SCOPE",
          "netH1": "منزل واحد، تحكّم شامل",
          "netP": "الأنظمة الذكية المتكاملة ضمن هذا المشروع",
          "netBullets": [
              "تحكم موحّد بكل الأنظمة أعلاه من تطبيق واحد على الجوال، من داخل المنزل أو خارجه",
              "مشاهد جاهزة (Scenes) تُشغّل عدة أجهزة بأمر واحد: مشهد خروج، مشهد نوم، مشهد استقبال ضيوف",
              "بنية قابلة للتوسعة لاحقًا — إضافة أجهزة أو أنظمة جديدة دون تغيير التمديدات الأساسية"
          ],
          "hubLabelHtml": "neo LIFE<br>HUB",
          "deviceWord": "جهاز",
          "devicesWord": "أجهزة",
          "mcardUnit": "نقطة/جهاز",
          "knxListEyebrow": "KNX WIRED SYSTEMS",
          "knxListH1": "الأنظمة السلكية KNX",
          "knxListSub": "شبكة سلكية موحدة تربط الإضاءة والمفاتيح والستائر والتكييف وأجهزة الاستشعار بلوحة تحكم مركزية واحدة، لتتحكم بالمنزل بالكامل من مكان واحد أو عبر الجوال، بثبات واستقرار عاليين على المدى الطويل.",
          "elvListEyebrow": "ELV LOW-CURRENT SYSTEMS",
          "elvListH1": "أنظمة ELV (التيار المنخفض)",
          "elvListSub": "منظومة الأمن والشبكات التي تحمي المنزل وتراقبه وتبقيه متصلًا: كاميرات مراقبة، اتصال داخلي ذكي بالباب، تغطية واي فاي شاملة، ونظام صوتي موزّع — كل ذلك يُدار من تطبيق واحد.",
          "dlmEyebrow": "SMART DEVICE LOCATION",
          "dlmH1": "جدول توزيع الأجهزة على الفراغات",
          "areaCol": "المنطقة",
          "totalRow": "الإجمالي · TOTAL",
          "unassigned": "غير مخصص",
          "sdUnit": "DEVICES / POINTS",
          "devtblDevice": "الجهاز",
          "devtblCode": "CODE",
          "devtblQty": "الكمية",
          "devtblPrice": "السعر",
          "devtblTotal": "الإجمالي",
          "sdTotalPrefix": "إجمالي النظام:",
          "currency": "ر.ع",
          "prEyebrow": "INVESTMENT SUMMARY",
          "prH1": "ملخص الأسعار",
          "servicesTitle": "خدمات احترافية",
          "svcShopDrawings": "مخططات التنفيذ (Shop Drawings)",
          "svcCommissionKnx": "تشغيل وبرمجة نظام KNX (الإضاءة والتحكم)",
          "svcCommissionElv": "تشغيل وبرمجة نظام ELV (الأمن والشبكات)",
          "subtotalLabel": "الإجمالي قبل الضريبة",
          "vatLabel": "ضريبة القيمة المضافة (5%)",
          "totalLabel": "الإجمالي شامل الضريبة",
          "noPricing": "الأسعار غير متوفرة في الكتالوج لهذه الأصناف",
          "thanks": "نشكركم على ثقتكم بـ <b>neo LIFE</b>، ونتطلع للعمل معكم على جعل منزلكم أكثر ذكاءً وراحة وأمانًا.",
          "preparing": "جارِ تجهيز العرض التقديمي…",
          "docTitleSuffix": "عرض تقديمي للمنزل الذكي"
      },
      "en": {
          "dir": "ltr",
          "htmlLang": "en",
          "bodyFont": "'Plus Jakarta Sans','IBM Plex Sans Arabic',sans-serif",
          "coverTitleHtml": "Protecting &amp; Elevating<br>Your <span class=\"accent\">Smart</span> Home",
          "coverSub": "A complete smart home proposal, tailored to your project's own floor plan and requirements.",
          "preparedFor": "PREPARED FOR",
          "projectLabel": "PROJECT",
          "dateLabel": "DATE",
          "introEyebrow": "INTRODUCTION &amp; SCOPE OF WORK",
          "introH1": "Introduction &amp; Scope of Work",
          "introText": "Further to your enquiry regarding smart home automation requirements for your villa, we are pleased to present our proposal for the supply, installation and programming of a fully integrated smart home system. The proposed solution is designed to elevate your lifestyle through greater comfort, convenience and security, with effective control over the home's various systems through one integrated, easy-to-use central platform.",
          "knxScopeTitle": "KNX Smart Home System",
          "knxScopeTag": "WIRED SYSTEM",
          "knxScopeItems": [
              "Indoor &amp; outdoor lighting control (on / off)",
              "Fan &amp; water heater control",
              "Curtain control (motor supply excluded)",
              "AC control",
              "Motion sensors",
              "Smart main door lock",
              "Outdoor gate control",
              "Supply of smart KNX cabling"
          ],
          "elvScopeTitle": "ELV Systems",
          "elvScopeTag": "LOW CURRENT",
          "elvScopeItems": [
              "CCTV surveillance (indoor &amp; outdoor cameras)",
              "IP-based intercom system",
              "Wi-Fi coverage system",
              "Ambient sound system",
              "Supply of ELV cabling (CAT6 &amp; audio cables)"
          ],
          "netEyebrow": "PROJECT SCOPE",
          "netH1": "One Home, Total Control",
          "netP": "The integrated smart systems within this project",
          "netBullets": [
              "Unified control of every system above from one phone app, at home or away",
              "Ready-made scenes trigger several devices with a single command: Away, Sleep, Guests",
              "Built to expand later — add devices or whole systems without redoing the base wiring"
          ],
          "hubLabelHtml": "neo LIFE<br>HUB",
          "deviceWord": "device",
          "devicesWord": "devices",
          "mcardUnit": "points/devices",
          "knxListEyebrow": "KNX WIRED SYSTEMS",
          "knxListH1": "KNX Wired Systems",
          "knxListSub": "A single wired backbone linking lighting, switches, curtains, AC and sensors to one central controller — control the whole home from one place or your phone, with long-term reliability.",
          "elvListEyebrow": "ELV LOW-CURRENT SYSTEMS",
          "elvListH1": "ELV Systems (Low Current)",
          "elvListSub": "The security and connectivity layer that protects, monitors and connects the home: CCTV, smart video intercom, full Wi-Fi coverage and distributed sound — all managed from one app.",
          "dlmEyebrow": "SMART DEVICE LOCATION",
          "dlmH1": "Device Location Matrix",
          "areaCol": "Area",
          "totalRow": "TOTAL",
          "unassigned": "Unassigned",
          "sdUnit": "DEVICES / POINTS",
          "devtblDevice": "Device",
          "devtblCode": "CODE",
          "devtblQty": "Qty",
          "devtblPrice": "Price",
          "devtblTotal": "Total",
          "sdTotalPrefix": "System total:",
          "currency": "OMR",
          "prEyebrow": "INVESTMENT SUMMARY",
          "prH1": "Price Summary",
          "servicesTitle": "Professional Services",
          "svcShopDrawings": "Detailed Shop Drawings",
          "svcCommissionKnx": "KNX System Commissioning & Programming (Lighting & Control)",
          "svcCommissionElv": "ELV System Commissioning & Programming (Security & Networks)",
          "subtotalLabel": "Subtotal (before VAT)",
          "vatLabel": "VAT (5%)",
          "totalLabel": "Total incl. VAT",
          "noPricing": "Pricing not available in the catalog for these items",
          "thanks": "Thank you for trusting <b>neo LIFE</b> — we look forward to working with you to make your home smarter, more comfortable and more secure.",
          "preparing": "Preparing your proposal…",
          "docTitleSuffix": "Smart Home Proposal"
      }
  };

  function proposalLogoBlock(variant, lang) {
    const tag = lang === 'en' ? 'SMART HOME SOLUTIONS' : 'SMART HOME SOLUTIONS';
    if (variant === 'white') {
      // The cover's dark background gets a light print version (see proposalCss's @media
      // print), so the white logo would vanish on a white page — swap to the navy logo there,
      // matched to whichever is visible via CSS rather than JS.
      return `<div class="logo-block"><img class="scr-only" src="${PROPOSAL_LOGO_WHITE}" style="height:30px" alt="neo LIFE"><img class="prn-only" src="${PROPOSAL_LOGO_NAVY}" style="height:30px" alt="neo LIFE"><div class="logo-tagline en">${tag}</div></div>`;
    }
    return `<div class="logo"><img src="${PROPOSAL_LOGO_NAVY}" style="height:26px" alt="neo LIFE"></div>`;
  }
  function proposalFoot() {
    return `<div class="pagefoot"><span class="en">AMAN TECHNOLOGY LLC · CR 1590328</span><span class="en">+968 94475556</span></div>`;
  }

  function proposalCoverPage(data) {
    const S = PROPOSAL_STR[data.lang];
    const projectName = ($('#projectName') && $('#projectName').value) || 'Untitled Project';
    return `
    <div class="sheet cover">
      <div class="cover-lines"></div>
      <div class="cover-top">${proposalLogoBlock('white', data.lang)}</div>
      <div class="cover-mid">
        <div class="cover-eyebrow en">SMART HOME PROPOSAL</div>
        <div class="cover-title">${S.coverTitleHtml}</div>
        <div class="cover-sub">${S.coverSub}</div>
      </div>
      <div class="client-card">
        <div><div class="lbl en">${S.preparedFor}</div><div class="name">${propEsc(data.clientName || (data.lang === 'en' ? 'Client' : 'العميل'))}</div></div>
        <div class="meta">${S.dateLabel}: ${propEnDate(data.date)}</div>
      </div>
      <div class="cover-bottom">
        <span class="contact-footer"><b style="color:#fff">AMAN TECHNOLOGY LLC</b> · CR 1590328 · VAT OM1100531929<br>Muscat, Al Hail · +968 94475556</span>
        <span class="en" style="font-size:9.5px;color:rgba(255,255,255,.5)">${propEsc(projectName)}</span>
      </div>
    </div>`;
  }

  function proposalIntroPage(lang) {
    const S = PROPOSAL_STR[lang];
    const knxItems = S.knxScopeItems.map((t, i) => `<div class="scope-item"><span class="ltr">${String.fromCharCode(65 + i)}</span>${t}</div>`).join('');
    const elvItems = S.elvScopeItems.map((t, i) => `<div class="scope-item"><span class="ltr">${String.fromCharCode(65 + i)}</span>${t}</div>`).join('');
    return `
    <div class="sheet">
      <div class="intro-head">
        ${proposalLogoBlock('navy', lang)}
        <div class="eyebrow en" style="margin-top:14px">${S.introEyebrow}</div>
        <h1>${S.introH1}</h1>
      </div>
      <div class="intro-text">
        ${S.introText}
      </div>
      <div class="scope-grid">
        <div class="scope-col">
          <h3>${S.knxScopeTitle} <span class="tag en">${S.knxScopeTag}</span></h3>
          ${knxItems}
        </div>
        <div class="scope-col">
          <h3>${S.elvScopeTitle} <span class="tag en">${S.elvScopeTag}</span></h3>
          ${elvItems}
        </div>
      </div>
      ${proposalFoot()}
    </div>`;
  }

  function proposalNetworkPage(data) {
    const S = PROPOSAL_STR[data.lang];
    const active = PROPOSAL_CATEGORIES.filter(c => data.catTotals[c.key] > 0);
    const jsData = active.map(c => ({ label: c.label[data.lang], cnt: `${data.catTotals[c.key]} ${data.catTotals[c.key] === 1 ? S.deviceWord : S.devicesWord}`, icon: c.icon }));
    const html = `
    <div class="sheet">
      <div class="ov-head">
        ${proposalLogoBlock('navy', data.lang)}
        <div class="eyebrow en" style="margin-top:14px">${S.netEyebrow}</div>
        <h1>${S.netH1}</h1>
        <p>${S.netP}</p>
      </div>
      <div class="net-wrap" id="netWrap">
        <svg id="netSvg" width="480" height="480" viewBox="0 0 480 480" style="position:absolute;inset:0;z-index:1"></svg>
        <div class="net-center">
          <svg viewBox="0 0 24 24" fill="none" stroke="#14213D" stroke-width="1.6"><path d="M3 11l9-7 9 7"/><path d="M5 10v9a1 1 0 001 1h3v-6h6v6h3a1 1 0 001-1v-9"/></svg>
          <b>${S.hubLabelHtml}</b>
        </div>
      </div>
      <div class="net-bullets">${(S.netBullets || []).map(b => `<div class="sd-bullet"><span class="chk">✓</span>${propEsc(b)}</div>`).join('')}</div>
      ${proposalFoot()}
    </div>`;
    const script = `
  (function(){
    const data = ${JSON.stringify(jsData)};
    const cx=240, cy=240, R=172;
    const n = data.length || 1;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.getElementById('netSvg');
    const wrap = document.getElementById('netWrap');
    data.forEach((d,i)=>{
      const angle = -90 + i*(360/n);
      const rad = angle*Math.PI/180;
      const nx = cx + R*Math.cos(rad);
      const ny = cy + R*Math.sin(rad);
      const ix = cx + 60*Math.cos(rad);
      const iy = cy + 60*Math.sin(rad);
      const ox = nx - 32*Math.cos(rad);
      const oy = ny - 32*Math.sin(rad);
      const line = document.createElementNS(ns,'line');
      line.setAttribute('x1', ix); line.setAttribute('y1', iy);
      line.setAttribute('x2', ox); line.setAttribute('y2', oy);
      line.setAttribute('stroke', '#c9b78a'); line.setAttribute('stroke-width', '1.6');
      line.setAttribute('stroke-dasharray', '1,6'); line.setAttribute('stroke-linecap', 'round');
      svg.appendChild(line);
      const dot = document.createElementNS(ns,'circle');
      dot.setAttribute('cx', ix); dot.setAttribute('cy', iy); dot.setAttribute('r','3.2');
      dot.setAttribute('fill', '#D4A84B');
      svg.appendChild(dot);
      const node = document.createElement('div');
      node.className = 'net-node';
      node.style.left = (nx-54) + 'px';
      node.style.top = (ny-32) + 'px';
      node.innerHTML = '<div class="circ"><span class="cnt">' + d.cnt + '</span><svg viewBox="0 0 24 24" fill="#14213D" stroke="#14213D">' + d.icon + '</svg></div><b>' + d.label + '</b>';
      wrap.appendChild(node);
    });
  })();`;
    return { html, script };
  }

  // One group's (KNX or ELV) title + intro line + category cards, as a fragment — no logo
  // header, no outer .sheet. proposalSystemsOverviewPage stacks both groups on a single page
  // instead of giving each its own mostly-empty one.
  function proposalSystemsListSection(data, groupKey, titleKey, eyebrowKey, subKey) {
    const S = PROPOSAL_STR[data.lang];
    const cats = PROPOSAL_CATEGORIES.filter(c => c.group === groupKey && data.catTotals[c.key] > 0);
    if (!cats.length) return '';
    const cards = cats.map((c, i) => {
      const bullet = (PROPOSAL_BULLETS[c.key] && PROPOSAL_BULLETS[c.key][data.lang] && PROPOSAL_BULLETS[c.key][data.lang][0]) || '';
      return `
      <div class="mcard">
        <div class="num">${String(i + 1).padStart(2, '0')}</div>
        <div class="ic"><svg viewBox="0 0 24 24">${c.icon}</svg></div>
        <div class="tx"><b>${propEsc(c.label[data.lang])}</b>${bullet ? `<span>${propEsc(bullet)}</span>` : ''}</div>
        <div class="cnt">${data.catTotals[c.key]} ${S.mcardUnit}</div>
      </div>`;
    }).join('');
    return `
      <div class="sl-head">
        <div class="eyebrow en">${S[eyebrowKey]}</div>
        <h1>${propEsc(S[titleKey])}</h1>
        ${S[subKey] ? `<div class="sl-sub">${propEsc(S[subKey])}</div>` : ''}
      </div>
      <div class="sl-list">${cards}</div>`;
  }

  // KNX and ELV overview sections share one printed page (one logo header, one footer) instead
  // of each getting its own near-empty page — but only when both actually fit on it: each
  // section head renders ~126px tall and each mcard a uniform 70px (measured directly, since
  // unlike the matrix table these aren't uniform rows to begin with), and .sheet clips overflow
  // in print, so a project using most/all systems (many KNX + many ELV categories) used to
  // silently lose however many ELV cards ran past the bottom edge. Past MAX_COMBINED_CARDS,
  // give ELV its own page instead of risking that.
  function proposalSystemsOverviewPage(data) {
    const knxHtml = proposalSystemsListSection(data, 'knx', 'knxListH1', 'knxListEyebrow', 'knxListSub');
    const elvHtml = proposalSystemsListSection(data, 'elv', 'elvListH1', 'elvListEyebrow', 'elvListSub');
    if (!knxHtml && !elvHtml) return [];
    const countIn = groupKey => PROPOSAL_CATEGORIES.filter(c => c.group === groupKey && data.catTotals[c.key] > 0).length;
    const MAX_COMBINED_CARDS = 10;
    const page = inner => `
    <div class="sheet">
      <div class="sl-page-head">${proposalLogoBlock('navy', data.lang)}</div>
      ${inner}
      ${proposalFoot()}
    </div>`;
    if (knxHtml && elvHtml && (countIn('knx') + countIn('elv')) <= MAX_COMBINED_CARDS) {
      return [page(`${knxHtml}<div class="sd-sep" style="margin:18px 20mm"></div>${elvHtml}`)];
    }
    const pages = [];
    if (knxHtml) pages.push(page(knxHtml));
    if (elvHtml) pages.push(page(elvHtml));
    return pages;
  }

  // Paginates the room x category matrix into print-sized .sheet pages (~24 rows each),
  // the same way the reference estimate splits this table across pages when it runs long.
  function proposalMatrixPages(data) {
    const S = PROPOSAL_STR[data.lang];
    const cols = PROPOSAL_CATEGORIES.filter(c => data.catTotals[c.key] > 0);
    if (!cols.length || !data.matrix.length) return [];
    const theadHtml = `<thead><tr><th class="area-h">${S.areaCol}</th>${cols.map(c => `<th>${propEsc(c.label[data.lang])}</th>`).join('')}</tr></thead>`;
    const items = [];
    data.matrix.forEach(f => {
      items.push({ type: 'floor', label: f.floorName });
      f.rows.forEach(r => items.push({ type: 'row', zoneName: r.zoneName, counts: r.counts }));
    });
    items.push({ type: 'total' });
    const MAX_ROWS = 24;
    const pages = [];
    let current = [];
    items.forEach(item => {
      if (current.length >= MAX_ROWS && item.type !== 'total') { pages.push(current); current = []; }
      current.push(item);
    });
    if (current.length) pages.push(current);
    return pages.map((pageItems, pi) => {
      const rowsHtml = pageItems.map(item => {
        if (item.type === 'floor') return `<tr class="floor-row"><td colspan="${cols.length + 1}">${propEsc(item.label)}</td></tr>`;
        if (item.type === 'total') {
          const cells = cols.map(c => `<td>${data.catTotals[c.key]}</td>`).join('');
          return `<tr class="total-row"><td class="area">${S.totalRow}</td>${cells}</tr>`;
        }
        const cells = cols.map(c => {
          const v = item.counts[c.key];
          return v ? `<td class="val">${v}</td>` : `<td>–</td>`;
        }).join('');
        return `<tr><td class="area">${propEsc(item.zoneName)}</td>${cells}</tr>`;
      }).join('');
      return `
    <div class="sheet">
      <div class="dlm-head">
        ${proposalLogoBlock('navy', data.lang)}
        <div class="eyebrow en" style="margin-top:12px">${S.dlmEyebrow}</div>
        <h1>${S.dlmH1}${pages.length > 1 ? ` (${pi + 1}/${pages.length})` : ''}</h1>
      </div>
      <div class="dlm-wrap">
        <table class="dlm">${theadHtml}<tbody>${rowsHtml}</tbody></table>
      </div>
      ${proposalFoot()}
    </div>`;
    });
  }


  // Short, client-friendly selling points per category — shown on that category's own
  // "System Detail" infographic page, which is only generated for categories actually
  // used in this project (buildProposalHtml filters by catTotals > 0).
  const PROPOSAL_BULLETS = {
      "lighting": {
          "ar": [
              "تحكم فوري بالإضاءة من الجوال أو المفاتيح اللمسية الذكية",
              "مشاهد إضاءة جاهزة لكل وقت ومزاج (استقبال، سهرة، نوم)",
              "جدولة تلقائية حسب أوقات الشروق والغروب"
          ],
          "en": [
              "Instant lighting control from your phone or smart touch switches",
              "Ready-made scenes for any time or mood (welcome, evening, sleep)",
              "Automatic scheduling by sunrise and sunset"
          ]
      },
      "fans_heaters": {
          "ar": [
              "تشغيل وإيقاف المراوح والسخانات عن بُعد دون الحاجة لمفتاح يدوي",
              "جدولة تلقائية لأوقات التشغيل حسب الاستخدام اليومي",
              "دمجها ضمن مشاهد التحكم العامة للمنزل"
          ],
          "en": [
              "Turn fans and water heaters on/off remotely, no manual switch needed",
              "Automatic scheduling based on daily usage patterns",
              "Folded into the home's general control scenes"
          ]
      },
      "curtains": {
          "ar": [
              "فتح وإغلاق الستائر آليًا من الجوال أو بجدول زمني",
              "تزامن مع مشاهد الإضاءة (مثل مشهد السينما أو الاستيقاظ)",
              "تحكم صوتي عبر المساعدات الذكية"
          ],
          "en": [
              "Open and close curtains automatically from your phone or on a schedule",
              "Synced with lighting scenes (movie night, wake-up, etc.)",
              "Voice control via smart assistants"
          ]
      },
      "ac": {
          "ar": [
              "ضبط درجة حرارة كل غرفة عن بُعد من الجوال",
              "جدولة تشغيل التكييف قبل الوصول للمنزل",
              "توفير في استهلاك الطاقة عبر برمجة أوقات التشغيل"
          ],
          "en": [
              "Set each room's temperature remotely from your phone",
              "Schedule the AC to turn on before you arrive home",
              "Save energy by programming operating hours"
          ]
      },
      "motion": {
          "ar": [
              "تشغيل الإضاءة تلقائيًا عند دخول أي شخص للغرفة",
              "إنذار فوري عند كشف حركة غير متوقعة أو تسرّب غاز/دخان",
              "إشعار مباشر على الجوال لحظة وقوع الحدث"
          ],
          "en": [
              "Lights turn on automatically whenever someone enters a room",
              "Instant alert on unexpected motion or gas/smoke detection",
              "Live push notification to your phone the moment it happens"
          ]
      },
      "lock": {
          "ar": [
              "فتح الباب بالبصمة أو الرمز أو من الجوال عن بُعد",
              "سجل دخول وخروج لكل أفراد المنزل",
              "إشعار فوري عند كل عملية فتح للباب"
          ],
          "en": [
              "Unlock the door by fingerprint, code, or remotely from your phone",
              "An entry/exit log for every member of the household",
              "Instant notification on every door-open event"
          ]
      },
      "gate": {
          "ar": [
              "فتح وإغلاق البوابة الرئيسية من الجوال دون النزول من السيارة",
              "صلاحيات مؤقتة لضيف أو عامل توصيل",
              "تكامل مع نظام المراقبة لرؤية من أمام البوابة"
          ],
          "en": [
              "Open and close the main gate from your phone without leaving the car",
              "Temporary access for a guest or delivery person",
              "Integrated with CCTV to see who's at the gate"
          ]
      },
      "screens": {
          "ar": [
              "شاشة تحكم مركزية واحدة لكل أنظمة المنزل الذكي",
              "تخصيص مشاهد جاهزة بلمسة واحدة",
              "واجهة سهلة لكل أفراد العائلة"
          ],
          "en": [
              "One central control screen for every smart home system",
              "One-touch custom scenes",
              "A simple interface the whole family can use"
          ]
      },
      "surveillance": {
          "ar": [
              "مشاهدة مباشرة لكل زوايا المنزل من الجوال أينما كنت",
              "تسجيل مستمر مع إمكانية الرجوع للأحداث السابقة",
              "رؤية ليلية وكشف حركة لحماية على مدار الساعة"
          ],
          "en": [
              "Live view of every corner of the house from your phone, anywhere",
              "Continuous recording with playback of past events",
              "Night vision and motion detection for round-the-clock protection"
          ]
      },
      "intercom": {
          "ar": [
              "رؤية ومحادثة الزائر عند الباب قبل فتحه",
              "الرد على المكالمة من الجوال حتى خارج المنزل",
              "فتح الباب للزائر عن بُعد مباشرة من المكالمة"
          ],
          "en": [
              "See and talk to a visitor at the door before opening it",
              "Answer the call from your phone, even away from home",
              "Unlock the door for a visitor remotely, straight from the call"
          ]
      },
      "wifi": {
          "ar": [
              "تغطية واي فاي قوية ومتصلة في كل أرجاء المنزل",
              "شبكة موحدة تنتقل معك بين الغرف دون انقطاع",
              "أساس تشغيل موثوق لبقية الأنظمة الذكية"
          ],
          "en": [
              "Strong, seamless Wi-Fi coverage throughout the home",
              "One unified network that follows you between rooms with no drop-off",
              "A reliable foundation for every other smart system"
          ]
      },
      "sound": {
          "ar": [
              "بث الموسيقى في أي غرفة أو في كل المنزل معًا",
              "تحكم كامل بالصوت من الجوال",
              "أجواء صوتية مناسبة لكل مناسبة"
          ],
          "en": [
              "Stream music in any room, or the whole house together",
              "Full audio control from your phone",
              "The right sound atmosphere for every occasion"
          ]
      }
  };

  // One category's hero + bullets + device table, as a fragment (no outer .sheet/footer —
  // proposalSystemDetailPages stacks 2-3 of these per printed page instead of giving every
  // category its own near-empty page).
  function proposalSystemDetailBlock(c, data, S) {
    const items = Object.values(data.catItems[c.key] || {}).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    const bulletList = (PROPOSAL_BULLETS[c.key] && PROPOSAL_BULLETS[c.key][data.lang]) || [];
    const bullets = bulletList.map(b => `
      <div class="sd-bullet"><span class="chk">✓</span>${propEsc(b)}</div>`).join('');
    const rows = items.map(it => `
          <tr><td class="en">${propEsc(it.name)}</td><td class="en">${propEsc(it.code)}</td><td>${it.qty}</td><td>${it.price ? propMoney(it.price) : '—'}</td><td>${it.price ? propMoney(it.price * it.qty) : '—'}</td></tr>`).join('');
    const totalPrice = data.catPrice[c.key] || 0;
    return `
      <div class="sd-hero">
        <div class="ic"><svg viewBox="0 0 24 24">${c.icon}</svg></div>
        <div><h2>${propEsc(c.label[data.lang])}</h2><div class="meta en">${data.catTotals[c.key]} ${S.sdUnit}</div></div>
      </div>
      <div class="sd-body">
        ${bullets}
        <table class="devtbl">
          <thead><tr><th>${S.devtblDevice}</th><th class="en">${S.devtblCode}</th><th>${S.devtblQty}</th><th>${S.devtblPrice}</th><th>${S.devtblTotal}</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        ${totalPrice > 0 ? `<div class="sd-total">${S.sdTotalPrefix} ${propMoney(totalPrice)} ${S.currency}</div>` : ''}
      </div>`;
  }

  // Packs categories onto as few printed pages as will comfortably hold them, instead of one
  // near-empty page per category — a 1-row table (hero + 3 bullets + 1 row) is a small fraction
  // of a page, so 2-3 of those stack onto one sheet; a category with a long device list still
  // gets a page to itself. The "weight" units are a rough stand-in for vertical space.
  function proposalSystemDetailPages(data) {
    const S = PROPOSAL_STR[data.lang];
    const MAX_WEIGHT = 10;
    const cats = PROPOSAL_CATEGORIES.filter(c => data.catTotals[c.key] > 0);
    const pages = [];
    let current = [];
    let weight = 0;
    cats.forEach(c => {
      const itemCount = Object.keys(data.catItems[c.key] || {}).length;
      const bulletCount = ((PROPOSAL_BULLETS[c.key] && PROPOSAL_BULLETS[c.key][data.lang]) || []).length;
      const w = 2 + bulletCount * 0.5 + itemCount;
      if (current.length && weight + w > MAX_WEIGHT) { pages.push(current); current = []; weight = 0; }
      current.push(c);
      weight += w;
    });
    if (current.length) pages.push(current);
    return pages.map(group => `
    <div class="sheet">
      ${group.map(c => proposalSystemDetailBlock(c, data, S)).join('<div class="sd-sep"></div>')}
      ${proposalFoot()}
    </div>`);
  }

  function proposalPricePage(data) {
    const S = PROPOSAL_STR[data.lang];
    const hasPricing = data.subtotal > 0;
    const rows = PROPOSAL_CATEGORIES.filter(c => data.catTotals[c.key] > 0 && data.catPrice[c.key] > 0)
      .map(c => `<div class="pr-row"><span>${propEsc(c.label[data.lang])}</span><span>${propMoney(data.catPrice[c.key])} ${S.currency}</span></div>`).join('');
    const servicesRows = (data.services || []).length
      ? `<div class="pr-subhead">${S.servicesTitle}</div>` + data.services.map(s => `<div class="pr-row"><span>${propEsc(S[s.key])}</span><span>${propMoney(s.price)} ${S.currency}</span></div>`).join('')
      : '';
    return `
    <div class="sheet">
      <div class="pr-head">
        ${proposalLogoBlock('navy', data.lang)}
        <div class="eyebrow en" style="margin-top:14px">${S.prEyebrow}</div>
        <h1>${S.prH1}</h1>
      </div>
      <div class="pr-table">
        ${hasPricing ? rows + servicesRows + `
        <div class="pr-row"><span>${S.subtotalLabel}</span><span>${propMoney(data.subtotal)} ${S.currency}</span></div>
        <div class="pr-row"><span>${S.vatLabel}</span><span>${propMoney(data.vat)} ${S.currency}</span></div>
        <div class="pr-row total"><span>${S.totalLabel}</span><span>${propMoney(data.total)} ${S.currency}</span></div>` : `<div class="pr-row"><span>${S.noPricing}</span><span>—</span></div>`}
      </div>
      <div class="thanks">${S.thanks}</div>
      <div class="closing-logo"><img src="${PROPOSAL_LOGO_NAVY}" alt="neo LIFE"><div class="en">SMART HOME SOLUTIONS</div></div>
      ${proposalFoot()}
    </div>`;
  }

  function buildProposalHtml(data) {
    const S = PROPOSAL_STR[data.lang];
    const net = proposalNetworkPage(data);
    const pages = [
      proposalCoverPage(data),
      proposalIntroPage(data.lang),
      net.html,
      ...proposalSystemsOverviewPage(data),
      ...proposalMatrixPages(data),
      ...proposalSystemDetailPages(data),
      proposalPricePage(data)
    ].filter(Boolean);
    const projectName = ($('#projectName') && $('#projectName').value) || 'Untitled Project';
    return `<!DOCTYPE html><html lang="${S.htmlLang}" dir="${S.dir}"><head><meta charset="utf-8">
<title>${propEsc(projectName)} — ${S.docTitleSuffix}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@500;600;700;800&display=swap" rel="stylesheet">
<style>${proposalCss()}</style>
</head><body class="${data.lightPrint ? 'ink-light' : ''}" style="font-family:${S.bodyFont}">
<div class="pagewrap">${pages.join('\n')}</div>
<script>${net.script}</script>
</body></html>`;
  }

  // Opens the proposal's own on-page client-name modal rather than window.prompt(): a native
  // prompt() blocks the ENTIRE page (including whichever tab window.open() would land on),
  // and browsers simply suppress it outright once the calling tab isn't the focused one — the
  // prompt never even shows. An in-page modal has none of that: it costs no focus, so the
  // confirm button's own click is the direct user gesture that opens the print window.
  function openProposalModal() {
    const hasDevices = floors.some(f => (f.placements || []).length);
    if (!hasDevices) {
      alert('لا توجد أجهزة موضوعة في المشروع بعد. ضع الأجهزة على المخطط أولاً ثم أعد المحاولة.');
      return;
    }
    // Commissioning only makes sense for a system group the project actually uses, so its price
    // field is only shown when that group has at least one placement — same test buildProposalData
    // itself uses to decide whether to include the charge.
    const usedGroups = new Set();
    floors.forEach(f => (f.placements || []).forEach(p => {
      const cat = proposalCategoryForCode(p.code);
      const c = cat && PROPOSAL_CATEGORIES.find(x => x.key === cat);
      if (c) usedGroups.add(c.group);
    }));
    $('#svcCommissionKnxWrap').style.display = usedGroups.has('knx') ? '' : 'none';
    $('#svcCommissionElvWrap').style.display = usedGroups.has('elv') ? '' : 'none';
    $('#svcShopDrawings').checked = false;
    document.querySelectorAll('#proposalColorMode .seg-btn').forEach(o => o.classList.toggle('active', o.dataset.mode === 'color'));
    // Shares the same commissioningPrices the Legend panel's "All Floors" tab and the CSV export
    // use (lighting = KNX/control group, security = ELV/security group), so a price the engineer
    // already typed there shows up here too instead of being asked for twice.
    $('#svcCommissionKnx').value = commissioningPrices.lighting || '';
    $('#svcCommissionElv').value = commissioningPrices.security || '';
    $('#proposalOverlay').classList.remove('hidden');
  }
  function closeProposalModal() {
    $('#proposalOverlay').classList.add('hidden');
  }
  function confirmGenerateProposal() {
    // The very first thing this handler does is window.open() — it's a direct response to
    // THIS click, so the popup blocker allows it. Everything else (building the HTML, filling
    // it in) happens after, inside the already-open window.
    const w = window.open('', '_blank');
    closeProposalModal();
    if (!w) { alert('تم حظر فتح نافذة جديدة. فعّل النوافذ المنبثقة لهذا الموقع ثم أعد المحاولة.'); return; }
    const langInput = document.querySelector('input[name="proposalLang"]:checked');
    const lang = (langInput && langInput.value === 'en') ? 'en' : 'ar';
    const placeholder = lang === 'en'
      ? '<!DOCTYPE html><html lang="en" dir="ltr"><head><meta charset="utf-8"><title>Preparing…</title></head><body style="font-family:sans-serif;padding:60px;text-align:center;color:#8d93a3">Preparing your proposal…</body></html>'
      : '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>جارِ التجهيز…</title></head><body style="font-family:sans-serif;padding:60px;text-align:center;color:#8d93a3">جارِ تجهيز العرض التقديمي…</body></html>';
    w.document.write(placeholder);
    // Client name = project name: the project itself is named after the client, so there's
    // nothing extra for the engineer to type here.
    const clientName = (($('#projectName') && $('#projectName').value) || '').trim();
    // Keep the shared commissioningPrices (also used by the Legend panel and CSV export) in
    // sync with whatever was typed here, so the engineer only enters each price once.
    const knxPriceStr = ($('#svcCommissionKnx').value || '').trim();
    const elvPriceStr = ($('#svcCommissionElv').value || '').trim();
    let pricesChanged = false;
    if (knxPriceStr && commissioningPrices.lighting !== knxPriceStr) { commissioningPrices.lighting = knxPriceStr; pricesChanged = true; }
    if (elvPriceStr && commissioningPrices.security !== elvPriceStr) { commissioningPrices.security = elvPriceStr; pricesChanged = true; }
    if (pricesChanged) scheduleDraftSave();
    const services = {
      shopDrawings: !!$('#svcShopDrawings').checked,
      commissionKnx: parseFloat(knxPriceStr) || 0,
      commissionElv: parseFloat(elvPriceStr) || 0
    };
    const data = buildProposalData(clientName, lang, services);
    data.lightPrint = $('#proposalColorMode .seg-btn.active')?.dataset.mode === 'light';
    const html = buildProposalHtml(data);
    w.document.open();
    w.document.write(html);
    w.document.close();
    w.addEventListener('load', () => setTimeout(() => w.print(), 500));
  }


  init();
})();
