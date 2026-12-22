// Watermark video — burns a text or image watermark into every frame with
// WebCodecs (via Mediabunny). No data ever leaves the browser.
import {
  Input,
  Output,
  Conversion,
  ConversionCanceledError,
  BlobSource,
  BufferTarget,
  CanvasSink,
  Mp4OutputFormat,
  Quality,
  ALL_FORMATS,
  getFirstEncodableVideoCodec,
} from './vendor/mediabunny.js';

const $ = (id) => document.getElementById(id);
const els = {
  editView: $('editView'),
  doneView: $('doneView'),
  unsupported: $('unsupported'),
  dropzone: $('dropzone'),
  fileInput: $('fileInput'),
  notice: $('notice'),
  videoCard: $('videoCard'),
  fileName: $('fileName'),
  fileDims: $('fileDims'),
  replaceBtn: $('replaceBtn'),
  canvas: $('canvas'),
  seek: $('seek'),
  seekVal: $('seekVal'),
  settings: $('settings'),
  typeSeg: $('typeSeg'),
  textInput: $('textInput'),
  swatches: $('swatches'),
  colorInput: $('colorInput'),
  logoBtn: $('logoBtn'),
  logoInput: $('logoInput'),
  logoName: $('logoName'),
  logoHint: $('logoHint'),
  opacity: $('opacity'),
  opacityVal: $('opacityVal'),
  size: $('size'),
  sizeVal: $('sizeVal'),
  styleSeg: $('styleSeg'),
  angle: $('angle'),
  angleVal: $('angleVal'),
  positionField: $('positionField'),
  position: $('position'),
  startBtn: $('startBtn'),
  progress: $('progress'),
  progressBar: $('progressBar'),
  ctaNote: $('ctaNote'),
  busyNote: $('busyNote'),
  cancelBtn: $('cancelBtn'),
  resultVideo: $('resultVideo'),
  resultName: $('resultName'),
  resultDims: $('resultDims'),
  sumBefore: $('sumBefore'),
  sumAfter: $('sumAfter'),
  resultNote: $('resultNote'),
  downloadBtn: $('downloadBtn'),
  editBtn: $('editBtn'),
  moreBtn: $('moreBtn'),
};

const PREVIEW_SIZE = 1280;
const VIDEO_CODECS = ['avc', 'hevc', 'vp9', 'av1'];
// Re-encoding loses a little quality, so spend more bits than the source did —
// most of all when it used a codec that is leaner than H.264.
const BITRATE_FACTOR = { avc: 1.25, hevc: 1.8, vp9: 1.8, av1: 2.2 };
const MIN_BITRATE = 500000;
const MAX_BITS_PER_PIXEL = 0.25;
// Slider range (% of the video width) per watermark type.
const SIZE_RANGE = { text: [1, 14], image: [3, 80] };

const supported = typeof VideoEncoder !== 'undefined' && typeof VideoDecoder !== 'undefined';

const state = {
  video: null, // { file, name, input, sink, width, height, start, duration, fps, codec, bitrate, hasAudio }
  frame: null, // the preview frame, without the watermark
  loadId: 0,
  time: 0,
  type: 'text',
  text: 'CONFIDENTIAL',
  color: '#FFFFFF',
  logo: null, // { source, name, width, height }
  opacity: 70,
  sizes: { text: 4, image: 20 },
  tiled: false,
  angle: 0,
  position: 'bottom-right',
  busy: false,
  cancelled: false,
  current: null,
  resultUrl: null,
};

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
  return Math.max(1, Math.round(bytes / 1024)) + ' KB';
}
function fmtTime(sec) {
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? h + ':' + String(m).padStart(2, '0') + ':' + ss : m + ':' + ss;
}

function showNotice(text) {
  els.notice.textContent = text || '';
  els.notice.hidden = !text;
}

// --- Watermark drawing ---
// Everything is relative to the frame size, so the preview matches the export.
const hasMark = () => (state.type === 'text' ? !!state.text.trim() : !!state.logo);
const fontFor = (px) => 'bold ' + px + 'px "Hanken Grotesk", Arial, sans-serif';

