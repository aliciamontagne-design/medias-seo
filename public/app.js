// Studio SEO Images — interface et traitement d'images 100 % dans le navigateur.
// Seule l'analyse IA passe par le serveur (/api/analyze), qui détient la clé OpenRouter.

const MAX_FILES = 40;
const MAX_FILE_BYTES = 40 * 1024 * 1024;
const ANALYSIS_MAX_SIDE = 1024; // côté max de la copie envoyée à l'IA
const ANALYSIS_CONCURRENCY = 2;
const ACCEPTED = /^image\/(jpeg|png|webp|gif|avif)$/;
const FORMATS = {
  webp: { mime: 'image/webp', ext: 'webp', label: 'WebP' },
  jpeg: { mime: 'image/jpeg', ext: 'jpg', label: 'JPEG' },
  png: { mime: 'image/png', ext: 'png', label: 'PNG' },
};

const $ = (sel, root = document) => root.querySelector(sel);

const els = {
  banner: $('#banner'),
  context: $('#context'),
  contextCount: $('#context-count'),
  drop: $('#drop'),
  pick: $('#pick'),
  file: $('#file'),
  format: $('#format'),
  formatHint: $('#format-hint'),
  quality: $('#quality'),
  qualityOut: $('#quality-out'),
  qualityHint: $('#quality-hint'),
  size: $('#size'),
  customWrap: $('#custom-wrap'),
  customWidth: $('#custom-width'),
  analyze: $('#analyze'),
  zip: $('#zip'),
  clear: $('#clear'),
  progress: $('#progress'),
  bar: $('#bar'),
  progressText: $('#progress-text'),
  summary: $('#summary'),
  list: $('#list'),
  empty: $('#empty'),
  toast: $('#toast'),
  tpl: $('#card-tpl'),
};

/** @type {Array<any>} */
let items = [];
let nextId = 1;
let analyzing = false;
let stopRequested = false;
let aiConfigured = true;

// ---------- Utilitaires ----------

