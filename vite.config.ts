import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { parseFile } from 'music-metadata';
import { formatBgmTracksTsBlock, sanitizeTrackPatch } from './src/lib/trackFormat';
import { DEPLOY, type BgmTrackSettings } from './src/config';

interface DevReq {
  method?: string;
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
  on(ev: string, cb: (chunk?: unknown) => void): void;
  destroy(): void;
}

interface DevRes {
  statusCode: number;
  setHeader(name: string, val: string): void;
  end(body: string | Uint8Array): void;
}

function getEnv(name: string): string {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return (proc?.env?.[name] ?? '').trim();
}

function normalizeOrigin(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function resolveGithubPagesBase(): string {
  if (getEnv('GITHUB_PAGES') !== 'true') return '/';
  const repoFull = getEnv('GITHUB_REPOSITORY');
  const repoName = repoFull.includes('/') ? repoFull.split('/')[1] : 'GenshinCountD';
  return repoName ? `/${repoName}/` : '/';
}

function resolveOgMetaUrls(basePath: string): { ogUrl: string; ogImage: string } {
  const isGhPages = getEnv('GITHUB_PAGES') === 'true';
  const vercelHost =
    getEnv('VERCEL_PROJECT_PRODUCTION_URL') || getEnv('VERCEL_BRANCH_URL') || getEnv('VERCEL_URL');
  const explicitVercel = normalizeOrigin(
    getEnv('VERCEL_OG_ORIGIN') || getEnv('VITE_VERCEL_ORIGIN') || DEPLOY.vercelOrigin,
  );
  const ghOrigin = normalizeOrigin(DEPLOY.githubPagesOrigin);

  if (isGhPages) {
    const pagesUrl = `${ghOrigin}/`;
    const imageUrl = explicitVercel ? `${explicitVercel}/api/og` : `${ghOrigin}/og-banner.png`;
    return { ogUrl: pagesUrl, ogImage: imageUrl };
  }

  if (vercelHost) {
    const origin = `https://${vercelHost.replace(/^https?:\/\//, '').replace(/\/+$/, '')}`;
    return { ogUrl: `${origin}/`, ogImage: `${origin}/api/og?live=1` };
  }

  if (explicitVercel) {
    return { ogUrl: `${explicitVercel}/`, ogImage: `${explicitVercel}/api/og?live=1` };
  }

  const cleanBase = basePath.endsWith('/') ? basePath : `${basePath}/`;
  return { ogUrl: cleanBase, ogImage: `${cleanBase}api/og?live=1` };
}

function ogMetaAndDevRoutePlugin(basePath: string): Plugin {
  let isServe = false;
  return {
    name: 'og-meta-and-dev-route',
    configResolved(cfg) {
      isServe = cfg.command === 'serve';
    },
    configureServer(server) {
      server.middlewares.use('/api/time', (rawReq, rawRes, next) => {
        const req = rawReq as unknown as DevReq;
        const res = rawRes as unknown as DevRes;
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify({ nowMs: Date.now() }));
      });

      server.middlewares.use('/api/og', (rawReq, rawRes, next) => {
        const req = rawReq as unknown as DevReq;
        const res = rawRes as unknown as DevRes;
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        void (async () => {
          try {
            const hostHeader = req.headers?.host;
            const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader || 'localhost:5173';
            const reqUrl = new URL(req.url || '/', `http://${host}`);
            // Preserve /api/og?remaining=... path
            reqUrl.pathname = '/api/og';
            const mod = (await server.ssrLoadModule('/api/og.ts')) as {
              default: { fetch(r: Request): Promise<Response> };
            };
            const out = await mod.default.fetch(new Request(reqUrl.toString()));
            res.statusCode = out.status;
            out.headers.forEach((v, k) => res.setHeader(k, v));
            const buf = new Uint8Array(await out.arrayBuffer());
            res.end(buf);
          } catch (err) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'text/plain');
            res.end(err instanceof Error ? err.message : 'Dev OG failed');
          }
        })();
      });
    },
    transformIndexHtml(html) {
      const { ogUrl, ogImage } = isServe
        ? { ogUrl: '/', ogImage: '/api/og' }
        : resolveOgMetaUrls(basePath);
      return html
        .replace(
          /(<meta\s+property="og:url"\s+content=")[^"]*(")/i,
          `$1${ogUrl}$2`,
        )
        .replace(
          /(<meta\s+property="og:image"\s+content=")[^"]*(")/i,
          `$1${ogImage}$2`,
        )
        .replace(
          /(<meta\s+property="og:image:secure_url"\s+content=")[^"]*(")/i,
          `$1${ogImage}$2`,
        )
        .replace(
          /(<meta\s+name="twitter:image"\s+content=")[^"]*(")/i,
          `$1${ogImage}$2`,
        );
    },
  };
}

function audioStudioDevSavePlugin(): Plugin {
  return {
    name: 'audio-studio-dev-save',
    apply: 'serve',
    configureServer(server) {
      const configFile = `${server.config.root}/src/config.ts`;
      const fsModId: string = 'node:fs/promises';

      // Live dev Studio & virtual time-travel sync relay across connected desktop & mobile tabs
      const liveStudioState: {
        overrides: Record<string, BgmTrackSettings>;
        previewStage: string | null;
        targetMs: number | null;
      } = { overrides: {}, previewStage: null, targetMs: null };

      const broadcastExcept = (sender: unknown, msg: unknown) => {
        for (const client of server.ws.clients) {
          if (client !== sender) {
            client.send('studio:sync', msg);
          }
        }
      };

      server.ws.on('studio:sync', (rawMsg: unknown, sender) => {
        if (!rawMsg || typeof rawMsg !== 'object') return;
        const msg = rawMsg as Record<string, unknown>;
        if (msg.type === 'request') {
          sender.send('studio:sync', {
            type: 'snapshot',
            overrides: liveStudioState.overrides,
            previewStage: liveStudioState.previewStage,
            targetMs: liveStudioState.targetMs,
          });
          return;
        }
        if (msg.type === 'hello') {
          const ov = msg.overrides as Record<string, unknown> | undefined;
          if (ov && typeof ov === 'object') {
            for (const [k, v] of Object.entries(ov)) {
              const safe = sanitizeTrackPatch(v);
              if (safe) liveStudioState.overrides[k] = safe;
            }
          }
          if (msg.previewStage === null || typeof msg.previewStage === 'string') {
            liveStudioState.previewStage = msg.previewStage;
          }
          if (msg.targetMs === null || typeof msg.targetMs === 'number') {
            liveStudioState.targetMs = msg.targetMs;
          }
          broadcastExcept(sender, {
            type: 'snapshot',
            overrides: liveStudioState.overrides,
            previewStage: liveStudioState.previewStage,
            targetMs: liveStudioState.targetMs,
          });
          return;
        }
        if (msg.type === 'time-target') {
          if (msg.targetMs === null || (typeof msg.targetMs === 'number' && Number.isFinite(msg.targetMs))) {
            liveStudioState.targetMs = msg.targetMs;
          }
          broadcastExcept(sender, msg);
          return;
        }
        if (msg.type === 'patch' && typeof msg.trackId === 'string') {
          const safe = sanitizeTrackPatch(msg.settings);
          if (safe) liveStudioState.overrides[msg.trackId] = safe;
          broadcastExcept(sender, msg);
          return;
        }
        if (msg.type === 'reset' && typeof msg.trackId === 'string') {
          delete liveStudioState.overrides[msg.trackId];
          broadcastExcept(sender, msg);
          return;
        }
        if (msg.type === 'stage') {
          if (msg.stageId === null || typeof msg.stageId === 'string') {
            liveStudioState.previewStage = msg.stageId;
          }
          broadcastExcept(sender, msg);
          return;
        }
        broadcastExcept(sender, msg);
      });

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
              if (
                !parsed?.tracks ||
                typeof parsed.tracks !== 'object' ||
                Array.isArray(parsed.tracks)
              ) {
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
                res.end(
                  JSON.stringify({ ok: false, error: 'BGM_TRACKS block not found in src/config.ts' }),
                );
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

const VIRTUAL_DURATIONS_ID = 'virtual:bgm-durations';
const RESOLVED_VIRTUAL_DURATIONS_ID = `\0${VIRTUAL_DURATIONS_ID}`;

function bgmDurationsPlugin(): Plugin {
  let rootDir = '.';
  return {
    name: 'bgm-durations-virtual',
    configResolved(cfg) {
      rootDir = cfg.root;
    },
    resolveId(id) {
      if (id === VIRTUAL_DURATIONS_ID) return RESOLVED_VIRTUAL_DURATIONS_ID;
      return null;
    },
    async load(id) {
      if (id !== RESOLVED_VIRTUAL_DURATIONS_ID) return null;
      const fsModId: string = 'node:fs/promises';
      const pathModId: string = 'node:path';
      const fs = (await import(/* @vite-ignore */ fsModId)) as {
        readdir(
          p: string,
          opts: { withFileTypes: true },
        ): Promise<Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>>;
      };
      const pathMod = (await import(/* @vite-ignore */ pathModId)) as {
        join(...parts: string[]): string;
      };

      const audioRoot = pathMod.join(rootDir, 'src', 'audio');
      const durations: Record<string, number> = {};

      async function walk(dir: string, relPrefix: string) {
        let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }> = [];
        try {
          entries = await fs.readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const ent of entries) {
          const full = pathMod.join(dir, ent.name);
          const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
          if (ent.isDirectory()) {
            await walk(full, rel);
          } else if (ent.isFile() && /\.(wav|mp3|ogg|m4a|flac)$/i.test(ent.name)) {
            try {
              const meta = await parseFile(full, { duration: true });
              const dur = meta.format.duration;
              if (typeof dur === 'number' && Number.isFinite(dur) && dur > 0) {
                durations[rel] = Number(dur.toFixed(4));
              }
            } catch {
              // ignore unreadable track; client falls back to runtime decode duration
            }
          }
        }
      }

      await walk(audioRoot, '');
      return `export const BGM_FILE_DURATIONS = ${JSON.stringify(durations)};`;
    },
    configureServer(server) {
      const invalidate = (filePath: string) => {
        if (!filePath.replace(/\\/g, '/').includes('/src/audio/')) return;
        const mod = server.moduleGraph.getModuleById(RESOLVED_VIRTUAL_DURATIONS_ID);
        if (mod) server.moduleGraph.invalidateModule(mod);
      };
      server.watcher.on('add', invalidate);
      server.watcher.on('change', invalidate);
      server.watcher.on('unlink', invalidate);
    },
  };
}

const basePath = resolveGithubPagesBase();

export default defineConfig({
  base: basePath,
  server: {
    host: true,
  },
  plugins: [
    react(),
    tailwindcss(),
    bgmDurationsPlugin(),
    ogMetaAndDevRoutePlugin(basePath),
    audioStudioDevSavePlugin(),
  ],
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
  },
});
