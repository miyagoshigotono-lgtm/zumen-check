'use strict';

/* 図面変更確認アプリ
 * 2枚の図面PDFを着色して重ね、柱位置などの変更を目視確認する。
 * すべてブラウザ内で処理し、外部送信は行わない。
 */

pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';

const $ = (id) => document.getElementById(id);

const RENDER_LONG_EDGE = 2800; // レンダリング解像度(長辺px)

// ---------- 状態 ----------

const layers = {
  base: { pdf: null, pageNum: 1, raw: null, tinted: null, color: '#dd2222', alpha: 1, visible: true, name: '' },
  ov:   { pdf: null, pageNum: 1, raw: null, tinted: null, color: '#2244dd', alpha: 1, visible: true, name: '' },
};

let ovM = new DOMMatrix();            // 比較図面px → 基準図面px の相似変換
let view = { s: 0.25, tx: 40, ty: 40 }; // 図面px → 画面CSSpx
let mode = 'pan';                     // 'pan' | 'stamp'
let alignStep = -1;                   // -1:非実行 0-1:基準図面の2点 2-3:比較図面の2点
let alignPts = [];                    // [b1, b2, o1, o2]
let stamps = [];                      // {x, y, type} 基準図面座標

const STAMP_STYLE = {
  ok:   { color: '#0a9a2a', label: '○' },
  ng:   { color: '#d81b1b', label: '✕' },
  hold: { color: '#dd8800', label: '△' },
};

// ---------- キャンバス ----------

const canvas = $('view');
const ctx = canvas.getContext('2d');
const wrap = $('canvasWrap');

function resizeCanvas() {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(wrap.clientWidth * dpr));
  canvas.height = Math.max(1, Math.round(wrap.clientHeight * dpr));
  // ウィンドウ最小化状態などで読み込まれた場合、初回の有効サイズで全体表示にする
  if (hasDoc() && view.s <= 0 && wrap.clientWidth > 10 && wrap.clientHeight > 10) {
    fitView();
    return;
  }
  redraw();
}
new ResizeObserver(resizeCanvas).observe(wrap);

function viewMatrixCss() {
  return new DOMMatrix().translate(view.tx, view.ty).scale(view.s);
}

function transformPoint(m, p) {
  const q = m.transformPoint(new DOMPoint(p.x, p.y));
  return { x: q.x, y: q.y };
}

function hasDoc() { return !!(layers.base.raw || layers.ov.raw); }

function redraw() {
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  $('dropHint').style.display = hasDoc() ? 'none' : '';
  if (!hasDoc()) return;

  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const Vcss = viewMatrixCss();
  const V = new DOMMatrix().scale(dpr).multiply(Vcss);

  const aligning = alignStep >= 0;
  const showBase = aligning ? alignStep < 2 : layers.base.visible;
  const showOv = aligning ? alignStep >= 2 : layers.ov.visible;

  if (showBase && layers.base.tinted) {
    ctx.setTransform(V);
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = aligning ? 1 : layers.base.alpha;
    ctx.drawImage(layers.base.tinted, 0, 0);
  }
  if (showOv && layers.ov.tinted) {
    ctx.setTransform(V.multiply(ovM));
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = aligning ? 1 : layers.ov.alpha;
    ctx.drawImage(layers.ov.tinted, 0, 0);
  }

  // 画面座標系のオーバーレイ(スタンプ・位置合わせ点)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';

  if (!aligning) {
    for (const st of stamps) drawStamp(transformPoint(Vcss, st), st.type);
  } else {
    // クリック済みの点を表示
    const VO = Vcss.multiply(ovM);
    alignPts.forEach((p, i) => {
      const onBase = i < 2;
      if (onBase !== (alignStep < 2)) return; // 表示中の図面の点だけ
      drawAlignMark(transformPoint(onBase ? Vcss : VO, p), (i % 2) + 1);
    });
  }
  updateZoomInfo();
}

