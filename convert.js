// Convert — client-side conversion between PNG and JPG, to WEBP, and from HEIC. No data ever leaves the browser.
import { downloadZip } from './vendor/client-zip.js';
import { removeWhite } from './cutout.js';
import { decodeHeic } from './heic.js';

const $ = (id) => document.getElementById(id);
const els = {
  queueView: $('queueView'),
  doneView: $('doneView'),
  introTitle: $('introTitle'),
  introWide: $('introWide'),
  introNarrow: $('introNarrow'),
  modeSwitch: $('modeSwitch'),
  webpHint: $('webpHint'),
  formatSwitch: $('formatSwitch'),
  dropzone: $('dropzone'),
  dropFormats: $('dropFormats'),
  emptyHint: $('emptyHint'),
  settings: $('settings'),
  cutoutSwitch: $('cutoutSwitch'),
  cutoutFields: $('cutoutFields'),
  areaSwitch: $('areaSwitch'),
  areaHint: $('areaHint'),
  tolerance: $('tolerance'),
  toleranceVal: $('toleranceVal'),
  previewField: $('previewField'),
  previewCanvas: $('previewCanvas'),
  previewName: $('previewName'),
  doneTitle: $('doneTitle'),
  dropTitle: $('dropTitle'),
  fileInput: $('fileInput'),
  notice: $('notice'),
  queuePill: $('queuePill'),
  clearBtn: $('clearBtn'),
  queueEmpty: $('queueEmpty'),
  queueList: $('queueList'),
  showMoreBtn: $('showMoreBtn'),
  swatches: $('swatches'),
  colorInput: $('colorInput'),
  quality: $('quality'),
  qualityVal: $('qualityVal'),
  convertBtn: $('convertBtn'),
  progress: $('progress'),
  progressBar: $('progressBar'),
  ctaNote: $('ctaNote'),
  cancelBtn: $('cancelBtn'),
  donePill: $('donePill'),
  doneSettings: $('doneSettings'),
  resultList: $('resultList'),
  sumPct: $('sumPct'),
  sumSub: $('sumSub'),
  sumBefore: $('sumBefore'),
  sumAfter: $('sumAfter'),
  zipBtn: $('zipBtn'),
  zipLabel: $('zipLabel'),
  moreBtn: $('moreBtn'),
};

const JPEG = 'image/jpeg';
const PNG = 'image/png';
const WEBP = 'image/webp';
const WEBP_MAX_SIDE = 16383; // limit of the WEBP format itself
// Some devices (notably iPhones) refuse very large canvases; retry smaller.
const CANVAS_AREA_LIMITS = [Infinity, 16777216, 4194304];
const COLLAPSED_ROWS = 3;
const PREVIEW_SIZE = 640;

const isPng = (file) => file.type === PNG || /\.png$/i.test(file.name);
const isJpg = (file) => file.type === JPEG || /\.(jpe?g|jfif)$/i.test(file.name);
// Windows often reports no type at all for HEIC files, so the name matters here.
const isHeic = (file) => /^image\/hei[cf]/.test(file.type) || /\.(heic|heif|hif)$/i.test(file.name);
const HEIC_ACCEPT = 'image/heic,image/heif,.heic,.heif,.hif';