function drawWatermark(ctx, w, h) {
  if (!hasMark()) return;
  const pad = Math.min(w, h) * 0.05;
  const rad = (state.angle * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const target = (state.sizes[state.type] / 100) * w;

  ctx.save();
  let markW;
  let markH;
  if (state.type === 'text') {
    ctx.font = fontFor(100);
    markW = (ctx.measureText(state.text).width * target) / 100;
    markH = target;
  } else {
    markW = target;
    markH = (target * state.logo.height) / state.logo.width;
  }
  // A single watermark never spills out of the frame, even when rotated.
  let fit = 1;
  if (!state.tiled) {
    fit = Math.min(1, (w - pad * 2) / (markW * cos + markH * sin), (h - pad * 2) / (markW * sin + markH * cos));
  }
  markW *= fit;
  markH *= fit;

  ctx.globalAlpha = state.opacity / 100;
  ctx.imageSmoothingQuality = 'high';
  if (state.type === 'text') {
    ctx.font = fontFor(target * fit);
    ctx.fillStyle = state.color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
  }
  const stamp = (x, y) => {
    if (state.type === 'text') ctx.fillText(state.text, x, y);
    else ctx.drawImage(state.logo.source, x - markW / 2, y - markH / 2, markW, markH);
  };

  if (state.tiled) {
    const gap = state.type === 'text' ? markH * 2.2 : Math.min(markW, markH) * 0.8;
    const stepX = markW + gap;
    const stepY = markH + gap;
    const reach = Math.hypot(w, h) / 2;
    const cols = Math.ceil(reach / stepX);
    const rows = Math.ceil(reach / stepY);
    ctx.translate(w / 2, h / 2);
    ctx.rotate(rad);
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) stamp(col * stepX, row * stepY);
    }
  } else {
    const halfW = (markW * cos + markH * sin) / 2;
    const halfH = (markW * sin + markH * cos) / 2;
    const [vertical, horizontal] = state.position === 'center' ? ['', ''] : state.position.split('-');
    const x = horizontal === 'left' ? pad + halfW : horizontal === 'right' ? w - pad - halfW : w / 2;
    const y = vertical === 'top' ? pad + halfH : vertical === 'bottom' ? h - pad - halfH : h / 2;
    ctx.translate(x, y);
    ctx.rotate(rad);
    stamp(0, 0);
  }
  ctx.restore();
}

// --- Preview ---
let drawQueued = false;
function draw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => {
    drawQueued = false;
    if (!state.frame) return;
    const { width, height } = state.frame;
    if (els.canvas.width !== width) els.canvas.width = width;
    if (els.canvas.height !== height) els.canvas.height = height;
    const ctx = els.canvas.getContext('2d');
    ctx.drawImage(state.frame, 0, 0);
    drawWatermark(ctx, width, height);
  });
}

// The font arrives in pieces per alphabet, so ask for the ones this text needs.
function loadFont() {
  return document.fonts.load(fontFor(20), state.text || 'A').then(draw, () => {});
}

let seeking = false;
async function showFrame() {
  if (seeking) return; // the running loop picks up the latest time
  seeking = true;
  try {
    for (;;) {
      const { video, time } = state;
      if (!video) return;
      try {
        const wrapped = await video.sink.getCanvas(video.start + time);
        if (wrapped && state.video === video) {
          state.frame = wrapped.canvas;
          draw();
        }
      } catch (err) {
        if (state.video === video) console.error(err);
      }
      if (state.video === video && state.time === time) return;
    }
  } finally {
    seeking = false;
  }
}

// --- Loading ---
const isVideo = (file) =>
  (file.type && file.type.startsWith('video/')) || /\.(mp4|m4v|mov|webm|mkv)$/i.test(file.name);
const isLogo = (file) => /^image\/(png|jpeg|webp)$/.test(file.type);

function closeVideo() {
  if (state.video) state.video.input.dispose();
  state.video = null;
  state.frame = null;
}

