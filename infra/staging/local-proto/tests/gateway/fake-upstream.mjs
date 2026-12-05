import http from 'node:http';
import { once } from 'node:events';

export const loopback = '127.0.0.1';

// Each instance is a separate oracle: count every request, even a wrong path.
export async function startUpstream(slot, port) {
  const state = { count: 0, last: null };
  const server = http.createServer((request, response) => {
    state.count += 1;
    state.last = {
      url: request.url,
      receivedInvokerToken: request.headers['x-staging-invoker-token'] !== undefined,
    };
    const path = request.url.split('?')[0];
    const headers = {
      'Content-Type': 'application/json',
      // Even duplicated/conflicting upstream hints must not escape the gateway.
      'X-Staging-Slot': [slot, 'fixture-conflict'],
    };
    if (path === '/api/g1/ok') {
      response.writeHead(200, headers).end(JSON.stringify({ servedBy: slot }));
    } else if (path === '/api/g1/private') {
      response.writeHead(401, headers).end('{"error":"UNAUTHENTICATED"}');
    } else {
      response.writeHead(404, headers).end('{"error":"FIXTURE_PATH_NOT_FOUND"}');
    }
  });
  server.maxConnections = 8;
  server.requestTimeout = 2_000;
  const listening = once(server, 'listening');
  server.listen({ host: loopback, port, exclusive: true });
  await listening;
  return {
    port: server.address().port,
    state,
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
