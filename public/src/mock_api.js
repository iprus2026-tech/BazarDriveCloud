// BD-MAP-06 — cross-check handed-off orders against the canonical
// active-ride record so the passenger entry never reopens a terminal
// trip. ride_state.js is the foundation layer (no imports back into
// mock_api.js), so this introduces no circular dependency.
import { findActiveRide, loadActiveRideStore, saveActiveRideStore } from './ride_state.js';
import { loadRideHistory } from './ride_history.js';

// BD-API-SEAM-01 (R13 of #784) — the DARK backend seam. isBackendEnabled() is false by
// default, so apiFetch is never reached today; this proves the one-line guard pattern slots
// in WITHOUT changing any screen call site. (No circular import: api_config has no imports;
// api_client imports only api_config.)
import { isBackendEnabled } from './api_config.js';
import { captureAccountEffect, localDataAvailable } from './state.js';
import { apiFetch, ApiError } from './api_client.js';
import { reconcileResponsesAfterOrderEdit } from './response_store.js';

// ── Ownership marker for locally created posts ────────────────
// Used by BD-PROFILE-MY-POSTS-01 to identify "Мои публикации".
// All mock posts in this file are seed data from other authors; only
// posts created via createFeedPost() carry the local-user marker.
export const LOCAL_USER_ID = 'local-user';

function requireCurrentEffect(isCurrent) {
  if (!isCurrent()) {
    throw new ApiError({ status: 0, code: 'AUTH_STALE', retryable: false, message: 'account changed' });
  }
}

// ── Feed V2 mock data ──────────────────────────────────────────
export const FEED_POSTS_V2 = [
  {
    id: 'sys-1',
    type: 'system',
    pinned: true,
    author: 'BazarDrive',
    role: 'Администрация',
    time: '2 ч',
    title: 'Новые тарифы с 1 мая',
    body: 'Базовая ставка по городу повышена на 8%. Минимальная стоимость поездки — 180 ₽. Подробности в разделе «Правила».',
    likes: 142,
    comments: 38,
  },
  {
    id: 'trip-1',
    type: 'trip',
    author: 'Рустам К.',
    role: 'Водитель · ★ 4.92',
    time: '15 мин',
    from: 'Москва',
    to: 'Тула',
    price: '2 800 ₽',
    seats: 3,
    when: 'Сегодня, 18:30',
    body: 'Еду с Юго-Запада, могу заехать по пути. Авто Camry, кондиционер. Курю на остановках.',
    likes: 8,
    comments: 4,
  },
  {
    id: 'trip-2',
    type: 'trip',
    passenger: true,
    author: 'Анна М.',
    role: 'Пассажир',
    time: '32 мин',
    from: 'Аэропорт Внуково',
    to: 'м. Парк Победы',
    price: null,
    seats: null,
    when: 'Завтра, 07:00',
    body: 'Нужно к 8:00 на работу, 1 чемодан + ручная кладь. Готова заплатить 1 500 ₽.',
    likes: 2,
    comments: 6,
  },
  {
    id: 'ann-1',
    type: 'announcement',
    pinned: true,
    author: 'BazarDrive',
    role: 'Администрация',
    time: '1 д',
    title: 'Обновлены правила сообщества',
    body: 'Добавлен пункт о запрете демпинга и недобросовестной конкуренции. Прочтите перед публикацией.',
    likes: 67,
    comments: 22,
  },
  {
    id: 'mkt-1',
    type: 'marketplace',
    author: 'Нурлан',
    role: null,
    time: '26 ч',
    title: 'Camry 70 — зимняя резина Bridgestone 215/55 R17',
    // #1185 — the demo feed is one city and one currency (Москва, ₽): this listing used to be
    // priced in ₸ with an Astana pickup, next to ruble fares.
    body: 'Использовалась один сезон. Износ 5%. Самовывоз с СТО на Варшавском шоссе.',
    price: '28 000 ₽',
    tags: ['запчасти', 'москва'],
    likes: 5,
    comments: 2,
  },
  {
    id: 'trip-3',
    type: 'trip',
    author: 'Сергей Л.',
    role: 'Водитель · ★ 4.78',
    time: '1 ч',
    from: 'Казань',
    to: 'Москва',
    price: '4 500 ₽',
    seats: 2,
    when: 'Пятница, 06:00',
    body: 'Возвращаюсь в столицу, есть 2 места. Опытный водитель, 12 лет стажа.',
    likes: 14,
    comments: 9,
  },
];

// ── My publications (BD-PROFILE-MY-POSTS-01) ───────────────────
// Persists locally-created feed posts so they survive reloads and can be
// surfaced under «Мои публикации» in Profile. Seed FEED_POSTS_V2 entries
// are NOT persisted here — only posts created via createFeedPost().
const MY_POSTS_KEY = 'bazardrive.myposts.v1';