const MODES = {
  toJpg: {
    from: 'PNG',
    to: 'JPG',
    ext: '.jpg',
    type: JPEG,
    accept: PNG,
    accepts: isPng,
    introWide: 'Turn one PNG or a whole batch into JPG. Everything runs in your browser — your images are never uploaded or stored. Gampang buat ubah PNG ke JPG, gratis dan langsung di perangkatmu.',
    introNarrow: 'One PNG or a whole batch. Runs in your browser — never uploaded or stored.',
    event: ['images-converted', 'PNG images converted to JPG'],
  },
  toPng: {
    from: 'JPG',
    to: 'PNG',
    ext: '.png',
    type: PNG,
    accept: JPEG,
    accepts: isJpg,
    cutout: true,
    introWide: 'Turn one JPG or a whole batch into PNG, and make white backgrounds transparent if you like. Everything runs in your browser — your images are never uploaded or stored. Gampang buat ubah JPG ke PNG, gratis dan langsung di perangkatmu.',
    introNarrow: 'One JPG or a whole batch, with an optional transparent background. Never uploaded or stored.',
    event: ['images-converted-png', 'JPG images converted to PNG'],
  },
  toWebp: {
    from: 'PNG or JPG',
    to: 'WEBP',
    ext: '.webp',
    type: WEBP,
    accept: PNG + ',' + JPEG,
    accepts: (file) => isPng(file) || isJpg(file),
    cutout: true,
    introWide: 'Turn one PNG or JPG, or a whole batch, into WEBP, and make white backgrounds transparent if you like. Everything runs in your browser — your images are never uploaded or stored. Gampang buat ubah PNG atau JPG ke WEBP, gratis dan langsung di perangkatmu.',
    introNarrow: 'One image or a whole batch, with an optional transparent background. Never uploaded or stored.',
    event: ['images-converted-webp', 'Images converted to WEBP'],
  },
  heicToJpg: {
    from: 'HEIC',
    to: 'JPG',
    ext: '.jpg',
    type: JPEG,
    accept: HEIC_ACCEPT,
    accepts: isHeic,
    introWide: 'Turn iPhone photos (HEIC) into JPG files that open anywhere, one or a whole batch. Everything runs in your browser — your photos are never uploaded or stored. Gampang buat ubah HEIC ke JPG, gratis dan langsung di perangkatmu.',
    introNarrow: 'Make iPhone photos open anywhere. Runs in your browser — never uploaded or stored.',
    event: ['images-converted-heic-jpg', 'HEIC images converted to JPG'],
  },
  heicToPng: {
    from: 'HEIC',
    to: 'PNG',
    ext: '.png',
    type: PNG,
    accept: HEIC_ACCEPT,
    accepts: isHeic,
    introWide: 'Turn iPhone photos (HEIC) into PNG files that open anywhere, one or a whole batch. Everything runs in your browser — your photos are never uploaded or stored. Gampang buat ubah HEIC ke PNG, gratis dan langsung di perangkatmu.',
    introNarrow: 'Make iPhone photos open anywhere. Runs in your browser — never uploaded or stored.',
    event: ['images-converted-heic-png', 'HEIC images converted to PNG'],
  },
};

const state = {
  mode: 'toJpg',
  items: [],
  queues: {}, // queues of the modes that aren't showing are parked here, by input format
  heicMode: 'heicToJpg', // last output format picked for HEIC
  quality: 85,
  bg: '#FFFFFF',
  cutout: false,
  everywhere: false,
  tolerance: 10,
  busy: false,
  cancelled: false,
  expanded: false,
  urls: new Set(),
  results: [],
  zipUrl: null,
};

let measuring = Promise.resolve();

function trackEvent(path, title) {
  if (window.goatcounter && window.goatcounter.count) {
    window.goatcounter.count({ path, title, event: true });
  }
}

// --- Formatting ---
function fmtBytes(bytes) {
  const mb = bytes / 1048576;
  if (mb >= 1) return mb.toFixed(1) + ' MB';
  if (bytes >= 1024) return Math.round(bytes / 1024) + ' KB';
  return Math.round(bytes) + ' B';
}
const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
const savedPct = (before, after) => (before ? Math.round((1 - after / before) * 100) : 0);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

// --- Canvas helpers ---
function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

async function encode(canvas, type, quality) {
  const blob = canvas.convertToBlob
    ? await canvas.convertToBlob({ type, quality })
    : await new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  if (!blob || blob.type !== type) throw new Error('Could not encode ' + type);
  return blob;
}

async function canEncode(type) {
  try {
    const canvas = makeCanvas(1, 1);
    canvas.getContext('2d'); // convertToBlob needs a context
    await encode(canvas, type, 0.8);
    return true;
  } catch (err) {
    return false;
  }
}

async function decodeNative(file) {
  if (window.createImageBitmap) {
    try {
      return await createImageBitmap(file);
    } catch (err) { /* fall through to <img> */ }
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not decode image')); };
    img.src = url;
  });
}

