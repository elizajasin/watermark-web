// Video — client-side video compression with WebCodecs (via Mediabunny).
// No data ever leaves the browser.
import { downloadZip } from './vendor/client-zip.js';
import {
  Input,
  Output,
  Conversion,
  ConversionCanceledError,
  BlobSource,
  BufferTarget,
  Mp4OutputFormat,
  Quality,
  ALL_FORMATS,
  getFirstEncodableVideoCodec,
  getFirstEncodableAudioCodec,
} from './vendor/mediabunny.js';

const $ = (id) => document.getElementById(id);
const els = {
  queueView: $('queueView'),
  doneView: $('doneView'),
  unsupported: $('unsupported'),
  dropzone: $('dropzone'),
  dropTitle: $('dropTitle'),
  fileInput: $('fileInput'),
  notice: $('notice'),
  queuePill: $('queuePill'),
  clearBtn: $('clearBtn'),
  queueEmpty: $('queueEmpty'),
  queueList: $('queueList'),
  showMoreBtn: $('showMoreBtn'),
  levelVal: $('levelVal'),
  levels: [...document.querySelectorAll('.level')],
  resSeg: $('resSeg'),
  audioSeg: $('audioSeg'),
  compressBtn: $('compressBtn'),
  progress: $('progress'),
  progressBar: $('progressBar'),
  ctaNote: $('ctaNote'),
  busyNote: $('busyNote'),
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

const COLLAPSED_ROWS = 3;
const LEVEL_NAMES = { high: 'High', medium: 'Medium', low: 'Low' };
// Video bitrate per level: a bits-per-pixel ceiling (sized for H.264), and a
// fraction of the source's own bitrate so already-lean videos still shrink.
const LEVELS = {
  high: { bpp: 0.045, frac: 0.3, audio: 64000 },
  medium: { bpp: 0.07, frac: 0.5, audio: 96000 },
  low: { bpp: 0.11, frac: 0.7, audio: 128000 },
};
const MIN_VIDEO_BITRATE = 150000;
const VIDEO_CODECS = ['avc', 'hevc', 'vp9', 'av1'];
const AUDIO_CODECS = ['aac', 'opus'];

const supported = typeof VideoEncoder !== 'undefined' && typeof VideoDecoder !== 'undefined';

const state = {
  items: [],
  level: 'medium',
  res: 0,
  audio: 'keep',
  busy: false,
  cancelled: false,
  current: null,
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
  const gb = bytes / 1073741824;
  if (gb >= 1) return gb.toFixed(2) + ' GB';
  const mb = bytes / 1048576;
  if (mb >= 1) return mb.toFixed(1) + ' MB';
  if (bytes >= 1024) return Math.round(bytes / 1024) + ' KB';
  return Math.round(bytes) + ' B';
}
function fmtDuration(sec) {
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? h + ':' + String(m).padStart(2, '0') + ':' + ss : m + ':' + ss;
}
const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
const savedPct = (before, after) => (before ? Math.round((1 - after / before) * 100) : 0);
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 0));

// --- Planning: output size and bitrate for a video at given settings ---
function outSize(item, res) {
  const { width: w, height: h } = item;
  const short = Math.min(w, h);
  if (!res || short <= res) return { width: w, height: h, scaled: false };
  const s = res / short;
  return { width: even(w * s), height: even(h * s), scaled: true };
}

function plan(item, level, res, audio) {
  const L = LEVELS[level];
  const out = outSize(item, res);
  const pixelRatio = (out.width * out.height) / (item.width * item.height);
  const ceiling = out.width * out.height * Math.min(item.fps, 60) * L.bpp;
  const fromSource = item.videoBitrate * L.frac * pixelRatio;
  const videoBitrate = Math.round(Math.max(Math.min(ceiling, fromSource), Math.min(MIN_VIDEO_BITRATE, fromSource)));
  const keepAudio = item.hasAudio && audio === 'keep';
  // Audio that is already leaner than the level's tier is copied as-is.
  const copyAudio = keepAudio && item.audioBitrate > 0 && item.audioBitrate <= L.audio;
  const audioBitrate = keepAudio ? (copyAudio ? item.audioBitrate : L.audio) : 0;
  const est = Math.round(((videoBitrate + audioBitrate) * item.duration) / 8 * 1.01);
  return { ...out, videoBitrate, audioBitrate, keepAudio, copyAudio, est };
}

function totalsFor(level) {
  let orig = 0;
  let est = 0;
  let known = false;
  for (const item of state.items) {
    if (item.status !== 'ready') continue;
    known = true;
    orig += item.size;
    est += Math.min(item.size, plan(item, level, state.res, state.audio).est);
  }
  return known ? { orig, est } : { orig, est: null };
}