function fmtBytes(n) {
  if (n < 1024) return `${n} o`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} Ko`;
  return `${(n / 1024 / 1024).toFixed(2).replace('.', ',')} Mo`;
}

function slugify(input) {
  return String(input || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\.(jpe?g|png|webp|gif|avif|bmp)$/i, '')
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
}

function safeStorage(action, key, value) {
  try {
    if (action === 'get') return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch {
    /* stockage indisponible : l'application fonctionne sans */
  }
  return null;
}

let toastTimer;
function toast(msg) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (els.toast.hidden = true), 2200);
}

function banner(kind, msg) {
  if (!msg) {
    els.banner.hidden = true;
    return;
  }
  els.banner.className = `banner ${kind}`;
  els.banner.textContent = msg;
  els.banner.hidden = false;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

function currentFormat() {
  return $('input[name="format"]:checked', els.format).value;
}

function currentSettings() {
  const format = currentFormat();
  let maxWidth = null;
  if (els.size.value === 'custom') {
    const n = Number.parseInt(els.customWidth.value, 10);
    maxWidth = Number.isFinite(n) && n >= 16 ? Math.min(n, 10000) : null;
  } else if (els.size.value !== 'original') {
    maxWidth = Number.parseInt(els.size.value, 10);
  }
  return { format, quality: Number(els.quality.value) / 100, maxWidth };
}

function finalFileName(item) {
  const base = slugify(item.seo.filename) || slugify(item.name) || `image-${item.id}`;
  return `${base}.${FORMATS[currentFormat()].ext}`;
}

// ---------- Traitement d'image (navigateur) ----------

async function decode(file) {
  return createImageBitmap(file); // l'orientation EXIF est appliquée par défaut
}

function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, mime, quality));
}

function drawScaled(bitmap, w, h, flatten) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (flatten) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
  }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, w, h);
  return canvas;
}

/** Redimensionne, convertit et compresse. Renvoie { blob, width, height }. */
async function processImage(file, { format, quality, maxWidth }) {
  const bitmap = await decode(file);
  try {
    let w = bitmap.width;
    let h = bitmap.height;
    if (maxWidth && w > maxWidth) {
      h = Math.max(1, Math.round((h * maxWidth) / w));
      w = maxWidth;
    }
    const canvas = drawScaled(bitmap, w, h, format === 'jpeg'); // JPEG : pas de transparence → fond blanc
    const spec = FORMATS[format];
    const blob = await canvasToBlob(canvas, spec.mime, format === 'png' ? undefined : quality);
    if (!blob) throw new Error('Conversion impossible.');
    if (blob.type !== spec.mime) {
      throw new Error(`Ce navigateur ne sait pas produire du ${spec.label}. Choisissez un autre format.`);
    }
    return { blob, width: w, height: h };
  } finally {
    bitmap.close && bitmap.close();
  }
}

/** Copie réduite en JPEG envoyée à l'IA (léger, rapide, et compatible quel que soit le format d'origine). */
async function makeAnalysisDataUrl(file) {
  const bitmap = await decode(file);
  try {
    const scale = Math.min(1, ANALYSIS_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const blob = await canvasToBlob(drawScaled(bitmap, w, h, true), 'image/jpeg', 0.82);
    if (!blob) throw new Error('Préparation de l’image impossible.');
    return await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(new Error('Lecture de l’image impossible.'));
      fr.readAsDataURL(blob);
    });
  } finally {
    bitmap.close && bitmap.close();
  }
}

// ---------- Cartes ----------

function createItem(file, info) {
  const item = {
    id: nextId++,
    file,
    name: file.name,
    size: file.size,
    width: info.width,
    height: info.height,
    objectUrl: URL.createObjectURL(file),
    seo: { description: '', alt: '', keywords: '', filename: slugify(file.name) },
    status: 'idle', // idle | analyzing | done | error
    error: '',
    out: null, // { blob, url, width, height }
    outError: '',
    processing: false,
    token: 0,
    view: 'out',
    el: null,
  };
  const node = els.tpl.content.firstElementChild.cloneNode(true);
  item.el = node;
  $('.orig-name', node).textContent = file.name;
  $('.orig-info', node).textContent = `${info.width} × ${info.height} px`;
  $('.w-before', node).textContent = fmtBytes(file.size);
  $('img', node).src = item.objectUrl;
  $('img', node).alt = `Aperçu de ${file.name}`;

  for (const field of node.querySelectorAll('[data-field]')) {
    field.value = item.seo[field.dataset.field] || '';
    field.addEventListener('input', () => {
      item.seo[field.dataset.field] = field.value;
      if (field.dataset.field === 'alt') updateAltCount(item);
    });
  }
  $('[data-field="filename"]', node).addEventListener('blur', (e) => {
    const s = slugify(e.target.value);
    e.target.value = s;
    item.seo.filename = s;
  });
  for (const btn of node.querySelectorAll('.copy')) {
    btn.addEventListener('click', async () => {
      const key = btn.dataset.copy;
      let text = item.seo[key] || '';
      if (key === 'filename') text = finalFileName(item);
      if (!text.trim()) return toast('Rien à copier pour le moment.');
      const ok = await copyText(text);
      toast(ok ? 'Copié dans le presse-papiers' : 'Copie impossible : sélectionnez le texte manuellement.');
      if (ok) {
        btn.classList.add('done');
        btn.textContent = 'Copié ✓';
        setTimeout(() => {
          btn.classList.remove('done');
          btn.textContent = 'Copier';
        }, 1400);
      }
    });
  }
  for (const btn of node.querySelectorAll('.view-toggle button')) {
    btn.addEventListener('click', () => {
      item.view = btn.dataset.view;
      renderPreview(item);
    });
  }
  $('[data-act="download"]', node).addEventListener('click', () => downloadOne(item));
  $('[data-act="analyze"]', node).addEventListener('click', () => analyzeItems([item], true));
  $('[data-act="remove"]', node).addEventListener('click', () => removeItem(item));
  return item;
}

function updateAltCount(item) {
  const n = item.seo.alt.length;
  const el = $('[data-count="alt"]', item.el);
  el.textContent = n ? `${n} caractères${n > 125 ? ' · idéalement moins de 125' : ''}` : '';
  el.classList.toggle('over', n > 125);
}

function renderSeoFields(item) {
  for (const field of item.el.querySelectorAll('[data-field]')) {
    field.value = item.seo[field.dataset.field] || '';
  }
  updateAltCount(item);
}

function renderState(item) {
  const el = $('.state', item.el);
  el.className = 'state';
  el.textContent = '';
  item.el.classList.toggle('is-busy', item.status === 'analyzing');
  if (item.status === 'analyzing') {
    el.classList.add('busy');
    el.textContent = 'Analyse en cours…';
  } else if (item.status === 'error') {
    el.classList.add('err');
    el.textContent = item.error;
  } else if (item.status === 'done') {
    el.classList.add('ok');
    el.textContent = 'Analyse terminée — relisez et ajustez si besoin.';
  }
  const btn = $('[data-act="analyze"]', item.el);
  btn.disabled = item.status === 'analyzing' || !aiConfigured;
  btn.textContent = item.status === 'done' ? 'Analyser à nouveau' : item.status === 'error' ? 'Réessayer' : 'Analyser cette image';
}

function renderPreview(item) {
  const img = $('img', item.el);
  const showOut = item.view === 'out' && item.out;
  img.src = showOut ? item.out.url : item.objectUrl;
  for (const b of item.el.querySelectorAll('.view-toggle button')) {
    b.setAttribute('aria-pressed', String(b.dataset.view === (showOut ? 'out' : 'orig')));
  }
}

function renderWeights(item) {
  const after = $('.w-after', item.el);
  const delta = $('.w-delta', item.el);
  const dims = $('.w-dims', item.el);
  const dl = $('[data-act="download"]', item.el);
  delta.className = 'w-delta';
  if (item.processing && !item.out) {
    after.textContent = '…';
    delta.textContent = '';
    dims.textContent = '';
    dl.disabled = true;
  }
  if (item.outError) {
    after.textContent = '—';
    delta.textContent = item.outError;
    delta.classList.add('bad');
    dims.textContent = '';
    dl.disabled = true;
    return;
  }
  if (!item.out) return;
  after.textContent = fmtBytes(item.out.blob.size);
  const pct = Math.round((1 - item.out.blob.size / item.size) * 100);
  if (pct > 0) {
    delta.textContent = `−${pct} % de poids`;
    delta.classList.add('good');
  } else if (pct === 0) {
    delta.textContent = 'Poids identique';
  } else {
    delta.textContent = `+${Math.abs(pct)} % : plus lourd que l'original`;
    delta.classList.add('bad');
  }
  dims.textContent = `${item.out.width} × ${item.out.height} px · ${FORMATS[currentFormat()].label}`;
  dl.disabled = false;
  $('.ext', item.el).textContent = `.${FORMATS[currentFormat()].ext}`;
}

