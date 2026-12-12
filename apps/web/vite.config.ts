import fs from 'node:fs';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vitest/config';

/**
 * Serves MathLive's KaTeX fonts from our own origin (`/mathlive/fonts/*`): from
 * node_modules in dev, emitted into the bundle on build. No CDN (FR-13, NFR).
 */
function mathliveAssets(): Plugin {
  const fontsDir = path.resolve(import.meta.dirname, 'node_modules/mathlive/fonts');
  const prefix = '/mathlive/fonts/';
  return {
    name: 'latexws:mathlive-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0] ?? '';
        if (!url.startsWith(prefix)) return next();
        const file = path.join(fontsDir, path.basename(url));
        if (!file.endsWith('.woff2') || !fs.existsSync(file)) return next();
        res.setHeader('Content-Type', 'font/woff2');
        fs.createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const name of fs.readdirSync(fontsDir)) {
        if (!name.endsWith('.woff2')) continue;
        this.emitFile({ type: 'asset', fileName: `mathlive/fonts/${name}`, source: fs.readFileSync(path.join(fontsDir, name)) });
      }
    },
  };
}

/**
 * Serves PDF.js runtime data from our own origin (`/pdfjs/{cmaps,standard_fonts,wasm,iccs}/*`):
 * from node_modules in dev, emitted into the bundle on build. Configured as
 * `cMapUrl` / `standardFontDataUrl` / `wasmUrl` / `iccUrl` in features/viewer/lib/pdfjs.ts.
 * No CDN (TRD §6, NFR-06 offline).
 */
function pdfjsAssets(): Plugin {
  const root = path.resolve(import.meta.dirname, 'node_modules/pdfjs-dist');
  const dirs = ['cmaps', 'standard_fonts', 'wasm', 'iccs'] as const;
  const types: Record<string, string> = {
    '.bcmap': 'application/octet-stream',
    '.pfb': 'application/octet-stream',
    '.ttf': 'font/ttf',
    '.wasm': 'application/wasm',
    '.js': 'text/javascript',
    '.icc': 'application/vnd.iccprofile',
  };
  const served = (name: string) => path.extname(name) in types;
  return {
    name: 'latexws:pdfjs-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0] ?? '';
        const match = /^\/pdfjs\/([a-z_]+)\/([^/]+)$/.exec(url);
        if (!match || !(dirs as readonly string[]).includes(match[1]!)) return next();
        const name = path.basename(match[2]!);
        const file = path.join(root, match[1]!, name);
        if (!served(name) || !fs.existsSync(file)) return next();
        res.setHeader('Content-Type', types[path.extname(name)]!);
        fs.createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const dir of dirs) {
        for (const name of fs.readdirSync(path.join(root, dir))) {
          if (!served(name)) continue;
          this.emitFile({ type: 'asset', fileName: `pdfjs/${dir}/${name}`, source: fs.readFileSync(path.join(root, dir, name)) });
        }
      }
    },
  };
}

const API_TARGET = process.env.LATEXWS_API_URL ?? 'http://127.0.0.1:8000';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    mathliveAssets(),
    pdfjsAssets(),
  ],
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, 'src') },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    // No CORS (ADR-0006): Vite would otherwise answer loopback origins (another local port)
    // with permissive Access-Control-* headers, also on proxied /api responses.
    cors: false,
    proxy: {
      // REST + WebSocket (events, LSP) share the /api prefix: same origin for the browser.
      // Host and Origin are forwarded unchanged; the API matches both exactly (ADR-0006).
      '/api': { target: API_TARGET, changeOrigin: false, ws: true },
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
    cors: false,
    proxy: { '/api': { target: API_TARGET, changeOrigin: false, ws: true } },
  },
  build: {
    target: 'es2023',
    sourcemap: true,
    rollupOptions: {
      // A circular chunk (e.g. react <-> radix) breaks module init order at runtime
      // ("Cannot set properties of undefined"): fail the build instead of shipping a blank page.
      onwarn(warning, warn) {
        if (warning.code === 'CIRCULAR_CHUNK') throw new Error(warning.message);
        warn(warning);
      },
      output: {
        // Stable vendor chunks: better caching, keeps every chunk < 500 kB.
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('pdfjs-dist')) return 'pdfjs';
          if (/[\\/]mathlive[\\/]/.test(id)) return 'mathlive'; // lazy: only loaded by the equation dialog
          if (/@codemirror|@lezer|crelt|style-mod|w3c-keyname/.test(id)) return 'codemirror';
          // Package roots only: `@floating-ui/react-dom` must not land in the react chunk.
          if (/node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return 'react';
          if (id.includes('@tanstack')) return 'tanstack';
          if (/radix-ui|@radix-ui|@floating-ui|react-remove-scroll|aria-hidden/.test(id)) return 'radix';
          return 'vendor';
        },
      },
    },
  },
  worker: { format: 'es' },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
    // jsdom + user-event component tests take ~1-3 s on a quiet machine; the 5 s default
    // made them time out on loaded hosts (seen while perf measurements ran in parallel).
    testTimeout: 15_000,
  },
});
