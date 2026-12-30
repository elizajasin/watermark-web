// PDF editor — shows pages with pdf.js, keeps the edits as items on top of them, and
// writes them into the file with pdf-lib. No data ever leaves the browser.
const $ = (id) => document.getElementById(id);
const els = {
  dropzone: $('dropzone'),
  notice: $('notice'),
  docCard: $('docCard'),
  fileName: $('fileName'),
  fileDims: $('fileDims'),
  undoBtn: $('undoBtn'),
  redoBtn: $('redoBtn'),
  zoomOutBtn: $('zoomOutBtn'),
  zoomInBtn: $('zoomInBtn'),
  replaceBtn: $('replaceBtn'),
  frame: $('frame'),
  stage: $('stage'),
  canvas: $('pageCanvas'),
  items: $('items'),
  thumbs: $('thumbs'),
  fileInput: $('fileInput'),
  addInput: $('addInput'),
  imageInput: $('imageInput'),
  settings: $('settings'),
  tools: $('tools'),
  toolHint: $('toolHint'),
  fontSeg: $('fontSeg'),
  styleSeg: $('styleSeg'),
  size: $('size'),
  sizeVal: $('sizeVal'),
  stroke: $('stroke'),
  strokeVal: $('strokeVal'),
  swatches: $('swatches'),
  colorInput: $('colorInput'),
  deleteItemBtn: $('deleteItemBtn'),
  pageVal: $('pageVal'),
  pageActions: $('pageActions'),
  addBtn: $('addBtn'),
  saveBtn: $('saveBtn'),
};

const LINE_HEIGHT = 1.2;
const FAMILIES = {
  sans: 'Arial, Helvetica, "Liberation Sans", sans-serif',
  serif: '"Times New Roman", Times, "Liberation Serif", serif',
  mono: '"Courier New", Courier, "Liberation Mono", monospace',
};
const HINTS = {
  select: 'Click something you added to move, resize, or change it.',
  edit: 'Click a line of text on the page to change it. The font may look slightly different. Scanned pages have no text to edit.',
  text: 'Click on the page where the text should go.',
  draw: 'Draw or sign on the page with your mouse or finger.',
  highlight: 'Drag over the part you want to highlight.',
  cover: 'Drag over the part you want to cover.',
};
const COVER_WARNING = 'This only hides what is under it: text below a cover can still be copied from the PDF. Don’t use it for secrets.';
const TOOL_ITEM = { text: 'text', draw: 'ink', highlight: 'highlight', cover: 'cover' };
const ZOOMS = [1, 1.5, 2, 3];
const MAX_CANVAS_PIXELS = 16000000;
const MAX_IMAGE_SIDE = 3000;
const THUMB_WIDTH = 84;
const HISTORY_LIMIT = 100;

const state = {
  sources: new Map(), // id -> { bytes, pdf }
  assets: new Map(), // id -> { url, bytes, type, width, height }
  // Pages: { id, source, index, w, h, rotate, matrix, turn, items }. An item is placed by its
  // center, in points from the top left of the page as it was before the user turned it.
  pages: [],
  current: 0,
  name: '',
  tool: 'select',
  selected: null, // item id
  editing: null, // { item, original, cover } while text is being typed
  zoom: 0,
  scale: 1, // screen pixels per point
  styles: {
    text: { color: '#000000', font: 'sans', bold: false, italic: false, size: 16 },
    ink: { color: '#2E5BFF', stroke: 2 },
    highlight: { color: '#FFD400' },
    cover: { color: '#FFFFFF' },
  },
  history: [],
  step: 0,
  savedStep: 0,
  loadId: 0,
  busy: false,
};

let nextId = 1;
const newId = () => nextId++;
const page = () => state.pages[state.current];
const selectedItem = () => page()?.items.find((item) => item.id === state.selected);

function trackEvent(path, title) {
  if (window.goatcounter && window.goatcounter.count) {
    window.goatcounter.count({ path, title, event: true });
  }
}
function showNotice(text) {
  els.notice.textContent = text || '';
  els.notice.hidden = !text;
}
function fmtBytes(bytes) {
  const mb = bytes / 1048576;
  return mb >= 1 ? mb.toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB';
}

// --- Libraries (loaded once a PDF is opened) ---
let libs = null;
function loadLibs() {
  libs ||= Promise.all([import('./vendor/pdfjs/pdf.js'), import('./pdf-export.js')]).then(
    ([pdfjs, exporter]) => {
      pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/pdf.worker.js', import.meta.url).href;
      return { pdfjs, ...exporter };
    },
    (err) => {
      libs = null;
      throw err;
    },
  );
  return libs;
}
const pdfjsFolder = (name) => new URL('./vendor/pdfjs/', import.meta.url).href + name + '/';

// --- History ---
const snapshot = () => state.pages.map((p) => ({ ...p, items: p.items.map((item) => ({ ...item })) }));
function commit() {
  state.history.length = state.step + 1;
  state.history.push(snapshot());
  if (state.history.length > HISTORY_LIMIT) {
    state.history.shift();
    state.savedStep--;
  }
  state.step = state.history.length - 1;
}
function travel(delta) {
  finishEditing();
  const target = state.history[state.step + delta];
  if (!target || state.busy) return;
  state.step += delta;
  state.pages = target.map((p) => ({ ...p, items: p.items.map((item) => ({ ...item })) }));
  state.current = Math.min(state.current, state.pages.length - 1);
  state.selected = null;
  refreshAll();
}

