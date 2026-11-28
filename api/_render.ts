import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Resvg, initWasm } from '@resvg/resvg-wasm';
import { RELEASE_LABEL, VERSION_LABEL } from '../src/config.js';
import { buildOgBannerSvg } from '../src/lib/ogSvg.js';
import { JETBRAINS_LATIN_WOFF2_B64 } from './_font.js';

let wasmReadyPromise: Promise<Uint8Array> | null = null;

async function readWasmBuffer(): Promise<Buffer> {
  const cwdPath = path.join(process.cwd(), 'node_modules/@resvg/resvg-wasm/index_bg.wasm');
  try {
    return await readFile(cwdPath);
  } catch {
    const req = createRequire(import.meta.url);
    return await readFile(req.resolve('@resvg/resvg-wasm/index_bg.wasm'));
  }
}

async function ensureWasmAndFont(): Promise<Uint8Array> {
  if (!wasmReadyPromise) {
    wasmReadyPromise = (async () => {
      const wasmBuf = await readWasmBuffer();
      await initWasm(wasmBuf);
      return new Uint8Array(Buffer.from(JETBRAINS_LATIN_WOFF2_B64, 'base64'));
    })();
  }
  return wasmReadyPromise;
}

/** Render a live 1200x630 PNG countdown banner for Open Graph social previews. */
export async function renderOgBannerPng(remainingMs: number): Promise<Uint8Array> {
  const fontBytes = await ensureWasmAndFont();
  const svg = buildOgBannerSvg({
    remainingMs: Math.max(0, remainingMs),
    versionLabel: VERSION_LABEL,
    releaseLabel: RELEASE_LABEL,
  });

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 1200 },
    font: {
      fontBuffers: [fontBytes],
      loadSystemFonts: false,
      defaultFontFamily: 'JetBrains Mono Variable',
      monospaceFamily: 'JetBrains Mono Variable',
    },
  });
  const rendered = resvg.render();
  try {
    return rendered.asPng();
  } finally {
    rendered.free();
    resvg.free();
  }
}
