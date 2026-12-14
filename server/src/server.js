// /server/src/server.js — buildApp(): construct the Fastify instance with config, the
// infra singletons (db ACTIVE; cache/storage/bus structured-but-dark), the cross-cutting
// plugins, the health/metrics routes, and the 9 Mini-Yonder service plugins. Auth, orders,
// matching, ride-state and history are database-backed; availability, route-price,
// notifications and safety remain dark. Chat is registered separately. There is NO
// listen() here — index.js owns the socket; tests import buildApp() directly. Per ADR
// BD-DOCS-041 and the #821 backend baseline.
import Fastify from 'fastify';

import { loadConfig } from './config.js';
import { loggerOptions } from './infra/logger.js';
import dbPlugin from './infra/db.js';
import { createCache } from './infra/cache.js';
import { createStorage } from './infra/storage.js';
import { createBus } from './infra/bus.js';
import errorHandler from './plugins/error-handler.js';
import helmetPlugin from './plugins/helmet.js';
import corsPlugin from './plugins/cors.js';
import authPlugin from './plugins/auth.js';
import realtimePlugin from './plugins/realtime.js';
import healthRoutes from './routes/health.js';
import metricsRoutes from './routes/metrics.js';
import { SERVICES } from './services/index.js';
import { resolveVehicleBlockState } from './services/vehicle-block-state-authority/index.js';
import chatService from './services/chat/index.js';
import whatsappWebhookRoutes from './routes/webhooks/whatsapp.js';
import telegramWebhookRoutes from './routes/webhooks/telegram.js';
import placesRoutes from './routes/places.js';

// BD-STAND-PUBLIC-01 (#1124) — the default request-body ceiling for every route; Fastify's own
// default is 1 MiB. The largest legitimate bodies are well below it: POST /chat/messages
// (4000-char body) is at most ~17 KB in UTF-8, POST /orders (two bounded points + a 1000-char
// comment) at most ~14 KB. A route that legitimately needs more sets its own bodyLimit, as the
// WhatsApp webhook does.
export const BODY_LIMIT_BYTES = 64 * 1024;

// The Fastify constructor options, shared by buildApp() and the tests.
// trustProxy: only in the public profile, and only for loopback peers. There the chain is
// cloudflared → the stand proxy → this server, all on 127.0.0.1/::1, so req.ip becomes the client
// from X-Forwarded-For. An X-Forwarded-For from any non-loopback peer is ignored.
export function fastifyOptions(config) {
  return {
    logger: loggerOptions(config),
    disableRequestLogging: config.nodeEnv === 'test',
    // /api/v1/orders and /api/v1/orders/ hit the same route (Fastify 5: router option).
    routerOptions: { ignoreTrailingSlash: true },
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
    bodyLimit: BODY_LIMIT_BYTES,
    trustProxy: config.publicExposure === true ? 'loopback' : false,
  };
}

export async function buildApp(overrides = {}) {
  const config = overrides.config || loadConfig();

  const app = Fastify(fastifyOptions(config));

  app.decorate('config', config);

  // Infra singletons — db is ACTIVE; cache/storage/bus are structured-but-dark
  // (decorated so a later phase just *starts using* them; nothing consumes them now).
  await app.register(dbPlugin, { databaseUrl: config.databaseUrl });
  // The existing internal selection/shift entry points receive app.db. Bind only the read
  // authority here; the query itself always uses the consumer's *locked transaction client*.
  // This exposes neither a driver route nor an Ops writer.
  app.db.resolveVehicleBlockState = async (vehicleId, client) => {
    const state = await resolveVehicleBlockState(vehicleId, client);
    if (state === 'UNKNOWN') app.log.warn('Vehicle block read indeterminate; refusing driver admission');
    return state;
  };
  app.decorate('cache', createCache(config));
  app.decorate('storage', createStorage(config));
  app.decorate('bus', createBus());

  // Cross-cutting plugins (uniform error shape, security headers, CORS, auth seam).
  await app.register(errorHandler);
  await app.register(helmetPlugin);
  await app.register(corsPlugin);
  await app.register(authPlugin);
  await app.register(realtimePlugin);

  // Operational surface.
  await app.register(healthRoutes, { prefix: '/api/v1' });
  await app.register(metricsRoutes);

  // The 9 service plugins, each mounted at /api/v1/<name>.
  for (const svc of SERVICES) {
    await app.register(svc.plugin, { prefix: `/api/v1/${svc.name}` });
  }

  // Chat (#784 R07) — its own route group, NOT one of the 9 Mini-Yonder services. Authorized by
  // ride participation since BD-CHAT-AUTH-01 (#825; see services/chat/index.js).
  await app.register(chatService, { prefix: '/api/v1/chat' });

  // WhatsApp Business Account webhook (BD-DOCS-051) — GET verification live; POST dark 501.
  // Unauthenticated: Meta calls the verification endpoint with no BazarDrive session.
  await app.register(whatsappWebhookRoutes, { prefix: '/api/v1/webhooks' });

  // @BazarDriveBot webhook (BD-TG-BOT-01 #1128) — authorized by Telegram's secret header only;
  // 503 until the token, the webhook secret and the Mini App URL are configured.
  await app.register(telegramWebhookRoutes, { prefix: '/api/v1/webhooks', botApi: overrides.telegramBotApi });

  // Public places catalog (BD-ORDERS-PUBLIC-PLACES-01 #1160) — public data, no session, no DB.
  await app.register(placesRoutes, { prefix: '/api/v1' });

  return app;
}