// --- Geometry ---
function rotateVector(x, y, deg) {
  const rad = (deg * Math.PI) / 180;
  return [x * Math.cos(rad) - y * Math.sin(rad), x * Math.sin(rad) + y * Math.cos(rad)];
}
const viewSize = (p) => (p.turn % 180 ? [p.h, p.w] : [p.w, p.h]);
// Between the page as it was opened and the page as the user turned it.
function toView(p, x, y) {
  const [vw, vh] = viewSize(p);
  const [dx, dy] = rotateVector(x - p.w / 2, y - p.h / 2, p.turn);
  return [dx + vw / 2, dy + vh / 2];
}
function fromView(p, x, y) {
  const [vw, vh] = viewSize(p);
  const [dx, dy] = rotateVector(x - vw / 2, y - vh / 2, -p.turn);
  return [dx + p.w / 2, dy + p.h / 2];
}
function eventPoint(e) {
  const rect = els.stage.getBoundingClientRect();
  return [(e.clientX - rect.left) / state.scale, (e.clientY - rect.top) / state.scale];
}
// Resizes an item while its top left corner stays where it is.
function resizeItem(item, w, h) {
  const [dx, dy] = rotateVector((w - item.w) / 2, (h - item.h) / 2, item.rot);
  item.cx += dx;
  item.cy += dy;
  item.w = w;
  item.h = h;
}
// A new item is upright for the user, whichever way the page was turned.
function makeItem(type, x, y, w, h, props) {
  const p = page();
  const [cx, cy] = fromView(p, x + w / 2, y + h / 2);
  return { id: newId(), type, cx, cy, w, h, rot: -p.turn, ...props };
}

// --- Text ---
const measureCtx = document.createElement('canvas').getContext('2d');
const cssFont = (item, px) =>
  (item.italic ? 'italic ' : '') + (item.bold ? 'bold ' : '') + px + 'px ' + FAMILIES[item.font];