// ---------- Optimisation ----------

async function optimize(item) {
  const token = ++item.token;
  item.processing = true;
  item.outError = '';
  renderWeights(item);
  try {
    const settings = currentSettings();
    const res = await processImage(item.file, settings);
    if (token !== item.token) return; // un réglage plus récent a pris le relais
    if (item.out) URL.revokeObjectURL(item.out.url);
    item.out = { blob: res.blob, width: res.width, height: res.height, url: URL.createObjectURL(res.blob), format: settings.format };
  } catch (err) {
    if (token !== item.token) return;
    item.out = null;
    item.outError = err && err.message ? err.message : 'Conversion impossible.';
  } finally {
    if (token === item.token) item.processing = false;
  }
  if (token !== item.token) return;
  renderWeights(item);
  renderPreview(item);
  refreshGlobal();
}

let optimizeTimer;
let optimizeRun = 0;
function optimizeAllSoon() {
  clearTimeout(optimizeTimer);
  optimizeTimer = setTimeout(async () => {
    const run = ++optimizeRun;
    for (const item of [...items]) {
      if (run !== optimizeRun) return;
      await optimize(item);
    }
  }, 180);
}

// ---------- Analyse IA ----------

const BLOCKING_CODES = new Set(['quota', 'rate_limited', 'credits', 'not_configured', 'auth', 'model_not_found']);

