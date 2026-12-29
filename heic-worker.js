// Decodes HEIC images off the main thread, for browsers that can't open them natively.
import libheif from './vendor/libheif.js';

const heif = libheif();

function includes(bytes, pattern) {
  for (let i = bytes.indexOf(pattern[0]); i !== -1; i = bytes.indexOf(pattern[0], i + 1)) {
    if (pattern.every((b, j) => bytes[i + j] === b)) return true;
  }
  return false;
}

// libheif returns raw pixels without their color profile. iPhone photos use Display P3,
// and would come out dull if those pixels were read as sRGB.
const chars = (text) => [...text].map((c) => c.charCodeAt(0));
const P3_ICC_NAME = [...'Display P3'].flatMap((c) => [0, c.charCodeAt(0)]); // UTF-16
const P3_NCLX = [...chars('colrnclx'), 0, 12];
function colorSpaceOf(bytes) {
  const header = bytes.subarray(0, 1048576);
  return includes(header, P3_ICC_NAME) || includes(header, P3_NCLX) ? 'display-p3' : 'srgb';
}

async function decode(file, sizeOnly) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const images = new heif.HeifDecoder().decode(bytes);
  try {
    const image = images.find((it) => it.is_primary()) || images[0];
    if (!image) throw new Error('No image found');
    const width = image.get_width();
    const height = image.get_height();
    if (sizeOnly) return { width, height };
    const pixels = new ImageData(width, height, { colorSpace: colorSpaceOf(bytes) });
    await new Promise((resolve, reject) => {
      image.display(pixels, (ok) => (ok ? resolve() : reject(new Error('Could not decode HEIC'))));
    });
    return await createImageBitmap(pixels);
  } finally {
    for (const image of images) image.free();
  }
}

// One at a time: a decoded photo takes a lot of memory.
let queue = Promise.resolve();
self.addEventListener('message', ({ data: { id, file, sizeOnly } }) => {
  queue = queue.then(async () => {
    try {
      const image = await decode(file, sizeOnly);
      self.postMessage({ id, image }, sizeOnly ? [] : [image]);
    } catch (err) {
      self.postMessage({ id, error: String(err) });
    }
  });
});
