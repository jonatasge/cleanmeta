# CleanMeta — Local Metadata & AI Signature Remover

A **100% static** web application built with **Vite + TypeScript** that inspects and strips metadata and AI provenance signatures (**C2PA, JUMBF, UUID, EXIF, XMP, IPTC, and AI generator prompts**) from **photos and videos in a single interface**, running entirely inside the user's browser with zero server uploads.

Designed to run on **GitHub Pages (including free accounts)** and **any static file server**, with no backend and **without requiring `COOP`/`COEP` HTTP headers (`SharedArrayBuffer`)**.

---

## Architecture

```mermaid
flowchart LR
    Drop["Unified & Full-Page Dropzone\n(Photos + Videos)"] --> Scanner["src/core/c2pa-scanner.ts\nBinary Inspector"]
    Drop --> ImgClean["src/core/image-cleaner.ts\nJPEG/PNG/WebP Lossless\n+ Canvas Fallback"]
    Drop --> VidClean["src/core/video-cleaner.ts\nTier 1: ISO BMFF Lossless (MP4/MOV)\nTier 2: FFmpeg.wasm Single-Thread (-c copy)"]
    VidClean --> FFmpegSvc["src/services/ffmpeg-loader.ts\nLazy Load + Cache API + CDN Fallback"]
    ImgClean --> Scanner
    VidClean --> Scanner
    Scanner --> UI["src/ui/\nBefore/After Queue + Inspector Modal"]
    UI --> Zip["src/services/zip-exporter.ts\nBatch Export (.zip STORE)"]
```

### Folder Structure

```text
cleanmeta/
├── .github/workflows/deploy.yml  # CI (typecheck + tests + build) and GitHub Pages deploy
├── src/
│   ├── core/
│   │   ├── binary-utils.ts       # Endian helpers, UUID formatting, CRC32, and output naming
│   │   ├── c2pa-scanner.ts       # Binary inspector for JPEG, PNG, WebP, MP4/MOV/AVIF, WebM/MKV
│   │   ├── image-cleaner.ts      # Lossless binary stripper (JPEG/PNG/WebP) + Canvas fallback
│   │   └── video-cleaner.ts      # Tier 1 ISO BMFF lossless (stco/co64 patching) + Tier 2 FFmpeg.wasm (-c copy)
│   ├── services/
│   │   ├── ffmpeg-loader.ts      # Lazy load, Cache Storage API, progress, and serialized queue
│   │   ├── preferences.ts        # User preferences persisted in localStorage
│   │   └── zip-exporter.ts       # Batch .zip export (JSZip STORE) with filename deduplication
│   ├── types/
│   │   └── media.ts              # TypeScript contracts and interfaces
│   ├── ui/
│   │   ├── app.ts                # Main application controller and batch actions
│   │   ├── dropzone.ts           # Unified photo/video dropzone + full-page drag-and-drop overlay
│   │   ├── media-card.ts         # File queue row with preview, status, before/after diff, and actions
│   │   └── inspector-modal.ts    # Detailed modal of detected, removed, and remaining tags
│   ├── styles/main.css           # Responsive Obsidian + AmberLux design system
│   └── main.ts                   # Entry point
├── tests/                        # Vitest unit tests (scanner, image/video cleaners, zip, preferences)
├── vite.config.ts                # Relative base path + automatic @ffmpeg/core copy to dist/ffmpeg/
└── vitest.config.ts
```

---

## Supported Formats & Signatures

| Format | Detected / Stripped Metadata & Signatures | Cleaning Strategy |
| :--- | :--- | :--- |
| **JPEG** | `APP11` (C2PA / JUMBF), `APP1` (EXIF + GPS detection, Adobe XMP / Extended XMP), `APP13` (IPTC/Photoshop), `COM`, proprietary `APP` segments, and trailing bytes after `EOI` | **Lossless** binary parser (no recompression); preserves `APP2 ICC_PROFILE` and `APP14` by default |
| **PNG** | `caBX` (official C2PA chunk), `eXIf` (incl. GPS), `iTXt` (XMP), `tEXt`/`zTXt` (Stable Diffusion / ComfyUI / Automatic1111 prompts), `tIME`, and trailing bytes after `IEND` | **Lossless** binary parser; preserves color profile chunks (`iCCP`, `sRGB`, `gAMA`, `cHRM`) by default |
| **WebP** | `EXIF`, `XMP `, `JUMB`, `C2PA`, and non-visual chunks | **Lossless** binary parser updating `VP8X` feature flags and `RIFF` size header |
| **AVIF / Other images** | ISO BMFF boxes (`uuid`, `jumb`, `meta`) | Local browser **Canvas** re-encoding |
| **MP4 / MOV / M4V** | `uuid` boxes (C2PA UUID `d8fec3d6-...`, Adobe XMP UUID `be7acfcb-...`, custom `uuid`), `jumb`, `c2pa`, `udta`, `meta`, `ilst`, `XMP_`, GPS `©xyz`, encoder `©too` | **Tier 1:** Pure TypeScript **ISO BMFF lossless** stripper (patches `stco`/`co64` offsets without downloading FFmpeg). **Tier 2:** `FFmpeg.wasm` single-thread (`-c copy -map_metadata -1`) for fragmented MP4 or complex layouts |
| **WebM / MKV** | EBML `Tags`, `Info` (`MuxingApp`, `WritingApp`, `Title`), `Attachments` | **Tier 2:** `FFmpeg.wasm` single-thread (`-map 0:v? -map 0:a? -map 0:s? -map_metadata -1 -c copy`) without recompression |

