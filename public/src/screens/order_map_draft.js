// BD-MAP-05 — OrderMapDraft.
// Turns the persisted routeDraft (BD-MAP-03 RoutePicker, gated by
// BD-MAP-04 RoutePreview) into a local mock passenger order. No backend,
// no Mapbox SDK, no payments, no auth — createRideOrder() pushes into
// localStorage and the success state confirms it visually.

import { escapeHtml } from '../util.js';
import { go, setPendingAction } from '../router.js';
import { createMapShell } from '../mapbox/map_shell.js';
import { user, captureAccountEffect } from '../state.js';
import {
  createRideOrder, findOwnOpenOrderForRoute, LOCAL_USER_ID,
  getOrderById, isOwnLocalOrder, updateOwnOrderTerms, ORDER_NOT_EDITABLE,
} from '../mock_api.js';
import { routeEstimateFor } from './route_picker.js';
import { roleGateCode, ROLE_GATE_TEXT, PROFILE_CTA_LABEL, PASSENGER_ROLE_REQUIRED } from '../role_gate.js';
import { enrichOrderPointWithCoords, maskPassengerPhone, shortRideNumber } from '../passenger_order_utils.js';

const ROUTE_DRAFT_KEY = 'bazardrive.route_draft.v1';
const FORM_DRAFT_KEY = 'bazardrive.order_form.v1';

const STATE = {
  VALID: 'valid',
  MISSING: 'missing',
};

// #1179 — no placeholder number: a profile without a phone says so. The old fallback
// «+7 (905) ··· 12-34» was shown as the user's own and stored on the order.
const NO_PHONE_LABEL = 'Телефон не указан';
const COMMENT_LIMIT = 200;
const PRICE_STEP = 50;
const PRICE_MIN = 0;
const PRICE_MAX = 100000;

const form = {
  mode: 'now',           // 'now' | 'later'
  date: '',              // YYYY-MM-DD when mode==='later'
  time: '',              // HH:MM when mode==='later'
  price: null,           // number | null — null means "use estimate"
  comment: '',
  publishing: false,
  errors: [],            // [{ key, copy, path }]
  // BD-MAP-08 — screen-local diagnostic notice surfaced near publish
  // actions so a tap on "Опубликовать заказ" never feels silent.
  // Shape: { tone: 'info' | 'warn' | 'error', text: string } | null.
  notice: null,
};

function setNotice(tone, text, action = null) {
  form.notice = { tone, text, action };
}

function clearNotice() {
  form.notice = null;
}

// BD-MAP-08 — debug channel, off by default. Flip on with
//   localStorage['bazardrive.debug.publish'] = '1'
// to trace each tap on "Опубликовать заказ" without spamming the
// normal console.
function isPublishDebug() {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem('bazardrive.debug.publish') === '1';
  } catch {
    return false;
  }
}

function debugPublish(...args) {
  if (!isPublishDebug()) return;
  try {
    console.debug('[publish]', ...args);
  } catch {
    // fail soft
  }
}

// BD-MAP-08 — surfaces an in-DOM trail of the most recent publish-flow
// events when debug mode is on, so we can diagnose silent-tap reports
// on Android Chrome (where opening DevTools is not always possible).
const debugTrail = [];
function pushDebugTrail(label, detail) {
  if (!isPublishDebug()) return;
  const stamp = new Date();
  const hh = String(stamp.getHours()).padStart(2, '0');
  const mm = String(stamp.getMinutes()).padStart(2, '0');
  const ss = String(stamp.getSeconds()).padStart(2, '0');
  const ms = String(stamp.getMilliseconds()).padStart(3, '0');
  debugTrail.push({ t: `${hh}:${mm}:${ss}.${ms}`, label, detail: detail || '' });
  while (debugTrail.length > 8) debugTrail.shift();
}

// BD-MAP-08 — single entry point for "the publish CTA must never feel
// silent". Sets a notice, optionally toggles publishing state, rerenders
// while preserving scroll, and scrolls the notice into view so the user
// sees feedback without having to chase the form.
function publishFeedback(root, tone, text, draft, opts = {}) {
  setNotice(tone, text, opts.action || null);
  if (typeof opts.publishing === 'boolean') form.publishing = opts.publishing;
  const ctx = opts.missing
    ? { state: STATE.MISSING, draft: null }
    : { state: STATE.VALID, draft };
  rerender(root, ctx);
  scrollFeedbackIntoView(root);
  debugPublish('feedback', { tone, text, publishing: form.publishing });
}

function scrollFeedbackIntoView(root) {
  // BD-MAP-08 — rerender replaces the entire scroll container, so the
  // visible feedback (notice, success card, or CTA) can end up below
  // the fold on tall forms. Walk a priority list that covers every
  // publish-flow surface and bring the first match into view.
  const selectors = [
    '[data-notice="1"]',
    '.omd-card--success',
    '.omd-success',
    '.omd-actions',
    '[data-action="publish"]',
    '[data-action="my-order"]',
  ];
  let target = null;
  for (const sel of selectors) {
    target = root.querySelector(sel);
    if (target) break;
  }
  if (!target) return;
  try {
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
  } catch {
    try { target.scrollIntoView(); } catch {
      // fail soft
    }
  }
}

let formHydrated = false;
let routeFingerprint = null;
// #1188 — the order being edited (`/order-map-draft?orderId=<id>`), or null for a new order. While
// it is set the form holds that order's terms: nothing is read from or written to the new-order
// draft (FORM_DRAFT_KEY), and the route is fixed — another route is a new order.
let editing = null;
// The form last held an edited order's terms: the next new-order entry starts from defaults.
let formHeldEdit = false;
// #1185 — the route note last offered as the comment (null: none offered yet). See applyRouteNote().
let appliedRouteNote = null;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidPoint(point) {
  return isPlainObject(point)
    && typeof point.label === 'string'
    && point.label.trim().length > 0;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function readRouteDraft() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(ROUTE_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) return null;
    const pickup = isValidPoint(parsed.pickup) ? parsed.pickup : null;
    const dropoff = isValidPoint(parsed.dropoff) ? parsed.dropoff : null;
    if (!pickup || !dropoff) return null;
    // #1057 — the estimate follows the route picker's rule for the current mode (none with the
    // backend ON while route-price is 501), never one an earlier session saved in the draft.
    const route = routeEstimateFor(pickup, dropoff) || {};
    return {
      pickup,
      dropoff,
      distanceKm: isFiniteNumber(route.distanceKm) ? route.distanceKm : null,
      durationMin: isFiniteNumber(route.durationMin) ? route.durationMin : null,
      estimatedPrice: isFiniteNumber(route.estimatedPrice) ? route.estimatedPrice : null,
    };
  } catch {
    return null;
  }
}

function hydrateForm() {
  if (formHydrated) return;
  formHydrated = true;
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem(FORM_DRAFT_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) return;
    if (parsed.mode === 'now' || parsed.mode === 'later') form.mode = parsed.mode;
    if (typeof parsed.date === 'string') form.date = parsed.date.slice(0, 10);
    if (typeof parsed.time === 'string') form.time = parsed.time.slice(0, 5);
    if (typeof parsed.comment === 'string') {
      form.comment = parsed.comment.slice(0, COMMENT_LIMIT);
    }
    if (isFiniteNumber(parsed.price)) form.price = clampPrice(parsed.price);
    if (typeof parsed.fingerprint === 'string') routeFingerprint = parsed.fingerprint;
    if (typeof parsed.routeNote === 'string') appliedRouteNote = parsed.routeNote;
  } catch {
    // ignore — fall back to defaults.
  }
}

// Always runs on entry: if the underlying routeDraft changed since the
// user last touched the form, reset price so the new estimate is used by
// default. Other fields (mode/date/time/comment) carry over because they
// are independent of the route.
function syncRouteFingerprint(draft) {
  if (!draft) return;
  const fp = `${draft.pickup.label}→${draft.dropoff.label}`;
  if (routeFingerprint && routeFingerprint !== fp) {
    form.price = null;
  }
  routeFingerprint = fp;
}