function loadMyPostsRaw() {
  try {
    const raw = localStorage.getItem(MY_POSTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function persistMyPosts(list) {
  try { localStorage.setItem(MY_POSTS_KEY, JSON.stringify(list)); } catch {}
}

// BD-AUTH-BOUNDARY-01 — "Мои публикации" is the user's own authored feed
// posts (createdByCurrentUser=true). Wiped on logout / local reset so a
// new local identity does not inherit posts authored by the previous one.
// Also strips the in-memory hydrated entries so the feed renders cleanly
// without a reload.
export function clearMyPostsStore() {
  try { localStorage.removeItem(MY_POSTS_KEY); } catch {}
  for (let i = FEED_POSTS_V2.length - 1; i >= 0; i--) {
    if (FEED_POSTS_V2[i] && FEED_POSTS_V2[i].createdByCurrentUser === true) {
      FEED_POSTS_V2.splice(i, 1);
    }
  }
}

// Hydrate on module load: re-inject persisted owned posts so they appear
// on the feed and in «Мои публикации» across reloads. Persisted store is
// already newest-first; spread-unshift preserves that order (iterating +
// per-item unshift would reverse it).
(function hydrateMyPosts() {
  const persisted = loadMyPostsRaw();
  if (!persisted.length) return;
  const existingIds = new Set(FEED_POSTS_V2.map((p) => p.id));
  const fresh = persisted.filter((p) => p && p.id && !existingIds.has(p.id));
  if (fresh.length) FEED_POSTS_V2.unshift(...fresh);
})();

export async function listFeedPosts() {
  // DARK cutover seam (R13 of #784): when the backend is ON, the feed is read from the
  // server of record instead of mock + localStorage — proving the one-line guard pattern
  // (callers still invoke listFeedPosts() unchanged; note this read is shared by feed.js,
  // respond.js and post_detail.js via data_layer.loadResource, so the ON blast radius is all
  // three, not the feed screen alone). The flag is OFF by default, so this
  // branch never runs today (zero behavior change); if it is ever flipped against a still-501
  // server, apiFetch throws ApiError and the existing data_layer.loadResource catch raises
  // the server_error overlay. The orders read targets the planned GET /api/v1/orders service
  // (R03); the exact feed query + response shape are frozen at the per-read cutover (R18) —
  // tracked as the #784 feed-endpoint open decision.
  if (isBackendEnabled()) return projectOrdersResponseToFeed(await apiFetch('/orders'));
  return mergeFeedAndRideOrderPosts(FEED_POSTS_V2, listRideOrdersAsFeedPosts());
}

// Project a server /orders response into RENDERABLE feed posts (R13 of #784). Accepts an
// array or an { items: [...] } envelope; ANY other 200 shape FAILS LOUD — it throws an
// ApiError so data_layer.loadResource raises the server_error/retry overlay, instead of
// silently reporting a valid-but-empty feed (Codex #786). Each row is projected through the
// canonical rideOrderToFeedPost mapper so the feed renders real cards — never raw,
// unrenderable order entities (Codex #786). DARK today (flag OFF); the final endpoint + row
// shape are frozen at the per-read cutover (R18).
function projectOrdersResponseToFeed(payload) {
  const rows = Array.isArray(payload) ? payload
    : (payload && Array.isArray(payload.items)) ? payload.items
    : null;
  if (rows === null) {
    throw new ApiError({ status: 0, code: 'UNEXPECTED_SHAPE', retryable: false,
      message: 'unexpected /orders feed response shape' });
  }
  const out = [];
  for (const order of rows) {
    const post = rideOrderToFeedPost(order, { authority: 'backend' });
    if (post) out.push(post);
  }
  return out;
}

export function createFeedPost(post) {
  const owned = {
    id:                    `user-${Date.now()}`,
    likes:                 0,
    comments:              0,
    time:                  'Только что',
    ...post,
    authorId:              LOCAL_USER_ID,
    createdByCurrentUser:  true,
    createdAt:             Date.now(),
  };
  FEED_POSTS_V2.unshift(owned);
  persistMyPosts([owned, ...loadMyPostsRaw()]);
  return owned;
}

// Returns posts owned by the current user, newest first. Reads both the
// persisted store and the in-memory FEED_POSTS_V2 (in case a future caller
// adds an owned post without going through createFeedPost), deduped by id.
export function listMyPostsSync() {
  const persisted = loadMyPostsRaw();
  const inMemoryOwned = FEED_POSTS_V2.filter((p) => p?.createdByCurrentUser === true);
  const byId = new Map();
  for (const p of [...persisted, ...inMemoryOwned]) {
    if (p && p.id && !byId.has(p.id)) byId.set(p.id, p);
  }
  return [...byId.values()].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export async function listMyPosts() {
  return listMyPostsSync();
}

// #1185 — «Мои публикации»: a «Попутчик» request is published as a ride order, not a feed post,
// so the own open orders join the list through the same projection the feed shows.
export function listMyPublicationsSync() {
  const ownOrders = listRideOrdersAsFeedPosts().filter((p) => p.createdByCurrentUser === true);
  const byId = new Map();
  for (const p of [...listMyPostsSync(), ...ownOrders]) {
    if (p && p.id && !byId.has(p.id)) byId.set(p.id, p);
  }
  return [...byId.values()].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

// ── Inbox foundation (BD-RIDE-INBOX-01 + BD-RIDE-INBOX-02) ─────
// Lightweight, in-memory mock for the "Входящие" hub.
//   kind:    'response' | 'message' | 'ride'
//   tab:     virtual grouping key (responses | messages | rides)
//   role:    'passenger' | 'driver' — viewer's role in this thread
//   actor:   counterparty name (driver name for passenger view, etc.)
//   actorRole: display label («Водитель», «Пассажир»)
//   route:   { from, to } — ride/order summary
//   status:  normalized status key — see STATUS_LABEL/STATUS_TONE
//   summary: last message / response summary (one-liner)
//   time:    mock recency string
//   unread:  affects unread badge + visual accent
//   primary: { label, href }   — primary safe action
//   secondary: { label, href } — optional helper action (often Chat)
//   href:    fallback open-target if no primary action
const INBOX_ITEMS_V1 = [
  {
    id:        'inbox-response-1',
    kind:      'response',
    tab:       'responses',
    role:      'passenger',
    actor:     'Рустам К.',
    actorRole: 'Водитель · ★ 4,92',
    route:     { from: 'Внуково', to: 'Парк Победы' },
    status:    'NEW_RESPONSE',
    summary:   'Подъеду к подъезду №3, позвоню. Цена 950 ₽, подача 4 мин.',
    time:      '2 мин',
    unread:    true,
    // href is re-pointed at the current demo order id by ensureDemoResponseOrder()
    // when the Inbox mounts (the demo order id regenerates per lifecycle).
    primary:   { label: 'Посмотреть отклик', href: '/responses?state=list' },
    secondary: { label: 'В чат',             href: '/chat?responseId=response_1' },
  },
  {
    id:        'inbox-response-2',
    kind:      'response',
    tab:       'responses',
    role:      'driver',
    actor:     'Анна М.',
    actorRole: 'Пассажир',
    route:     { from: 'Аэропорт Внуково', to: 'м. Парк Победы' },
    status:    'WAITING_REPLY',
    summary:   'Готова к 07:00, 1 чемодан. Подтвердите подачу, пожалуйста.',
    time:      '8 мин',
    unread:    true,
    primary:   { label: 'Ответить пассажиру', href: '/respond?postId=trip-2' },
    secondary: { label: 'В чат',              href: '/chat?responseId=response_2' },
  },
  {
    id:        'inbox-message-1',
    kind:      'message',
    tab:       'messages',
    role:      'driver',
    actor:     'Анна М.',
    actorRole: 'Пассажир',
    route:     { from: 'Аэропорт Внуково', to: 'м. Парк Победы' },
    status:    'ACCEPTED',
    summary:   'Спасибо! Буду ждать у выхода №2, ориентир — кофейня.',
    time:      '14 мин',
    unread:    true,
    primary:   { label: 'Открыть чат',       href: '/chat?tripId=trip-2' },
    secondary: { label: 'К активной поездке', href: '/active-ride?role=driver&tripId=trip-2&status=DRIVER_EN_ROUTE' },
  },
  {
    id:        'inbox-ride-1',
    kind:      'ride',
    tab:       'rides',
    role:      'passenger',
    actor:     'Рустам К.',
    actorRole: 'Водитель · Toyota Camry',
    route:     { from: 'ТЦ Мега', to: 'Аэропорт, терминал B' },
    status:    'DRIVER_EN_ROUTE',
    summary:   'Водитель в пути · подача через 4 мин.',
    time:      '1 мин',
    unread:    false,
    primary:   { label: 'К поездке',  href: '/active-ride?role=passenger&status=DRIVER_EN_ROUTE' },
    secondary: { label: 'Открыть чат', href: '/chat?tripId=trip-mega-vnukovo' },
  },
  {
    id:        'inbox-ride-2',
    kind:      'ride',
    tab:       'rides',
    role:      'driver',
    actor:     'Анна М.',
    actorRole: 'Пассажир',
    route:     { from: 'Внуково', to: 'Парк Победы' },
    status:    'IN_PROGRESS',
    summary:   'Везёте пассажира. До места ~28 мин.',
    time:      'сейчас',
    unread:    true,
    primary:   { label: 'Продолжить поездку', href: '/active-ride?role=driver&tripId=feed-trip-2&status=IN_PROGRESS' },
    secondary: { label: 'В чат',              href: '/chat?tripId=feed-trip-2' },
  },
  {
    id:        'inbox-ride-3',
    kind:      'ride',
    tab:       'rides',
    role:      'passenger',
    actor:     'Сергей Л.',
    actorRole: 'Водитель · ★ 4,78',
    route:     { from: 'Казань', to: 'Москва' },
    status:    'COMPLETED',
    summary:   'Поездка завершена. Оставьте оценку, если ещё не делали.',
    time:      'вчера',
    unread:    false,
    primary:   { label: 'Открыть чат',     href: '/chat?tripId=trip-3' },
    secondary: { label: 'Посмотреть пост', href: '/post?id=trip-3' },
  },
];

// Normalized status copy for the ride/order flow. Matches active-ride
// language so inbox surfaces stay coherent with the live flow screens.
export const INBOX_STATUS_LABEL = {
  NEW_RESPONSE:    'Новый отклик',
  WAITING_REPLY:   'Ждём ответа',
  ACCEPTED:        'Принят',
  DRIVER_EN_ROUTE: 'Водитель едет',
  IN_PROGRESS:     'В пути',
  COMPLETED:       'Завершено',
  CANCELED:        'Отменено',
};

// Visual tone for status badges — maps to existing bd-badge variants.
export const INBOX_STATUS_TONE = {
  NEW_RESPONSE:    'accent',
  WAITING_REPLY:   'warning',
  ACCEPTED:        'success',
  DRIVER_EN_ROUTE: 'info',
  IN_PROGRESS:     'info',
  COMPLETED:       'muted',
  CANCELED:        'danger',
};

// #1185 — which inbox items the user has opened. The items themselves are still the demo seed
// (real data is #1190); only the ids of opened ones are stored, so «непрочитанных» goes down when
// an item is opened and stays down after a reload. User-scoped: cleared at the auth boundary.
const INBOX_READ_KEY = 'bazardrive.inbox_read.v1';
const INBOX_READ_MAX = 200;

function readInboxReadIds() {
  try {
    const raw = localStorage.getItem(INBOX_READ_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string' && id) : [];
  } catch {
    return [];
  }
}

export function markInboxItemRead(id) {
  if (typeof id !== 'string' || !id) return false;
  const ids = readInboxReadIds();
  if (ids.includes(id)) return true;
  ids.push(id);
  try {
    localStorage.setItem(INBOX_READ_KEY, JSON.stringify(ids.slice(-INBOX_READ_MAX)));
    return true;
  } catch {
    return false;
  }
}

export function clearInboxReadStore() {
  try { localStorage.removeItem(INBOX_READ_KEY); } catch {}
}

export async function listInboxItems() {
  // Return a defensive copy so screens cannot mutate the seed.
  const read = new Set(readInboxReadIds());
  return INBOX_ITEMS_V1.map((item) => {
    const copy = { ...item };
    if (read.has(copy.id)) copy.unread = false;
    return copy;
  });
}

// ── Legacy posts (classic announcements board) ─────────────────
const STORE_KEY = 'bazardrive.posts.v1';

const SEED = [
  {
    id: 1,
    title: 'Аренда KIA Rio посуточно',
    body: 'Чистый салон, полный бак, без водителя. Алматы и пригород. Залог 50 000 ₸.',
    tags: ['аренда', 'алматы', 'авто'],
    author: 'Айдос',
    createdAtOffsetMs: -1000 * 60 * 35,
  },
  {
    id: 2,
    title: 'Камри 70 — комплект зимней резины Bridgestone 215/55 R17',
    body: 'Использовалась один сезон. Износ 5%. Самовывоз с СТО на Сейфуллина.',
    tags: ['запчасти', 'астана'],
    author: 'Нурлан',
    createdAtOffsetMs: -1000 * 60 * 60 * 26,
  },
  {
    id: 3,
    title: 'Ищу попутку Алматы → Бишкек',
    body: 'Один пассажир без багажа. Готов разделить топливо. Выезд утром в субботу.',
    tags: ['попутка'],
    author: 'Жанибек',
    createdAtOffsetMs: -1000 * 60 * 60 * 5,
  },
  {
    id: 4,
    title: 'Hyundai Accent на свадьбу с водителем',
    body: 'Белый, с лентами и куклой. 4 часа аренды, проезд по городу включён.',
    tags: ['свадьба', 'шымкент'],
    author: 'Алия',
    createdAtOffsetMs: -1000 * 60 * 60 * 50,
  },
];

let cache = null;

function seedFresh() {
  const now = Date.now();
  return SEED.map(({ createdAtOffsetMs, ...rest }) => ({
    ...rest,
    createdAt: now + createdAtOffsetMs,
  }));
}

function load() {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        cache = parsed;
        return cache;
      }
    }
  } catch {
    // fall through to seed
  }
  cache = seedFresh();
  persist();
  return cache;
}

function persist() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(cache));
  } catch {
    // storage unavailable — keep cache in-memory only
  }
}

function nextId() {
  return load().reduce((max, p) => Math.max(max, p.id || 0), 0) + 1;
}

export async function listPosts() {
  const posts = load().slice();
  posts.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return posts;
}

