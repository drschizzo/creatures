import { defineConfig, type Plugin } from 'vite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Dev-only endpoints: store reference frames (/__ref) and captured renders (/__capture).
 *
 * Reference frames (POST /__ref?name=foo, body = JPEG data URL)
 * into public/ref, used by the comparison overlay. Names are restricted to [a-z0-9-].
 */
function referenceFrames(): Plugin {
  return {
    name: 'reference-frames',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__ref', (req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        if (req.method === 'OPTIONS') return res.end();
        const name = new URL(req.url ?? '', 'http://x').searchParams.get('name') ?? '';
        if (req.method !== 'POST' || !/^[a-z0-9-]{1,40}$/.test(name)) {
          res.statusCode = 400;
          return res.end('bad request');
        }
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const body = Buffer.concat(chunks).toString();
          const b64 = body.replace(/^data:image\/jpeg;base64,/, '');
          const dir = resolve(__dirname, 'public/ref');
          mkdirSync(dir, { recursive: true });
          writeFileSync(resolve(dir, `${name}.jpg`), Buffer.from(b64, 'base64'));
          res.end('ok');
        });
      });
      // Renders captured from the page (creatureDebug.capture('crest')) land in captures/<name>.png,
      // to be compared with the reference frame by tools/compare.py.
      server.middlewares.use('/__capture', (req, res) => {
        const name = new URL(req.url ?? '', 'http://x').searchParams.get('name') ?? '';
        if (req.method !== 'POST' || !/^[a-z0-9-]{1,40}$/.test(name)) {
          res.statusCode = 400;
          return res.end('bad request');
        }
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const b64 = Buffer.concat(chunks).toString().replace(/^data:image\/png;base64,/, '');
          const dir = resolve(__dirname, 'captures');
          mkdirSync(dir, { recursive: true });
          const file = resolve(dir, `${name}.png`);
          writeFileSync(file, Buffer.from(b64, 'base64'));
          res.end(file);
        });
      });
      // Frames of a recorded film (tools/film.js): captures/film/<clip>/<n>.png, n zero-padded.
      server.middlewares.use('/__frame', (req, res) => {
        const q = new URL(req.url ?? '', 'http://x').searchParams;
        const clip = q.get('clip') ?? '';
        const n = Number(q.get('n'));
        if (req.method !== 'POST' || !/^[a-z0-9-]{1,40}$/.test(clip) || !Number.isInteger(n) || n < 0) {
          res.statusCode = 400;
          return res.end('bad request');
        }
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const dir = resolve(__dirname, 'captures/film', clip);
          mkdirSync(dir, { recursive: true });
          writeFileSync(resolve(dir, `${String(n).padStart(5, '0')}.png`), Buffer.concat(chunks));
          res.end('ok');
        });
      });
    },
  };
}

// Relative base: the build works at a domain root and under a path (GitHub Pages serves it at /creatures/).
export default defineConfig({ base: './', plugins: [referenceFrames()] });