function drawStamp(p, type) {
  const s = STAMP_STYLE[type] || STAMP_STYLE.ok;
  const r = 12;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const pass of [0, 1]) {
    ctx.strokeStyle = pass === 0 ? 'rgba(255,255,255,0.9)' : s.color;
    ctx.lineWidth = pass === 0 ? 6.5 : 3;
    ctx.beginPath();
    if (type === 'ng') {
      ctx.moveTo(p.x - r * 0.75, p.y - r * 0.75); ctx.lineTo(p.x + r * 0.75, p.y + r * 0.75);
      ctx.moveTo(p.x + r * 0.75, p.y - r * 0.75); ctx.lineTo(p.x - r * 0.75, p.y + r * 0.75);
    } else if (type === 'hold') {
      ctx.moveTo(p.x, p.y - r);
      ctx.lineTo(p.x + r * 0.9, p.y + r * 0.7);
      ctx.lineTo(p.x - r * 0.9, p.y + r * 0.7);
      ctx.closePath();
    } else {
      ctx.arc(p.x, p.y, r * 0.85, 0, Math.PI * 2);
    }
    ctx.stroke();
  }
}

function drawAlignMark(p, num) {
  ctx.strokeStyle = '#c85a10';
  ctx.fillStyle = '#c85a10';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(p.x - 14, p.y); ctx.lineTo(p.x + 14, p.y);
  ctx.moveTo(p.x, p.y - 14); ctx.lineTo(p.x, p.y + 14);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(p.x, p.y, 9, 0, Math.PI * 2);
  ctx.stroke();
  ctx.font = 'bold 12px sans-serif';
  ctx.fillText(String(num), p.x + 12, p.y - 10);
}

function updateZoomInfo() {
  $('zoomInfo').textContent = hasDoc() ? `表示倍率 ${(view.s * 100).toFixed(0)}%` : '';
}

function fitView() {
  const L = layers.base.raw ? layers.base : layers.ov;
  if (!L.raw) return;
  const w = wrap.clientWidth, h = wrap.clientHeight;
  if (w < 10 || h < 10) { view = { s: 0, tx: 0, ty: 0 }; return; }
  const s = Math.min(w / L.raw.width, h / L.raw.height) * 0.95;
  view = {
    s,
    tx: (w - L.raw.width * s) / 2,
    ty: (h - L.raw.height * s) / 2,
  };
  redraw();
}

// ---------- PDF読み込み・着色 ----------

async function loadPdf(key, file) {
  setStatus(`「${file.name}」を読み込み中...`);
  try {
    const buf = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
    const L = layers[key];
    L.pdf = pdf;
    L.name = file.name;
    L.pageNum = Math.min(L.pageNum, pdf.numPages) || 1;
    const suffix = key === 'base' ? 'Base' : 'Ov';
    $('fname' + suffix).textContent = file.name;
    $('pages' + suffix).textContent = pdf.numPages;
    const pageInput = $('page' + suffix);
    pageInput.max = pdf.numPages;
    pageInput.value = L.pageNum;
    $('pageRow' + suffix).hidden = false;
    await renderPage(key);
    fitView();
    updateUiState();
  } catch (err) {
    console.error(err);
    setStatus(`読み込みに失敗しました: ${err.message || err}`);
  }
}

async function renderPage(key) {
  const L = layers[key];
  if (!L.pdf) return;
  const page = await L.pdf.getPage(L.pageNum);
  const vp1 = page.getViewport({ scale: 1 });
  const scale = RENDER_LONG_EDGE / Math.max(vp1.width, vp1.height);
  const vp = page.getViewport({ scale });
  const c = document.createElement('canvas');
  c.width = Math.round(vp.width);
  c.height = Math.round(vp.height);
  const cctx = c.getContext('2d');
  cctx.fillStyle = '#fff';
  cctx.fillRect(0, 0, c.width, c.height);
  // intent:'print' — requestAnimationFrame を使わないため、非アクティブなタブでも確実に完了する
  await page.render({ canvasContext: cctx, viewport: vp, intent: 'print' }).promise;
  L.raw = c;
  retint(key);
  redraw();
  updateStatusDefault();
}

