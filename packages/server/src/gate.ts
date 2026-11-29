// A shared access code for a deployed demo (DI_DEMO_ACCESS_CODE), so a public URL doesn't spend the AI
// key for anyone who finds it. It is not sign-in: it doesn't say who someone is. Personas still switch
// per browser. Without the variable (local development) there is no gate.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

const COOKIE = 'rdi_demo';

export function demoGate(code: string | undefined, secret: string) {
  if (!code) return null;
  const token = createHmac('sha256', secret).update(`demo:${code}`).digest('base64url');
  const cookieOf = (req: IncomingMessage) => new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.cookie ?? '')?.[1] ?? '';
  const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const secure = (req: IncomingMessage) => (req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '');

  const page = (wrong: boolean) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Rediker Data Intelligence</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f4f6f9;color:#14213d}
form{background:#fff;padding:32px;border-radius:12px;box-shadow:0 2px 12px rgba(20,33,61,.08);width:min(360px,calc(100vw - 32px))}
h1{font-size:20px;margin:0 0 4px}p{margin:0 0 20px;color:#4a5568;font-size:14px}label{display:block;font-size:13px;margin-bottom:6px}
input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #cbd5e0;border-radius:8px;font-size:15px}
button{margin-top:16px;width:100%;padding:10px;border:0;border-radius:8px;background:#0f6b7a;color:#fff;font-size:15px;cursor:pointer}
.err{color:#b42318;font-size:13px;margin-top:10px}</style></head><body>
<form method="post" action="/demo-access"><h1>Rediker Data Intelligence</h1><p>Enter the demo access code you were given.</p>
<label for="code">Access code</label><input id="code" name="code" type="password" autocomplete="off" autofocus required>
${wrong ? '<div class="err" role="alert">That code isn’t right. Try again.</div>' : ''}<button type="submit">Continue</button></form></body></html>`;

  return {
    allowed: (req: IncomingMessage) => same(cookieOf(req), token),
    /** Handles the access page; returns true when it answered the request. */
    async handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
      if (path === '/healthz') return false;
      if (path === '/demo-access' && req.method === 'POST') {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const given = new URLSearchParams(Buffer.concat(chunks).toString('utf8')).get('code') ?? '';
        if (same(createHmac('sha256', secret).update(`demo:${given.trim()}`).digest('base64url'), token)) {
          res.writeHead(303, { location: '/', 'set-cookie': `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure(req)}` });
          res.end();
        } else {
          res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' });
          res.end(page(true));
        }
        return true;
      }
      if (same(cookieOf(req), token)) return false;
      if (path.startsWith('/v1/')) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ code: 'ACCESS_CODE_REQUIRED' }));
      } else {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(page(false));
      }
      return true;
    },
  };
}