export async function createPost({ title, body, tags }) {
  const post = {
    id: nextId(),
    title: String(title ?? '').trim(),
    body: String(body ?? '').trim(),
    tags: Array.isArray(tags) ? tags.filter(Boolean).map(String) : [],
    author: 'Вы',
    createdAt: Date.now(),
  };
  cache = [post, ...load()];
  persist();
  return post;
}

export function _resetForTests() {
  cache = null;
  try { localStorage.removeItem(STORE_KEY); } catch {}
}

// ── Ride orders (BD-MAP-05 OrderMapDraft) ──────────────────────
// Local mock passenger orders created from the routeDraft. No backend,
// no driver assignment, no push — just a localStorage list newest-first
// so DriverMap / nearby-orders surfaces can list them later.
const RIDE_ORDERS_KEY = 'bazardrive.ride_orders.v1';

function loadRideOrdersRaw() {
  try {
    if (typeof localStorage === 'undefined' || !localDataAvailable()) return [];
    const raw = localStorage.getItem(RIDE_ORDERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function persistRideOrders(list) {
  try {
    if (typeof localStorage === 'undefined' || !localDataAvailable()) return;
    localStorage.setItem(RIDE_ORDERS_KEY, JSON.stringify(list));
  } catch {
    // fail soft
  }
}

// BD-ACTIVE-07 — Sanitize the passenger snapshot pinned at order
// creation. Stored as-is on the canonical ride order so later
// driver-side accept / active-ride / chat / history surfaces never have
// to fall back to a seed/mock passenger ("Анна М.") that belongs to a
// different orderId.
function sanitizePassengerSnapshot(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) return null;
  const initials = typeof input.initials === 'string' && input.initials.trim()
    ? input.initials.trim()
    : name.charAt(0).toUpperCase();
  const phoneMasked = typeof input.phoneMasked === 'string' ? input.phoneMasked.trim() : '';
  const comment = typeof input.comment === 'string' ? input.comment.trim() : '';
  const authorId = typeof input.authorId === 'string' && input.authorId.trim()
    ? input.authorId.trim()
    : null;
  return {
    name,
    initials,
    phoneMasked,
    comment,
    authorId,
    isCurrentUser: input.isCurrentUser === true,
  };
}

export async function createRideOrder(input = {}) {
  const order = {
    id: `order-${Date.now()}`,
    type: input.type === 'ride_order' ? 'ride_order' : 'passenger_request',
    source: input.source === 'feed' ? 'feed' : 'map',
    // BD-PROFILE-01 / #717 — origin marker: which surface created the order. The
    // driver's «количество поездок» counts ONLY passenger-created orders, so a
    // driver-surface order (driver_map «Создать тестовый заказ») marks itself
    // 'driver' and is excluded by countCompletedPassengerTrips().
    createdByRole: input.createdByRole === 'driver' ? 'driver' : 'passenger',
    pickup: input.pickup ?? null,
    dropoff: input.dropoff ?? null,
    distanceKm: Number(input.distanceKm) || 0,
    durationMin: Number(input.durationMin) || 0,
    estimatedPrice: Number(input.estimatedPrice) || 0,
    estimatedPriceLabel: typeof input.estimatedPriceLabel === 'string'
      ? input.estimatedPriceLabel.trim()
      : '',
    scheduledMode: input.scheduledMode === 'later' ? 'later' : 'now',
    scheduledAt: input.scheduledAt ?? new Date().toISOString(),
    scheduledLabel: typeof input.scheduledLabel === 'string'
      ? input.scheduledLabel.trim()
      : '',
    comment: typeof input.comment === 'string' ? input.comment : '',
    // BD-ACTIVE-07 — Per-order passenger snapshot captured at creation.
    // Carries the order author's identity so driver-side accept can hand
    // off the right passenger to /active-ride without falling back to
    // the demo "Анна М." seed.
    passenger: sanitizePassengerSnapshot(input.passenger),
    status: 'CREATED',
    createdAt: new Date().toISOString(),
  };
  // #784 CUT-3: a driver-surface TEST order (createdByRole 'driver') or any input.local stays on the
  // LOCAL mock path even when the backend is on — it must NOT pollute the shared server (its
  // createdByRole marker isn't sent over POST, so the server would expose it as a normal order).
  const localOnly = input.local === true || order.createdByRole === 'driver';
  // On a live backend, POST the order and return the server's authoritative copy (its
  // id/passenger.isCurrentUser/etc.). A rejected POST propagates to the caller (handlePublish
  // surfaces it, no success card). When the backend is OFF (or localOnly) this is the local-mock path.
  if (isBackendEnabled() && !localOnly) {
    const isCurrent = captureAccountEffect();
    const r = await apiFetch('/orders', {
      method: 'POST',
      body: {
        type: order.type,
        source: order.source,
        pickup: order.pickup,
        dropoff: order.dropoff,
        distanceKm: order.distanceKm,
        durationMin: order.durationMin,
        estimatedPrice: order.estimatedPrice,
        estimatedPriceLabel: order.estimatedPriceLabel,
        scheduledMode: order.scheduledMode,
        scheduledAt: order.scheduledAt,
        scheduledLabel: order.scheduledLabel,
        comment: order.comment,
        passenger: order.passenger,
      },
    });
    // Bridge the server order into the local store (transitional) so local reads — getOrderById /
    // the passenger's own feed / the post-create /responses CTA — find the just-created order until
    // those reads cut over (CUT-4). Cleared on logout with the rest of bazardrive.ride_orders.v1.
    requireCurrentEffect(isCurrent);
    persistRideOrders([r.order, ...loadRideOrdersRaw()]);
    return r.order;
  }
  const list = [order, ...loadRideOrdersRaw()];
  persistRideOrders(list);
  return order;
}

// #1181 — the current user's own order that is still open for this exact route, newest first,
// or null. Used by the order form so a reload, Back or «new order» on the same route shows the
// order already published instead of a fresh form that silently creates a second one. Reads the
// local order store, which also mirrors the user's own server orders (see createRideOrder).
// Own = the passenger snapshot says so; demo fixtures and driver-surface test orders never match.
export function findOwnOpenOrderForRoute({ pickupLabel, dropoffLabel } = {}) {
  const from = typeof pickupLabel === 'string' ? pickupLabel.trim() : '';
  const to = typeof dropoffLabel === 'string' ? dropoffLabel.trim() : '';
  if (!from || !to) return null;
  const label = (point) => (point && typeof point.label === 'string' ? point.label.trim() : '');
  const found = loadRideOrdersRaw().find((o) => o && typeof o.id === 'string' && o.id
    && o.status === 'CREATED' && !o.demo && o.createdByRole !== 'driver'
    && o.passenger?.isCurrentUser === true
    && label(o.pickup) === from && label(o.dropoff) === to);
  return found ? { ...found } : null;
}

export async function listNearbyOrders({ signal } = {}) {
  // #784 CUT-3: on a live backend, the nearby/feed read is the server's CREATED orders.
  if (isBackendEnabled()) {
    const r = await apiFetch('/orders', { signal });
    // Fail LOUD on a malformed envelope (matches the feed cutover) so loadResource shows the retry
    // overlay instead of masking a contract break as an empty DriverMap.
    if (!Array.isArray(r.items)) {
      throw new ApiError({ status: 0, code: 'BAD_RESPONSE', retryable: true, message: 'malformed /orders response' });
    }
    return r.items.filter((o) => o && o.status === 'CREATED');
  }
  return loadRideOrdersRaw()
    .filter((o) => o && o.status === 'CREATED' && !o.demo)
    .slice(0, 20);
}

// #784 CUT-4 (matching, offer→select) — the three backend seam calls for the
// offer/select resource. Each is dark by default: the apiFetch sits behind an
// isBackendEnabled() guard, so the OFF/mock path never reaches the network and
// the screens fall through to their existing local bazardrive.responses.v1
// behaviour. The driver-offer write keeps its local response write (off-path +
// the /chat?responseId handoff); these helpers add the server side only.

// Driver makes an offer on a canonical ride order. Returns the server offer (or
// null when OFF — the caller already guards, so OFF never invokes this).
// #1113 — the car as separate fields; the server requires the plate (full here: the server masks it
// for the passenger's offers list and shows it in full on the ride). Empty fields are left out.
function offerVehicleFields({ vehicleModel, vehicleColor, vehiclePlate }) {
  const fields = {};
  if (typeof vehicleModel === 'string' && vehicleModel.trim()) fields.vehicleModel = vehicleModel.trim();
  if (typeof vehicleColor === 'string' && vehicleColor.trim()) fields.vehicleColor = vehicleColor.trim();
  if (typeof vehiclePlate === 'string' && vehiclePlate.trim()) fields.vehiclePlate = vehiclePlate.trim();
  return fields;
}

export async function submitOfferToBackend({ orderId, driverName, car, price, message, vehicleModel, vehicleColor, vehiclePlate }) {
  const vehicle = offerVehicleFields({ vehicleModel, vehicleColor, vehiclePlate });
  if (isBackendEnabled()) {
    const r = await apiFetch('/matching/offers', {
      method: 'POST',
      body: { orderId, driverName, car, price, message, ...vehicle },
    });
    return r.offer;
  }
  return null;
}

// Owner (passenger) reads the offers on their order. Fails LOUD on a malformed
// envelope (matches listNearbyOrders) rather than masking a contract break.
export async function listOrderOffers(orderId) {
  if (isBackendEnabled()) {
    const r = await apiFetch(`/matching/offers?orderId=${encodeURIComponent(orderId)}`);
    if (!Array.isArray(r.items)) {
      throw new ApiError({ status: 0, code: 'BAD_RESPONSE', retryable: true, message: 'malformed /matching/offers response' });
    }
    return r.items;
  }
  return [];
}

// Owner selects a driver's offer; the server bootstraps the ride in one tx and
// returns { order, assignment, ride }. A 409 means another select already won.
export async function selectOfferOnBackend({ orderId, driverId }) {
  if (isBackendEnabled()) {
    const r = await apiFetch('/matching/select', { method: 'POST', body: { orderId, driverId } });
    return r;
  }
  return null;
}

// #784 CUT-5 (ride-state READ + STATUS WRITE + realtime POLL) — the three backend seam calls for
// the active-ride lifecycle. Each apiFetch sits behind an isBackendEnabled() guard (the OFF/mock
// path — findActiveRide / updateActiveRideStatus on the local ride store — never reaches the
// network). A server ride only exists once a backend /matching/select bootstrapped it; for a
// purely-local demo/mock ride GET /ride-state/rides/:tripId is a 404 the caller treats as "this is
// a local ride" and stays on the mock.

// READ the participant-gated ride snapshot. Returns serializeRide (status/role/passenger/driver/
// route/order/cancel/timestamps), or throws (404 RIDE_NOT_FOUND / 403 FORBIDDEN / bad envelope) —
// the active-ride caller catches and keeps the local ride, so a non-server ride is unaffected.
export async function getRideFromBackend(tripId, { signal } = {}) {
  if (isBackendEnabled()) {
    const r = await apiFetch(`/ride-state/rides/${encodeURIComponent(tripId)}`, { signal });
    if (!r || typeof r.ride !== 'object' || !r.ride) {
      throw new ApiError({ status: 0, code: 'BAD_RESPONSE', retryable: false, message: 'malformed ride response' });
    }
    return r.ride;
  }
  return null;
}

// #1174 — DISCOVER the caller's own unfinished rides: [{ tripId, status, role }], newest first
// (GET /ride-state/active). Ids only — the ride itself still comes from getRideFromBackend. Used
// when this device holds no record of the ride (the driver left the offer overlay, reloaded, or
// signed in on another device). Backend OFF: [] — every local ride is already in the local store.
// `role` ('driver' | 'passenger') is filtered on the server BEFORE its limit of 5, so the side
// asked for is never hidden behind newer rides of the other side.
export async function listMyOpenRidesFromBackend({ signal, role } = {}) {
  if (isBackendEnabled()) {
    const query = role === 'driver' || role === 'passenger' ? `?role=${role}` : '';
    const r = await apiFetch(`/ride-state/active${query}`, { signal });
    if (!r || !Array.isArray(r.items)) {
      throw new ApiError({ status: 0, code: 'BAD_RESPONSE', retryable: true, message: 'malformed /ride-state/active response' });
    }
    return r.items.filter((item) => item && typeof item.tripId === 'string' && item.tripId);
  }
  return [];
}

// #784 driver handoff — after the driver offers (POST /matching/offers) the ride's tripId is the
// deterministic trip_<orderId>. Poll GET /ride-state/rides/:tripId (participant-gated): 404 = the
// passenger has not selected yet (PENDING), 200 = this driver IS the ride participant (SELECTED/WON),
// 403 = the ride exists but another driver was chosen (REJECTED). The apiFetch stays behind the
// isBackendEnabled() guard via getRideFromBackend (the structural seam pin holds). 'error' = transient.
export async function pollOfferOutcome(orderId) {
  if (!isBackendEnabled()) return { state: 'off' };
  const tripId = `trip_${orderId}`;
  try {
    const ride = await getRideFromBackend(tripId);
    return { state: 'won', tripId, ride };
  } catch (err) {
    if (err && err.status === 404) return { state: 'pending' };
    if (err && err.status === 403) return { state: 'rejected' };
    return { state: 'error' };
  }
}

// WRITE a status transition. Idempotent (same-status is a server no-op), terminal-freeze
// (409 RIDE_TERMINAL), participant-gated. Returns the updated serializeRide.
function buildRideStatusPatchBody(status, cancel) {
  const body = { status };
  if (cancel && typeof cancel === 'object' && !Array.isArray(cancel)) {
    const reason = typeof cancel.reason === 'string' ? cancel.reason.trim() : '';
    const comment = typeof cancel.comment === 'string' ? cancel.comment.trim() : '';
    if (reason) body.cancel = { reason, ...(comment ? { comment } : {}) };
  }
  return body;
}

export async function patchRideStatus(tripId, status, { signal, cancel } = {}) {
  if (isBackendEnabled()) {
    const r = await apiFetch(`/ride-state/rides/${encodeURIComponent(tripId)}/status`, {
      method: 'PATCH',
      body: buildRideStatusPatchBody(status, cancel),
      signal,
    });
    return (r && r.ride) || null;
  }
  return null;
}

// A ride write the server refused because the ride and its order are out of step (#1051). The
// pair is repaired on the server, never by repeating the request — the copy says so.
export const ORDER_LIFECYCLE_MISMATCH = 'ORDER_LIFECYCLE_MISMATCH';
export const ORDER_LIFECYCLE_MISMATCH_TEXT = 'Поездка и заказ на сервере расходятся. Повтор не поможет — обратитесь в поддержку.';

// #1049 — the owner withdraws an order before any driver is selected: POST /orders/:id/cancel
// (CREATED -> CANCELED, open offers rejected; a repeat is 200). An order that already has a driver
// is 409 ORDER_NOT_CANCELABLE (its ride is canceled instead); a driver-mode session is 403
// PASSENGER_ROLE_REQUIRED. Only a confirmed CANCELED order moves the transitional local copy.
export const ORDER_NOT_CANCELABLE = 'ORDER_NOT_CANCELABLE';
export async function cancelOrderOnBackend(orderId, { signal } = {}) {
  if (isBackendEnabled()) {
    const isCurrent = captureAccountEffect();
    const r = await apiFetch(`/orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST', signal });
    requireCurrentEffect(isCurrent);
    if (!r || typeof r.order !== 'object' || !r.order || r.order.status !== 'CANCELED') {
      throw new ApiError({ status: 0, code: 'BAD_RESPONSE', retryable: true, message: 'malformed order cancel response' });
    }
    updateTripStatus(orderId, 'CANCELED');
    return r.order;
  }
  return null;
}

// #1188 — the same withdrawal with the backend OFF, where the local order store is the only
// record. Own = the passenger snapshot says so (the rule of findOwnOpenOrderForRoute): a demo
// fixture, a driver-surface test order and someone else's order are never the caller's to cancel.
export function isOwnLocalOrder(order) {
  return !!order && typeof order.id === 'string' && !!order.id && !order.demo
    && order.createdByRole !== 'driver' && order.passenger?.isCurrentUser === true;
}

// CREATED -> CANCELED on the local copy. Returns the canceled order, or null when there is nothing
// to cancel here: the backend is ON (cancelOrderOnBackend owns it), the order is not the caller's,
// or it is no longer open (a driver was selected, or it is already canceled).
export function cancelOwnLocalOrder(orderId) {
  if (isBackendEnabled()) return null;
  const order = loadRideOrdersRaw().find((o) => o && o.id === orderId);
  if (!isOwnLocalOrder(order) || order.status !== 'CREATED') return null;
  return updateTripStatus(orderId, 'CANCELED');
}

// #1188 — the owner edits an open order in place: the price, the time or the comment (the route is
// a new order). `terms` carries only what changed; labels are left to the record keeper, which
// makes a price label for a new price and drops a time label the new time no longer matches.
// Backend ON: PATCH /orders/:id (the server rejects the open offers on a new price and marks them
// «made for the previous terms» on a new time or comment; 409 ORDER_NOT_EDITABLE once a driver is
// chosen or the order is canceled; 403 PASSENGER_ROLE_REQUIRED in driver mode) and the server copy
// replaces the transitional local one. Backend OFF: the local store is the record, under the rule of
// cancelOwnLocalOrder (own, still CREATED); anything else is the same ORDER_NOT_EDITABLE refusal.
export const ORDER_NOT_EDITABLE = 'ORDER_NOT_EDITABLE';
const EDITABLE_ORDER_TERMS = ['estimatedPrice', 'scheduledMode', 'scheduledAt', 'comment'];

function editableOrderTerms(terms) {
  const out = {};
  if (!terms || typeof terms !== 'object') return out;
  for (const key of EDITABLE_ORDER_TERMS) {
    if (terms[key] !== undefined) out[key] = terms[key];
  }
  return out;
}

// The local copy after an edit, by the server's rules (server/src/domain/order-terms-change.js).
function applyOrderTerms(order, terms, now = new Date().toISOString()) {
  const next = { ...order };
  const price = terms.estimatedPrice !== undefined ? Number(terms.estimatedPrice) || 0 : undefined;
  const priceChanged = price !== undefined && price !== (Number(order.estimatedPrice) || 0);
  if (priceChanged) {
    next.estimatedPrice = price;
    next.estimatedPriceLabel = price > 0 ? `${price.toLocaleString('ru-RU')} ₽` : '';
  }
  const timeChanged = (terms.scheduledMode !== undefined && terms.scheduledMode !== order.scheduledMode)
    || (terms.scheduledAt !== undefined && terms.scheduledAt !== order.scheduledAt);
  if (timeChanged) {
    if (terms.scheduledMode !== undefined) next.scheduledMode = terms.scheduledMode;
    if (terms.scheduledAt !== undefined) next.scheduledAt = terms.scheduledAt;
    next.scheduledLabel = '';
  }
  let commentChanged = false;
  if (terms.comment !== undefined) {
    const before = (typeof order.comment === 'string' && order.comment.trim())
      || (typeof order.passenger?.comment === 'string' ? order.passenger.comment.trim() : '');
    commentChanged = before !== terms.comment.trim();
    next.comment = terms.comment;
    if (order.passenger && typeof order.passenger === 'object') next.passenger = { ...order.passenger, comment: terms.comment };
  }
  if (priceChanged || timeChanged || commentChanged) next.termsChangedAt = now;
  if (priceChanged) next.priceChangedAt = now;
  return { next, priceChanged, termsChanged: priceChanged || timeChanged || commentChanged, at: now };
}

export async function updateOwnOrderTerms(orderId, terms, { signal } = {}) {
  const body = editableOrderTerms(terms);
  const list = loadRideOrdersRaw();
  const local = list.find((o) => o && o.id === orderId) || null;
  if (isBackendEnabled()) {
    if (!Object.keys(body).length) return local ? { ...local } : null;
    const isCurrent = captureAccountEffect();
    const r = await apiFetch(`/orders/${encodeURIComponent(orderId)}`, { method: 'PATCH', body, signal });
    requireCurrentEffect(isCurrent);
    if (!r || typeof r.order !== 'object' || !r.order || r.order.id !== orderId) {
      throw new ApiError({ status: 0, code: 'BAD_RESPONSE', retryable: true, message: 'malformed order edit response' });
    }
    const merged = local ? { ...local, ...r.order } : r.order;
    persistRideOrders(local
      ? loadRideOrdersRaw().map((o) => (o && o.id === orderId ? merged : o))
      : [merged, ...loadRideOrdersRaw()]);
    return merged;
  }
  if (!isOwnLocalOrder(local) || local.status !== 'CREATED') {
    throw Object.assign(new Error('order is not editable'), { code: ORDER_NOT_EDITABLE });
  }
  if (!Object.keys(body).length) return { ...local };
  const { next, priceChanged, termsChanged, at } = applyOrderTerms(local, body);
  persistRideOrders(list.map((o) => (o && o.id === orderId ? next : o)));
  // The open local offers on the order follow the edit, as the server's do.
  reconcileResponsesAfterOrderEdit(orderId, { priceChanged, termsChanged, at });
  return next;
}

// POLL the realtime cursor. Returns { tripId, status, events, cursor }; pass the prior cursor as
// `since` for an incremental read. The caller re-fetches the full snapshot when `status` changes.
export async function pollRide(tripId, since, { signal } = {}) {
  if (isBackendEnabled()) {
    const qs = since
      ? `?tripId=${encodeURIComponent(tripId)}&since=${encodeURIComponent(since)}`
      : `?tripId=${encodeURIComponent(tripId)}`;
    return apiFetch(`/realtime/poll${qs}`, { signal });
  }
  return null;
}

// BD-DRIVER-01 — driver accepts a published mock order. Mutates the
// stored order in place: status flips from CREATED → ACCEPTED so it
// drops out of listNearbyOrders() and a driver-side surface can pick
// it up later (active-ride mock). No backend, no driver assignment
// state machine, no push. Returns the updated order, or null if the
// id was not found / order was already non-CREATED.
export function acceptNearbyOrder(id) {
  if (typeof id !== 'string' || !id) return null;
  const list = loadRideOrdersRaw();
  let updated = null;
  const next = list.map((o) => {
    if (o && o.id === id && o.status === 'CREATED') {
      updated = {
        ...o,
        status: 'ACCEPTED',
        acceptedAt: new Date().toISOString(),
      };
      return updated;
    }
    return o;
  });
  if (!updated) return null;
  persistRideOrders(next);
  return updated;
}

export function clearRideOrdersStore() {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(RIDE_ORDERS_KEY);
  } catch {
    // fail soft
  }
}

// ── Canonical ride-order spine API (BD-RIDE-ORDER-UNIFY-01) ────
// Thin spine helpers over the same `bazardrive.ride_orders.v1` store so
// callers reach for one canonical surface regardless of entry point
// (Composer /new, OrderMapDraft, DriverMap, ActiveRide handoff).
// Names mirror the spec on issue #238:
//   getOrderById, acceptOrder, updateTripStatus.

export function getOrderById(id) {
  if (typeof id !== 'string' || !id) return null;
  const list = loadRideOrdersRaw();
  const found = list.find((o) => o && o.id === id);
  return found ? { ...found } : null;
}

// BD-RESPONSES-01 — the static Inbox "driver responded" notification
// (inbox-response-1) points at this canonical demo order so the passenger can
// open the offers board and actually BUILD the active ride (select → /active-ride),
// not hit a dead-end. Ride orders are runtime/localStorage data, so a static href
// alone resolves to nothing on a fresh load — this idempotently materialises the
// order. Called when the Inbox screen MOUNTS (not at module load), so the
// lifecycle smokes that start from an empty ride-order store are unaffected.
// BD-RESPONSES-01 — the demo "driver responded" order. Its id is REGENERATED per
// lifecycle (a fresh tripId each time), so a completed/canceled demo ride never
// leaves stale per-trip state for the next one to inherit (chat / ride_history /
// driver_receipts all key by tripId). It is therefore located by this marker, and
// the static Inbox notification's href is re-pointed at the current id each mount.
export const DEMO_RESPONSE_KIND = 'inbox-response';

function makeDemoResponseOrderId() {
  return 'order-demo-response-' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
}

// Re-point the static Inbox "driver responded" notification (inbox-response-1) at
// the current demo order id so its primary CTA opens a board whose select can build
// the active ride. listInboxItems() shallow-copies each item but shares the nested
// `primary` object, so this mutation is reflected to callers.
function pointInboxResponseAtOrder(orderId) {
  const item = INBOX_ITEMS_V1.find((it) => it && it.id === 'inbox-response-1');
  if (item && item.primary) item.primary.href = `/responses?orderId=${orderId}&state=list`;
}

export function ensureDemoResponseOrder() {
  const orders = loadRideOrdersRaw();
  let order = orders.find((o) => o && o.demo === true && o.demoKind === DEMO_RESPONSE_KIND) || null;
  if (order) {
    const linkedRide = findActiveRide(`trip_${order.id}`);
    // Preserve a live handoff (fresh CREATED, or ACCEPTED with an in-progress ride):
    // re-opening /inbox mid-trip must NOT disturb it. Only once the linked ride is
    // TERMINAL do we drop it and start a fresh lifecycle (with a new id) below.
    if (!linkedRide || !TERMINAL_ACTIVE_RIDE_STATUSES.has(linkedRide.status)) {
      pointInboxResponseAtOrder(order.id);
      return order;
    }
    const store = loadActiveRideStore();
    delete store[`trip_${order.id}`];
    saveActiveRideStore(store);
    order = null;
  }
  const now = new Date().toISOString();
  order = {
    id: makeDemoResponseOrderId(),
    type: 'passenger_request',
    source: 'map',
    pickup: { id: null, label: 'Внуково' },
    dropoff: { id: null, label: 'Парк Победы' },
    distanceKm: 24,
    durationMin: 38,
    estimatedPrice: 950,
    estimatedPriceLabel: '950',
    scheduledMode: 'now',
    scheduledAt: now,
    scheduledLabel: '',
    comment: '',
    passenger: null,
    status: 'CREATED',
    // Demo-only: keep this order OUT of the shared published-order surfaces
    // (Feed via rideOrderToFeedPost, DriverMap via listNearbyOrders) so a user
    // who only opens notifications never appears to have published a ride.
    demo: true,
    demoKind: DEMO_RESPONSE_KIND,
    createdAt: now,
  };
  // Drop any prior demo order (e.g. the just-finished one) — never stack them.
  const rest = orders.filter((o) => !(o && o.demo === true && o.demoKind === DEMO_RESPONSE_KIND));
  persistRideOrders([order, ...rest]);
  pointInboxResponseAtOrder(order.id);
  return order;
}

// Spine alias for acceptNearbyOrder — keeps the legacy export stable
// while exposing the name listed in the unified mock API contract.
export function acceptOrder(id) {
  return acceptNearbyOrder(id);
}

// BD-MAP-06 — Passenger order → DriverMap handoff link. Resolves the
// canonical active-ride tripId (`trip_<orderId>`) for the passenger's
// most recent order that a driver has already taken (ACCEPTED or
// IN_PROGRESS) AND whose shared active-ride record is still live. Used so
// /active-ride?role=passenger (with no explicit tripId in the URL) lands
// on the passenger's real handed-off trip instead of the demo ride.
//
// The ride-order status alone is not enough: a ride order can sit at
// ACCEPTED while its `active_ride.v1` record has already moved to a
// terminal status (COMPLETED / CANCELED / NO_SHOW). Returning that
// tripId would let the passenger entry reopen a stale, finished trip.
// So each candidate is cross-checked against the canonical active-ride
// record: skip when there is no record, or when it is terminal. Returns
// null when nothing live is found, so callers keep their demo fallback.
const HANDED_OFF_ORDER_STATUSES = new Set(['ACCEPTED', 'IN_PROGRESS']);
const TERMINAL_ACTIVE_RIDE_STATUSES = new Set(['COMPLETED', 'CANCELED', 'NO_SHOW']);

export function findLatestHandedOffOrderTripId({ orderFilter = null } = {}) {
  // loadRideOrdersRaw() is newest-first (createRideOrder unshifts), so
  // the first live match is the most recently handed-off active trip.
  for (const o of loadRideOrdersRaw()) {
    if (!o || typeof o.id !== 'string' || !HANDED_OFF_ORDER_STATUSES.has(o.status)) continue;
    // Optional caller scope is applied before selection, so an unrelated
    // newer order cannot hide a matching older handoff. Default is unchanged.
    if (orderFilter && !orderFilter(o)) continue;
    const tripId = `trip_${o.id}`;
    const ride = findActiveRide(tripId);
    // No seeded active-ride record → nothing to show; skip safely.
    if (!ride) continue;
    // Active ride already finished → do not reopen a terminal trip.
    if (TERMINAL_ACTIVE_RIDE_STATUSES.has(ride.status)) continue;
    return tripId;
  }
  return null;
}

// Allowed lifecycle transitions for a canonical ride order. CREATED is
// creation-only: createRideOrder() publishes a new order, while
// updateTripStatus() may only move an existing order forward through the
// mock lifecycle. Terminal statuses cannot be reopened into Feed/DriverMap.
const RIDE_ORDER_TRANSITIONS = {
  CREATED:     new Set(['ACCEPTED', 'CANCELED']),
  ACCEPTED:    new Set(['IN_PROGRESS', 'COMPLETED', 'CANCELED']),
  IN_PROGRESS: new Set(['COMPLETED', 'CANCELED']),
  COMPLETED:   new Set([]),
  CANCELED:    new Set([]),
};

export function updateTripStatus(id, status) {
  if (typeof id !== 'string' || !id) return null;
  if (typeof status !== 'string' || status === 'CREATED') return null;

  const list = loadRideOrdersRaw();
  let updated = null;

  const next = list.map((o) => {
    if (!o || o.id !== id) return o;

    const currentStatus = typeof o.status === 'string' ? o.status : 'CREATED';
    const allowedNext = RIDE_ORDER_TRANSITIONS[currentStatus];

    if (!allowedNext || !allowedNext.has(status)) {
      return o;
    }

    updated = {
      ...o,
      status,
      statusUpdatedAt: new Date().toISOString(),
    };

    return updated;
  });

  if (!updated) return null;
  persistRideOrders(next);
  return updated;
}

// PR #940 review-fix — the regular lifecycle writer above deliberately
// freezes terminal canonical orders. A participant-authorized Ride GET can,
// however, prove that a different terminal outcome committed on the server.
// Keep that narrow authority override here at the canonical-order store
// boundary instead of teaching a screen to rewrite bazardrive.ride_orders.v1
// directly. The caller must already have a successful authoritative read.
const AUTHORITATIVE_RIDE_TERMINAL_ORDER_PROJECTION = Object.freeze({
  COMPLETED: Object.freeze({ orderStatus: 'COMPLETED', timestampField: 'completedAt' }),
  CANCELED: Object.freeze({ orderStatus: 'CANCELED', timestampField: 'canceledAt' }),
  NO_SHOW: Object.freeze({ orderStatus: 'CANCELED', timestampField: 'canceledAt' }),
});

export function reconcileCanonicalOrderFromAuthoritativeTerminalRide(serverRide, expectedTripId) {
  if (!serverRide || typeof serverRide !== 'object' || Array.isArray(serverRide)) return null;
  const serverTripId = typeof serverRide.tripId === 'string' ? serverRide.tripId.trim() : '';
  const mountedTripId = typeof expectedTripId === 'string' ? expectedTripId.trim() : '';
  if (!serverTripId || serverTripId !== mountedTripId || !serverTripId.startsWith('trip_')) return null;
  const orderId = serverTripId.slice('trip_'.length);
  if (!orderId) return null;

  if (typeof serverRide.status !== 'string'
    || !Object.hasOwn(AUTHORITATIVE_RIDE_TERMINAL_ORDER_PROJECTION, serverRide.status)) return null;
  const projection = AUTHORITATIVE_RIDE_TERMINAL_ORDER_PROJECTION[serverRide.status];

  const rawTimestamp = serverRide.timestamps && serverRide.timestamps[projection.timestampField];
  const trimmedTimestamp = typeof rawTimestamp === 'string' ? rawTimestamp.trim() : '';
  const authoritativeTimestamp = trimmedTimestamp && Number.isFinite(Date.parse(trimmedTimestamp))
    ? trimmedTimestamp
    : null;
  const list = loadRideOrdersRaw();
  let reconciled = null;
  let changed = false;

  const next = list.map((order) => {
    if (!order || order.id !== orderId) return order;
    const existingTimestamp = typeof order.statusUpdatedAt === 'string'
      ? order.statusUpdatedAt.trim()
      : '';
    const reusableTimestamp = order.status === projection.orderStatus
      && existingTimestamp
      && Number.isFinite(Date.parse(existingTimestamp))
      ? existingTimestamp
      : null;
    const statusUpdatedAt = authoritativeTimestamp
      || reusableTimestamp
      || new Date().toISOString();
    if (order.status === projection.orderStatus && order.statusUpdatedAt === statusUpdatedAt) {
      reconciled = order;
      return order;
    }
    reconciled = { ...order, status: projection.orderStatus, statusUpdatedAt };
    changed = true;
    return reconciled;
  });

  if (!reconciled) return null;
  if (changed) persistRideOrders(next);
  return reconciled;
}

// BD-PROFILE-01 / #717 — the driver's «количество поездок» is DERIVED, not stored:
// it counts passenger-created ride orders (the bazardrive.ride_orders.v1 store) that
// the driver drove to LOGICAL COMPLETION (status COMPLETED). CANCELED / NO_SHOW /
// unfinished orders never count, and demo seeds are excluded. Returns the all-time
// total and the last-7-days count (by statusUpdatedAt — when the order went terminal).
export function countCompletedPassengerTrips() {
  const completed = loadRideOrdersRaw().filter(
    (o) => o && o.status === 'COMPLETED' && !o.demo && o.createdByRole !== 'driver',
  );
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const thisWeek = completed.filter((o) => {
    const t = Date.parse(o.statusUpdatedAt || o.completedAt || '');
    return Number.isFinite(t) && t >= weekAgo;
  }).length;
  return { total: completed.length, thisWeek };
}

// #1185 — the same two counts with the backend ON. There a completed ride is a row of the server
// history, not of this device's order store: a driver who drove on another device, or whose order
// was never mirrored here, read «0 поездок» after a completed ride. `entries` is the viewer's
// history as listHistoryFromBackend() returns it (rows exist for COMPLETED rides only, the newest
// 100); only the rides the viewer drove are counted.
export function countDriverHistoryTrips(entries, now = Date.now()) {
  const driven = (Array.isArray(entries) ? entries : []).filter((e) => e && e.role === 'driver');
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
  const thisWeek = driven.filter((e) => {
    const t = Date.parse(e.completedAt || '');
    return Number.isFinite(t) && t >= weekAgo;
  }).length;
  return { total: driven.length, thisWeek };
}

// ── Ride order → Feed projection (BD-RIDE-ORDER-UNIFY-01) ──────
// Read-side adapter: surfaces map-created CREATED ride orders as
// passenger ride cards in Feed without duplicating them into
// FEED_POSTS_V2 / MY_POSTS_KEY. bazardrive.ride_orders.v1 remains the
// single source of truth for ride orders.
function pointLabel(point, fallback) {
  if (point && typeof point.label === 'string' && point.label.trim()) {
    return point.label.trim();
  }
  return fallback;
}

function pad2(n) {
  return n < 10 ? `0${n}` : `${n}`;
}

function formatRideOrderTime(order) {
  if (!order || typeof order !== 'object') return 'Сейчас';
  if (order.scheduledMode !== 'later') return 'Сейчас';
  const ts = Date.parse(order.scheduledAt);
  if (!Number.isFinite(ts)) return 'Сейчас';
  const when = new Date(ts);
  const now  = new Date();
  const hhmm = `${pad2(when.getHours())}:${pad2(when.getMinutes())}`;
  const sameDay = when.getFullYear() === now.getFullYear()
    && when.getMonth() === now.getMonth()
    && when.getDate() === now.getDate();
  if (sameDay) return `Сегодня, ${hhmm}`;
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const isTomorrow = when.getFullYear() === tomorrow.getFullYear()
    && when.getMonth() === tomorrow.getMonth()
    && when.getDate() === tomorrow.getDate();
  if (isTomorrow) return `Завтра, ${hhmm}`;
  return `${pad2(when.getDate())}.${pad2(when.getMonth() + 1)}, ${hhmm}`;
}

// Preserves user-typed budget labels (`1 500`, `1 500 ₽`) when projecting
// ride orders into Feed, instead of falling back to numeric estimatedPrice
// which strips spaces and other formatting.
function formatMoneyLabel(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  return /₽\s*$/.test(text) ? text : `${text} ₽`;
}

function formatRideOrderPrice(order) {
  const label = formatMoneyLabel(order && order.estimatedPriceLabel);
  if (label) return label;

  const estimatedPrice = Number(order && order.estimatedPrice);
  return Number.isFinite(estimatedPrice) && estimatedPrice > 0
    ? `${estimatedPrice} ₽`
    : null;
}

function formatRideOrderWhen(order) {
  const label = String((order && order.scheduledLabel) || '').trim();
  if (label) return label;
  return formatRideOrderTime(order);
}

export function rideOrderToFeedPost(order, { authority = 'backend' } = {}) {
  if (!order || typeof order !== 'object') return null;
  if (order.demo) return null;
  if (order.status !== 'CREATED') return null;

  const id = String(order.id || '');
  if (!id) return null;

  const comment = typeof order.comment === 'string' ? order.comment.trim() : '';
  // Creation surface (source) is not authority. Only the local-store caller may
  // preserve ownership of pre-snapshot passenger orders; unknown authority fails closed.
  const orderAuthority = authority === 'local' ? 'local' : 'backend';
  const legacyLocalOwner = orderAuthority === 'local' && order.passenger == null
    && (order.createdByRole == null || order.createdByRole === 'passenger');
  const createdByCurrentUser = order.passenger?.isCurrentUser === true || legacyLocalOwner;

  return {
    id,
    orderId: id,
    source: order.source || 'map',
    canonical: 'ride_order',
    orderAuthority,
    type: 'trip',
    passenger: true,
    author: createdByCurrentUser ? 'Вы' : 'Пассажир',
    role: 'Пассажир',
    time: 'Только что',
    // #1125 R2 — the server's public projection shows other people the street without the
    // house, or no point at all when the address cannot be cut reliably: say so.
    from: pointLabel(order.pickup, order.projection === 'public' ? 'Адрес скрыт' : 'Точка подачи'),
    to: pointLabel(order.dropoff, order.projection === 'public' ? 'Адрес скрыт' : 'Точка назначения'),
    when: formatRideOrderWhen(order),
    // #1061 — /respond offers the pickup-timing choice only for a scheduled order.
    scheduledMode: order.scheduledMode === 'later' ? 'later' : 'now',
    scheduledAt: order.scheduledAt || null,
    price: formatRideOrderPrice(order),
    // #1061 — the numeric order price (null when unset) for /respond's chips and default.
    priceValue: Number(order.estimatedPrice) > 0 ? Number(order.estimatedPrice) : null,
    seats: null,
    body: comment || null,
    rideOrderStatus: order.status,
    createdAt: Date.parse(order.createdAt) || Date.now(),
    createdByCurrentUser,
    // #1188 — when the owner last changed the terms / the price (timestamps only). A driver's own
    // offer older than them was made for the previous terms, or rejected by the new price.
    termsChangedAt: typeof order.termsChangedAt === 'string' ? order.termsChangedAt : null,
    priceChangedAt: typeof order.priceChangedAt === 'string' ? order.priceChangedAt : null,
  };
}

export function listRideOrdersAsFeedPosts() {
  const raw = loadRideOrdersRaw();
  if (!Array.isArray(raw) || !raw.length) return [];
  const out = [];
  for (const order of raw) {
    const projected = rideOrderToFeedPost(order, { authority: 'local' });
    if (projected) out.push(projected);
  }
  out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return out;
}

export function mergeFeedAndRideOrderPosts(feedPosts, rideOrderPosts) {
  const feed = Array.isArray(feedPosts) ? feedPosts : [];
  const rides = Array.isArray(rideOrderPosts) ? rideOrderPosts : [];

  const canonicalIds = new Set();
  const dedupedRides = [];
  for (const p of rides) {
    if (!p || !p.id) continue;
    const idKey = String(p.id);
    if (canonicalIds.has(idKey)) continue;
    canonicalIds.add(idKey);
    dedupedRides.push(p);
  }

  if (!canonicalIds.size) return feed.slice();

  const filteredFeed = feed.filter((p) => {
    if (!p) return false;
    if (p.id && canonicalIds.has(String(p.id))) return false;
    if (p.orderId && canonicalIds.has(String(p.orderId))) return false;
    return true;
  });

  return [...dedupedRides, ...filteredFeed];
}

// ── Driver ride receipts (BD-RIDE-HISTORY-D-01, issue #381) ───────────────
// Canonical post-completion financial document for a driver's completed
// ride. The amounts are never computed by a screen (#1059):
// - backend-ON: the server derives them (BD-RIDE-AUTHORITY-01B-C) and
//   requestServerDriverReceipt stores the POST /history/receipts response;
// - backend-OFF: resolveMockDriverReceipt stands in for the server, applying
//   the same rule.
// Ride history, Driver payouts and the Trip receipt screen all READ this shape
// and only FORMAT it — they never recompute fare / commission / tip / net. No
// real payments, no balances, no tax / accounting math.
//
// Shape (the single source of truth for every completed-ride money surface):
//   { tripId, completedAt, fare, commission, tip, net, paymentMode, status }
// fare / tip / net are whole-ruble numbers; `commission` is stored already
// SIGNED (negative) so every reader formats it verbatim instead of
// re-deriving a sign. paymentMode is 'cash' | 'noncash'.
const DRIVER_RECEIPTS_KEY = 'bazardrive.driver_receipts.v1';

const VALID_PAYMENT_MODES = new Set(['cash', 'noncash']);

// Canonical demo receipt (issue #381). Always resolvable at
// /receipt?tripId=48-321 so the render gate + manual URLs work without first
// driving a live completion. Persisted receipts override it by tripId.
export const DEMO_DRIVER_RECEIPT = Object.freeze({
  tripId:      '48-321',
  completedAt: '2026-06-04T09:12:00.000Z',
  fare:        1540,
  commission:  -185,
  tip:         120,
  net:         1475,
  paymentMode: 'cash',
  status:      'completed',
});

function loadDriverReceiptsRaw() {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(DRIVER_RECEIPTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((r) => r && typeof r === 'object') : [];
  } catch {
    return [];
  }
}

function persistDriverReceipts(list) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(DRIVER_RECEIPTS_KEY, JSON.stringify(list));
  } catch {
    // storage unavailable — fail soft.
  }
}

function toReceiptInt(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function toReceiptTripId(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

// Normalize to the canonical receipt shape. Returns null when the identity
// (tripId) or any money field is missing / malformed, so a partial write can
// never poison the store or the receipt screen. This is the data boundary —
// it copies and rounds the persisted numbers but never combines them, so the
// "net computed once" invariant is preserved.
export function sanitizeDriverReceipt(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const tripId = toReceiptTripId(input.tripId);
  if (!tripId) return null;
  const fare = toReceiptInt(input.fare);
  const commission = toReceiptInt(input.commission);
  const tip = toReceiptInt(input.tip);
  const net = toReceiptInt(input.net);
  if (fare === null || commission === null || tip === null || net === null) return null;
  const paymentMode = VALID_PAYMENT_MODES.has(input.paymentMode) ? input.paymentMode : 'noncash';
  const completedAt = typeof input.completedAt === 'string' && input.completedAt.trim()
    ? input.completedAt.trim()
    : new Date().toISOString();
  return { tripId, completedAt, fare, commission, tip, net, paymentMode, status: 'completed' };
}

// Upsert a canonical receipt by tripId in the LOCAL store (newest write wins).
// Returns the sanitized receipt that was stored, or null when the input was
// unusable. Local only: since #1059 the server receipt is written by
// requestServerDriverReceipt, which never sends client amounts.
export function saveDriverReceipt(receipt) {
  const clean = sanitizeDriverReceipt(receipt);
  if (!clean) return null;
  const list = loadDriverReceiptsRaw().filter((r) => toReceiptTripId(r.tripId) !== clean.tripId);
  list.unshift(clean);
  persistDriverReceipts(list);
  return clean;
}

// Backend-OFF stand-in for the server's DEFAULT_RECEIPT_COMMISSION_PERCENT
// (server/src/config.js). Demo only — backend-ON amounts come from the server.
// smoke-driver-receipt-no-drift pins the two values equal.
export const MOCK_RECEIPT_COMMISSION_PERCENT = 12;

const roundHalfUpRubles = (value) => Math.floor(value + 0.5 + 1e-9);

// A fare basis is a number or a price label such as '950 ₽' / '1 480 ₽' / '763,5 ₽'.
function parseFareBasis(value) {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string') return Number.NaN;
  const cleaned = value.replace(/[\s  ₽]/g, '').replace(',', '.');
  return /^\d+(\.\d+)?$/.test(cleaned) ? Number(cleaned) : Number.NaN;
}

// Mirror of server/src/domain/receipt-amounts.js computeReceiptAmounts for the
// backend-OFF demo: fare = the agreed price rounded half up, commission =
// -round(fare * pct / 100) (never -0), tip = 0, net = fare + commission + tip.
// Returns null when there is no positive basis (the server's 409
// RECEIPT_FARE_UNKNOWN).
export function deriveMockReceiptAmounts(fareBasis) {
  const basis = parseFareBasis(fareBasis);
  if (!Number.isFinite(basis) || basis <= 0) return null;
  const fare = roundHalfUpRubles(basis);
  const commission = 0 - roundHalfUpRubles((fare * MOCK_RECEIPT_COMMISSION_PERCENT) / 100);
  const tip = 0;
  return { fare, commission, tip, net: fare + commission + tip };
}

// Backend-OFF receipt for a completed demo ride. Write-once like the server:
// an existing local receipt is returned as stored; otherwise the amounts come
// from deriveMockReceiptAmounts(fareBasis). Returns null without a basis.
// Never POSTs.
export function resolveMockDriverReceipt({ tripId, completedAt, paymentMode, fareBasis } = {}) {
  const existing = getReceipt(tripId);
  if (existing) return existing;
  const amounts = deriveMockReceiptAmounts(fareBasis);
  if (!amounts) return null;
  return saveDriverReceipt({ tripId, completedAt, paymentMode, status: 'completed', ...amounts });
}

// Backend-ON receipt for a server-confirmed completed ride (#1059). Sends
// only the trip id and payment mode: the server derives every amount, and a
// repeat POST returns the stored receipt. The response is persisted locally
// as-is, replacing any older client-computed receipt for the trip. Throws
// ApiError: the server's error (e.g. 409 RECEIPT_FARE_UNKNOWN), NETWORK, or
// BAD_RESPONSE when the receipt is malformed.
export async function requestServerDriverReceipt({ tripId, paymentMode } = {}) {
  if (!isBackendEnabled()) {
    throw new ApiError({ status: 0, code: 'BACKEND_DISABLED', retryable: false, message: 'backend is disabled' });
  }
  const r = await submitReceiptToBackend({ tripId, paymentMode });
  const srv = r && r.receipt;
  const clean = srv && typeof srv === 'object'
    ? sanitizeDriverReceipt({ ...srv, tripId: srv.tripId || tripId })
    : null;
  if (!clean || clean.tripId !== toReceiptTripId(tripId)) {
    throw new ApiError({ status: 0, code: 'BAD_RESPONSE', retryable: true, message: 'malformed receipt response' });
  }
  return saveDriverReceipt(clean);
}

// Read one receipt by tripId. Persisted receipts win; the canonical demo
// receipt (48-321) is the seed fallback so the render-gate URL always
// resolves. Returns null when nothing matches → missing-receipt fallback.
export function getReceipt(tripId) {
  const id = toReceiptTripId(tripId);
  if (!id) return null;
  const persisted = loadDriverReceiptsRaw().find((r) => toReceiptTripId(r.tripId) === id);
  if (persisted) return sanitizeDriverReceipt(persisted);
  if (id === DEMO_DRIVER_RECEIPT.tripId) return { ...DEMO_DRIVER_RECEIPT };
  return null;
}

// #784 CUT-6 (receipt/history vertical) — the backend seam for R08. Each apiFetch sits behind an
// isBackendEnabled() guard, so the OFF/mock path (loadRideHistory / readRideHistoryStatus / getReceipt
// on the local stores) never reaches the network. A server history entry only exists once a ride was
// bootstrapped + completed server-side; a receipt only once the driver POSTed it.

// Map a server serializeHistoryEntry to the SAME shape the local ride-history store uses, so
// profile.js renders server rows unchanged. role-dependent counterparty: passenger rows carry the
// driver (+ vehicle), driver rows carry the passenger (+ the earnings receipt). savedAt is derived
// from completedAt (the server has no savedAt). fare/distance/duration pass through (formatHistory*
// in profile handles a number or a label string).
function mapServerHistoryEntry(e) {
  if (!e || typeof e !== 'object') return null;
  const role = e.role === 'driver' ? 'driver' : 'passenger';
  const cp = e.counterparty || {};
  const entry = {
    role,
    tripId: e.tripId,
    completedAt: e.completedAt || null,
    savedAt: e.completedAt || null,
    route: {
      pickupLabel: (e.route && e.route.pickupLabel) || null,
      dropoffLabel: (e.route && e.route.dropoffLabel) || null,
    },
    fare: e.fare ?? null,
    distance: e.distance ?? null,
    duration: e.duration ?? null,
  };
  // The receipt (driver earnings doc) when the server carries it — mapped to the local receipt shape.
  if (e.receipt && typeof e.receipt === 'object') {
    entry.receipt = {
      tripId: e.tripId,
      completedAt: e.completedAt || null,
      fare: e.receipt.fare,
      commission: e.receipt.commission,
      tip: e.receipt.tip,
      net: e.receipt.net,
      paymentMode: e.receipt.paymentMode,
      status: 'completed',
    };
  }
  if (role === 'driver') {
    entry.passenger = { name: cp.name ?? null, initials: null, rating: cp.rating ?? null };
    if (entry.receipt === undefined) entry.receipt = null;
  } else {
    entry.driver = { name: cp.name ?? null, initials: null, rating: cp.rating ?? null };
    entry.vehicle = {
      model: (e.vehicle && e.vehicle.model) || null,
      color: (e.vehicle && e.vehicle.color) || null,
      plate: (e.vehicle && e.vehicle.plate) || null,
    };
    entry.rating = typeof e.rating === 'number' ? e.rating : 0;
    entry.tags = Array.isArray(e.tags) ? e.tags : [];
    entry.comment = typeof e.comment === 'string' ? e.comment : '';
  }
  return entry;
}

// HISTORY READ — the viewer's server history (both roles), mapped to the local entry shape. Fails
// LOUD on a malformed envelope (matches the order/offer reads). Returns [] when OFF (callers guard).
export async function listHistoryFromBackend() {
  if (isBackendEnabled()) {
    const r = await apiFetch('/history');
    if (!r || !Array.isArray(r.items)) {
      throw new ApiError({ status: 0, code: 'BAD_RESPONSE', retryable: true, message: 'malformed /history response' });
    }
    return r.items.map(mapServerHistoryEntry).filter(Boolean);
  }
  return [];
}

// RECEIPT READ — the server receipt for a trip, resolved from the viewer's history (no dedicated
// GET /receipt endpoint). Returns the local receipt shape, or null when absent.
export async function getReceiptFromBackend(tripId) {
  const id = toReceiptTripId(tripId);
  if (!id) return null;
  const items = await listHistoryFromBackend();
  const entry = items.find((e) => e && e.receipt && toReceiptTripId(e.tripId) === id);
  return entry ? entry.receipt : null;
}

// Async receipt reader used by trip_receipt (via loadResource): server when ON, local when OFF.
// getReceipt() itself stays SYNC (the driver completion flow + the forced-preview path call it
// synchronously) — this is the additive async path for the live receipt screen.
export async function getReceiptResolved(tripId) {
  // #784 CUT-6 — backend ON: prefer the server receipt, but FALL BACK to the locally-saved canonical
  // receipt when the server has none yet. saveDriverReceipt persists locally + fire-and-forget POSTs;
  // while that POST is pending / failed / swallowed (403/409), the local receipt is the user-facing
  // truth, so a payouts row -> /receipt must not render "Чек не найден". OFF: local getReceipt only.
  if (isBackendEnabled()) {
    const srv = await getReceiptFromBackend(tripId);
    if (srv) return srv;
    // #1070 п.3 — the local fallback is a receipt actually saved for this trip, never the
    // demo seed 48-321 (getReceipt's render-gate fallback is backend-OFF only).
    return toReceiptTripId(tripId) === DEMO_DRIVER_RECEIPT.tripId ? null : getReceipt(tripId);
  }
  return getReceipt(tripId);
}

// #1115 — READ-ONLY: the passenger's own completed ride for their «Квитанция о поездке» — the
// passenger history entry of the trip: GET /history with the backend ON (the server is the record,
// no local fallback), the local ride history OFF. Null when there is none.
export async function getPassengerTripResolved(tripId) {
  const id = typeof tripId === 'string' ? tripId.trim() : '';
  if (!id) return null;
  const entries = isBackendEnabled() ? await listHistoryFromBackend() : loadRideHistory();
  return (Array.isArray(entries) ? entries : [])
    .find((entry) => entry && entry.role === 'passenger' && entry.tripId === id) || null;
}

// RECEIPT WRITE — POST the driver's write-once earnings receipt. No amounts: the server derives
// fare / commission / tip / net (BD-RIDE-AUTHORITY-01B-C) and returns { receipt }.
export async function submitReceiptToBackend({ tripId, paymentMode }) {
  if (isBackendEnabled()) {
    return apiFetch('/history/receipts', {
      method: 'POST',
      body: { tripId, paymentMode },
    });
  }
  return null;
}

// List receipts newest-first for the Driver payouts surface. Persisted
// receipts are merged with the canonical demo seed (persisted wins by
// tripId) so the payouts list is never empty in the prototype.
export function listDriverReceipts() {
  const persisted = loadDriverReceiptsRaw()
    .map((r) => sanitizeDriverReceipt(r))
    .filter(Boolean);
  const seen = new Set(persisted.map((r) => r.tripId));
  const merged = seen.has(DEMO_DRIVER_RECEIPT.tripId)
    ? persisted
    : [...persisted, { ...DEMO_DRIVER_RECEIPT }];
  return merged.sort((a, b) => (Date.parse(b.completedAt) || 0) - (Date.parse(a.completedAt) || 0));
}

// #1070 п.2 — the Driver payouts list with the backend ON: the server's receipts (the viewer's
// history) plus the locally saved ones whose POST has not landed yet (server wins by tripId);
// never the demo receipt. Backend OFF keeps listDriverReceipts() with its demo seed.
export async function listDriverReceiptsResolved() {
  if (isBackendEnabled()) {
    const server = (await listHistoryFromBackend())
      .filter((e) => e && e.role === 'driver' && e.receipt)
      .map((e) => sanitizeDriverReceipt(e.receipt))
      .filter(Boolean);
    const seen = new Set(server.map((r) => r.tripId));
    const local = loadDriverReceiptsRaw()
      .map((r) => sanitizeDriverReceipt(r))
      .filter((r) => r && r.tripId !== DEMO_DRIVER_RECEIPT.tripId && !seen.has(r.tripId));
    return [...server, ...local]
      .sort((a, b) => (Date.parse(b.completedAt) || 0) - (Date.parse(a.completedAt) || 0));
  }
  return listDriverReceipts();
}

// #1061 / #1070 п.1 — the driver's «сегодня» while there is no shift service: the trips the
// server history lists as completed by this driver on the DEVICE's local calendar day (a ride at
// 23:59 local counts today, one at 00:01 is tomorrow's — whatever the server's UTC date is), and
// the net of their receipts. A completed trip without a receipt yet counts as a trip, adds no money.
function localDayKey(date) {
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

export function summarizeDriverToday(entries, now = new Date()) {
  const today = localDayKey(now);
  const tripIds = [];
  let earnings = 0;
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e || e.role !== 'driver' || typeof e.completedAt !== 'string') continue;
    const at = new Date(e.completedAt);
    if (Number.isNaN(at.getTime()) || localDayKey(at) !== today) continue;
    tripIds.push(e.tripId);
    const net = Number(e.receipt && e.receipt.net);
    if (Number.isFinite(net)) earnings += net;
  }
  return { trips: tripIds.length, earnings, tripIds };
}

export async function loadDriverTodayStats({ now } = {}) {
  if (isBackendEnabled()) {
    return summarizeDriverToday(await listHistoryFromBackend(), now || new Date());
  }
  return null;
}

export function clearDriverReceiptsStore() {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(DRIVER_RECEIPTS_KEY);
  } catch {
    // fail soft
  }
}
