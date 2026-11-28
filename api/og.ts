import { DEFAULT_TARGET_MS, parseDuration } from '../src/config.js';
import { renderOgBannerPng } from './_render.js';

export default {
  async fetch(request: Request): Promise<Response> {
    try {
      const { searchParams } = new URL(request.url);
      let targetMs = DEFAULT_TARGET_MS;

      const atParam = searchParams.get('at');
      const remParam = searchParams.get('remaining');
      if (atParam) {
        const parsed = Date.parse(atParam);
        if (Number.isFinite(parsed)) targetMs = parsed;
      } else if (remParam) {
        const parsed = parseDuration(remParam);
        if (parsed !== null) targetMs = Date.now() + parsed;
      }

      const remainingMs = Math.max(0, targetMs - Date.now());
      const png = await renderOgBannerPng(remainingMs);
      const headers = {
        'Content-Type': 'image/png',
        'Content-Length': String(png.byteLength),
        'Cache-Control': 'public, max-age=30, s-maxage=60, stale-while-revalidate=600',
        'Access-Control-Allow-Origin': '*',
      };

      if (request.method === 'HEAD') {
        return new Response(null, { status: 200, headers });
      }

      const body = new Uint8Array(png).buffer;
      return new Response(body, { status: 200, headers });
    } catch (err) {
      return new Response(
        `OG banner generation error: ${err instanceof Error ? err.message : 'unknown'}`,
        { status: 500 },
      );
    }
  },
};
