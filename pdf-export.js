// Writes the edits of the PDF editor into a real PDF (via pdf-lib).
import {
  PDFDocument,
  PDFPage,
  PDFName,
  PDFRef,
  PDFDict,
  PDFArray,
  PDFStream,
  StandardFonts,
  BlendMode,
  LineCapStyle,
  LineJoinStyle,
  rgb,
  degrees,
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
  setLineJoin,
} from './vendor/pdf-lib.js';

const FONTS = {
  sans: ['Helvetica', 'HelveticaBold', 'HelveticaOblique', 'HelveticaBoldOblique'],
  serif: ['TimesRoman', 'TimesRomanBold', 'TimesRomanItalic', 'TimesRomanBoldItalic'],
  mono: ['Courier', 'CourierBold', 'CourierOblique', 'CourierBoldOblique'],
};
const INHERITED = ['Resources', 'MediaBox', 'CropBox', 'Rotate'].map((key) => PDFName.of(key));

const open = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });

// Throws when this file can be shown but not edited (for example, when it's encrypted).
export async function checkEditable(bytes) {
  (await open(bytes)).getPages();
}

// --- Geometry ---
// Matrices are [a, b, c, d, e, f], as in PDF. multiply(m, n) applies n first.
const multiply = (m, n) => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
function invert([a, b, c, d, e, f]) {
  const det = a * d - b * c;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}