// Safari opens HEIC by itself; elsewhere it takes the bundled decoder.
async function decode(file, sizeOnly = false) {
  try {
    return await decodeNative(file);
  } catch (err) {
    if (!isHeic(file)) throw err;
    return decodeHeic(file, sizeOnly);
  }
}

const release = (source) => { if (source && source.close) source.close(); };
const pause = () => new Promise((resolve) => setTimeout(resolve, 0));

// --- Queue ---
const ICON_REMOVE = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"></path></svg>';
const ICON_DOWNLOAD = '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"></path></svg>';

const badge = (item) => (isHeic(item.file) ? 'HEIC' : isPng(item.file) ? 'PNG' : 'JPG');

function buildRow(item) {
  const row = el('li', 'file-row queue-row');
  const main = el('div', 'file-main');
  item.dimsEl = el('span', 'file-dims', '…');
  main.append(el('span', 'file-name', item.name), item.dimsEl);

  const sizes = el('div', 'file-sizes');
  item.sizeEl = el('span', 'size-line', fmtBytes(item.size));
  item.noteEl = el('span', 'file-pct is-note');
  sizes.append(item.sizeEl, item.noteEl);

  const remove = el('button', 'icon-btn');
  remove.type = 'button';
  remove.setAttribute('aria-label', 'Remove ' + item.name);
  remove.innerHTML = ICON_REMOVE;
  remove.addEventListener('click', () => removeItem(item));

  row.append(el('div', 'file-badge', badge(item)), main, sizes, remove);
  item.row = row;
  return row;
}

async function measure(item) {
  let source;
  try {
    source = await decode(item.file, true);
    item.width = source.naturalWidth || source.width;
    item.height = source.naturalHeight || source.height;
    item.status = 'ready';
  } catch (err) {
    item.status = 'error';
  } finally {
    release(source);
  }
}

function runMeasure() {
  measuring = measuring.then(async () => {
    for (;;) {
      if (state.busy) return;
      const item = state.items.find((it) => it.status === 'pending');
      if (!item) return;
      await measure(item);
      refresh();
    }
  });
}

function addFiles(fileList) {
  if (state.busy) return;
  const mode = MODES[state.mode];
  const files = [...fileList];
  if (!files.length) return;
  const frag = document.createDocumentFragment();
  let skipped = 0;
  for (const file of files) {
    if (!mode.accepts(file)) {
      skipped++;
      continue;
    }
    const item = { file, name: file.name, size: file.size, status: 'pending', width: 0, height: 0 };
    state.items.push(item);
    frag.append(buildRow(item));
  }
  els.queueList.append(frag);
  els.notice.hidden = !skipped;
  if (skipped) {
    els.notice.textContent = 'Skipped ' + plural(skipped, 'file') +
      ' — only ' + mode.from + ' images can be converted to ' + mode.to + '.';
  }
  refresh();
  runMeasure();
}

function removeItem(item) {
  if (state.busy) return;
  state.items = state.items.filter((it) => it !== item);
  item.row.remove();
  refresh();
}

function clearQueue() {
  state.items = [];
  state.expanded = false;
  els.queueList.textContent = '';
  els.notice.hidden = true;
  refresh();
}

function setMode(name) {
  if (state.busy || name === state.mode) return;
  state.queues[MODES[state.mode].from] = state.items;
  state.mode = name;
  state.items = state.queues[MODES[name].from] || [];
  if (MODES[name].from === 'HEIC') state.heicMode = name;
  state.expanded = false;
  els.queueList.replaceChildren(...state.items.map((it) => it.row));
  els.notice.hidden = true;
  refresh();
  runMeasure();
}

