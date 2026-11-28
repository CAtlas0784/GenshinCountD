import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { formatBgmTracksTsBlock, sanitizeTrackPatch } from './src/lib/trackFormat';
import type { BgmTrackSettings } from './src/config';

interface DevReq {
  method?: string;
  on(ev: string, cb: (chunk?: unknown) => void): void;
  destroy(): void;
}

interface DevRes {
  statusCode: number;
  setHeader(name: string, val: string): void;
  end(body: string): void;
}

function audioStudioDevSavePlugin(): Plugin {
  return {
    name: 'audio-studio-dev-save',
    apply: 'serve',
    configureServer(server) {
      const configFile = `${server.config.root}/src/config.ts`;
      const fsModId: string = 'node:fs/promises';

      server.middlewares.use('/__studio/save-bgm-tracks', (rawReq, rawRes, next) => {
        const req = rawReq as unknown as DevReq;
        const res = rawRes as unknown as DevRes;
        if (req.method !== 'POST') return next();
        let body = '';
        req.on('data', (chunk) => {
          body += String(chunk ?? '');
          if (body.length > 512 * 1024) req.destroy();
        });
        req.on('end', () => {
          void (async () => {
            try {
              const parsed = JSON.parse(body) as { tracks?: Record<string, unknown> };
              if (!parsed?.tracks || typeof parsed.tracks !== 'object' || Array.isArray(parsed.tracks)) {
                res.statusCode = 400;
                res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify({ ok: false, error: 'Missing tracks map' }));
                return;
              }

              const cleaned: Record<string, BgmTrackSettings> = {};
              for (const [id, rawCfg] of Object.entries(parsed.tracks)) {
                if (!id || typeof id !== 'string') continue;
                const safeCfg = sanitizeTrackPatch(rawCfg);
                if (safeCfg) cleaned[id] = safeCfg;
              }

              const fs = (await import(/* @vite-ignore */ fsModId)) as {
                readFile(p: string, enc: string): Promise<string>;
                writeFile(p: string, data: string, enc: string): Promise<void>;
              };
              const src = await fs.readFile(configFile, 'utf8');
              const replacement = formatBgmTracksTsBlock(cleaned);
              const blockPattern =
                /^export const BGM_TRACKS:\s*Record<string,\s*BgmTrackSettings>\s*=\s*(?:\{[\s\S]*?\n\}|\{\});/m;
              if (!blockPattern.test(src)) {
                res.statusCode = 500;
                res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify({ ok: false, error: 'BGM_TRACKS block not found in src/config.ts' }));
                return;
              }

              const nextSrc = src.replace(blockPattern, replacement);
              await fs.writeFile(configFile, nextSrc, 'utf8');

              res.statusCode = 200;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ ok: true, count: Object.keys(cleaned).length }));
            } catch (err) {
              res.statusCode = 500;
              res.setHeader('Content-Type', 'application/json');
              res.end(
                JSON.stringify({
                  ok: false,
                  error: err instanceof Error ? err.message : 'Save failed',
                }),
              );
            }
          })();
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), audioStudioDevSavePlugin()],
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
  },
});