async function analyzeOne(item) {
  item.status = 'analyzing';
  item.error = '';
  renderState(item);
  refreshGlobal();
  try {
    const image = await makeAnalysisDataUrl(item.file);
    const res = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ context: els.context.value.trim(), image }),
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* réponse non JSON */
    }
    if (!res.ok || !data || !data.ok) {
      const e = new Error((data && data.error && data.error.message) || `Erreur du serveur (${res.status}).`);
      e.code = data && data.error && data.error.code;
      throw e;
    }
    item.seo.description = data.seo.description;
    item.seo.alt = data.seo.alt;
    item.seo.keywords = data.seo.keywords.join(', ');
    item.seo.filename = data.seo.filename;
    item.status = 'done';
    renderSeoFields(item);
    return { ok: true };
  } catch (err) {
    item.status = 'error';
    const offline = err instanceof TypeError;
    item.error = offline ? 'Connexion impossible avec le serveur. Vérifiez votre connexion internet.' : err.message;
    return { ok: false, code: err.code, message: item.error };
  } finally {
    renderState(item);
    refreshGlobal();
  }
}

async function analyzeItems(list, single = false) {
  if (analyzing || !list.length) return;
  analyzing = true;
  stopRequested = false;
  banner(null);
  const queue = list.slice();
  const total = queue.length;
  let finished = 0;
  let blocked = null;
  els.progress.hidden = false;
  const tick = () => {
    els.bar.style.width = `${Math.round((finished / total) * 100)}%`;
    els.progressText.textContent = `Analyse ${Math.min(finished + 1, total)} sur ${total}…`;
  };
  tick();
  refreshGlobal();

  const worker = async () => {
    while (queue.length && !stopRequested) {
      const item = queue.shift();
      const r = await analyzeOne(item);
      finished++;
      if (!r.ok && BLOCKING_CODES.has(r.code)) {
        blocked = r;
        stopRequested = true;
      }
      tick();
    }
  };
  await Promise.all(Array.from({ length: Math.min(ANALYSIS_CONCURRENCY, queue.length) }, worker));

  els.bar.style.width = '100%';
  const ok = list.filter((i) => i.status === 'done').length;
  els.progressText.textContent = `${ok} image${ok > 1 ? 's' : ''} analysée${ok > 1 ? 's' : ''} sur ${total}.`;
  setTimeout(() => {
    if (!analyzing) els.progress.hidden = true;
  }, 4000);
  if (blocked) {
    const remaining = list.filter((i) => i.status === 'idle').length;
    banner('warn', `${blocked.message}${remaining ? ` ${remaining} image${remaining > 1 ? 's n’ont' : ' n’a'} pas été analysée${remaining > 1 ? 's' : ''} : vous pourrez relancer l’analyse ensuite.` : ''}`);
  } else if (!single && ok < total) {
    banner('warn', 'Certaines images n’ont pas pu être analysées. Utilisez « Réessayer » sur chaque carte concernée.');
  }
  analyzing = false;
  refreshGlobal();
}

// ---------- Téléchargements ----------