function setFont(ctx, item, px) {
  ctx.font = cssFont(item, px);
  ctx.fontKerning = 'none'; // the PDF is written without kerning
}
// Where the baseline sits in a line, as a share of the font size.
function baseline(item) {
  setFont(measureCtx, item, 100);
  const m = measureCtx.measureText('x');
  const ascent = m.fontBoundingBoxAscent / 100;
  const descent = m.fontBoundingBoxDescent / 100;
  return (LINE_HEIGHT - ascent - descent) / 2 + ascent;
}
function fitText(item) {
  setFont(measureCtx, item, 100);
  const lines = item.text.replace(/\t/g, '    ').split('\n');
  const width = Math.max(...lines.map((line) => measureCtx.measureText(line).width), 20);
  resizeItem(item, (width * item.size) / 100, lines.length * LINE_HEIGHT * item.size);
}
// Text as a PNG, for letters that the built-in PDF fonts don't have.
async function rasterize(item) {
  const scale = Math.min(4, 4000 / Math.max(item.w, item.h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(item.w * scale);
  canvas.height = Math.ceil(item.h * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(canvas.width / item.w, canvas.height / item.h);
  setFont(ctx, item, item.size);
  ctx.fillStyle = item.color;
  const lines = item.text.replace(/\t/g, '    ').split('\n');
  lines.forEach((line, i) => ctx.fillText(line, 0, (i * LINE_HEIGHT + baseline(item)) * item.size));
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

// --- Ink ---
// Points are stored as shares of the item's box, so a drawing can be resized.
function inkPath(item, scale = 1) {
  const pts = item.points.map(([x, y]) => [x * item.w * scale, y * item.h * scale]);
  const f = (n) => n.toFixed(2);
  let d = 'M' + f(pts[0][0]) + ' ' + f(pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) {
    const [x, y] = pts[i];
    d += ' Q' + f(x) + ' ' + f(y) + ' ' + f((x + pts[i + 1][0]) / 2) + ' ' + f((y + pts[i + 1][1]) / 2);
  }
  const [lx, ly] = pts[pts.length - 1];
  return d + ' L' + f(lx + (pts.length === 1 ? 0.01 : 0)) + ' ' + f(ly);
}
function inkItem(points, style) {
  const xs = points.map((pt) => pt[0]);
  const ys = points.map((pt) => pt[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const w = Math.max(Math.max(...xs) - x, 1);
  const h = Math.max(Math.max(...ys) - y, 1);
  return makeItem('ink', x, y, w, h, { ...style, points: points.map(([px, py]) => [(px - x) / w, (py - y) / h]) });
}

// --- Page rendering ---
async function renderPage(p, canvas, scale) {
  const [vw, vh] = viewSize(p);
  canvas.width = Math.max(1, Math.round(vw * scale));
  canvas.height = Math.max(1, Math.round(vh * scale));
  if (p.source === null) {
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return null;
  }
  const proxy = await state.sources.get(p.source).pdf.getPage(p.index + 1);
  return proxy.render({
    canvas,
    viewport: proxy.getViewport({ scale, rotation: (p.rotate + p.turn) % 360 }),
  });
}

let stageJob = 0;
let stageTask = null;
async function renderStage() {
  const p = page();
  if (!p) return;
  const job = ++stageJob;
  if (stageTask) stageTask.cancel();
  const [vw, vh] = viewSize(p);
  const room = els.frame.clientWidth - 36;
  const fit = Math.min(room / vw, Math.max(window.innerHeight * 0.75, 420) / vh);
  state.scale = Math.max(fit, 0.05) * ZOOMS[state.zoom];
  els.stage.style.width = vw * state.scale + 'px';
  els.stage.style.height = vh * state.scale + 'px';
  renderItems();

  const ratio = Math.min(
    state.scale * (window.devicePixelRatio || 1),
    Math.sqrt(MAX_CANVAS_PIXELS / (vw * vh)),
  );
  // Drawn off screen first, so the old page stays until the new one is ready.
  const canvas = document.createElement('canvas');
  try {
    const task = await renderPage(p, canvas, ratio);
    if (job !== stageJob) {
      if (task) {
        task.promise.catch(() => {}); // cancelling rejects it
        task.cancel();
      }
      return;
    }
    stageTask = task;
    if (task) await task.promise;
    if (job !== stageJob) return;
    els.canvas.width = canvas.width;
    els.canvas.height = canvas.height;
    els.canvas.getContext('2d').drawImage(canvas, 0, 0);
    if (state.tool === 'edit') showTextLines();
  } catch (err) {
    if (job !== stageJob || err?.name === 'RenderingCancelledException') return;
    console.error(err);
    showNotice("Couldn't show this page.");
  }
}

// --- Items on the page ---
function placeElement(el, item) {
  const p = page();
  const s = state.scale;
  const [x, y] = toView(p, item.cx, item.cy);
  el.style.width = item.w * s + 'px';
  el.style.height = item.h * s + 'px';
  el.style.transform =
    `translate(${(x - item.w / 2) * s}px, ${(y - item.h / 2) * s}px) rotate(${item.rot + p.turn}deg)`;
  if (item.type === 'text') {
    const area = el.firstChild;
    area.style.font = cssFont(item, item.size * s);
    area.style.lineHeight = LINE_HEIGHT * item.size * s + 'px';
    area.style.color = item.color;
  } else if (item.type === 'ink') {
    const path = el.querySelector('path');
    path.setAttribute('d', inkPath(item, s));
    path.setAttribute('stroke', item.color);
    path.setAttribute('stroke-width', item.stroke * s);
  } else if (item.type !== 'image') {
    el.style.background = item.color;
  }
}

function itemElement(item) {
  const el = document.createElement('div');
  el.className = 'pdf-item is-' + item.type;
  el.dataset.id = item.id;
  if (item.type === 'text') {
    const area = document.createElement('textarea');
    area.value = item.text;
    area.readOnly = true;
    area.tabIndex = -1;
    area.rows = 1;
    area.wrap = 'off';
    area.spellcheck = false;
    area.setAttribute('aria-label', 'Text on the page');
    el.append(area);
  } else if (item.type === 'image') {
    const img = document.createElement('img');
    img.src = state.assets.get(item.asset).url;
    img.alt = '';
    img.draggable = false;
    el.append(img);
  } else if (item.type === 'ink') {
    el.innerHTML =
      '<svg aria-hidden="true"><path fill="none" stroke-linecap="round" stroke-linejoin="round"></path></svg>';
  }
  if (item.id === state.selected) {
    el.classList.add('is-selected');
    const handle = document.createElement('span');
    handle.className = 'pdf-handle';
    el.append(handle);
  }
  placeElement(el, item);
  return el;
}

const elementOf = (item) => els.items.querySelector(`[data-id="${item.id}"]`);
function renderItems() {
  els.stage.dataset.tool = state.tool;
  els.items.replaceChildren(...page().items.map(itemElement));
}

function select(item) {
  state.selected = item ? item.id : null;
  renderItems();
  refreshPanel();
}

function deleteSelected() {
  const item = selectedItem();
  if (!item || state.busy) return;
  page().items = page().items.filter((it) => it !== item);
  state.selected = null;
  commit();
  renderItems();
  refresh();
}

// --- Typing ---
function startEditing(item, { cover = null, isNew = false } = {}) {
  finishEditing();
  state.editing = { item, cover, isNew, original: item.text };
  select(item);
  const area = elementOf(item).firstChild;
  area.parentNode.classList.add('is-editing');
  area.readOnly = false;
  area.focus();
  if (cover) area.select();
  else area.setSelectionRange(area.value.length, area.value.length);
  area.addEventListener('input', () => {
    item.text = area.value;
    fitText(item);
    placeElement(area.parentNode, item);
  });
  area.addEventListener('blur', () => {
    if (state.editing?.item === item) finishEditing();
  });
}

function finishEditing() {
  const { editing } = state;
  if (!editing) return;
  state.editing = null;
  const { item, cover, isNew, original } = editing;
  const owner = state.pages.find((p) => p.items.includes(item));
  const empty = !item.text.trim();
  const unchanged = item.text === original;
  if (owner) {
    // An original line that wasn't changed goes back to how it was in the PDF.
    if (empty || (cover && unchanged)) owner.items = owner.items.filter((it) => it !== item);
    if (cover && unchanged) owner.items = owner.items.filter((it) => it !== cover);
    if (empty || (cover && unchanged)) state.selected = null;
    if (!unchanged || (isNew && !empty)) commit();
  }
  renderItems();
  if (state.tool === 'edit') showTextLines();
  refresh();
}

// --- Editing the text that is already in the PDF ---
async function findLines(p) {
  const { pdfjs } = await loadLibs();
  const proxy = await state.sources.get(p.source).pdf.getPage(p.index + 1);
  const { items, styles } = await proxy.getTextContent();
  const lines = [];
  let line = null;
  for (const it of items) {
    if (!it.str) {
      if (it.hasEOL) line = null;
      continue;
    }
    const m = pdfjs.Util.transform(p.matrix, it.transform);
    const size = Math.hypot(m[2], m[3]);
    const angle = (Math.atan2(m[1], m[0]) * 180) / Math.PI;
    const width = it.width * (p.unit || 1);
    if (size < 1 || styles[it.fontName]?.vertical) continue;
    if (line && Math.abs(line.angle - angle) < 0.5 && Math.abs(line.size - size) < size * 0.15) {
      const [along, across] = rotateVector(m[4] - line.x, m[5] - line.y, -angle);
      const gap = along - line.width;
      if (Math.abs(across) < size * 0.2 && gap > -size * 0.3 && gap < size) {
        if (gap > size * 0.15 && !line.text.endsWith(' ') && !it.str.startsWith(' ')) line.text += ' ';
        line.text += it.str;
        line.width = along + width;
        if (it.hasEOL) line = null;
        continue;
      }
    }
    line = null;
    if (!it.str.trim()) continue;
    let font = {};
    try {
      font = proxy.commonObjs.get(it.fontName) || {};
    } catch {
      // The font isn't loaded; the generic family still tells enough.
    }
    const fontName = font.name || '';
    const family = styles[it.fontName]?.fontFamily || '';
    line = {
      key: p.source + ':' + p.index + ':' + lines.length,
      text: it.str,
      x: m[4],
      y: m[5],
      size,
      angle,
      width,
      font: /mono|courier/i.test(family + fontName)
        ? 'mono'
        : /(^|[^-])serif|times|georgia|garamond|roman/i.test(family.replace('sans-serif', '') + ' ' + fontName)
          ? 'serif'
          : 'sans',
      bold: !!(font.bold || font.black) || /bold|black|heavy/i.test(fontName),
      italic: !!font.italic || /italic|oblique/i.test(fontName),
    };
    lines.push(line);
    if (it.hasEOL) line = null;
  }
  return lines.map((l) => ({ ...l, text: l.text.trimEnd() }));
}

// The box around a line, from a bit above the capitals to below the descenders.
function lineBox(line) {
  const top = -0.95 * line.size;
  const h = 1.23 * line.size;
  const [dx, dy] = rotateVector(line.width / 2, top + h / 2, line.angle);
  return { cx: line.x + dx, cy: line.y + dy, w: line.width, h, rot: line.angle };
}

let linesJob = 0;
async function showTextLines() {
  const p = page();
  const job = ++linesJob;
  for (const el of els.items.querySelectorAll('.pdf-line')) el.remove();
  if (!p || p.source === null) return;
  let lines;
  try {
    lines = await findLines(p);
  } catch (err) {
    console.error(err);
    return;
  }
  if (job !== linesJob || state.tool !== 'edit' || state.editing || page() !== p) return;
  const done = new Set(p.items.map((item) => item.line).filter(Boolean));
  for (const line of lines) {
    if (done.has(line.key)) continue;
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'pdf-line';
    el.setAttribute('aria-label', 'Edit: ' + line.text);
    placeElement(el, { ...lineBox(line), color: '' });
    el.addEventListener('click', () => editLine(p, line));
    els.items.prepend(el);
  }
}

// Looks at the drawn page to find the background and the text color of a line.
function sampleColors(p, box) {
  const ratio = els.canvas.width / viewSize(p)[0];
  const data = els.canvas.getContext('2d').getImageData(0, 0, els.canvas.width, els.canvas.height);
  const counts = new Map();
  const cols = Math.min(400, Math.ceil(box.w * ratio));
  const rows = Math.min(60, Math.ceil(box.h * ratio));
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const [dx, dy] = rotateVector(((c + 0.5) / cols - 0.5) * box.w, ((r + 0.5) / rows - 0.5) * box.h, box.rot);
      const [vx, vy] = toView(p, box.cx + dx, box.cy + dy);
      const x = Math.floor(vx * ratio);
      const y = Math.floor(vy * ratio);
      if (x < 0 || y < 0 || x >= data.width || y >= data.height) continue;
      const i = (y * data.width + x) * 4;
      const rgb = (data.data[i] << 16) | (data.data[i + 1] << 8) | data.data[i + 2];
      counts.set(rgb, (counts.get(rgb) || 0) + 1);
    }
  }
  const hex = (n) => '#' + n.toString(16).padStart(6, '0').toUpperCase();
  const far = (a, b) =>
    Math.abs((a >> 16) - (b >> 16)) + Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)) + Math.abs((a & 255) - (b & 255));
  const sorted = [...counts].sort((a, b) => b[1] - a[1]);
  if (!sorted.length) return { background: '#FFFFFF', text: '#000000' };
  const background = sorted[0][0];
  // Letters have soft edges; their real color is far from the background and still common.
  let text = null;
  let best = 0;
  for (const [rgb, count] of sorted) {
    const score = far(rgb, background) * Math.sqrt(count);
    if (score > best) [text, best] = [rgb, score];
  }
  return { background: hex(background), text: text === null ? '#000000' : hex(text) };
}

function editLine(p, line) {
  if (page() !== p || state.busy) return;
  const box = lineBox(line);
  const colors = sampleColors(p, box);
  const cover = { id: newId(), type: 'cover', ...box, color: colors.background, line: line.key };
  const item = {
    id: newId(),
    type: 'text',
    text: line.text,
    color: colors.text,
    font: line.font,
    bold: line.bold,
    italic: line.italic,
    size: Math.round(line.size * 10) / 10,
    rot: line.angle,
    w: 0,
    h: 0,
  };
  const [dx, dy] = rotateVector(0, -baseline(item) * item.size, line.angle);
  item.cx = line.x + dx;
  item.cy = line.y + dy;
  fitText(item);
  p.items.push(cover, item);
  startEditing(item, { cover });
}

// --- Images ---
async function addImage(file) {
  if (!file || !page() || state.busy) return;
  const target = page();
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    showNotice("Couldn't open that image. Please choose a PNG, JPG or WEBP.");
    return;
  }
  // Redrawn so that every format works and rotated phone photos come out upright.
  const shrink = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * shrink));
  canvas.height = Math.max(1, Math.round(bitmap.height * shrink));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const type = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.92));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (page() !== target || state.busy) return;
  const asset = newId();
  state.assets.set(asset, { url: URL.createObjectURL(blob), bytes, type });
  const [vw, vh] = viewSize(target);
  const fit = Math.min((vw * 0.4) / canvas.width, (vh * 0.4) / canvas.height);
  const w = canvas.width * fit;
  const h = canvas.height * fit;
  const item = makeItem('image', (vw - w) / 2, (vh - h) / 2, w, h, { asset });
  target.items.push(item);
  commit();
  showNotice('');
  setTool('select');
  select(item);
  refresh();
}