function markActive(group, isActive) {
  for (const btn of group.querySelectorAll('.seg')) {
    const active = isActive(btn);
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
}

function refreshMode() {
  const mode = MODES[state.mode];
  markActive(els.modeSwitch, (btn) => MODES[btn.dataset.mode].from === mode.from);
  markActive(els.formatSwitch, (btn) => btn.dataset.mode === state.mode);
  els.introTitle.textContent = 'Convert ' + mode.from + ' to ' + mode.to;
  els.introWide.textContent = mode.introWide;
  els.introNarrow.textContent = mode.introNarrow;
  els.dropFormats.textContent = mode.from + ' only';
  els.emptyHint.textContent = 'Add ' + mode.from + ' images above to convert them to ' + mode.to + '.';
  els.fileInput.accept = mode.accept;
  for (const field of els.settings.querySelectorAll('[data-for]')) {
    field.hidden = !field.dataset.for.split(' ').includes(state.mode);
  }

  els.cutoutFields.hidden = !(mode.cutout && state.cutout);
  markActive(els.cutoutSwitch, (btn) => (btn.dataset.value === 'remove') === state.cutout);
  markActive(els.areaSwitch, (btn) => (btn.dataset.value === 'all') === state.everywhere);
  els.areaHint.textContent = state.everywhere
    ? 'Removes every white area, including white inside the subject, like the hole in an “O”.'
    : 'Removes white connected to the image edges. White inside the subject stays.';
  els.toleranceVal.textContent = state.tolerance + '%';
}

// --- Transparency preview (first readable image in the queue) ---
const preview = { item: null, pixels: null, queued: false };

async function drawPreview() {
  preview.queued = false;
  const wanted = MODES[state.mode].cutout && state.cutout;
  const item = wanted ? state.items.find((it) => it.status === 'ready') : null;
  els.previewField.hidden = !item;
  if (!item) {
    preview.item = preview.pixels = null;
    return;
  }
  if (preview.item !== item) {
    preview.item = item;
    preview.pixels = null;
    let source;
    try {
      source = await decode(item.file);
      const scale = Math.min(1, PREVIEW_SIZE / Math.max(item.width, item.height));
      const w = Math.max(1, Math.round(item.width * scale));
      const h = Math.max(1, Math.round(item.height * scale));
      const g = makeCanvas(w, h).getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(source, 0, 0, w, h);
      const pixels = g.getImageData(0, 0, w, h);
      if (preview.item !== item) return; // the queue changed meanwhile
      preview.pixels = pixels;
    } catch (err) {
      if (preview.item === item) els.previewField.hidden = true;
      return;
    } finally {
      release(source);
    }
  }
  if (!preview.pixels) return; // still loading; the call that started it will draw
  const { width, height, data } = preview.pixels;
  const image = new ImageData(new Uint8ClampedArray(data), width, height);
  const removed = removeWhite(image, state.tolerance, state.everywhere);
  els.previewCanvas.width = width;
  els.previewCanvas.height = height;
  els.previewCanvas.getContext('2d').putImageData(image, 0, 0);
  els.previewName.textContent = removed ? item.name : 'No white found — try a higher tolerance.';
}

function queuePreview() {
  if (preview.queued) return;
  preview.queued = true;
  requestAnimationFrame(drawPreview);
}

function refresh() {
  const mode = MODES[state.mode];
  refreshMode();
  queuePreview();
  const n = state.items.length;

  for (const item of state.items) {
    item.dimsEl.textContent = item.width ? item.width + ' × ' + item.height : '…';
    item.noteEl.textContent = item.status === 'error' ? "can't read this image" : '';
  }

  const total = state.items.reduce((sum, it) => sum + it.size, 0);
  els.queuePill.textContent = '';
  if (n) {
    els.queuePill.append(
      el('span', 'only-wide', plural(n, 'image') + ' · ' + fmtBytes(total)),
      el('span', 'only-narrow', n + ' · ' + fmtBytes(total)),
    );
  } else {
    els.queuePill.textContent = '0 images';
  }
  els.queueEmpty.hidden = n > 0;
  els.clearBtn.disabled = n === 0;
  els.dropTitle.textContent = (n ? 'Add more ' : 'Add ') + mode.from + ' images';
  els.queueList.classList.toggle('is-collapsed', !state.expanded);
  els.showMoreBtn.hidden = n <= COLLAPSED_ROWS;
  els.showMoreBtn.textContent = state.expanded ? 'Show less' : 'Show ' + (n - COLLAPSED_ROWS) + ' more';

  for (const sw of els.swatches.querySelectorAll('.swatch')) {
    sw.classList.toggle('is-selected', sw.dataset.color.toLowerCase() === state.bg.toLowerCase());
  }
  els.qualityVal.textContent = state.quality + '%';

  if (!state.busy) {
    els.convertBtn.disabled = n === 0;
    els.convertBtn.textContent = n === 0 ? 'Add images to start' : 'Convert ' + plural(n, 'image') + ' to ' + mode.to;
  }
}

// --- Conversion ---
async function render(source, w, h, opts) {
  const canvas = makeCanvas(w, h);
  try {
    const g = canvas.getContext('2d');
    if (!g) throw new Error('No canvas context');
    if (MODES[opts.mode].type === JPEG) {
      g.fillStyle = opts.mode === 'toJpg' ? opts.bg : '#FFFFFF';
      g.fillRect(0, 0, w, h);
    }
    g.drawImage(source, 0, 0, w, h);
    let noWhite = false;
    if (MODES[opts.mode].cutout && opts.cutout) {
      const image = g.getImageData(0, 0, w, h);
      noWhite = !removeWhite(image, opts.tolerance, opts.everywhere);
      if (!noWhite) g.putImageData(image, 0, 0);
    }
    return { blob: await encode(canvas, MODES[opts.mode].type, opts.quality / 100), noWhite };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function convertItem(item, opts) {
  let source;
  try {
    source = await decode(item.file);
    const w = source.naturalWidth || source.width;
    const h = source.naturalHeight || source.height;
    let out = null;
    let outW = w;
    let outH = h;
    for (const limit of CANVAS_AREA_LIMITS) {
      const maxSide = opts.mode === 'toWebp' ? WEBP_MAX_SIDE : Infinity;
      const scale = Math.min(1, Math.sqrt(limit / (w * h)), maxSide / Math.max(w, h));
      outW = Math.max(1, Math.floor(w * scale));
      outH = Math.max(1, Math.floor(h * scale));
      try {
        out = await render(source, outW, outH, opts);
        break;
      } catch (err) { /* too large for this device: retry smaller */ }
    }
    if (!out) return { item, error: true };
    const resized = outW !== w || outH !== h;
    return {
      item,
      blob: out.blob,
      name: item.name.replace(/\.[^.]+$/, '') + MODES[opts.mode].ext,
      size: out.blob.size,
      noWhite: out.noWhite,
      resized: resized ? outW + ' × ' + outH : '',
    };
  } catch (err) {
    return { item, error: true };
  } finally {
    release(source);
  }
}

function setBusy(busy) {
  state.busy = busy;
  document.body.classList.toggle('is-busy', busy);
  els.convertBtn.disabled = busy;
  els.progress.hidden = !busy;
  els.cancelBtn.hidden = !busy;
  els.ctaNote.hidden = busy;
  if (!busy) els.progressBar.style.width = '0';
}

async function convertAll() {
  if (state.busy || !state.items.length) return;
  const { mode, quality, bg, cutout, everywhere, tolerance } = state;
  const opts = { mode, quality, bg, cutout, everywhere, tolerance };
  const items = state.items.slice();
  state.cancelled = false;
  setBusy(true);
  els.convertBtn.textContent = 'Getting ready…';
  await measuring;

  const results = [];
  for (let i = 0; i < items.length; i++) {
    if (state.cancelled) break;
    els.convertBtn.textContent = 'Converting ' + (i + 1) + ' of ' + items.length + '…';
    els.progressBar.style.width = (i / items.length) * 100 + '%';
    await pause();
    results.push(await convertItem(items[i], opts));
  }

  setBusy(false);
  if (state.cancelled) {
    refresh();
    runMeasure();
    return;
  }
  showResults(results, opts);
  trackEvent(...MODES[mode].event);
}

// --- Results ---
function trackUrl(blob) {
  const url = URL.createObjectURL(blob);
  state.urls.add(url);
  return url;
}

function revokeUrls() {
  for (const url of state.urls) URL.revokeObjectURL(url);
  state.urls.clear();
  state.zipUrl = null;
}

function uniqueNames(results, ext) {
  const used = new Set();
  for (const r of results) {
    let name = r.name;
    const base = name.slice(0, -ext.length);
    for (let i = 1; used.has(name.toLowerCase()); i++) name = base + '-' + i + ext;
    used.add(name.toLowerCase());
    r.name = name;
  }
}

function buildResultRow(r, mode) {
  const row = el('li', 'file-row result-row');
  const main = el('div', 'file-main');
  const line = el('span', 'size-line');
  if (r.error) {
    main.append(el('span', 'file-name', r.item.name), line);
    line.textContent = "Couldn't convert this image";
    row.append(el('div', 'file-badge', badge(r.item)), main);
    return row;
  }
  main.append(el('span', 'file-name', r.name), line);
  line.append(el('s', '', fmtBytes(r.item.size)), ' → ', el('strong', '', fmtBytes(r.size)));
  if (r.resized) line.append(' · resized to ' + r.resized);
  if (r.noWhite) line.append(' · no white found');

  const pct = savedPct(r.item.size, r.size);
  const chip = el('span', 'pct-chip', pct > 0 ? '−' + pct + '%' : pct < 0 ? '+' + -pct + '%' : '0%');
  chip.classList.toggle('is-note', pct <= 0);

  const link = el('a', 'btn-secondary btn-download');
  link.href = trackUrl(r.blob);
  link.download = r.name;
  link.setAttribute('aria-label', 'Download ' + r.name);
  link.innerHTML = ICON_DOWNLOAD;
  link.append(el('span', 'btn-label', 'Download'));
  link.addEventListener('click', () => trackEvent('converted-downloaded', 'Converted ' + mode.to + ' downloaded'));

  row.append(el('div', 'file-badge', mode.to), main, chip, link);
  return row;
}

function showResults(results, opts) {
  const mode = MODES[opts.mode];
  const done = results.filter((r) => !r.error);
  uniqueNames(done, mode.ext);
  state.results = done;

  els.resultList.textContent = '';
  const frag = document.createDocumentFragment();
  for (const r of results) frag.append(buildResultRow(r, mode));
  els.resultList.append(frag);

  const before = done.reduce((sum, r) => sum + r.item.size, 0);
  const after = done.reduce((sum, r) => sum + r.size, 0);
  const pct = savedPct(before, after);
  els.donePill.textContent = done.length + ' of ' + results.length + ' done';
  els.doneTitle.textContent = 'Your ' + mode.to + 's are ready';
  const settings = [mode.to];
  if (mode.type !== PNG) settings.push(opts.quality + '%');
  if (opts.mode === 'toJpg') settings.push(opts.bg.toUpperCase());
  if (mode.cutout && opts.cutout) settings.push('white removed (tolerance ' + opts.tolerance + '%)');
  els.doneSettings.textContent = settings.join(' · ');
  const grew = opts.mode !== 'toJpg' && after > before;
  els.sumPct.textContent = grew ? '+' + -pct + '%' : Math.max(pct, 0) + '%';
  if (!done.length) {
    els.sumSub.textContent = 'None of these images could be converted.';
  } else if (before > after) {
    els.sumSub.textContent = 'smaller overall — you saved ' + fmtBytes(before - after);
  } else if (mode.type === PNG) {
    els.sumSub.textContent = 'in file size — normal for PNG, which keeps every pixel without compression loss.';
  } else if (grew) {
    els.sumSub.textContent = 'in file size — lower the quality for smaller files.';
  } else {
    els.sumSub.textContent = 'smaller — lower the quality for smaller files.';
  }
  els.sumBefore.textContent = done.length ? fmtBytes(before) : '—';
  els.sumAfter.textContent = done.length ? fmtBytes(after) : '—';
  els.zipBtn.disabled = !done.length;
  els.zipLabel.textContent = 'Download all (.zip)' + (done.length ? ' · ' + fmtBytes(after) : '');

  els.queueView.hidden = true;
  els.doneView.hidden = false;
  window.scrollTo(0, 0);
}

async function downloadAll() {
  if (!state.results.length || els.zipBtn.disabled) return;
  if (!state.zipUrl) {
    const label = els.zipLabel.textContent;
    els.zipBtn.disabled = true;
    els.zipLabel.textContent = 'Preparing .zip…';
    try {
      const files = state.results.map((r) => ({ name: r.name, lastModified: new Date(), input: r.blob }));
      const blob = await downloadZip(files).blob();
      if (els.doneView.hidden) return;
      state.zipUrl = trackUrl(blob);
    } finally {
      els.zipBtn.disabled = false;
      els.zipLabel.textContent = label;
    }
  }
  const link = document.createElement('a');
  link.download = 'watermarkin-converted.zip';
  link.href = state.zipUrl;
  document.body.appendChild(link);
  link.click();
  link.remove();
  trackEvent('converted-zip-downloaded', 'Converted zip downloaded');
}

function startOver() {
  revokeUrls();
  state.results = [];
  els.resultList.textContent = '';
  clearQueue();
  els.doneView.hidden = true;
  els.queueView.hidden = false;
  window.scrollTo(0, 0);
}

// --- Events ---
els.dropzone.addEventListener('click', () => els.fileInput.click());
els.fileInput.addEventListener('change', (e) => {
  addFiles(e.target.files);
  e.target.value = '';
});

const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
document.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  els.dropzone.classList.add('is-drag');
});
document.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) els.dropzone.classList.remove('is-drag');
});
document.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  els.dropzone.classList.remove('is-drag');
  if (!els.queueView.hidden) addFiles(e.dataTransfer.files);
});

