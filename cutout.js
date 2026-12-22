// Cutout — turns a white background transparent, in place, on raw RGBA pixels.

const REMOVED = 1;
const EDGE = 2;
const EDGE_RADIUS = 2; // how far from the background a pixel can still be blended with white
const CORE_RADIUS = 3; // how far to look for the object's own, unblended color

// Marks the near-white pixels that connect to the image border (scanline flood fill).
function floodFromBorder(dist, mask, w, h, limit) {
  const stack = [];
  const open = (i) => mask[i] === 0 && dist[i] <= limit;
  for (let x = 0; x < w; x++) stack.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) stack.push(y * w, y * w + w - 1);

  while (stack.length) {
    const seed = stack.pop();
    if (!open(seed)) continue;
    const rowStart = seed - (seed % w);
    const rowEnd = rowStart + w - 1;
    let left = seed;
    let right = seed;
    while (left > rowStart && open(left - 1)) left--;
    while (right < rowEnd && open(right + 1)) right++;
    mask.fill(REMOVED, left, right + 1);
    for (const offset of [-w, w]) {
      const from = left + offset;
      if (from < 0 || from >= w * h) continue;
      let inRun = false;
      for (let i = from; i <= right + offset; i++) {
        const isOpen = open(i);
        if (isOpen && !inRun) stack.push(i);
        inRun = isOpen;
      }
    }
  }
}

/**
 * @param {ImageData} image      modified in place
 * @param {number} tolerance     0–100, how far from pure white still counts as white
 * @param {boolean} everywhere   true: all white; false: only white connected to the image border
 * @returns {boolean} whether any white was removed
 */
export function removeWhite(image, tolerance, everywhere) {
  const { data, width: w, height: h } = image;
  const n = w * h;
  const limit = Math.round((tolerance / 100) * 255);
  const dist = new Uint8Array(n); // distance from white; already-transparent pixels count as white
  const mask = new Uint8Array(n);

  for (let i = 0, p = 0; i < n; i++, p += 4) {
    dist[i] = data[p + 3] === 0 ? 0 : 255 - Math.min(data[p], data[p + 1], data[p + 2]);
    if (everywhere && dist[i] <= limit) mask[i] = REMOVED;
  }
  if (!everywhere) floodFromBorder(dist, mask, w, h, limit);

  // Clear the background, and note the object pixels right next to it.
  let removed = false;
  for (let i = 0; i < n; i++) {
    if (mask[i] !== REMOVED || data[i * 4 + 3] === 0) continue; // was transparent to begin with
    removed = true;
    data[i * 4 + 3] = 0;
    const x = i % w;
    const y = (i - x) / w;
    const onBoundary =
      (x > 0 && mask[i - 1] !== REMOVED) ||
      (x < w - 1 && mask[i + 1] !== REMOVED) ||
      (y > 0 && mask[i - w] !== REMOVED) ||
      (y < h - 1 && mask[i + w] !== REMOVED);
    if (!onBoundary) continue;
    for (let yy = Math.max(0, y - EDGE_RADIUS); yy <= Math.min(h - 1, y + EDGE_RADIUS); yy++) {
      for (let xx = Math.max(0, x - EDGE_RADIUS); xx <= Math.min(w - 1, x + EDGE_RADIUS); xx++) {
        const j = yy * w + xx;
        if (mask[j] === 0) mask[j] = EDGE;
      }
    }
  }

  // Edge pixels are a mix of object and white. Estimate how much is object from the
  // strongest nearby color, then take the white out so no pale halo is left behind.
  for (let i = 0; i < n; i++) {
    if (mask[i] !== EDGE) continue;
    const x = i % w;
    const y = (i - x) / w;
    let core = dist[i];
    for (let yy = Math.max(0, y - CORE_RADIUS); yy <= Math.min(h - 1, y + CORE_RADIUS); yy++) {
      for (let xx = Math.max(0, x - CORE_RADIUS); xx <= Math.min(w - 1, x + CORE_RADIUS); xx++) {
        const j = yy * w + xx;
        if (mask[j] !== REMOVED && dist[j] > core) core = dist[j];
      }
    }
    if (core === 0 || core === dist[i]) continue;
    const alpha = dist[i] / core;
    const p = i * 4;
    for (let c = p; c < p + 3; c++) data[c] = 255 - (255 - data[c]) / alpha; // clamped to 0–255
    data[p + 3] = Math.round(alpha * data[p + 3]);
  }
  return removed;
}