// --- Pointer ---
function trackPointer(e, onMove, onEnd) {
  const { pointerId } = e;
  const move = (ev) => ev.pointerId === pointerId && onMove(ev);
  const end = (ev) => {
    if (ev.pointerId !== pointerId) return;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
    onEnd(ev);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
}

function dragItem(e, item) {
  const p = page();
  const start = eventPoint(e);
  const from = { ...item };
  const wasSelected = state.selected === item.id;
  if (!wasSelected) select(item);
  let moved = false;
  trackPointer(
    e,
    (ev) => {
      const [x, y] = eventPoint(ev);
      if (!moved && Math.hypot(x - start[0], y - start[1]) * state.scale < 4) return;
      moved = true;
      const [dx, dy] = rotateVector(x - start[0], y - start[1], -p.turn);
      // The center stays on the page, so an item can't get lost.
      item.cx = Math.min(Math.max(from.cx + dx, 0), p.w);
      item.cy = Math.min(Math.max(from.cy + dy, 0), p.h);
      const el = elementOf(item);
      if (el) placeElement(el, item);
    },
    () => {
      if (moved) {
        commit();
        refresh();
      } else if (wasSelected && item.type === 'text' && page() === p) {
        startEditing(item);
      }
    },
  );
}

function dragHandle(e, item) {
  const p = page();
  const start = eventPoint(e);
  const from = { ...item };
  let moved = false;
  trackPointer(
    e,
    (ev) => {
      const [x, y] = eventPoint(ev);
      const [dx, dy] = rotateVector(x - start[0], y - start[1], -(item.rot + p.turn));
      moved = true;
      if (item.type === 'text' || item.type === 'image') {
        const grow = Math.max((from.w + dx) / from.w, (from.h + dy) / from.h, 0.05);
        if (item.type === 'text') {
          item.size = Math.round(Math.min(Math.max(from.size * grow, 4), 300) * 10) / 10;
          fitText(item);
        } else {
          resizeItem(item, from.w * grow, from.h * grow);
        }
      } else {
        resizeItem(item, Math.max(from.w + dx, 3), Math.max(from.h + dy, 3));
      }
      const el = elementOf(item);
      if (el) placeElement(el, item);
      refreshPanel();
    },
    () => {
      if (moved) commit();
      refresh();
    },
  );
}

function drawInk(e) {
  const p = page();
  const style = { ...state.styles.ink };
  const points = [eventPoint(e)];
  let el = null;
  const preview = () => {
    const item = inkItem(points, style);
    const next = itemElement(item);
    if (el) el.replaceWith(next);
    else els.items.append(next);
    el = next;
    return item;
  };
  preview();
  trackPointer(
    e,
    (ev) => {
      const [x, y] = eventPoint(ev);
      const [px, py] = points[points.length - 1];
      if (Math.hypot(x - px, y - py) * state.scale < 2) return;
      points.push([x, y]);
      preview();
    },
    (ev) => {
      if (page() !== p) return;
      const item = preview();
      if (ev.type === 'pointercancel') {
        el.remove();
        return;
      }
      p.items.push(item);
      commit();
      renderItems();
      refresh();
    },
  );
}

function drawBox(e, type) {
  const p = page();
  const style = { ...state.styles[type] };
  const [sx, sy] = eventPoint(e);
  const [vw, vh] = viewSize(p);
  let item = null;
  let el = null;
  trackPointer(
    e,
    (ev) => {
      const [ex, ey] = eventPoint(ev);
      const x = Math.min(Math.max(ex, 0), vw);
      const y = Math.min(Math.max(ey, 0), vh);
      item = makeItem(type, Math.min(sx, x), Math.min(sy, y), Math.abs(x - sx), Math.abs(y - sy), style);
      const next = itemElement(item);
      if (el) el.replaceWith(next);
      else els.items.append(next);
      el = next;
    },
    (ev) => {
      if (el) el.remove();
      if (page() !== p || !item || item.w < 3 || item.h < 3 || ev.type === 'pointercancel') return;
      p.items.push(item);
      commit();
      select(item);
      refresh();
    },
  );
}

els.stage.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !e.isPrimary || state.busy) return;
  const el = e.target.closest('.pdf-item');
  if (el?.classList.contains('is-editing') && !e.target.closest('.pdf-handle')) return;
  if (e.target.closest('.pdf-line')) return;
  const wasEditing = !!state.editing;
  const id = el && +el.dataset.id;
  const onHandle = !!e.target.closest('.pdf-handle');
  finishEditing();
  const item = id && page().items.find((it) => it.id === id);
  e.preventDefault();
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();

  if (item && onHandle) dragHandle(e, item);
  else if (state.tool === 'draw') drawInk(e);
  else if (state.tool === 'highlight' || state.tool === 'cover') drawBox(e, state.tool);
  else if (item) dragItem(e, item);
  else if (state.tool === 'text' && !wasEditing) {
    const [x, y] = eventPoint(e);
    const style = state.styles.text;
    const text = makeItem('text', x, y - (style.size * LINE_HEIGHT) / 2, 0, style.size * LINE_HEIGHT, {
      ...style,
      text: '',
    });
    fitText(text);
    page().items.push(text);
    startEditing(text, { isNew: true });
  } else if (state.selected) select(null);
});