async function loadVideo(file) {
  if (!file || state.busy || !supported) return;
  if (!isVideo(file)) {
    showNotice("That file isn't a video. Please choose an MP4, MOV, WEBM or MKV.");
    return;
  }
  const id = ++state.loadId;
  showNotice('Opening ' + file.name + '…');
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  let video;
  let first;
  let problem = "Couldn't read this video. Try another file.";
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('No video track');
    if (!(await track.canDecode())) {
      problem = "This browser can't play this type of video. Try another browser, or convert it to MP4 first.";
      throw new Error('Undecodable video');
    }
    const audio = await input.getPrimaryAudioTrack();
    const width = track.displayWidth;
    const height = track.displayHeight;
    const start = Math.max(0, await track.getFirstTimestamp());
    const duration = (await input.computeDuration()) - start;
    if (!width || !height || !(duration > 0)) throw new Error('Bad metadata');
    const stats = await track.computePacketStats(120);
    const audioBitrate = audio ? (await audio.computePacketStats(200)).averageBitrate || 0 : 0;
    const total = (file.size * 8) / duration;
    const scale = Math.min(1, PREVIEW_SIZE / Math.max(width, height));
    video = {
      file,
      input,
      name: file.name,
      width,
      height,
      start,
      duration,
      fps: stats.averagePacketRate > 0 ? stats.averagePacketRate : 30,
      codec: track.codec,
      bitrate: Math.max(total - audioBitrate, total * 0.5),
      hasAudio: !!audio,
      sink: new CanvasSink(track, { width: Math.max(1, Math.round(width * scale)) }),
    };
    first = await video.sink.getCanvas(start);
    if (!first) throw new Error('No frames');
  } catch (err) {
    console.error(err);
    input.dispose();
    if (id === state.loadId) showNotice(problem);
    return;
  }
  if (id !== state.loadId) { // another video was picked meanwhile
    input.dispose();
    return;
  }

  closeVideo();
  state.video = video;
  state.frame = first.canvas;
  state.time = 0;
  els.seek.value = 0;
  // The end of the last frame has nothing to show, so stop just before it.
  els.seek.max = Math.max(0, video.duration - 1 / video.fps);
  els.fileName.textContent = video.name;
  els.fileDims.textContent = video.width + ' × ' + video.height;
  showNotice('');
  refresh();
  draw();
  trackEvent('watermark-video-loaded', 'Video loaded for watermark');
}

async function loadLogo(file) {
  if (!file || state.busy) return;
  try {
    if (!isLogo(file)) throw new Error('Unsupported image type');
    const source = await createImageBitmap(file);
    if (state.logo) state.logo.source.close();
    state.logo = { source, name: file.name, width: source.width, height: source.height };
    els.logoHint.textContent = 'A PNG with a transparent background looks best.';
  } catch (err) {
    els.logoHint.textContent = "Couldn't use that file. Please choose a PNG, JPG or WEBP image.";
  }
  refresh();
  draw();
}

function addFiles(files) {
  const list = [...files];
  const video = list.find(isVideo);
  const logo = list.find(isLogo);
  if (logo) {
    state.type = 'image';
    loadLogo(logo);
  }
  if (video || !logo) loadVideo(video || list[0]);
}

// --- Controls ---
function setSeg(container, key, value) {
  for (const seg of container.querySelectorAll('.seg')) {
    const on = seg.dataset[key] === value;
    seg.classList.toggle('is-active', on);
    seg.setAttribute('aria-pressed', String(on));
  }
}

