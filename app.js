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
        const res = await fetch(`bundles/img_bundle_${i}.json?v=${BUILD_V}`);
        const obj = await res.json();
        Object.assign(imageMap, obj);
      } catch (e) { /* that bundle just won't have images available */ }
    }));
  }

  async function loadSystems() {
    try {
      // goes through save_systems.php (a dynamic PHP response, never cached by the
      // host's CDN) rather than the static systems.json file, so a save made via
      // the Customize modal is reflected immediately on the next load for everyone
      const res = await fetch('save_systems.php', { cache: 'no-store' });
      systemsData = await res.json();
    } catch (e) {
      systemsData = { groups: [] };
    }
    rebuildCodeToMarkerTypeMap();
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
    });
  }

  // ---------- catalog sidebar ----------
  function imgTag(imgFile, cls) {
    const uri = imgFile && imageMap[imgFile];
    if (uri) return `<img src="${uri}" class="${cls||''}" loading="lazy" onerror="this.outerHTML='<div class=&quot;noimg ${cls||''}&quot;><i class=&quot;fa-solid fa-image&quot;></i></div>'">`;
    return `<div class="noimg ${cls||''}"><i class="fa-solid fa-image"></i></div>`;
  }

  function buildCatItem(c, onPick) {
    const row = el('div', 'catItem');
    row.dataset.code = c.code;
    if (!onPick && armedCode === c.code) row.classList.add('selected');
    row.innerHTML = `${imgTag(c.image)}
      <div class="meta"><div class="pname">${escapeHtml(c.name)}</div><div class="pcode">${escapeHtml(c.code)}</div></div>
      <div class="pprice">${money(c.price)}</div>`;
    row.addEventListener('click', () => {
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
      list.innerHTML = '<div id="catEmpty">تعذر تحميل الأنظمة — استخدم كامل الكتالوج</div>';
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
  function openCustomize() {
    customizeDraft = JSON.parse(JSON.stringify(systemsData || { groups: [] }));
    renderCustomizeBody();
    setSaveStatus('');
    $('#customizeOverlay').classList.remove('hidden');
  }
  // Every add/remove is auto-saved (debounced) as it happens — see scheduleCustomizeSave() — so
  // closing the panel any way (X, "إغلاق", clicking outside) only needs to flush whatever hasn't
  // been saved yet, never discard it. That's what fixes someone adding a bunch of products across
  // several cards and clicking away before ever pressing the "save" button.
  async function closeCustomize() {
    clearTimeout(customizeSaveTimer);
    if (customizeDraft) { try { await saveCustomize(true); } catch (e) {} }
    customizeDraft = null;
    $('#customizeOverlay').classList.add('hidden');
  }
  let customizeSaveTimer = null;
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

  async function saveCustomize(silent) {
    if (!customizeDraft) return;
    setSaveStatus('saving');
    try {
      const res = await fetch('save_systems.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(customizeDraft),
      });
      if (!res.ok) throw new Error('bad status');
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'unknown error');
      systemsData = JSON.parse(JSON.stringify(customizeDraft));
      rebuildCodeToMarkerTypeMap();
      renderSidebar();
      renderMarkers(); // a changed marker-type for a system should repaint already-placed devices right away
      setSaveStatus('saved');
      if (!silent) toast('تم حفظ التحديث');
    } catch (e) {
      setSaveStatus('error');
      if (!silent) toast('تعذر حفظ التحديث — تأكد من رفع save_systems.php على السيرفر');
    }
  }

  function armDevice(code) {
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
      items.push({ srcId, baseName, numPages: doc.numPages, selected: new Set(Array.from({ length: doc.numPages }, (_, i) => i + 1)) });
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
          `<div class="pcheck"><i class="fa-solid fa-check"></i></div><canvas></canvas><div class="pname">صفحة ${p}</div>`);
        grid.appendChild(cell);
        cell.addEventListener('click', () => {
          if (item.selected.has(p)) item.selected.delete(p); else item.selected.add(p);
          cell.classList.toggle('checked');
        });
        doc.getPage(p).then(page => {
          const vp1 = page.getViewport({ scale: 1 });
          const scale = 220 / vp1.width; // thumbnail render width; canvas is then CSS-scaled to fit the grid cell
          const vp = page.getViewport({ scale });
          const canvas = cell.querySelector('canvas');
          canvas.width = vp.width; canvas.height = vp.height;
          return page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
        }).catch(() => {});
      }
    }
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
        floors.push({ id: 'f' + (++floorCounter), name, srcId: item.srcId, pageNum: p, placements: [], zones: [] });
        added++;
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

  function renderFloorTabs() {
    const bar = $('#floorbar');
    bar.querySelectorAll('.floortab').forEach(e => e.remove());
    const addBtn = $('#addFloorTab');
    floors.forEach(f => {
      const tab = el('div', 'floortab' + (f.id === currentFloorId ? ' active' : ''));
      tab.innerHTML = `<span class="tabname" contenteditable="true" spellcheck="false">${escapeHtml(f.name)}</span><span class="closeTab"><i class="fa-solid fa-xmark"></i></span>`;
      tab.querySelector('.tabname').addEventListener('click', (e) => e.stopPropagation());
      tab.querySelector('.tabname').addEventListener('blur', (e) => { f.name = e.target.textContent.trim() || f.name; scheduleDraftSave(); });
      tab.querySelector('.tabname').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } });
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
      tab.addEventListener('click', () => switchFloor(f.id));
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
    const vp1 = page.getViewport({ scale: 1 });
    pageNaturalW = vp1.width; pageNaturalH = vp1.height;

    const renderScale = 2; // crisp raster
    const vp = page.getViewport({ scale: renderScale });
    const canvas = $('#planCanvas');
    canvas.width = vp.width; canvas.height = vp.height;
    canvas.style.width = pageNaturalW + 'px';
    canvas.style.height = pageNaturalH + 'px';
    const ctx = canvas.getContext('2d');
    await page.render({ canvasContext: ctx, viewport: vp }).promise;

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
        markerDrag = { floor, placement: p, startX: e.clientX, startY: e.clientY, startPx: p.x, startPy: p.y, moved: false, g };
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
    if (panel && !panel.classList.contains('hidden')) renderLegendBody();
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
    floor.zones = floor.zones || [];
    const zone = { id: 'z' + (++zoneCounter), name: nextZoneName(floor, name || 'Zone'), shapes: [points] };
    floor.zones.push(zone);
    selectedZoneIds = new Set([zone.id]);
    renderZones(); renderZonesPanel(); scheduleDraftSave();
    return zone;
  }
  function deleteZone(id) {
    const floor = currentFloor(); if (!floor) return;
    floor.zones = (floor.zones || []).filter(z => z.id !== id);
    selectedZoneIds.delete(id);
    renderZones(); renderZonesPanel(); scheduleDraftSave();
  }
  function renameZone(id, name) {
    const floor = currentFloor(); if (!floor) return;
    const z = (floor.zones || []).find(z => z.id === id);
    if (z && name && name.trim() && name.trim() !== z.name) { z.name = name.trim(); renderZones(); scheduleDraftSave(); }
  }
  function selectZone(id, additive) {
    if (!additive) selectedZoneIds = new Set([id]);
    else { if (selectedZoneIds.has(id)) selectedZoneIds.delete(id); else selectedZoneIds.add(id); }
    renderZones(); renderZonesPanel();
  }
  function mergeSelectedZones() {
    const floor = currentFloor();
    if (!floor || selectedZoneIds.size < 2) return;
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
        if (e.altKey) { e.stopPropagation(); startZoneClone(z, e); return; }
        e.stopPropagation();
        if (zoneVertexEdit && zoneVertexEdit !== z.id) zoneVertexEdit = null; // switching zones exits corner-edit on the old one
        selectZone(z.id, e.shiftKey);
        // plain drag (no Alt) moves the whole zone; a click with no movement just selects it (see mouseup below)
        zoneShapeDrag = { zone: z, startX: e.clientX, startY: e.clientY, startShapes: JSON.parse(JSON.stringify(z.shapes)), moved: false };
      });
      poly.addEventListener('dblclick', (e) => {
        if (zoneMode) return;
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
            vertexDrag = { zone: z, ri, pi, startX: e.clientX, startY: e.clientY, startPoint: { x: p.x, y: p.y } };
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
    const c = catalogByCode[placement.code] || { name: placement.code, code: placement.code, price: 0 };
    $('#dpImgWrap').innerHTML = imgTag(c.image);
    $('#dpName').textContent = c.name;
    $('#dpCode').textContent = c.code;
    $('#dpPrice').textContent = money(c.price);
    $('#qtyVal').textContent = placement.qty;
    $('#popupMain').classList.remove('hidden');
    $('#popupReplace').classList.add('hidden');
    $('#popupAccessory').classList.add('hidden');
    $('#popupOverlay').classList.remove('hidden');
    renderAccessoriesList(placement);

    $('#qtyMinus').onclick = () => { placement.qty = Math.max(1, placement.qty - 1); $('#qtyVal').textContent = placement.qty; renderMarkers(); renderFloorStats(); scheduleDraftSave(); refreshLegendIfOpen(); };
    $('#qtyPlus').onclick = () => { placement.qty += 1; $('#qtyVal').textContent = placement.qty; renderMarkers(); renderFloorStats(); scheduleDraftSave(); refreshLegendIfOpen(); };
    $('#btnDelete').onclick = () => {
      floor.placements = floor.placements.filter(p => p.id !== placement.id);
      closePopup(); renderMarkers(); renderFloorStats(); scheduleDraftSave(); refreshLegendIfOpen();
    };
    $('#btnReplace').onclick = () => {
      $('#popupMain').classList.add('hidden');
      $('#popupReplace').classList.remove('hidden');
      $('#replaceSearch').value = '';
      renderCatalogList('', $('#replaceList'), (newC) => {
        placement.code = newC.code;
        closePopup(); renderMarkers(); renderFloorStats(); scheduleDraftSave(); refreshLegendIfOpen();
      });
      $('#replaceSearch').oninput = (e) => renderCatalogList(e.target.value, $('#replaceList'), (newC) => {
        placement.code = newC.code;
        closePopup(); renderMarkers(); renderFloorStats(); scheduleDraftSave(); refreshLegendIfOpen();
      });
    };
    $('#btnAddAccessory').onclick = () => {
      $('#popupMain').classList.add('hidden');
      $('#popupAccessory').classList.remove('hidden');
      $('#accessorySearch').value = '';
      const pick = (newC) => {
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
  // thing — each placed device keeps its own accessories array), each with its own qty stepper
  // and a remove button; hides the whole section when there are none.
  function renderAccessoriesList(placement) {
    const wrap = $('#dpAccessoriesWrap');
    const list = $('#dpAccessoriesList');
    const accs = placement.accessories || [];
    if (!accs.length) { wrap.classList.add('hidden'); list.innerHTML = ''; return; }
    wrap.classList.remove('hidden');
    list.innerHTML = '';
    accs.forEach((a) => {
      const c = catalogByCode[a.code] || { name: a.code, code: a.code };
      const row = el('div', 'dp-accessory-row');
      row.innerHTML = `${imgTag(c.image, 'accimg')}
        <div class="meta"><div class="pname">${escapeHtml(c.name)}</div><div class="pcode">${escapeHtml(c.code)}</div></div>
        <div class="qtystepper">
          <button class="accMinus">−</button>
          <span class="accQty">${a.qty}</span>
          <button class="accPlus">+</button>
        </div>
        <button class="removeAcc" title="Remove"><i class="fa-solid fa-xmark"></i></button>`;
      row.querySelector('.accMinus').onclick = () => {
        a.qty = Math.max(1, a.qty - 1);
        row.querySelector('.accQty').textContent = a.qty;
        scheduleDraftSave(); refreshLegendIfOpen();
      };
      row.querySelector('.accPlus').onclick = () => {
        a.qty += 1;
        row.querySelector('.accQty').textContent = a.qty;
        scheduleDraftSave(); refreshLegendIfOpen();
      };
      row.querySelector('.removeAcc').onclick = () => {
        placement.accessories = accs.filter(x => x !== a);
        renderAccessoriesList(placement);
        scheduleDraftSave(); refreshLegendIfOpen();
      };
      list.appendChild(row);
    });
  }
  function closePopup() { $('#popupOverlay').classList.add('hidden'); selectedMarkerId = null; }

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
  function openLegend() {
    if (!floors.length) { toast('Add a floor plan first'); return; }
    if (!legendActiveTab || (legendActiveTab !== 'all' && !floors.find(f => f.id === legendActiveTab))) {
      legendActiveTab = floors[0].id;
    }
    renderLegendTabs();
    renderLegendBody();
    $('#legendPanel').classList.remove('hidden');
    $('#stage').classList.add('legend-open');
  }
  function closeLegendPanel() {
    $('#legendPanel').classList.add('hidden');
    $('#stage').classList.remove('legend-open');
  }
  function toggleLegendMinimized() {
    const panel = $('#legendPanel');
    panel.classList.toggle('legend-collapsed');
    const icon = $('#minimizeLegend i');
    if (icon) icon.className = panel.classList.contains('legend-collapsed') ? 'fa-solid fa-chevron-up' : 'fa-solid fa-chevron-down';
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
    document.addEventListener('mouseup', () => { dragging = false; });
  }
  function toggleLegendPanel() {
    if ($('#legendPanel').classList.contains('hidden')) openLegend();
    else closeLegendPanel();
  }
  function renderLegendTabs() {
    const bar = $('#legendTabs'); bar.innerHTML = '';
    floors.forEach(f => {
      const b = el('button', legendActiveTab === f.id ? 'active' : '', escapeHtml(f.name));
      b.onclick = () => { legendActiveTab = f.id; renderLegendTabs(); renderLegendBody(); };
      bar.appendChild(b);
    });
    const allBtn = el('button', legendActiveTab === 'all' ? 'active' : '', 'All Floors (combined)');
    allBtn.onclick = () => { legendActiveTab = 'all'; renderLegendTabs(); renderLegendBody(); };
    bar.appendChild(allBtn);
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
  // Per-floor tab: location is just the room name ("-" if none) — the floor is already the
  // section/tab. Combined "All Floors" tab: location spells out the floor too, since rows from
  // different floors are mixed together there.
  function legendRowsFor(tabId) {
    const rows = [];
    if (tabId === 'all') {
      floors.forEach(f => {
        aggregateFloorByZoneRows(f).forEach(r => {
          rows.push({ code: r.code, qty: r.qty, accessoriesQty: r.accessoriesQty, location: `${f.name} — ${r.zoneName || '-'}`, c: catalogByCode[r.code], floorId: f.id, zoneName: r.zoneName });
        });
      });
    } else {
      const floor = floors.find(f => f.id === tabId);
      if (floor) {
        aggregateFloorByZoneRows(floor).forEach(r => {
          rows.push({ code: r.code, qty: r.qty, accessoriesQty: r.accessoriesQty, location: r.zoneName || '-', c: catalogByCode[r.code], floorId: floor.id, zoneName: r.zoneName });
        });
      }
    }
    return rows.sort((a, b) => (a.c?.name || a.code).localeCompare(b.c?.name || b.code) || a.location.localeCompare(b.location));
  }
  function renderLegendBody() {
    const rows = legendRowsFor(legendActiveTab);
    const body = $('#legendBody');
    body.innerHTML = '';
    if (!rows.length) { body.innerHTML = '<div style="padding:30px;text-align:center;color:var(--ink-2)">No devices placed yet.</div>'; return; }
    const table = el('table', 'legend');
    table.innerHTML = '<thead><tr><th>Symbol</th><th>Photo</th><th>Product</th><th>Code</th><th>Qty</th><th>Location</th></tr></thead>';
    const tbody = el('tbody');
    rows.forEach(r => {
      const name = r.c ? r.c.name : r.code;
      const type = markerTypeForCode(r.code, name);
      const tr = el('tr', 'legend-row');
      tr.title = 'اضغط لتحديد مكانه في الرسمة';
      tr.innerHTML = `
        <td class="symcell"><svg width="26" height="26" viewBox="-14 -14 28 28">${markerGroup(type.key, type.color)}</svg></td>
        <td>${imgTag(r.c ? r.c.image : null)}</td>
        <td>${escapeHtml(name)}</td>
        <td>${escapeHtml(r.code)}</td>
        <td><b>${r.qty}</b>${r.accessoriesQty ? `<span class="legend-acc-badge">+${r.accessoriesQty} accessories</span>` : ''}</td>
        <td>${escapeHtml(r.location)}</td>`;
      tr.addEventListener('click', () => highlightLegendRow(r.floorId, r.code, r.zoneName));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    body.appendChild(table);
  }
  // Clicking a legend row jumps the live canvas to that floor (if needed), centers the view on
  // that device's placement(s), and pulses a highlight on every matching marker — "which one(s) is
  // this row talking about, and where are they".
  async function highlightLegendRow(floorId, code, zoneName) {
    const floor = floors.find(f => f.id === floorId);
    if (!floor) return;
    if (currentFloorId !== floorId) await switchFloor(floorId);
    const matches = floor.placements.filter(p => p.code === code && (zoneForPoint(floor, p.x, p.y)?.name || '') === (zoneName || ''));
    if (!matches.length) return;
    const cx = matches.reduce((s, p) => s + p.x, 0) / matches.length;
    const cy = matches.reduce((s, p) => s + p.y, 0) / matches.length;
    const stage = $('#stage');
    const panelEl = $('#legendPanel');
    const panelH = panelEl.classList.contains('hidden') ? 0 : panelEl.getBoundingClientRect().height;
    const visibleH = Math.max(stage.clientHeight - panelH, 80);
    zoom = Math.max(zoom, 1.3);
    panX = stage.clientWidth / 2 - cx * pageNaturalW * zoom;
    panY = visibleH / 2 - cy * pageNaturalH * zoom;
    applyTransform();
    updateMarkerScale();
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
  function legendAsText(tabId) {
    const rows = legendRowsFor(tabId);
    const label = tabId === 'all' ? 'All Floors (combined)' : (floors.find(f => f.id === tabId)?.name || tabId);
    let out = `${$('#projectName').value || 'Project'} — ${label}\n`;
    out += '='.repeat(out.length) + '\n';
    rows.forEach(r => {
      const qtyStr = r.accessoriesQty ? `${r.qty} (+${r.accessoriesQty} accessories)` : String(r.qty);
      out += `${(r.c ? r.c.name : r.code).padEnd(55)}  ${r.code.padEnd(22)}  qty ${qtyStr.padEnd(22)}  ${r.location}\n`;
    });
    return out;
  }
  function legendAsHtml() {
    let html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml($('#projectName').value || 'Project')} — Legend</title>
    <style>body{font-family:Arial,sans-serif;margin:30px;color:#0f172a}h1{font-size:20px}h2{font-size:15px;margin-top:34px;border-bottom:2px solid #e2e8f0;padding-bottom:6px}
    table{width:100%;border-collapse:collapse;margin-top:10px}th,td{border-bottom:1px solid #e2e8f0;padding:6px 10px;text-align:left;font-size:13px}
    th{color:#64748b;text-transform:uppercase;font-size:11px}img{width:36px;height:36px;object-fit:cover;border-radius:6px;background:#f1f5f9}
    .accbadge{color:#d97706;font-weight:600;font-size:11.5px;margin-inline-start:6px;white-space:nowrap}
    @media print{h2{page-break-before:always}}</style></head><body>
    <h1>${escapeHtml($('#projectName').value || 'Project')} — Device Legend</h1>`;
    const sections = [...floors.map(f => f.id), 'all'];
    sections.forEach(tabId => {
      const rows = legendRowsFor(tabId);
      if (!rows.length) return;
      const label = tabId === 'all' ? 'All Floors (combined)' : floors.find(f => f.id === tabId).name;
      html += `<h2>${escapeHtml(label)}</h2><table><thead><tr><th>Photo</th><th>Product</th><th>Code</th><th>Qty</th><th>Location</th></tr></thead><tbody>`;
      rows.forEach(r => {
        html += `<tr><td>${r.c && r.c.image && imageMap[r.c.image] ? `<img src="${imageMap[r.c.image]}">` : ''}</td><td>${escapeHtml(r.c ? r.c.name : r.code)}</td><td>${escapeHtml(r.code)}</td><td>${r.qty}${r.accessoriesQty ? `<span class="accbadge">+${r.accessoriesQty} accessories</span>` : ''}</td><td>${escapeHtml(r.location)}</td></tr>`;
      });
      html += '</tbody></table>';
    });
    html += '</body></html>';
    return html;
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
    const vp1 = page.getViewport({ scale: 1 });
    const scale = targetLongSidePx / Math.max(vp1.width, vp1.height);
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext('2d');
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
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
  function csvText() {
    const totals = aggregateAllFloors();
    return Object.entries(totals).map(([code, qty]) => `${code}\t${qty}`).join('\n');
  }
  function openCsv() {
    $('#csvOut').value = csvText();
    $('#csvOverlay').classList.remove('hidden');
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
      floors: floors.map(f => ({ id: f.id, name: f.name, srcId: f.srcId, pageNum: f.pageNum, placements: f.placements, zones: f.zones || [] })),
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
      (f.placements || []).forEach(p => { if (!p.id) p.id = 'p' + (++placementCounter); });
      (f.zones || []).forEach(z => { const zn = parseInt((z.id || 'z0').slice(1)); if (zn > zoneCounter) zoneCounter = zn; });
      return f;
    });
    $('#projectName').value = payload.name || 'Untitled Project';
    renderFloorTabs();
    if (floors.length) {
      $('#emptyState').classList.add('hidden');
      $('#viewport').classList.remove('hidden');
      $('#zoomCtrl').classList.remove('hidden');
      switchFloor(floors[0].id);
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
    applyProjectPayload(payload);
    toast('Project loaded');
  }
  function startNewProject() {
    if (floors.length && !confirm('بدء مشروع جديد سيفرغ الشاشة الحالية. إن لم تكن قد حفظت عملك على السيرفر، سيُفقد. متابعة؟')) return;
    sources = {}; floors = []; srcCounter = 0; floorCounter = 0; currentFloorId = null;
    currentServerProjectId = null;
    selectedZoneIds = new Set(); selectedMarkerId = null;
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
  async function saveProjectToServer() {
    const btn = $('#btnSaveProject');
    const origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> جارِ الحفظ...';
    try {
      const payload = buildProjectPayload();
      const res = await fetch('/projects.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: currentServerProjectId, name: payload.name, data: payload }),
      });
      if (res.status === 401) { toast('انتهت الجلسة — يرجى تسجيل الدخول من جديد'); setTimeout(() => location.reload(), 1200); return; }
      const result = await res.json();
      if (!res.ok || !result.ok) { toast('تعذر الحفظ على السيرفر: ' + (result.error || res.status)); return; }
      currentServerProjectId = result.id;
      toast('تم الحفظ على السيرفر');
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
        <div class="prow"><span></span><span class="ptotal">${money(p.total)}</span></div>`;
      card.addEventListener('click', () => openServerProject(p.id));
      body.appendChild(card);
    });
  }
  async function openServerProject(id) {
    if (floors.length && !confirm('فتح مشروع آخر سيستبدل العمل الحالي في الشاشة (نسختك المحلية المحفوظة تبقى كما هي). متابعة؟')) return;
    const body = $('#projectsBody');
    const prevHtml = body.innerHTML;
    body.innerHTML = '<div class="projects-loading"><i class="fa-solid fa-spinner fa-spin"></i> جارِ فتح المشروع...</div>';
    try {
      const res = await fetch('/projects.php?action=get&id=' + encodeURIComponent(id));
      if (res.status === 401) { body.innerHTML = '<div class="projects-error">انتهت الجلسة — يرجى تسجيل الدخول من جديد</div>'; return; }
      const result = await res.json();
      if (!res.ok || !result.ok) { body.innerHTML = prevHtml; toast('تعذر فتح المشروع'); return; }
      currentServerProjectId = result.project.id;
      applyProjectPayload(result.project.data);
      closeProjectsPanel();
      toast('تم فتح المشروع');
    } catch (e) {
      body.innerHTML = prevHtml;
      toast('تعذر الاتصال بالسيرفر');
    }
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
        floors: floors.map(f => ({ id: f.id, name: f.name, srcId: f.srcId, pageNum: f.pageNum, placements: f.placements, zones: f.zones || [] })),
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
    sources = {}; floors = []; srcCounter = 0; floorCounter = 0; currentFloorId = null;
    for (const [id, bytes] of Object.entries(payload.sources || {})) {
      sources[id] = { bytes: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), pdfDoc: null };
      const n = parseInt(id.slice(1)); if (n > srcCounter) srcCounter = n;
    }
    floors = (payload.floors || []).map(f => {
      const n = parseInt(f.id.slice(1)); if (n > floorCounter) floorCounter = n;
      (f.placements || []).forEach(p => { if (!p.id) p.id = 'p' + (++placementCounter); });
      (f.zones || []).forEach(z => { const zn = parseInt((z.id || 'z0').slice(1)); if (zn > zoneCounter) zoneCounter = zn; });
      return f;
    });
    if ($('#projectName')) $('#projectName').value = payload.name || 'Untitled Project';
    renderFloorTabs();
    if (floors.length) {
      $('#emptyState').classList.add('hidden');
      $('#viewport').classList.remove('hidden');
      $('#zoomCtrl').classList.remove('hidden');
      switchFloor(floors[0].id);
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

    $('#btnSaveProject').addEventListener('click', saveProjectToServer);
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
    $('#btnCopyLegend').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(legendAsText(legendActiveTab)); toast('Legend copied'); } catch (e) { toast('Could not copy'); }
    });
    $('#btnDownloadLegend').addEventListener('click', async () => {
      const html = legendAsHtml();
      const filename = ($('#projectName').value || 'project').replace(/[^\w\- ]+/g, '').trim() + '-legend.html';
      const ok = await downloadBlob(filename, new Blob([html], { type: 'text/html' }));
      toast(ok ? 'Legend downloaded' : 'Download was not completed');
    });
    $('#btnPrintLegendPdf').addEventListener('click', () => {
      const mode = document.querySelector('input[name=legendPrintMode]:checked')?.value || 'per-floor';
      printFloorsWithLegend(mode);
    });

    $('#btnExportCsv').addEventListener('click', openCsv);
    $('#closeCsv').addEventListener('click', () => $('#csvOverlay').classList.add('hidden'));
    $('#csvOverlay').addEventListener('click', (e) => { if (e.target.id === 'csvOverlay') $('#csvOverlay').classList.add('hidden'); });
    $('#btnCopyCsv').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText($('#csvOut').value); toast('CSV copied — paste into Daftra'); } catch (e) { toast('Could not copy'); }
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
        const floor = currentFloor();
        floor.placements.push({ id: 'p' + (++placementCounter), code: armedCode, qty: 1, x: pc.x, y: pc.y });
        renderMarkers(); renderFloorStats(); scheduleDraftSave();
      }
    });

    // drag an already-placed marker to reposition it, without deleting/replacing it
    window.addEventListener('mousemove', (e) => {
      if (!markerDrag) return;
      const dx = (e.clientX - markerDrag.startX) / zoom;
      const dy = (e.clientY - markerDrag.startY) / zoom;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) markerDrag.moved = true;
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
      if (md.moved) {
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
      if (zoneShapeDrag.moved) {
        zoneShapeDrag.zone.shapes = zoneShapeDrag.startShapes.map(ring => ring.map(p => ({ x: p.x + dx, y: p.y + dy })));
        renderZones();
      }
    });
    window.addEventListener('mouseup', () => {
      if (!zoneShapeDrag) return;
      const moved = zoneShapeDrag.moved;
      zoneShapeDrag = null;
      if (moved) scheduleDraftSave();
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
      vertexDrag = null;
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
        else if (!$('#legendPanel').classList.contains('hidden')) closeLegendPanel();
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

  init();
})();