// --- Panel ---
function setTool(tool) {
  finishEditing();
  state.tool = tool;
  if (tool !== 'select') state.selected = null;
  if (page()) {
    renderItems();
    if (tool === 'edit') showTextLines();
  }
  refreshPanel();
}

const styleTarget = () => {
  const item = selectedItem();
  if (item) return { type: item.type, style: item };
  const type = TOOL_ITEM[state.tool];
  return type ? { type, style: state.styles[type] } : { type: null, style: null };
};

// Changes the selected item, and what the next new item of its kind looks like.
function changeStyle(changes, done = true) {
  const { type } = styleTarget();
  if (!type || state.busy) return;
  const item = selectedItem();
  // Restyling a line of the PDF itself shouldn't change what new text looks like.
  if (state.styles[type] && !(item && state.editing?.cover)) Object.assign(state.styles[type], changes);
  if (item) {
    Object.assign(item, changes);
    if (item.type === 'text') fitText(item);
    const el = elementOf(item);
    if (el) placeElement(el, item);
    if (done && !state.editing) commit();
  }
  refresh();
}

function refreshPanel() {
  const { type, style } = styleTarget();
  for (const b of els.tools.querySelectorAll('.tool')) {
    const active = b.dataset.tool === state.tool;
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-pressed', active);
  }
  els.toolHint.textContent =
    type === 'cover' ? (selectedItem() ? '' : HINTS.cover + ' ') + COVER_WARNING : HINTS[state.tool];
  for (const field of els.settings.querySelectorAll('[data-for]')) {
    field.hidden = !type || !field.dataset.for.split(' ').includes(type);
  }
  els.deleteItemBtn.hidden = !selectedItem();
  if (!style) return;
  if (type === 'text') {
    for (const b of els.fontSeg.querySelectorAll('.seg')) {
      b.classList.toggle('is-active', b.dataset.font === style.font);
      b.setAttribute('aria-pressed', b.dataset.font === style.font);
    }
    for (const b of els.styleSeg.querySelectorAll('.seg')) {
      b.classList.toggle('is-active', style[b.dataset.style]);
      b.setAttribute('aria-pressed', style[b.dataset.style]);
    }
    els.size.value = style.size;
    els.sizeVal.textContent = style.size + ' pt';
  }
  if (type === 'ink') {
    els.stroke.value = style.stroke;
    els.strokeVal.textContent = style.stroke + ' pt';
  }
  if (style.color) {
    els.colorInput.value = style.color;
    for (const b of els.swatches.querySelectorAll('.swatch')) {
      b.classList.toggle('is-selected', b.dataset.color === style.color.toUpperCase());
    }
  }
}