function refresh() {
  const { video, type } = state;
  els.dropzone.hidden = !!video;
  els.videoCard.hidden = !video;
  if (video) els.seekVal.textContent = fmtTime(state.time) + ' / ' + fmtTime(video.duration);

  setSeg(els.typeSeg, 'type', type);
  setSeg(els.styleSeg, 'style', state.tiled ? 'tiled' : 'single');
  for (const field of els.settings.querySelectorAll('[data-for]')) field.hidden = field.dataset.for !== type;
  els.positionField.hidden = state.tiled;

  els.logoName.textContent = state.logo ? state.logo.name : 'No image chosen';
  els.logoBtn.textContent = state.logo ? 'Replace' : 'Choose image';
  els.colorInput.value = state.color;
  for (const b of els.swatches.querySelectorAll('.swatch')) {
    b.classList.toggle('is-selected', b.dataset.color.toUpperCase() === state.color.toUpperCase());
  }
  [els.size.min, els.size.max] = SIZE_RANGE[type];
  els.size.value = state.sizes[type];
  els.sizeVal.textContent = state.sizes[type] + '%';
  els.opacityVal.textContent = state.opacity + '%';
  els.angleVal.textContent = state.angle + '°';

  if (!state.busy) {
    els.startBtn.disabled = !video || !hasMark();
    els.startBtn.textContent = !video
      ? 'Add a video to start'
      : hasMark() ? 'Add watermark' : type === 'text' ? 'Type a watermark text' : 'Choose a watermark image';
  }
}

function update(changes) {
  if (state.busy) return;
  Object.assign(state, changes);
  refresh();
  draw();
}

// --- Export ---
async function exportVideo(video, onProgress) {
  const input = new Input({ source: new BlobSource(video.file), formats: ALL_FORMATS });
  try {
    const wanted = video.bitrate * (BITRATE_FACTOR[video.codec] || 1.25);
    const ceiling = video.width * video.height * Math.min(video.fps, 60) * MAX_BITS_PER_PIXEL;
    const quality = new Quality({ bitrate: Math.round(Math.max(Math.min(wanted, ceiling), MIN_BITRATE)) });
    const codec = await getFirstEncodableVideoCodec(VIDEO_CODECS, {
      width: video.width,
      height: video.height,
      quality,
      frameRate: video.fps,
    });
    if (!codec) return { error: "This browser can't encode a video of this size." };

    // The watermark is the same on every frame, so it is drawn once and reused.
    const frame = document.createElement('canvas');
    const overlay = document.createElement('canvas');
    const ctx = frame.getContext('2d', { alpha: false });
    const process = (sample) => {
      const w = sample.displayWidth;
      const h = sample.displayHeight;
      if (frame.width !== w || frame.height !== h) {
        frame.width = overlay.width = w;
        frame.height = overlay.height = h;
        drawWatermark(overlay.getContext('2d'), w, h);
      }
      sample.draw(ctx, 0, 0, w, h);
      ctx.drawImage(overlay, 0, 0);
      return frame;
    };

    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
    const conversion = await Conversion.init({
      input,
      output,
      tracks: 'primary',
      video: { codec, quality, forceTranscode: true, process },
      showWarnings: false,
    });
    if (!conversion.isValid || !conversion.utilizedTracks.some((t) => t.isVideoTrack())) {
      return { error: "This browser can't convert this video." };
    }
    const soundDropped = video.hasAudio && !conversion.utilizedTracks.some((t) => t.isAudioTrack());

    state.current = conversion;
    conversion.onProgress = onProgress;
    if (state.cancelled) await conversion.cancel();
    await conversion.execute();
    return { blob: new Blob([target.buffer], { type: 'video/mp4' }), soundDropped };
  } catch (err) {
    if (err instanceof ConversionCanceledError || state.cancelled) return { cancelled: true };
    console.error(err);
    return { error: "Couldn't add the watermark to this video." };
  } finally {
    state.current = null;
    input.dispose();
  }
}

function setBusy(busy) {
  state.busy = busy;
  document.body.classList.toggle('is-busy', busy);
  els.settings.inert = busy;
  els.videoCard.inert = busy;
  els.progress.hidden = !busy;
  els.cancelBtn.hidden = !busy;
  els.ctaNote.hidden = busy;
  els.busyNote.hidden = !busy;
  els.progressBar.style.width = '0';
  if (busy) {
    els.startBtn.disabled = true;
    els.startBtn.textContent = 'Getting ready…';
  } else {
    refresh();
  }
}