// #1185 — the entrance / comment typed with a manually entered address («Подъезд 3, домофон 28#»)
// is meant for the driver, and the order comment is what reaches the driver. The note of the
// pickup (and, marked «Куда:», of the dropoff) is offered as the comment once per note: it fills
// an empty comment, or replaces the previous offer when the passenger has not edited it. Text the
// passenger typed is never overwritten, and a comment they cleared is not filled again.
export function routeNoteOf(draft) {
  const text = (point) => (point && typeof point.note === 'string' ? point.note.trim() : '');
  const pickup = text(draft?.pickup);
  const dropoff = text(draft?.dropoff);
  return [pickup, dropoff ? `Куда: ${dropoff}` : ''].filter(Boolean).join(' · ').slice(0, COMMENT_LIMIT);
}

// The rule itself, as data: `applied` is the note last offered (null — none yet), `comment` the
// field as it stands. Returns the pair to keep.
export function offerRouteNote({ note, applied, comment }) {
  if (note === (applied ?? '')) return { applied, comment };
  const untouched = !comment.trim() || comment === applied;
  return { applied: note, comment: untouched ? note : comment };
}

function applyRouteNote(draft) {
  if (!draft) return;
  const next = offerRouteNote({ note: routeNoteOf(draft), applied: appliedRouteNote, comment: form.comment });
  appliedRouteNote = next.applied;
  form.comment = next.comment;
}

function persistForm() {
  if (editing) return;
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(FORM_DRAFT_KEY, JSON.stringify({
      mode: form.mode,
      date: form.date,
      time: form.time,
      price: form.price,
      comment: form.comment,
      fingerprint: routeFingerprint,
      routeNote: appliedRouteNote,
    }));
  } catch {
    // fail soft
  }
}

function clearFormDraft() {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(FORM_DRAFT_KEY);
  } catch {
    // fail soft
  }
  form.mode = 'now';
  form.date = '';
  form.time = '';
  form.price = null;
  form.comment = '';
  form.errors = [];
  form.notice = null;
  formHydrated = false;
  appliedRouteNote = null;
}

// BD-AUTH-BOUNDARY-01 — wiped on local logout / reset so the next
// identity does not inherit the previous user's pending order draft
// or its route-change fingerprint.
export function clearOrderFormDraftStore() {
  clearFormDraft();
  routeFingerprint = null;
}

function clampPrice(value) {
  const n = Math.round(Number(value) || 0);
  if (n < PRICE_MIN) return PRICE_MIN;
  if (n > PRICE_MAX) return PRICE_MAX;
  return n;
}

function hasEstimate(draft) {
  return Boolean(draft) && draft.estimatedPrice != null;
}

// #1057 — with no estimate (backend ON) the price is what the passenger typed (null until then);
// with one (backend OFF) it defaults to the estimate.
function currentPrice(draft) {
  if (form.price != null) return clampPrice(form.price);
  return hasEstimate(draft) ? clampPrice(draft.estimatedPrice) : null;
}

function formatDistance(km) {
  if (!isFiniteNumber(km)) return '';
  return km >= 10 ? String(Math.round(km)) : km.toFixed(1).replace(/\.0$/, '');
}

function formatDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  if (!y || !m || !d) return '';
  return `${d}.${m}.${y}`;
}