// --- Thumbnails ---
const thumbCache = new Map();
const thumbWatcher = new IntersectionObserver(
  (entries) => {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting) continue;
      thumbWatcher.unobserve(target);
      const p = target.pageInfo;
      const scale = (THUMB_WIDTH * Math.min(window.devicePixelRatio || 1, 2)) / viewSize(p)[0];
      renderPage(p, target, scale)
        .then((task) => task && task.promise)
        .catch((err) => console.error(err));
    }
  },
  { root: els.thumbs, rootMargin: '200px' },
);

function renderThumbs() {
  const focused = els.thumbs.contains(document.activeElement);
  const inUse = new Set();
  const buttons = state.pages.map((p, i) => {
    const key = p.id + ':' + p.turn;
    inUse.add(key);
    let canvas = thumbCache.get(key);
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.pageInfo = p;
      const [vw, vh] = viewSize(p);
      canvas.style.aspectRatio = vw + ' / ' + vh;
      thumbCache.set(key, canvas);
      thumbWatcher.observe(canvas);
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pdf-thumb';
    b.dataset.index = i;
    b.classList.toggle('is-active', i === state.current);
    b.classList.toggle('is-edited', p.items.length > 0);
    b.setAttribute('aria-label', 'Page ' + (i + 1) + (p.items.length ? ', edited' : ''));
    if (i === state.current) b.setAttribute('aria-current', 'page');
    const label = document.createElement('span');
    label.textContent = i + 1;
    b.append(canvas, label);
    return b;
  });
  for (const [key, canvas] of thumbCache) {
    if (inUse.has(key)) continue;
    thumbWatcher.unobserve(canvas);
    thumbCache.delete(key);
  }
  const { scrollLeft } = els.thumbs;
  els.thumbs.replaceChildren(...buttons);
  els.thumbs.scrollLeft = scrollLeft;
  const active = buttons[state.current];
  if (!active) return;
  if (focused) active.focus({ preventScroll: true });
  const left = active.offsetLeft - els.thumbs.offsetLeft;
  if (left < scrollLeft || left + active.offsetWidth > scrollLeft + els.thumbs.clientWidth) {
    els.thumbs.scrollLeft = left - (els.thumbs.clientWidth - active.offsetWidth) / 2;
  }
}