async function start() {
  const { video } = state;
  if (state.busy || !video || !hasMark()) return;
  state.loadId++; // a video that is still opening must not replace this one
  state.cancelled = false;
  showNotice('');
  setBusy(true);
  await loadFont();
  const r = await exportVideo(video, (p) => {
    if (state.cancelled) return;
    els.progressBar.style.width = p * 100 + '%';
    els.startBtn.textContent = 'Adding watermark · ' + Math.floor(p * 100) + '%';
  });
  setBusy(false);
  if (r.cancelled) return;
  if (r.error) {
    showNotice(r.error);
    return;
  }
  showResult(video, r);
  trackEvent('video-watermarked', 'Video watermarked');
}

// --- Result ---
function clearResult() {
  if (!state.resultUrl) return;
  els.resultVideo.removeAttribute('src');
  els.resultVideo.load();
  els.downloadBtn.removeAttribute('href');
  URL.revokeObjectURL(state.resultUrl);
  state.resultUrl = null;
}

function showResult(video, r) {
  clearResult();
  state.resultUrl = URL.createObjectURL(r.blob);
  const name = video.name.replace(/\.[^.]+$/, '') + '-watermarked.mp4';
  els.resultVideo.src = state.resultUrl;
  els.resultName.textContent = name;
  els.resultDims.textContent = fmtTime(video.duration);
  els.downloadBtn.href = state.resultUrl;
  els.downloadBtn.download = name;
  els.sumBefore.textContent = fmtBytes(video.file.size);
  els.sumAfter.textContent = fmtBytes(r.blob.size);
  els.resultNote.hidden = !r.soundDropped;
  els.editView.hidden = true;
  els.doneView.hidden = false;
  window.scrollTo(0, 0);
}

function backToEdit() {
  clearResult();
  els.doneView.hidden = true;
  els.editView.hidden = false;
  window.scrollTo(0, 0);
}

function startOver() {
  closeVideo();
  backToEdit();
  refresh();
}

// --- Events ---
els.dropzone.addEventListener('click', () => els.fileInput.click());
els.replaceBtn.addEventListener('click', () => els.fileInput.click());
els.fileInput.addEventListener('change', (e) => {
  loadVideo(e.target.files[0]);
  e.target.value = '';
});
els.logoBtn.addEventListener('click', () => els.logoInput.click());
els.logoInput.addEventListener('change', (e) => {
  loadLogo(e.target.files[0]);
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
  if (!els.editView.hidden && !state.busy && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
});

els.seek.addEventListener('input', () => {
  update({ time: +els.seek.value });
  showFrame();
});
els.typeSeg.addEventListener('click', (e) => {
  const seg = e.target.closest('.seg');
  if (seg) update({ type: seg.dataset.type });
});
els.styleSeg.addEventListener('click', (e) => {
  const seg = e.target.closest('.seg');
  if (seg) update({ tiled: seg.dataset.style === 'tiled' });
});
els.textInput.addEventListener('input', () => {
  update({ text: els.textInput.value });
  loadFont();
});
els.swatches.addEventListener('click', (e) => {
  const swatch = e.target.closest('.swatch');
  if (swatch) update({ color: swatch.dataset.color });
});
els.colorInput.addEventListener('input', () => update({ color: els.colorInput.value }));
els.opacity.addEventListener('input', () => update({ opacity: +els.opacity.value }));
els.size.addEventListener('input', () => update({ sizes: { ...state.sizes, [state.type]: +els.size.value } }));
els.angle.addEventListener('input', () => update({ angle: +els.angle.value }));
els.position.addEventListener('change', () => update({ position: els.position.value }));

els.startBtn.addEventListener('click', start);
els.cancelBtn.addEventListener('click', () => {
  state.cancelled = true;
  els.startBtn.textContent = 'Cancelling…';
  if (state.current) state.current.cancel();
});
els.downloadBtn.addEventListener('click', () => trackEvent('watermarked-video-downloaded', 'Watermarked video downloaded'));
els.editBtn.addEventListener('click', backToEdit);
els.moreBtn.addEventListener('click', startOver);

if (!supported) {
  els.unsupported.hidden = false;
  els.dropzone.disabled = true;
}
// Browsers may restore old form values on reload; start from ours.
els.textInput.value = state.text;
els.opacity.value = state.opacity;
els.angle.value = state.angle;
els.position.value = state.position;
refresh();
loadFont();