// 黒線→レイヤー色、白→白のまま(screen合成)
function retint(key) {
  const L = layers[key];
  if (!L.raw) return;
  const c = document.createElement('canvas');
  c.width = L.raw.width;
  c.height = L.raw.height;
  const cctx = c.getContext('2d');
  cctx.drawImage(L.raw, 0, 0);
  cctx.globalCompositeOperation = 'screen';
  cctx.fillStyle = L.color;
  cctx.fillRect(0, 0, c.width, c.height);
  L.tinted = c;
}

// ---------- 位置合わせ ----------

const ALIGN_MSG = [
  '【位置合わせ 1/4】基準図面(先方): 1点目をクリック — 通り芯の交点など、対角に離れた2点の1つ目。ドラッグ=移動 / ホイール=拡大 / Esc=中止',
  '【位置合わせ 2/4】基準図面(先方): 1点目から対角に離れた 2点目 をクリック',
  '【位置合わせ 3/4】比較図面(プレカット)に切り替わりました: 1点目と同じ場所 をクリック',
  '【位置合わせ 4/4】比較図面(プレカット): 2点目と同じ場所 をクリック',
];

function startAlign() {
  if (!layers.base.raw || !layers.ov.raw) return;
  alignStep = 0;
  alignPts = [];
  canvas.className = 'mode-align';
  $('btnAlign').classList.add('active');
  $('btnAlign').textContent = '位置合わせを中止 (Esc)';
  setStatus(ALIGN_MSG[0], true);
  redraw();
}

function cancelAlign() {
  alignStep = -1;
  alignPts = [];
  $('btnAlign').classList.remove('active');
  $('btnAlign').textContent = '2点クリックで位置合わせ';
  applyMode(mode);
  updateStatusDefault();
  redraw();
}

function handleAlignClick(mx, my) {
  const Vcss = viewMatrixCss();
  const m = alignStep < 2 ? Vcss : Vcss.multiply(ovM);
  alignPts.push(transformPoint(m.inverse(), { x: mx, y: my }));
  alignStep++;
  if (alignStep >= 4) {
    computeAlign();
    return;
  }
  setStatus(ALIGN_MSG[alignStep], true);
  redraw();
}

function computeAlign() {
  const [b1, b2, o1, o2] = alignPts;
  const vb = { x: b2.x - b1.x, y: b2.y - b1.y };
  const vo = { x: o2.x - o1.x, y: o2.y - o1.y };
  const lb = Math.hypot(vb.x, vb.y);
  const lo = Math.hypot(vo.x, vo.y);
  if (lb < 5 || lo < 5) {
    alignStep = -1;
    cancelAlign();
    setStatus('2点が近すぎるため位置合わせできませんでした。離れた2点でやり直してください。');
    return;
  }
  const s = lb / lo;
  const deg = (Math.atan2(vb.y, vb.x) - Math.atan2(vo.y, vo.x)) * 180 / Math.PI;
  const rs = new DOMMatrix().rotate(deg).scale(s);
  const p = transformPoint(rs, o1);
  ovM = new DOMMatrix().translate(b1.x - p.x, b1.y - p.y).multiply(rs);
  alignStep = -1;
  alignPts = [];
  $('btnAlign').classList.remove('active');
  $('btnAlign').textContent = '位置合わせをやり直す';
  applyMode(mode);
  $('fineAdjust').hidden = false;
  updateTfInfo();
  setStatus('位置合わせ完了。一致した線は黒、赤/青のまま残る箇所が変更の可能性がある場所です。');
  redraw();
}

// 微調整: 画面中心を基準に回転・拡縮する
function viewCenterDoc() {
  return transformPoint(viewMatrixCss().inverse(), { x: wrap.clientWidth / 2, y: wrap.clientHeight / 2 });
}

function nudge(dxScreen, dyScreen) {
  ovM = new DOMMatrix().translate(dxScreen / view.s, dyScreen / view.s).multiply(ovM);
  afterAdjust();
}

function rotateOv(ddeg) {
  const c = viewCenterDoc();
  ovM = new DOMMatrix().translate(c.x, c.y).rotate(ddeg).translate(-c.x, -c.y).multiply(ovM);
  afterAdjust();
}

function scaleOv(f) {
  const c = viewCenterDoc();
  ovM = new DOMMatrix().translate(c.x, c.y).scale(f).translate(-c.x, -c.y).multiply(ovM);
  afterAdjust();
}