// --- Queue ---
function isVideo(file) {
  return (file.type && file.type.startsWith('video/')) || /\.(mp4|m4v|mov|webm|mkv)$/i.test(file.name);
}

const ICON_REMOVE = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"></path></svg>';
const ICON_DOWNLOAD = '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"></path></svg>';

function badgeFor(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return m ? m[1].toUpperCase().slice(0, 4) : 'VID';
}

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

  row.append(el('div', 'file-badge', badgeFor(item.name)), main, sizes, remove);
  item.row = row;
  return row;
}

async function measure(item) {
  const input = new Input({ source: new BlobSource(item.file), formats: ALL_FORMATS });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw new Error('No video track');
    const audio = await input.getPrimaryAudioTrack();
    item.width = video.displayWidth;
    item.height = video.displayHeight;
    item.duration = await input.computeDuration();
    if (!item.width || !item.height || !(item.duration > 0)) throw new Error('Bad metadata');
    const vStats = await video.computePacketStats(120);
    item.fps = vStats.averagePacketRate > 0 ? vStats.averagePacketRate : 30;
    item.hasAudio = !!audio;
    item.audioBitrate = 0;
    if (audio) {
      const aStats = await audio.computePacketStats(200);
      item.audioBitrate = aStats.averageBitrate || 0;
    }
    const total = (item.size * 8) / item.duration;
    item.videoBitrate = Math.max(total - item.audioBitrate, total * 0.5);
    item.status = 'ready';
  } catch (err) {
    item.status = 'error';
  } finally {
    input.dispose();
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
  if (state.busy || !supported) return;
  const files = [...fileList];
  if (!files.length) return;
  const frag = document.createDocumentFragment();
  let skipped = 0;
  for (const file of files) {
    if (!isVideo(file)) {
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
    els.notice.textContent = 'Skipped ' + plural(skipped, 'file') + ' — only video files can be compressed here.';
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

function setSeg(container, key, value) {
  for (const seg of container.querySelectorAll('.seg')) {
    const on = seg.dataset[key] === String(value);
    seg.classList.toggle('is-active', on);
    seg.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
}

function refresh() {
  const n = state.items.length;

  for (const item of state.items) {
    if (item.status === 'ready') {
      item.dimsEl.textContent = item.width + ' × ' + item.height + ' · ' + fmtDuration(item.duration);
      const p = plan(item, state.level, state.res, state.audio);
      const est = Math.min(item.size, p.est);
      item.sizeEl.textContent = '';
      item.sizeEl.append(el('s', '', fmtBytes(item.size)), ' → ', el('strong', '', '~' + fmtBytes(est)));
      const pct = savedPct(item.size, est);
      item.noteEl.textContent = pct > 0 ? '−' + pct + '%' : 'already small';
      item.noteEl.classList.toggle('is-note', pct <= 0);
    } else {
      item.dimsEl.textContent = item.status === 'error' ? '—' : '…';
      item.sizeEl.textContent = fmtBytes(item.size);
      item.noteEl.textContent = item.status === 'error' ? "can't read this video" : '';
      item.noteEl.classList.add('is-note');
    }
  }

  const total = state.items.reduce((sum, it) => sum + it.size, 0);
  els.queuePill.textContent = '';
  if (n) {
    els.queuePill.append(
      el('span', 'only-wide', plural(n, 'video') + ' · ' + fmtBytes(total)),
      el('span', 'only-narrow', n + ' · ' + fmtBytes(total)),
    );
  } else {
    els.queuePill.textContent = '0 videos';
  }
  els.queueEmpty.hidden = n > 0;
  els.clearBtn.disabled = n === 0;
  els.dropTitle.textContent = n ? 'Add more videos' : 'Add videos';
  els.queueList.classList.toggle('is-collapsed', !state.expanded);
  els.showMoreBtn.hidden = n <= COLLAPSED_ROWS;
  els.showMoreBtn.textContent = state.expanded ? 'Show less' : 'Show ' + (n - COLLAPSED_ROWS) + ' more';

  for (const btn of els.levels) {
    const level = btn.dataset.level;
    btn.setAttribute('aria-pressed', state.level === level ? 'true' : 'false');
    const t = totalsFor(level);
    const sizeEl = btn.querySelector('.level-size');
    const pctEl = btn.querySelector('.level-pct');
    if (t.est == null) {
      sizeEl.textContent = '—';
      pctEl.textContent = '';
    } else {
      sizeEl.textContent = '~' + fmtBytes(t.est);
      pctEl.textContent = '−' + savedPct(t.orig, t.est) + '%';
    }
  }
  els.levelVal.textContent = LEVEL_NAMES[state.level];
  setSeg(els.resSeg, 'res', state.res);
  setSeg(els.audioSeg, 'audio', state.audio);

  if (!state.busy) {
    els.compressBtn.disabled = n === 0 || !supported;
    els.compressBtn.textContent = n === 0 ? 'Add videos to start' : 'Compress ' + plural(n, 'video');
  }
}

// --- Compression ---
// One conversion attempt. With `plainAudio`, sound is left to Mediabunny's
// defaults (copied when possible), for encoders that reject our audio bitrate.
async function convertOnce(item, p, onProgress, plainAudio) {
  const input = new Input({ source: new BlobSource(item.file), formats: ALL_FORMATS });
  try {
    const videoQuality = new Quality({ bitrate: p.videoBitrate });
    const videoCodec = await getFirstEncodableVideoCodec(VIDEO_CODECS, {
      width: p.width,
      height: p.height,
      quality: videoQuality,
      frameRate: item.fps,
    });
    if (!videoCodec) return { error: "This browser can't encode video" };

    let audioOptions = { discard: true };
    if (p.keepAudio && !p.copyAudio && !plainAudio) {
      const audioQuality = new Quality({ bitrate: p.audioBitrate });
      const audioCodec = await getFirstEncodableAudioCodec(AUDIO_CODECS, { quality: audioQuality });
      audioOptions = audioCodec ? { codec: audioCodec, quality: audioQuality } : {};
    } else if (p.keepAudio) {
      audioOptions = {};
    }

    // Size by the short side only, so rotated phone videos keep their orientation.
    const videoOptions = { codec: videoCodec, quality: videoQuality, forceTranscode: true };
    if (p.scaled) {
      if (item.width >= item.height) videoOptions.height = p.height;
      else videoOptions.width = p.width;
    }

    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
    const conversion = await Conversion.init({
      input,
      output,
      tracks: 'primary',
      video: videoOptions,
      audio: audioOptions,
      showWarnings: false,
    });
    if (!conversion.isValid || !conversion.utilizedTracks.some((t) => t.isVideoTrack())) {
      return { error: "This browser can't decode this video" };
    }
    const soundDropped = p.keepAudio && !conversion.utilizedTracks.some((t) => t.isAudioTrack());

    state.current = conversion;
    conversion.onProgress = onProgress;
    if (state.cancelled) await conversion.cancel();
    await conversion.execute();
    return { blob: new Blob([target.buffer], { type: 'video/mp4' }), soundDropped };
  } catch (err) {
    if (err instanceof ConversionCanceledError) return { cancelled: true };
    console.error(err);
    return { error: "Couldn't compress this video", failed: true };
  } finally {
    state.current = null;
    input.dispose();
  }
}

async function compressItem(item, settings, onProgress) {
  if (item.status !== 'ready') return { item, error: "Couldn't read this video" };
  const p = plan(item, settings.level, settings.res, settings.audio);
  let r = await convertOnce(item, p, onProgress, false);
  if (r.failed && p.keepAudio && !state.cancelled) r = await convertOnce(item, p, onProgress, true);
  if (r.cancelled) return { item, cancelled: true };
  if (r.error) return { item, error: r.error };

  // Never hand back a bigger file when nothing else about it changed.
  const sameShape = !p.scaled && (p.keepAudio || !item.hasAudio) && !r.soundDropped && /\.(mp4|m4v)$/i.test(item.name);
  if (r.blob.size >= item.size && sameShape) {
    return { item, blob: item.file, name: item.name, size: item.size, kept: true };
  }
  return {
    item,
    blob: r.blob,
    name: item.name.replace(/\.[^.]+$/, '') + '.mp4',
    size: r.blob.size,
    resized: p.scaled ? p.width + ' × ' + p.height : '',
    soundDropped: r.soundDropped,
  };
}

function setBusy(busy) {
  state.busy = busy;
  document.body.classList.toggle('is-busy', busy);
  els.compressBtn.disabled = busy;
  els.progress.hidden = !busy;
  els.cancelBtn.hidden = !busy;
  els.ctaNote.hidden = busy;
  els.busyNote.hidden = !busy;
  if (!busy) els.progressBar.style.width = '0';
}

async function compressAll() {
  if (state.busy || !state.items.length) return;
  const settings = { level: state.level, res: state.res, audio: state.audio };
  const items = state.items.slice();
  state.cancelled = false;
  setBusy(true);
  els.compressBtn.textContent = 'Getting ready…';
  await measuring;

  const results = [];
  for (let i = 0; i < items.length; i++) {
    if (state.cancelled) break;
    const label = items.length > 1 ? 'Compressing ' + (i + 1) + ' of ' + items.length : 'Compressing';
    els.compressBtn.textContent = label + '…';
    els.progressBar.style.width = (i / items.length) * 100 + '%';
    await pause();
    const r = await compressItem(items[i], settings, (p) => {
      if (state.cancelled) return;
      els.progressBar.style.width = ((i + p) / items.length) * 100 + '%';
      els.compressBtn.textContent = label + ' · ' + Math.floor(p * 100) + '%';
    });
    if (r.cancelled) break;
    results.push(r);
  }

  setBusy(false);
  if (state.cancelled) {
    refresh();
    runMeasure();
    return;
  }
  showResults(results, settings);
  trackEvent('videos-compressed', 'Videos compressed');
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

function uniqueNames(results) {
  const used = new Set();
  for (const r of results) {
    let name = r.name;
    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    for (let i = 1; used.has(name.toLowerCase()); i++) name = base + '-' + i + ext;
    used.add(name.toLowerCase());
    r.name = name;
  }
}

function buildResultRow(r) {
  const row = el('li', 'file-row result-row');
  const main = el('div', 'file-main');
  const line = el('span', 'size-line');
  if (r.error) {
    main.append(el('span', 'file-name', r.item.name), line);
    line.textContent = r.error;
    row.append(el('div', 'file-badge', badgeFor(r.item.name)), main);
    return row;
  }
  main.append(el('span', 'file-name', r.name), line);
  if (r.kept) {
    line.append(el('strong', '', fmtBytes(r.size)), ' · already small — kept original');
  } else {
    line.append(el('s', '', fmtBytes(r.item.size)), ' → ', el('strong', '', fmtBytes(r.size)));
    if (r.resized) line.append(' · ' + r.resized);
    if (r.soundDropped) line.append(' · no sound');
  }

  const pct = savedPct(r.item.size, r.size);
  const chip = el('span', 'pct-chip', pct > 0 ? '−' + pct + '%' : pct < 0 ? '+' + -pct + '%' : '0%');
  chip.classList.toggle('is-note', pct <= 0);

  const link = el('a', 'btn-secondary btn-download');
  link.href = trackUrl(r.blob);
  link.download = r.name;
  link.setAttribute('aria-label', 'Download ' + r.name);
  link.innerHTML = ICON_DOWNLOAD;
  link.append(el('span', 'btn-label', 'Download'));
  link.addEventListener('click', () => trackEvent('video-downloaded', 'Compressed video downloaded'));

  row.append(el('div', 'file-badge', badgeFor(r.name)), main, chip, link);
  return row;
}

function showResults(results, settings) {
  const done = results.filter((r) => !r.error);
  uniqueNames(done);
  state.results = done;

  els.resultList.textContent = '';
  const frag = document.createDocumentFragment();
  for (const r of results) frag.append(buildResultRow(r));
  els.resultList.append(frag);

  const before = done.reduce((sum, r) => sum + r.item.size, 0);
  const after = done.reduce((sum, r) => sum + r.size, 0);
  const pct = savedPct(before, after);
  els.donePill.textContent = done.length + ' of ' + results.length + ' done';
  els.doneSettings.textContent =
    'MP4 · ' + LEVEL_NAMES[settings.level] +
    (settings.res ? ' · ≤' + settings.res + 'p' : '') +
    (settings.audio === 'remove' ? ' · no sound' : '');
  els.sumPct.textContent = Math.max(pct, 0) + '%';
  if (!done.length) {
    els.sumSub.textContent = 'None of these videos could be compressed.';
  } else if (before > after) {
    els.sumSub.textContent = 'smaller overall — you saved ' + fmtBytes(before - after);
  } else {
    els.sumSub.textContent = 'smaller — try a higher level or a lower resolution.';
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
  link.download = 'watermarkin-videos.zip';
  link.href = state.zipUrl;
  document.body.appendChild(link);
  link.click();
  link.remove();
  trackEvent('videos-zip-downloaded', 'Compressed videos zip downloaded');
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

for (const btn of els.levels) {
  btn.addEventListener('click', () => {
    if (state.busy) return;
    state.level = btn.dataset.level;
    refresh();
  });
}
els.resSeg.addEventListener('click', (e) => {
  const seg = e.target.closest('.seg');
  if (!seg || state.busy) return;
  state.res = +seg.dataset.res;
  refresh();
});
els.audioSeg.addEventListener('click', (e) => {
  const seg = e.target.closest('.seg');
  if (!seg || state.busy) return;
  state.audio = seg.dataset.audio;
  refresh();
});

els.compressBtn.addEventListener('click', compressAll);
els.cancelBtn.addEventListener('click', () => {
  state.cancelled = true;
  els.compressBtn.textContent = 'Cancelling…';
  if (state.current) state.current.cancel();
});
els.zipBtn.addEventListener('click', downloadAll);
els.moreBtn.addEventListener('click', startOver);

// Compressed files live only in this tab: drop them when the user leaves.
window.addEventListener('pagehide', revokeUrls);
window.addEventListener('pageshow', (e) => {
  if (e.persisted && !els.doneView.hidden) startOver();
});

if (!supported) {
  els.unsupported.hidden = false;
  els.dropzone.disabled = true;
}
refresh();
