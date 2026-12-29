// Runs heic-worker.js, which is only loaded once a HEIC image needs it.
let worker = null;
let lastId = 0;
const waiting = new Map();

function startWorker() {
  worker = new Worker(new URL('./heic-worker.js', import.meta.url), { type: 'module' });
  worker.addEventListener('message', ({ data: { id, image, error } }) => {
    const { resolve, reject } = waiting.get(id);
    waiting.delete(id);
    if (error) reject(new Error(error));
    else resolve(image);
  });
  // The decoder failed to load or crashed: give up on what's waiting, start fresh next time.
  worker.addEventListener('error', () => {
    worker.terminate();
    worker = null;
    for (const { reject } of waiting.values()) reject(new Error('HEIC decoder failed'));
    waiting.clear();
  });
}

// Resolves to an ImageBitmap, or to just { width, height } (much faster) with sizeOnly.
export function decodeHeic(file, sizeOnly = false) {
  if (!worker) startWorker();
  return new Promise((resolve, reject) => {
    const id = ++lastId;
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, file, sizeOnly });
  });
}