### How Video Processing Works on GitHub Pages Without COOP/COEP Headers

GitHub Pages and most static hosts do not allow setting custom `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` headers, which disables `SharedArrayBuffer`.

To guarantee full compatibility:
1. Images and standard MP4/MOV files are cleaned in **pure TypeScript** (instant, zero WASM download).
2. When a video requires FFmpeg remuxing (e.g., WebM, MKV, or fragmented MP4), the app lazy-loads **`@ffmpeg/core` single-thread** (which does **not** require `SharedArrayBuffer`) and runs `-c copy` (stream copy without re-encoding video/audio).
3. During `npm run build`, `ffmpeg-core.js` and `ffmpeg-core.wasm` are automatically copied from `node_modules/@ffmpeg/core` into `dist/ffmpeg/` (avoiding large binaries in Git) and cached in the browser via the **Cache Storage API**, with automatic fallback to jsDelivr CDN if needed.

---

## Real Limitations

1. **Invisible pixel/audio watermarks are NOT removed**:
   Technologies such as **Google DeepMind SynthID**, **Meta Stable Signature / Video Seal**, **Tree-Ring**, or steganography embed signals directly inside pixels or frequency domains. Stripping container metadata (C2PA, EXIF, XMP, UUID) **does not remove** imperceptible watermarks.
2. **Perceptual fingerprints and external registries**:
   If a platform stores a perceptual hash (pHash/PDQ) of an image or video in an external database, removing metadata does not prevent visual matching.
3. **Codec bitstream metadata (H.264/HEVC SEI/VUI)**:
   Stream copy (`-c copy`) preserves video frames verbatim to avoid quality loss and browser slowdowns. Metadata embedded inside codec-level SEI NAL units may remain without bitstream filtering or re-encoding.
4. **Browser memory limits for very large videos**:
   Because all processing happens locally in RAM (and inside the single-thread WebAssembly heap when FFmpeg.wasm is invoked), very large videos (e.g. >300–500 MB) may hit memory limits on mobile devices or constrained tabs.

---

## Running Locally

Prerequisites: **Node.js 20+** and **npm**.

```bash
# 1. Install dependencies
npm install

# 2. Start development server
npm run dev

# 3. Run typecheck and unit tests
npm run typecheck
npm test

# 4. Build static production bundle into dist/
npm run build

# 5. Preview the static production build locally
npm run preview
```

---

## Deployment (GitHub Pages Free Tier or Any Static Server)

### Option 1 — Automatic GitHub Pages Deploy (Free Account)

On GitHub Free accounts, **GitHub Actions + GitHub Pages** works out-of-the-box for **public repositories**:

1. Push the repository to a **public** GitHub repo on branch `main`.
2. Go to **Settings → Pages**.
3. Under **Build and deployment → Source**, select **GitHub Actions**.
4. Every push to `main` (or manual trigger in *Actions*) runs `.github/workflows/deploy.yml` (`typecheck`, `vitest`, `vite build`) and publishes `dist/` automatically.

### Option 2 — Any Static File Server (No CI/CD Required)

Because `vite.config.ts` uses `base: './'` (relative asset paths) and bundles `dist/ffmpeg/ffmpeg-core.{js,wasm}` at build time:

```bash
npm run build
```

Upload the contents of **`dist/`** to any static host (Nginx, Apache, Caddy, Cloudflare Pages, Netlify, Vercel, Amazon S3, etc.) with zero backend and zero custom COOP/COEP headers.