function afterAdjust() {
  updateTfInfo();
  redraw();
}

function updateTfInfo() {
  const s = Math.hypot(ovM.a, ovM.b);
  const deg = Math.atan2(ovM.b, ovM.a) * 180 / Math.PI;
  $('tfInfo').textContent =
    `倍率 ${(s * 100).toFixed(2)}% / 回転 ${deg.toFixed(3)}°\n移動 (${ovM.e.toFixed(1)}, ${ovM.f.toFixed(1)})`;
}

// ---------- スタンプ ----------

function currentStampType() {
  return document.querySelector('input[name="stampType"]:checked').value;
}

function handleStampClick(mx, my) {
  const Vcss = viewMatrixCss();
  const near = stamps.findIndex((st) => {
    const q = transformPoint(Vcss, st);
    return Math.hypot(q.x - mx, q.y - my) < 15;
  });
  if (near >= 0) {
    stamps.splice(near, 1);
  } else {
    const p = transformPoint(Vcss.inverse(), { x: mx, y: my });
    stamps.push({ x: p.x, y: p.y, type: currentStampType() });
  }
  updateCounts();
  redraw();
}

function updateCounts() {
  $('cntOk').textContent = stamps.filter((s) => s.type === 'ok').length;
  $('cntNg').textContent = stamps.filter((s) => s.type === 'ng').length;
  $('cntHold').textContent = stamps.filter((s) => s.type === 'hold').length;
}

// ---------- マウス操作 ----------

let drag = null;

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !hasDoc()) return;
  canvas.setPointerCapture(e.pointerId);
  drag = { x0: e.offsetX, y0: e.offsetY, tx0: view.tx, ty0: view.ty, moved: false };
  canvas.classList.add('dragging');
});

canvas.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dx = e.offsetX - drag.x0;
  const dy = e.offsetY - drag.y0;
  if (Math.hypot(dx, dy) > 4) drag.moved = true;
  if (drag.moved) {
    view.tx = drag.tx0 + dx;
    view.ty = drag.ty0 + dy;
    redraw();
  }
});

canvas.addEventListener('pointerup', (e) => {
  canvas.classList.remove('dragging');
  if (!drag) return;
  const clicked = !drag.moved;
  drag = null;
  if (!clicked) return;
  if (alignStep >= 0) handleAlignClick(e.offsetX, e.offsetY);
  else if (mode === 'stamp') handleStampClick(e.offsetX, e.offsetY);
});

canvas.addEventListener('pointercancel', () => {
  drag = null;
  canvas.classList.remove('dragging');
});

canvas.addEventListener('wheel', (e) => {
  if (!hasDoc()) return;
  e.preventDefault();
  const f = Math.pow(1.0015, -e.deltaY);
  const ns = Math.min(30, Math.max(0.01, view.s * f));
  const ff = ns / view.s;
  view.tx = e.offsetX - ff * (e.offsetX - view.tx);
  view.ty = e.offsetY - ff * (e.offsetY - view.ty);
  view.s = ns;
  redraw();
}, { passive: false });

// キーボード(矢印=微調整、Esc=位置合わせ中止)
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && alignStep >= 0) { cancelAlign(); return; }
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
  if (!layers.ov.raw || alignStep >= 0) return;
  const step = e.shiftKey ? 10 : 1;
  const map = { ArrowUp: [0, -step], ArrowDown: [0, step], ArrowLeft: [-step, 0], ArrowRight: [step, 0] };
  if (map[e.key]) {
    e.preventDefault();
    nudge(map[e.key][0], map[e.key][1]);
  }
});

// ---------- 保存・書き出し ----------