els.clearBtn.addEventListener('click', () => { if (!state.busy) clearQueue(); });
els.showMoreBtn.addEventListener('click', () => {
  state.expanded = !state.expanded;
  refresh();
});

els.swatches.addEventListener('click', (e) => {
  const sw = e.target.closest('.swatch');
  if (!sw || state.busy) return;
  state.bg = sw.dataset.color;
  els.colorInput.value = state.bg;
  refresh();
});
els.colorInput.addEventListener('input', (e) => {
  if (state.busy) return;
  state.bg = e.target.value;
  refresh();
});
els.modeSwitch.addEventListener('click', (e) => {
  const btn = e.target.closest('.seg');
  if (!btn) return;
  setMode(btn.dataset.mode === 'heicToJpg' ? state.heicMode : btn.dataset.mode);
});
els.formatSwitch.addEventListener('click', (e) => {
  const btn = e.target.closest('.seg');
  if (btn) setMode(btn.dataset.mode);
});
els.cutoutSwitch.addEventListener('click', (e) => {
  const btn = e.target.closest('.seg');
  if (!btn || state.busy) return;
  state.cutout = btn.dataset.value === 'remove';
  refresh();
});
els.areaSwitch.addEventListener('click', (e) => {
  const btn = e.target.closest('.seg');
  if (!btn || state.busy) return;
  state.everywhere = btn.dataset.value === 'all';
  refresh();
});
els.tolerance.addEventListener('input', (e) => {
  if (state.busy) return;
  state.tolerance = +e.target.value;
  refresh();
});
els.quality.addEventListener('input', (e) => {
  if (state.busy) return;
  state.quality = +e.target.value;
  refresh();
});

els.convertBtn.addEventListener('click', convertAll);
els.cancelBtn.addEventListener('click', () => {
  state.cancelled = true;
  els.convertBtn.textContent = 'Cancelling…';
});
els.zipBtn.addEventListener('click', downloadAll);
els.moreBtn.addEventListener('click', startOver);

// Converted files live only in this tab: drop them when the user leaves.
window.addEventListener('pagehide', revokeUrls);
window.addEventListener('pageshow', (e) => {
  if (e.persisted && !els.doneView.hidden) startOver();
});

refresh();

// Some browsers (notably Safari) can open WEBP images but not save them.
canEncode(WEBP).then((ok) => {
  if (ok) return;
  els.modeSwitch.querySelector('[data-mode="toWebp"]').disabled = true;
  els.webpHint.hidden = false;
  if (state.mode === 'toWebp') setMode('toJpg');
});
