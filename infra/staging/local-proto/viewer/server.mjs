import http from 'node:http';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { attachFixture } from './feed.mjs';
import { MAX_SNAPSHOT_BYTES } from './snapshot.mjs';

const routeFiles = [
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/viewer.css', 'viewer.css', 'text/css; charset=utf-8'],
  ...['viewer.mjs', 'polling.mjs', 'snapshot.mjs'].map(file => ['/' + file, file, 'text/javascript; charset=utf-8']),
];

function loadAssets() {
  return new Map(routeFiles.map(([route, name, type]) => {
    const body = readFileSync(new URL(name, import.meta.url));
    if (body.length > 16_384) throw new Error('Viewer asset exceeds its bound');
    return [route, { body, type }];
  }));
}

const headers = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

function reply(res, code, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(code, { ...headers, 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function readServer(read) {
  const assets = loadAssets(); // startup only; request URLs never reach the filesystem
  const server = http.createServer({ maxHeaderSize: 4096, headersTimeout: 5000, requestTimeout: 5000 }, (req, res) => {
    const host = '127.0.0.1:' + req.socket.localPort;
    const h = req.headersDistinct;
    if (h.host?.length !== 1 || h.host[0] !== host
        || (h.origin && (h.origin.length !== 1 || h.origin[0] !== 'http://' + host))) {
      return reply(res, 403, 'Forbidden');
    }
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return reply(res, 405, 'Method not allowed');
    }
    if (h['transfer-encoding'] || (h['content-length'] && req.headers['content-length'] !== '0')) {
      res.setHeader('Connection', 'close');
      return reply(res, 400, 'Body not accepted');
    }
    if (req.url === '/api/snapshot') {
      const body = JSON.stringify(read());
      if (Buffer.byteLength(body) > MAX_SNAPSHOT_BYTES) return reply(res, 503, 'Unavailable');
      return reply(res, 200, body, 'application/json; charset=utf-8');
    }
    const asset = assets.get(req.url);
    if (!asset) return reply(res, 404, 'Not found');
    return reply(res, 200, asset.body, asset.type);
  });
  // Do not echo parser data, start a tunnel, switch protocol, or admit a body.
  const denySocket = socket => socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  server.on('clientError', (_error, socket) => { if (socket.writable) denySocket(socket); });
  server.on('upgrade', (_req, socket) => denySocket(socket));
  server.on('connect', (_req, socket) => denySocket(socket));
  function denyExpectation(_req, res) {
    res.setHeader('Connection', 'close');
    reply(res, 417, 'Expectation not supported');
  }
  server.on('checkContinue', denyExpectation);
  server.on('checkExpectation', denyExpectation);
  return server;
}

// No configurable listener, fixture path, executor, or command capability.
export async function listenViewer(input, clock) {
  const server = readServer(attachFixture(input, clock));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await listenViewer(process.stdin);
  console.log('http://127.0.0.1:' + server.address().port + '/');
}