function timestamp() {
  const d = new Date();
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}`;
}

function download(url, filename) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
}

function saveJson() {
  const data = {
    version: 1,
    app: 'zumen-henkou-kakunin',
    savedAt: new Date().toISOString(),
    ovMatrix: [ovM.a, ovM.b, ovM.c, ovM.d, ovM.e, ovM.f],
    stamps,
    layers: {
      base: { color: layers.base.color, alpha: layers.base.alpha, pageNum: layers.base.pageNum, name: layers.base.name },
      ov:   { color: layers.ov.color, alpha: layers.ov.alpha, pageNum: layers.ov.pageNum, name: layers.ov.name },
    },
  };
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  download(url, `図面確認_${timestamp()}.json`);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  setStatus('作業状態をJSONファイルに保存しました。');
}

async function loadJsonFile(file) {
  try {
    const data = JSON.parse(await file.text());
    if (!data.ovMatrix || !Array.isArray(data.stamps)) throw new Error('形式が違います');
    const [a, b, c, d, e, f] = data.ovMatrix;
    ovM = new DOMMatrix([a, b, c, d, e, f]);
    stamps = data.stamps;
    for (const key of ['base', 'ov']) {
      const saved = data.layers && data.layers[key];
      if (!saved) continue;
      const L = layers[key];
      L.color = saved.color || L.color;
      L.alpha = saved.alpha != null ? saved.alpha : L.alpha;
      L.pageNum = saved.pageNum || L.pageNum;
      const suffix = key === 'base' ? 'Base' : 'Ov';
      $('col' + suffix).value = L.color;
      $('alp' + suffix).value = Math.round(L.alpha * 100);
      $('page' + suffix).value = L.pageNum;
      retint(key);
      if (L.pdf) renderPage(key);
    }
    $('fineAdjust').hidden = false;
    updateTfInfo();
    updateCounts();
    redraw();
    const names = data.layers
      ? `(基準: ${data.layers.base.name || '?'} / 比較: ${data.layers.ov.name || '?'})`
      : '';
    setStatus(layers.base.pdf && layers.ov.pdf
      ? '作業状態を読み込みました。'
      : `作業状態を読み込みました。同じPDF ${names} を読み込み直すと続きから確認できます。`);
  } catch (err) {
    console.error(err);
    setStatus(`状態ファイルの読み込みに失敗しました: ${err.message || err}`);
  }
}

function exportPng() {
  if (!hasDoc()) return;
  download(canvas.toDataURL('image/png'), `図面比較_${timestamp()}.png`);
  setStatus('表示中の画面をPNGとして保存しました。');
}

// ---------- UI ----------

function setStatus(msg, alignHighlight) {
  const bar = $('statusbar');
  bar.textContent = msg;
  bar.classList.toggle('align-active', !!alignHighlight);
}

function updateStatusDefault() {
  if (alignStep >= 0) return;
  if (!hasDoc()) { setStatus('図面を読み込んでください。'); return; }
  if (!layers.base.raw || !layers.ov.raw) {
    setStatus('もう1つの図面PDFを読み込んでください。');
  } else if ($('fineAdjust').hidden) {
    setStatus('両方の図面を読み込みました。「2点クリックで位置合わせ」を押してください。');
  } else {
    setStatus(mode === 'stamp'
      ? 'スタンプモード: 柱をクリックして確認印を付けます(もう一度クリックで削除)。'
      : '移動モード: ドラッグ=移動 / ホイール=拡大縮小 / 矢印キー=比較図面の微調整');
  }
}

function updateUiState() {
  $('btnAlign').disabled = !(layers.base.raw && layers.ov.raw);
  updateStatusDefault();
}

function applyMode(m) {
  mode = m;
  document.querySelectorAll('#modeGroup .mode').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === m);
  });
  canvas.className = 'mode-' + m;
  updateStatusDefault();
}

// ファイル入力
$('fileBase').addEventListener('change', (e) => { if (e.target.files[0]) loadPdf('base', e.target.files[0]); e.target.value = ''; });
$('fileOv').addEventListener('change', (e) => { if (e.target.files[0]) loadPdf('ov', e.target.files[0]); e.target.value = ''; });
$('fileJson').addEventListener('change', (e) => { if (e.target.files[0]) loadJsonFile(e.target.files[0]); e.target.value = ''; });

// ページ変更
$('pageBase').addEventListener('change', (e) => {
  const L = layers.base;
  if (!L.pdf) return;
  L.pageNum = Math.min(Math.max(1, Number(e.target.value) || 1), L.pdf.numPages);
  e.target.value = L.pageNum;
  renderPage('base');
});
$('pageOv').addEventListener('change', (e) => {
  const L = layers.ov;
  if (!L.pdf) return;
  L.pageNum = Math.min(Math.max(1, Number(e.target.value) || 1), L.pdf.numPages);
  e.target.value = L.pageNum;
  renderPage('ov');
});

// 表示調整
$('visBase').addEventListener('change', (e) => { layers.base.visible = e.target.checked; redraw(); });
$('visOv').addEventListener('change', (e) => { layers.ov.visible = e.target.checked; redraw(); });
$('colBase').addEventListener('input', (e) => { layers.base.color = e.target.value; retint('base'); redraw(); });
$('colOv').addEventListener('input', (e) => { layers.ov.color = e.target.value; retint('ov'); redraw(); });
$('alpBase').addEventListener('input', (e) => { layers.base.alpha = e.target.value / 100; redraw(); });
$('alpOv').addEventListener('input', (e) => { layers.ov.alpha = e.target.value / 100; redraw(); });

// 位置合わせ
$('btnAlign').addEventListener('click', () => { alignStep >= 0 ? cancelAlign() : startAlign(); });
$('btnResetTf').addEventListener('click', () => {
  ovM = new DOMMatrix();
  updateTfInfo();
  redraw();
  setStatus('位置合わせをリセットしました。');
});

document.querySelectorAll('[data-adj]').forEach((b) => {
  b.addEventListener('click', (e) => {
    const k = e.shiftKey ? 10 : 1;
    switch (b.dataset.adj) {
      case 'up': nudge(0, -k); break;
      case 'down': nudge(0, k); break;
      case 'left': nudge(-k, 0); break;
      case 'right': nudge(k, 0); break;
      case 'rot+': rotateOv(e.shiftKey ? 0.2 : 0.02); break;
      case 'rot-': rotateOv(e.shiftKey ? -0.2 : -0.02); break;
      case 'scale+': scaleOv(e.shiftKey ? 1.005 : 1.0005); break;
      case 'scale-': scaleOv(e.shiftKey ? 1 / 1.005 : 1 / 1.0005); break;
    }
  });
});

// スタンプ
$('btnClearStamps').addEventListener('click', () => {
  if (stamps.length && !confirm(`スタンプ ${stamps.length} 個を全て消しますか?`)) return;
  stamps = [];
  updateCounts();
  redraw();
});

// モード・ツールバー
document.querySelectorAll('#modeGroup .mode').forEach((b) => {
  b.addEventListener('click', () => { if (alignStep < 0) applyMode(b.dataset.mode); });
});
$('btnFit').addEventListener('click', fitView);
$('btnSaveJson').addEventListener('click', saveJson);
$('btnExportPng').addEventListener('click', exportPng);

// ドラッグ&ドロップ
wrap.addEventListener('dragover', (e) => { e.preventDefault(); wrap.classList.add('drag-over'); });
wrap.addEventListener('dragleave', () => wrap.classList.remove('drag-over'));
wrap.addEventListener('drop', (e) => {
  e.preventDefault();
  wrap.classList.remove('drag-over');
  const files = [...e.dataTransfer.files];
  const pdfs = files.filter((f) => /\.pdf$/i.test(f.name));
  const jsons = files.filter((f) => /\.json$/i.test(f.name));
  if (pdfs.length >= 2) {
    loadPdf('base', pdfs[0]).then(() => loadPdf('ov', pdfs[1]));
  } else if (pdfs.length === 1) {
    loadPdf(!layers.base.pdf ? 'base' : 'ov', pdfs[0]);
  }
  if (jsons.length) loadJsonFile(jsons[0]);
});

applyMode('pan');
resizeCanvas();

// E2Eテスト・デバッグ用フック
window.__app = {
  layers, get stamps() { return stamps; }, get ovM() { return ovM; }, get view() { return view; },
  get alignStep() { return alignStep; },
  setView(v) { view = v; redraw(); },
  redraw, fitView, startAlign, handleAlignClick, handleStampClick, applyMode,
  get canvas() { return canvas; },
};
