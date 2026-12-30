# Watermarkin

A simple, privacy-first web app for adding a watermark to any image or video, for compressing images and videos in bulk, and for editing PDFs — right in your browser. **Nothing is ever uploaded.** Every pixel is processed locally using the Canvas API, so your images never leave your device.

🔗 **Live app:** [watermarkin.my.id](https://watermarkin.my.id/)

## Features

### Watermark

- **Drag-and-drop or click to upload** an image (PNG, JPG, WEBP)
- **Live preview** — the watermark updates instantly as you adjust any setting
- **Custom watermark text**
- **Color** — quick swatches plus a full custom color picker
- **Opacity** control (0–100%)
- **Size** control (relative to the image, so it scales to any resolution)
- **Two styles:**
  - **Tiled** — text repeated across the whole image at an angle
  - **Single** — one watermark, with selectable position (center, corners, bottom-center)
- **Rotation** control (−90° to 90°)
- **One-click download** of the watermarked image as a PNG
- **100% client-side** — no uploads, no servers, no tracking
- **Responsive** — works on desktop, tablet, and mobile

### Watermark video

- **Text or image watermark** — type your own text, or use a logo (PNG, JPG, WEBP; transparency is kept)
- **MP4, MOV, WEBM, and MKV** input, one video at a time
- **Live preview** — scrub to any moment of the video and see the watermark on it
- **Color** (text), **opacity**, **size**, **rotation**, **tiled or single** style, and **position**
- **Sound is kept**, and the resolution stays the same
- **MP4 output** — play the result in the page, go back to tweak it, or download

> Needs a browser with WebCodecs, like the video compressor below.

### Compress

- **Batch upload** — drag-and-drop or pick as many PNG, JPG, and WEBP images as you like
- **Live size estimates** — every file shows its original size and estimated compressed size before you start
- **Compression levels** — High, Medium, Low, or a Manual quality slider, each with its estimated total and % saved
- **Output format** — keep each image's original format, or convert everything to JPG or WEBP
- **Results screen** — per-file download, **Download all (.zip)**, and a before/after summary
- **Never bigger** — if re-encoding in the same format wouldn't help, the original file is passed through untouched
- **Nothing stored** — compressed images live only in the open tab and are cleared when you leave

> PNG is a lossless format, so PNGs only shrink when converted to JPG or WEBP. Re-encoding also strips metadata such as EXIF and GPS location.

### Convert (PNG → JPG, JPG → PNG, PNG/JPG → WEBP, HEIC → JPG/PNG)

- **Four conversions** — PNG to JPG, JPG to PNG, PNG and JPG to WEBP, or HEIC (iPhone photos) to JPG or PNG
- **Batch upload** — drag-and-drop or pick as many images as you like
- **Background color** (to JPG) — transparent areas are filled with white, black, a preset swatch, or any custom color
- **Quality** slider (to JPG and WEBP, 10–100%)
- **White to transparent** (to PNG and WEBP, optional) — remove the white around the subject or all white, with a tolerance slider and a live preview; edges are smoothed so no white halo is left
- **Results screen** — per-file download, **Download all (.zip)**, and a before/after size summary

> Saving WEBP needs a browser that can encode it, such as Chrome, Edge, or Firefox. Safari can't, so the WEBP option is turned off there.

> Safari opens HEIC natively. Other browsers use the bundled libheif decoder (about 2 MB), loaded only when a HEIC image is added.

### Video (compress)

- **Batch upload** — drag-and-drop or pick MP4, MOV, WEBM, or MKV videos
- **Live size estimates** per video and per compression level (High, Medium, Low)
- **Max resolution** — keep the original, or scale down to 1080p, 720p, or 480p (never upscaled)
- **Sound** — keep it or remove it
- **MP4 output** — H.264 + AAC where the browser supports it, encoded with the browser's built-in WebCodecs (hardware-accelerated where available)
- **Results screen** — per-file download, **Download all (.zip)**, and a before/after summary

> Needs a browser with WebCodecs: recent Chrome, Edge, Safari (16.4+), or Firefox (130+).

### PDF editor

- **Edit text** — click a line of text in the PDF and retype it
- **Add** text, drawings or a signature, highlights, covers, and images (PNG, JPG, WEBP)
- **Pages** — reorder, rotate, duplicate, delete, add a blank page, or add the pages of another PDF
- **Undo and redo**, zoom, and page thumbnails
- **Deleted pages are really gone** — their content is removed from the saved file, not just hidden

> Edited lines are redrawn in a similar built-in font (sans, serif, or mono), and the original text stays in the file under a cover. The same goes for the Cover tool: it hides content but doesn't remove it, so don't use it for secrets.

> Password-protected PDFs can't be edited, and scanned pages have no text to edit.

## Privacy

This app does not store, transmit, or upload any user data — all image and video processing happens locally in your browser via the HTML5 Canvas and WebCodecs APIs. You can use it with sensitive files with confidence.

The site uses [GoatCounter](https://www.goatcounter.com/) for privacy-friendly analytics (cookieless, no personal data collected) to measure basic usage like pageviews and downloads — it never has access to your images.

## Technologies Used

- HTML
- CSS
- JavaScript (Canvas API)
- [client-zip](https://github.com/Touffy/client-zip) (MIT) — vendored in `vendor/` for building the .zip download in the browser
- [Mediabunny](https://mediabunny.dev/) (MPL-2.0) — vendored in `vendor/` for reading, re-encoding, and writing video with WebCodecs
- [libheif-js](https://github.com/catdad-experiments/libheif-js) (LGPL-3.0) — vendored in `vendor/` for opening HEIC images where the browser can't
- [PDF.js](https://mozilla.github.io/pdf.js/) (Apache-2.0) — vendored in `vendor/pdfjs/` for showing PDF pages
- [pdf-lib](https://pdf-lib.js.org/) (MIT) — vendored in `vendor/` for writing PDFs
- Vite (development and build)
- Google Fonts (Bricolage Grotesque, Hanken Grotesk, JetBrains Mono)

## How to Run the Project

1. Clone this repository or download the files.
2. Open a terminal and navigate to the project folder.
3. Install dependencies:
   ```sh
   npm install
   ```
4. Start the development server:
   ```sh
   npm run dev
   ```
5. Open the provided localhost URL in your browser.
6. To build for production:
   ```sh
   npm run build
   ```
7. To preview the production build:
   ```sh
   npm run preview
   ```

## File Structure

```
watermark-web/
│-- index.html       # Watermark tool
│-- watermark-video.html # Video watermark tool
│-- compress.html    # Compress tool
│-- convert.html     # Convert tool (PNG, JPG, WEBP, HEIC)
│-- video.html       # Video compress tool
│-- pdf.html         # PDF editor
│-- styles.css       # Styling for all tools
│-- app.js           # Watermarking logic (Canvas API)
│-- watermark-video.js   # Video watermarking logic (WebCodecs via Mediabunny)
│-- compress.js      # Compression logic (Canvas API)
│-- convert.js       # Image conversion logic (Canvas API)
│-- heic.js          # Loads the HEIC decoder when it's needed
│-- heic-worker.js   # HEIC decoding in a Web Worker (libheif)
│-- cutout.js        # White-to-transparent pixel logic
│-- video.js         # Video compression logic (WebCodecs via Mediabunny)
│-- pdf-editor.js    # PDF editor interface (PDF.js)
│-- pdf-export.js    # Writes the edits into the PDF (pdf-lib)
│-- vendor/          # Third-party code (client-zip, Mediabunny, libheif, PDF.js, pdf-lib)
│-- favicon.svg      # App icon
│-- og-image.png     # Social share preview image (Watermark)
│-- og-compress.png  # Social share preview image (Compress)
│-- CNAME            # Custom domain for GitHub Pages
│-- package.json     # Project dependencies and scripts
│-- README.md        # Project documentation
```

## Links

- Live App: [Watermarkin](https://watermarkin.my.id/)
- Repository: [GitHub — watermark-web](https://github.com/elizajasin/watermark-web)

## License

This project is open-source and free to use.
