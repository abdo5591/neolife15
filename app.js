/* app.js — NEO LIFE floor-plan device placement tool */
(() => {
  'use strict';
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

  const $ = (sel) => document.querySelector(sel);
  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money = (n) => 'OMR ' + Number(n || 0).toFixed(3);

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
        const res = await fetch(`bundles/img_bundle_${i}.json`);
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
  }

  async function init() {
    try {
      const res = await fetch('catalog.json');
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
      items = catalog.filter(c =>
        (c.name || '').toLowerCase().includes(q) ||
        (c.code || '').toLowerCase().includes(q) ||
        (c.category || '').toLowerCase().includes(q));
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
      frag.appendChild(el('div', 'sysgroup-head', escapeHtml(g.label_ar || g.id)));
      (g.systems || []).forEach(s => {
        const isOpen = openSystemIds.has(s.id);
        const row = el('div', 'sysrow' + (isOpen ? ' open' : ''));
        row.innerHTML = `<img src="${s.icon}" onerror="this.outerHTML='<div class=&quot;noimg&quot;><i class=&quot;fa-solid fa-image&quot;></i></div>'">
          <div class="sysname">${escapeHtml(s.label_ar || s.id)}</div>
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
    const frag = document.createDocumentFragment();
    items.forEach(c => frag.appendChild(buildCatItem(c)));
    container.appendChild(frag);
  }

  // ---------- Customize (systems) modal ----------
  function openCustomize() {
    customizeDraft = JSON.parse(JSON.stringify(systemsData || { groups: [] }));
    renderCustomizeBody();
    $('#customizeOverlay').classList.remove('hidden');
  }
  function closeCustomize() {
    customizeDraft = null;
    $('#customizeOverlay').classList.add('hidden');
  }

  function renderCustomizeBody() {
    const body = $('#customizeBody');
    body.innerHTML = '';
    const groups = (customizeDraft && customizeDraft.groups) || [];
    groups.forEach(g => {
      const gWrap = el('div', 'cz-group');
      gWrap.appendChild(el('div', 'cz-group-title', escapeHtml(g.label_ar || g.id)));
      (g.systems || []).forEach(s => {
        const card = el('div', 'cz-card');
        card.innerHTML = `
          <div class="cz-card-head">
            <img src="${s.icon}" onerror="this.outerHTML='<div class=&quot;noimg&quot;><i class=&quot;fa-solid fa-image&quot;></i></div>'">
            <div class="name">${escapeHtml(s.label_ar || s.id)}</div>
          </div>
          <div class="cz-chips"></div>
          <div class="cz-addwrap">
            <input placeholder="ابحث لإضافة منتج (اسم أو كود)…">
            <div class="cz-results hidden"></div>
          </div>`;
        const chipsWrap = card.querySelector('.cz-chips');
        const renderChips = () => {
          chipsWrap.innerHTML = '';
          if (!s.codes.length) {
            chipsWrap.appendChild(el('div', 'sysempty', 'لا توجد منتجات محددة بعد'));
            return;
          }
          s.codes.forEach(code => {
            const c = catalogByCode[code];
            const chip = el('span', 'cz-chip');
            chip.innerHTML = `${escapeHtml(c ? c.name : code)} <button><i class="fa-solid fa-xmark"></i></button>`;
            chip.querySelector('button').addEventListener('click', () => {
              s.codes = s.codes.filter(x => x !== code);
              renderChips();
            });
            chipsWrap.appendChild(chip);
          });
        };
        renderChips();
        const input = card.querySelector('.cz-addwrap input');
        const results = card.querySelector('.cz-results');
        input.addEventListener('input', () => {
          const q = input.value.trim().toLowerCase();
          if (!q) { results.classList.add('hidden'); results.innerHTML = ''; return; }
          const matches = catalog.filter(c =>
            !s.codes.includes(c.code) &&
            ((c.name || '').toLowerCase().includes(q) || (c.code || '').toLowerCase().includes(q))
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

  async function saveCustomize() {
    try {
      const res = await fetch('save_systems.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(customizeDraft),
      });
      if (!res.ok) throw new Error('bad status');
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'unknown error');
      systemsData = customizeDraft;
      closeCustomize();
      renderSidebar();
      toast('تم حفظ التحديث');
    } catch (e) {
      toast('تعذر حفظ التحديث — تأكد من رفع save_systems.php على السيرفر');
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

  async function addFloorsFromFiles(fileList) {
    const files = Array.from(fileList);
    if (!files.length) return;
    for (const file of files) {
      const buf = new Uint8Array(await file.arrayBuffer());
      const srcId = 's' + (++srcCounter);
      sources[srcId] = { bytes: buf, pdfDoc: null };
      let doc;
      try { doc = await bytesToPdfDoc(srcId); }
      catch (e) { toast(`Could not read "${file.name}" as a PDF`); delete sources[srcId]; continue; }
      const baseName = file.name.replace(/\.pdf$/i, '');
      if (files.length === 1 && doc.numPages > 1) {
        for (let p = 1; p <= doc.numPages; p++) {
          floors.push({ id: 'f' + (++floorCounter), name: `${baseName} — Page ${p}`, srcId, pageNum: p, placements: [] });
        }
      } else {
        floors.push({ id: 'f' + (++floorCounter), name: baseName, srcId, pageNum: 1, placements: [] });
      }
    }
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

    fitToContainer();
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

  // ---------- markers ----------
  function renderMarkers() {
    const floor = currentFloor();
    const svg = $('#markerSvg');
    svg.innerHTML = '';
    if (!floor) return;
    floor.placements.forEach(p => {
      const cat = catalogByCode[p.code];
      const type = classify(cat ? cat.name : '');
      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.setAttribute('class', 'marker');
      g.dataset.nx = p.x; g.dataset.ny = p.y;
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
        e.stopPropagation();
        e.preventDefault();
        clearTimeout(hoverTimer);
        hideMarkerTooltip();
        markerDrag = { floor, placement: p, startX: e.clientX, startY: e.clientY, startPx: p.x, startPy: p.y, moved: false, g };
        g.classList.add('dragging');
      });
      svg.appendChild(g);
    });
  }

  // ---------- marker hover tooltip (shows device specs without clicking) ----------
  function showMarkerTooltip(p, evt) {
    const c = catalogByCode[p.code] || { name: p.code, code: p.code, price: 0 };
    const tip = $('#markerTooltip');
    tip.innerHTML = `<div class="mt-name">${escapeHtml(c.name)}</div>
      <div class="mt-code">${escapeHtml(c.code)}</div>
      <div class="mt-price">${money(c.price)}${p.qty > 1 ? ' × ' + p.qty : ''}</div>`;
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
    $('#popupOverlay').classList.remove('hidden');

    $('#qtyMinus').onclick = () => { placement.qty = Math.max(1, placement.qty - 1); $('#qtyVal').textContent = placement.qty; renderMarkers(); renderFloorStats(); scheduleDraftSave(); };
    $('#qtyPlus').onclick = () => { placement.qty += 1; $('#qtyVal').textContent = placement.qty; renderMarkers(); renderFloorStats(); scheduleDraftSave(); };
    $('#btnDelete').onclick = () => {
      floor.placements = floor.placements.filter(p => p.id !== placement.id);
      closePopup(); renderMarkers(); renderFloorStats(); scheduleDraftSave();
    };
    $('#btnReplace').onclick = () => {
      $('#popupMain').classList.add('hidden');
      $('#popupReplace').classList.remove('hidden');
      $('#replaceSearch').value = '';
      renderCatalogList('', $('#replaceList'), (newC) => {
        placement.code = newC.code;
        closePopup(); renderMarkers(); renderFloorStats(); scheduleDraftSave();
      });
      $('#replaceSearch').oninput = (e) => renderCatalogList(e.target.value, $('#replaceList'), (newC) => {
        placement.code = newC.code;
        closePopup(); renderMarkers(); renderFloorStats(); scheduleDraftSave();
      });
    };
  }
  function closePopup() { $('#popupOverlay').classList.add('hidden'); selectedMarkerId = null; }

  // ---------- legend ----------
  function aggregateAllFloors() {
    const totals = {}; // code -> qty
    floors.forEach(f => f.placements.forEach(p => { totals[p.code] = (totals[p.code] || 0) + p.qty; }));
    return totals;
  }
  function aggregateFloor(floor) {
    const totals = {};
    floor.placements.forEach(p => { totals[p.code] = (totals[p.code] || 0) + p.qty; });
    return totals;
  }

  let legendActiveTab = 'all';
  function openLegend() {
    if (!floors.length) { toast('Add a floor plan first'); return; }
    legendActiveTab = floors[0].id;
    renderLegendTabs();
    renderLegendBody();
    $('#legendOverlay').classList.remove('hidden');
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
  function legendRowsFor(tabId) {
    const totals = tabId === 'all' ? aggregateAllFloors() : aggregateFloor(floors.find(f => f.id === tabId));
    return Object.entries(totals).map(([code, qty]) => ({ code, qty, c: catalogByCode[code] })).sort((a, b) => (a.c?.name || a.code).localeCompare(b.c?.name || b.code));
  }
  function renderLegendBody() {
    const rows = legendRowsFor(legendActiveTab);
    const body = $('#legendBody');
    if (!rows.length) { body.innerHTML = '<div style="padding:30px;text-align:center;color:var(--ink-2)">No devices placed yet.</div>'; return; }
    let html = '<table class="legend"><thead><tr><th>Symbol</th><th>Photo</th><th>Product</th><th>Code</th><th>Qty</th></tr></thead><tbody>';
    rows.forEach(r => {
      const name = r.c ? r.c.name : r.code;
      const type = classify(name);
      html += `<tr>
        <td class="symcell"><svg width="26" height="26" viewBox="-14 -14 28 28">${markerGroup(type.key, type.color)}</svg></td>
        <td>${imgTag(r.c ? r.c.image : null)}</td>
        <td>${escapeHtml(name)}</td>
        <td>${escapeHtml(r.code)}</td>
        <td><b>${r.qty}</b></td>
      </tr>`;
    });
    html += '</tbody></table>';
    body.innerHTML = html;
  }
  function legendAsText(tabId) {
    const rows = legendRowsFor(tabId);
    const label = tabId === 'all' ? 'All Floors (combined)' : (floors.find(f => f.id === tabId)?.name || tabId);
    let out = `${$('#projectName').value || 'Project'} — ${label}\n`;
    out += '='.repeat(out.length) + '\n';
    rows.forEach(r => { out += `${(r.c ? r.c.name : r.code).padEnd(55)}  ${r.code.padEnd(22)}  qty ${r.qty}\n`; });
    return out;
  }
  function legendAsHtml() {
    let html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml($('#projectName').value || 'Project')} — Legend</title>
    <style>body{font-family:Arial,sans-serif;margin:30px;color:#0f172a}h1{font-size:20px}h2{font-size:15px;margin-top:34px;border-bottom:2px solid #e2e8f0;padding-bottom:6px}
    table{width:100%;border-collapse:collapse;margin-top:10px}th,td{border-bottom:1px solid #e2e8f0;padding:6px 10px;text-align:left;font-size:13px}
    th{color:#64748b;text-transform:uppercase;font-size:11px}img{width:36px;height:36px;object-fit:cover;border-radius:6px;background:#f1f5f9}
    @media print{h2{page-break-before:always}}</style></head><body>
    <h1>${escapeHtml($('#projectName').value || 'Project')} — Device Legend</h1>`;
    const sections = [...floors.map(f => f.id), 'all'];
    sections.forEach(tabId => {
      const rows = legendRowsFor(tabId);
      if (!rows.length) return;
      const label = tabId === 'all' ? 'All Floors (combined)' : floors.find(f => f.id === tabId).name;
      html += `<h2>${escapeHtml(label)}</h2><table><thead><tr><th>Photo</th><th>Product</th><th>Code</th><th>Qty</th></tr></thead><tbody>`;
      rows.forEach(r => {
        html += `<tr><td>${r.c && r.c.image && imageMap[r.c.image] ? `<img src="${imageMap[r.c.image]}">` : ''}</td><td>${escapeHtml(r.c ? r.c.name : r.code)}</td><td>${escapeHtml(r.code)}</td><td>${r.qty}</td></tr>`;
      });
      html += '</tbody></table>';
    });
    html += '</body></html>';
    return html;
  }

  // ---------- CSV ----------
  function csvText() {
    const totals = aggregateAllFloors();
    return Object.entries(totals).map(([code, qty]) => `${code},${qty}`).join('\n');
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
  async function saveProject() {
    const srcPayload = {};
    for (const [id, s] of Object.entries(sources)) srcPayload[id] = u8ToB64(s.bytes);
    const payload = {
      app: 'neolife-plan-placement', version: 1,
      name: $('#projectName').value || 'Untitled Project',
      sources: srcPayload,
      floors: floors.map(f => ({ id: f.id, name: f.name, srcId: f.srcId, pageNum: f.pageNum, placements: f.placements })),
    };
    const json = JSON.stringify(payload);
    const filename = (payload.name || 'project').replace(/[^\w\- ]+/g, '').trim() + '.neoplan.json';
    const ok = await downloadBlob(filename, new Blob([json], { type: 'application/json' }));
    toast(ok ? 'Project saved' : 'Download isn\'t available here — try again, or use Export CSV / Legend to keep your work');
  }
  async function loadProjectFile(file) {
    const text = await file.text();
    let payload;
    try { payload = JSON.parse(text); } catch (e) { toast('That file is not a valid project file'); return; }
    sources = {}; floors = []; srcCounter = 0; floorCounter = 0; currentFloorId = null;
    for (const [id, b64] of Object.entries(payload.sources || {})) {
      sources[id] = { bytes: b64ToU8(b64), pdfDoc: null };
      const n = parseInt(id.slice(1)); if (n > srcCounter) srcCounter = n;
    }
    floors = (payload.floors || []).map(f => {
      const n = parseInt(f.id.slice(1)); if (n > floorCounter) floorCounter = n;
      (f.placements || []).forEach(p => { if (!p.id) p.id = 'p' + (++placementCounter); });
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
    toast('Project loaded');
    scheduleDraftSave();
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
        floors: floors.map(f => ({ id: f.id, name: f.name, srcId: f.srcId, pageNum: f.pageNum, placements: f.placements })),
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

    $('#btnCustomize').addEventListener('click', openCustomize);
    $('#closeCustomize').addEventListener('click', closeCustomize);
    $('#btnCloseCustomize2').addEventListener('click', closeCustomize);
    $('#customizeOverlay').addEventListener('click', (e) => { if (e.target.id === 'customizeOverlay') closeCustomize(); });
    $('#btnSaveCustomize').addEventListener('click', saveCustomize);

    if (!pdfAvailable) {
      toast('The PDF engine failed to load from the network — plan upload is unavailable this session');
    }
    $('#btnEmptyUpload').addEventListener('click', () => { if (!pdfAvailable) { toast('PDF engine unavailable — try reloading the page'); return; } $('#fileInputFloor').click(); });
    $('#addFloorTab').addEventListener('click', () => { if (!pdfAvailable) { toast('PDF engine unavailable — try reloading the page'); return; } $('#fileInputFloor').click(); });
    $('#fileInputFloor').addEventListener('change', (e) => { addFloorsFromFiles(e.target.files); e.target.value = ''; });

    $('#btnSaveProject').addEventListener('click', saveProject);
    $('#btnLoadProject').addEventListener('click', () => $('#fileInputProject').click());
    $('#fileInputProject').addEventListener('change', (e) => { if (e.target.files[0]) loadProjectFile(e.target.files[0]); e.target.value = ''; });
    $('#projectName').addEventListener('input', scheduleDraftSave);

    $('#closePopup').addEventListener('click', closePopup);
    $('#popupOverlay').addEventListener('click', (e) => { if (e.target.id === 'popupOverlay') closePopup(); });
    $('#btnCancelReplace').addEventListener('click', () => { $('#popupReplace').classList.add('hidden'); $('#popupMain').classList.remove('hidden'); });

    $('#btnLegend').addEventListener('click', openLegend);
    $('#closeLegend').addEventListener('click', () => $('#legendOverlay').classList.add('hidden'));
    $('#legendOverlay').addEventListener('click', (e) => { if (e.target.id === 'legendOverlay') $('#legendOverlay').classList.add('hidden'); });
    $('#btnCopyLegend').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(legendAsText(legendActiveTab)); toast('Legend copied'); } catch (e) { toast('Could not copy'); }
    });
    $('#btnDownloadLegend').addEventListener('click', async () => {
      const html = legendAsHtml();
      const filename = ($('#projectName').value || 'project').replace(/[^\w\- ]+/g, '').trim() + '-legend.html';
      const ok = await downloadBlob(filename, new Blob([html], { type: 'text/html' }));
      toast(ok ? 'Legend downloaded' : 'Download was not completed');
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
      if (e.target.closest('.marker')) return;
      dragging = true; movedFar = false;
      dragStart = { x: e.clientX, y: e.clientY, panX, panY };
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
        const wrapRect = $('#canvasWrap').getBoundingClientRect();
        const localX = (e.clientX - wrapRect.left) / zoom;
        const localY = (e.clientY - wrapRect.top) / zoom;
        if (localX < 0 || localY < 0 || localX > pageNaturalW || localY > pageNaturalH) return;
        const floor = currentFloor();
        floor.placements.push({ id: 'p' + (++placementCounter), code: armedCode, qty: 1, x: localX / pageNaturalW, y: localY / pageNaturalH });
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

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (armedCode) disarm();
        else if (!$('#popupOverlay').classList.contains('hidden')) closePopup();
      }
    });
  }

  init();
})();