function refresh() {
  const total = state.pages.length;
  const has = total > 0;
  els.dropzone.hidden = has;
  els.docCard.hidden = !has;
  els.settings.inert = !has || state.busy;
  els.docCard.inert = state.busy;
  els.fileName.textContent = state.name;
  els.fileDims.textContent = total + (total === 1 ? ' page' : ' pages');
  els.undoBtn.disabled = state.step === 0;
  els.redoBtn.disabled = state.step >= state.history.length - 1;
  els.zoomOutBtn.disabled = state.zoom === 0;
  els.zoomInBtn.disabled = state.zoom === ZOOMS.length - 1;
  els.pageVal.textContent = has ? state.current + 1 + ' of ' + total : '';
  const off = { earlier: state.current === 0, later: state.current >= total - 1, delete: total < 2 };
  for (const b of els.pageActions.children) b.disabled = !!off[b.dataset.page];
  els.saveBtn.disabled = !has || state.busy;
  els.saveBtn.textContent = !has ? 'Add a PDF to start' : state.busy ? 'Saving…' : 'Download PDF';
  refreshPanel();
  renderThumbs();
}
function refreshAll() {
  refresh();
  renderStage();
}

// --- Pages ---
function goTo(index) {
  finishEditing();
  if (index === state.current || !state.pages[index]) return;
  state.current = index;
  state.selected = null;
  refreshAll();
}

const PAGE_ACTIONS = {
  earlier: () => movePage(-1),
  later: () => movePage(1),
  rotate() {
    page().turn = (page().turn + 90) % 360;
  },
  duplicate() {
    const copy = { ...page(), id: newId(), items: page().items.map((item) => ({ ...item, id: newId() })) };
    state.pages.splice(++state.current, 0, copy);
  },
  blank() {
    const [w, h] = viewSize(page());
    const blank = { id: newId(), source: null, index: 0, w, h, rotate: 0, turn: 0, matrix: [1, 0, 0, -1, 0, h], items: [] };
    state.pages.splice(++state.current, 0, blank);
  },
  delete() {
    if (state.pages.length < 2) return;
    state.pages.splice(state.current, 1);
    state.current = Math.min(state.current, state.pages.length - 1);
  },
};
function movePage(delta) {
  const to = state.current + delta;
  if (!state.pages[to]) return;
  const [moved] = state.pages.splice(state.current, 1);
  state.pages.splice(to, 0, moved);
  state.current = to;
}

// --- Opening ---
const isPdf = (file) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
const isImage = (file) => /^image\/(png|jpeg|webp)$/.test(file.type);