// #1185 — local calendar date as YYYY-MM-DD (the date input's own format and time zone).
function todayIso(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

// A malformed date/time is not "past" here — the empty-field rule owns that case.
export function isPastSchedule(date, time, now = new Date()) {
  const at = new Date(`${date}T${time}`);
  return Number.isFinite(at.getTime()) && at.getTime() < now.getTime();
}

function hashParam(name) {
  try {
    const hash = (typeof window !== 'undefined' && window.location && window.location.hash) || '';
    const qi = hash.indexOf('?');
    return qi === -1 ? null : new URLSearchParams(hash.slice(qi + 1)).get(name);
  } catch {
    return null;
  }
}

// #1188 — the comment as the ride reads it: the order's own, else the passenger snapshot's.
function orderComment(order) {
  const own = typeof order?.comment === 'string' ? order.comment.trim() : '';
  if (own) return own;
  return typeof order?.passenger?.comment === 'string' ? order.passenger.comment.trim() : '';
}

const ISO_MINUTE = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/;

// The form fields an edited order opens with. A «later» order whose time is not a timestamp (a
// composer order keeps free text) opens with empty date/time fields, so the passenger sets one.
export function editFormFromOrder(order) {
  const later = order?.scheduledMode === 'later';
  const at = later && typeof order.scheduledAt === 'string' ? ISO_MINUTE.exec(order.scheduledAt.trim()) : null;
  const price = Number(order?.estimatedPrice);
  return {
    mode: later ? 'later' : 'now',
    date: at ? at[1] : '',
    time: at ? at[2] : '',
    price: Number.isFinite(price) && price > 0 ? clampPrice(price) : null,
    comment: orderComment(order).slice(0, COMMENT_LIMIT),
  };
}

// What an edit changes, as the PATCH body: only the fields that differ from what the form opened
// with (editFormFromOrder) — so a value the form had to normalize to show it (a comment over the
// form's 200 characters, a price over its range or with kopecks) is not sent back unless the
// passenger edits that very field; an untouched «now» order sends no new time either. Labels are
// never sent — the record keeper makes the price label and drops a stale time label. `{}` means
// nothing changed.
export function orderEditTerms(order, fields, now = new Date()) {
  const terms = {};
  const before = editFormFromOrder(order);
  if (fields.price != null && fields.price !== before.price) {
    terms.estimatedPrice = fields.price;
  }
  if (fields.mode !== before.mode) {
    terms.scheduledMode = fields.mode;
    terms.scheduledAt = fields.mode === 'later' ? `${fields.date}T${fields.time}:00` : now.toISOString();
  } else if (fields.mode === 'later' && `${fields.date}T${fields.time}` !== `${before.date}T${before.time}`) {
    terms.scheduledAt = `${fields.date}T${fields.time}:00`;
  }
  const comment = String(fields.comment ?? '').trim();
  if (comment !== before.comment.trim()) terms.comment = comment;
  return terms;
}

// The route draft of an edited order: its own points; no estimate is shown (the price is the
// order's, not a new quote).
function draftFromOrder(order) {
  return {
    pickup: order.pickup,
    dropoff: order.dropoff,
    distanceKm: isFiniteNumber(order.distanceKm) && order.distanceKm > 0 ? order.distanceKm : null,
    durationMin: isFiniteNumber(order.durationMin) && order.durationMin > 0 ? order.durationMin : null,
    estimatedPrice: null,
  };
}

// An order this form may edit: the caller's own, still open (no driver, not canceled).
function editableOrder(order) {
  return isOwnLocalOrder(order) && order.status === 'CREATED' && isValidPoint(order.pickup) && isValidPoint(order.dropoff);
}

function validate(draft) {
  const errors = [];
  if (form.mode === 'later') {
    if (!form.date || !form.time) {
      errors.push({
        key: 'schedule',
        copy: 'Укажите время поездки',
        path: 'order.schedule',
      });
    } else if (isPastSchedule(form.date, form.time)) {
      // #1185 — «Позже» is a time ahead of now.
      errors.push({
        key: 'schedule',
        copy: 'Это время уже прошло. Выберите время позже текущего',
        path: 'order.schedule',
      });
    }
  }
  const price = currentPrice(draft);
  // #1188 — an edited order with no budget («По договорённости») may keep having none.
  const keepsNoBudget = editing && !(Number(editing.estimatedPrice) > 0) && (price == null || price === 0);
  if ((price == null || price <= 0) && !keepsNoBudget) {
    errors.push({
      key: 'price',
      copy: hasEstimate(draft) ? 'Проверьте цену поездки' : 'Укажите цену поездки',
      path: 'order.price',
    });
  }
  return errors;
}

// ── Render: topbar ────────────────────────────────────────────
function renderTopbar(stateLabel, tone = 'draft', title = 'Новый заказ') {
  const topbar = document.createElement('div');
  topbar.className = 'bd-topbar omd-topbar';
  topbar.dataset.pill = tone;
  topbar.innerHTML = `
    <button class="bd-iconbtn omd-topbar__back" type="button" data-action="back"
            aria-label="${editing ? 'Назад к заказу' : 'Назад к предпросмотру'}">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
           stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M15 18l-6-6 6-6"/>
      </svg>
    </button>
    <div class="bd-topbar__titles">
      <h1 class="bd-topbar__title">${escapeHtml(title)}</h1>
      <p class="bd-topbar__sub omd-topbar__sub">${escapeHtml(stateLabel)}</p>
    </div>
    <button class="bd-iconbtn omd-topbar__close" type="button" data-action="close"
            aria-label="Закрыть и вернуться в ленту">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
           stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <line x1="18" y1="6" x2="6" y2="18"/>
        <line x1="6" y1="6" x2="18" y2="18"/>
      </svg>
    </button>
  `;
  return topbar;
}

function renderMap(draft) {
  const wrap = document.createElement('div');
  wrap.className = 'omd-map';
  wrap.setAttribute('aria-label', 'Карта маршрута');
  const shell = createMapShell({
    variant: 'passenger',
    showRoute: Boolean(draft),
    showCar: false,
    showPickup: Boolean(draft?.pickup),
    showDropoff: Boolean(draft?.dropoff),
    showLabels: false,
    route: {
      pickupLabel: draft?.pickup?.label ?? 'Точка подачи',
      dropoffLabel: draft?.dropoff?.label ?? 'Точка назначения',
    },
  });
  shell.setAttribute('aria-hidden', 'true');
  wrap.appendChild(shell);

  const pickup = document.createElement('div');
  pickup.className = 'omd-map__from';
  pickup.setAttribute('aria-hidden', 'true');
  pickup.innerHTML = `<span class="omd-map__from-dot"></span>ОТКУДА`;
  wrap.appendChild(pickup);

  // BD-MAP-05-FOLLOWUP — pair the ОТКУДА badge with a КУДА badge so the
  // placeholder matches the BD-MAP-05 render gate. Purely cosmetic; the
  // canonical pickup/dropoff data still lives in the route summary card.
  const dropoff = document.createElement('div');
  dropoff.className = 'omd-map__to';
  dropoff.setAttribute('aria-hidden', 'true');
  dropoff.innerHTML = `<span class="omd-map__to-dot"></span>КУДА`;
  wrap.appendChild(dropoff);

  // BD-MAP-05-FOLLOWUP — render-gate watermark: this surface is a DOM
  // placeholder, not a live map. No Mapbox SDK, token, or network here.
  const watermark = document.createElement('div');
  watermark.className = 'omd-map__watermark';
  watermark.setAttribute('aria-hidden', 'true');
  watermark.textContent = 'Mapbox SDK пока не подключён';
  wrap.appendChild(watermark);
  return wrap;
}

function renderRouteSummary(draft) {
  const distance = formatDistance(draft.distanceKm);
  return `
    <div class="omd-route">
      <div class="omd-route__pins" aria-hidden="true">
        <span class="omd-route__pin omd-route__pin--pickup"></span>
        <span class="omd-route__pin-line"></span>
        <span class="omd-route__pin omd-route__pin--dropoff"></span>
      </div>
      <div class="omd-route__points">
        <div class="omd-route__point">
          <div class="omd-route__label">ОТКУДА</div>
          <div class="omd-route__value">${escapeHtml(draft.pickup.label)}</div>
        </div>
        <div class="omd-route__point">
          <div class="omd-route__label">КУДА</div>
          <div class="omd-route__value">${escapeHtml(draft.dropoff.label)}</div>
        </div>
      </div>
      ${editing ? '' : `<button class="bd-iconbtn omd-route__edit" type="button" data-action="edit-route"
              aria-label="Изменить маршрут">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
             stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 20h9"/>
          <path d="M16.5 3.5a2.121 2.121 0 113 3L7 19l-4 1 1-4 12.5-12.5z"/>
        </svg>
      </button>`}
    </div>
    ${editing ? '<p class="omd-route__fixed">Маршрут заказа не меняется. Для другого маршрута создайте новый заказ.</p>' : ''}

    ${hasEstimate(draft) ? `<dl class="omd-metrics" aria-label="Параметры маршрута">
      <div class="omd-metric">
        <dt class="omd-metric__value">${escapeHtml(String(Math.round(draft.durationMin)))}<span class="omd-metric__unit"> мин</span></dt>
        <dd class="omd-metric__label">В ПУТИ</dd>
      </div>
      <div class="omd-metric">
        <dt class="omd-metric__value">${escapeHtml(distance)}<span class="omd-metric__unit"> км</span></dt>
        <dd class="omd-metric__label">РАССТОЯНИЕ</dd>
      </div>
      <div class="omd-metric">
        <dt class="omd-metric__value"><span class="omd-metric__prefix">≈ </span>${escapeHtml(String(Math.round(draft.estimatedPrice)))}<span class="omd-metric__unit"> ₽</span></dt>
        <dd class="omd-metric__label">ОЦЕНКА</dd>
      </div>
    </dl>` : ''}
  `;
}

function renderScheduleTabs() {
  const isNow = form.mode === 'now';
  return `
    <div class="omd-tabs" role="tablist" aria-label="Время поездки">
      <button class="omd-tab ${isNow ? 'is-active' : ''}" type="button"
              role="tab" aria-selected="${isNow ? 'true' : 'false'}"
              data-mode="now">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
             stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9"/>
          <polyline points="12 7 12 12 15 14"/>
        </svg>
        <span>Сейчас</span>
      </button>
      <button class="omd-tab ${!isNow ? 'is-active' : ''}" type="button"
              role="tab" aria-selected="${!isNow ? 'true' : 'false'}"
              data-mode="later">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
             stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="5" width="18" height="16" rx="2"/>
          <line x1="3" y1="10" x2="21" y2="10"/>
          <line x1="8" y1="3" x2="8" y2="7"/>
          <line x1="16" y1="3" x2="16" y2="7"/>
        </svg>
        <span>Позже</span>
      </button>
    </div>
  `;
}

function renderScheduleFields() {
  if (form.mode !== 'later') return '';
  return `
    <div class="omd-schedule-grid">
      <label class="omd-schedule-field">
        <span class="omd-schedule-field__label">ДАТА</span>
        <input class="omd-input" type="date" data-input="date"
               value="${escapeHtml(form.date)}" min="${todayIso()}"
               aria-label="Дата поездки">
      </label>
      <label class="omd-schedule-field">
        <span class="omd-schedule-field__label">ВРЕМЯ</span>
        <input class="omd-input" type="time" data-input="time"
               value="${escapeHtml(form.time)}"
               aria-label="Время поездки">
      </label>
    </div>
  `;
}

// #1058 — the field is never natively invalid: step="any" and no min/max attributes (any typed
// value is valid; clampPrice keeps the stored price in range and the field shows it after a
// change). #1057 — with no estimate (backend ON) the field starts empty and ±50 moves the typed
// value.
function renderPriceRow(draft) {
  const price = currentPrice(draft);
  const live = !hasEstimate(draft);
  const hint = live ? '' : `<span class="omd-price__hint">ОЦЕНКА ОТ ${escapeHtml(String(clampPrice(draft.estimatedPrice)))} ₽</span>`;
  const note = live
    ? 'Укажите цену поездки — это финальная цена для водителя. Кнопки ±50 ₽ меняют введённое значение.'
    : 'Это финальная цена для водителя. При желании измените ориентир шагом 50 ₽.';
  return `
    <div class="omd-price">
      <div class="omd-price__head">
        <span class="omd-price__label">ЦЕНА ПАССАЖИРА</span>
        ${hint}
      </div>
      <p class="omd-price__note">${escapeHtml(note)}</p>
      <div class="omd-price__stepper">
        <button class="omd-price__btn" type="button" data-action="price-down"
                aria-label="Уменьшить цену на 50 ₽">−50</button>
        <div class="omd-price__value-wrap">
          <input class="omd-price__input" type="number" inputmode="numeric"
                 data-input="price" step="any"
                 value="${escapeHtml(price == null ? '' : String(price))}"
                 placeholder="${live ? 'Цена, ₽' : ''}"
                 aria-label="Цена в рублях">
          <span class="omd-price__currency" aria-hidden="true">₽</span>
        </div>
        <button class="omd-price__btn" type="button" data-action="price-up"
                aria-label="Увеличить цену на 50 ₽">+50</button>
      </div>
    </div>
  `;
}

function renderCommentField() {
  const len = form.comment.length;
  return `
    <div class="omd-comment">
      <div class="omd-comment__head">
        <span class="omd-comment__label">КОММЕНТАРИЙ ДЛЯ ВОДИТЕЛЯ</span>
        <span class="omd-comment__counter" aria-live="polite">${len}/${COMMENT_LIMIT}</span>
      </div>
      <textarea class="omd-input omd-textarea" data-input="comment"
                maxlength="${COMMENT_LIMIT}" rows="3"
                placeholder="Например: чемодан, детское кресло, подъезд №3"
                aria-label="Комментарий для водителя">${escapeHtml(form.comment)}</textarea>
    </div>
  `;
}

function renderPhoneRow() {
  const u = user.get();
  const masked = maskPassengerPhone(u.phone, '');
  const phone = masked || NO_PHONE_LABEL;
  const hint = masked ? 'Телефон из профиля будет показан водителю'
    : (u.onboarded ? 'Добавьте номер в профиле, чтобы водитель мог связаться с вами'
      : 'Номер появится после регистрации — она понадобится для публикации');
  return `
    <div class="omd-phone">
      <div class="omd-phone__icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
             stroke-linecap="round" stroke-linejoin="round">
          <path d="M22 16.92v3a2 2 0 01-2.18 2 19.86 19.86 0 01-8.63-3.07 19.5 19.5 0 01-6-6A19.86 19.86 0 012.12 4.18 2 2 0 014.11 2h3a2 2 0 012 1.72c.13.96.37 1.9.72 2.81a2 2 0 01-.45 2.11L8.09 9.91a16 16 0 006 6l1.27-1.27a2 2 0 012.11-.45c.91.35 1.85.59 2.81.72A2 2 0 0122 16.92z"/>
        </svg>
      </div>
      <div class="omd-phone__body">
        <div class="omd-phone__value">${escapeHtml(phone)}</div>
        <div class="omd-phone__hint">${escapeHtml(hint)}</div>
      </div>
      <button class="omd-phone__edit" type="button" data-action="edit-phone">${masked ? 'Изменить' : 'Добавить'}</button>
    </div>
  `;
}

function renderErrors() {
  if (!form.errors.length) return '';
  const items = form.errors.map((err) => `
    <li class="omd-error">
      <span class="omd-error__dot" aria-hidden="true"></span>
      <div class="omd-error__body">
        <div class="omd-error__copy">${escapeHtml(err.copy)}</div>
      </div>
    </li>
  `).join('');
  return `<ul class="omd-errors" role="alert" aria-label="Проверьте поля">${items}</ul>`;
}

function renderNotice() {
  if (!form.notice) return '';
  const tone = form.notice.tone === 'error' || form.notice.tone === 'warn' || form.notice.tone === 'info'
    ? form.notice.tone
    : 'info';
  return `
    <div class="omd-notice omd-notice--${tone}" role="status" aria-live="polite" data-notice="1">
      <span class="omd-notice__dot" aria-hidden="true"></span>
      <span class="omd-notice__text">${escapeHtml(form.notice.text)}</span>
      ${form.notice.action === 'open-profile'
        ? `<button type="button" class="bd-btn ghost sm omd-notice__action" data-action="open-profile">${PROFILE_CTA_LABEL}</button>`
        : ''}
    </div>
  `;
}

// BD-MAP-08 — visible debug trail rendered next to the notice when
// localStorage['bazardrive.debug.publish'] === '1'. Lets us confirm on
// Android Chrome whether the publish tap reached the JS handler at all.
function renderDebugTrail() {
  if (!isPublishDebug() || !debugTrail.length) return '';
  const items = debugTrail.map((entry) => `
    <li class="omd-debug__row">
      <code class="omd-debug__time">${escapeHtml(entry.t)}</code>
      <span class="omd-debug__label">${escapeHtml(entry.label)}</span>
      <span class="omd-debug__detail">${escapeHtml(String(entry.detail))}</span>
    </li>
  `).join('');
  return `
    <ol class="omd-debug" role="note" aria-label="Publish debug trail" data-debug="publish">
      ${items}
    </ol>
  `;
}

function renderLockHint() {
  return `
    <div class="omd-lock" role="note">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
           stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="11" width="18" height="11" rx="2"/>
        <path d="M7 11V7a5 5 0 0110 0v4"/>
      </svg>
      <span>${editing
        ? 'Новая цена отклонит отклики водителей — они смогут предложить снова. Новое время или комментарий водители увидят, их отклики останутся.'
        : 'Водитель увидит маршрут, цену и комментарий перед принятием заказа.'}</span>
    </div>
  `;
}

// #1188 — the edit form saves in place: no route change, no new-order draft.
function renderEditActions() {
  const saving = form.publishing;
  return `
    <button class="bd-btn primary omd-publish ${saving ? 'is-loading' : ''}" type="button"
            data-action="publish" ${saving ? 'disabled aria-busy="true"' : ''}>
      ${saving
        ? '<span class="omd-spinner" aria-hidden="true"></span><span>Сохраняем…</span>'
        : '<span>Сохранить изменения</span>'}
    </button>
    <button class="bd-btn ghost omd-draft" type="button" data-action="back" ${saving ? 'disabled' : ''}>
      <span>Не изменять</span>
    </button>
  `;
}

function renderPublishActions() {
  if (editing) return renderEditActions();
  const publishing = form.publishing;
  const cta = publishing
    ? `<span class="omd-spinner" aria-hidden="true"></span><span>Публикуем…</span>`
    : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
            stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
         <line x1="22" y1="2" x2="11" y2="13"/>
         <polygon points="22 2 15 22 11 13 2 9 22 2"/>
       </svg>
       <span>Опубликовать заказ</span>`;
  return `
    <button class="bd-btn primary omd-publish ${publishing ? 'is-loading' : ''}" type="button"
            data-action="publish" ${publishing ? 'disabled aria-busy="true"' : ''}>
      ${cta}
    </button>
    <button class="bd-btn omd-secondary" type="button" data-action="edit-route"
            ${publishing ? 'disabled' : ''}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
           stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 20h9"/>
        <path d="M16.5 3.5a2.121 2.121 0 113 3L7 19l-4 1 1-4 12.5-12.5z"/>
      </svg>
      <span>Изменить маршрут</span>
    </button>
    <button class="bd-btn ghost omd-draft" type="button" data-action="save-draft"
            ${publishing ? 'disabled' : ''}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
           stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/>
        <polyline points="7 10 12 15 17 10"/>
        <line x1="12" y1="15" x2="12" y2="3"/>
      </svg>
      <span>Сохранить черновик</span>
    </button>
  `;
}

// ── Render: valid state ───────────────────────────────────────
function renderValidBody(draft) {
  const card = document.createElement('div');
  card.className = 'omd-form';
  card.dataset.mode = form.mode;
  card.dataset.publishing = form.publishing ? '1' : '0';
  card.innerHTML = `
    ${renderRouteSummary(draft)}
    <div class="omd-section">
      <div class="omd-section__head">ДЕТАЛИ ЗАКАЗА</div>
      ${renderScheduleTabs()}
      ${renderScheduleFields()}
      ${renderPriceRow(draft)}
      ${renderCommentField()}
      ${renderPhoneRow()}
      ${renderErrors()}
      ${renderLockHint()}
      <div class="omd-actions">
        ${renderNotice()}
        ${renderDebugTrail()}
        ${renderPublishActions()}
      </div>
    </div>
  `;
  return card;
}

// ── Render: missing state ─────────────────────────────────────
function renderMissingBody() {
  const card = document.createElement('div');
  card.className = 'omd-card omd-card--missing';
  card.innerHTML = `
    <div class="omd-empty">
      <div class="omd-empty__icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
             stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 21s-7-7.5-7-12a7 7 0 1114 0c0 4.5-7 12-7 12z"/>
          <circle cx="12" cy="9" r="2.5"/>
        </svg>
      </div>
      <h2 class="omd-empty__title">Маршрут не выбран</h2>
      <p class="omd-empty__hint">
        Сначала выберите точки поездки, затем создайте заказ.
      </p>
    </div>

    ${renderNotice()}
    ${renderDebugTrail()}
    <button class="bd-btn primary omd-publish" type="button" data-action="pick-route">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
           stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 21s-7-7.5-7-12a7 7 0 1114 0c0 4.5-7 12-7 12z"/>
        <circle cx="12" cy="9" r="2.5"/>
      </svg>
      <span>Выбрать маршрут</span>
    </button>
    <button class="bd-btn omd-secondary" type="button" data-action="close">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
           stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="3" width="7" height="7" rx="1.5"/>
        <rect x="14" y="3" width="7" height="7" rx="1.5"/>
        <rect x="3" y="14" width="7" height="7" rx="1.5"/>
        <rect x="14" y="14" width="7" height="7" rx="1.5"/>
      </svg>
      <span>В ленту</span>
    </button>
  `;
  return card;
}

// ── Render: an order that cannot be edited (#1188) ────────────
// A stale link, another user's order, or one that already has a driver or was canceled.
function renderNotEditableBody(order) {
  const card = document.createElement('div');
  card.className = 'omd-card omd-card--missing';
  const hint = !order
    ? 'Заказ не найден на этом устройстве.'
    : (order.status === 'CREATED'
        ? 'Изменить можно только свой открытый заказ.'
        : 'У заказа уже есть водитель или он отменён — менять его условия нельзя.');
  card.innerHTML = `
    <div class="omd-empty">
      <h2 class="omd-empty__title" tabindex="-1">Заказ нельзя изменить</h2>
      <p class="omd-empty__hint">${escapeHtml(hint)}</p>
    </div>
    ${order ? `<button class="bd-btn primary omd-publish" type="button" data-action="back">
      <span>К заказу</span>
    </button>` : ''}
    <button class="bd-btn omd-secondary" type="button" data-action="close">
      <span>В ленту</span>
    </button>
  `;
  return card;
}

// ── Render: success state ─────────────────────────────────────
// The card's time line. An order restored from the store (#1181) is not always one this form
// made: a composer order («Новая публикация») keeps its free-text time in scheduledLabel, and
// scheduledAt may be that same text or missing. The label wins, as on /responses; a timestamp is
// formatted only when it really is one (Codex P2 on #1197).
function successTimeCopy(order) {
  const label = typeof order.scheduledLabel === 'string' ? order.scheduledLabel.trim() : '';
  if (label) return label;
  if (order.scheduledMode !== 'later') return 'Сейчас · подача 4–8 мин';
  const at = typeof order.scheduledAt === 'string' ? order.scheduledAt.trim() : '';
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(at)) return `${formatDate(at.slice(0, 10))} · ${at.slice(11, 16)}`;
  return at || 'Время не указано';
}

// The card's price line: the numeric price, else the order's own label, else an honest «no price».
function successPriceCopy(order) {
  const price = Number(order.estimatedPrice);
  if (Number.isFinite(price) && price > 0) return `${price} ₽`;
  const label = typeof order.estimatedPriceLabel === 'string' ? order.estimatedPriceLabel.trim() : '';
  return label || 'По договорённости';
}

function renderSuccessBody(order, { restored = false } = {}) {
  const card = document.createElement('div');
  card.className = 'omd-card omd-card--success';
  const timeCopy = successTimeCopy(order);
  const shortId = shortRideNumber(order.id);

  card.innerHTML = `
    <div class="omd-success">
      <div class="omd-success__check" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"
             stroke-linecap="round" stroke-linejoin="round">
          <polyline points="5 12 10 17 19 8"/>
        </svg>
      </div>
      <div class="omd-success__meta">
        <span class="omd-success__badge">ЗАКАЗ № ${escapeHtml(shortId)} · ОПУБЛИКОВАН</span>
      </div>
      <h2 class="omd-success__title" tabindex="-1">Заказ опубликован</h2>
      <p class="omd-success__status">Ищем водителей</p>
      <p class="omd-success__hint">
        ${restored
          ? 'Заказ по этому маршруту уже опубликован — повторно создавать его не нужно. Отклики водителей придут сюда же.'
          : 'Водители увидят маршрут и смогут откликнуться.'}
      </p>
    </div>

    <dl class="omd-summary" aria-label="Сводка заказа">
      <div class="omd-summary__row">
        <dt>Маршрут</dt>
        <dd>${escapeHtml(order.pickup.label)} → ${escapeHtml(order.dropoff.label)}</dd>
      </div>
      <div class="omd-summary__row">
        <dt>Время</dt>
        <dd>${escapeHtml(timeCopy)}</dd>
      </div>
      <div class="omd-summary__row">
        <dt>Цена</dt>
        <dd>${escapeHtml(successPriceCopy(order))}</dd>
      </div>
      <div class="omd-summary__row">
        <dt>Статус</dt>
        <dd><span class="omd-summary__pill">Ищем водителей</span></dd>
      </div>
    </dl>

    <button class="bd-btn primary omd-publish" type="button" data-action="my-order">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
           stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M21 11.5a8.38 8.38 0 01-.9 3.8 8.5 8.5 0 01-7.6 4.7 8.38 8.38 0 01-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 01-.9-3.8 8.5 8.5 0 014.7-7.6 8.38 8.38 0 013.8-.9h.5a8.48 8.48 0 018 8v.5z"/>
      </svg>
      <span>Смотреть отклики</span>
    </button>
    <button class="bd-btn ghost omd-draft" type="button" data-action="close">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
           stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="3" width="7" height="7" rx="1.5"/>
        <rect x="14" y="3" width="7" height="7" rx="1.5"/>
        <rect x="3" y="14" width="7" height="7" rx="1.5"/>
        <rect x="14" y="14" width="7" height="7" rx="1.5"/>
      </svg>
      <span>В ленту</span>
    </button>
    ${restored ? `
    <button class="bd-btn ghost omd-draft" type="button" data-action="new-order">
      <span>Создать ещё один заказ</span>
    </button>` : ''}
  `;
  return card;
}

// ── Build and event wiring ────────────────────────────────────
function buildSection({ state, draft, order, restored = false, notEditable = undefined }) {
  const fragment = document.createDocumentFragment();
  if (notEditable !== undefined) {
    fragment.appendChild(renderTopbar('ЗАКАЗ НЕ ИЗМЕНЁН', 'missing', 'Изменить заказ'));
    const scroll = document.createElement('div');
    scroll.className = 'bd-scroll omd-scroll';
    scroll.dataset.state = 'not-editable';
    scroll.appendChild(renderNotEditableBody(notEditable));
    fragment.appendChild(scroll);
    return fragment;
  }
  if (editing) {
    fragment.appendChild(renderTopbar(`ЗАКАЗ № ${shortRideNumber(editing.id)}`, 'draft', 'Изменить заказ'));
    const scroll = document.createElement('div');
    scroll.className = 'bd-scroll omd-scroll';
    scroll.dataset.state = 'edit';
    scroll.appendChild(renderMap(draft));
    scroll.appendChild(renderValidBody(draft));
    fragment.appendChild(scroll);
    return fragment;
  }
  // BD-ORDER-P-01 — pill copy uses natural Russian (no technical
  // request/draft/created/state wording leaking into the UI):
  //   state=success → ОПУБЛИКОВАН (green)
  //   state=missing → МАРШРУТ НЕ ВЫБРАН
  //   otherwise     → НОВЫЙ ЗАКАЗ (validation reuses the same pill)
  const label = order
    ? 'ОПУБЛИКОВАН'
    : (state === STATE.MISSING ? 'МАРШРУТ НЕ ВЫБРАН' : 'НОВЫЙ ЗАКАЗ');
  const tone = order ? 'success' : (state === STATE.MISSING ? 'missing' : 'draft');
  fragment.appendChild(renderTopbar(label, tone));

  const scroll = document.createElement('div');
  scroll.className = 'bd-scroll omd-scroll';
  scroll.dataset.state = order ? 'success' : state;
  scroll.appendChild(renderMap(draft));

  if (order) {
    scroll.appendChild(renderSuccessBody(order, { restored }));
  } else if (state === STATE.MISSING) {
    scroll.appendChild(renderMissingBody());
  } else {
    scroll.appendChild(renderValidBody(draft));
  }
  fragment.appendChild(scroll);
  return fragment;
}

let lastOrder = null;
// #1181 — the route («from→to») for which the user explicitly chose «Создать ещё один заказ».
// Only then does the form reopen while an own order for that route is still open; otherwise the
// order already published is shown. Reset by a successful publish.
let duplicateAllowedFor = null;

function routeKey(draft) {
  return draft ? `${draft.pickup.label}→${draft.dropoff.label}` : '';
}

// The user's own still-open order for the drafted route, unless a second one was asked for.
function ownOpenOrderFor(draft) {
  if (!draft || duplicateAllowedFor === routeKey(draft)) return null;
  return findOwnOpenOrderForRoute({ pickupLabel: draft.pickup.label, dropoffLabel: draft.dropoff.label });
}

// BD-ACTIVE-07 — Capture the order author's identity at publish time so
// the driver-side accept handoff renders this passenger (not the demo
// "Анна М." that leaked through createDemoActiveRide). Falls back to
// "Вы" for current-user orders without a saved displayName so the
// ActiveRide passenger row never blanks out.
function buildPassengerSnapshotFromUser(u, commentText) {
  const first = typeof u.firstName === 'string' ? u.firstName.trim() : '';
  const last = typeof u.lastName === 'string' ? u.lastName.trim() : '';
  const composed = [first, last].filter(Boolean).join(' ');
  const displayName = typeof u.displayName === 'string' ? u.displayName.trim() : '';
  const name = composed || displayName || 'Вы';
  const initials = name === 'Вы'
    ? 'В'
    : (composed
        ? `${first ? first.charAt(0).toUpperCase() : ''}${last ? last.charAt(0).toUpperCase() : ''}` || name.charAt(0).toUpperCase()
        : name.charAt(0).toUpperCase());
  return {
    name,
    initials,
    phoneMasked: maskPassengerPhone(u.phone, ''),
    comment: commentText,
    authorId: LOCAL_USER_ID,
    isCurrentUser: true,
  };
}

async function publishOrder(draft) {
  const u = user.get();
  const commentText = form.comment.trim();
  const order = await createRideOrder({
    type: 'passenger_request',
    pickup: enrichOrderPointWithCoords(draft.pickup),
    dropoff: enrichOrderPointWithCoords(draft.dropoff),
    // #1057 / #1109 — no estimate (backend ON): 0 means «unknown» (the order schema needs numbers).
    distanceKm: draft.distanceKm ?? 0,
    durationMin: draft.durationMin ?? 0,
    estimatedPrice: currentPrice(draft),
    scheduledMode: form.mode,
    scheduledAt: form.mode === 'later'
      ? `${form.date}T${form.time}:00`
      : new Date().toISOString(),
    comment: commentText,
    passenger: buildPassengerSnapshotFromUser(u, commentText),
  });
  return order;
}

// #1188 — the edit form's save: only the changed terms go to the record keeper; with none changed
// the order is left alone. Success returns to the order's offers.
function handleSaveEdit(root, draft) {
  if (form.publishing) return;
  const order = editing;
  const errors = validate(draft);
  form.errors = errors;
  if (errors.length) {
    publishFeedback(root, 'warn', errors.some((e) => e.key === 'price') ? 'Проверьте цену заказа.' : 'Проверьте поля заказа.', draft);
    return;
  }
  const back = `/responses?orderId=${encodeURIComponent(order.id)}`;
  const terms = orderEditTerms(order, {
    mode: form.mode, date: form.date, time: form.time, price: currentPrice(draft), comment: form.comment,
  });
  if (!Object.keys(terms).length) {
    go(back);
    return;
  }
  publishFeedback(root, 'info', 'Сохраняем изменения…', draft, { publishing: true });
  const ownsEdit = captureAccountEffect();
  (async () => {
    try {
      await updateOwnOrderTerms(order.id, terms);
    } catch (err) {
      if (!ownsEdit() || editing !== order || !document.body.contains(root)) return;
      if (roleGateCode(err) === PASSENGER_ROLE_REQUIRED) {
        publishFeedback(root, 'error', ROLE_GATE_TEXT.orderEdit, draft, { publishing: false, action: 'open-profile' });
        return;
      }
      if (err && err.code === ORDER_NOT_EDITABLE) {
        publishFeedback(root, 'error', 'Заказ уже нельзя изменить: водитель выбран или заказ отменён.', draft, { publishing: false });
        return;
      }
      const status = Number(err && err.status);
      publishFeedback(root, 'error', status >= 400 && status < 500 && status !== 408 && status !== 429
        ? 'Сервер не принял изменения. Проверьте поля заказа.'
        : 'Не удалось сохранить изменения. Попробуйте ещё раз.', draft, { publishing: false });
      return;
    }
    // The passenger may have left during the request (Back, Close, the tab bar): a late answer
    // must not take over the screen they went to.
    if (!ownsEdit() || editing !== order || !document.body.contains(root)) return;
    form.publishing = false;
    go(back);
  })();
}

function handlePublish(root, draft) {
  if (editing) {
    handleSaveEdit(root, draft);
    return;
  }
  debugPublish('handlePublish:start', { hasDraft: Boolean(draft), publishing: form.publishing });
  pushDebugTrail('handlePublish', `draft=${draft ? '1' : '0'} publishing=${form.publishing ? '1' : '0'}`);
  // BD-MAP-08 — duplicate tap while a publish is already in flight.
  // The form is pointer-events:none in this state, but accessibility
  // tooling or rapid taps can still trigger another click. Surface a
  // visible reason instead of silently no-opping.
  if (form.publishing) {
    publishFeedback(root, 'info', 'Заказ уже публикуется…', draft);
    return;
  }
  if (!draft) {
    // Defence in depth — caller already routes missing-draft taps, but
    // never trust that. A publish path without a draft must shout.
    publishFeedback(root, 'warn', 'Маршрут потерян. Выберите маршрут заново.', null, { missing: true });
    return;
  }
  const errors = validate(draft);
  form.errors = errors;
  if (errors.length) {
    const hasPriceError = errors.some((e) => e.key === 'price');
    publishFeedback(root, 'warn', hasPriceError
      ? 'Проверьте цену заказа.'
      : 'Проверьте поля заказа.', draft);
    return;
  }
  // #1179 — publishing needs a registered profile, like the composer and the FAB. A guest or a
  // first-run user may build the route and see the price; the gate is here, at the publish tap,
  // and brings them back to this form afterwards (the route and the form are persisted).
  if (!user.get().onboarded) {
    setPendingAction(() => go('/order-map-draft'));
    go('/onboarding');
    return;
  }
  publishFeedback(root, 'info', 'Публикуем заказ…', draft, { publishing: true });
  const ownsAccount = captureAccountEffect();
  const ownsForm = () => ownsAccount() && root.isConnected !== false;
  setTimeout(async () => {
    if (!ownsForm()) return;
    let order = null;
    try {
      order = await publishOrder(draft);
    } catch (err) {
      if (!ownsForm()) return;
      debugPublish('publishOrder:threw', err);
      // BD-AUTH-POLICY-01B-C (K3-2): a driver-mode session is refused — point at the profile switch.
      if (roleGateCode(err) === PASSENGER_ROLE_REQUIRED) {
        publishFeedback(root, 'error', ROLE_GATE_TEXT.orderCreate, draft, { publishing: false, action: 'open-profile' });
        return;
      }
      publishFeedback(root, 'error', 'Не удалось создать заказ. Попробуйте ещё раз.', draft, { publishing: false });
      return;
    }
    if (!ownsForm()) return;
    if (!order || typeof order !== 'object' || !order.id) {
      debugPublish('publishOrder:invalid', order);
      publishFeedback(root, 'error', 'Не удалось создать заказ. Попробуйте ещё раз.', draft, { publishing: false });
      return;
    }
    lastOrder = order;
    duplicateAllowedFor = null;
    form.publishing = false;
    clearNotice();
    clearFormDraft();
    debugPublish('publishOrder:ok', order.id);
    pushDebugTrail('publishOrder:ok', order.id);
    rerender(root, { state: STATE.VALID, draft, order });
    // #732 — move focus to the success heading so SR / keyboard users are told «Заказ
    // опубликован» (a major content swap → focus management, not a silent re-render) instead of
    // landing on a detached focus where the now-removed publish button used to be.
    const successHeading = root.querySelector('.omd-success__title');
    if (successHeading && typeof successHeading.focus === 'function') successHeading.focus();
    scrollFeedbackIntoView(root);
  }, 700);
}

function rerender(root, ctx) {
  // BD-MAP-08 — preserve scroll position so a tap on "Опубликовать
  // заказ" does not visually reset the form to its map header and make
  // the new notice / spinner appear "below the fold" on mobile.
  const prevScroll = root.querySelector('.bd-scroll');
  const prevTop = prevScroll ? prevScroll.scrollTop : 0;
  root.dataset.state = ctx.order ? 'success' : ctx.state;
  root.dataset.publishing = form.publishing ? '1' : '0';
  root.replaceChildren(buildSection(ctx));
  const nextScroll = root.querySelector('.bd-scroll');
  if (nextScroll && prevTop > 0 && !ctx.order) {
    nextScroll.scrollTop = prevTop;
  }
}

const DRAFT_REQUIRED_ACTIONS = new Set([
  'publish', 'price-down', 'price-up', 'save-draft',
]);

function handleAction(root, action, draft, state) {
  if (action === 'open-profile') {
    go('/profile');
    return;
  }
  if (action === 'back') {
    const orderId = editing ? editing.id : hashParam('orderId');
    go(orderId ? `/responses?orderId=${encodeURIComponent(orderId)}` : '/route-preview');
    return;
  }
  if (action === 'close') {
    lastOrder = null;
    go('/feed');
    return;
  }
  if (editing && (action === 'edit-route' || action === 'pick-route' || action === 'save-draft' || action === 'new-order')) {
    return;
  }
  if (action === 'new-order') {
    // An explicit second order for the same route: reopen the form for it.
    if (!draft) return;
    duplicateAllowedFor = routeKey(draft);
    lastOrder = null;
    rerender(root, { state: STATE.VALID, draft });
    return;
  }
  if (action === 'edit-route' || action === 'pick-route') {
    go('/route-picker');
    return;
  }
  if (action === 'edit-phone') {
    go('/profile');
    return;
  }
  if (action === 'responses' || action === 'my-order') {
    // BD-ROLE-01 — passenger published flow stays on passenger surfaces.
    // The success CTA no longer punches through to /driver-map; both
    // primary "К моему заказу" and the legacy "responses" hook land on
    // /responses where the passenger sees their order and driver
    // replies.
    // BD-MAP-05 — carry the just-created order id so /responses can
    // resolve the canonical published order and open in its empty
    // ("Ищем водителей") state instead of a generic mock request.
    const orderId = lastOrder && lastOrder.id ? String(lastOrder.id) : null;
    lastOrder = null;
    if (orderId) {
      go(`/responses?orderId=${encodeURIComponent(orderId)}&state=empty`);
    } else {
      go('/responses');
    }
    return;
  }
  // BD-MAP-07 — actions below require a route draft. If the draft is
  // unavailable at the moment of click, surface a visible missing state
  // instead of silently no-opping.
  if (!DRAFT_REQUIRED_ACTIONS.has(action)) return;
  if (state !== STATE.VALID || !draft) {
    // BD-MAP-08 — also raise a notice so the missing state explicitly
    // explains why the tap on "Опубликовать заказ" did not publish.
    if (action === 'publish') {
      publishFeedback(root, 'warn', 'Маршрут потерян. Выберите маршрут заново.', null, { missing: true });
      return;
    }
    rerender(root, { state: STATE.MISSING, draft: null });
    return;
  }
  if (action === 'save-draft') {
    persistForm();
    // #1185 — the tap used to give no feedback at all.
    publishFeedback(root, 'info', 'Черновик сохранён на этом устройстве.', draft);
    return;
  }
  if (action === 'price-down') {
    // #1057 — with no price typed yet (backend ON) «−» has nothing to lower.
    if (currentPrice(draft) == null) return;
    form.price = clampPrice(currentPrice(draft) - PRICE_STEP);
    persistForm();
    rerender(root, { state, draft });
    return;
  }
  if (action === 'price-up') {
    form.price = clampPrice((currentPrice(draft) ?? 0) + PRICE_STEP);
    persistForm();
    rerender(root, { state, draft });
    return;
  }
  if (action === 'publish') {
    handlePublish(root, draft);
    return;
  }
}

function handleInput(root, target, draft) {
  const field = target.dataset.input;
  if (!field) return;
  if (field === 'price') {
    // #1057 — with no estimate (backend ON) an emptied (or unparsable) field is «no price yet»;
    // with one (backend OFF) it still reads as 0.
    const raw = String(target.value ?? '').trim();
    form.price = raw === '' && !hasEstimate(draft) ? null : clampPrice(raw);
    persistForm();
    return; // do not rerender on every keystroke
  }
  if (field === 'comment') {
    form.comment = String(target.value || '').slice(0, COMMENT_LIMIT);
    persistForm();
    const counter = root.querySelector('.omd-comment__counter');
    if (counter) counter.textContent = `${form.comment.length}/${COMMENT_LIMIT}`;
    return;
  }
  if (field === 'date') {
    form.date = String(target.value || '');
    persistForm();
    return;
  }
  if (field === 'time') {
    form.time = String(target.value || '');
    persistForm();
    return;
  }
}

// #1085 — the schedule mode of a click, or null. Only the «Сейчас / Позже» tabs carry one: the form
// wrapper also holds data-mode (renderValidBody), so a bare closest('[data-mode]') resolved every
// in-form tap (±50, «Изменить», «Сохранить черновик», «Перейти в профиль») to the current mode and
// swallowed it before the [data-action] dispatch.
export function scheduleModeFromTarget(target) {
  const tab = target && typeof target.closest === 'function' ? target.closest('.omd-tab[data-mode]') : null;
  return tab?.dataset?.mode ?? null;
}

function handleModeClick(root, target, draft) {
  const mode = scheduleModeFromTarget(target);
  if (mode !== 'now' && mode !== 'later') return false;
  if (form.mode === mode) return true;
  form.mode = mode;
  form.errors = [];
  persistForm();
  if (!draft) {
    rerender(root, { state: STATE.MISSING, draft: null });
    return true;
  }
  rerender(root, { state: STATE.VALID, draft });
  return true;
}

export default function orderMapDraftScreen() {
  // #1188 — `?orderId=` opens that order for editing instead of a new-order form.
  const editId = hashParam('orderId');
  editing = null;
  let editDraft = null;
  if (editId) {
    const order = getOrderById(editId);
    if (!editableOrder(order)) {
      const root = document.createElement('section');
      root.className = 'screen screen--order-map-draft';
      root.dataset.state = 'not-editable';
      root.appendChild(buildSection({ notEditable: order || null }));
      root.addEventListener('click', (event) => {
        const target = event.target && typeof event.target.closest === 'function' ? event.target.closest('[data-action]') : null;
        if (!target) return;
        if (target.dataset.action === 'back') go(order ? `/responses?orderId=${encodeURIComponent(order.id)}` : '/feed');
        else if (target.dataset.action === 'close') go('/feed');
      });
      return root;
    }
    editing = order;
    formHeldEdit = true;
    Object.assign(form, editFormFromOrder(order));
    editDraft = draftFromOrder(order);
  }
  if (!editing && formHeldEdit) {
    formHeldEdit = false;
    form.mode = 'now';
    form.date = '';
    form.time = '';
    form.price = null;
    form.comment = '';
    formHydrated = false;
  }
  const draft = editDraft || readRouteDraft();
  if (!editing) {
    hydrateForm();
    syncRouteFingerprint(draft);
    applyRouteNote(draft);
  }
  // Reset transient state on fresh entry.
  form.publishing = false;
  form.errors = [];
  form.notice = null;
  lastOrder = null;

  // BD-MAP-07 — screen-local last-known-valid route draft. Survives
  // transient localStorage gaps (eviction, cross-tab clears) so that
  // "Опубликовать заказ" never silently no-ops while the user is still
  // looking at a populated form.
  let renderedDraft = draft;

  const state = draft ? STATE.VALID : STATE.MISSING;
  // #1181 — an own order for this route is already open (a reload on the success card, Back
  // from /responses, «new order» with the same route): show it, not a fresh publishable form.
  const openOrder = editing ? null : ownOpenOrderFor(draft);
  if (openOrder) lastOrder = openOrder;

  const root = document.createElement('section');
  root.className = 'screen screen--order-map-draft';
  root.dataset.state = openOrder ? 'success' : state;
  root.replaceChildren(buildSection({ state, draft, order: openOrder || undefined, restored: Boolean(openOrder) }));

  // BD-MAP-08 — dedup guard so a single tap that fires both `pointerup`
  // and `click` does not create two orders. Stamped on the first publish
  // activation that reaches handleAction; ignored on follow-ups within
  // 700ms regardless of source (pointerup vs click).
  let lastPublishActivationAt = 0;

  function describeTarget(node) {
    if (!node || typeof node !== 'object') return '';
    const tag = (node.tagName || '').toLowerCase();
    const cls = typeof node.className === 'string' ? node.className : '';
    return `${tag}${cls ? '.' + cls.trim().split(/\s+/).slice(0, 2).join('.') : ''}`;
  }

  function handlePublishActivation(event, source) {
    let actionTarget = null;
    try {
      const target = event.target;
      actionTarget = target && typeof target.closest === 'function'
        ? target.closest('[data-action]')
        : null;
      const action = actionTarget ? actionTarget.dataset.action : null;
      const liveDraft = editing ? null : readRouteDraft();
      const effectiveDraft = liveDraft || renderedDraft;
      if (effectiveDraft) renderedDraft = effectiveDraft;
      const effectiveState = effectiveDraft ? STATE.VALID : STATE.MISSING;

      debugPublish(source, {
        type: event.type,
        target: describeTarget(target),
        actionTarget: describeTarget(actionTarget),
        action,
        hasLiveDraft: Boolean(liveDraft),
        hasRenderedDraft: Boolean(renderedDraft),
        effectiveState,
      });
      pushDebugTrail(`${source}:${event.type}`, action || describeTarget(target));

      // Non-publish actions go through the normal click flow only — we
      // do not want pointerup to drive back-button / mode tabs / inputs.
      if (action !== 'publish') return { handled: false, source };

      const now = Date.now();
      if (now - lastPublishActivationAt < 700) {
        debugPublish('publish:dedup', { source, sinceMs: now - lastPublishActivationAt });
        pushDebugTrail('publish:dedup', source);
        return { handled: true, source, dedup: true };
      }
      lastPublishActivationAt = now;

      pushDebugTrail('handleAction', `publish/${effectiveState}`);
      debugPublish('handleAction:call', { source, effectiveState });
      try {
        handleAction(root, 'publish', effectiveDraft, effectiveState);
      } catch (err) {
        debugPublish('handleAction:threw', err);
        pushDebugTrail('handleAction:threw', String(err && err.message || err));
        publishFeedback(
          root,
          'error',
          'Не удалось обработать публикацию. Попробуйте ещё раз.',
          effectiveDraft,
          { publishing: false },
        );
      }
      return { handled: true, source };
    } catch (err) {
      debugPublish(`${source}:threw`, err);
      pushDebugTrail(`${source}:threw`, String(err && err.message || err));
      return { handled: false, source, error: err };
    }
  }

  root.addEventListener('click', (event) => {
    try {
      const liveDraft = editing ? null : readRouteDraft();
      const effectiveDraft = liveDraft || renderedDraft;
      if (effectiveDraft) renderedDraft = effectiveDraft;
      const effectiveState = effectiveDraft ? STATE.VALID : STATE.MISSING;
      if (handleModeClick(root, event.target, effectiveDraft)) return;
      const actionTarget = event.target && typeof event.target.closest === 'function'
        ? event.target.closest('[data-action]')
        : null;
      if (!actionTarget) return;
      const action = actionTarget.dataset.action;
      if (action === 'publish') {
        handlePublishActivation(event, 'click');
        return;
      }
      debugPublish('click', { action, state: effectiveState, hasDraft: Boolean(effectiveDraft) });
      handleAction(root, action, effectiveDraft, effectiveState);
    } catch (err) {
      debugPublish('click:threw', err);
      pushDebugTrail('click:threw', String(err && err.message || err));
    }
  });

  // BD-MAP-08 — pointerup fallback specifically for the publish CTA on
  // Android Chrome, where `click` is occasionally swallowed (touch slop
  // after a small scroll, viewport zoom changes, etc.). All other
  // actions stay on the existing click flow. Dedup is enforced by the
  // 700ms guard inside handlePublishActivation.
  //
  // BD-MAP-PUBLISH-02 review feedback: raw `pointerup` on a button can
  // also fire when a touch that started on the CTA turns into a
  // scroll/drag gesture. Track pointerdown/move/cancel so we only treat
  // `pointerup` as a publish tap when the gesture stayed within tap
  // tolerance.
  const TAP_MOVE_THRESHOLD = 12;
  let publishPointer = null;

  function isPublishPointerTarget(event) {
    const target = event.target;
    if (!target || typeof target.closest !== 'function') return null;
    return target.closest('[data-action="publish"]');
  }

  root.addEventListener('pointerdown', (event) => {
    if (!isPublishPointerTarget(event)) {
      publishPointer = null;
      return;
    }
    publishPointer = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      cancelled: false,
    };
    pushDebugTrail('pointerdown', 'publish');
  });

  root.addEventListener('pointermove', (event) => {
    if (!publishPointer || event.pointerId !== publishPointer.pointerId) return;
    if (publishPointer.cancelled) return;
    const dx = Math.abs(event.clientX - publishPointer.startX);
    const dy = Math.abs(event.clientY - publishPointer.startY);
    if (dx > TAP_MOVE_THRESHOLD || dy > TAP_MOVE_THRESHOLD) {
      publishPointer.cancelled = true;
      pushDebugTrail('pointermove:cancel', `${Math.round(dx)},${Math.round(dy)}`);
    }
  });

  root.addEventListener('pointercancel', (event) => {
    if (!publishPointer || event.pointerId !== publishPointer.pointerId) return;
    publishPointer.cancelled = true;
    pushDebugTrail('pointercancel', 'publish');
  });

  root.addEventListener('pointerup', (event) => {
    const actionTarget = isPublishPointerTarget(event);
    const pointer = publishPointer;
    if (pointer && pointer.pointerId === event.pointerId) {
      publishPointer = null;
    }
    if (!actionTarget) return;
    if (!pointer || pointer.pointerId !== event.pointerId || pointer.cancelled) {
      debugPublish('pointerup:ignored', {
        reason: !pointer ? 'no-down' : pointer.cancelled ? 'moved' : 'pointer-mismatch',
      });
      pushDebugTrail('pointerup:ignored', !pointer ? 'no-down' : pointer.cancelled ? 'moved' : 'mismatch');
      return;
    }
    handlePublishActivation(event, 'pointerup');
  });

  root.addEventListener('input', (event) => {
    handleInput(root, event.target, renderedDraft);
  });

  // #1058 — once a price is committed (change) or left (focusout: an unparsable entry such as «1e»
  // reads as '' and fires no change), the field shows the stored whole, in-range value; resetting
  // the value also drops the native badInput state.
  function showStoredPrice(target) {
    if (target?.dataset?.input !== 'price' || !renderedDraft) return;
    const price = currentPrice(renderedDraft);
    target.value = price == null ? '' : String(price);
  }

  root.addEventListener('change', (event) => {
    // For date / time pickers that fire change instead of input.
    handleInput(root, event.target, renderedDraft);
    showStoredPrice(event.target);
  });

  root.addEventListener('focusout', (event) => {
    showStoredPrice(event.target);
  });

  return root;
}
