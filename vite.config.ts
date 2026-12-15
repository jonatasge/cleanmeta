import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ffmpegCoreDir = path.resolve(__dirname, 'node_modules/@ffmpeg/core/dist/esm');
const ffmpegFiles = ['ffmpeg-core.js', 'ffmpeg-core.wasm'] as const;

/**
 * Serves @ffmpeg/core single-thread assets in dev mode and copies them
 * to dist/ffmpeg/ during production builds so GitHub Pages and any static
 * file server can serve them same-origin without committing binaries to git.
 */
function copyFfmpegCorePlugin(): Plugin {
  return {
    name: 'copy-ffmpeg-core-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const cleanUrl = (req.url ?? '').split('?')[0];
        const match = cleanUrl.match(/\/ffmpeg\/(ffmpeg-core\.(?:js|wasm))$/);
        if (!match) {
          next();
          return;
        }
        const fileName = match[1];
        if (!fileName) {
          next();
          return;
        }
        const filePath = path.join(ffmpegCoreDir, fileName);
        if (!fs.existsSync(filePath)) {
          next();
          return;
        }
        res.setHeader(
          'Content-Type',
          fileName.endsWith('.wasm') ? 'application/wasm' : 'text/javascript; charset=utf-8'
        );
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        fs.createReadStream(filePath).pipe(res);
      });
    },
    closeBundle() {
      const outDir = path.resolve(__dirname, 'dist/ffmpeg');
      if (!fs.existsSync(ffmpegCoreDir)) {
        return;
      }
      fs.mkdirSync(outDir, { recursive: true });
      for (const fileName of ffmpegFiles) {
        const src = path.join(ffmpegCoreDir, fileName);
        const dest = path.join(outDir, fileName);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, dest);
        }
      }
    },
  };
}

export default defineConfig({
  base: process.env.VITE_BASE_PATH || './',
  plugins: [copyFfmpegCorePlugin()],
  css: {
    postcss: {
      plugins: [],
    },
  },
  optimizeDeps: {
    exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'],
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