async function readPdf(file) {
  const { pdfjs, checkEditable } = await loadLibs();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const task = pdfjs.getDocument({
    data: bytes.slice(), // pdf.js takes the data away from us
    cMapUrl: pdfjsFolder('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: pdfjsFolder('standard_fonts'),
    wasmUrl: pdfjsFolder('wasm'),
  });
  try {
    const pdf = await task.promise;
    await checkEditable(bytes);
    const id = newId();
    const pages = [];
    for (let index = 0; index < pdf.numPages; index++) {
      const proxy = await pdf.getPage(index + 1);
      const view = proxy.getViewport({ scale: 1 });
      pages.push({
        id: newId(),
        source: id,
        index,
        w: view.width,
        h: view.height,
        rotate: proxy.rotate,
        unit: proxy.userUnit,
        matrix: view.transform,
        turn: 0,
        items: [],
      });
    }
    return { id, bytes, pdf, task, pages };
  } catch (err) {
    task.destroy();
    throw err;
  }
}

function openError(err, name) {
  console.error(err);
  // pdf-lib's errors have no name of their own, only a message.
  if (err?.name === 'PasswordException' || /encrypted/i.test(err?.message)) {
    return name + ' is password-protected. Remove the protection first, then try again.';
  }
  return "Couldn't open " + name + '. The file may be damaged.';
}

function clearDoc() {
  for (const { task } of state.sources.values()) task.destroy();
  for (const { url } of state.assets.values()) URL.revokeObjectURL(url);
  state.sources.clear();
  state.assets.clear();
}

const hasUnsaved = () => state.pages.length > 0 && state.step !== state.savedStep;

async function openPdf(file) {
  if (!file || state.busy) return;
  if (!isPdf(file)) {
    showNotice("That file isn't a PDF.");
    return;
  }
  finishEditing();
  if (hasUnsaved() && !window.confirm('Replace this PDF? The changes you made will be lost.')) return;
  const id = ++state.loadId;
  showNotice('Opening ' + file.name + '…');
  let opened;
  try {
    opened = await readPdf(file);
  } catch (err) {
    if (id === state.loadId) showNotice(openError(err, file.name));
    return;
  }
  if (id !== state.loadId) {
    opened.task.destroy();
    return;
  }
  finishEditing();
  clearDoc();
  state.sources.set(opened.id, opened);
  state.pages = opened.pages;
  state.name = file.name;
  state.current = 0;
  state.selected = null;
  state.zoom = 0;
  state.history = [snapshot()];
  state.step = state.savedStep = 0;
  showNotice('');
  refreshAll();
  trackEvent('pdf-opened', 'PDF opened');
}

async function addPdfs(files) {
  if (state.busy) return;
  finishEditing();
  const id = ++state.loadId;
  const added = [];
  const problems = [];
  for (const file of files) {
    if (!isPdf(file)) {
      problems.push(file.name + " isn't a PDF.");
      continue;
    }
    showNotice('Opening ' + file.name + '…');
    try {
      added.push(await readPdf(file));
    } catch (err) {
      problems.push(openError(err, file.name));
    }
  }
  if (id !== state.loadId || state.busy) {
    for (const { task } of added) task.destroy();
    return;
  }
  showNotice(problems.join(' '));
  if (!added.length) return;
  finishEditing();
  const first = state.pages.length;
  for (const source of added) {
    state.sources.set(source.id, source);
    state.pages.push(...source.pages);
  }
  state.current = first;
  state.selected = null;
  commit();
  refreshAll();
}

// --- Saving ---
async function save() {
  finishEditing();
  if (state.busy || !state.pages.length) return;
  state.loadId++; // a PDF that is still opening must not replace this one
  state.busy = true;
  showNotice('');
  refresh();
  try {
    const { exportPdf } = await loadLibs();
    const blob = await exportPdf(state.sources, state.pages, {
      assets: state.assets,
      lineHeight: LINE_HEIGHT,
      baseline,
      inkPath,
      rasterize,
    });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = state.name.replace(/\.pdf$/i, '') + '-edited.pdf';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    state.savedStep = state.step;
    showNotice('Saved ' + link.download + ' · ' + fmtBytes(blob.size));
    trackEvent('pdf-downloaded', 'Edited PDF downloaded');
  } catch (err) {
    console.error(err);
    showNotice("Couldn't save this PDF.");
  } finally {
    state.busy = false;
    refresh();
  }
}

// --- Events ---
els.dropzone.addEventListener('click', () => els.fileInput.click());
els.replaceBtn.addEventListener('click', () => els.fileInput.click());
els.addBtn.addEventListener('click', () => els.addInput.click());
els.fileInput.addEventListener('change', (e) => {
  openPdf(e.target.files[0]);
  e.target.value = '';
});
els.addInput.addEventListener('change', (e) => {
  addPdfs([...e.target.files]);
  e.target.value = '';
});
els.imageInput.addEventListener('change', (e) => {
  addImage(e.target.files[0]);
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
  const files = [...e.dataTransfer.files];
  if (!files.length || state.busy) return;
  if (state.pages.length && isImage(files[0])) addImage(files[0]);
  else if (state.pages.length) addPdfs(files);
  else openPdf(files[0]);
});

// Buttons that restyle text must not take the focus away while it is being typed.
els.settings.addEventListener('pointerdown', (e) => {
  if (state.editing && e.target.closest('#fontSeg, #styleSeg, .swatch')) e.preventDefault();
});
els.tools.addEventListener('click', (e) => {
  const b = e.target.closest('.tool');
  if (!b) return;
  if (b.dataset.tool === 'image') els.imageInput.click();
  else setTool(b.dataset.tool);
  // On phones the tools are below the page: go back up to where the tool is used.
  if (els.frame.getBoundingClientRect().bottom < window.innerHeight / 2) {
    els.docCard.scrollIntoView({ behavior: 'smooth' });
  }
});
els.fontSeg.addEventListener('click', (e) => {
  const seg = e.target.closest('.seg');
  if (seg) changeStyle({ font: seg.dataset.font });
});
els.styleSeg.addEventListener('click', (e) => {
  const seg = e.target.closest('.seg');
  if (seg) changeStyle({ [seg.dataset.style]: !styleTarget().style[seg.dataset.style] });
});
els.swatches.addEventListener('click', (e) => {
  const swatch = e.target.closest('.swatch');
  if (swatch) changeStyle({ color: swatch.dataset.color });
});
// Live while dragging, one undo step at the end.
for (const [input, read] of [
  [els.size, () => ({ size: +els.size.value })],
  [els.stroke, () => ({ stroke: +els.stroke.value })],
  [els.colorInput, () => ({ color: els.colorInput.value.toUpperCase() })],
]) {
  input.addEventListener('input', () => changeStyle(read(), false));
  input.addEventListener('change', () => changeStyle(read()));
}
els.deleteItemBtn.addEventListener('click', deleteSelected);
els.pageActions.addEventListener('click', (e) => {
  const b = e.target.closest('[data-page]');
  if (!b || state.busy) return;
  finishEditing();
  state.selected = null;
  PAGE_ACTIONS[b.dataset.page]();
  commit();
  refreshAll();
});
els.thumbs.addEventListener('click', (e) => {
  const b = e.target.closest('.pdf-thumb');
  if (b) goTo(+b.dataset.index);
});
els.undoBtn.addEventListener('click', () => travel(-1));
els.redoBtn.addEventListener('click', () => travel(1));
function setZoom(zoom) {
  finishEditing();
  state.zoom = zoom;
  refreshAll();
}
els.zoomInBtn.addEventListener('click', () => setZoom(Math.min(state.zoom + 1, ZOOMS.length - 1)));
els.zoomOutBtn.addEventListener('click', () => setZoom(Math.max(state.zoom - 1, 0)));
els.saveBtn.addEventListener('click', save);

document.addEventListener('keydown', (e) => {
  if (!state.pages.length || state.busy) return;
  if (e.key === 'Escape') {
    if (state.editing) finishEditing();
    else if (state.selected) select(null);
    return;
  }
  if (e.target.closest('textarea, input')) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    travel(e.shiftKey ? 1 : -1);
    return;
  }
  const item = selectedItem();
  if (!item) return;
  if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault();
    deleteSelected();
    return;
  }
  const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (!step) return;
  e.preventDefault();
  const p = page();
  const by = e.shiftKey ? 10 : 1;
  const [dx, dy] = rotateVector(step[0] * by, step[1] * by, -p.turn);
  item.cx = Math.min(Math.max(item.cx + dx, 0), p.w);
  item.cy = Math.min(Math.max(item.cy + dy, 0), p.h);
  placeElement(elementOf(item), item);
  commit();
  refresh();
});

let lastWidth = window.innerWidth;
window.addEventListener('resize', () => {
  // Phones resize the window when the keyboard or address bar moves; only the width matters.
  if (window.innerWidth === lastWidth) return;
  lastWidth = window.innerWidth;
  finishEditing();
  renderStage();
});
window.addEventListener('beforeunload', (e) => {
  if (hasUnsaved() || state.editing) e.preventDefault();
});

refresh();
