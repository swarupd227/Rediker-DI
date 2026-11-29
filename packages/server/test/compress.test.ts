// @vitest-environment node
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { fileSender, sendBody } from '../src/compress.ts';

const dir = mkdtempSync(join(tmpdir(), 'rdi-compress-'));
const big = 'const attendance = "98.1%";\n'.repeat(500);
writeFileSync(join(dir, 'app.js'), big);
writeFileSync(join(dir, 'tiny.js'), 'x');
const sender = fileSender();
const server = createServer((req, res) => {
  if (req.url === '/json') sendBody(res, 200, 'application/json', JSON.stringify({ text: big }));
  else sender.send(res, join(dir, req.url!.slice(1)), { 'content-type': 'text/javascript' });
});
server.listen(0);
afterAll(() => {
  server.close();
});

const get = (path: string, accept: string) =>
  new Promise<{ headers: IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    request({ port: (server.address() as AddressInfo).port, path, headers: { 'accept-encoding': accept } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }));
    })
      .on('error', reject)
      .end();
  });

describe('compression', () => {
  it('sends a large file as Brotli, much smaller and unchanged once unpacked', async () => {
    const r = await get('/app.js', 'gzip, br');
    expect(r.headers['content-encoding']).toBe('br');
    expect(r.body.length).toBeLessThan(big.length / 4);
    expect(brotliDecompressSync(r.body).toString()).toBe(big);
  });
  it('falls back to gzip, and to plain for a browser that accepts neither', async () => {
    const g = await get('/app.js', 'gzip');
    expect(g.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(g.body).toString()).toBe(big);
    const p = await get('/app.js', 'identity');
    expect(p.headers['content-encoding']).toBeUndefined();
    expect(p.body.toString()).toBe(big);
  });
  it('leaves tiny files alone', async () => {
    const r = await get('/tiny.js', 'br');
    expect(r.headers['content-encoding']).toBeUndefined();
    expect(r.body.toString()).toBe('x');
  });
  it('compresses large JSON answers', async () => {
    const r = await get('/json', 'br');
    expect(r.headers['content-encoding']).toBe('br');
    expect(JSON.parse(brotliDecompressSync(r.body).toString())).toEqual({ text: big });
  });
});
