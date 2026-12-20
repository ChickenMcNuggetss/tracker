import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';

const keyPath = process.env.TRACKER_PROXY_KEY;
const certPath = process.env.TRACKER_PROXY_CERT;
if (!keyPath || !certPath) throw new Error('Set TRACKER_PROXY_KEY and TRACKER_PROXY_CERT to local TLS files');
const port = Number(process.env.TRACKER_PROXY_PORT ?? '4443');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid TRACKER_PROXY_PORT');
const frontend = new URL(process.env.TRACKER_FRONTEND_URL ?? 'http://127.0.0.1:4200');
const backend = new URL(process.env.TRACKER_BACKEND_URL ?? 'http://127.0.0.1:3000');
for (const target of [frontend, backend]) {
  if (target.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) ||
    target.username || target.password || target.pathname !== '/' || target.search || target.hash) {
    throw new Error('Proxy targets must be local HTTP origins');
  }
}
const server = https.createServer({ key: readFileSync(keyPath), cert: readFileSync(certPath) }, (request, response) => {
  const target = request.url === '/api' || request.url?.startsWith('/api/') || request.url?.startsWith('/api?') ? backend : frontend;
  const upstream = http.request({ hostname: target.hostname, port: target.port || 80, method: request.method,
    path: request.url, headers: { ...request.headers, host: target.host } }, (result) => {
    response.writeHead(result.statusCode ?? 502, result.headers);
    result.pipe(response);
  });
  upstream.on('error', () => {
    if (!response.headersSent) response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Service unavailable');
  });
  request.on('aborted', () => upstream.destroy());
  request.pipe(upstream);
});
server.listen(port, '127.0.0.1', () => process.stdout.write(`HTTPS proxy listening on https://localhost:${port}\n`));