function triggerDownload(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function downloadOne(item) {
  if (!item.out) return;
  triggerDownload(item.out.blob, finalFileName(item));
}

function csvCell(v) {
  return `"${String(v ?? '').replace(/"/g, '""')}"`;
}

async function downloadZip() {
  const ready = items.filter((i) => i.out);
  if (!ready.length) return;
  if (typeof JSZip === 'undefined') return toast('Le module ZIP n’a pas pu se charger. Rechargez la page.');
  els.zip.disabled = true;
  const label = els.zip.textContent;
  els.zip.textContent = 'Création du ZIP…';
  try {
    const zip = new JSZip();
    const used = new Set();
    const rows = [['fichier_original', 'fichier_optimise', 'description', 'texte_alternatif', 'mots_cles']];
    for (const item of ready) {
      let name = finalFileName(item);
      if (used.has(name)) {
        const dot = name.lastIndexOf('.');
        let n = 2;
        while (used.has(`${name.slice(0, dot)}-${n}${name.slice(dot)}`)) n++;
        name = `${name.slice(0, dot)}-${n}${name.slice(dot)}`;
      }
      used.add(name);
      zip.file(name, item.out.blob);
      rows.push([item.name, name, item.seo.description, item.seo.alt, item.seo.keywords]);
    }
    const csv = '﻿' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n');
    zip.file('seo-images.csv', csv);
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' }); // images déjà compressées
    triggerDownload(blob, 'images-optimisees.zip');
  } catch {
    toast('Impossible de créer le ZIP.');
  } finally {
    els.zip.textContent = label;
    refreshGlobal();
  }
}

// ---------- Import ----------

async function addFiles(fileList) {
  banner(null);
  const files = [...fileList];
  const skipped = [];
  let added = 0;
  for (const file of files) {
    if (items.length >= MAX_FILES) {
      skipped.push(`${file.name} (limite de ${MAX_FILES} images)`);
      continue;
    }
    if (!ACCEPTED.test(file.type)) {
      skipped.push(`${file.name} (format non pris en charge)`);
      continue;
    }
    if (file.size > MAX_FILE_BYTES) {
      skipped.push(`${file.name} (plus de 40 Mo)`);
      continue;
    }
    let info;
    try {
      const bmp = await decode(file);
      info = { width: bmp.width, height: bmp.height };
      bmp.close && bmp.close();
    } catch {
      skipped.push(`${file.name} (image illisible)`);
      continue;
    }
    const item = createItem(file, info);
    items.push(item);
    els.list.appendChild(item.el);
    renderState(item);
    updateAltCount(item);
    added++;
  }
  if (skipped.length) banner('warn', `Non ajouté : ${skipped.join(' · ')}`);
  refreshGlobal();
  if (added) optimizeAllSoon();
}

function removeItem(item) {
  item.token++;
  URL.revokeObjectURL(item.objectUrl);
  if (item.out) URL.revokeObjectURL(item.out.url);
  item.el.remove();
  items = items.filter((i) => i !== item);
  refreshGlobal();
}

function clearAll() {
  for (const item of [...items]) removeItem(item);
  banner(null);
  els.progress.hidden = true;
}

// ---------- État global ----------

function refreshGlobal() {
  const n = items.length;
  els.empty.hidden = n > 0;
  els.clear.disabled = n === 0 || analyzing;
  const toAnalyze = items.filter((i) => i.status !== 'done' && i.status !== 'analyzing');
  els.analyze.disabled = analyzing || !aiConfigured || toAnalyze.length === 0;
  els.analyze.textContent = analyzing ? 'Analyse en cours…' : n && toAnalyze.length === 0 ? 'Toutes les images sont analysées' : toAnalyze.length > 1 ? `Analyser ${toAnalyze.length} images avec l'IA` : "Analyser avec l'IA";
  const ready = items.filter((i) => i.out);
  els.zip.disabled = ready.length === 0;
  for (const item of items) {
    const btn = $('[data-act="analyze"]', item.el);
    if (btn) btn.disabled = item.status === 'analyzing' || !aiConfigured;
  }
  if (ready.length) {
    const before = ready.reduce((s, i) => s + i.size, 0);
    const after = ready.reduce((s, i) => s + i.out.blob.size, 0);
    const pct = Math.round((1 - after / before) * 100);
    els.summary.textContent = `${ready.length} image${ready.length > 1 ? 's' : ''} prête${ready.length > 1 ? 's' : ''} : ${fmtBytes(before)} → ${fmtBytes(after)} (${pct >= 0 ? '−' : '+'}${Math.abs(pct)} %)`;
  } else {
    els.summary.textContent = '';
  }
}

// ---------- Réglages & événements ----------

function updateFormatUi() {
  const f = currentFormat();
  els.quality.disabled = f === 'png';
  els.formatHint.textContent =
    f === 'webp'
      ? 'WebP : le meilleur compromis poids / qualité pour le web.'
      : f === 'jpeg'
        ? 'JPEG : compatible partout, idéal pour les photographies (sans transparence).'
        : 'PNG : sans perte et transparence conservée, mais plus lourd. Réduisez les dimensions pour l’alléger.';
  els.qualityHint.textContent =
    f === 'png' ? 'Le PNG est sans perte : le réglage de qualité ne s’applique pas.' : `${els.quality.value} % est un bon réglage : invisible à l'œil, bien plus léger.`;
  if (f !== 'png' && Number(els.quality.value) !== 80) {
    els.qualityHint.textContent = Number(els.quality.value) < 60 ? 'Qualité basse : le poids chute mais des défauts peuvent apparaître.' : 'Contrôlez l’aperçu pour vérifier le rendu.';
  }
}

function saveSettings() {
  safeStorage('set', 'ssi-settings', JSON.stringify({ format: currentFormat(), quality: els.quality.value, size: els.size.value, custom: els.customWidth.value }));
}

function onSettingsChange() {
  els.qualityOut.textContent = els.quality.value;
  els.customWrap.hidden = els.size.value !== 'custom';
  updateFormatUi();
  saveSettings();
  optimizeAllSoon();
}

els.format.addEventListener('change', onSettingsChange);
els.quality.addEventListener('input', onSettingsChange);
els.size.addEventListener('change', onSettingsChange);
els.customWidth.addEventListener('input', onSettingsChange);

els.context.addEventListener('input', () => {
  els.contextCount.textContent = `${els.context.value.length} / 2000`;
  safeStorage('set', 'ssi-context', els.context.value);
});

els.pick.addEventListener('click', (e) => {
  e.stopPropagation();
  els.file.click();
});
els.drop.addEventListener('click', () => els.file.click());
els.drop.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    els.file.click();
  }
});
els.file.addEventListener('change', () => {
  addFiles(els.file.files).then(() => (els.file.value = ''));
});
for (const ev of ['dragenter', 'dragover']) {
  els.drop.addEventListener(ev, (e) => {
    e.preventDefault();
    els.drop.classList.add('over');
  });
}
for (const ev of ['dragleave', 'drop']) {
  els.drop.addEventListener(ev, (e) => {
    e.preventDefault();
    els.drop.classList.remove('over');
  });
}
els.drop.addEventListener('drop', (e) => {
  if (e.dataTransfer && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
});
// Évite que le navigateur ouvre l'image si elle est lâchée à côté de la zone.
for (const ev of ['dragover', 'drop']) window.addEventListener(ev, (e) => e.preventDefault());

els.analyze.addEventListener('click', () => analyzeItems(items.filter((i) => i.status !== 'done' && i.status !== 'analyzing')));
els.zip.addEventListener('click', downloadZip);
els.clear.addEventListener('click', clearAll);

// ---------- Démarrage ----------

function restoreSettings() {
  const ctx = safeStorage('get', 'ssi-context');
  if (ctx) {
    els.context.value = ctx.slice(0, 2000);
    els.contextCount.textContent = `${els.context.value.length} / 2000`;
  }
  try {
    const s = JSON.parse(safeStorage('get', 'ssi-settings') || 'null');
    if (s) {
      const radio = $(`input[name="format"][value="${s.format}"]`, els.format);
      if (radio) radio.checked = true;
      if (s.quality >= 30 && s.quality <= 100) els.quality.value = s.quality;
      if ([...els.size.options].some((o) => o.value === s.size)) els.size.value = s.size;
      if (s.custom) els.customWidth.value = s.custom;
    }
  } catch {
    /* réglages ignorés */
  }
  els.qualityOut.textContent = els.quality.value;
  els.customWrap.hidden = els.size.value !== 'custom';
  updateFormatUi();
}

async function detectWebp() {
  // Certains navigateurs (anciens Safari) ne savent pas encoder du WebP : on le signale honnêtement.
  const c = document.createElement('canvas');
  c.width = c.height = 2;
  const blob = await canvasToBlob(c, 'image/webp', 0.8);
  if (!blob || blob.type !== 'image/webp') {
    const webp = $('input[value="webp"]', els.format);
    webp.disabled = true;
    $('input[value="jpeg"]', els.format).checked = true;
    webp.parentElement.title = 'WebP non disponible dans ce navigateur';
    updateFormatUi();
  }
}

async function checkServer() {
  try {
    const res = await fetch('/api/health', { cache: 'no-store' });
    const data = await res.json();
    if (!data.configured) {
      aiConfigured = false;
      banner('error', "L'analyse IA n'est pas configurée sur ce serveur (clé API manquante). La conversion et la compression restent utilisables.");
    }
  } catch {
    banner('warn', 'Le serveur d’analyse est injoignable pour le moment. La conversion et la compression restent utilisables.');
  }
  refreshGlobal();
}

restoreSettings();
refreshGlobal();
detectWebp().then(optimizeAllSoon);
checkServer();
