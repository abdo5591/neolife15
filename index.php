<?php require_once __DIR__ . '/auth.php'; auth_require_page(); ?>
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>NEO LIFE — Floor Plan Device Placement</title>
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css">
<style>
  :root{
    --bg:#0f172a; --panel:#ffffff; --panel-2:#f8fafc; --border:#e2e8f0;
    --ink:#0f172a; --ink-2:#64748b; --accent:#2563eb; --accent-ink:#ffffff;
    --good:#16a34a; --warn:#d97706; --danger:#dc2626;
    --radius:10px;
  }
  *{box-sizing:border-box}
  html,body{height:100%;margin:0}
  body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:var(--ink);background:var(--panel-2);display:flex;flex-direction:column;overflow:hidden}
  button{font-family:inherit;cursor:pointer}
  input,button{font-size:14px}
  .hidden{display:none !important}

  /* ---- Top bar ---- */
  #topbar{display:flex;align-items:center;gap:14px;padding:10px 16px;background:var(--bg);color:#fff;flex:0 0 auto;z-index:20}
  #topbar .brand{font-weight:700;font-size:15px;letter-spacing:.3px;white-space:nowrap}
  #topbar .brand span{color:#60a5fa}
  #projectName{background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.2);color:#fff;border-radius:7px;padding:7px 10px;min-width:220px}
  #projectName::placeholder{color:rgba(255,255,255,.5)}
  .spacer{flex:1}
  .topbtn{display:flex;align-items:center;gap:6px;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.18);color:#fff;border-radius:7px;padding:7px 12px;white-space:nowrap}
  .topbtn:hover{background:rgba(255,255,255,.16)}
  .topbtn.primary{background:var(--accent);border-color:var(--accent)}
  .topbtn.primary:hover{background:#1d4ed8}
  #fileInputFloor{display:none}
  #fileInputProject{display:none}

  /* ---- Floor tabs ---- */
  #floorbar{display:flex;align-items:center;gap:4px;padding:8px 16px;background:#1e293b;flex:0 0 auto;overflow-x:auto}
  .floortab{display:flex;align-items:center;gap:8px;background:#334155;color:#cbd5e1;border-radius:8px 8px 0 0;padding:8px 14px;white-space:nowrap;border:1px solid transparent}
  .floortab.active{background:var(--panel-2);color:var(--ink);font-weight:600}
  .floortab{cursor:pointer;user-select:none;position:relative}
  .floortab .tabname{outline:none}
  .floortab .tabname[contenteditable="true"]{cursor:text;user-select:text;background:rgba(255,255,255,.12);border-radius:4px;padding:0 4px;margin:0 -4px;box-shadow:0 0 0 1px var(--accent)}
  .floortab.active .tabname[contenteditable="true"]{background:#fff}
  .floortab .renameTab{opacity:0;font-size:11px;padding:2px;transition:opacity .12s}
  .floortab:hover .renameTab{opacity:.55}
  .floortab .renameTab:hover{opacity:1;color:var(--accent)}
  .floortab.dragging{opacity:.45}
  .floortab.drop-before{box-shadow:inset 3px 0 0 var(--accent)}
  .floortab.drop-after{box-shadow:inset -3px 0 0 var(--accent)}
  .floortab .closeTab{opacity:.6;font-size:12px;padding:2px}
  .floortab .closeTab:hover{opacity:1;color:var(--danger)}
  #addFloorTab{color:#cbd5e1;background:transparent;border:1px dashed #475569;border-radius:8px;padding:7px 12px}
  #addFloorTab:hover{color:#fff;border-color:#94a3b8}

  /* ---- Main layout ---- */
  #main{flex:1;display:flex;min-height:0}
  #stage{flex:1;position:relative;overflow:hidden;background:
      linear-gradient(45deg,#eef1f5 25%,transparent 25%),
      linear-gradient(-45deg,#eef1f5 25%,transparent 25%),
      linear-gradient(45deg,transparent 75%,#eef1f5 75%),
      linear-gradient(-45deg,transparent 75%,#eef1f5 75%);
    background-size:20px 20px;background-position:0 0,0 10px,10px -10px,-10px 0px;background-color:#f4f6f9}
  #emptyState{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:14px;color:var(--ink-2)}
  #emptyState i{font-size:46px;opacity:.3}
  #emptyState button{background:var(--accent);color:#fff;border:none;border-radius:8px;padding:12px 20px;font-weight:600;font-size:15px}

  #viewport{position:absolute;inset:0;cursor:default}
  #viewport.armed{cursor:crosshair}
  #canvasWrap{position:absolute;top:0;left:0;transform-origin:0 0;box-shadow:0 2px 24px rgba(0,0,0,.18)}
  #planCanvas{display:block;background:#fff}
  #markerSvg{position:absolute;top:0;left:0;overflow:visible;pointer-events:none}
  #markerTooltip{position:fixed;z-index:50;background:#0f172a;color:#fff;padding:7px 11px;border-radius:8px;font-size:12px;line-height:1.45;pointer-events:none;box-shadow:0 6px 18px rgba(0,0,0,.3);max-width:240px}
  #markerTooltip .mt-name{font-weight:700;margin-bottom:2px}
  #markerTooltip .mt-code{color:#94a3b8;font-size:11px;margin-bottom:3px}
  #markerTooltip .mt-price{color:#4ade80;font-weight:600}
  #markerTooltip .mt-acc{color:#fbbf24;font-weight:600;font-size:11px;margin-top:2px}
  .marker{cursor:grab;pointer-events:auto}
  .marker.dragging{cursor:grabbing}
  .marker.dragging circle:first-child{filter:brightness(1.25)}
  .marker:hover circle:first-child{filter:brightness(1.15)}
  .marker text{font:700 11px sans-serif;fill:#fff;text-anchor:middle;dominant-baseline:central;pointer-events:none}
  .marker .qtybadge{fill:#fff}
  .marker .qtytext{font:700 10px sans-serif;fill:#0f172a;text-anchor:middle;dominant-baseline:central;pointer-events:none}
  @keyframes markerPulseGlow{0%{filter:drop-shadow(0 0 0px #2563eb)}50%{filter:drop-shadow(0 0 9px #2563eb)}100%{filter:drop-shadow(0 0 0px #2563eb)}}
  .marker.highlight{animation:markerPulseGlow 1.1s ease-out infinite}
  /* A legend row's "+N accessories" note can cover several placements where only some of them
     actually carry an accessory — pulsing all of them the same blue leaves no way to tell which
     one. These get an amber pulse instead, so they stand out from their plain-blue neighbors. */
  @keyframes markerPulseGlowAcc{0%{filter:drop-shadow(0 0 0px #d97706)}50%{filter:drop-shadow(0 0 10px #d97706)}100%{filter:drop-shadow(0 0 0px #d97706)}}
  .marker.highlight.highlight-acc{animation:markerPulseGlowAcc 1.1s ease-out infinite}

  #zoomCtrl{position:absolute;right:16px;bottom:16px;display:flex;flex-direction:column;background:#fff;border:1px solid var(--border);border-radius:9px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.08);z-index:5;transition:bottom .2s}

  /* ---- Device Legend — a small floating card docked in a corner of the drawing itself, not a
     full-width fixed drawer: it only covers a small part of the plan, can be resized (drag its
     bottom-right corner) and dragged by its header to anywhere over the canvas. ---- */
  #legendPanel{position:absolute;left:16px;top:16px;bottom:16px;width:340px;min-width:260px;min-height:150px;max-width:calc(100% - 32px);max-height:calc(100% - 32px);resize:horizontal;overflow:hidden;background:#fff;border:1px solid var(--border);border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.22);display:flex;flex-direction:column;z-index:15;padding:10px 11px 9px;transition:transform .25s ease}
  #legendPanel.legend-peek-hidden{transform:translateX(calc(-100% - 20px));pointer-events:none}
  #legendPanel.legend-collapsed{height:auto!important;bottom:auto!important;width:260px;resize:none}
  #legendPanel.legend-collapsed #legendTabs,#legendPanel.legend-collapsed #legendBody,#legendPanel.legend-collapsed .legend-actions{display:none}
  #legendEdgeZone{position:absolute;left:0;top:0;bottom:0;width:18px;z-index:14}
  #legendPanel .legend-head{display:flex;align-items:flex-start;justify-content:space-between;margin-bottom:5px;cursor:move;user-select:none}
  #legendPanel .legend-head h2{margin:0;font-size:14px}
  #legendPanel .legend-head .sub{color:var(--ink-2);font-size:10.5px;margin-top:1px;line-height:1.3}
  #legendPanel .legend-head-btns{display:flex;gap:5px;flex:0 0 auto}
  #legendPanel .legend-head-btns button{width:30px;height:30px;font-size:14px;border:none;background:var(--panel-2);border-radius:7px;color:var(--ink-2)}
  #legendPanel .legend-head-btns button:hover{background:var(--border);color:var(--ink)}
  /* Panel layout: header, one-line floor chooser, the table (takes all the room left, scrolls),
     then compact actions — so the table stays visible at normal browser zoom. */
  #legendPanel .modalTabs{margin-bottom:6px;flex:0 0 auto;display:block}
  #legendPanel .legend-floor-select{width:100%;padding:8px 10px;border:1px solid var(--border);border-radius:8px;font:inherit;font-size:13px;background:#fff;color:var(--ink);cursor:pointer}
  #legendPanel .legend-floor-select:focus{outline:2px solid var(--accent);outline-offset:1px}
  #legendPanel #legendBody{overflow:auto;flex:1 1 auto;min-height:160px}
  #legendPanel table.legend th{padding:5px 6px;font-size:11px}
  #legendPanel table.legend td{padding:7px 6px;font-size:14px}
  #legendPanel table.legend img,#legendPanel .legend .noimg{width:30px;height:30px;border-radius:5px}
  #legendPanel .legend-actions{flex:0 0 auto;flex-wrap:wrap;gap:6px;margin-top:8px}
  #legendPanel .legend-actions .btn{flex:1 1 0;font-size:12.5px;padding:8px 10px;min-height:36px;white-space:nowrap}
  #legendPanel .seg-toggle{display:flex;border:1px solid var(--border);border-radius:8px;overflow:hidden;flex:1 1 100%}
  #legendPanel .seg-btn{flex:1;border:none;background:#f8fafc;color:var(--ink-2);padding:7px 8px;font-size:12px;cursor:pointer;font-family:inherit;line-height:1.3}
  #legendPanel .seg-btn:not(:last-child){border-inline-end:1px solid var(--border)}
  #legendPanel .seg-btn.active{background:var(--accent);color:#fff;font-weight:600}
  #legendPanel .seg-btn:hover:not(.active){background:#eef2f7}
  .legend-row{cursor:pointer}
  .legend-row:hover{background:#eff6ff}
  .printopts{display:flex;align-items:center;gap:14px;font-size:12.5px;color:var(--ink-2);margin-inline-start:auto}
  .printopts label{display:flex;align-items:center;gap:5px;cursor:pointer;white-space:nowrap}
  .panelClose{flex:0 0 auto;width:28px;height:28px;border:none;background:#f1f5f9;border-radius:999px;color:var(--ink-2)}
  .panelClose:hover{background:#e2e8f0}
  #zoomCtrl button{width:38px;height:38px;border:none;background:#fff;font-size:16px;color:var(--ink)}
  #zoomCtrl button:hover{background:#f1f5f9}
  #zoomCtrl button+button{border-top:1px solid var(--border)}

  #armedBanner{position:absolute;left:50%;top:14px;transform:translateX(-50%);background:var(--accent);color:#fff;padding:9px 16px;border-radius:999px;font-weight:600;font-size:13px;display:flex;align-items:center;gap:10px;box-shadow:0 4px 14px rgba(37,99,235,.35);z-index:6}
  #armedBanner button{background:rgba(255,255,255,.2);border:none;color:#fff;border-radius:999px;padding:4px 10px;font-size:12px}

  /* ---- Sidebar ---- */
  #sidebar{width:320px;flex:0 0 320px;background:#fff;border-left:1px solid var(--border);display:flex;flex-direction:column;min-height:0}
  #sidebar .sechead{padding:12px 14px 8px;font-weight:700;font-size:13px;color:var(--ink-2);text-transform:uppercase;letter-spacing:.04em}
  #searchWrap{padding:0 14px 10px}
  #searchBox{width:100%;padding:9px 11px;border:1px solid var(--border);border-radius:8px}
  #catList{flex:1;overflow-y:auto;padding:0 8px 8px}
  .catItem{display:flex;gap:10px;align-items:center;padding:8px;border-radius:9px;border:1px solid transparent}
  .catItem:hover{background:var(--panel-2)}
  .catItem.selected{background:#eff6ff;border-color:#bfdbfe}
  .catItem img,.catItem .noimg{width:40px;height:40px;border-radius:7px;object-fit:cover;background:#f1f5f9;flex:0 0 auto}
  .catItem .noimg{display:flex;align-items:center;justify-content:center;color:#cbd5e1;font-size:16px}
  .catItem .meta{min-width:0;flex:1}
  .catItem .pname{font-size:12.5px;font-weight:600;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
  .catItem .pcode{font-size:10.5px;color:var(--ink-2)}
  .catItem .pprice{font-size:12px;font-weight:700;color:var(--good);white-space:nowrap}
  #catEmpty{padding:30px 14px;text-align:center;color:var(--ink-2);font-size:13px}
  #floorStats{padding:10px 14px;border-top:1px solid var(--border);font-size:12.5px;color:var(--ink-2)}
  #floorStats b{color:var(--ink)}

  /* ---- Popup ---- */
  .overlay{position:fixed;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;z-index:100}
  .popup{background:#fff;border-radius:14px;box-shadow:0 20px 60px rgba(0,0,0,.25);max-width:92vw}
  #devicePopup{width:340px;padding:18px}
  .dp-head{display:flex;gap:12px;margin-bottom:12px}
  .dp-head img,.dp-head .noimg{width:72px;height:72px;border-radius:10px;object-fit:cover;background:#f1f5f9;flex:0 0 auto}
  .dp-head .noimg{display:flex;align-items:center;justify-content:center;color:#cbd5e1;font-size:24px}
  .dp-name{font-weight:700;font-size:14.5px;line-height:1.3;margin-bottom:4px}
  .dp-code{font-size:12px;color:var(--ink-2);margin-bottom:4px}
  .dp-price{font-weight:700;color:var(--good)}
  .dp-row{display:flex;align-items:center;justify-content:space-between;margin:14px 0}
  .qtystepper{display:flex;align-items:center;gap:0;border:1px solid var(--border);border-radius:8px;overflow:hidden}
  .qtystepper button{width:34px;height:34px;border:none;background:#f8fafc;font-size:16px}
  .qtystepper button:hover{background:#eef2f7}
  .qtystepper span{width:40px;text-align:center;font-weight:700}
  .dp-actions{display:flex;gap:8px;margin-top:6px}
  .btn{border:none;border-radius:8px;padding:10px 14px;font-weight:600;font-size:13px;flex:1;text-align:center}
  .btn.ghost{background:#f1f5f9;color:var(--ink)}
  .btn.ghost:hover{background:#e2e8f0}
  .btn.danger{background:#fee2e2;color:var(--danger)}
  .btn.danger:hover{background:#fecaca}
  .btn.primary{background:var(--accent);color:#fff}
  .btn.primary:hover{background:#1d4ed8}
  .btn.gold{background:#14213D;color:#E8C878}
  .btn.gold:hover{background:#0D1830}
  #closePopup,.closeModal{position:absolute;top:12px;right:12px;width:28px;height:28px;border:none;background:#f1f5f9;border-radius:999px;color:var(--ink-2)}
  #closePopup:hover,.closeModal:hover{background:#e2e8f0}
  #devicePopup{position:relative}

  /* ---- Replace mode inside popup ---- */
  #replaceSearch{width:100%;padding:8px 10px;border:1px solid var(--border);border-radius:8px;margin-bottom:8px}
  #replaceList{max-height:260px;overflow-y:auto}

  /* ---- Smart Home Proposal modal ---- */

  /* ---- Accessories inside popup ---- */
  #accessorySearch{width:100%;padding:8px 10px;border:1px solid var(--border);border-radius:8px;margin-bottom:8px}
  #accessoryList{max-height:260px;overflow-y:auto}
  .dp-accessories-wrap{margin:10px 0 2px;border-top:1px solid var(--border);padding-top:10px}
  .dp-accessories-head{font-size:11px;font-weight:700;color:var(--ink-2);text-transform:uppercase;letter-spacing:.03em;margin-bottom:6px}
  .dp-accessory-row{display:flex;align-items:center;gap:8px;padding:5px 0}
  .dp-accessory-row img,.dp-accessory-row .noimg{width:30px;height:30px;border-radius:6px;object-fit:cover;background:#f1f5f9;flex:0 0 auto}
  .dp-accessory-row .noimg{display:flex;align-items:center;justify-content:center;color:#cbd5e1;font-size:13px}
  .dp-accessory-row .meta{flex:1;min-width:0}
  .dp-accessory-row .pname{font-size:12.5px;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .dp-accessory-row .pcode{font-size:10.5px;color:var(--ink-2)}
  .dp-accessory-row .qtystepper button{width:26px;height:26px;font-size:13px}
  .dp-accessory-row .qtystepper span{width:28px;font-size:12.5px}
  .dp-accessory-row .removeAcc{border:none;background:none;color:var(--ink-2);width:24px;height:24px;border-radius:999px}
  .dp-accessory-row .removeAcc:hover{background:#fee2e2;color:var(--danger)}
  .dp-accessory-row .pprice{color:var(--accent);font-weight:600}
  .dp-accessories-total{display:flex;justify-content:space-between;gap:8px;font-size:12.5px;font-weight:700;color:var(--ink);border-top:1px solid var(--border);margin-top:6px;padding-top:8px}
  .dp-accessories-total span:last-child{color:var(--accent)}

  /* Hover preview: a larger image + extra details shown while the pointer is over an accessory
     row. Always present in the DOM (see index.php), hidden via opacity/transform only — never
     display:none — so position can be measured before the fade-in starts, and the fade-out on
     mouseleave (see hideAccHoverPreview() in app.js) stays smooth. */
  .acc-hover-preview{position:fixed;z-index:150;width:230px;background:#fff;border:1px solid var(--border);
    border-radius:12px;box-shadow:0 16px 40px rgba(0,0,0,.25);padding:12px;
    opacity:0;transform:translateY(6px) scale(.96);pointer-events:none;
    transition:opacity .18s ease,transform .18s ease}
  .acc-hover-preview.show{opacity:1;transform:translateY(0) scale(1)}
  .acc-hover-preview .ahp-img{width:100%;height:150px;object-fit:contain;border-radius:8px;background:#f8fafc;margin-bottom:8px;display:block}
  .acc-hover-preview .noimg.ahp-img{display:flex;align-items:center;justify-content:center;color:#cbd5e1;font-size:30px}
  .acc-hover-preview .ahp-name{font-weight:700;font-size:13.5px;line-height:1.3;margin-bottom:2px}
  .acc-hover-preview .ahp-code{font-size:11px;color:var(--ink-2);margin-bottom:6px}
  .acc-hover-preview .ahp-price{font-weight:700;color:var(--accent);font-size:13px;margin-bottom:6px}
  .acc-hover-preview .ahp-desc{font-size:11.5px;color:var(--ink-2);line-height:1.5;max-height:110px;overflow:hidden}
  .acc-hover-preview .ahp-divider{height:1px;background:var(--border);margin:8px 0}
  .acc-hover-preview .ahp-section-title{font-size:11px;font-weight:700;color:var(--ink-2);margin-bottom:5px}
  .acc-hover-preview .ahp-line{display:flex;justify-content:space-between;gap:8px;font-size:11.5px;color:var(--ink);padding:2px 0}
  .acc-hover-preview .ahp-total{display:flex;justify-content:space-between;gap:8px;font-size:12.5px;font-weight:700;color:var(--accent);border-top:1px solid var(--border);margin-top:6px;padding-top:6px}
  .legend-acc-badge{color:var(--warn);font-weight:600;font-size:11.5px;margin-inline-start:6px;white-space:nowrap}
  .fixedrow-price{font-size:12.5px;color:var(--ink-2);margin-top:3px;display:flex;align-items:center;gap:5px}
  .legend-fixed-row{background:#fffbeb;cursor:default}
  .legend-fixed-row:hover{background:#fffbeb}
  .legend-fixed-row .symcell i{color:var(--warn);font-size:15px}
  .commissioning-price-input{width:90px;padding:6px 7px;font-size:13.5px;border:1px solid var(--border);border-radius:6px}

  /* ---- Legend / CSV modal ---- */
  .bigmodal{width:720px;max-width:94vw;max-height:86vh;display:flex;flex-direction:column;position:relative;padding:22px}
  .bigmodal h2{margin:0 0 4px;font-size:18px}
  .bigmodal .sub{color:var(--ink-2);font-size:13px;margin-bottom:14px}
  .modalTabs{display:flex;gap:6px;margin-bottom:14px;flex-wrap:wrap}
  .modalTabs button{background:#f1f5f9;border:1px solid var(--border);border-radius:999px;padding:6px 14px;font-size:12.5px}
  .modalTabs button.active{background:var(--accent);color:#fff;border-color:var(--accent)}
  #legendBody{overflow-y:auto;flex:1}
  #customizeBody{overflow-y:auto;flex:1;min-height:0}
  table.legend{width:100%;border-collapse:collapse}
  table.legend th{text-align:left;font-size:11px;text-transform:uppercase;color:var(--ink-2);padding:6px 8px;border-bottom:2px solid var(--border)}
  table.legend td{padding:8px;border-bottom:1px solid var(--border);font-size:13px;vertical-align:middle}
  table.legend img,.legend .noimg{width:40px;height:40px;border-radius:7px;object-fit:cover;background:#f1f5f9}
  table.legend .noimg{display:flex;align-items:center;justify-content:center;color:#cbd5e1}
  .symcell{display:flex;align-items:center;justify-content:center}
  .legend-actions{display:flex;gap:8px;margin-top:14px;align-items:center}
  .savestatus{flex:1;color:var(--ink-2);font-size:12px;display:flex;align-items:center;gap:6px}
  .savestatus.saving i{animation:spin 1s linear infinite}
  .savestatus.saved{color:var(--good)}
  .savestatus.error{color:var(--danger)}
  @keyframes spin{to{transform:rotate(360deg)}}

  /* Read-only account (AUTH_VIEWERS in auth.php): every editing control is hidden. The server
     refuses writes from such an account anyway — this only keeps the page from offering them. */
  body.readonly #btnSaveProject, body.readonly #btnNewProject, body.readonly #btnCustomize,
  body.readonly #btnExportCsv, body.readonly #btnEmptyUpload, body.readonly #addFloorTab,
  body.readonly #btnDownloadLocal,
  body.readonly .floortab .closeTab, body.readonly .floortab .renameTab,
  body.readonly #btnDelete, body.readonly #btnReplace, body.readonly #btnAddAccessory,
  body.readonly #qtyMinus, body.readonly #qtyPlus, body.readonly .accMinus, body.readonly .accPlus,
  body.readonly .removeAcc, body.readonly .zonetool, body.readonly .price-edit-btn i{display:none !important}
  body.readonly .price-edit-btn{cursor:default;pointer-events:none}
  body.readonly .price-edit-btn.edited::before{display:none}
  body.readonly .commissioning-price-input{pointer-events:none;background:transparent;border-color:transparent}
  body.readonly .catItem{cursor:default}
  body.readonly #userChip::after{content:"عرض فقط";margin-inline-start:8px;font-size:10.5px;background:#f59e0b;color:#111;border-radius:10px;padding:1px 7px;font-weight:700}

  /* A price that can be edited: looks like the price it replaces, shows a pen on hover, and a
     dot when it has been corrected by hand (see priceButton() in app.js) */
  .price-edit-btn{border:0;background:transparent;font:inherit;color:inherit;cursor:pointer;padding:2px 4px;margin:-2px -4px;border-radius:6px;white-space:nowrap;display:inline-flex;align-items:center;gap:4px}
  .price-edit-btn i{font-size:.72em;opacity:0;transition:opacity .12s}
  .price-edit-btn:hover{background:rgba(37,99,235,.1)}
  .price-edit-btn:hover i,.price-edit-btn:focus-visible i{opacity:.75}
  .price-edit-btn.edited::before{content:"";width:6px;height:6px;border-radius:50%;background:#f59e0b;flex:0 0 auto}
  .catItem .price-edit-btn{font-size:12px;font-weight:700;color:var(--good)}
  #priceEditOverlay .closeModal{right:auto;left:14px} /* RTL modal: keep the X off the title */
  .pe-product{display:flex;flex-direction:column;gap:2px;margin:6px 0 12px}
  .pe-product b{font-size:14px;line-height:1.35}
  .pe-product span{font-size:11.5px;color:var(--ink-2);direction:ltr;text-align:right}
  .pe-line{display:flex;justify-content:space-between;font-size:13px;padding:8px 0;border-top:1px solid var(--border);border-bottom:1px solid var(--border)}
  .pe-line span:last-child{font-weight:700}
  .pe-note{font-size:12px;color:#92400e;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:6px 10px;margin-top:8px;line-height:1.5}
  .pe-label{display:block;font-size:12.5px;font-weight:600;margin:12px 0 5px}
  #peInput{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid var(--border);border-radius:8px;font-size:16px;font-weight:700;direction:ltr;text-align:left;font-family:inherit}
  #peInput:focus{outline:2px solid var(--accent);outline-offset:1px}
  .pe-error{color:var(--danger);font-size:12.5px;margin-top:6px}
  .pe-hint{font-size:11.5px;color:var(--ink-2);margin:10px 0 14px;line-height:1.5}

  /* Export modal: CSV on one side, the Daftra quotation replica on the other */
  .csv-modal{width:1180px;max-width:96vw;height:92vh;max-height:92vh}
  .csv-layout{display:flex;gap:16px;flex:1;min-height:0}
  .csv-side{flex:0 0 340px;min-width:0;overflow:auto}
  .csv-preview{flex:1;min-width:0;display:flex;flex-direction:column}
  .csv-preview-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px;font-size:13.5px}
  .csv-preview-head .btn{font-size:12px;padding:5px 12px;flex:0 0 auto;width:auto}
  #quotePreviewFrame{flex:1;min-height:0;width:100%;border:1px solid var(--border);border-radius:10px;background:#fff}
  #quotePreviewWarnings{direction:rtl;background:#fff7ed;border:1px solid #fdba74;color:#9a3412;border-radius:8px;padding:8px 12px;margin-bottom:8px;font-size:12.5px;line-height:1.6;max-height:110px;overflow:auto}
  #quotePreviewWarnings ul{margin:2px 18px 0 0;padding:0}
  @media (max-width:900px){
    .csv-layout{flex-direction:column;overflow:auto}
    .csv-side{flex:0 0 auto;overflow:visible}
    .csv-preview{flex:0 0 auto}
    #quotePreviewFrame{flex:0 0 auto;height:75vh}
  }
  #csvOut{width:100%;height:200px;font-family:ui-monospace,Consolas,monospace;font-size:12.5px;border:1px solid var(--border);border-radius:8px;padding:10px;resize:vertical}

  /* Per-bundle-device accessory-summary notes, under the CSV textarea — each copied on its own,
     deliberately kept out of the pasteable CSV text itself (see renderCsvBundleNotes() in app.js). */
  .csv-bundle-note{border:1px solid var(--border);border-radius:8px;padding:8px 10px;margin-bottom:8px;background:var(--bg-2, #f8fafc)}
  .csv-bundle-note-head{font-size:12.5px;margin-bottom:4px}
  .csv-bundle-note-text{font-size:12px;color:var(--ink-2);line-height:1.5;margin-bottom:6px}
  .csv-bundle-note .btn{font-size:11.5px;padding:4px 10px}

  .pdfpicker-toolbar{display:flex;gap:8px;margin-bottom:10px}
  #pdfPickerBody{overflow-y:auto;flex:1;padding:2px 2px 4px}
  .pdfpicker-file{margin-bottom:18px}
  .pdfpicker-file .fname{font-weight:700;font-size:13px;margin-bottom:8px;color:var(--ink)}
  .pdfpicker-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:10px}
  .pdfpicker-page{border:2px solid var(--border);border-radius:10px;padding:6px;cursor:pointer;text-align:center;position:relative;background:#fff;transition:border-color .1s,background .1s}
  .pdfpicker-page:hover{border-color:#94a3b8}
  .pdfpicker-page.checked{border-color:var(--accent);background:#eff6ff}
  .pdfpicker-page canvas{width:100%;display:block;border-radius:5px;background:#f8fafc;border:1px solid var(--border)}
  .pdfpicker-page .pthumb{position:relative}
  .pdfpicker-page .pparts{position:absolute;inset:0;pointer-events:none}
  .pdfpicker-page .ppart{position:absolute;border:2px solid #f59e0b;background:rgba(245,158,11,.12);border-radius:3px}
  .pdfpicker-page .ppart span{position:absolute;top:2px;left:2px;background:#f59e0b;color:#111;font-size:10px;font-weight:700;border-radius:4px;padding:0 4px}
  .pdfpicker-page .ptools{position:absolute;top:8px;right:8px;display:flex;gap:4px;z-index:2;opacity:.85}
  .pdfpicker-page:hover .ptools{opacity:1}
  .pdfpicker-page .ptool{width:26px;height:26px;border-radius:7px;border:1px solid var(--border);background:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;font-size:12px;color:var(--ink)}
  .pdfpicker-page .ptool:hover{background:var(--accent);border-color:var(--accent);color:#fff}
  .pdfpicker-page.split{border-color:#f59e0b}
  .split-modal{width:1100px;max-width:96vw}
  .split-layout{display:flex;gap:14px;margin:10px 0 4px;min-height:0}
  #splitStageWrap{flex:1;min-width:0;display:flex;justify-content:center;align-items:flex-start;background:#f1f5f9;border-radius:10px;padding:2px;overflow:auto;max-height:66vh}
  #splitStage{position:relative;cursor:crosshair;user-select:none;line-height:0}
  #splitCanvas{display:block;background:#fff}
  #splitBoxes{position:absolute;inset:0;pointer-events:none}
  #splitBoxes .sbox{position:absolute;border:2px solid #f59e0b;background:rgba(245,158,11,.14)}
  #splitBoxes .sbox.drawing{border-style:dashed;border-color:var(--accent);background:rgba(37,99,235,.10)}
  #splitBoxes .sbox span{position:absolute;top:4px;left:4px;background:#f59e0b;color:#111;font:700 12px/1 sans-serif;border-radius:5px;padding:3px 6px}
  .split-side{flex:0 0 260px;direction:rtl}
  .split-row{display:flex;align-items:center;gap:6px;margin-bottom:8px}
  .split-row .snum{flex:0 0 22px;height:22px;border-radius:6px;background:#f59e0b;color:#111;font-weight:700;font-size:12px;display:flex;align-items:center;justify-content:center}
  .split-row input{flex:1;min-width:0;padding:7px 9px;border:1px solid var(--border);border-radius:7px;font:inherit;font-size:13px}
  .split-row button{border:0;background:transparent;color:var(--danger);cursor:pointer;padding:4px}
  .split-empty{color:var(--ink-2);font-size:13px;line-height:1.6;padding:10px;border:1px dashed var(--border);border-radius:8px}
  body.readonly #rotateFloor{display:none}
  .pdfpicker-page .pname{font-size:11px;margin-top:6px;color:var(--ink-2)}
  .pdfpicker-page .pcheck{position:absolute;top:10px;left:10px;width:18px;height:18px;border-radius:5px;background:#fff;border:2px solid var(--border);display:flex;align-items:center;justify-content:center;font-size:10.5px;color:transparent}
  .pdfpicker-page.checked .pcheck{background:var(--accent);border-color:var(--accent);color:#fff}
  .pdfpicker-loading{color:var(--ink-2);font-size:13px;padding:20px;text-align:center}

  /* ---- Previous Files dropdown (server projects) — docked bottom-left, cards ---- */
  #projectsPanel{position:fixed;left:16px;bottom:16px;width:380px;max-width:calc(100vw - 32px);
    background:#fff;border-radius:18px;box-shadow:0 12px 40px rgba(0,0,0,.22);border:1px solid var(--border);
    z-index:60;display:flex;flex-direction:column;overflow:hidden;max-height:min(70vh,640px)}
  #projectsPanel.hidden{display:none}
  .projdrop-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding:16px 18px 10px}
  .projdrop-head h2{margin:0;font-size:15.5px}
  .projdrop-head .sub{font-size:11.5px;color:var(--ink-2);margin-top:3px}
  #projectsBody{overflow:auto;padding:4px 14px 14px;flex:1}
  .projdrop-search{padding:0 18px 10px}
  .projdrop-search input{width:100%;padding:8px 10px;border:1px solid var(--border);border-radius:8px;font-size:13px}
  .projcard{background:#f8fafc;border:1px solid var(--border);border-radius:14px;padding:12px 14px;margin-bottom:10px;
    display:flex;flex-direction:column;gap:6px;cursor:pointer;transition:background .15s,border-color .15s}
  .projcard:hover{background:#eff6ff;border-color:#bfdbfe}
  .projcard:last-child{margin-bottom:0}
  .projcard .pname{font-weight:700;font-size:14px;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .projcard .prow{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:var(--ink-2)}
  .projcard .ptime{font-weight:600}
  .projcard .ptime.today{color:#16a34a}
  .projcard .pby{color:var(--ink-2)}
  .projcard .pv-toggle{border:1px solid var(--border);background:#fff;color:var(--ink-2);border-radius:8px;padding:3px 8px;font:inherit;font-size:11.5px;cursor:pointer}
  .projcard .pv-toggle:hover{border-color:var(--accent);color:var(--accent)}
  .projcard .pversions{margin-top:8px;border-top:1px dashed var(--border);padding-top:6px;cursor:default}
  .projcard .pv-row{display:flex;align-items:center;gap:8px;font-size:12px;padding:4px 0}
  .projcard .pv-row span:first-child{flex:1}
  .projcard .pv-row .pv-total{color:var(--accent);font-weight:600}
  .projcard .pv-row button{border:1px solid var(--accent);background:#fff;color:var(--accent);border-radius:6px;padding:2px 9px;font:inherit;font-size:11.5px;cursor:pointer}
  .projcard .pv-row button:hover{background:var(--accent);color:#fff}
  .projcard .pv-empty,.projcard .pv-loading{font-size:12px;color:var(--ink-2);padding:4px 0}
  #busyOverlay{position:fixed;inset:0;z-index:1000;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;cursor:wait}
  #busyOverlay.hidden{display:none}
  #busyOverlay .busy-card{background:#fff;border-radius:14px;padding:22px 30px;display:flex;align-items:center;gap:14px;font-size:16px;font-weight:600;box-shadow:0 20px 50px rgba(0,0,0,.3);direction:rtl}
  #busyOverlay .busy-card i{font-size:22px;color:var(--accent)}
  body.readonly #btnSaveCopy{display:none !important}
  .projcard .ptotal{font-weight:700;font-size:13px;color:var(--accent);background:#eaf1ff;border-radius:8px;padding:4px 9px;white-space:nowrap}
  .projects-empty,.projects-loading,.projects-error{color:var(--ink-2);font-size:13px;padding:24px;text-align:center}
  .projects-error{color:var(--danger)}
  .toast{position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:#0f172a;color:#fff;padding:10px 18px;border-radius:999px;font-size:13px;z-index:200;box-shadow:0 8px 24px rgba(0,0,0,.25)}

  /* ---- Systems (categories) view ---- */
  #catalogModeBar{padding:0 14px 10px}
  #btnToggleCatalogMode{width:100%;background:#eff6ff;color:var(--accent);border:1px dashed #bfdbfe;border-radius:8px;padding:8px 10px;font-size:12.5px;font-weight:600}
  #btnToggleCatalogMode:hover{background:#dbeafe}
  .sysgroup-head{display:flex;align-items:center;gap:8px;padding:12px 6px 6px;font-weight:700;font-size:12.5px;color:var(--ink-2);text-transform:uppercase;letter-spacing:.03em;border-top:1px solid var(--border);margin-top:4px}
  .sysgroup-head:first-child{border-top:none;margin-top:0}
  .sysgroup-head .group-icon-badge{display:inline-flex;flex:0 0 auto}
  .sysproducts-search{padding:2px 2px 8px}
  .sysproducts-search input{width:100%;border:1px solid var(--border);border-radius:8px;padding:7px 10px;font-size:12.5px;background:#fff}
  .sysproducts-search input:focus{outline:2px solid var(--accent);outline-offset:-1px}
  .sysrow{display:flex;align-items:center;gap:10px;padding:9px 10px;border-radius:9px;cursor:pointer;border:1px solid var(--border);margin-bottom:6px;background:#fff}
  .sysrow:hover{background:var(--panel-2)}
  .sysrow.open{border-color:var(--accent);background:#eff6ff;margin-bottom:0;border-radius:9px 9px 0 0}
  .sysrow img,.sysrow .noimg{width:36px;height:36px;border-radius:7px;object-fit:contain;background:#f1f5f9;flex:0 0 auto}
  .sysrow .sysname{flex:1;font-size:14px;font-weight:700}
  .sysrow .sys-marker-badge{display:inline-flex;flex:0 0 auto}
  .sysrow .syscount{font-size:11px;color:var(--ink-2);background:#f1f5f9;border-radius:999px;padding:2px 8px}
  .sysrow .chev{color:var(--ink-2);transition:transform .15s}
  .sysrow.open .chev{transform:rotate(90deg)}
  .sysproducts{padding:6px 8px 10px;border:1px solid var(--border);border-top:none;border-radius:0 0 9px 9px;background:#f8fafc;margin:0 0 8px}
  .sysproducts .catItem{background:#eef2ff}
  .sysproducts .catItem:hover{background:#e0e7ff}
  .sysproducts .catItem.selected{background:#dbeafe;border-color:#93c5fd}
  .sysempty{font-size:11.5px;color:var(--ink-2);padding:6px 10px}

  /* ---- Customize modal ---- */
  /* Redesigned for clarity: bigger type throughout and large square product photos
     (not small round chips) since the team works on this screen intensively. */
  .cz-group{margin-bottom:22px;border:1px solid var(--border);border-radius:14px;padding:18px}
  .cz-group-title{display:flex;align-items:center;gap:10px;margin-bottom:14px;position:relative}
  .cz-group-title .label{font-weight:800;font-size:19px;color:var(--ink);flex:1}
  .group-icon-btn{flex:0 0 auto;width:42px;height:42px;border:1px solid var(--border);border-radius:10px;background:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0}
  .group-icon-btn:hover{background:var(--panel-2);border-color:var(--accent)}
  .icon-picker{position:absolute;top:100%;left:0;margin-top:6px;z-index:40;width:300px;background:#fff;border:1px solid var(--border);border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.16);padding:10px;display:grid;grid-template-columns:repeat(4,1fr);gap:4px}
  .icon-picker-opt{display:flex;flex-direction:column;align-items:center;gap:4px;border:1px solid transparent;border-radius:8px;padding:7px 3px;background:none;cursor:pointer;font-size:10px;color:var(--ink-2);text-align:center;line-height:1.2}
  .icon-picker-opt:hover{background:var(--panel-2)}
  .icon-picker-opt.active{border-color:var(--accent);background:#eff6ff;color:var(--ink);font-weight:700}
  .icon-picker-opt{position:relative}
  .icon-picker-opt.used{border-color:#f59e0b}
  .icon-picker-opt .used-flag{position:absolute;top:2px;left:2px;color:#d97706;font-size:11px;background:#fff;border-radius:50%;line-height:1;padding:1px}
  .cz-card{border:1px solid var(--border);border-radius:12px;padding:16px;margin-bottom:14px;background:var(--panel-2)}
  .cz-card-head{display:flex;align-items:center;gap:12px;margin-bottom:12px;position:relative}
  .cz-icon-wrap{position:relative;flex:0 0 auto}
  .cz-sys-icon{width:44px;height:44px;border-radius:8px;object-fit:contain;background:#fff;display:block}
  .sys-marker-wrap{position:relative;flex:0 0 auto}
  .sys-marker-btn{width:40px;height:40px;border:1px solid var(--border);border-radius:10px;background:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0}
  .sys-marker-btn:hover{background:var(--panel-2);border-color:var(--accent)}
  .cz-icon-wrap .noimg.cz-sys-icon{display:flex;align-items:center;justify-content:center;color:#cbd5e1;font-size:17px}
  .cz-icon-wrap .icon-upload-btn{position:absolute;bottom:-5px;right:-5px;width:20px;height:20px;border-radius:999px;background:var(--accent);color:#fff;border:2px solid #fff;display:flex;align-items:center;justify-content:center;font-size:9.5px;box-shadow:0 1px 3px rgba(0,0,0,.25)}
  .cz-icon-wrap .icon-upload-btn:hover{background:#1d4ed8}
  .cz-card-head .name{font-weight:700;font-size:16.5px;flex:1}
  .cz-chips{display:grid;grid-template-columns:repeat(auto-fill,minmax(128px,1fr));gap:12px;margin-bottom:12px}
  .cz-tile{position:relative;display:flex;flex-direction:column;align-items:center;gap:7px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:12px;padding:10px}
  .cz-tile img,.cz-tile .noimg{width:100%;aspect-ratio:1/1;border-radius:9px;object-fit:cover;background:#fff}
  .cz-tile .noimg{display:flex;align-items:center;justify-content:center;color:#93c5fd;font-size:30px}
  .cz-tile .tname{font-size:11px;font-weight:600;text-align:center;line-height:1.3;word-break:break-word}
  .cz-tile .tile-remove{position:absolute;top:6px;right:6px;background:rgba(255,255,255,.92);border:none;color:var(--ink-2);width:26px;height:26px;border-radius:999px;display:flex;align-items:center;justify-content:center;font-size:13px;box-shadow:0 1px 4px rgba(0,0,0,.15)}
  .cz-tile .tile-remove:hover{background:#fee2e2;color:var(--danger)}
  .cz-addgroup-row,.cz-addsystem-row{display:flex;gap:8px;align-items:center}
  .cz-addgroup-row input,.cz-addsystem-row input{flex:1;padding:9px 11px;border:1px solid var(--border);border-radius:8px;font-size:14px}
  .btn-sm{flex:0 0 auto;padding:9px 14px;font-size:13.5px;border:none;border-radius:8px;background:var(--accent);color:#fff;white-space:nowrap}
  .btn-sm:hover{background:#1d4ed8}
  .btn-sm.danger{background:#fef2f2;color:var(--danger);border:1px solid #fecaca}
  .btn-sm.danger:hover{background:#fee2e2}
  .btn-sm.ghost{background:#f1f5f9;color:var(--ink-2);border:1px solid var(--border)}
  .btn-sm.ghost:hover{background:#e2e8f0;color:var(--ink)}
  .cz-card-head .rename-sys,.cz-card-head .del-sys{padding:8px 11px}
  .cz-addwrap{position:relative}
  .cz-addwrap input{width:100%;padding:9px 11px;border:1px solid var(--border);border-radius:8px;font-size:14px}
  .cz-results{position:absolute;z-index:5;left:0;right:0;top:100%;background:#fff;border:1px solid var(--border);border-radius:8px;box-shadow:0 8px 20px rgba(0,0,0,.12);max-height:260px;overflow-y:auto;margin-top:4px}
  .cz-result-item{display:flex;align-items:center;gap:10px;padding:9px 11px;font-size:13.5px;border-bottom:1px solid var(--border)}
  .cz-result-item:last-child{border-bottom:none}
  .cz-result-item:hover{background:var(--panel-2);cursor:pointer}
  .cz-result-item img,.cz-result-item .noimg{width:40px;height:40px;border-radius:7px;object-fit:contain;background:#f1f5f9;flex:0 0 auto}
  .cz-result-item .noimg{display:flex;align-items:center;justify-content:center;color:#cbd5e1;font-size:15px}
  .cz-result-meta{min-width:0;flex:1}
  .cz-result-name{font-size:13.5px;font-weight:600;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
  .cz-result-code{font-size:11.5px;color:var(--ink-2)}
  .cz-result-price{font-size:12.5px;font-weight:700;color:var(--good);white-space:nowrap}

  /* ---- Sidebar tabs (Devices / Zones) ---- */
  #sidebarTabs{display:flex;gap:4px;padding:10px 14px 0}
  #sidebarTabs button{flex:1;display:flex;align-items:center;justify-content:center;gap:6px;background:var(--panel-2);border:1px solid var(--border);color:var(--ink-2);border-radius:8px;padding:8px 6px;font-size:12.5px;font-weight:600}
  #sidebarTabs button.active{background:var(--accent);color:#fff;border-color:var(--accent)}
  #devicePanel,#zonesPanel{display:flex;flex-direction:column;min-height:0;flex:1}
  #devicePanel.hidden,#zonesPanel.hidden{display:none}
  .sechead{display:flex;align-items:center;justify-content:space-between;gap:8px}
  .eyebtn{background:transparent;border:1px solid var(--border);color:var(--ink-2);border-radius:7px;width:28px;height:28px;display:flex;align-items:center;justify-content:center;font-size:12px}
  .eyebtn:hover{background:var(--panel-2)}
  .eyebtn.off{color:var(--ink-2);background:#f1f5f9}
  .eyebtn.off i:before{content:"\f070"} /* eye-slash */

  /* ---- Zones panel ---- */
  #zoneTools{display:flex;gap:6px;padding:0 14px 10px;flex-wrap:wrap}
  .zonetool{flex:1 1 auto;display:flex;align-items:center;justify-content:center;gap:6px;background:#fff;border:1px solid var(--border);border-radius:8px;padding:8px 8px;font-size:12px;font-weight:600;color:var(--ink);white-space:nowrap}
  .zonetool:hover:not(:disabled){background:var(--panel-2)}
  .zonetool.active{background:#166534;border-color:#166534;color:#fff}
  .zonetool.active:hover{background:#166534}
  .zonetool:disabled{opacity:.45;cursor:not-allowed}
  .zonetool .k{background:rgba(0,0,0,.08);border-radius:4px;padding:0 5px;font-size:10px;margin-inline-start:3px}
  .zonetool.active .k{background:rgba(255,255,255,.25)}
  #zonePresets{display:flex;flex-wrap:wrap;gap:6px;padding:0 14px 10px}
  .zonepreset{background:#ecfdf5;border:1px solid #a7f3d0;color:#065f46;border-radius:999px;padding:6px 10px;font-size:11.5px;font-weight:600;display:flex;align-items:center;gap:5px}
  .zonepreset:hover{background:#d1fae5}
  .zonepreset.armed{background:#166534;border-color:#166534;color:#fff}
  .zonepreset .k{opacity:.75;font-weight:700;font-size:10px}
  #zoneList{flex:1;overflow-y:auto;padding:0 8px 8px}
  .zonerow{display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:9px;border:1px solid transparent;margin-bottom:4px}
  .zonerow:hover{background:var(--panel-2)}
  .zonerow.selected{background:#eff6ff;border-color:#bfdbfe}
  .zonerow .dot{width:10px;height:10px;border-radius:3px;background:#4ade80;border:1px solid #16a34a;flex:0 0 auto}
  .zonerow .zname{flex:1;font-size:12.5px;font-weight:600;outline:none;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .zonerow .zdel{background:transparent;border:none;color:var(--ink-2);width:22px;height:22px;border-radius:999px}
  .zonerow .zdel:hover{background:#fee2e2;color:var(--danger)}
  #zoneEmpty{padding:20px 14px;text-align:center;color:var(--ink-2);font-size:12.5px}

  /* ---- Zone shapes on the plan ---- */
  #zonesSvg{position:absolute;top:0;left:0;overflow:visible}
  .zone-shape{fill:rgba(74,222,128,.32);stroke:#16a34a;stroke-width:.75;cursor:pointer;vector-effect:non-scaling-stroke}
  .zone-shape:hover{fill:rgba(74,222,128,.45)}
  .zone-group.selected .zone-shape{stroke:#2563eb;stroke-width:1.25;fill:rgba(37,99,235,.22)}
  .zone-label{font:700 6.5px sans-serif;fill:#065f46;text-anchor:middle;dominant-baseline:central;paint-order:stroke;stroke:#fff;stroke-width:1.5px;stroke-linejoin:round;pointer-events:none}
  .zone-group.selected .zone-label{fill:#1d4ed8}
  #viewport.zonedrawing{cursor:crosshair}
  .zone-draft{fill:rgba(74,222,128,.18);stroke:#16a34a;stroke-width:1.5;vector-effect:non-scaling-stroke;pointer-events:none}
  .zone-vertex{fill:#fff;stroke:#2563eb;stroke-width:1.5;cursor:move;vector-effect:non-scaling-stroke}
  .zone-vertex:hover{fill:#dbeafe}
</style>
</head>
<body class="<?= auth_is_viewer() ? 'readonly' : '' ?>">
<script>window.NEOLIFE_READONLY = <?= auth_is_viewer() ? 'true' : 'false' ?>;</script>

<div id="topbar">
  <div class="brand">NEO LIFE <span>Plan&nbsp;Placement</span></div>
  <input id="projectName" placeholder="Project name…" value="Untitled Project">
  <div class="spacer"></div>
  <button class="topbtn" id="btnNewProject"><i class="fa-solid fa-file-circle-plus"></i> مشروع جديد</button>
  <button class="topbtn" id="btnProjectsPanel"><i class="fa-solid fa-folder-tree"></i> الملفات السابقة</button>
  <button class="topbtn" id="btnLoadProject"><i class="fa-solid fa-folder-open"></i> Load</button>
  <button class="topbtn" id="btnSaveProject"><i class="fa-solid fa-floppy-disk"></i> Save</button>
  <button class="topbtn" id="btnSaveCopy" title="حفظ كمشروع جديد منفصل (مثلًا تصميم بديل لنفس العميل)"><i class="fa-regular fa-copy"></i></button>
  <button class="topbtn" id="btnDownloadLocal" title="تنزيل نسخة محلية (ملف .json)"><i class="fa-solid fa-download"></i></button>
  <button class="topbtn" id="btnLegend"><i class="fa-solid fa-list-check"></i> Generate Legend</button>
  <button class="topbtn" id="btnCustomize"><i class="fa-solid fa-sliders"></i> تخصيص</button>
  <button class="topbtn primary" id="btnExportCsv"><i class="fa-solid fa-file-csv"></i> Export CSV</button>
  <div class="topbtn" id="userChip"><i class="fa-solid fa-user"></i> <?= htmlspecialchars($_SESSION['user'] ?? '') ?></div>
  <a class="topbtn" href="/logout.php" title="تسجيل الخروج"><i class="fa-solid fa-right-from-bracket"></i></a>
</div>

<div id="floorbar">
  <!-- floor tabs injected here -->
  <button id="addFloorTab"><i class="fa-solid fa-plus"></i> Add Floor</button>
</div>

<div id="main">
  <div id="stage">
    <div id="emptyState">
      <i class="fa-solid fa-building"></i>
      <div>Upload a floor-plan PDF to get started</div>
      <button id="btnEmptyUpload"><i class="fa-solid fa-upload"></i> Upload Floor Plan(s)</button>
    </div>
    <div id="viewport" class="hidden">
      <div id="canvasWrap">
        <canvas id="planCanvas"></canvas>
        <svg id="zonesSvg"></svg>
        <svg id="markerSvg"></svg>
      </div>
    </div>
    <div id="zoomCtrl" class="hidden">
      <button id="zoomIn">+</button>
      <button id="zoomReset"><i class="fa-solid fa-expand"></i></button>
      <button id="zoomOut">−</button>
      <button id="rotateFloor" title="تدوير الطابق 90°"><i class="fa-solid fa-rotate-right"></i></button>
    </div>
    <div id="armedBanner" class="hidden">
      <span id="armedLabel"></span>
      <button id="btnDisarm">Done</button>
    </div>
    <div id="markerTooltip" class="hidden"></div>

    <!-- Thin always-present strip at the left edge: hovering it (or the panel itself, once visible)
         peeks the Floor Legends card in; moving away slides it back out unless pinned open. -->
    <div id="legendEdgeZone"></div>

    <!-- Device Legend — a small, movable, resizable card docked in a corner of the drawing itself,
         not a fixed full-width drawer: it only covers a small part of the plan by default. Idles
         slid off-screen (legend-peek-hidden) and peeks in on hover — see legendEdgeZone above. -->
    <div id="legendPanel" class="legend-peek-hidden">
      <div class="legend-head" id="legendDragHandle">
        <div>
          <h2>Floor Legends</h2>
          <div class="sub">اضغط على أي سطر لتحديد مكانه · اسحب من هنا لتحريك الصندوق</div>
        </div>
        <div class="legend-head-btns">
          <button id="minimizeLegend" title="طي/عرض"><i class="fa-solid fa-chevron-down"></i></button>
          <button class="panelClose" id="closeLegend"><i class="fa-solid fa-xmark"></i></button>
        </div>
      </div>
      <div class="modalTabs" id="legendTabs"></div>
      <div id="legendBody"></div>
      <div class="legend-actions">
        <div class="seg-toggle" id="legendPrintMode">
          <button type="button" class="seg-btn active" data-mode="per-floor">ليجند لكل طابق على حدة</button>
          <button type="button" class="seg-btn" data-mode="combined">جدول واحد مجمع في النهاية</button>
        </div>
        <button class="btn primary" id="btnPrintLegendPdf"><i class="fa-solid fa-print"></i> طباعة PDF (A3)</button>
        <button class="btn gold" id="btnGenerateProposal"><i class="fa-solid fa-file-invoice"></i> توليد عرض تقديمي</button>
      </div>
    </div>
  </div>

  <div id="sidebar">
    <div id="sidebarTabs">
      <button id="tabDevices" class="active"><i class="fa-solid fa-microchip"></i> الأجهزة</button>
      <button id="tabZones"><i class="fa-solid fa-draw-polygon"></i> الفراغات</button>
    </div>

    <div id="devicePanel">
      <div class="sechead">Device Catalog</div>
      <div id="catalogModeBar"><button id="btnToggleCatalogMode"></button></div>
      <div id="searchWrap" class="hidden"><input id="searchBox" placeholder="Search by name, code, or category…"></div>
      <div id="catList"></div>
    </div>

    <div id="zonesPanel" class="hidden">
      <div class="sechead">
        تحديد الفراغات
        <button id="btnZonesVisible" class="eyebtn" title="إظهار/إخفاء الفراغات"><i class="fa-solid fa-eye"></i></button>
      </div>
      <div class="sub" style="padding:0 14px 10px">ترسم فقط لمساعدة الأتمتة — تقدر تخفيها بزر العين</div>

      <div id="zoneTools">
        <button id="zoneToolRect" class="zonetool"><i class="fa-regular fa-square"></i> مربع</button>
        <button id="zoneToolPoly" class="zonetool"><i class="fa-solid fa-draw-polygon"></i> خط حر</button>
        <button id="zoneMerge" class="zonetool" disabled><i class="fa-solid fa-object-group"></i> دمج المحدد</button>
      </div>

      <div id="zonePresets"></div>

      <div class="sechead" style="padding-top:14px">الفراغات في هذا الطابق</div>
      <div id="zoneList"></div>
    </div>

    <div id="floorStats"></div>
  </div>
</div>

<input type="file" id="fileInputFloor" accept="application/pdf" multiple>
<input type="file" id="fileInputProject" accept="application/json">

<!-- Device detail / edit popup -->
<div id="popupOverlay" class="overlay hidden">
  <div id="devicePopup" class="popup">
    <button id="closePopup" class="closeModal"><i class="fa-solid fa-xmark"></i></button>
    <div id="popupMain">
      <div class="dp-head">
        <div id="dpImgWrap"></div>
        <div>
          <div class="dp-name" id="dpName"></div>
          <div class="dp-code" id="dpCode"></div>
          <div class="dp-price" id="dpPrice"></div>
        </div>
      </div>
      <div class="dp-row">
        <span>Quantity</span>
        <div class="qtystepper">
          <button id="qtyMinus">−</button>
          <span id="qtyVal">1</span>
          <button id="qtyPlus">+</button>
        </div>
      </div>
      <div id="dpAccessoriesWrap" class="dp-accessories-wrap hidden">
        <div class="dp-accessories-head">Accessories</div>
        <div id="dpAccessoriesList"></div>
        <div id="dpAccessoriesTotal" class="dp-accessories-total hidden"></div>
      </div>
      <div class="dp-actions">
        <button class="btn ghost" id="btnReplace"><i class="fa-solid fa-right-left"></i> Replace</button>
        <button class="btn danger" id="btnDelete"><i class="fa-solid fa-trash"></i> Delete</button>
      </div>
      <div class="dp-actions" style="margin-top:8px">
        <button class="btn ghost" id="btnAddAccessory"><i class="fa-solid fa-plus"></i> Add Accessories</button>
      </div>
    </div>
    <div id="popupReplace" class="hidden">
      <div class="sechead" style="padding-left:0">Choose replacement</div>
      <input id="replaceSearch" placeholder="Search catalog…">
      <div id="replaceList"></div>
      <div class="dp-actions" style="margin-top:10px">
        <button class="btn ghost" id="btnCancelReplace">Cancel</button>
      </div>
    </div>
    <div id="popupAccessory" class="hidden">
      <div class="sechead" style="padding-left:0">Add accessory</div>
      <input id="accessorySearch" placeholder="Search accessories…">
      <div id="accessoryList"></div>
      <div id="accessoryEmptyNote" class="hidden" style="font-size:12.5px;color:var(--ink-2);padding:14px 2px">
        No "ACCESSORIES" group is set up yet. Add one from the Customize screen first.
      </div>
      <div class="dp-actions" style="margin-top:10px">
        <button class="btn ghost" id="btnCancelAccessory">Cancel</button>
      </div>
    </div>
  </div>
</div>
<!-- Floating larger-image + details preview shown on hover over an accessory row in the device
     popup (see showAccHoverPreview()/hideAccHoverPreview() in app.js). Always in the DOM, hidden
     via opacity/transform so the fade-in/out transition and position measurement both work
     smoothly — never toggled with display:none. -->
<div id="accHoverPreview" class="acc-hover-preview"></div>

<!-- Previous Files dropdown (server-saved projects) — a non-blocking panel
     docked to the bottom-left corner, not a full-screen modal, so it never
     covers the canvas and loads instantly without a heavy overlay. -->
<div id="projectsPanel" class="hidden">
  <div class="projdrop-head">
    <div>
      <h2>الملفات السابقة</h2>
      <div class="sub">محفوظة على السيرفر — لأي عضو بالفريق · تتحدث تلقائيًا</div>
    </div>
    <button class="panelClose" id="closeProjectsPanel"><i class="fa-solid fa-xmark"></i></button>
  </div>
  <div class="projdrop-search">
    <input id="projectsSearch" placeholder="بحث بالاسم…">
  </div>
  <div id="projectsBody"></div>
</div>

<!-- PDF page picker modal (choose which pages/floors to import from an uploaded PDF) -->
<!-- Split one PDF sheet into several floors (see openSplitEditor() in app.js) -->
<div id="splitOverlay" class="overlay hidden" style="z-index:320">
  <div class="popup bigmodal split-modal">
    <button class="closeModal" id="closeSplit"><i class="fa-solid fa-xmark"></i></button>
    <h2 id="splitTitle">تقسيم الصفحة</h2>
    <div class="sub">اسحب بالماوس مستطيلًا حول كل طابق في المخطط، واكتب اسمه — كل مستطيل يصبح طابقًا مستقلًا</div>
    <div class="split-layout">
      <div id="splitStageWrap"><div id="splitStage"><canvas id="splitCanvas"></canvas><div id="splitBoxes"></div></div></div>
      <div class="split-side"><div id="splitList"></div></div>
    </div>
    <div class="legend-actions">
      <button class="btn primary" id="splitSave"><i class="fa-solid fa-check"></i> حفظ التقسيم</button>
      <button class="btn ghost" id="splitClear">مسح الكل</button>
      <button class="btn ghost" id="splitCancel">إلغاء</button>
    </div>
  </div>
</div>

<div id="pdfPickerOverlay" class="overlay hidden">
  <div class="popup bigmodal" style="width:760px">
    <button class="closeModal" id="closePdfPicker"><i class="fa-solid fa-xmark"></i></button>
    <h2>اختيار الطوابق</h2>
    <div class="sub">حدد الصفحات التي تريد إضافتها كطوابق من الملف (الملفات) التي رفعتها</div>
    <div class="pdfpicker-toolbar">
      <button class="btn ghost" id="pdfPickerAll">تحديد الكل</button>
      <button class="btn ghost" id="pdfPickerNone">إلغاء التحديد</button>
    </div>
    <div id="pdfPickerBody"></div>
    <div class="legend-actions">
      <button class="btn ghost" id="pdfPickerCancel">إلغاء</button>
      <button class="btn primary" id="pdfPickerConfirm"><i class="fa-solid fa-plus"></i> إضافة المحدد</button>
    </div>
  </div>
</div>

<!-- CSV modal -->
<div id="csvOverlay" class="overlay hidden">
  <div class="popup bigmodal csv-modal">
    <button class="closeModal" id="closeCsv"><i class="fa-solid fa-xmark"></i></button>
    <h2>Export CSV</h2>
    <div class="sub">Product code + quantity, combined across all floors — paste into Daftra</div>
    <div class="csv-layout">
      <div class="csv-side">
        <textarea id="csvOut" readonly></textarea>
        <div class="legend-actions">
          <button class="btn ghost" id="btnCopyCsv"><i class="fa-regular fa-copy"></i> Copy to Clipboard</button>
          <button class="btn primary" id="btnDownloadCsv"><i class="fa-solid fa-download"></i> Download CSV</button>
        </div>
        <div id="csvBundleNotes" class="hidden"></div>
      </div>
      <!-- Replica of the quotation Daftra will print from these rows — see renderQuotePreview() in app.js -->
      <div class="csv-preview">
        <div class="csv-preview-head">
          <b>معاينة الكوتيشن كما سيظهر في دفترة</b>
          <button class="btn ghost" id="btnPrintQuotePreview"><i class="fa-solid fa-print"></i> طباعة / PDF</button>
        </div>
        <div id="quotePreviewWarnings" class="hidden"></div>
        <iframe id="quotePreviewFrame" title="Quotation preview"></iframe>
      </div>
    </div>
  </div>
</div>

<!-- Smart Home Proposal — client name modal -->
<!-- Full-screen wait while a project loads (showBusy()/hideBusy() in app.js) -->
<div id="busyOverlay" class="hidden"><div class="busy-card"><i class="fa-solid fa-spinner fa-spin"></i><span id="busyText">جارِ التحميل…</span></div></div>

<!-- Edit one product's price inside the tool (see "manual price corrections" in app.js) -->
<div id="priceEditOverlay" class="overlay hidden" style="z-index:300">
  <div class="popup bigmodal" style="width:400px;direction:rtl">
    <button class="closeModal" id="closePriceEdit"><i class="fa-solid fa-xmark"></i></button>
    <h2>تعديل سعر المنتج</h2>
    <div class="pe-product"><b id="peName"></b><span id="peCode"></span></div>
    <div class="pe-line"><span>سعر الكتالوج</span><span id="peCatalogPrice"></span></div>
    <div id="peEditedNote" class="pe-note hidden"></div>
    <label class="pe-label" for="peInput">السعر الجديد (OMR)</label>
    <input id="peInput" type="text" inputmode="decimal" autocomplete="off">
    <div id="peError" class="pe-error hidden"></div>
    <div class="pe-hint">يتغيّر السعر في هذا النظام فقط ولجميع المستخدمين — لا يغيّر شيئًا في دفترة.</div>
    <div class="legend-actions">
      <button class="btn primary" id="btnPriceSave"><i class="fa-solid fa-check"></i> حفظ</button>
      <button class="btn ghost hidden" id="btnPriceRestore"><i class="fa-solid fa-rotate-left"></i> رجوع لسعر الكتالوج</button>
      <button class="btn ghost" id="btnPriceCancel">إلغاء</button>
    </div>
  </div>
</div>

<div id="proposalOverlay" class="overlay hidden">
  <div class="popup bigmodal" style="width:420px">
    <button class="closeModal" id="closeProposalModal"><i class="fa-solid fa-xmark"></i></button>
    <h2>توليد عرض تقديمي</h2>
    <div class="sub">سيظهر اسم المشروع على غلاف العرض التقديمي</div>
    <div class="printopts" style="margin:4px 0 10px">
      <label><input type="radio" name="proposalLang" value="ar" checked> العربية</label>
      <label><input type="radio" name="proposalLang" value="en"> English</label>
    </div>
    <div style="margin:0 0 10px">
      <label style="font-size:12.5px;display:block;margin-bottom:5px;color:var(--ink-2)">نسخة الألوان</label>
      <div class="seg-toggle" id="proposalColorMode">
        <button type="button" class="seg-btn active" data-mode="color">ملوّنة (للمشاركة الإلكترونية)</button>
        <button type="button" class="seg-btn" data-mode="light">موفّرة للحبر (للطباعة الورقية)</button>
      </div>
    </div>
    <div id="proposalServices" style="margin:4px 0 10px;display:flex;flex-direction:column;gap:9px">
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
        <input type="checkbox" id="svcShopDrawings"> مخططات التنفيذ Shop Drawings (200.000 ر.ع)
      </label>
      <div id="svcCommissionKnxWrap" style="display:none">
        <label style="font-size:12.5px;display:block;margin-bottom:4px;color:var(--ink-2)">سعر تشغيل وبرمجة نظام KNX (ر.ع)</label>
        <input type="number" id="svcCommissionKnx" placeholder="أدخل السعر" min="0" step="0.001" style="width:100%;padding:9px 12px;border:1px solid var(--border);border-radius:8px;font-size:14px">
      </div>
      <div id="svcCommissionElvWrap" style="display:none">
        <label style="font-size:12.5px;display:block;margin-bottom:4px;color:var(--ink-2)">سعر تشغيل وبرمجة نظام ELV (ر.ع)</label>
        <input type="number" id="svcCommissionElv" placeholder="أدخل السعر" min="0" step="0.001" style="width:100%;padding:9px 12px;border:1px solid var(--border);border-radius:8px;font-size:14px">
      </div>
    </div>
    <div class="legend-actions">
      <button class="btn gold" id="btnProposalConfirm"><i class="fa-solid fa-file-invoice"></i> توليد العرض</button>
    </div>
  </div>
</div>

<!-- Customize (systems) modal -->
<div id="customizeOverlay" class="overlay hidden">
  <div class="popup bigmodal" style="width:960px">
    <button class="closeModal" id="closeCustomize"><i class="fa-solid fa-xmark"></i></button>
    <h2>تخصيص الأنظمة</h2>
    <div class="sub">حدد أي منتجات حقيقية من الكتالوج تتبع كل نظام. يُحفظ كل تغيير تلقائيًا فور إجرائه.</div>
    <button class="btn ghost" id="btnAddGroup" style="margin-bottom:12px"><i class="fa-solid fa-plus"></i> إضافة مجموعة جديدة</button>
    <div id="customizeBody"></div>
    <div class="legend-actions">
      <span id="customizeSaveStatus" class="savestatus"></span>
      <button class="btn ghost" id="btnCloseCustomize2">إغلاق</button>
      <button class="btn primary" id="btnSaveCustomize"><i class="fa-solid fa-floppy-disk"></i> حفظ الآن</button>
    </div>
  </div>
</div>

<script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"></script>
<?php
// The Daftra print template for the Export preview, inlined so the preview opens instantly
// instead of waiting on a separate request (see inlineDaftraTemplate() in app.js). JSON_HEX_TAG
// keeps the template's own </script> from ending this one.
$daftraTpl = @file_get_contents(__DIR__ . '/daftra_preview/template.html');
?>
<script>window.NEOLIFE_DAFTRA_TEMPLATE = <?= json_encode($daftraTpl === false ? null : $daftraTpl, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE) ?>;</script>
<script src="symbols.js"></script>
<script src="app.js"></script>
</body>
</html>