// From an item's own box (origin bottom left, y up) to the coordinates of the PDF page.
function itemMatrix(page, item) {
  const rad = (item.rot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const place = [cos, sin, -sin, cos, item.cx, item.cy];
  const flip = [1, 0, 0, -1, -item.w / 2, item.h / 2];
  return multiply(invert(page.matrix), multiply(place, flip));
}

function toRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return rgb((n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

// --- Page tree ---
// Forgets pages that were deleted, together with the form fields on them, so that
// nothing of them stays behind in the saved file.
function dropPages(doc, pages) {
  const { context } = doc;
  const gone = new Set();
  for (const page of pages) {
    const annots = page.node.Annots();
    for (const ref of annots ? annots.asArray() : []) if (ref instanceof PDFRef) gone.add(ref);
    gone.add(page.ref);
  }
  const visited = new Set();
  const prune = (list) => {
    for (let i = list.size() - 1; i >= 0; i--) {
      const ref = list.get(i);
      const field = context.lookup(ref);
      if (!gone.has(ref) && field instanceof PDFDict && !visited.has(field)) {
        visited.add(field);
        const kids = field.lookup(PDFName.of('Kids'));
        if (kids instanceof PDFArray && kids.size()) {
          prune(kids);
          if (!kids.size() && ref instanceof PDFRef) gone.add(ref);
        }
      }
      if (gone.has(ref)) list.remove(i);
    }
  };
  const form = doc.catalog.lookup(PDFName.of('AcroForm'));
  const fields = form instanceof PDFDict && form.lookup(PDFName.of('Fields'));
  if (fields instanceof PDFArray) prune(fields);
  for (const ref of gone) context.delete(ref);
}

function setPages(doc, pages) {
  const rootRef = doc.catalog.get(PDFName.of('Pages'));
  const root = doc.context.lookup(rootRef, PDFDict);
  for (const page of pages) page.node.set(PDFName.of('Parent'), rootRef);
  root.set(PDFName.of('Kids'), doc.context.obj(pages.map((page) => page.ref)));
  root.set(PDFName.of('Count'), doc.context.obj(pages.length));
}

// pdf-lib writes every object it knows, used or not. Keep only what the document still uses.
function removeUnused({ context }) {
  const used = new Set();
  const { Root, Info, ID } = context.trailerInfo;
  const queue = [Root, Info, ID];
  while (queue.length) {
    const value = queue.pop();
    if (value instanceof PDFRef) {
      if (used.has(value)) continue;
      used.add(value);
      queue.push(context.lookup(value));
    } else if (value instanceof PDFDict) {
      for (const [, entry] of value.entries()) queue.push(entry);
    } else if (value instanceof PDFArray) {
      for (const entry of value.asArray()) queue.push(entry);
    } else if (value instanceof PDFStream) {
      queue.push(value.dict);
    }
  }
  for (const [ref] of context.enumerateIndirectObjects()) if (!used.has(ref)) context.delete(ref);
}

function clonePage(doc, page) {
  const node = page.node.clone(doc.context);
  const contents = node.Contents();
  if (contents instanceof PDFArray) node.set(PDFName.of('Contents'), contents.clone(doc.context));
  return PDFPage.of(node, doc.context.register(node), doc);
}

async function assemble(sources, pages) {
  // The first PDF that is still in use is edited in place, which keeps its form fields and bookmarks.
  const mainId = pages.find((page) => page.source !== null)?.source;
  const doc = mainId === undefined ? await PDFDocument.create() : await open(sources.get(mainId).bytes);
  const originals = new Map();

  for (const id of new Set(pages.map((page) => page.source))) {
    if (id === null) continue;
    const wanted = new Set(pages.filter((page) => page.source === id).map((page) => page.index));
    const from = id === mainId ? doc : await open(sources.get(id).bytes);
    const all = from.getPages();
    for (const page of all) {
      for (const key of INHERITED) {
        const value = page.node.getInheritableAttribute(key);
        if (value) page.node.set(key, value);
      }
    }
    dropPages(from, all.filter((_, i) => !wanted.has(i)));
    const indices = [...wanted];
    const kept = from === doc ? indices.map((i) => all[i]) : await doc.copyPages(from, indices);
    indices.forEach((index, i) => originals.set(id + ':' + index, kept[i]));
  }

  const seen = new Set();
  const result = pages.map((page) => {
    if (page.source === null) {
      const blank = PDFPage.create(doc);
      blank.setSize(page.w, page.h);
      return blank;
    }
    const key = page.source + ':' + page.index;
    const original = originals.get(key);
    if (seen.has(key)) return clonePage(doc, original);
    seen.add(key);
    return original;
  });
  setPages(doc, result);
  return { doc, result };
}

// --- Drawing ---
// helpers: { assets, baseline(item), lineHeight, inkPath(item), rasterize(item) }
export async function exportPdf(sources, pages, helpers) {
  const { doc, result } = await assemble(sources, pages);
  const fonts = new Map();
  const images = new Map();

  const fontFor = async (item) => {
    const name = FONTS[item.font][(item.bold ? 1 : 0) + (item.italic ? 2 : 0)];
    if (!fonts.has(name)) fonts.set(name, await doc.embedFont(StandardFonts[name]));
    return fonts.get(name);
  };
  const imageFor = async (id) => {
    if (!images.has(id)) {
      const { bytes, type } = helpers.assets.get(id);
      images.set(id, await (type === 'image/jpeg' ? doc.embedJpg(bytes) : doc.embedPng(bytes)));
    }
    return images.get(id);
  };

  async function drawText(page, item) {
    const lines = item.text.replace(/\t/g, '    ').split('\n');
    const font = await fontFor(item);
    try {
      for (const line of lines) font.encodeText(line);
    } catch {
      // The built-in PDF fonts only cover Western European letters. Draw anything else as a picture.
      const image = await doc.embedPng(await helpers.rasterize(item));
      page.drawImage(image, { x: 0, y: 0, width: item.w, height: item.h });
      return;
    }
    const baseline = helpers.baseline(item);
    lines.forEach((line, i) => {
      if (!line) return;
      const y = item.h - (i * helpers.lineHeight + baseline) * item.size;
      page.drawText(line, { x: 0, y, size: item.size, font, color: toRgb(item.color) });
    });
  }

  for (let i = 0; i < pages.length; i++) {
    const info = pages[i];
    const page = result[i];
    if (info.turn) page.setRotation(degrees((info.rotate + info.turn) % 360));
    for (const item of info.items) {
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...itemMatrix(info, item)));
      const box = { x: 0, y: 0, width: item.w, height: item.h };
      if (item.type === 'text') {
        await drawText(page, item);
      } else if (item.type === 'cover') {
        page.drawRectangle({ ...box, color: toRgb(item.color) });
      } else if (item.type === 'highlight') {
        page.drawRectangle({ ...box, color: toRgb(item.color), blendMode: BlendMode.Multiply });
      } else if (item.type === 'image') {
        page.drawImage(await imageFor(item.asset), box);
      } else if (item.type === 'ink') {
        page.pushOperators(setLineJoin(LineJoinStyle.Round));
        page.drawSvgPath(helpers.inkPath(item), {
          x: 0,
          y: item.h,
          borderColor: toRgb(item.color),
          borderWidth: item.stroke,
          borderLineCap: LineCapStyle.Round,
        });
      }
      page.pushOperators(popGraphicsState());
    }
  }

  await doc.flush();
  removeUnused(doc);
  const bytes = await doc.save({ updateFieldAppearances: false, addDefaultPage: false });
  return new Blob([bytes], { type: 'application/pdf' });
}
