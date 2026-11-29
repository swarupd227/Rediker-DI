// Compression for what the server sends: the built web app and the larger JSON answers. Uncompressed,
// the app is about 800 KB before anything draws; compressed it is about a quarter of that, which is
// the difference between seconds and minutes on a slow school or office connection.
import { createReadStream, readdirSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, brotliCompressSync, constants as zlib, gzip, gzipSync } from 'node:zlib';

export type Encoding = 'br' | 'gzip';

/** Smaller than this, compressing saves less than it costs. */
export const COMPRESS_FROM = 1024;
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.json', '.map', '.webmanifest']);
const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

/** The compression the browser accepts, Brotli first. */
export function encodingFor(req: IncomingMessage | undefined): Encoding | null {
  const accepts = String(req?.headers['accept-encoding'] ?? '');
  return /\bbr\b/.test(accepts) ? 'br' : /\bgzip\b/.test(accepts) ? 'gzip' : null;
}

/** A body built in memory (JSON), compressed when it is large enough and the browser accepts it. */
export function sendBody(res: ServerResponse, status: number, type: string, text: string) {
  const enc = text.length > COMPRESS_FROM ? encodingFor(res.req) : null;
  if (!enc) {
    res.writeHead(status, { 'content-type': type, vary: 'Accept-Encoding' });
    res.end(text);
    return;
  }
  const packed = enc === 'br' ? brotliCompressSync(text, { params: { [zlib.BROTLI_PARAM_QUALITY]: 5 } }) : gzipSync(text, { level: 6 });
  res.writeHead(status, { 'content-type': type, 'content-encoding': enc, 'content-length': packed.length, vary: 'Accept-Encoding' });
  res.end(packed);
}

/**
 * Sends files, compressing each one once and keeping the result. `warm` compresses a folder ahead, in
 * the background, so the first visitor after a deploy doesn't wait for it.
 */
export function fileSender() {
  const packed = new Map<string, Promise<Buffer>>();
  const pack = (file: string, enc: Encoding) => {
    const key = `${enc}:${file}`;
    let p = packed.get(key);
    if (!p) {
      p = readFile(file).then((b) => (enc === 'br' ? brotli(b, { params: { [zlib.BROTLI_PARAM_QUALITY]: 10, [zlib.BROTLI_PARAM_SIZE_HINT]: b.length } }) : gzipAsync(b, { level: 9 })));
      p.catch(() => packed.delete(key));
      packed.set(key, p);
    }
    return p;
  };
  const worthIt = (file: string) => COMPRESSIBLE.has(extname(file)) && statSync(file).size > COMPRESS_FROM;
  const plain = (res: ServerResponse, file: string, headers: Record<string, string>) => {
    res.writeHead(200, headers);
    createReadStream(file).pipe(res);
  };
  const warm = (dir: string) => {
    try {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const f = join(dir, e.name);
        if (e.isDirectory()) warm(f);
        else if (worthIt(f)) void pack(f, 'br').catch(() => {});
      }
    } catch {
      // An unreadable folder is served file by file as asked.
    }
  };
  return {
    warm,
    send(res: ServerResponse, file: string, headers: Record<string, string>) {
      const all = { ...headers, vary: 'Accept-Encoding' };
      const enc = worthIt(file) ? encodingFor(res.req) : null;
      if (!enc) return plain(res, file, all);
      void pack(file, enc).then(
        (body) => {
          res.writeHead(200, { ...all, 'content-encoding': enc, 'content-length': String(body.length) });
          res.end(body);
        },
        () => plain(res, file, all),
      );
    },
  };
}
