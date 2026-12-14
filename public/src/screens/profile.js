import {
  user,
  setDocumentStatus,
  documentsAttentionCount,
  documentsReviewCount,
  REQUIRED_DOCS,
  REGISTRATION_DOCS,
  canShowReadyStatus,
  isDriverLineReady,
  appendGarageVehicle,
  patchGarageVehicle,
  archiveGarageVehicle,
  restoreGarageVehicle,
  markGarageVehicleActive,
} from '../state.js';
import { go } from '../router.js';
import { readPassengerProfile, loadPassengerHistory, loadPassengerContext, passengerTripRoute } from '../profile_passenger_data.js';
import { trapFocus } from '../overlay.js';
import { escapeHtml } from '../util.js';
import {
  listMyPublicationsSync, listDriverReceipts, listDriverReceiptsResolved, countCompletedPassengerTrips, listHistoryFromBackend,
  countDriverHistoryTrips,
} from '../mock_api.js';
import { getApiBase, isBackendEnabled } from '../api_config.js';
import { getAuthToken } from '../auth_token.js';
import { reportAppShellError, dismissAppShellError } from '../app_error_triggers.js';
import { isDriverMode } from '../ride_actions.js';
import { shortRideNumber } from '../passenger_order_utils.js';
import { getSmokeRole, setSmokeRole, applySmokeRole, clearSmokeRole, resolveRole } from '../smoke_role.js';
import { readRideHistoryStatus, clearRideHistory } from '../ride_history.js';
import { buildRepeatRouteDraft, writeRepeatRouteDraft } from '../repeat_route.js';
import { performLocalLogout } from '../mock_auth.js';
import { createLogoutControl } from '../auth_logout.js';
import { readDriverEnrollment, submitDriverEnrollment, enrollmentView, renderEnrollmentCard,
  enrollmentErrorText } from '../driver_enrollment.js';
import {
  buildGarageVehicles,
  resolveActiveGarageVehicleId,
  countArchivedGarageVehicles,
  listArchivedGarageVehicles,
  getGarageReadinessState,
  garageDraftError,
  GARAGE_MODEL_REQUIRED,
  VEHICLE_TEXT_MAX,
} from '../garage.js';

// ── SVG constants ─────────────────────────────────────────────────────────────

const SVG_GEAR = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;

const SVG_STAR = `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/></svg>`;

const SVG_PENCIL = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>`;

const SVG_CHECK = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;

const SVG_CHEVRON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>`;

const SVG_PERSON_LG = `<svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 3.582-7 8-7s8 3 8 7"/></svg>`;

const SVG_BELL = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 6 3 7 3 7H3s3-1 3-7"/><path d="M10 21a2 2 0 0 0 4 0"/></svg>`;

const SVG_WARN_TRI = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m10.29 3.86-8.23 14.27A1 1 0 0 0 2.93 19.7h16.46a1 1 0 0 0 .87-1.57L12.71 3.86a1.34 1.34 0 0 0-2.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`;

const SVG_CAR_FRONT = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 17H3a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-2"/><path d="M5 17h14"/><path d="M3 9 5 5h14l2 4"/><circle cx="7.5" cy="17.5" r="2.5"/><circle cx="16.5" cy="17.5" r="2.5"/></svg>`;

const SVG_TAG_ICON = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>`;

const SVG_CLOCK_SM = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`;

const SVG_CHECK_SM = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;

const SVG_DOC_LG = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`;

const SVG_UPLOAD_SM = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>`;

const SVG_PLUS = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`;

const SVG_CREDIT_CARD_PO = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1" y="4" width="22" height="16" rx="2"/><line x1="1" y1="10" x2="23" y2="10"/></svg>`;

const SVG_RUBLE_COIN = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M9 7h4.5a2.5 2.5 0 0 1 0 5H9v5M8.5 14h5"/></svg>`;

// ── Helpers ───────────────────────────────────────────────────────────────────

function createIntentRoute(u) {
  return isDriverMode(u) ? '/new?type=driver_offer' : '/new?type=passenger_request';
}

function initials(u) {
  const name = [u.firstName, u.lastName].filter(Boolean).join(' ') || u.displayName || '';
  if (!name.trim()) return '?';
  return name.trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
}

function displayName(u) {
  return [u.firstName, u.lastName].filter(Boolean).join(' ') || u.displayName || 'Пользователь';
}

function fmtRub(n) {
  return new Intl.NumberFormat('ru-RU').format(n) + ' ₽';
}

// Reads the query string off the current hash route. Mirrors the parser used
// by active_ride.js / map.js so the render-gate preview URLs
// (/profile?role=passenger&state=empty) resolve the same way everywhere.
function getHashQuery() {
  const hash = (typeof window !== 'undefined' && window.location.hash) || '';
  const qi = hash.indexOf('?');
  return qi === -1 ? new URLSearchParams() : new URLSearchParams(hash.slice(qi + 1));
}

function checklistItems(u) {
  return [
    { id: 'phone',       label: 'Телефон указан', done: !!u.phone },
    { id: 'vehicle',     label: 'Данные автомобиля',   done: !!(u.vehicleMake && u.vehicleModel) },
    { id: 'plate',       label: 'Госномер',            done: !!u.vehiclePlate },
    { id: 'docs',        label: 'Документы и ОСАГО',   done: !!u.documentsReady },
    { id: 'taxi-permit', label: 'Разрешение такси',    done: !!u.taxiPermit, action: 'open-permit' },
  ];
}

// canShowReadyStatus + isDriverLineReady are imported from state.js — the
// single line-readiness rule shared by Overview, Taxi/IP cards and the
// DriverMap readiness gate (BD-DRIVER-02), so the surfaces cannot drift.

function getDriverStatusState(u) {
  return (isDriverLineReady(u) && u.driverOnline) ? 'ready' : 'action';
}

function getDriverStatusTitle(u) {
  if (!isDriverLineReady(u)) return 'Заполните демопрофиль';
  return u.driverOnline ? 'Демо: на линии' : 'Демо: не на линии';
}

function getDriverStatusSubtitle(u) {
  if (!canShowReadyStatus(u)) return 'Заполните телефон, автомобиль и госномер';
  if (!u.documentsReady) return 'Загрузите документы перед выходом на линию';
  if (!u.medicalCheckPassed && !u.waybillOpen) return 'Загрузите медосмотр и откройте путевой лист';
  if (!u.medicalCheckPassed) return 'Загрузите медосмотр перед выходом на линию';
  if (!u.waybillOpen) return 'Откройте путевой лист перед выходом на линию';
  return 'Локальные отметки заполнены. Допуск сервером не подтверждён.';
}

// Local demonstration readiness only. Server work context, compliance and
// presence are separate authorities; this UI must not infer their state.

// Structured readiness reasons. Each item has severity = 'blocker' | 'warning'
// | 'ok' and an optional action id used by the click handler.
function getTaxiReadinessReasons(u) {
  return [
    {
      id: 'waybill',
      label: 'Путевой лист',
      text: u.waybillOpen ? 'Открыт' : 'Не открыт',
      severity: u.waybillOpen ? 'ok' : 'blocker',
      action: u.waybillOpen ? null : 'waybill',
    },
    {
      id: 'medical',
      label: 'Медосмотр',
      text: u.medicalCheckPassed ? 'Пройден' : 'Не пройден',
      severity: u.medicalCheckPassed ? 'ok' : 'blocker',
      action: u.medicalCheckPassed ? null : 'medical',
    },
    {
      id: 'selfemployed',
      label: 'Самозанятый',
      text: 'Нет данных',
      severity: 'warning',
      action: null,
    },
    {
      id: 'permit',
      label: 'Разрешение такси',
      text: 'Нет серверной проверки',
      severity: 'warning',
      action: 'permit',
    },
  ];
}

function getTaxiReadinessState(u) {
  const reasons = getTaxiReadinessReasons(u);
  if (!isDriverLineReady(u) || reasons.some((r) => r.severity === 'blocker')) return 'blocked';
  if (u.driverOnline) return 'online';
  if (reasons.some((r) => r.severity === 'warning')) return 'warning';
  return 'ready';
}

// Which requirement actually keeps the driver off the line, in the order
// getDriverStatusSubtitle reports it: profile data (phone / vehicle / plate),
// then registration documents, then the Taxi/IP checklist rows (waybill /
// medical / permit), which carry their own row actions. Navigation only — it
// never changes readiness; isDriverLineReady stays the single rule. Returns
// 'profile' (the profile edit action) or 'checklist' (the Taxi/IP checklist).
function isRegistrationDocReady(status) {
  return status === 'uploaded' || status === 'review_required';
}

function firstMissingRequirement(u) {
  // Readiness reads the legacy phone / vehicleMake / vehicleModel / vehiclePlate
  // fields, and only the profile/onboarding edit action writes them — garage
  // saves never do (see appendGarageVehicle in state.js).
  if (!u.phone || !(u.vehicleMake && u.vehicleModel) || !u.vehiclePlate) return { target: 'profile' };
  if (u.documentsReady !== true) {
    const docs = u.driverDocuments || {};
    const key = REGISTRATION_DOCS.find((k) => !isRegistrationDocReady(docs[k]?.status));
    // taxiRegistry is the permit row: its existing checklist action opens the
    // permit panel, so it keeps the checklist route. driverLicense / taxiOsago
    // have no in-pane writer (their Documents cards offer no upload); only the
    // onboarding docs step writes them, so they go to the profile edit action.
    if (key !== 'taxiRegistry') return { target: 'profile' };
  }
  return { target: 'checklist' };
}

function getTaxiStatusTitle(state) {
  if (state === 'blocked') return 'Заполните демопрофиль';
  if (state === 'online') return 'Демо: на линии';
  return 'Демо: не на линии';
}

function getTaxiStatusSub(u, state) {
  return state === 'blocked' ? getDriverStatusSubtitle(u)
    : 'Это локальный переключатель. Серверная смена не открывается.';
}

// Syncs both status cards and toggles to the new online value.
function syncDriverStatusDom(root, u, online) {
  const patched = { ...u, driverOnline: online };

  const ovCard  = root.querySelector('#pf2-status-card');
  const ovTitle = root.querySelector('#pf2-status-title');
  const ovSub   = root.querySelector('#pf2-status-sub');
  const ovTog   = root.querySelector('#pf2-online-toggle');
  if (ovCard && ovTitle && ovSub) {
    ovCard.dataset.state = getDriverStatusState(patched);
    ovTitle.textContent  = getDriverStatusTitle(patched);
    ovSub.textContent    = getDriverStatusSubtitle(patched);
  }
  if (ovTog) ovTog.checked = online;

  // Active-shift CTA disabled state tracks isDriverLineReady — so document
  // status changes (which flip documentsReady) also propagate here.
  const cta = root.querySelector('#pf2-active-shift-cta');
  if (cta) cta.disabled = !isDriverLineReady(patched);

  // IP card has its own 4-state readiness model. Re-render the whole pane so
  // the checklist rows, status card data-state and CTAs stay consistent
  // (toggle visual, "Выйти на линию" disabled, action CTA visibility).
  refreshIpPane(root);
}

// Re-render the Taxi/IP pane in place, preserving the delegated click handler
// bound to the pane element (see renderDriver below).
function refreshIpPane(root) {
  const pane = root.querySelector('#pf2-pane-ip');
  if (pane) pane.innerHTML = ipPaneHtml(user.get());
}

// ── Guest view ────────────────────────────────────────────────────────────────

function renderGuest(root) {
  root.innerHTML = `
    <div class="bd-topbar">
      <div class="bd-topbar__titles">
        <h1 class="bd-topbar__title">Профиль</h1>
      </div>
    </div>
    <div class="bd-scroll">
      <div class="bd-card pf-guest-card">
        <div class="pf-guest-icon" aria-hidden="true">${SVG_PERSON_LG}</div>
        <h2 class="pf-guest-title">Создайте профиль</h2>
        <p class="pf-guest-text">
          Листать ленту и читать правила можно без аккаунта.
          Публикуйте поездки и объявления после регистрации.
        </p>
        <button type="button" class="bd-btn primary" id="pf-onboard">Начать регистрацию</button>
      </div>
    </div>
  `;
  root.querySelector('#pf-onboard').addEventListener('click', () => go('/onboarding'));
}

// ── Passenger view (BD-PROFILE-PASSENGER-01 — V2) ─────────────────────────────

const SVG_PIN = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-7-7-7-12a7 7 0 0 1 14 0c0 5-7 12-7 12z"/><circle cx="12" cy="9" r="2.5"/></svg>`;

const SVG_HEART = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>`;

const SVG_CARD = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2.5"/><line x1="2" y1="10" x2="22" y2="10"/></svg>`;

const SVG_SHIELD = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`;

const SVG_PHONE = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/></svg>`;

const SVG_PAPERPLANE = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>`;

const SVG_INFO = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`;

const SVG_LOGOUT = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>`;

const SVG_HEART_FILL = `<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>`;

const SVG_TAG_PROMO = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>`;

const SVG_CHAT_BUBBLE = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>`;

const SVG_PHONE_LG = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/></svg>`;

// BD-PROFILE-PASSENGER-01 — drafts entry. The project persists in-progress
// composer drafts under this key (see screens/composer.js DRAFT_KEY). There
// is no dedicated "drafts list" route, so the menu row links to the composer
// (which restores the draft) when one exists and renders a safe disabled row
// otherwise — it never dead-ends the navigation.
const COMPOSER_DRAFT_KEY = 'bazardrive.draft.v2';

// #1140: the composer opens a draft only in the role that wrote it (its `role` tag, the same mapping
// as composer.js draftRoleFor), so only such a draft counts here; `role` and `type` are not data.
function hasComposerDraft() {
  try {
    if (typeof localStorage === 'undefined') return false;
    const raw = localStorage.getItem(COMPOSER_DRAFT_KEY);
    if (!raw) return false;
    const draft = JSON.parse(raw);
    if (!draft || typeof draft !== 'object') return false;
    // This tab's effective role (resolveRole), as in composer.js draftRoleFor.
    const current = resolveRole(user.get());
    const role = current === 'driver' || current === 'passenger' ? current : 'guest';
    const { role: owner, type: _type, ...fields } = draft;
    return owner === role && Object.values(fields).some((v) => typeof v === 'string' && v.trim() !== '');
  } catch {
    return false;
  }
}

// ── Passenger overview · BD-PROFILE-EXPERIENCE-01B ───────────────────────────
// Model is per mounted root; delayed backend reads cannot populate another view.
const passengerModels = new WeakMap();

function passengerContextHtml(context) {
  const trip = context.trip;
  if (context.state === 'ready' && trip) return `
    <div class="bd-card pfp-context-card">
      <p class="pfp-eyebrow">ВАША ПОЕЗДКА</p>
      <span class="pfp-context-icon" aria-hidden="true">${SVG_CAR_FRONT}</span>
      <h2>${escapeHtml(trip.label)}</h2>
      <div class="pfp-route"><p>${escapeHtml(trip.from || 'Место подачи не указано')}</p><p>${escapeHtml(trip.to || 'Пункт назначения не указан')}</p></div>
      <button type="button" class="bd-btn primary pfp-cta" id="pfp-trip-open">Открыть поездку ${SVG_CHEVRON}</button>
    </div>`;
  const copy = {
    loading: ['Проверяем поездку', 'Загружаем актуальное состояние.'],
    error: ['Не удалось обновить поездку', 'Повторите загрузку, чтобы проверить её состояние.'],
    stale: ['Состояние поездки изменилось', 'Эта поездка уже завершена или отменена. Историю можно открыть ниже.'],
    unavailable: ['Куда отправимся?', 'Текущую и ближайшую поездку пока нельзя определить из профиля. Ваши заявки доступны в ленте.'],
  }[context.state];
  const retry = context.state === 'error' || context.state === 'stale';
  return `<div class="bd-card pfp-context-card"${context.state === 'loading' ? ' aria-busy="true"' : ''}>
    <p class="pfp-eyebrow">НАВСТРЕЧУ НОВОМУ</p>
    <span class="pfp-context-icon" aria-hidden="true">${SVG_PIN}</span>
    <h2>${copy[0]}</h2><p class="pfp-read-status" role="status">${copy[1]}</p>
    ${context.state === 'loading' ? '' : `<button type="button" class="bd-btn primary pfp-cta" id="${retry ? 'pfp-context-retry' : 'pfp-quick-where'}">${retry ? 'Повторить загрузку' : 'Открыть ленту'} ${SVG_CHEVRON}</button>`}
  </div>`;
}

function passengerMenuRow(id, icon, title, subtitle, disabled = false) {
  return `<button type="button" class="pfp-menu-row" id="${id}"${disabled ? ' disabled' : ''}>
    <span class="pfp-menu-icon" aria-hidden="true">${icon}</span>
    <span class="pfp-menu-text"><span class="pfp-menu-title">${title}</span><span class="pfp-menu-sub">${subtitle}</span></span>
    ${disabled ? '' : `<span class="pfp-menu-chev" aria-hidden="true">${SVG_CHEVRON}</span>`}
  </button>`;
}

function wireExplicitLogout(root, button, label, logout, isCurrent) {
  if (!button) return;
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.hidden = true;
  root.appendChild(status);
  const control = createLogoutControl({ logout, isCurrent, onState: state => {
    button.disabled = state.phase === 'pending';
    button.setAttribute('aria-busy', String(button.disabled));
    status.hidden = !['pending', 'error'].includes(state.phase);
    if (state.phase === 'confirmed') label.textContent = 'Подтвердить выход';
    if (state.phase === 'error') label.textContent = 'Повторить выход';
    status.textContent = state.phase === 'pending' ? 'Завершаем выход...'
      : state.code === 'AUTH_STORAGE_FAILED' ? 'Не удалось очистить вход на устройстве. Повторите выход.'
      : 'Не удалось завершить выход. Повторите попытку.';
  } });
  button.addEventListener('click', () => { void control.submit(); });
}

function renderPassenger(root, u, model, isCurrent, logout, ownsScreen, switchRole) {
  root.classList.add('pfp-experience');
  passengerModels.set(root, model);
  const hasDrafts = hasComposerDraft();
  root.innerHTML = `
    <div class="bd-topbar pfp-topbar">
      <div class="bd-topbar__titles"><h1 class="bd-topbar__title">Профиль</h1><p class="bd-topbar__sub">Всё, что нужно для поездок</p></div>
      <div class="pfp-topbar-actions">
        <button type="button" class="bd-iconbtn" id="pfp-notif-btn" aria-label="Уведомления">${SVG_BELL}</button>
        <button type="button" class="bd-iconbtn" id="pfp-settings-btn" aria-label="Настройки">${SVG_GEAR}</button>
      </div>
    </div>
    <div class="bd-scroll pfp-scroll">
      <div class="pfp-layout">
        <div class="pfp-column">
          <div class="bd-card pfp-identity-card">
            <div class="pfp-identity-row">
              <div class="pfp-avatar" aria-hidden="true">${escapeHtml(initials(u))}</div>
              <div class="pfp-identity-info"><p class="pfp-eyebrow">ЛИЧНЫЙ ПРОФИЛЬ</p>
                <p class="pfp-identity-name"><span class="pfp-identity-name__text">${escapeHtml(model.identity.name)}</span></p>
                <p class="pfp-identity-handle">Пассажир</p>
                <span class="pfp-meta-badge">Рейтинг пока недоступен</span>
              </div>
            </div>
          </div>
          <p class="pfp-source-note">${model.backend ? 'История и состояние поездки — из подключённого сервиса.' : 'Локальный деморежим · данные этого устройства'}</p>
          <div class="pfp-context-host">${passengerContextHtml(model.context)}</div>
          ${myPostsSectionHtml()}
        </div>
        <div class="pfp-column">
          ${historySectionHtml(model.history)}
          <p class="pfp-section-title">Личное</p>
          <div class="bd-card pfp-menu-card">
            ${passengerMenuRow('pfp-edit-name', SVG_PENCIL, 'Изменить имя', 'Имя и фамилия в профиле')}
            ${passengerMenuRow('pfp-menu-history', SVG_CLOCK_SM, 'История поездок', 'Календарь и детали поездок')}
            ${passengerMenuRow('pfp-account-settings', SVG_GEAR, 'Настройки', 'Параметры приложения')}
            ${passengerMenuRow('pfp-menu-drafts', SVG_PENCIL, 'Мои черновики', hasDrafts ? 'Продолжить заполнение' : 'Черновиков пока нет', !hasDrafts)}
            ${passengerMenuRow('pfp-menu-addrs', SVG_PIN, 'Сохранённые адреса', 'Пока недоступны', true)}
            ${passengerMenuRow('pfp-menu-pay', SVG_CARD, 'Способы оплаты', 'Управление оплатой пока недоступно', true)}
          </div>
          <p class="pfp-section-title">Спокойнее в пути</p>
          <div class="bd-card pfp-safety-card">
            <span class="pfp-context-icon" aria-hidden="true">${SVG_SHIELD}</span>
            <h2>Безопасность</h2>
            <p>Доверенные контакты, передача маршрута и SOS из профиля пока недоступны.</p>
            <button type="button" class="bd-btn" id="pfp-support">Правила и помощь ${SVG_CHEVRON}</button>
          </div>
          <div class="bd-card pfp-support-card">
            ${passengerMenuRow('pfp-role-switch', SVG_CAR_FRONT, 'Продолжить как водитель',
              model.backend ? 'Сменить роль аккаунта' : 'Переключить режим этой вкладки')}
            ${model.backend ? roleSwitchErrorHtml('pfp-role-switch-err') : ''}
            ${passengerMenuRow('pfp-logout', SVG_LOGOUT, 'Выйти',
              // #1185 — with the backend ON this revokes the server session of this device.
              model.backend ? 'Выйти из аккаунта на этом устройстве' : 'Завершить локальную сессию')}
          </div>
        </div>
      </div>
      <p class="pfp-footer">BAZARDRIVE · ПО ПУТИ С ВАМИ</p>
    </div>`;

  wireMyPostsSection(root);
  wireHistorySection(root);
  wirePassengerContext(root, model, isCurrent);
  wirePassengerHistoryRetry(root, model, isCurrent);
  root.querySelector('#pfp-notif-btn')?.addEventListener('click', () => go('/inbox'));
  root.querySelector('#pfp-settings-btn')?.addEventListener('click', () => go('/settings'));
  root.querySelector('#pfp-account-settings')?.addEventListener('click', () => go('/settings'));
  root.querySelector('#pfp-edit-name')?.addEventListener('click', () => go('/onboarding?step=name'));
  root.querySelector('#pfp-menu-history')?.addEventListener('click', () => {
    root.querySelector('#profile-history-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  root.querySelector('#pfp-support')?.addEventListener('click', () => go('/rules'));
  root.querySelector('#pfp-menu-drafts')?.addEventListener('click', () => { if (hasComposerDraft()) go('/new'); });
  // Backend-OFF: the per-tab view switch (BD-ROLE-05). Backend-ON: the server switch (01C-2).
  if (model.backend) {
    wireServerRoleSwitch(root, root.querySelector('#pfp-role-switch'), root.querySelector('#pfp-role-switch-err'),
      'driver', switchRole, ownsScreen);
  } else {
    root.querySelector('#pfp-role-switch')?.addEventListener('click', () => { setSmokeRole('driver'); go('/profile'); });
  }
  const logoutBtn = root.querySelector('#pfp-logout');
  wireExplicitLogout(root, logoutBtn, logoutBtn?.querySelector('.pfp-menu-title'), logout, ownsScreen);
}

// ── Server role switch + driver application sheet (BD-AUTH-POLICY-01C-2, backend-ON) ──────────
// The switch itself (PUT active-role, then the session read) lives in app.js and re-renders the
// profile once the server confirms. Nothing local changes before that. A refusal keeps this
// screen and shows why. 403 ROLE_NOT_GRANTED for the driver role opens the application sheet.

function roleSwitchErrorHtml(id) {
  return `<p class="pf-role-switch-err" id="${id}" role="alert" hidden></p>`;
}

function roleSwitchErrorText(code, role) {
  if (code === 'NETWORK') return 'Не удалось связаться с сервером. Попробуйте ещё раз.';
  if (code === 'PHONE_NOT_VERIFIED') return 'Подтвердите номер телефона и попробуйте снова.';
  if (code === 'ROLE_NOT_GRANTED') {
    return role === 'driver' ? enrollmentErrorText({ code }) : 'Роль пассажира для этого аккаунта не выдана.';
  }
  return 'Не удалось переключить роль. Повторите попытку.';
}

// `options.landing` (#1140): where a confirmed switch lands — '/profile' (default) or '/feed'.
async function requestRoleSwitch(switchRole, role, options) {
  if (typeof switchRole !== 'function') return { ok: false, code: 'ROLE_SWITCH_FAILED' };
  try { return (await switchRole(role, options)) || { ok: false, code: 'ROLE_SWITCH_FAILED' }; }
  catch { return { ok: false, code: 'ROLE_SWITCH_FAILED' }; }
}

function wireServerRoleSwitch(root, button, errorEl, role, switchRole, ownsScreen, options = undefined) {
  if (!button) return;
  const showError = (text) => {
    if (!errorEl) return;
    errorEl.textContent = text;
    errorEl.hidden = !text;
  };
  button.addEventListener('click', async () => {
    if (button.disabled) return;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    showError('');
    const result = await requestRoleSwitch(switchRole, role, options);
    // A confirmed switch (or a session hand-over) re-rendered the route: this screen is gone.
    if (!ownsScreen() || !button.isConnected) return;
    button.disabled = false;
    button.setAttribute('aria-busy', 'false');
    if (result.ok === true) return;
    if (result.code === 'ROLE_NOT_GRANTED' && role === 'driver') {
      openEnrollmentSheet(root, { switchRole, ownsScreen, trigger: button });
      return;
    }
    showError(roleSwitchErrorText(result.code, role));
  });
}

let activeEnrollmentSheet = null;

function closeEnrollmentSheet() {
  const sheet = activeEnrollmentSheet;
  if (!sheet) return;
  activeEnrollmentSheet = null;
  sheet.release();
  sheet.overlay.remove();
  // The busy switch control lost focus while disabled, so the trap cannot restore it: return
  // focus to the control that opened the sheet (if this screen still shows it).
  if (sheet.trigger?.isConnected) sheet.trigger.focus({ preventScroll: true });
}

// The driver application as a sheet over the profile: the shared driver_enrollment.js card with
// «Закрыть» in place of «Выйти». It reads the application on file first. «Продолжить как водитель»
// (APPROVED) runs the same server switch. The heading takes focus whenever the card changes.
function openEnrollmentSheet(root, { switchRole, ownsScreen, trigger = null }) {
  closeEnrollmentSheet();
  const overlay = document.createElement('div');
  overlay.className = 'pf-enroll-sheet';
  overlay.id = 'pf-enroll-sheet';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'pfe-title');
  const state = { model: null, busy: false, error: '' };
  const sheet = { overlay, trigger, release: () => {} };
  const isOpen = () => activeEnrollmentSheet === sheet && ownsScreen() && overlay.isConnected;

  function paint() {
    const view = enrollmentView(state.model, { dismiss: 'close' });
    overlay.innerHTML = `
      <div class="pf-enroll-sheet__backdrop" data-enroll-dismiss="backdrop"></div>
      <div class="pf-enroll-sheet__panel" role="document">
        <span class="pf-enroll-sheet__handle" aria-hidden="true"></span>
        ${renderEnrollmentCard(view, { idPrefix: 'pfe', busy: state.busy, error: state.error, layout: 'sheet' })}
      </div>`;
  }
  function focusTitle() { overlay.querySelector('#pfe-title')?.focus({ preventScroll: true }); }

  async function run(operation) {
    if (state.busy) return;
    state.busy = true;
    state.error = '';
    paint();
    try {
      const model = await operation();
      if (!isOpen()) return;
      state.model = model;
    } catch (err) {
      if (!isOpen()) return;
      state.error = enrollmentErrorText(err);
    }
    state.busy = false;
    paint();
    focusTitle();
  }

  async function continueAsDriver() {
    if (state.busy) return;
    state.busy = true;
    state.error = '';
    paint();
    const result = await requestRoleSwitch(switchRole, 'driver');
    if (!isOpen()) return;
    state.busy = false;
    if (result.ok !== true) state.error = roleSwitchErrorText(result.code, 'driver');
    paint();
    focusTitle();
  }

  overlay.addEventListener('click', (event) => {
    if (event.target.closest('[data-enroll-dismiss]')) {
      if (!state.busy) closeEnrollmentSheet();
      return;
    }
    const action = event.target.closest('[data-enroll-action]')?.getAttribute('data-enroll-action');
    if (action === 'close') closeEnrollmentSheet();
    else if (action === 'apply') void run(() => submitDriverEnrollment());
    else if (action === 'refresh') void run(() => readDriverEnrollment());
    else if (action === 'continue-driver') void continueAsDriver();
  });

  paint();
  root.appendChild(overlay);
  activeEnrollmentSheet = sheet;
  sheet.release = trapFocus(overlay, { initialFocus: '#pfe-title',
    onEscape: () => { if (!state.busy) closeEnrollmentSheet(); } });
  void run(() => readDriverEnrollment());
}

function wirePassengerContext(root, model, isCurrent) {
  root.querySelector('#pfp-quick-where')?.addEventListener('click', () => go('/feed'));
  root.querySelector('#pfp-context-retry')?.addEventListener('click', () => refreshPassengerContext(root, model, isCurrent, false, true));
  const displayedTripId = model.context.state === 'ready' ? model.context.trip?.id || null : null;
  root.querySelector('#pfp-trip-open')?.addEventListener('click', () =>
    refreshPassengerContext(root, model, isCurrent, true, true, displayedTripId));
}

async function refreshPassengerContext(root, model, isCurrent, navigate = false, restoreFocus = false, displayedTripId = null) {
  const host = root.querySelector('.pfp-context-host');
  model.context = { state: 'loading', trip: null };
  host.innerHTML = passengerContextHtml(model.context);
  let context = await loadPassengerContext(model, navigate ? displayedTripId : null);
  if (!isCurrent()) return;

  if (navigate && displayedTripId) {
    const sameTrip = context.state === 'ready' && context.trip?.id === displayedTripId;
    const route = sameTrip && passengerTripRoute(context);
    if (route) { go(route); return; }

    // The visible trip is no longer openable. Refresh discovery for the card,
    // but never transfer the old click to a newly discovered trip. The user
    // must click that newly rendered card explicitly.
    context = await loadPassengerContext(model);
    if (!isCurrent()) return;
  }

  model.context = context;
  host.innerHTML = passengerContextHtml(context);
  wirePassengerContext(root, model, isCurrent);
  if (restoreFocus) host.querySelector('button')?.focus();
}

function wirePassengerHistoryRetry(root, model, isCurrent) {
  root.querySelector('#profile-history-error-clear')?.addEventListener('click', () => {
    if (!isCurrent() || model.backend || isBackendEnabled()) return;
    const button = root.querySelector('#profile-history-error-clear');
    // Another tab may have repaired the store since this card was rendered.
    // Only the confirmed, still-malformed local store may be cleared.
    const current = readPassengerProfile();
    if (current.history.reason === 'malformed') {
      if (button.dataset.confirm !== 'pending') {
        button.dataset.confirm = 'pending';
        button.textContent = 'Нажмите ещё раз для подтверждения';
        return;
      }
      clearRideHistory();
    }
    model.history = readPassengerProfile().history;
    replaceHistorySection(root);
    wirePassengerHistoryRetry(root, model, isCurrent);
    root.querySelector('#profile-history-section')?.focus();
  });
  root.querySelector('#pfp-history-retry')?.addEventListener('click', async () => {
    model.history = { state: 'loading', entries: [] };
    replaceHistorySection(root);
    model.history = await loadPassengerHistory(model);
    if (!isCurrent()) return;
    replaceHistorySection(root);
    wirePassengerHistoryRetry(root, model, isCurrent);
    root.querySelector('#profile-history-section')?.focus();
  });
}

// ── Driver dashboard (BD-PROFILE-02) ─────────────────────────────────────────

function tabsHtml(activeId = 'overview', { interactive = true } = {}) {
  const TABS = [
    { id: 'overview', label: 'Обзор' },
    { id: 'ip',       label: 'Такси·ИП' },
    { id: 'docs',     label: 'Документы' },
    { id: 'payouts',  label: 'Выплаты' },
    { id: 'security', label: 'Безопасность' },
  ];
  return `<div class="pf2-tabs-wrap">
    <div class="pf2-tabs-row" role="tablist">${
      TABS.map((t) => {
        const selected = t.id === activeId;
        // BD-PROFILE-01 (F5) — the live ARIA wiring (id / aria-controls / roving
        // tabindex) is valid only where the matching #pf2-pane-* tabpanels and the
        // keyboard handler exist (the real driver profile). The loading skeleton
        // reuses this row decoratively with NO panels, so it renders inert tabs:
        // no dangling aria-controls, kept out of the tab order.
        const live = interactive
          ? ` id="pf2-tab-${t.id}" aria-controls="pf2-pane-${t.id}" tabindex="${selected ? '0' : '-1'}"`
          : ' tabindex="-1"';
        return `<button type="button" class="pf2-tab${selected ? ' pf2-tab--active' : ''}" data-pane="${t.id}" role="tab" aria-selected="${selected}"${live}>${t.label}</button>`;
      }).join('')
    }</div>
  </div>`;
}

// The hero describes the same legacy vehicle fields the readiness gate reads
// (canShowReadyStatus). Garage entries never write them, so a garage car is not
// presented here as the profile vehicle.
function driverVehicleText(u) {
  const model = [u.vehicleMake, u.vehicleModel].filter(Boolean).join(' ');
  return [model, u.vehiclePlate].filter(Boolean).join(' · ') || 'Автомобиль не указан';
}

function driverHeroHtml(u) {
  const ini  = escapeHtml(initials(u));
  const name = escapeHtml(displayName(u));
  const car = escapeHtml(driverVehicleText(u));
  // #717 — lifetime trip count DERIVED from completed passenger rides, not a literal.
  const trips = countCompletedPassengerTrips().total;
  return `
    <div class="pf2-hero">
      <div class="pf2-avatar" aria-hidden="true">${ini}</div>
      <span class="pf2-hero__eyebrow">ВАШ ПРОФИЛЬ · ВОДИТЕЛЬ</span>
      <p class="pf2-hero__name">${name}</p>
      <div class="pf2-hero__meta">
        <span class="pf2-hero__trips">${trips} ${pluralRu(trips, 'поездка', 'поездки', 'поездок')}</span>
        <span class="pf2-hero__rating-note">Рейтинг пока недоступен</span>
      </div>
      <p class="pf2-hero__car" id="pf2-hero-car">${car}</p>
      <div class="pf2-hero__actions">
        <button type="button" class="pf2-edit-btn" id="pf2-edit-name">${SVG_PENCIL} Изменить имя</button>
        <button type="button" class="pf2-edit-btn" id="pf2-edit">Изменить профиль</button>
      </div>
    </div>`;
}

// #1185 — with the backend ON the driver's trip counts come from their own server history
// (countDriverHistoryTrips) once the history read lands; the first paint keeps the local count.
function applyDriverTripCounts(root, counts) {
  const hero = root.querySelector('.pf2-hero__trips');
  if (hero) hero.textContent = `${counts.total} ${pluralRu(counts.total, 'поездка', 'поездки', 'поездок')}`;
  const week = root.querySelector('.pf2-stat-card[data-stat="week-trips"] .pf2-stat-val');
  if (week) week.textContent = String(counts.thisWeek);
}

function statusCardHtml(u) {
  const state   = getDriverStatusState(u);
  const checked = u.driverOnline ? ' checked' : '';
  const ready   = isDriverLineReady(u);
  return `
    <div class="pf2-status-card" data-state="${state}" id="pf2-status-card">
      <div class="pf2-status-top">
        <span class="pf2-status-dot" aria-hidden="true"></span>
        <div class="pf2-status-text">
          <p class="pf2-status-title" id="pf2-status-title">${getDriverStatusTitle(u)}</p>
          <p class="pf2-status-sub" id="pf2-status-sub">${getDriverStatusSubtitle(u)}</p>
        </div>
        <label class="pf2-toggle" aria-label="Демонстрационный онлайн-статус">
          <input type="checkbox" id="pf2-online-toggle"${checked}>
          <span class="pf2-toggle__track"></span>
        </label>
      </div>
      <button type="button" class="pf2-action-cta" id="pf2-goto-actions">Перейти к действиям</button>
      <button type="button" class="bd-btn primary pf2-active-shift-cta" id="pf2-active-shift-cta"${ready ? '' : ' disabled'}>
        Открыть карту заказов
      </button>
    </div>`;
}

function driverStatsHtml() {
  // #717 — preserve the existing local completed-order count. Unknown money
  // and hours are not zero and must never be filled with demonstration amounts.
  const weekTrips = countCompletedPassengerTrips().thisWeek;
  return `
    <div class="pf2-stats-grid">
      <div class="pf2-stat-card">
        <span class="pf2-stat-val pf2-stat-val--accent">—</span>
        <span class="pf2-stat-label">Доход · нет данных</span>
      </div>
      <div class="pf2-stat-card" data-stat="week-trips">
        <span class="pf2-stat-val">${weekTrips}</span>
        <span class="pf2-stat-label">Поездок за 7 дней</span>
      </div>
      <div class="pf2-stat-card">
        <span class="pf2-stat-val">—</span>
        <span class="pf2-stat-label">Часы · нет данных</span>
      </div>
    </div>`;
}

function readinessHtml(items) {
  const doneCount = items.filter((it) => it.done).length;
  const rows = items.map((it) => {
    const baseCls = `pf2-check-row${it.done ? ' pf2-check-row--done' : ''}`;
    const icon    = `<span class="pf2-check-icon" aria-hidden="true">${it.done ? SVG_CHECK : ''}</span>`;
    const label   = `<span class="pf2-check-label">${escapeHtml(it.label)}</span>`;
    if (it.action && !it.done) {
      const id = it.id === 'taxi-permit' ? ' id="pf2-check-taxi-permit"' : '';
      return `
      <button type="button" class="${baseCls} pf2-check-row--action"${id} data-action="${escapeHtml(it.action)}">
        ${icon}${label}
        <span class="pf2-check-arrow" aria-hidden="true">${SVG_CHEVRON}</span>
      </button>`;
    }
    return `
      <div class="${baseCls}">
        ${icon}${label}
      </div>`;
  }).join('');
  return `
    <div class="pf2-readiness-card">
      <div class="pf2-readiness-header">
        <span class="pf2-readiness-title">Заполнение демопрофиля</span>
        <span class="pf2-readiness-count">${doneCount} из ${items.length}</span>
      </div>
      <div class="pf2-progress-bar" data-done="${doneCount}">
        <div class="pf2-progress-fill"></div>
      </div>
      <div class="pf2-checklist">${rows}
      </div>
    </div>`;
}

function taxiPermitPanelHtml(u) {
  const d = u.taxiPermitDraft || {};
  const num    = escapeHtml(d.number || '');
  const region = escapeHtml(d.region || '');
  const issued = escapeHtml(d.issuedAt || '');
  const expiry = escapeHtml(d.expiresAt || '');
  return `
    <div class="pf2-permit-panel" id="pf2-permit-panel" hidden aria-labelledby="pf2-permit-panel-title">
      <div class="pf2-permit-panel__head">
        <p class="pf2-permit-panel__title" id="pf2-permit-panel-title">Разрешение такси</p>
        <button type="button" class="pf2-permit-panel__close" id="pf2-permit-close" aria-label="Закрыть">✕</button>
      </div>
      <p class="pf2-permit-panel__hint">Заполните данные разрешения — это пункт готовности к смене.</p>
      <label class="pf2-permit-field">
        <span class="pf2-permit-field__label">Номер разрешения</span>
        <input type="text" class="pf2-permit-input" id="pf2-permit-number" autocomplete="off" inputmode="text" value="${num}">
      </label>
      <label class="pf2-permit-field">
        <span class="pf2-permit-field__label">Регион выдачи</span>
        <input type="text" class="pf2-permit-input" id="pf2-permit-region" autocomplete="off" value="${region}">
      </label>
      <div class="pf2-permit-row2">
        <label class="pf2-permit-field">
          <span class="pf2-permit-field__label">Дата выдачи</span>
          <input type="date" class="pf2-permit-input" id="pf2-permit-issued" value="${issued}">
        </label>
        <label class="pf2-permit-field">
          <span class="pf2-permit-field__label">Действует до</span>
          <input type="date" class="pf2-permit-input" id="pf2-permit-expiry" value="${expiry}">
        </label>
      </div>
      <div class="pf2-permit-file">
        <div class="pf2-permit-file__icon" aria-hidden="true">${SVG_DOC_LG}</div>
        <div class="pf2-permit-file__text">
          <p class="pf2-permit-file__title">Фото / файл разрешения</p>
          <p class="pf2-permit-file__sub">Загрузка появится в следующей версии</p>
        </div>
      </div>
      <p class="pf2-permit-status" id="pf2-permit-status" hidden></p>
      <div class="pf2-permit-actions">
        <button type="button" class="bd-btn pf2-permit-btn" id="pf2-permit-save-draft">Сохранить черновик</button>
        <button type="button" class="bd-btn primary pf2-permit-btn" id="pf2-permit-mark-done">Отметить как добавлено для demo</button>
      </div>
    </div>`;
}

function quickActionsHtml() {
  return `
    <div class="pf2-actions-section">
      <p class="pf2-actions-title">Быстрые действия</p>
      <div class="pf2-action-list">
        <button type="button" class="pf2-action-row" id="pf2-act-car">
          <span class="pf2-action-row__label">Мой автомобиль</span>${SVG_CHEVRON}
        </button>
        <button type="button" class="pf2-action-row" id="pf2-act-contracts">
          <span class="pf2-action-row__label">Шаблоны договоров</span>${SVG_CHEVRON}
        </button>
        <button type="button" class="pf2-action-row" id="pf2-act-notif">
          <span class="pf2-action-row__label">Уведомления</span>${SVG_CHEVRON}
        </button>
        <button type="button" class="pf2-action-row" id="pf2-act-role-switch">
          <span class="pf2-action-row__label">Продолжить как пассажир</span>${SVG_CHEVRON}
        </button>
        ${isBackendEnabled() ? roleSwitchErrorHtml('pf2-role-switch-err') : ''}
        <button type="button" class="pf2-action-row pf2-action-row--danger" id="pf2-act-logout">
          <span class="pf2-action-row__label">Выйти</span>${SVG_CHEVRON}
        </button>
      </div>
    </div>`;
}

// ── Safety center pane (BD-PROFILE-D-03 · state I) ───────────────────────────
// Calm, visible driver safety surface. Static demo only: the tiles never place
// a real call and the readiness rows read fixed copy. Driver-scoped pf2-safety-*
// classes only — the passenger safety card (.pfp-safety-*) is left untouched so
// the two role branches stay fully separated.
function securityPaneHtml() {
  return `
    <div class="bd-card pf2-safety-card">
      <div class="pf2-safety-head">
        <span class="pf2-safety-icon" aria-hidden="true">${SVG_SHIELD}</span>
        <span class="pf2-safety-headtext">
          <span class="pf2-safety-title">Центр безопасности</span>
          <span class="pf2-safety-sub">Доступность функций и экстренная связь</span>
        </span>
        <span class="pf2-safety-badge">
          <span class="pf2-safety-badge-dot" aria-hidden="true"></span>
          Не подключено
        </span>
      </div>
      <div class="pf2-safety-tiles">
        <button type="button" class="pf2-safety-tile" id="pf2-safety-contacts" disabled>
          <span class="pf2-safety-tile-head">
            <span class="pf2-safety-tile-icon" aria-hidden="true">${SVG_PHONE}</span>
            <span class="pf2-safety-tile-count">Скоро</span>
          </span>
          <span class="pf2-safety-tile-label">Доверенные контакты</span>
        </button>
        <button type="button" class="pf2-safety-tile" id="pf2-safety-share" disabled>
          <span class="pf2-safety-tile-head">
            <span class="pf2-safety-tile-icon" aria-hidden="true">${SVG_PAPERPLANE}</span>
            <span class="pf2-safety-tile-count">Скоро</span>
          </span>
          <span class="pf2-safety-tile-label">Поделиться сменой</span>
        </button>
        <button type="button" class="pf2-safety-tile pf2-safety-tile--danger" id="pf2-safety-sos">
          <span class="pf2-safety-tile-head">
            <span class="pf2-safety-tile-icon" aria-hidden="true">${SVG_WARN_TRI}</span>
            <span class="pf2-safety-tile-count">112</span>
          </span>
          <span class="pf2-safety-tile-label">Как вызвать помощь</span>
        </button>
      </div>
    </div>

    <div class="bd-card pf2-safety-note">
      <span class="pf2-safety-note-icon" aria-hidden="true">${SVG_INFO}</span>
      <p class="pf2-safety-note-text" id="pf2-safety-help" tabindex="-1">Экстренный номер — 112. Наберите его в приложении телефона. Этот экран не вызывает помощь и не передаёт ваше местоположение.</p>
    </div>

    <p class="pf2-safety-sect-title">Проверки безопасности</p>
    <div class="bd-card pf2-safety-checks">
      <div class="pf2-safety-check-row">
        <span class="pf2-safety-check-dot" aria-hidden="true"></span>
        <span class="pf2-safety-check-label">Проверка личности</span>
        <span class="pf2-safety-check-val">Нет данных</span>
      </div>
      <div class="pf2-safety-check-row">
        <span class="pf2-safety-check-dot" aria-hidden="true"></span>
        <span class="pf2-safety-check-label">История поездок</span>
        <span class="pf2-safety-check-val">На устройстве</span>
      </div>
      <div class="pf2-safety-check-row">
        <span class="pf2-safety-check-dot" aria-hidden="true"></span>
        <span class="pf2-safety-check-label">Автоотправка маршрута контакту</span>
        <span class="pf2-safety-check-val">Не подключено</span>
      </div>
    </div>`;
}

// ── Driver skeleton / loading state (BD-PROFILE-D-03 · state J) ───────────────
// Reachable through /profile?role=driver&state=loading. Renders the same top
// bar + tab row so the loading state does not remount chrome, then a set of
// shimmer bones in the scroll area. Static, non-interactive, class-driven
// shimmer only (no inline styles, no timers).
function driverSkeletonBonesHtml() {
  return `
    <div class="pf2-skeleton" aria-hidden="true">
      <div class="pf2-sk-hero">
        <span class="pf2-sk pf2-sk-avatar"></span>
        <span class="pf2-sk pf2-sk-line pf2-sk-line--lg"></span>
        <span class="pf2-sk pf2-sk-line pf2-sk-line--sm"></span>
      </div>
      <span class="pf2-sk pf2-sk-card"></span>
      <div class="pf2-sk-stats">
        <span class="pf2-sk pf2-sk-stat"></span>
        <span class="pf2-sk pf2-sk-stat"></span>
        <span class="pf2-sk pf2-sk-stat"></span>
      </div>
      <span class="pf2-sk pf2-sk-card pf2-sk-card--tall"></span>
    </div>`;
}

function renderDriverSkeleton(root) {
  root.innerHTML = `
    <div class="pf2-topbar">
      <h1 class="pf2-topbar__title">Профиль</h1>
      <button type="button" class="pf2-topbar__gear" aria-label="Настройки" disabled>${SVG_GEAR}</button>
    </div>
    ${tabsHtml('overview', { interactive: false })}
    <div class="bd-scroll" aria-busy="true">
      <p class="pf2-sk-status" role="status">Загружаем профиль…</p>
      ${driverSkeletonBonesHtml()}
    </div>`;
}

// BD-ROLE-01 — Explicit driver-facing create/order actions. Drivers default
// to driver intents (nearby orders on DriverMap, a driver offer in Composer)
// and only reach the passenger request flow through the clearly-labelled
// "Перейти в режим пассажира" entry — never silently.
// #1088 — with the backend ON the row is hidden: it only opened the passenger-request composer,
// which a driver-mode session cannot publish (#1084), next to the real server switch
// «Продолжить как пассажир». Backend-OFF keeps the demo entry.
function driverCreateActionsHtml() {
  return `
    <div class="pf2-actions-section">
      <p class="pf2-actions-title">Заказы и публикации</p>
      <div class="pf2-action-list">
        <button type="button" class="pf2-action-row" id="pf2-act-nearby">
          <span class="pf2-action-row__label">Заказы рядом</span>${SVG_CHEVRON}
        </button>
        <button type="button" class="pf2-action-row" id="pf2-act-offer">
          <span class="pf2-action-row__label">Предложить поездку</span>${SVG_CHEVRON}
        </button>
        <button type="button" class="pf2-action-row" id="pf2-act-passenger-mode">
          <span class="pf2-action-row__label">Перейти в режим пассажира</span>${SVG_CHEVRON}
        </button>
      </div>
      ${isBackendEnabled() ? roleSwitchErrorHtml('pf2-passenger-mode-err') : ''}
    </div>`;
}

// ── My publications (BD-PROFILE-MY-POSTS-01) ────────────────────────────────
// Inline Profile section listing the current user's locally created posts.
// Data source: listMyPublicationsSync() — the feed posts (localStorage + in-memory
// FEED_POSTS_V2, filtered by createdByCurrentUser) plus the user's own open ride
// orders, which is how a «Попутчик» request is published (#1185). No new route — entry point lives in
// Profile only. Empty state CTA navigates to /new (composer).

const POST_TYPE_LABELS = {
  trip:         'Поездка',
  announcement: 'Объявление',
  marketplace:  'Маркет',
  service:      'Услуга',
};

function myPostTypeLabel(p) {
  if (p?.type === 'trip' && p.passenger === true) return 'Попутчик';
  // Composer serializes both marketplace and service drafts as type:'marketplace'
  // but tags service posts with subtype:'service' so we can re-label them here.
  if (p?.type === 'marketplace' && p?.subtype === 'service') return 'Услуга';
  return POST_TYPE_LABELS[p?.type] || 'Публикация';
}

function myPostSummary(p) {
  if (p?.type === 'trip' && (p.from || p.to)) {
    return `${p.from || '—'} → ${p.to || '—'}`;
  }
  if (p?.title) return String(p.title);
  if (p?.body)  return String(p.body);
  return '—';
}

function myPostTime(p) {
  // Prefer createdAt: the persisted `time` field is captured at creation
  // ('Только что') and would stay stale after reload.
  if (p?.createdAt) {
    try {
      return new Date(p.createdAt).toLocaleString('ru-RU', {
        day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
      });
    } catch { return ''; }
  }
  if (p?.time) return String(p.time);
  return '';
}

function myPostCardHtml(p) {
  const typeLabel = escapeHtml(myPostTypeLabel(p));
  const summary   = escapeHtml(myPostSummary(p));
  const time      = escapeHtml(myPostTime(p));
  const price     = p?.price ? escapeHtml(String(p.price)) : '';
  return `
    <article class="bd-card-tight pf-mypost-card">
      <div class="pf-mypost-row">
        <span class="bd-badge accent">${typeLabel}</span>
        ${time ? `<span class="pf-mypost-time">${time}</span>` : ''}
      </div>
      <p class="pf-mypost-summary">${summary}</p>
      ${price ? `<p class="pf-mypost-price">${price}</p>` : ''}
    </article>
  `;
}

function myPostsSectionHtml() {
  const posts = listMyPublicationsSync();
  const count = posts.length;
  const header = `
    <div class="pf-mypub-header">
      <p class="pfp-section-title pf-mypub-title">Мои публикации</p>
      ${count > 0 ? `<span class="bd-badge pf-mypub-count">${escapeHtml(String(count))}</span>` : ''}
    </div>`;
  if (count === 0) {
    return `
      ${header}
      <div class="bd-card pf-mypub-empty" id="pf-mypub-empty">
        <p class="pf-mypub-empty__title">Пока нет публикаций</p>
        <p class="pf-mypub-empty__text">Создайте поездку, объявление или услугу — они появятся здесь.</p>
        <button type="button" class="bd-btn primary pf-mypub-empty__cta" id="pf-mypub-create">Создать публикацию</button>
      </div>`;
  }
  return `
    ${header}
    <div class="pf-mypub-list" id="pf-mypub-list">
      ${posts.map(myPostCardHtml).join('')}
    </div>`;
}

function wireMyPostsSection(root) {
  // BD-ROLE-05 — route the create CTA through the tab's effective role so a
  // persisted driver who switched this tab to passenger view does not land on
  // /new?type=driver_offer. applySmokeRole returns the shared user with the
  // per-tab override layered on; it never persists.
  root.querySelector('#pf-mypub-create')?.addEventListener('click', () => go(createIntentRoute(applySmokeRole(user.get()))));
}

// ── Ride history (BD-RIDE-HISTORY-01 / BD-RIDE-HISTORY-08) ────────────────────
// Renders the locally-persisted ride history (see ride_history.js) inside the
// Profile screen. Read-only surface — no backend, no auth. Both passenger and
// driver entries are surfaced together, sorted newest-first by savedAt /
// completedAt. Layout (BD-RIDE-HISTORY-08):
//   1. "Последняя поездка" — single summary card for the freshest entry.
//   2. "История поездок" — compact monthly calendar that marks days with
//      rides (dot for one, badge for several) and renders the selected day's
//      rides (max 3, with a "Все поездки за день" expander) plus a daily
//      total split by role (доход for driver, стоимость for passenger).
// Empty state renders an inline empty card. Malformed storage renders the
// recovery card.

// BD-RIDE-HISTORY-04 — the latest-first entries from the most recent
// historySectionHtml() render. Each card carries a data-history-index that
// maps back into this array so the detail-receipt handler can resolve the
// clicked entry without re-reading or re-sorting storage.
let lastHistoryEntries = [];

// #784 CUT-6 — server history cache for the render-then-hydrate. NULL until the backend read lands
// (or always null when OFF). When set (backend on), historySectionHtml renders it instead of the
// local readRideHistoryStatus; profile() resets it per mount, fetches GET /history, scopes it to the
// current role, then replaceHistorySection() re-renders. OFF: stays null → local path byte-identical.
let serverHistoryEntries = null;

// #784 CUT-6 — merge server history with local instead of a wholesale swap. The server is
// authoritative for status/route/fare/counterparty, but two things live ONLY locally during the
// transition: (a) the passenger's rating/tags/comment (the status-only PATCH carries no feedback),
// and (b) a locally-completed trip the driver hasn't terminalized server-side yet (absent from
// GET /history). So overlay local feedback onto a matching server row ONLY where the server lacks it
// (a server 0/empty must never clobber feedback the user just left), and keep local-only rows. Keyed
// by tripId; both sides are already role-scoped; the history render sorts by date.
function mergeServerAndLocalHistory(serverEntries, localEntries) {
  const local = new Map();
  for (const e of localEntries) { if (e && e.tripId != null) local.set(String(e.tripId), e); }
  const seen = new Set();
  const merged = serverEntries.map((srv) => {
    const id = srv && srv.tripId != null ? String(srv.tripId) : null;
    if (!id) return srv;
    seen.add(id);
    const loc = local.get(id);
    if (!loc) return srv;
    const out = { ...srv };
    if (!(srv.rating > 0) && loc.rating > 0) out.rating = loc.rating;
    if (!(Array.isArray(srv.tags) && srv.tags.length) && Array.isArray(loc.tags) && loc.tags.length) out.tags = loc.tags.slice();
    if (!(typeof srv.comment === 'string' && srv.comment.trim()) && typeof loc.comment === 'string' && loc.comment.trim()) out.comment = loc.comment;
    return out;
  });
  for (const e of localEntries) {
    const id = e && e.tripId != null ? String(e.tripId) : null;
    if (id && !seen.has(id)) merged.push(e);
  }
  return merged;
}

// BD-RIDE-HISTORY-08 — calendar view state. Persists across re-renders so
// month navigation and day selection survive ride detail open/close. Reset
// to today on first use; ride storage changes do not nuke it on purpose so
// the user keeps their place when a new ride arrives.
let historyCalendarState = null;

function ensureHistoryCalendarState() {
  if (!historyCalendarState) {
    const now = new Date();
    historyCalendarState = {
      year: now.getFullYear(),
      month: now.getMonth(),
      selectedKey: getLocalDateKey(now),
      showAll: false,
    };
  }
  return historyCalendarState;
}

function pluralRu(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}

// BD-RIDE-HISTORY-08 — defensive completedAt reader. Falls back to savedAt so
// older records keep showing up; returns null when neither field is parseable
// so a single bad record can't crash the calendar. Callers must null-check.
function getRideCompletedAt(ride) {
  const value = ride?.completedAt || ride?.savedAt;
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t) : null;
}

function getLocalDateKey(date) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return '';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// Groups sorted entries into a Map<dateKey, {ride, index}[]>. Each item also
// carries its index in the original sorted array so the click handler can
// resolve back to lastHistoryEntries without a second lookup.
function groupRidesByDate(sortedRides) {
  const map = new Map();
  sortedRides.forEach((ride, index) => {
    const d = getRideCompletedAt(ride);
    if (!d) return;
    const key = getLocalDateKey(d);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({ ride, index });
  });
  for (const arr of map.values()) {
    arr.sort((a, b) => {
      const ta = getRideCompletedAt(a.ride)?.getTime() ?? 0;
      const tb = getRideCompletedAt(b.ride)?.getTime() ?? 0;
      return tb - ta;
    });
  }
  return map;
}

// 6 weeks × 7 days = 42 cells, Monday-first. Cells outside the view month
// keep `inMonth: false` so the renderer can dim them.
function getMonthCalendarDays(year, month) {
  const firstOfMonth = new Date(year, month, 1);
  const firstWeekday = (firstOfMonth.getDay() + 6) % 7;
  const start = new Date(year, month, 1 - firstWeekday);
  const days = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    days.push({
      date: d,
      key: getLocalDateKey(d),
      inMonth: d.getMonth() === month,
    });
  }
  return days;
}

function parseFareNumber(fare) {
  if (fare == null) return 0;
  if (typeof fare === 'number') return Number.isFinite(fare) ? fare : 0;
  const s = String(fare).replace(/\s/g, '').replace(',', '.').replace(/[^\d.-]/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

function capitalize(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

function formatMonthLabel(year, month) {
  try {
    const label = new Date(year, month, 1).toLocaleDateString('ru-RU', {
      month: 'long', year: 'numeric',
    });
    return capitalize(label);
  } catch {
    return `${month + 1}/${year}`;
  }
}

function formatSelectedDayLabel(date) {
  try {
    return date.toLocaleDateString('ru-RU', {
      day: 'numeric', month: 'long', year: 'numeric',
    });
  } catch {
    return getLocalDateKey(date);
  }
}

function formatHistoryTime(date) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return '';
  try {
    return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function buildDaySummary(rides) {
  const driverRides    = rides.filter((r) => r.role === 'driver');
  const passengerRides = rides.filter((r) => r.role === 'passenger');
  const parts = [];
  if (driverRides.length) {
    const income = driverRides.reduce(
      (s, r) => s + parseFareNumber(driverEntryNetValue(r)), 0
    );
    const count = driverRides.length;
    const word  = pluralRu(count, 'поездка', 'поездки', 'поездок');
    parts.push(`${count} ${word} · ${fmtRub(income)} доход`);
  }
  if (passengerRides.length) {
    const total = passengerRides.reduce((s, r) => s + parseFareNumber(r?.fare), 0);
    const count = passengerRides.length;
    const word  = pluralRu(count, 'поездка', 'поездки', 'поездок');
    parts.push(`${count} ${word} · ${fmtRub(total)} потрачено`);
  }
  return parts.join(' · ');
}

const WEEKDAY_LABELS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

function renderRideHistoryCalendar(state, byDate) {
  const { year, month, selectedKey } = state;
  const todayKey = getLocalDateKey(new Date());
  const days = getMonthCalendarDays(year, month);
  const cells = days.map((cell) => {
    const items = byDate.get(cell.key) || [];
    const count = items.length;
    const dayNum = cell.date.getDate();
    const isSelected = cell.key === selectedKey;
    const isToday    = cell.key === todayKey;
    const classes = ['profile-history-calendar__day'];
    if (!cell.inMonth) classes.push('profile-history-calendar__day--other');
    if (isToday) classes.push('profile-history-calendar__day--today');
    if (count > 0) classes.push('profile-history-calendar__day--has-rides');
    if (count > 1) classes.push('profile-history-calendar__day--multi');
    if (isSelected) classes.push('profile-history-calendar__day--selected');
    const ariaLabel = count > 0
      ? `${formatSelectedDayLabel(cell.date)}, ${count} ${pluralRu(count, 'поездка', 'поездки', 'поездок')}`
      : formatSelectedDayLabel(cell.date);
    const marker = count > 1
      ? `<span class="profile-history-calendar__badge">${count}</span>`
      : (count === 1 ? `<span class="profile-history-calendar__dot" aria-hidden="true"></span>` : '');
    return `<button type="button" class="${classes.join(' ')}" data-cal-day="${escapeHtml(cell.key)}" aria-pressed="${isSelected ? 'true' : 'false'}" aria-label="${escapeHtml(ariaLabel)}">
      <span class="profile-history-calendar__day-num">${dayNum}</span>
      ${marker}
    </button>`;
  }).join('');
  const weekdays = WEEKDAY_LABELS
    .map((w) => `<span class="profile-history-calendar__wd">${w}</span>`)
    .join('');
  return `
    <div class="profile-history-calendar" role="group" aria-label="Календарь поездок">
      <div class="profile-history-calendar__nav">
        <button type="button" class="profile-history-calendar__nav-btn" data-cal-action="prev-month" aria-label="Предыдущий месяц">‹</button>
        <span class="profile-history-calendar__title">${escapeHtml(formatMonthLabel(year, month))}</span>
        <button type="button" class="profile-history-calendar__nav-btn" data-cal-action="next-month" aria-label="Следующий месяц">›</button>
      </div>
      <div class="profile-history-calendar__weekdays" aria-hidden="true">${weekdays}</div>
      <div class="profile-history-calendar__grid" role="grid">${cells}</div>
    </div>`;
}

function renderSelectedDayRides(state, byDate, sortedEntries) {
  const { selectedKey, showAll } = state;
  const items = byDate.get(selectedKey) || [];
  const parsed = selectedKey ? new Date(`${selectedKey}T00:00:00`) : null;
  const dateLabel = parsed && Number.isFinite(parsed.getTime())
    ? capitalize(formatSelectedDayLabel(parsed))
    : '';
  if (items.length === 0) {
    return `
      <div class="profile-history-selected">
        <div class="profile-history-selected__head">
          <p class="profile-history-selected__date">${escapeHtml(dateLabel)}</p>
          <p class="profile-history-selected__summary profile-history-selected__summary--muted">Нет поездок за этот день</p>
        </div>
      </div>`;
  }
  const visible = showAll ? items : items.slice(0, 3);
  const rideRows = visible.map(({ ride, index }) =>
    selectedDayRideRowHtml(ride, index)
  ).filter((html) => html).join('');
  const more = items.length > 3 && !showAll
    ? `<button type="button" class="profile-history-selected__more" data-cal-action="show-all">Все поездки за день (${items.length})</button>`
    : '';
  const rides = items.map((it) => it.ride);
  const summary = buildDaySummary(rides);
  return `
    <div class="profile-history-selected">
      <div class="profile-history-selected__head">
        <p class="profile-history-selected__date">${escapeHtml(dateLabel)}</p>
        ${summary ? `<p class="profile-history-selected__summary">${escapeHtml(summary)}</p>` : ''}
      </div>
      <div class="profile-history-selected__list">${rideRows}</div>
      ${more}
    </div>`;
}

function selectedDayRideRowHtml(ride, index) {
  try {
    const pickup  = escapeHtml(ride?.route?.pickupLabel  || '—');
    const dropoff = escapeHtml(ride?.route?.dropoffLabel || '—');
    const when    = formatHistoryTime(getRideCompletedAt(ride));
    const isDriver = ride?.role === 'driver';
    const amountRaw = isDriver
      ? driverEntryNetValue(ride)
      : ride?.fare;
    const amount = formatHistoryFare(amountRaw);
    return `
      <article class="profile-history-day__row profile-history-day__row--clickable" role="button" tabindex="0" data-history-index="${index}" aria-haspopup="dialog">
        <span class="profile-history-day__time">${escapeHtml(when || '')}</span>
        <span class="profile-history-day__route">
          <span class="profile-history-day__route-from">${pickup}</span>
          <span class="profile-history-day__route-arrow" aria-hidden="true">→</span>
          <span class="profile-history-day__route-to">${dropoff}</span>
        </span>
        ${amount ? `<span class="profile-history-day__amount${isDriver ? ' profile-history-day__amount--income' : ''}">${escapeHtml(amount)}</span>` : ''}
      </article>`;
  } catch {
    return '';
  }
}

function historyEntryTimestamp(entry) {
  return entry?.savedAt || entry?.completedAt || '';
}

function parseHistoryTimestamp(value) {
  if (!value) return 0;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : 0;
}

function sortHistoryEntriesDesc(entries) {
  return entries.slice().sort((a, b) => {
    return parseHistoryTimestamp(historyEntryTimestamp(b))
      - parseHistoryTimestamp(historyEntryTimestamp(a));
  });
}

function formatHistoryDate(value) {
  if (!value) return '';
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return '';
  try {
    return d.toLocaleString('ru-RU', {
      day: '2-digit', month: '2-digit', year: '2-digit',
      hour: '2-digit', minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function formatHistoryFare(fare) {
  if (fare == null || fare === '') return '';
  if (typeof fare === 'number' && Number.isFinite(fare)) return fmtRub(fare);
  const s = String(fare);
  // Already formatted (e.g. "350 ₽") — pass through; otherwise try to parse.
  if (/[₽a-zа-яё]/i.test(s)) return s;
  const num = Number(s.replace(/\s+/g, '').replace(',', '.'));
  return Number.isFinite(num) ? fmtRub(num) : s;
}

function historyVehicleText(vehicle) {
  const parts = [
    vehicle?.model,
    vehicle?.color,
    vehicle?.plate,
  ].filter(Boolean).map((v) => String(v).trim()).filter(Boolean);
  return parts.join(' · ');
}

// BD-RIDE-HISTORY-D-01 — completed driver rides carry the canonical receipt
// persisted by the earnings flow. History rows/cards READ this object and only
// format it; they never recompute fare / commission / tip / net.
function driverEntryReceipt(entry) {
  const r = entry && entry.receipt;
  return (r && typeof r === 'object' && !Array.isArray(r)) ? r : null;
}

// Single net source for a driver entry: the persisted receipt wins, then the
// legacy earnings block, then the raw fare. No arithmetic — only selection.
function driverEntryNetValue(entry) {
  const receipt = driverEntryReceipt(entry);
  if (receipt && receipt.net != null) return receipt.net;
  if (entry?.earnings && entry.earnings.net != null) return entry.earnings.net;
  return entry?.fare;
}

// BD-PROFILE-D-04 — canonical driver-facing payment-mode labels live here once
// so payout / history / detail surfaces share the exact same wording and cannot
// drift apart. Mirrors trip_receipt.js#paymentBadgeHtml and
// active_ride_driver_sheets.js. paymentMode is read straight from the stored
// receipt — no derivation.
const PAYMENT_MODE_LABELS = {
  cash: 'Оплата наличными',
  noncash: 'Безналичный расчёт',
};

function receiptPaymentModeLabel(mode) {
  return PAYMENT_MODE_LABELS[mode] || '';
}

// BD-PROFILE-D-03 — cash / noncash badge for payout receipt rows. Reuses the
// shared label constant so the payout list and the receipt cannot drift.
function receiptPaymentBadgeHtml(mode) {
  if (mode === 'cash') {
    return `<span class="pf2-po-trip-badge pf2-po-trip-badge--cash">${PAYMENT_MODE_LABELS.cash}</span>`;
  }
  if (mode === 'noncash') {
    return `<span class="pf2-po-trip-badge pf2-po-trip-badge--noncash">${PAYMENT_MODE_LABELS.noncash}</span>`;
  }
  return '';
}

function historyRoleBadgeHtml(role) {
  if (role === 'driver') {
    return `<span class="bd-badge profile-history__role profile-history__role--driver">Водитель</span>`;
  }
  return `<span class="bd-badge profile-history__role profile-history__role--passenger">Пассажир</span>`;
}

function passengerHistoryEntryHtml(entry, index) {
  const pickup  = escapeHtml(entry?.route?.pickupLabel  || '—');
  const dropoff = escapeHtml(entry?.route?.dropoffLabel || '—');
  const driver  = escapeHtml(entry?.driver?.name || 'Водитель');
  const vehicle = historyVehicleText(entry?.vehicle || {});
  const fare    = formatHistoryFare(entry?.fare);
  const rating  = (typeof entry?.rating === 'number' && entry.rating > 0)
    ? entry.rating : null;
  const when    = formatHistoryDate(historyEntryTimestamp(entry));
  return `
    <article class="bd-card-tight profile-history__card profile-history__card--clickable" role="button" tabindex="0" data-history-index="${index}" aria-haspopup="dialog">
      <div class="profile-history__head">
        ${historyRoleBadgeHtml('passenger')}
        ${when ? `<span class="profile-history__when profile-history__when--head">${escapeHtml(when)}</span>` : ''}
      </div>
      <p class="profile-history__route">
        <span class="profile-history__route-from">${pickup}</span>
        <span class="profile-history__route-arrow" aria-hidden="true">→</span>
        <span class="profile-history__route-to">${dropoff}</span>
      </p>
      <div class="profile-history__meta">
        <span class="profile-history__meta-label">Водитель</span>
        <span class="profile-history__meta-value">${driver}</span>
      </div>
      ${vehicle ? `
      <div class="profile-history__meta">
        <span class="profile-history__meta-label">Автомобиль</span>
        <span class="profile-history__meta-value">${escapeHtml(vehicle)}</span>
      </div>` : ''}
      ${(fare || rating !== null) ? `
      <div class="profile-history__footer">
        ${fare ? `<span class="profile-history__fare">${escapeHtml(fare)}</span>` : ''}
        ${rating !== null ? `<span class="profile-history__rating" aria-label="Оценка ${rating}">${SVG_STAR}${rating.toFixed(1)}</span>` : ''}
      </div>` : ''}
    </article>
  `;
}

function driverHistoryEntryHtml(entry, index) {
  const pickup    = escapeHtml(entry?.route?.pickupLabel  || '—');
  const dropoff   = escapeHtml(entry?.route?.dropoffLabel || '—');
  const passenger = escapeHtml(entry?.passenger?.name || 'Пассажир');
  const receipt   = driverEntryReceipt(entry);
  // BD-RIDE-HISTORY-D-01 — completed row reads the persisted receipt: route,
  // completedAt, payment mode, breakdown preview (fare / commission / tip) and
  // net all format stored values only. Falls back to the legacy fields for
  // older records without a receipt.
  const fare       = receipt ? formatHistoryFare(receipt.fare) : formatHistoryFare(entry?.fare);
  const commission = receipt ? formatHistoryFare(receipt.commission) : '';
  const tip        = receipt ? formatHistoryFare(receipt.tip) : '';
  const net        = formatHistoryFare(driverEntryNetValue(entry));
  const payLabel   = receipt ? receiptPaymentModeLabel(receipt.paymentMode) : '';
  const when       = formatHistoryDate(historyEntryTimestamp(entry));
  return `
    <article class="bd-card-tight profile-history__card profile-history__card--clickable" role="button" tabindex="0" data-history-index="${index}" aria-haspopup="dialog">
      <div class="profile-history__head">
        ${historyRoleBadgeHtml('driver')}
        ${payLabel ? `<span class="bd-badge profile-history__pay">${escapeHtml(payLabel)}</span>` : ''}
        ${when ? `<span class="profile-history__when profile-history__when--head">${escapeHtml(when)}</span>` : ''}
      </div>
      <p class="profile-history__route">
        <span class="profile-history__route-from">${pickup}</span>
        <span class="profile-history__route-arrow" aria-hidden="true">→</span>
        <span class="profile-history__route-to">${dropoff}</span>
      </p>
      <div class="profile-history__meta">
        <span class="profile-history__meta-label">Пассажир</span>
        <span class="profile-history__meta-value">${passenger}</span>
      </div>
      ${fare ? `
      <div class="profile-history__meta">
        <span class="profile-history__meta-label">Стоимость</span>
        <span class="profile-history__meta-value">${escapeHtml(fare)}</span>
      </div>` : ''}
      ${commission ? `
      <div class="profile-history__meta">
        <span class="profile-history__meta-label">Комиссия</span>
        <span class="profile-history__meta-value">${escapeHtml(commission)}</span>
      </div>` : ''}
      ${tip ? `
      <div class="profile-history__meta">
        <span class="profile-history__meta-label">Чаевые</span>
        <span class="profile-history__meta-value">+${escapeHtml(tip)}</span>
      </div>` : ''}
      ${net ? `
      <div class="profile-history__meta profile-history__meta--accent">
        <span class="profile-history__meta-label">Доход</span>
        <span class="profile-history__meta-value">${escapeHtml(net)}</span>
      </div>` : ''}
    </article>
  `;
}

function historyEntryHtml(entry, index) {
  return entry?.role === 'driver'
    ? driverHistoryEntryHtml(entry, index)
    : passengerHistoryEntryHtml(entry, index);
}

// BD-RIDE-HISTORY-03 — defensive per-entry render. A single broken entry
// inside the list must not poison the whole section: invalid roles are
// already filtered out upstream, this wrapper additionally swallows any
// throw from the inner HTML builders so the surviving entries still render.
function safeHistoryEntryHtml(entry, index) {
  try {
    const html = historyEntryHtml(entry, index);
    return typeof html === 'string' && html.trim() ? html : '';
  } catch {
    return '';
  }
}

function historyHeaderHtml(count) {
  return `
    <div class="profile-history__header">
      <p class="pfp-section-title profile-history__title">История поездок</p>
      ${count > 0 ? `<span class="bd-badge profile-history__count">${escapeHtml(String(count))}</span>` : ''}
    </div>`;
}

function historyEmptyBodyHtml() {
  return `
      <div class="bd-card profile-history__empty">
        <p class="profile-history__empty-title">Истории пока нет</p>
        <p class="profile-history__empty-text">Завершённые поездки появятся здесь после первой поездки.</p>
        <div class="profile-history__empty-actions">
          <button type="button" class="bd-btn primary profile-history__empty-btn" id="profile-history-empty-new">Создать поездку</button>
          <button type="button" class="bd-btn profile-history__empty-btn" id="profile-history-empty-feed">В ленту</button>
        </div>
      </div>`;
}

function historyErrorBodyHtml() {
  return `
      <div class="bd-card profile-history__error" role="alert">
        <p class="profile-history__error-title">Историю не удалось прочитать</p>
        <p class="profile-history__error-text">Можно очистить локальную историю и продолжить пользоваться приложением.</p>
        <div class="profile-history__error-actions">
          <button type="button" class="bd-btn danger profile-history__error-btn" id="profile-history-error-clear">Очистить локальную историю</button>
        </div>
      </div>`;
}

function historySectionHtml(snapshot = null) {
  if (snapshot && !['ready', 'empty'].includes(snapshot.state)) {
    lastHistoryEntries = [];
    if (snapshot.reason === 'malformed') return `<section class="profile-history" id="profile-history-section" tabindex="-1">
      ${historyHeaderHtml(0)}${historyErrorBodyHtml()}</section>`;
    const loading = snapshot.state === 'loading';
    const error = snapshot.state === 'error';
    return `<section class="profile-history" id="profile-history-section" tabindex="-1" aria-busy="${loading}">
      ${historyHeaderHtml(0)}<div class="bd-card profile-history__empty" role="status">
      <p class="profile-history__empty-title">${loading ? 'Загружаем историю' : error ? 'История временно недоступна' : 'История этого режима недоступна'}</p>
      <p class="profile-history__empty-text">${loading ? 'Проверяем сохранённые поездки.' : error ? 'Данные не удалось прочитать. Повторите загрузку.' : 'Откройте профиль в своём режиме, чтобы увидеть поездки.'}</p>
      ${error ? '<button type="button" class="bd-btn" id="pfp-history-retry">Повторить загрузку</button>' : ''}
      </div></section>`;
  }
  let status = 'empty';
  let rawEntries = [];
  // #784 CUT-6 — when the backend is on AND the server history has loaded, it is the source
  // (already role-scoped at hydrate). OFF (or before the fetch resolves), fall to the local
  // readRideHistoryStatus path below — byte-identical to the prior behaviour.
  if (snapshot) {
    status = 'ok';
    rawEntries = snapshot.entries;
  } else if (isBackendEnabled() && Array.isArray(serverHistoryEntries)) {
    status = 'ok';
    rawEntries = serverHistoryEntries;
  } else {
    try {
      const result = readRideHistoryStatus();
      status = result.status;
      rawEntries = Array.isArray(result.entries) ? result.entries : [];
    } catch {
      status = 'malformed';
      rawEntries = [];
    }
  }

  // Malformed storage: surface the friendly error card; do not attempt to
  // render any rows even if some entries happened to slip through.
  if (status === 'malformed') {
    lastHistoryEntries = [];
    return `<section class="profile-history" id="profile-history-section" tabindex="-1">
      ${historyHeaderHtml(0)}
      ${historyErrorBodyHtml()}
    </section>`;
  }

  const entries = rawEntries.filter(
    (e) => e && (e.role === 'passenger' || e.role === 'driver')
  );
  const sorted = sortHistoryEntriesDesc(entries);
  lastHistoryEntries = sorted;

  if (sorted.length === 0) {
    return `<section class="profile-history" id="profile-history-section" tabindex="-1">
      ${historyHeaderHtml(0)}
      ${snapshot ? `<div class="bd-card profile-history__empty"><p class="profile-history__empty-title">Истории пока нет</p><p class="profile-history__empty-text">Завершённые поездки появятся здесь.</p></div>` : historyEmptyBodyHtml()}
    </section>`;
  }

  // Latest entry as a single summary card. Index 0 maps into
  // lastHistoryEntries so the existing detail-receipt wiring keeps working.
  // If the newest entry is broken enough that safeHistoryEntryHtml swallows
  // it, hide the "Последняя поездка" block entirely instead of rendering an
  // empty title — the calendar below still surfaces every dated record.
  const latestCard = safeHistoryEntryHtml(sorted[0], 0);
  const latestBlock = latestCard
    ? `<p class="pfp-section-title profile-history__latest-title">Последняя поездка</p>
    <div class="profile-history__latest">${latestCard}</div>`
    : '';

  // Calendar is built from entries that resolve to a local date; records
  // without a parseable completedAt are silently skipped so they cannot
  // crash the profile, but they still live in lastHistoryEntries (so the
  // latest-card slot above can surface them when they happen to be newest
  // by savedAt).
  const state = ensureHistoryCalendarState();
  const byDate = groupRidesByDate(sorted);
  const calendarHtml = renderRideHistoryCalendar(state, byDate);
  const selectedHtml = renderSelectedDayRides(state, byDate, sorted);

  return `<section class="profile-history" id="profile-history-section" tabindex="-1">
    ${latestBlock}
    ${historyHeaderHtml(sorted.length)}
    ${calendarHtml}
    ${selectedHtml}
  </section>`;
}

// BD-RIDE-HISTORY-03 — Wire empty-state CTAs and the malformed-storage
// recovery action. The "Очистить локальную историю" button uses a two-step
// confirmation (mirrors the logout pattern) so a single misclick cannot wipe
// data; first press flips the label, second press calls clearRideHistory()
// and re-renders the section in place.
function replaceHistorySection(root) {
  const current = root.querySelector('#profile-history-section');
  if (!current) return false;
  const wrap = document.createElement('div');
  wrap.innerHTML = historySectionHtml(passengerModels.get(root)?.history);
  const next = wrap.firstElementChild;
  if (!next) return false;
  current.replaceWith(next);
  wireHistorySection(root);
  return true;
}

function wireHistorySection(root) {
  // BD-ROLE-05 — same effective-role routing as wireMyPostsSection so the
  // empty-history "Создать поездку" CTA respects the tab's smoke role.
  root.querySelector('#profile-history-empty-new')?.addEventListener('click', () => go(createIntentRoute(applySmokeRole(user.get()))));
  root.querySelector('#profile-history-empty-feed')?.addEventListener('click', () => go('/feed'));

  // BD-RIDE-HISTORY-04/08 — section-level delegation handles three concerns:
  // (1) clicking a history card opens its detail receipt; (2) calendar day
  // and month nav buttons mutate historyCalendarState and re-render in place;
  // (3) "Все поездки за день" expands the selected-day list. Cards are <article
  // role="button"> so the native Enter/Space contract is reproduced too.
  const section = root.querySelector('#profile-history-section');
  if (!section) return;

  const openCardDetail = (card) => {
    const index = Number(card.dataset.historyIndex);
    const entry = Number.isInteger(index) ? lastHistoryEntries[index] : null;
    if (entry) openHistoryDetail(root, entry);
  };

  section.addEventListener('click', (e) => {
    const dayBtn = e.target.closest('[data-cal-day]');
    if (dayBtn) {
      const state = ensureHistoryCalendarState();
      state.selectedKey = dayBtn.dataset.calDay;
      state.showAll = false;
      replaceHistorySection(root);
      return;
    }
    const actionBtn = e.target.closest('[data-cal-action]');
    if (actionBtn) {
      const action = actionBtn.dataset.calAction;
      const state = ensureHistoryCalendarState();
      if (action === 'prev-month' || action === 'next-month') {
        let y = state.year;
        let m = state.month + (action === 'next-month' ? 1 : -1);
        if (m < 0)  { m = 11; y -= 1; }
        if (m > 11) { m = 0;  y += 1; }
        state.year  = y;
        state.month = m;
        state.selectedKey = getLocalDateKey(new Date(y, m, 1));
        state.showAll = false;
        replaceHistorySection(root);
        return;
      }
      if (action === 'show-all') {
        state.showAll = true;
        replaceHistorySection(root);
        return;
      }
    }
    const card = e.target.closest('[data-history-index]');
    if (card) openCardDetail(card);
  });

  section.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
    const card = e.target.closest('[data-history-index]');
    if (!card) return;
    // Only intercept space when the focus is actually on a history card —
    // calendar day buttons handle their own activation natively.
    if (e.key !== 'Enter') e.preventDefault();
    openCardDetail(card);
  });

  // Passenger recovery re-reads its snapshot and checks mount/account ownership.
  const clearBtn = passengerModels.has(root) ? null : root.querySelector('#profile-history-error-clear');
  clearBtn?.addEventListener('click', () => {
    if (clearBtn.dataset.confirm === 'pending') {
      clearRideHistory();
      if (replaceHistorySection(root)) return;
      clearBtn.disabled = true;
      clearBtn.textContent = 'История очищена';
    } else {
      clearBtn.dataset.confirm = 'pending';
      clearBtn.textContent = 'Нажмите ещё раз для подтверждения';
    }
  });
}

// ── Ride history detail receipt (BD-RIDE-HISTORY-04) ──────────────────────────
// A read-only, role-aware receipt for a single saved ride, surfaced as a
// bottom-sheet overlay inside the Profile screen (no new route). Mock-only —
// it renders whatever the stored entry carries and silently omits any missing
// or malformed field, so a partial record can never break the profile.

function formatHistoryDistance(value) {
  if (value == null || value === '') return '';
  if (typeof value === 'number' && Number.isFinite(value)) return `${value} км`;
  return String(value);
}

function formatHistoryDuration(value) {
  if (value == null || value === '') return '';
  if (typeof value === 'number' && Number.isFinite(value)) return `${value} мин`;
  return String(value);
}

// Builds one label/value row, returning '' when the value is empty so the
// caller can simply join the list without sprinkling conditionals.
function detailRowHtml(label, value, accent = false) {
  const text = (value == null) ? '' : String(value).trim();
  if (!text) return '';
  const cls = accent
    ? 'profile-history-detail__row profile-history-detail__row--accent'
    : 'profile-history-detail__row';
  return `
      <div class="${cls}">
        <span class="profile-history-detail__row-label">${escapeHtml(label)}</span>
        <span class="profile-history-detail__row-value">${escapeHtml(text)}</span>
      </div>`;
}

function passengerDetailRowsHtml(entry) {
  const driver   = entry?.driver?.name || 'Водитель';
  const vehicle  = historyVehicleText(entry?.vehicle || {});
  const fare     = formatHistoryFare(entry?.fare);
  const rating   = (typeof entry?.rating === 'number' && entry.rating > 0)
    ? entry.rating.toFixed(1) : '';
  const comment  = (typeof entry?.comment === 'string') ? entry.comment.trim() : '';
  const distance = formatHistoryDistance(entry?.distance);
  const duration = formatHistoryDuration(entry?.duration);
  const when     = formatHistoryDate(historyEntryTimestamp(entry));
  return [
    detailRowHtml('Водитель', driver),
    detailRowHtml('Автомобиль', vehicle),
    detailRowHtml('Стоимость', fare, true),
    detailRowHtml('Оценка', rating),
    detailRowHtml('Расстояние', distance),
    detailRowHtml('Время в пути', duration),
    detailRowHtml('Завершено', when),
  ].join('') + (comment ? `
      <div class="profile-history-detail__comment">
        <span class="profile-history-detail__row-label">Комментарий</span>
        <p class="profile-history-detail__comment-text">${escapeHtml(comment)}</p>
      </div>` : '');
}

function driverDetailRowsHtml(entry) {
  const passenger  = entry?.passenger?.name || 'Пассажир';
  const receipt    = driverEntryReceipt(entry);
  // BD-RIDE-HISTORY-D-01 — the detail receipt reads the persisted receipt
  // object verbatim (fare / commission / tip / net / paymentMode); it never
  // recalculates. Legacy entries without a receipt keep the prior fields.
  const fare       = receipt ? formatHistoryFare(receipt.fare) : formatHistoryFare(entry?.fare);
  const commission = receipt ? formatHistoryFare(receipt.commission) : '';
  const tip        = receipt ? formatHistoryFare(receipt.tip) : '';
  const net        = formatHistoryFare(driverEntryNetValue(entry));
  const payLabel   = receipt ? receiptPaymentModeLabel(receipt.paymentMode) : '';
  const distance   = formatHistoryDistance(entry?.distance);
  const duration   = formatHistoryDuration(entry?.duration);
  const when       = formatHistoryDate(historyEntryTimestamp(entry));
  return [
    detailRowHtml('Пассажир', passenger),
    detailRowHtml('Способ оплаты', payLabel),
    detailRowHtml('Стоимость поездки', fare),
    detailRowHtml('Комиссия сервиса', commission),
    detailRowHtml('Чаевые', tip ? `+${tip}` : ''),
    detailRowHtml('Доход', net, true),
    detailRowHtml('Расстояние', distance),
    detailRowHtml('Время в пути', duration),
    detailRowHtml('Завершено', when),
  ].join('');
}

function historyDetailHtml(entry) {
  const isDriver = entry?.role === 'driver';
  const pickup   = escapeHtml(entry?.route?.pickupLabel  || '—');
  const dropoff  = escapeHtml(entry?.route?.dropoffLabel || '—');
  // #1115 — the passenger side never calls it «чек» (no cash receipt); the driver side is #1070.
  const title    = isDriver ? 'Чек водителя' : 'Детали поездки';
  const canReceipt = !isDriver && typeof entry?.tripId === 'string' && entry.tripId.trim() !== '';
  const rows     = isDriver ? driverDetailRowsHtml(entry) : passengerDetailRowsHtml(entry);
  // BD-RIDE-HISTORY-05 — only offer "Повторить маршрут" when the entry yields
  // a usable pickup+dropoff pair. buildRepeatRouteDraft() is the single source
  // of truth for "usable route", so a malformed/partial route hides the button
  // instead of dropping the user onto an empty composer.
  const canRepeat = !!buildRepeatRouteDraft(entry);
  return `
    <div class="profile-history-detail" id="profile-history-detail" role="dialog" aria-modal="true" aria-labelledby="profile-history-detail-title">
      <div class="profile-history-detail__backdrop" data-detail-action="close"></div>
      <div class="profile-history-detail__sheet" role="document">
        <span class="profile-history-detail__handle" aria-hidden="true"></span>
        <div class="profile-history-detail__header">
          <div class="profile-history-detail__heading">
            ${historyRoleBadgeHtml(isDriver ? 'driver' : 'passenger')}
            <p class="profile-history-detail__title" id="profile-history-detail-title">${title}</p>
          </div>
          <button type="button" class="profile-history-detail__close" data-detail-action="close" aria-label="Закрыть">✕</button>
        </div>
        <p class="profile-history-detail__route">
          <span class="profile-history-detail__route-from">${pickup}</span>
          <span class="profile-history-detail__route-arrow" aria-hidden="true">→</span>
          <span class="profile-history-detail__route-to">${dropoff}</span>
        </p>
        <div class="profile-history-detail__rows">${rows}
        </div>
        <div class="profile-history-detail__actions">
          ${canRepeat ? `<button type="button" class="bd-btn primary profile-history-detail__action" data-detail-action="repeat">Повторить маршрут</button>` : ''}
          ${canReceipt ? `<button type="button" class="bd-btn profile-history-detail__action" data-detail-action="receipt">Квитанция о поездке</button>` : ''}
          <button type="button" class="bd-btn profile-history-detail__action" data-detail-action="feed">В ленту</button>
          <button type="button" class="bd-btn profile-history-detail__action" data-detail-action="close">Назад к истории</button>
        </div>
        <p class="profile-history-detail__note">${canRepeat
          ? 'Прототип: повтор перенесёт только маршрут в создание новой заявки — без водителя, оплаты и оценки.'
          : 'Прототип: маршрут сохранён локально.'}</p>
      </div>
    </div>`;
}

let activeHistoryDetailEsc = null;
let activeHistoryDetailTrap = null;

function closeHistoryDetail(root) {
  if (activeHistoryDetailEsc) {
    document.removeEventListener('keydown', activeHistoryDetailEsc);
    activeHistoryDetailEsc = null;
  }
  if (activeHistoryDetailTrap) { activeHistoryDetailTrap(); activeHistoryDetailTrap = null; }
  root.querySelector('#profile-history-detail')?.remove();
}

function openHistoryDetail(root, entry) {
  closeHistoryDetail(root);
  let markup = '';
  try {
    markup = historyDetailHtml(entry);
  } catch {
    return;
  }
  const wrap = document.createElement('div');
  wrap.innerHTML = markup;
  const overlay = wrap.firstElementChild;
  if (!overlay) return;
  root.appendChild(overlay);

  overlay.addEventListener('click', (e) => {
    const trigger = e.target.closest('[data-detail-action]');
    if (!trigger) return;
    const action = trigger.dataset.detailAction;
    closeHistoryDetail(root);
    if (action === 'repeat') {
      // BD-RIDE-HISTORY-05 — write a sanitized, route-only one-time draft, then
      // open the composer. This is prefill only: no order is created here, and
      // the composer reads (and removes) the draft on /new. writeRepeatRoute-
      // Draft re-validates the entry, so an unusable route is a silent no-op
      // and /new simply opens empty.
      writeRepeatRouteDraft(entry);
      go('/new');
    } else if (action === 'receipt') go(`/receipt?tripId=${encodeURIComponent(entry.tripId)}&role=passenger`);
    else if (action === 'feed') go('/feed');
  });

  activeHistoryDetailEsc = (e) => {
    if (e.key === 'Escape') closeHistoryDetail(root);
  };
  document.addEventListener('keydown', activeHistoryDetailEsc);

  // #732 — focus trap + restore (the Escape handler above is kept). trapFocus captures the
  // triggering history row, focuses the close button, traps Tab, and restores focus on close.
  activeHistoryDetailTrap = trapFocus(overlay, { initialFocus: '.profile-history-detail__close' });
}

// ── Documents pane (BD-PROFILE-DOCS-01) ──────────────────────────────────────
// Documents are rendered from user.get().driverDocuments. taxiPermit and
// documentsReady are derived in state.js from the same source, so the
// Overview readiness checklist cannot drift from this tab.

const DOC_META = {
  driverLicense: { title: 'Водительское удостоверение',     sub: 'Личная запись',          iconColor: 'success' },
  taxiOsago:     { title: 'ОСАГО для такси',                sub: 'Запись автомобиля',        iconColor: 'info'    },
  taxiRegistry:  { title: 'Разрешение / реестр такси',      sub: 'Запись автомобиля',           iconColor: 'danger'  },
  waybill:       { title: 'Путевой лист',                   sub: 'Электронный, на смену', iconColor: 'warning' },
  medicalCheck:  { title: 'Медосмотр',                      sub: 'Локальная отметка',    iconColor: 'warning' },
};

function pluralDoc(n) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return 'документ';
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return 'документа';
  return 'документов';
}

// Local document flags are demonstration states, not verification evidence.
function docStatusBadgeHtml(status) {
  if (status === 'uploaded')        return `<span class="bd-badge success">${SVG_CHECK_SM} Добавлено · демо</span>`;
  if (status === 'review_required') return `<span class="bd-badge info">${SVG_CLOCK_SM} Проверка · демо</span>`;
  if (status === 'expired')         return `<span class="bd-badge danger">${SVG_WARN_TRI} Нужно обновить</span>`;
  if (status === 'missing')         return `<span class="bd-badge warning">${SVG_UPLOAD_SM} Нужно обновить</span>`;
  if (status === 'draft')           return `<span class="bd-badge">${SVG_CLOCK_SM} Черновик</span>`;
  return '';
}

function docMetaText(key, status) {
  if (status === 'uploaded') return 'Отметка на устройстве. Подлинность и срок не подтверждены.';
  if (status === 'review_required') return 'Демосостояние. Реальная проверка не запущена.';
  return '';
}

function docActionLabel(key, status) {
  if (status === 'uploaded') return null;
  if (key === 'taxiRegistry')                          return 'Обновить';
  if (key === 'waybill' || key === 'medicalCheck')     return 'Загрузить';
  if (key === 'taxiOsago')                             return 'Подробнее';
  return null;
}

function docPanelHtml(key, status) {
  if (key === 'taxiRegistry' && status !== 'uploaded') {
    return `
      <div class="pf2-doc-panel" id="pf2-doc-panel-taxiRegistry" data-doc-panel="taxiRegistry" hidden aria-labelledby="pf2-doc-panel-taxiRegistry-title">
        <div class="pf2-doc-panel__head">
          <p class="pf2-doc-panel__title" id="pf2-doc-panel-taxiRegistry-title">Обновить разрешение такси</p>
          <button type="button" class="pf2-doc-panel__close" data-doc-close="taxiRegistry" aria-label="Закрыть">✕</button>
        </div>
        <label class="pf2-doc-field">
          <span class="pf2-doc-field__label">Номер</span>
          <input type="text" class="pf2-doc-input" data-doc-input="taxiRegistry-number" autocomplete="off" inputmode="text">
        </label>
        <label class="pf2-doc-field">
          <span class="pf2-doc-field__label">Действует до</span>
          <input type="date" class="pf2-doc-input" data-doc-input="taxiRegistry-expiry">
        </label>
        <p class="pf2-doc-hint">Demo-режим: данные не отправляются на сервер.</p>
        <button type="button" class="bd-btn primary pf2-doc-panel-cta" data-doc-mark="taxiRegistry">Отметить обновлённым</button>
      </div>`;
  }
  if ((key === 'waybill' || key === 'medicalCheck') && status !== 'uploaded') {
    const title = key === 'waybill' ? 'Загрузить путевой лист' : 'Загрузить медосмотр';
    return `
      <div class="pf2-doc-panel" id="pf2-doc-panel-${escapeHtml(key)}" data-doc-panel="${escapeHtml(key)}" hidden aria-labelledby="pf2-doc-panel-${escapeHtml(key)}-title">
        <div class="pf2-doc-panel__head">
          <p class="pf2-doc-panel__title" id="pf2-doc-panel-${escapeHtml(key)}-title">${escapeHtml(title)}</p>
          <button type="button" class="pf2-doc-panel__close" data-doc-close="${escapeHtml(key)}" aria-label="Закрыть">✕</button>
        </div>
        <div class="pf2-doc-upload">
          <div class="pf2-doc-upload__icon" aria-hidden="true">${SVG_UPLOAD_SM}</div>
          <div class="pf2-doc-upload__text">
            <p class="pf2-doc-upload__title">Перетащите файл или нажмите кнопку</p>
            <p class="pf2-doc-upload__sub">Загрузка файлов появится в следующей версии</p>
          </div>
        </div>
        <button type="button" class="bd-btn primary pf2-doc-panel-cta" data-doc-mark="${escapeHtml(key)}">Отметить загруженным</button>
      </div>`;
  }
  if (key === 'taxiOsago' && status === 'review_required') {
    return `
      <div class="pf2-doc-panel pf2-doc-panel--review" id="pf2-doc-panel-taxiOsago" data-doc-panel="taxiOsago" hidden aria-labelledby="pf2-doc-panel-taxiOsago-title">
        <div class="pf2-doc-panel__head">
          <p class="pf2-doc-panel__title" id="pf2-doc-panel-taxiOsago-title">ОСАГО для такси — проверка</p>
          <button type="button" class="pf2-doc-panel__close" data-doc-close="taxiOsago" aria-label="Закрыть">✕</button>
        </div>
        <p class="pf2-doc-review">Это пример состояния проверки. Документ не отправлен оператору; автоматической проверки пока нет.</p>
      </div>`;
  }
  return '';
}

function docCardHtml(key, doc) {
  const meta   = DOC_META[key];
  const status = doc?.status || 'missing';
  const metaText = docMetaText(key, status);
  const action   = docActionLabel(key, status);
  const metaHtml   = metaText ? `<p class="pf2-doc-meta">${escapeHtml(metaText)}</p>` : '';
  const actionHtml = action
    ? `<button type="button" class="bd-btn primary pf2-doc-action" data-doc-action="${escapeHtml(key)}">${escapeHtml(action)}</button>`
    : '';
  return `
    <div class="pf2-doc-card" data-doc-key="${escapeHtml(key)}">
      <div class="pf2-doc-header">
        <div class="pf2-doc-icon pf2-doc-icon--${meta.iconColor}" aria-hidden="true">${SVG_DOC_LG}</div>
        <div class="pf2-doc-info">
          <p class="pf2-doc-title">${escapeHtml(meta.title)}</p>
          <p class="pf2-doc-sub">${escapeHtml(meta.sub)}</p>
        </div>
        <div class="pf2-doc-status">${docStatusBadgeHtml(status)}</div>
      </div>
      ${metaHtml}${actionHtml}
    </div>
    ${docPanelHtml(key, status)}`;
}

// BD-PROFILE-GARAGE-READY-K — small read-only garage→documents bridge.
// Renders ONE of three hint shapes per `getGarageReadinessState(u)`:
//   • active_vehicle  → «Документы активного авто» + model/plate
//   • no_active_vehicle → «Выберите активное авто» + helper copy
//   • empty_garage    → «Добавьте авто» + helper copy
// Strictly read-only: the rendered hint is a static `<section>` — no
// inputs, no click handlers, no uploads, no readiness scoring, no
// `data-garage-action` markers (the future documents implementation
// will own those when it lands).
function garageReadinessHintHtml(u) {
  const readiness = getGarageReadinessState(u);
  const titleByState = {
    active_vehicle: 'Документы активного авто',
    no_active_vehicle: 'Выберите активное авто',
    empty_garage: 'Добавьте авто',
  };
  const helperByState = {
    active_vehicle: 'Готовность документов будет привязана к этой машине.',
    no_active_vehicle: 'Документы и готовность не привязываются, пока активная машина не выбрана.',
    empty_garage: 'После добавления машины здесь появится связь с документами.',
  };
  const title = titleByState[readiness.state] || titleByState.empty_garage;
  const helper = helperByState[readiness.state] || helperByState.empty_garage;
  let vehicleLine = '';
  if (readiness.state === 'active_vehicle' && readiness.vehicle) {
    const model = escapeHtml(readiness.vehicle.model || '');
    const plate = escapeHtml(readiness.vehicle.plate || '');
    const colorParts = [];
    if (model) colorParts.push(`<span class="pf2-garage-ready__model">${model}</span>`);
    if (plate) colorParts.push(`<span class="pf2-garage-ready__plate">${plate}</span>`);
    if (colorParts.length > 0) {
      vehicleLine = `<p class="pf2-garage-ready__vehicle">${colorParts.join(' · ')}</p>`;
    }
  }
  return `
    <section class="pf2-card pf2-garage-ready" id="pf2-garage-ready"
      data-garage-ready-state="${readiness.state}"
      data-garage-ready-reason="${readiness.reason}">
      <h4 class="pf2-garage-ready__title">${title}</h4>
      ${vehicleLine}
      <p class="pf2-garage-ready__helper">${helper}</p>
    </section>`;
}

function docsPaneHtml(u) {
  const docs = u.driverDocuments || {};
  // Blocking docs prevent going online; review-only is soft / informational.
  // Splitting the two avoids saying "Без них вы не сможете выйти на линию"
  // when only review_required documents remain — which is actually allowed
  // by computeDocumentsReady.
  const blocking = documentsAttentionCount(docs);
  const review   = documentsReviewCount(docs);
  let alert = '';
  if (blocking > 0) {
    alert = `
    <div class="bd-alert warning pf2-doc-warn" role="alert">
      <span class="pf2-doc-warn-icon" aria-hidden="true">${SVG_WARN_TRI}</span>
      <div class="pf2-doc-warn-body">
        <p class="pf2-doc-warn-title">${blocking} ${pluralDoc(blocking)} требуют внимания</p>
        <p class="pf2-doc-warn-sub">Заполните локальные отметки для демонстрации. Серверный допуск проверяется отдельно.</p>
      </div>
    </div>`;
  } else if (review > 0) {
    alert = `
    <div class="bd-alert info pf2-doc-warn pf2-doc-warn--review" role="status">
      <span class="pf2-doc-warn-icon" aria-hidden="true">${SVG_CLOCK_SM}</span>
      <div class="pf2-doc-warn-body">
        <p class="pf2-doc-warn-title">${review} ${pluralDoc(review)} на проверке</p>
        <p class="pf2-doc-warn-sub">Локальное демосостояние не подтверждает допуск к заказам</p>
      </div>
    </div>`;
  }
  const cards = REQUIRED_DOCS
    .map((key) => docCardHtml(key, docs[key] || { status: 'missing' }))
    .join('');
  return `
    ${alert}
    ${garageReadinessHintHtml(u)}
    ${cards}
    <button type="button" class="pf2-doc-add-btn" id="pf2-doc-add">
      ${SVG_PLUS} Добавить документ
    </button>`;
}

// ── Taxi / IP pane (BD-PROFILE-02 + BD-PROFILE-TAXI-01) ──────────────────────

function taxiReadinessListHtml(reasons) {
  const rows = reasons.map((r) => {
    const cls = `pf2-ip-check-row pf2-ip-check-row--${r.severity}`;
    const label = `<span class="pf2-ip-check-label">${escapeHtml(r.label)}</span>`;
    const text  = `<span class="pf2-ip-check-text">${escapeHtml(r.text)}</span>`;
    const dot   = `<span class="pf2-ip-check-dot" aria-hidden="true"></span>`;
    if (r.action) {
      return `
      <button type="button" class="${cls} pf2-ip-check-row--action" data-readiness-action="${escapeHtml(r.action)}">
        ${dot}${label}${text}
        <span class="pf2-ip-check-chev" aria-hidden="true">${SVG_CHEVRON}</span>
      </button>`;
    }
    return `
      <div class="${cls}">
        ${dot}${label}${text}
      </div>`;
  }).join('');
  return `
    <div class="pf2-ip-checklist">
      <p class="pf2-ip-checklist-title">Локальные отметки</p>
      <div class="pf2-ip-checklist-rows">${rows}
      </div>
    </div>`;
}

function ipPaneHtml(u) {
  const reasons   = getTaxiReadinessReasons(u);
  const state     = getTaxiReadinessState(u);
  const title     = getTaxiStatusTitle(state);
  const sub       = getTaxiStatusSub(u, state);
  const isBlocked = state === 'blocked';
  const isOnline  = state === 'online';

  // Toggle is only visually ON when the driver is actually online (i.e. ready
  // checks pass AND driverOnline=true). In any other state we render unchecked
  // so the UI cannot show a stale green ON.
  const toggleChecked = isOnline ? ' checked' : '';
  // Mark blocked state via aria-disabled — input stays focusable so a click
  // can be intercepted and routed to the missing readiness requirement.
  const toggleDisabled = isBlocked ? ' aria-disabled="true"' : '';

  // This toggles only the existing local demo flag, never a server shift.
  const goLabel = isBlocked
    ? 'Недоступно: нужна готовность'
    : (isOnline ? 'Отключить демостатус' : 'Включить демостатус');
  const goDisabled = isBlocked ? ' disabled' : '';

  return `
    <div class="pf2-status-card pf2-ip-scard" data-state="${state}" id="pf2-ip-status-card">
      <div class="pf2-ip-scard-top">
        <div class="pf2-ip-scard-lbl-row">
          <span class="pf2-ip-scard-dot" aria-hidden="true"></span>
          <span class="pf2-ip-driver-lbl">ДЕМОНСТРАЦИОННЫЙ СТАТУС</span>
        </div>
        <label class="pf2-toggle pf2-ip-toggle" aria-label="Демонстрационный онлайн-статус">
          <input type="checkbox" id="pf2-ip-online-toggle"${toggleChecked}${toggleDisabled}>
          <span class="pf2-toggle__track"></span>
        </label>
      </div>
      <div class="pf2-ip-scard-body">
        <p class="pf2-ip-scard-title" id="pf2-ip-scard-title">${escapeHtml(title)}</p>
        <p class="pf2-ip-scard-sub" id="pf2-ip-scard-sub">${escapeHtml(sub)}</p>
      </div>
      ${taxiReadinessListHtml(reasons)}
      ${isBlocked ? `<button type="button" class="pf2-action-cta pf2-ip-action-cta" id="pf2-ip-goto-actions">Перейти к действиям</button>` : ''}
    </div>

    <div class="bd-card pf2-ip-shift-card">
      <p class="pf2-ip-shift-title">Рабочая смена</p>
      <button type="button" class="bd-btn primary pf2-ip-go-btn" id="pf2-ip-go-online"${goDisabled}>
        ${SVG_CAR_FRONT} ${escapeHtml(goLabel)}
      </button>
      ${goDisabled ? `<p class="pf2-ip-go-reason" id="pf2-ip-go-reason">${escapeHtml(sub)}</p>` : ''}
      <div class="pf2-ip-shift-row">
        <button type="button" class="bd-btn pf2-ip-shift-sm" id="pf2-ip-open-shift" disabled>
          ${SVG_CLOCK_SM} Смена не подключена
        </button>
        <button type="button" class="bd-btn pf2-ip-shift-sm" id="pf2-ip-check-ready">
          ${SVG_CHECK_SM} Проверить отметки
        </button>
      </div>
      <div class="bd-alert warning pf2-ip-permit-warn" id="pf2-ip-permit-warn" role="status" hidden>
        <span class="pf2-ip-warn-icon" aria-hidden="true">${SVG_WARN_TRI}</span>
        <div class="pf2-ip-warn-text">
          <p class="pf2-ip-warn-title">Разрешение такси не добавлено</p>
          <p class="pf2-ip-warn-body">Это локальная отметка демопрофиля, она не подтверждает право выполнять заказы.</p>
        </div>
      </div>
    </div>

    <p class="pf2-ip-sect-title">Статус самозанятого</p>
    <div class="bd-card pf2-ip-se-card">
      <div class="pf2-ip-card-hd"><span class="bd-badge">Нет данных</span></div>
      <p class="pf2-ip-inn">Статус не подтверждён</p>
      <p class="pf2-ip-card-sub">Связь с «Мой налог» не подключена. ИНН, доход и налоговые начисления здесь не отображаются.</p>
    </div>
    <p class="pf2-ip-sect-title">Разрешение / реестр такси</p>
    <div class="bd-card pf2-ip-permit-card">
      <div class="pf2-ip-card-hd"><span class="bd-badge">Нет серверной проверки</span></div>
      <p class="pf2-ip-card-sub">Локальная запись не подтверждает статус в реестре или срок действия.</p>
      <button type="button" class="bd-btn pf2-ip-permit-btn">Проверка реестра · скоро</button>
    </div>

    <p class="pf2-ip-sect-title">Парк / агрегатор</p>
    <div class="bd-card pf2-ip-park-card">
      <button type="button" class="pf2-ip-park-row pf2-ip-park-row--sel" id="pf2-ip-park-indep">
        <span class="pf2-ip-park-icon" aria-hidden="true">${SVG_CAR_FRONT}</span>
        <span class="pf2-ip-park-info">
          <span class="pf2-ip-park-name">Самостоятельно</span>
          <span class="pf2-ip-park-sub">Демонстрация режима работы</span>
        </span>
        <span class="pf2-ip-park-end" aria-hidden="true">${SVG_CHECK_SM}</span>
      </button>
      <div class="pf2-ip-park-sep" aria-hidden="true"></div>
      <button type="button" class="pf2-ip-park-row" id="pf2-ip-park-fleet">
        <span class="pf2-ip-park-icon" aria-hidden="true">${SVG_TAG_ICON}</span>
        <span class="pf2-ip-park-info">
          <span class="pf2-ip-park-name">Подключить парк</span>
          <span class="pf2-ip-park-sub">Подключение пока недоступно</span>
        </span>
        <span class="pf2-ip-park-end" aria-hidden="true">${SVG_CHEVRON}</span>
      </button>
    </div>`;
}

// ── Payouts pane (BD-PROFILE-02) ─────────────────────────────────────────────
// No payout provider is connected. Unknown balance is not a zero balance;
// unavailable transfers and reports must not simulate successful operations.

// BD-RIDE-HISTORY-D-01 — Driver payouts: completed-ride rows sourced from the
// canonical receipt store. Each row shows net straight from receipt.net (no
// recalculation) and deep-links to the trip receipt at /receipt?tripId=….
// listDriverReceipts also includes a canonical demo seed; label the source
// honestly until the data adapter carries per-row provenance.
function driverReceiptPayoutSectionHtml(onRetry) {
  let receipts = [];
  // BD-ERROR-01C-G — route a receipts load failure through the global overlay
  // instead of silently swallowing it. Defensive/dormant: mock listDriverReceipts()
  // does not reject today, so the catch is dormant; a future backend failure
  // surfaces server_error with a guarded retry. The [] fallback preserves the
  // pane's unavailable balance card (empty receipts → '').
  try {
    receipts = listDriverReceipts();
  } catch (err) {
    reportAppShellError('server_error', onRetry ? { onRetry } : {});
    receipts = [];
  }
  return driverReceiptListHtml(receipts, 'Локальные и демонстрационные чеки');
}

// The receipt rows of the payouts pane — shared by the backend-OFF list above
// and the backend-ON server list (fillReceipts; #1070). Empty → ''.
function driverReceiptListHtml(receipts, title) {
  if (!Array.isArray(receipts) || !receipts.length) return '';
  return `
    <div class="pf2-po-sect-hdr">
      <span class="pf2-po-sect-title">${escapeHtml(title)}</span>
    </div>
    <div class="pf2-po-trips" id="pf2-po-trips-block">
      ${receipts.map(driverReceiptRowHtml).join('')}
    </div>`;
}

function driverReceiptRowHtml(r) {
  const tripId  = String(r.tripId);
  const when    = formatHistoryDate(r.completedAt);
  const net     = formatHistoryFare(r.net);
  const badge   = receiptPaymentBadgeHtml(r.paymentMode);
  return `
      <button type="button" class="pf2-po-trip-row" data-receipt-trip="${escapeHtml(tripId)}">
        <span class="pf2-po-trip-icon" aria-hidden="true">${SVG_DOC_LG}</span>
        <span class="pf2-po-trip-info">
          <span class="pf2-po-trip-name">Чек поездки № ${escapeHtml(shortRideNumber(tripId))}</span>
          <span class="pf2-po-trip-meta">
            ${when ? `<span class="pf2-po-trip-sub">${escapeHtml(when)}</span>` : ''}
            ${badge}
          </span>
        </span>
        <span class="pf2-po-trip-right">
          <span class="pf2-po-trip-net">${escapeHtml(net)}</span>
          <span class="pf2-po-trip-chevron" aria-hidden="true">${SVG_CHEVRON}</span>
        </span>
      </button>`;
}

// BD-PROFILE-D-03 — Empty payouts state (state H). Reachable through the
// render-gate preview URL /profile?role=driver&pane=payouts&state=empty. Calm,
// honest copy with a single forward action; no balance, no receipts, no
// history. Demo-only — it does not clear any persisted receipt store.
function payoutsEmptyPaneHtml() {
  return `
    <div class="pf2-po-balance-card pf2-po-balance-card--empty">
      <p class="pf2-po-balance-lbl">Доступно к выводу</p>
      <p class="pf2-po-balance-amount">—</p>
      <p class="pf2-po-balance-empty-note">Сервис выплат не подключён</p>
    </div>
    <div class="pf2-po-empty">
      <span class="pf2-po-empty-icon" aria-hidden="true">${SVG_RUBLE_COIN}</span>
      <p class="pf2-po-empty-title">Выплат пока нет</p>
      <p class="pf2-po-empty-text">Здесь будут выплаты после подключения сервиса. Локальные чеки не подтверждают зачисление денег.</p>
      <button type="button" class="bd-btn primary pf2-po-empty-cta" id="pf2-po-empty-cta">Найти заказы</button>
    </div>`;
}

function payoutsPaneHtml(previewEmpty = false) {
  if (previewEmpty) return payoutsEmptyPaneHtml();
  return `
    <div class="pf2-po-balance-card">
      <p class="pf2-po-balance-lbl">Доступно к выводу</p>
      <p class="pf2-po-balance-amount">—</p>
      <p class="pf2-po-balance-empty-note">Сервис выплат не подключён. Баланс пока неизвестен.</p>
      <div class="pf2-po-balance-btns">
        <button type="button" class="pf2-po-balance-btn pf2-po-balance-btn--dark" id="pf2-po-withdraw-btn" disabled>Вывод недоступен</button>
        <button type="button" class="pf2-po-balance-btn pf2-po-balance-btn--sec" id="pf2-po-history-btn">История</button>
      </div>
    </div>
    <p class="pf2-context-note">${isBackendEnabled()
      ? 'Здесь чеки завершённых поездок. Они не являются балансом или подтверждением выплаты.'
      : 'Здесь локальные чеки и демопримеры. Они не являются балансом или подтверждением выплаты.'}</p>
    <div id="pf2-po-trips-mount"></div>
    <div class="pf2-po-sect-hdr"><span class="pf2-po-sect-title">Способы вывода</span></div>
    <div class="pf2-po-methods" id="pf2-po-methods-block">
      <p class="pf2-context-note">Привязка банковской карты пока недоступна.</p>
      <button type="button" class="pf2-po-method-row" id="pf2-po-add-card-btn" disabled>
        <span class="pf2-po-method-icon" aria-hidden="true">${SVG_CREDIT_CARD_PO}</span>
        <span class="pf2-po-method-name">Добавить карту · скоро</span>
      </button>
    </div>
    <div class="pf2-po-sect-hdr"><span class="pf2-po-sect-title">История выплат</span></div>
    <div class="pf2-po-history" id="pf2-po-history-block" tabindex="-1">
      <div class="pf2-po-hist-empty">
        <p class="pf2-po-hist-empty-title">Данные о выплатах недоступны</p>
        <p class="pf2-po-hist-empty-sub">Подтверждённые операции появятся после подключения сервиса.</p>
      </div>
    </div>
    <div class="pf2-po-report">
      <p class="pf2-po-report-title">Отчёт о доходах</p>
      <p class="pf2-context-note">Выгрузка пока недоступна. Налоговые расчёты не выполняются.</p>
      <button type="button" class="bd-btn" id="pf2-po-report-btn" disabled>Отчёт · скоро</button>
    </div>`;
}

// BD-PROFILE-D-05A — Driver Garage section. Derives the garage view from
// the legacy vehicle fields already living on the user record
// (vehicleMake / vehicleModel / vehicleColor / vehiclePlate; state.js:50-54)
// without forcing a data migration. Driver-only — renderPassenger never
// calls this helper. When the profile has no vehicle yet, an empty state
// invites the driver to add one. `?garage=empty` is a render-gate preview
// affordance that forces the empty state without wiping persisted data,
// mirroring the existing `?state=empty` payouts preview.
//
// BD-PROFILE-D-05B — Driver Garage action semantics. Each action carries
// a stable `data-garage-action` (the action's name) and `data-garage-state`
// (the contract state the action is currently in). The contract states
// after 05C are:
//   • add-ready              — "Добавить авто". Future onboarding entry
//                              point; current click is local feedback only.
//   • edit-ready             — "Редактировать". Future per-vehicle edit
//                              entry point; current click is local
//                              feedback only.
//   • active-current        — "Активна сейчас". Status pill (non-button)
//                              for the vehicle whose `status === 'active'`
//                              in the derived collection. Disabled by
//                              construction — never a click target.
//   • make-active-local     — "Сделать активной". 05C — per non-active
//                              vehicle. Click is local feedback only;
//                              the active flag is derived mock state and
//                              is NOT persisted (no activeVehicleId).
//   • archive-confirm-local — "Архивировать". Two-step inline confirm
//                              with [Отмена] / [Подтвердить]; both steps
//                              stay DOM-only — no localStorage write, no
//                              activeVehicleId, no driverOnline change.
//
// BD-PROFILE-D-05C/05D/05E — Garage as a collection (05C) + active
// selection persistence (05D) + shared resolver (05E). The collection
// builder and resolver moved to `public/src/garage.js` so the driver-
// response snapshot (respond.js) and accept-handoff snapshot
// (ride_actions.js) can read the same active vehicle the profile
// renders, without depending on a UI module.
// `buildGarageVehicles` returns the `[{id, model, color, plate, status,
// source}]` list (status stamped via the resolver), and
// `resolveActiveGarageVehicleId` reads `profile.driverGarage.activeVehicleId`
// with a legacy/first/null fallback chain. Persistence remains scoped
// to the `driverGarage` namespace on the user record (05D); the
// resolver is strictly read-only — no driver-response snapshot
// mutation, no active-ride mutation, no ride lifecycle / history /
// receipt write. Both are imported from `../garage.js` at the top
// of this file.

function garageVehicleCardHtml(vehicle) {
  const { id, model, color, plate, status } = vehicle;
  const isActive = status === 'active';
  const metaParts = [color, plate].filter(Boolean);
  // 05J Codex P2 #3 (round 3) — `id` is persisted user data and may
  // contain HTML special characters (quote / angle bracket). Escape it
  // before interpolating into any attribute slot on the active card.
  // This mirrors the same fix on the archived card and prevents a
  // restored entry with a hostile id from breaking the markup or the
  // confirm row's aria-controls/aria-labelledby wiring.
  const safeId = escapeHtml(id);
  const badge = isActive
    ? `<span class="bd-badge accent pf2-garage__badge" data-vehicle-status="active">Активное</span>`
    : `<span class="bd-badge pf2-garage__badge pf2-garage__badge--muted" data-vehicle-status="available">Доступно</span>`;
  const stateControl = isActive
    ? `<span class="pf2-garage__action pf2-garage__action--current" id="pf2-garage-active-${safeId}" data-garage-action="active" data-garage-state="active-current" data-vehicle-id="${safeId}" aria-disabled="true">Активна сейчас</span>`
    : `<button type="button" class="pf2-garage__action pf2-garage__action--make-active" id="pf2-garage-make-active-${safeId}" data-garage-action="make-active" data-garage-state="make-active-local" data-vehicle-id="${safeId}">Сделать активной</button>`;
  return `
      <article class="pf2-garage__car pf2-garage__car--${status}" data-vehicle="${safeId}" data-vehicle-status="${status}" data-vehicle-source="${vehicle.source}">
        <div class="pf2-garage__car-icon" aria-hidden="true">${SVG_CAR_FRONT}</div>
        <div class="pf2-garage__car-info">
          <p class="pf2-garage__car-model">${escapeHtml(model)}</p>
          ${metaParts.length ? `<p class="pf2-garage__car-meta">${escapeHtml(metaParts.join(' · '))}</p>` : ''}
        </div>
        ${badge}
        <div class="pf2-garage__actions">
          <button type="button" class="pf2-garage__action" id="pf2-garage-edit-${safeId}" data-garage-action="edit" data-garage-state="edit-ready" data-vehicle-id="${safeId}">Редактировать</button>
          ${stateControl}
          <button type="button" class="pf2-garage__action pf2-garage__action--muted" id="pf2-garage-archive-${safeId}" data-garage-action="archive" data-garage-state="archive-confirm-local" data-vehicle-id="${safeId}" aria-expanded="false" aria-controls="pf2-garage-confirm-${safeId}">Архивировать</button>
        </div>
        <div class="pf2-garage__confirm" id="pf2-garage-confirm-${safeId}" data-garage-confirm="archive" data-garage-confirm-state="idle" data-vehicle-id="${safeId}" role="group" aria-labelledby="pf2-garage-confirm-title-${safeId}" hidden>
          <p class="pf2-garage__confirm-title" id="pf2-garage-confirm-title-${safeId}">Архивировать авто?</p>
          <p class="pf2-garage__confirm-text">Авто останется в гараже, но не будет использоваться для заказов.</p>
          <div class="pf2-garage__confirm-actions">
            <button type="button" class="pf2-garage__confirm-cancel" id="pf2-garage-archive-cancel-${safeId}" data-garage-action="archive-cancel" data-vehicle-id="${safeId}">Отмена</button>
            <button type="button" class="pf2-garage__confirm-final" id="pf2-garage-archive-confirm-${safeId}" data-garage-action="archive-confirm" data-vehicle-id="${safeId}">Архивировать</button>
          </div>
        </div>
      </article>`;
}

// BD-PROFILE-D-05G — Add-vehicle sheet template. Rendered inside every
// garage section (empty and populated) so the Add CTA on either path
// opens the same draft surface. The sheet starts `hidden` and carries
// `data-garage-add-state="closed"`; opening flips both. The fields are
// pure DOM inputs — typing does NOT touch storage until the explicit
// save click. The submit-time write goes through `appendGarageVehicle`
// from state.js (single safe writer). Cancel resets the draft and hides
// the sheet without touching storage. The validation surface is a
// single error paragraph (`#pf2-garage-add-error`) that shifts its
// `data-garage-add-state` between `idle` / `invalid` so the smoke /
// design tools can pin the flow without scraping copy.
function garageAddSheetHtml() {
  return `
      <div class="pf2-garage-add-sheet" id="pf2-garage-add-sheet" role="dialog" aria-modal="true" aria-labelledby="pf2-garage-add-sheet-title" data-garage-add-state="closed" hidden>
        <div class="pf2-garage-add-sheet__backdrop" id="pf2-garage-add-backdrop" data-garage-add-action="close-backdrop"></div>
        <div class="pf2-garage-add-sheet__panel">
          <header class="pf2-garage-add-sheet__head">
            <h3 class="pf2-garage-add-sheet__title" id="pf2-garage-add-sheet-title">Добавить авто</h3>
            <button type="button" class="pf2-garage-add-sheet__close" id="pf2-garage-add-close" data-garage-add-action="close" aria-label="Закрыть">×</button>
          </header>
          <div class="pf2-garage-add-sheet__body">
            <label class="pf2-garage-add-sheet__field">
              <span class="pf2-garage-add-sheet__label">Модель *</span>
              <input type="text" class="pf2-garage-add-sheet__input" id="pf2-garage-add-model" maxlength="${VEHICLE_TEXT_MAX}" name="model" placeholder="Toyota Prius" autocomplete="off" required>
            </label>
            <label class="pf2-garage-add-sheet__field">
              <span class="pf2-garage-add-sheet__label">Цвет</span>
              <input type="text" class="pf2-garage-add-sheet__input" id="pf2-garage-add-color" maxlength="${VEHICLE_TEXT_MAX}" name="color" placeholder="белый" autocomplete="off">
            </label>
            <label class="pf2-garage-add-sheet__field">
              <span class="pf2-garage-add-sheet__label">Номер</span>
              <input type="text" class="pf2-garage-add-sheet__input" id="pf2-garage-add-plate" maxlength="16" name="plate" placeholder="А 123 ВС 77" autocomplete="off">
            </label>
            <label class="pf2-garage-add-sheet__active-toggle">
              <input type="checkbox" id="pf2-garage-add-make-active" data-garage-add-action="make-active-toggle">
              <span>Сделать активной</span>
            </label>
            <p class="pf2-garage-add-sheet__error" id="pf2-garage-add-error" data-garage-add-state="idle" hidden>Укажите модель, чтобы сохранить авто.</p>
          </div>
          <div class="pf2-garage-add-sheet__actions">
            <button type="button" class="pf2-garage-add-sheet__cancel" id="pf2-garage-add-cancel" data-garage-add-action="cancel" data-garage-action="add-cancel" data-garage-state="add-cancel-local">Отмена</button>
            <button type="button" class="pf2-garage-add-sheet__save bd-btn primary" id="pf2-garage-add-save" data-garage-add-action="save" data-garage-action="add-save" data-garage-state="add-save-local">Сохранить</button>
          </div>
        </div>
      </div>`;
}

// BD-PROFILE-D-05H — Edit-vehicle sheet template. Mirrors the 05G add
// sheet — same shell, same DOM-only invariants — but uses an `edit-`
// hook namespace so the smoke can pin add and edit independently. The
// sheet's `data-edit-vehicle-id` attribute is populated by the open
// handler with the id of the card being edited; on save the handler
// reads it back and hands it to `patchGarageVehicle`. There is no
// "Сделать активной" toggle: per 05H scope, edit never changes the
// active selection.
function garageEditSheetHtml() {
  return `
      <div class="pf2-garage-add-sheet pf2-garage-edit-sheet" id="pf2-garage-edit-sheet" role="dialog" aria-modal="true" aria-labelledby="pf2-garage-edit-sheet-title" data-garage-edit-state="closed" hidden>
        <div class="pf2-garage-add-sheet__backdrop" id="pf2-garage-edit-backdrop" data-garage-edit-action="close-backdrop"></div>
        <div class="pf2-garage-add-sheet__panel">
          <header class="pf2-garage-add-sheet__head">
            <h3 class="pf2-garage-add-sheet__title" id="pf2-garage-edit-sheet-title">Редактировать авто</h3>
            <button type="button" class="pf2-garage-add-sheet__close" id="pf2-garage-edit-close" data-garage-edit-action="close" aria-label="Закрыть">×</button>
          </header>
          <div class="pf2-garage-add-sheet__body">
            <label class="pf2-garage-add-sheet__field">
              <span class="pf2-garage-add-sheet__label">Модель *</span>
              <input type="text" class="pf2-garage-add-sheet__input" id="pf2-garage-edit-model" maxlength="${VEHICLE_TEXT_MAX}" name="edit-model" placeholder="Toyota Prius" autocomplete="off" required>
            </label>
            <label class="pf2-garage-add-sheet__field">
              <span class="pf2-garage-add-sheet__label">Цвет</span>
              <input type="text" class="pf2-garage-add-sheet__input" id="pf2-garage-edit-color" maxlength="${VEHICLE_TEXT_MAX}" name="edit-color" placeholder="белый" autocomplete="off">
            </label>
            <label class="pf2-garage-add-sheet__field">
              <span class="pf2-garage-add-sheet__label">Номер</span>
              <input type="text" class="pf2-garage-add-sheet__input" id="pf2-garage-edit-plate" maxlength="16" name="edit-plate" placeholder="А 123 ВС 77" autocomplete="off">
            </label>
            <p class="pf2-garage-add-sheet__error" id="pf2-garage-edit-error" data-garage-edit-state="idle" hidden>Укажите модель, чтобы сохранить авто.</p>
          </div>
          <div class="pf2-garage-add-sheet__actions">
            <button type="button" class="pf2-garage-add-sheet__cancel" id="pf2-garage-edit-cancel" data-garage-edit-action="cancel" data-garage-action="edit-cancel" data-garage-state="edit-cancel-local">Отмена</button>
            <button type="button" class="pf2-garage-add-sheet__save bd-btn primary" id="pf2-garage-edit-save" data-garage-edit-action="save" data-garage-action="edit-save" data-garage-state="edit-save-local">Сохранить</button>
          </div>
        </div>
      </div>`;
}

// BD-PROFILE-D-05J Codex P2 #3 — Escape a vehicle id for safe use
// inside an `#id` CSS selector. Production browsers expose `CSS.escape`
// (since ~2015); Node (the smoke runtime) does not, so the fallback
// regex covers the same special characters CSS.escape would. Used by
// the archived restore wiring because archived ids can carry
// whitespace / colons / brackets — `normalisePersistedVehicle` only
// trims them.
function escapeCssId(s) {
  const str = String(s);
  if (typeof globalThis.CSS !== 'undefined'
      && typeof globalThis.CSS.escape === 'function') {
    return globalThis.CSS.escape(str);
  }
  return str.replace(/[\s!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~]/g, '\\$&');
}

// BD-PROFILE-D-05J — Archived garage list. Renders one item per
// archived vehicle (after `normalisePersistedVehicle`); each item
// carries a "Вернуть" button that opens a per-item 2-step inline
// confirm (matching the 05I archive pattern). Hooks namespace:
//   - `#pf2-garage-archived-${id}` — item container
//   - `#pf2-garage-restore-${id}` — primary restore action button
//   - `#pf2-garage-restore-confirm-row-${id}` — inline confirm row
//   - `#pf2-garage-restore-cancel-${id}` / `#pf2-garage-restore-confirm-${id}` — confirm buttons
// `data-garage-restore-confirm-state` shifts between idle/open/
// restored-local. The section root carries `data-garage-archived-list-size`.
function garageArchivedItemHtml(vehicle) {
  const { id, model, color, plate } = vehicle;
  const metaParts = [color, plate].filter(Boolean);
  // 05J Codex P3 #2 — `id` is persisted user data and may contain HTML
  // special characters (quotes, angle brackets). Escape it before
  // interpolating into any attribute context so the markup stays
  // well-formed and CSS selectors continue to find the element via
  // querySelector + escapeCssId (kept as defence-in-depth).
  const safeId = escapeHtml(id);
  return `
        <article class="pf2-garage__archived-item" id="pf2-garage-archived-${safeId}" data-vehicle="${safeId}" data-vehicle-archived="true">
          <div class="pf2-garage__archived-info">
            <p class="pf2-garage__archived-model">${escapeHtml(model)}</p>
            ${metaParts.length ? `<p class="pf2-garage__archived-meta">${escapeHtml(metaParts.join(' · '))}</p>` : ''}
          </div>
          <button type="button" class="pf2-garage__archived-restore" id="pf2-garage-restore-${safeId}" data-garage-action="restore" data-garage-state="restore-ready" data-vehicle-id="${safeId}" aria-expanded="false" aria-controls="pf2-garage-restore-confirm-row-${safeId}">Вернуть</button>
          <div class="pf2-garage__confirm pf2-garage__restore-confirm" id="pf2-garage-restore-confirm-row-${safeId}" data-garage-restore-confirm="restore" data-garage-restore-confirm-state="idle" data-vehicle-id="${safeId}" role="group" aria-labelledby="pf2-garage-restore-title-${safeId}" hidden>
            <p class="pf2-garage__confirm-title" id="pf2-garage-restore-title-${safeId}">Вернуть авто?</p>
            <p class="pf2-garage__confirm-text">Авто снова появится в гараже, но не станет активным автоматически.</p>
            <div class="pf2-garage__confirm-actions">
              <button type="button" class="pf2-garage__confirm-cancel" id="pf2-garage-restore-cancel-${safeId}" data-garage-action="restore-cancel" data-vehicle-id="${safeId}">Отмена</button>
              <button type="button" class="pf2-garage__confirm-final" id="pf2-garage-restore-confirm-${safeId}" data-garage-action="restore-confirm" data-garage-state="restore-confirm-local" data-vehicle-id="${safeId}">Вернуть</button>
            </div>
          </div>
        </article>`;
}

function garageArchivedSectionHtml(archivedList) {
  if (!archivedList || archivedList.length === 0) return '';
  const items = archivedList.map(garageArchivedItemHtml).join('');
  return `
      <section class="pf2-garage__archived-section" id="pf2-garage-archived-section" data-garage-archived-list-size="${archivedList.length}">
        <h3 class="pf2-garage__archived-section-title">Архив</h3>${items}
      </section>`;
}

function garageSectionHtml(u, options = {}) {
  const vehicles = Array.isArray(options.vehicles)
    ? options.vehicles
    : buildGarageVehicles(u, options);

  // BD-PROFILE-D-05I — small archived-count hint. Archived entries stay
  // in storage (soft-delete) but are filtered out of the active list by
  // `buildGarageVehicles`; the hint surfaces the count so the driver
  // knows they still exist.
  // 05I Codex P2 — compute the archived count BEFORE the empty branch
  // so it can also surface when the user just archived their last
  // active vehicle and the active list is now empty.
  const archivedCount = countArchivedGarageVehicles(u);
  const archivedHintHtml = archivedCount > 0
    ? `<p class="pf2-garage__archived-hint" id="pf2-garage-archived-hint" data-garage-archived-count="${archivedCount}">В архиве: ${archivedCount}</p>`
    : '';
  // 05J — archived list rendered alongside the hint when storage holds
  // at least one renderable archived entry (`normalisePersistedVehicle`
  // drops modelless ones, so list length can be < archivedCount).
  const archivedList = listArchivedGarageVehicles(u);
  const archivedListHtml = garageArchivedSectionHtml(archivedList);

  if (vehicles.length === 0) {
    return `
      <section class="bd-card pf2-garage pf2-garage--empty" id="pf2-garage" aria-labelledby="pf2-garage-title" data-garage-collection-size="0" data-garage-archived-count="${archivedCount}">
        <header class="pf2-garage__head">
          <h2 class="pf2-garage__title" id="pf2-garage-title">Гараж</h2>
        </header>
        <div class="pf2-garage__empty-body">
          <span class="pf2-garage__empty-icon" aria-hidden="true">${SVG_CAR_FRONT}</span>
          <p class="pf2-garage__empty-title">Авто не добавлено</p>
          <p class="pf2-garage__empty-text">Добавьте автомобиль, чтобы принимать заказы.</p>
          <button type="button" class="bd-btn primary pf2-garage__cta" id="pf2-garage-add" data-garage-action="add" data-garage-state="add-ready">Добавить авто</button>
        </div>${archivedHintHtml}${archivedListHtml}${garageAddSheetHtml()}${garageEditSheetHtml()}
      </section>`;
  }

  const multiClass = vehicles.length > 1 ? ' pf2-garage--multi' : '';
  const cardsHtml = vehicles.map(garageVehicleCardHtml).join('');
  return `
    <section class="bd-card pf2-garage${multiClass}" id="pf2-garage" aria-labelledby="pf2-garage-title" data-garage-collection-size="${vehicles.length}" data-garage-archived-count="${archivedCount}">
      <header class="pf2-garage__head">
        <h2 class="pf2-garage__title" id="pf2-garage-title">Гараж</h2>
        <button type="button" class="pf2-garage__add-btn" id="pf2-garage-add" data-garage-action="add" data-garage-state="add-ready" aria-label="Добавить авто">+ Добавить</button>
      </header>${cardsHtml}${archivedHintHtml}${archivedListHtml}${garageAddSheetHtml()}${garageEditSheetHtml()}
    </section>`;
}

// BD-PROFILE-D-05B/05C/05D — Driver Garage action wiring.
// All handlers except `make-active` stay STRICTLY DOM-only:
//   • no localStorage writes (no user.set, no saveActiveRide, no setItem)
//   • no router navigation
//   • no driverOnline mutation
// `make-active` (05D) is the single persistence-touching handler in this
// slice: it patches `profile.driverGarage.activeVehicleId` via the user
// state API (scoped to the driverGarage namespace — no responses /
// active-ride / lifecycle / history / receipt write) and re-renders the
// garage section in place so the active badge moves to the selected
// vehicle and the previous active card becomes a non-active make-active
// candidate. "Активна сейчас" stays a non-button status pill (no handler
// attached). The archive flow remains a DOM-only 2-step inline confirm.
// The contract is locked by smoke-profile-driver-garage.mjs: every
// non-make-active handler is asserted byte-equal against the localStorage
// snapshot; the make-active handler is allowed to mutate ONLY the
// `driverGarage` field on the user record. The wiring iterates the
// vehicles list directly (not the DOM) so per-vehicle IDs stay
// deterministic under the smoke's stub.
function wireGarageActions(root, vehicles = []) {
  // Local-feedback flash for the add / edit entry points. The label
  // swap is purely transient and reverts in 1500ms — the underlying
  // button is never marked permanent-disabled because future CRUD
  // slices will repurpose the same hooks.
  const flash = (btn, text) => {
    if (!btn || btn.dataset.busy === '1') return;
    btn.dataset.busy = '1';
    const original = btn.textContent;
    btn.textContent = text;
    setTimeout(() => {
      btn.textContent = original;
      delete btn.dataset.busy;
    }, 1500);
  };

  // BD-PROFILE-D-05G — Header / empty-state add CTA now opens the
  // add-vehicle draft sheet. The sheet is rendered with `hidden`; the
  // open handler flips it visible and resets the draft fields + error
  // state so a previous unsaved draft (canceled or never submitted)
  // cannot survive a navigation round-trip.
  const addBtn = root.querySelector('#pf2-garage-add');
  const sheet  = root.querySelector('#pf2-garage-add-sheet');

  const resetDraft = () => {
    for (const sel of ['#pf2-garage-add-model', '#pf2-garage-add-color', '#pf2-garage-add-plate']) {
      const el = root.querySelector(sel);
      if (el) el.value = '';
    }
    const makeActiveEl = root.querySelector('#pf2-garage-add-make-active');
    if (makeActiveEl) makeActiveEl.checked = false;
    const errEl = root.querySelector('#pf2-garage-add-error');
    if (errEl) {
      errEl.hidden = true;
      errEl.textContent = GARAGE_MODEL_REQUIRED;
      errEl.dataset.garageAddState = 'idle';
    }
  };

  // BD-PROFILE-01 (F4) — dialog focus management for the add sheet, mirroring
  // openPermitPanel / the history-detail dialog: move focus into the panel on
  // open, restore it to the trigger on close, and close on Escape. View-only —
  // no storage write (the garage no-mutation contract is untouched).
  // #732 — shared overlay focus-trap (capture + initial-focus + Tab-trap + restore + Escape→close),
  // replacing the F4 bespoke focus management, which had no Tab-trap. Focus the trigger first so
  // the trap captures it and restores there on close (the old code captured the trigger explicitly).
  let releaseAddTrap = () => {};
  const openSheet = () => {
    if (!sheet) return;
    resetDraft();
    if (addBtn && typeof addBtn.focus === 'function') addBtn.focus();
    sheet.hidden = false;
    sheet.dataset.garageAddState = 'open';
    releaseAddTrap = trapFocus(sheet, { initialFocus: '#pf2-garage-add-model', onEscape: closeSheet });
  };
  const closeSheet = () => {
    if (!sheet) return;
    resetDraft();
    sheet.hidden = true;
    sheet.dataset.garageAddState = 'closed';
    releaseAddTrap();
    releaseAddTrap = () => {};
  };

  addBtn?.addEventListener('click', openSheet);

  // Cancel surfaces: explicit "Отмена" button, header "×" close button,
  // and backdrop click. All three reset the draft and hide the sheet —
  // none touches storage.
  for (const sel of ['#pf2-garage-add-cancel', '#pf2-garage-add-close', '#pf2-garage-add-backdrop']) {
    const el = root.querySelector(sel);
    el?.addEventListener('click', closeSheet);
  }

  // Save — single allowed write path for the add-vehicle draft. Validates
  // model is non-empty, calls appendGarageVehicle (which trims fields,
  // sets `source: 'persisted'`, generates a collision-free id, and
  // patches activeVehicleId iff makeActive is checked), then closes the
  // sheet and re-renders the garage section in place so the new card
  // appears immediately.
  const saveBtn = root.querySelector('#pf2-garage-add-save');
  saveBtn?.addEventListener('click', () => {
    const modelEl       = root.querySelector('#pf2-garage-add-model');
    const colorEl       = root.querySelector('#pf2-garage-add-color');
    const plateEl       = root.querySelector('#pf2-garage-add-plate');
    const makeActiveEl  = root.querySelector('#pf2-garage-add-make-active');
    const errEl         = root.querySelector('#pf2-garage-add-error');

    const draft = {
      model: modelEl?.value || '',
      color: colorEl?.value || '',
      plate: plateEl?.value || '',
    };
    // #1185 — «!!!», a second car with the same plate and an 80-character model are refused here,
    // with the reason in the sheet's single error line.
    const problem = garageDraftError(draft, buildGarageVehicles(user.get()));
    if (problem) {
      if (errEl) {
        errEl.textContent = problem;
        errEl.hidden = false;
        errEl.dataset.garageAddState = 'invalid';
      }
      return;
    }
    const trimmedModel = typeof draft.model === 'string' ? draft.model.trim() : '';
    if (!trimmedModel) {
      if (errEl) {
        errEl.hidden = false;
        errEl.dataset.garageAddState = 'invalid';
      }
      return;
    }
    const id = appendGarageVehicle(draft, {
      makeActive: makeActiveEl?.checked === true,
    });
    if (!id) {
      // state.js refused the write (defensive — already gated above).
      if (errEl) {
        errEl.hidden = false;
        errEl.dataset.garageAddState = 'invalid';
      }
      return;
    }
    closeSheet();
    refreshGarageSection(root);
  });

  // BD-PROFILE-D-05H — Edit-vehicle sheet wiring. The sheet shell is
  // always rendered inside the garage section (hidden by default); the
  // per-vehicle edit button (handled below in the per-vehicle loop)
  // calls `openEditSheet(vehicle)` which prefills the draft from the
  // selected card and stamps `data-edit-vehicle-id` so the save handler
  // knows which entry to patch. The handlers themselves stay STRICTLY
  // local: typing / cancel / × / backdrop never touch storage; only the
  // save click — and only after a non-empty trimmed model — invokes
  // `patchGarageVehicle` from state.js, then closes the sheet and
  // re-renders the garage section so the updated card appears
  // immediately. `activeVehicleId` is preserved by `patchGarageVehicle`
  // regardless of which vehicle was edited.
  const editSheet = root.querySelector('#pf2-garage-edit-sheet');
  const resetEditDraft = () => {
    for (const sel of ['#pf2-garage-edit-model', '#pf2-garage-edit-color', '#pf2-garage-edit-plate']) {
      const el = root.querySelector(sel);
      if (el) el.value = '';
    }
    const errEl = root.querySelector('#pf2-garage-edit-error');
    if (errEl) {
      errEl.hidden = true;
      errEl.textContent = GARAGE_MODEL_REQUIRED;
      errEl.dataset.garageEditState = 'idle';
    }
  };
  // BD-PROFILE-01 (F4) — dialog focus management for the edit sheet (see the
  // add sheet above): capture the invoking edit button, focus the first field on
  // open, restore focus on close, Escape closes. View-only — no storage write.
  // #732 — shared overlay focus-trap (see the add sheet). trapFocus captures the invoking edit
  // button (document.activeElement) on install and restores there on close; adds the Tab-trap.
  let releaseEditTrap = () => {};
  const openEditSheet = (vehicle) => {
    if (!editSheet || !vehicle || typeof vehicle.id !== 'string') return;
    resetEditDraft();
    const modelEl = root.querySelector('#pf2-garage-edit-model');
    if (modelEl) modelEl.value = (typeof vehicle.model === 'string') ? vehicle.model : '';
    const colorEl = root.querySelector('#pf2-garage-edit-color');
    if (colorEl) colorEl.value = (typeof vehicle.color === 'string') ? vehicle.color : '';
    const plateEl = root.querySelector('#pf2-garage-edit-plate');
    if (plateEl) plateEl.value = (typeof vehicle.plate === 'string') ? vehicle.plate : '';
    editSheet.dataset.editVehicleId = vehicle.id;
    editSheet.hidden = false;
    editSheet.dataset.garageEditState = 'open';
    releaseEditTrap = trapFocus(editSheet, { initialFocus: '#pf2-garage-edit-model', onEscape: closeEditSheet });
  };
  const closeEditSheet = () => {
    if (!editSheet) return;
    resetEditDraft();
    delete editSheet.dataset.editVehicleId;
    editSheet.hidden = true;
    editSheet.dataset.garageEditState = 'closed';
    releaseEditTrap();
    releaseEditTrap = () => {};
  };
  for (const sel of ['#pf2-garage-edit-cancel', '#pf2-garage-edit-close', '#pf2-garage-edit-backdrop']) {
    const el = root.querySelector(sel);
    el?.addEventListener('click', closeEditSheet);
  }
  const editSaveBtn = root.querySelector('#pf2-garage-edit-save');
  editSaveBtn?.addEventListener('click', () => {
    if (!editSheet) return;
    const vehicleId = editSheet.dataset.editVehicleId;
    const modelEl = root.querySelector('#pf2-garage-edit-model');
    const colorEl = root.querySelector('#pf2-garage-edit-color');
    const plateEl = root.querySelector('#pf2-garage-edit-plate');
    const errEl   = root.querySelector('#pf2-garage-edit-error');
    const draft = {
      model: modelEl?.value || '',
      color: colorEl?.value || '',
      plate: plateEl?.value || '',
    };
    // #1185 — same guards as the add sheet; the edited vehicle does not collide with itself.
    const problem = garageDraftError(draft, buildGarageVehicles(user.get()), { exceptId: vehicleId });
    if (problem) {
      if (errEl) {
        errEl.textContent = problem;
        errEl.hidden = false;
        errEl.dataset.garageEditState = 'invalid';
      }
      return;
    }
    const trimmedModel = typeof draft.model === 'string' ? draft.model.trim() : '';
    if (!trimmedModel) {
      if (errEl) {
        errEl.hidden = false;
        errEl.dataset.garageEditState = 'invalid';
      }
      return;
    }
    const id = patchGarageVehicle(vehicleId, draft);
    if (!id) {
      if (errEl) {
        errEl.hidden = false;
        errEl.dataset.garageEditState = 'invalid';
      }
      return;
    }
    closeEditSheet();
    refreshGarageSection(root);
  });

  for (const vehicle of vehicles) {
    const id = vehicle && vehicle.id;
    if (!id) continue;

    // BD-PROFILE-D-05H — Edit button opens the persisted-vehicle edit
    // sheet pre-filled from this card. Legacy-fallback cards
    // (source === 'legacy') keep the local-feedback flash because
    // editing them would write a fabricated entry into the persisted
    // collection — that's an explicit 05H out-of-scope ("do not
    // auto-migrate legacy vehicle fields into driverGarage.vehicles").
    // 05J Codex P2 #3 (round 3) — escape `id` for every selector below.
    // A restored entry can carry CSS-special characters in its id
    // (persisted user data; `normalisePersistedVehicle` only trims it).
    // Without escaping, the very first `querySelector` call would
    // throw `SyntaxError` and leave the entire active-card wiring
    // orphaned for that card.
    const eid = escapeCssId(id);
    const editBtn = root.querySelector(`#pf2-garage-edit-${eid}`);
    if (vehicle.source === 'legacy') {
      editBtn?.addEventListener('click', () => flash(editBtn, 'Доступно в следующем шаге'));
    } else {
      editBtn?.addEventListener('click', () => openEditSheet(vehicle));
    }

    // make-active-local — non-active card only. The active card renders
    // a span (no listener attached) so this querySelector returns null
    // for the active vehicle and the listener is skipped. 05D: clicking
    // persists the selection through user.set into the driverGarage
    // namespace, then re-renders the section in place so the badge moves
    // and the previously-active card becomes a make-active candidate.
    // 05J Codex P2 #1 (round 3) — call `markGarageVehicleActive` rather
    // than mutating `driverGarage` inline so the `restoredFromArchive`
    // marker is cleared on explicit activation. Without this, a
    // restored entry would never be eligible for the null-saved
    // fallback again, even after the user has explicitly picked it.
    if (vehicle.status !== 'active') {
      const makeActiveBtn = root.querySelector(`#pf2-garage-make-active-${eid}`);
      makeActiveBtn?.addEventListener('click', () => {
        markGarageVehicleActive(id);
        refreshGarageSection(root);
      });
    }

    const archiveBtn   = root.querySelector(`#pf2-garage-archive-${eid}`);
    const confirmRow   = root.querySelector(`#pf2-garage-confirm-${eid}`);
    const cancelBtn    = root.querySelector(`#pf2-garage-archive-cancel-${eid}`);
    const confirmFinal = root.querySelector(`#pf2-garage-archive-confirm-${eid}`);
    archiveBtn?.addEventListener('click', () => {
      if (!confirmRow) return;
      confirmRow.hidden = false;
      confirmRow.dataset.garageConfirmState = 'open';
      archiveBtn.setAttribute('aria-expanded', 'true');
    });
    cancelBtn?.addEventListener('click', () => {
      if (!confirmRow) return;
      confirmRow.hidden = true;
      confirmRow.dataset.garageConfirmState = 'idle';
      archiveBtn?.setAttribute('aria-expanded', 'false');
      if (confirmFinal) {
        confirmFinal.disabled = false;
        // BD-PROFILE-D-05I Codex P3 — restore the 05I primary action
        // label ("Архивировать"), not the pre-05I "Подтвердить", so
        // re-opening the confirm row after a cancel still reads as the
        // current archive copy. No re-render happens on cancel, so the
        // text must be reset to the canonical 05I label here.
        confirmFinal.textContent = 'Архивировать';
      }
    });
    confirmFinal?.addEventListener('click', () => {
      if (!confirmRow) return;
      // BD-PROFILE-D-05I — Real archive. `archiveGarageVehicle` flips
      // `archived: true` on the matched persisted entry (soft-delete),
      // and clears `driverGarage.activeVehicleId` when the archived id
      // was the active one. The render-time builder then drops the
      // entry from the active list, the badge moves off, and the
      // archived-count hint reflects the change. `refreshGarageSection`
      // rebuilds the section in place.
      confirmRow.dataset.garageConfirmState = 'archived-local';
      confirmFinal.disabled = true;
      confirmFinal.textContent = 'Архивировано';
      archiveGarageVehicle(id);
      refreshGarageSection(root);
    });
  }

  // BD-PROFILE-D-05J — Restore wiring. Iterates the archived list
  // (read straight from `user.get()` so the wire is decoupled from the
  // active-list iterator above) and attaches the same 2-step inline
  // confirm UX as archive: open → flip confirm row + aria-expanded;
  // cancel → reset row + button label; confirm → restoreGarageVehicle
  // + refreshGarageSection. Restore writes only the matched entry's
  // `archived` flag in `state.js`; activeVehicleId is preserved.
  // 05J Codex P2 #3 — archived ids can contain CSS-special characters
  // (spaces, colons, brackets, etc.) because `normalisePersistedVehicle`
  // only trims them; raw interpolation into `querySelector` would
  // throw `SyntaxError` on the first weird char and leave the restore
  // wiring orphaned. `escapeCssId` runs each id through `CSS.escape`
  // when available, falling back to a manual replace for the smoke's
  // Node environment.
  const archivedVehiclesForWire = listArchivedGarageVehicles(user.get());
  for (const archived of archivedVehiclesForWire) {
    const aid = archived && archived.id;
    if (!aid) continue;
    const eid = escapeCssId(aid);
    // 05J Codex P2 #2 (round 3) — capture the source raw-array index so
    // the restore call can target the exact slot the user just clicked.
    // Without this, two archived entries that share an id (and one was
    // dropped from the visible list because it had no model) would
    // both resolve to the same `archived-preferring strict` match in
    // `restoreGarageVehicle`, restoring the invisible slot and leaving
    // the visible card archived.
    const rawIdx = archived._rawIdx;

    const restoreBtn = root.querySelector(`#pf2-garage-restore-${eid}`);
    const restoreConfirmRow = root.querySelector(`#pf2-garage-restore-confirm-row-${eid}`);
    const restoreCancelBtn = root.querySelector(`#pf2-garage-restore-cancel-${eid}`);
    const restoreConfirmFinal = root.querySelector(`#pf2-garage-restore-confirm-${eid}`);

    restoreBtn?.addEventListener('click', () => {
      if (!restoreConfirmRow) return;
      restoreConfirmRow.hidden = false;
      restoreConfirmRow.dataset.garageRestoreConfirmState = 'open';
      restoreBtn.setAttribute('aria-expanded', 'true');
    });
    restoreCancelBtn?.addEventListener('click', () => {
      if (!restoreConfirmRow) return;
      restoreConfirmRow.hidden = true;
      restoreConfirmRow.dataset.garageRestoreConfirmState = 'idle';
      restoreBtn?.setAttribute('aria-expanded', 'false');
      if (restoreConfirmFinal) {
        restoreConfirmFinal.disabled = false;
        restoreConfirmFinal.textContent = 'Вернуть';
      }
    });
    restoreConfirmFinal?.addEventListener('click', () => {
      if (!restoreConfirmRow) return;
      // 05J — actual restore write. Flips the visible button copy + state
      // first so the smoke can pin the state attribute, then calls
      // `restoreGarageVehicle(aid, { rawIdx })` (which strips the archived
      // flag, stamps `restoredFromArchive: true`, and leaves
      // activeVehicleId verbatim) and refreshes the section.
      restoreConfirmRow.dataset.garageRestoreConfirmState = 'restored-local';
      restoreConfirmFinal.disabled = true;
      restoreConfirmFinal.textContent = 'Восстановлено';
      restoreGarageVehicle(aid, typeof rawIdx === 'number' ? { rawIdx } : undefined);
      refreshGarageSection(root);
    });
  }
}

// BD-PROFILE-D-05D — Re-render the garage section in place after a
// make-active selection. Rebuilds the vehicles list from the just-
// persisted user state (so the resolver picks up the new
// activeVehicleId) and swaps the section element; then re-wires the
// per-vehicle handlers so the new card layout is interactive. Other
// surfaces on the page are untouched. The DOM stub in the smoke
// no-ops `replaceWith`, so smoke-side verification re-renders the
// whole profile to confirm the persisted change.
//
// READY-K Codex P2-2 — after the in-place garage rebuild, refresh the
// Documents pane's read-only READY-K hint in place so add / make-active
// / archive / restore / edit handlers that already drive this path keep
// the active/no-active/empty copy current without a full profile
// re-render. The hint sits inside the Documents pane (rendered once at
// renderDriver time and toggled by tab clicks), so without this refresh
// it would keep the stale `u` snapshot.
function refreshGarageSection(root) {
  const oldSection = root.querySelector('#pf2-garage');
  if (!oldSection) return;
  const u = user.get();
  const force = getHashQuery().get('garage') || '';
  const vehicles = buildGarageVehicles(u, { force });
  const tmp = document.createElement('div');
  tmp.innerHTML = garageSectionHtml(u, { force, vehicles });
  const newSection = tmp.firstElementChild;
  if (!newSection) return;
  oldSection.replaceWith(newSection);
  wireGarageActions(root, vehicles);
  refreshGarageReadinessHint(root);
}

// READY-K Codex P2-2 — Refresh just the Documents pane's read-only
// READY-K hint in place. Reads the fresh `user.get()`, re-renders the
// READY-K `<section id="pf2-garage-ready">` markup, and swaps it for
// the previous one. Does NOT re-render the rest of the Documents pane
// (the document cards keep their own state), does NOT attach write
// handlers (the hint stays a static section), and does NOT mutate
// storage. When the READY-K hint is not in the current DOM (e.g.
// passenger profile, Documents pane never mounted), this is a no-op —
// the helper short-circuits on the missing anchor.
function refreshGarageReadinessHint(root) {
  if (!root) return;
  const oldHint = root.querySelector('#pf2-garage-ready');
  if (!oldHint) return;
  const u = user.get();
  const tmp = document.createElement('div');
  tmp.innerHTML = garageReadinessHintHtml(u);
  const newHint = tmp.firstElementChild;
  if (!newHint) return;
  oldHint.replaceWith(newHint);
}

function renderDriver(root, u, logout, ownsScreen, switchRole) {
  // Render-time guard: if persisted driverOnline=true but readiness is no
  // longer satisfied (e.g. docs expired between sessions), demote to offline
  // before producing any HTML so toggle / status card cannot flash green.
  if (u.driverOnline && !isDriverLineReady(u)) {
    user.set({ driverOnline: false });
    u = user.get();
  }
  const items = checklistItems(u);

  // BD-PROFILE-D-03 — payouts empty preview (state H). ?state=empty renders the
  // empty payouts pane without touching the persisted receipt store. Other
  // panes are unaffected by the flag.
  const payoutsEmpty = getHashQuery().get('state') === 'empty';

  // BD-PROFILE-D-05A — garage preview. ?garage=empty forces the empty-state
  // card without wiping the persisted vehicle so designers can see the
  // "Авто не добавлено" state on a populated profile.
  // BD-PROFILE-D-05C — ?garage=multi appends a single demo vehicle to the
  // derived collection so designers can preview the multi-card layout
  // without injecting demo data into real driver views.
  const garageForce = getHashQuery().get('garage') || '';
  const garageVehicles = buildGarageVehicles(u, { force: garageForce });

  // BD-ERROR-01C-G — the driver-receipts load is LAZY: it runs only when the
  // payouts pane is shown (see the tab handler below), not eagerly at mount.
  // This keeps an off-screen receipts failure from popping a global error while
  // the user is on another tab, and the deferral lets the load run after
  // window.BD.GlobalError is initialised (app.js runs start() before
  // initGlobalErrorOverlay()). fillReceipts injects ONLY into the persistent
  // #pf2-po-trips-mount (not a full pane swap), so the other payouts controls
  // keep their handlers; the receipt-row click is delegated on the mount so it
  // survives re-injection. «Повторить» (onReceiptsRetry) dismisses our own
  // server_error guarded by onlyIfState and re-fills. (Async retrying/dismiss is
  // deferred to BD-ERROR-02A.)
  const onReceiptsRetry = () => {
    dismissAppShellError({ onlyIfState: 'server_error' });
    fillReceipts();
  };
  // #1070 п.2 — with the backend ON the list is the server's receipts plus the
  // locally saved ones still on their way (mock_api.listDriverReceiptsResolved),
  // never the demo receipt. A late answer after a newer fill or a pane change is
  // dropped; a failure reports server_error with the same guarded retry.
  let receiptsFillRunId = 0;
  function fillReceipts() {
    const mount = root.querySelector('#pf2-po-trips-mount');
    if (!mount) return;
    if (!isBackendEnabled()) {
      mount.innerHTML = driverReceiptPayoutSectionHtml(onReceiptsRetry);
      return;
    }
    const runId = ++receiptsFillRunId;
    mount.innerHTML = '<p class="pf2-context-note" role="status">Загружаем чеки…</p>';
    listDriverReceiptsResolved().then((receipts) => {
      if (runId !== receiptsFillRunId || !mount.isConnected) return;
      mount.innerHTML = driverReceiptListHtml(receipts, 'Чеки поездок');
    }, () => {
      if (runId !== receiptsFillRunId || !mount.isConnected) return;
      mount.innerHTML = '';
      // Left the payouts tab meanwhile: no overlay over another tab; showing
      // payouts again re-runs the fill.
      if (!root.querySelector('#pf2-pane-payouts')?.classList.contains('pf2-pane--active')) return;
      reportAppShellError('server_error', { onRetry: onReceiptsRetry });
    });
  }

  root.innerHTML = `
    <div class="pf2-topbar">
      <h1 class="pf2-topbar__title">Профиль</h1>
      <button type="button" class="pf2-topbar__gear" id="pf2-gear" aria-label="Настройки">${SVG_GEAR}</button>
    </div>
    ${tabsHtml('overview')}
    <div class="bd-scroll">
      <div class="pf2-pane pf2-pane--active" id="pf2-pane-overview" role="tabpanel" aria-labelledby="pf2-tab-overview" tabindex="0">
        ${driverHeroHtml(u)}
        <div class="pf2-context-banner">
          ${SVG_INFO}
          <div><strong>Демонстрационный режим</strong><p>Профиль хранится на устройстве. Онлайн-статус и допуск к заказам не подтверждены сервером.</p></div>
        </div>
        <div class="pf2-dashboard-grid">
          <div class="pf2-dashboard-main">
            <section class="bd-card pf2-current-order" id="pf2-current-order" aria-label="Активный заказ" hidden></section>
            ${statusCardHtml(u)}
            ${driverCreateActionsHtml()}
            ${driverStatsHtml()}
            ${historySectionHtml()}
          </div>
          <div class="pf2-dashboard-side">
            ${garageSectionHtml(u, { force: garageForce, vehicles: garageVehicles })}
            ${readinessHtml(items)}
            ${taxiPermitPanelHtml(u)}
            ${myPostsSectionHtml()}
            ${quickActionsHtml()}
          </div>
        </div>
      </div>
      <div class="pf2-pane" id="pf2-pane-ip" role="tabpanel" aria-labelledby="pf2-tab-ip" tabindex="0">${ipPaneHtml(u)}</div>
      <div class="pf2-pane" id="pf2-pane-docs" role="tabpanel" aria-labelledby="pf2-tab-docs" tabindex="0">${docsPaneHtml(u)}</div>
      <div class="pf2-pane" id="pf2-pane-payouts" role="tabpanel" aria-labelledby="pf2-tab-payouts" tabindex="0">${payoutsPaneHtml(payoutsEmpty)}</div>
      <div class="pf2-pane" id="pf2-pane-security" role="tabpanel" aria-labelledby="pf2-tab-security" tabindex="0">${securityPaneHtml()}</div>
    </div>`;

  wireMyPostsSection(root);
  wireHistorySection(root);
  // BD-PROFILE-D-05A/C — garage card click handlers (mock UI feedback only).
  wireGarageActions(root, garageVehicles);

  // Tab switching
  const tabBtns = root.querySelectorAll('.pf2-tab');
  const panes   = root.querySelectorAll('.pf2-pane');
  // BD-PROFILE-01 (F5) — shared activation for click + roving keyboard nav.
  // Moves the active class, aria-selected, and the roving tabindex (active tab
  // 0, the rest -1), and swaps the visible tabpanel.
  function activateTab(tab) {
    // Start a newly shown pane at the top, but leave the scroll alone when the
    // already-active tab is re-activated (deep links / quick actions click it).
    const scroll = root.querySelector('.bd-scroll');
    if (scroll && !tab.classList.contains('pf2-tab--active')) scroll.scrollTop = 0;
    tabBtns.forEach((t) => {
      const on = t === tab;
      t.classList.toggle('pf2-tab--active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.setAttribute('tabindex', on ? '0' : '-1');
    });
    panes.forEach((p) => p.classList.remove('pf2-pane--active'));
    const pane = root.querySelector(`#pf2-pane-${tab.dataset.pane}`);
    if (pane) pane.classList.add('pf2-pane--active');
    // BD-ERROR-01C-G — load receipts only when the payouts pane is shown, and
    // defer past the synchronous mount/programmatic ?pane=payouts click so
    // window.BD.GlobalError already exists (app.js runs start() before
    // initGlobalErrorOverlay()). queueMicrotask runs after the current task's
    // overlay init, flash-free.
    if (tab.dataset.pane === 'payouts') queueMicrotask(fillReceipts);
  }
  tabBtns.forEach((tab) => {
    tab.addEventListener('click', () => activateTab(tab));
  });
  // WAI-ARIA roving keyboard nav: Arrow/Home/End move focus to a sibling tab
  // and activate it (automatic-activation tablist). The deep-link / programmatic
  // `.click()` path is unchanged — it still routes through activateTab.
  root.querySelector('.pf2-tabs-row')?.addEventListener('keydown', (e) => {
    const focusedTab = e.target.closest('.pf2-tab');
    if (!focusedTab) return;
    const tabs = Array.from(tabBtns);
    const i = tabs.indexOf(focusedTab);
    let next = -1;
    if (e.key === 'ArrowRight') next = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    else return;
    e.preventDefault();
    activateTab(tabs[next]);
    tabs[next].focus();
  });

  // BD-RIDE-HISTORY-D-01 / BD-PROFILE-D-03 — deep-link to a pane, e.g.
  // /profile?pane=payouts from the trip receipt's "К выплатам" action. The map
  // accepts both the internal pane ids (ip / docs / security) and the
  // human-readable render-gate aliases (taxi-ip / documents / safety) so the
  // documented manual URLs resolve to the same tab.
  const PANE_ALIASES = {
    overview: 'overview',
    ip: 'ip', 'taxi-ip': 'ip',
    docs: 'docs', documents: 'docs',
    payouts: 'payouts',
    security: 'security', safety: 'security',
  };
  // Own-property guard: a prototype key (e.g. ?pane=constructor) must resolve to
  // no pane, never to an inherited Object.prototype value that would be
  // interpolated into the selector below and could make querySelector throw.
  const paneParam = getHashQuery().get('pane');
  const resolvedPane = (paneParam && Object.hasOwn(PANE_ALIASES, paneParam))
    ? PANE_ALIASES[paneParam]
    : null;
  if (resolvedPane) {
    root.querySelector(`.pf2-tab[data-pane="${resolvedPane}"]`)?.click();
  }

  // Overview online toggle — syncs both status cards.
  // Guard: do not allow ON unless driver is line-ready.
  const toggleInput = root.querySelector('#pf2-online-toggle');
  toggleInput.addEventListener('change', () => {
    const on = toggleInput.checked;
    const current = user.get();
    if (on && !isDriverLineReady(current)) {
      toggleInput.checked = false;
      user.set({ driverOnline: false });
      syncDriverStatusDom(root, current, false);
      return;
    }
    user.set({ driverOnline: on });
    syncDriverStatusDom(root, current, on);
  });

  // Same router as the Taxi/IP CTA, so a waybill / medical / permit blocker is not
  // answered with an Overview checklist that has no such row. With nothing left to
  // fix the button keeps its old behaviour (show the readiness card).
  root.querySelector('#pf2-goto-actions').addEventListener('click', () => {
    const current = user.get();
    if (isDriverLineReady(current)) {
      root.querySelector('.pf2-readiness-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    routeToMissingRequirement(current);
  });

  // BD-ROLE-01 — Driver create/order CTAs. Nearby orders + going online live
  // on DriverMap; "Предложить поездку" opens the composer pre-set to a driver
  // offer.
  root.querySelector('#pf2-act-nearby')?.addEventListener('click', () => go('/driver-map'));
  root.querySelector('#pf2-act-offer')?.addEventListener('click', () => go('/new?type=driver_offer'));
  // BD-UX-ROLES-03 (#1140, owner's option A) — «Перейти в режим пассажира» is a real role switch,
  // the mirror of the passenger's «Продолжить как водитель», and lands on the FEED as a passenger
  // (not on /profile, not in the composer). Shown in both modes. Backend-ON: the server switch
  // (PUT active-role, then the session read; a refusal stays here with its text). Backend-OFF: the
  // local role — the same local effect a confirmed server switch has (clear the per-tab override,
  // set user.role). A per-tab override alone would not do: the feed and the tab bar read user.role.
  if (isBackendEnabled()) {
    wireServerRoleSwitch(root, root.querySelector('#pf2-act-passenger-mode'), root.querySelector('#pf2-passenger-mode-err'),
      'passenger', switchRole, ownsScreen, { landing: '/feed' });
  } else {
    root.querySelector('#pf2-act-passenger-mode')?.addEventListener('click', () => {
      clearSmokeRole();
      user.set({ role: 'passenger' });
      go('/feed');
    });
  }

  // ── Taxi permit: open inline panel ──────────────────────────────────────────
  const permitPanel  = root.querySelector('#pf2-permit-panel');
  const permitRow    = root.querySelector('#pf2-check-taxi-permit');
  const permitStatus = root.querySelector('#pf2-permit-status');

  function showPermitStatus(msg) {
    if (!permitStatus) return;
    permitStatus.textContent = msg;
    permitStatus.hidden = false;
  }

  function openPermitPanel() {
    if (!permitPanel) return;
    permitPanel.hidden = false;
    permitPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    root.querySelector('#pf2-permit-number')?.focus();
  }

  permitRow?.addEventListener('click', openPermitPanel);

  root.querySelector('#pf2-permit-close')?.addEventListener('click', () => {
    if (permitPanel) permitPanel.hidden = true;
  });

  function collectPermitDraft() {
    return {
      number:    root.querySelector('#pf2-permit-number')?.value.trim()  || '',
      region:    root.querySelector('#pf2-permit-region')?.value.trim()  || '',
      issuedAt:  root.querySelector('#pf2-permit-issued')?.value         || '',
      expiresAt: root.querySelector('#pf2-permit-expiry')?.value         || '',
    };
  }

  root.querySelector('#pf2-permit-save-draft')?.addEventListener('click', () => {
    user.set({ taxiPermitDraft: collectPermitDraft() });
    showPermitStatus('Черновик сохранён');
  });

  root.querySelector('#pf2-permit-mark-done')?.addEventListener('click', () => {
    user.set({ taxiPermitDraft: collectPermitDraft() });
    // taxiPermit and documentsReady are derived from this status — see state.js.
    setDocumentStatus('taxiRegistry', 'uploaded');
    refreshReadinessDom();
    refreshDocsPane();
    const cur = user.get();
    syncDriverStatusDom(root, cur, cur.driverOnline);
    showPermitStatus('Разрешение отмечено как добавленное (demo)');
    // Hide IP-pane permit warning if it was shown
    const warn = root.querySelector('#pf2-ip-permit-warn');
    if (warn) warn.hidden = true;
  });

  // Re-render the Documents pane while preserving its delegated click handler
  // (which lives on the pane element itself, not on inner cards).
  function refreshDocsPane() {
    const pane = root.querySelector('#pf2-pane-docs');
    if (!pane) return;
    pane.innerHTML = docsPaneHtml(user.get());
  }

  // Delegated click handler for all documents-pane interactions.
  // Buttons inside the pane carry data-doc-action / data-doc-close /
  // data-doc-mark — we route by attribute so refreshing the pane innerHTML
  // does not require re-binding listeners.
  const docsPane = root.querySelector('#pf2-pane-docs');
  docsPane?.addEventListener('click', (e) => {
    const openBtn = e.target.closest('[data-doc-action]');
    if (openBtn && docsPane.contains(openBtn)) {
      const key = openBtn.dataset.docAction;
      const panel = docsPane.querySelector(`[data-doc-panel="${key}"]`);
      if (panel) {
        const willOpen = panel.hidden;
        panel.hidden = !willOpen;
        if (willOpen) panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      return;
    }
    const closeBtn = e.target.closest('[data-doc-close]');
    if (closeBtn && docsPane.contains(closeBtn)) {
      const key = closeBtn.dataset.docClose;
      const panel = docsPane.querySelector(`[data-doc-panel="${key}"]`);
      if (panel) panel.hidden = true;
      return;
    }
    const markBtn = e.target.closest('[data-doc-mark]');
    if (markBtn && docsPane.contains(markBtn)) {
      const key = markBtn.dataset.docMark;
      setDocumentStatus(key, 'uploaded');
      refreshDocsPane();
      refreshReadinessDom();
      const cur = user.get();
      syncDriverStatusDom(root, cur, cur.driverOnline);
      const ipWarn = root.querySelector('#pf2-ip-permit-warn');
      if (ipWarn && cur.taxiPermit) ipWarn.hidden = true;
      return;
    }
    // BD-PROFILE-01 (F1) — «Добавить документ» is a UI-only stub (file upload is
    // deferred); give it transient feedback like its sibling stubs. Swap
    // innerHTML so the SVG_PLUS icon is restored after the flash.
    const addBtn = e.target.closest('#pf2-doc-add');
    if (addBtn && docsPane.contains(addBtn)) {
      if (addBtn.dataset.busy !== '1') {
        addBtn.dataset.busy = '1';
        const orig = addBtn.innerHTML;
        addBtn.textContent = 'Загрузка файлов появится в следующей версии';
        setTimeout(() => { addBtn.innerHTML = orig; delete addBtn.dataset.busy; }, 1500);
      }
      return;
    }
  });

  // Re-render readiness card + checklist row in place, without losing focus
  // on tab/panels. Keeps the inline permit panel open so the user can see
  // confirmation, but flips the row to "done" state.
  function refreshReadinessDom() {
    const current = user.get();
    const items   = checklistItems(current);
    const card    = root.querySelector('.pf2-readiness-card');
    if (!card) return;
    // Replace just the inner of the readiness card with fresh markup.
    const fresh = document.createElement('div');
    fresh.innerHTML = readinessHtml(items).trim();
    const newCard = fresh.firstElementChild;
    if (newCard) card.replaceWith(newCard);
    // Re-bind the (possibly recreated) taxi-permit row to the same handler.
    const newRow = root.querySelector('#pf2-check-taxi-permit');
    newRow?.addEventListener('click', openPermitPanel);
  }

  // Open the existing driver map after the local demo readiness check.
  root.querySelector('#pf2-active-shift-cta')?.addEventListener('click', () => {
    if (!isDriverLineReady(user.get())) return;
    go('/driver-map');
  });

  // BD-SETTINGS-01 — gear opens the new /settings screen (was: switch to the
  // security pane). Security stays reachable via its own pf2-tab[data-pane].
  root.querySelector('#pf2-gear')?.addEventListener('click', () => {
    go('/settings?role=driver');
  });

  root.querySelector('#pf2-edit').addEventListener('click', () => go('/onboarding'));
  root.querySelector('#pf2-edit-name')?.addEventListener('click', () => go('/onboarding?step=name'));

  // "Скоро здесь" stub for quick-action rows without a dedicated screen yet.
  function stubActionRow(btn, text) {
    if (!btn) return;
    const label = btn.querySelector('.pf2-action-row__label');
    if (!label || btn.dataset.busy === '1') return;
    btn.dataset.busy = '1';
    const orig = label.textContent;
    label.textContent = text;
    setTimeout(() => {
      label.textContent = orig;
      delete btn.dataset.busy;
    }, 1500);
  }

  // The car lives in Overview, not in the Taxi/IP pane.
  root.querySelector('#pf2-act-car')?.addEventListener('click', () => {
    root.querySelector('.pf2-tab[data-pane="overview"]')?.click();
    const garage = root.querySelector('#pf2-garage');
    garage?.scrollIntoView({ block: 'start' });
    root.querySelector('#pf2-garage-add')?.focus({ preventScroll: true });
  });

  // Quick action "Шаблоны договоров" → stub, no dedicated screen yet.
  const contractsBtn = root.querySelector('#pf2-act-contracts');
  contractsBtn?.addEventListener('click', () => stubActionRow(contractsBtn, 'Скоро здесь'));

  // BD-NOTIF-01 — driver «Уведомления» quick-action row opens the existing
  // /inbox hub. The row renders a chevron (a navigation affordance), so this
  // replaces the prior notificationsEnabled toggle stub with navigation,
  // mirroring the passenger bell (#pfp-notif-btn → /inbox). Reuse /inbox; do
  // not split a separate /notifications route.
  const notifBtn = root.querySelector('#pf2-act-notif');
  notifBtn?.addEventListener('click', () => go('/inbox'));

  // BD-ROLE-05 — per-tab role view switch (driver → passenger). Mirror of
  // #pfp-role-switch in the passenger view: sessionStorage-only via
  // setSmokeRole, never calls performLocalLogout / user.reset / user.set, and
  // does not touch vehicle / documents / payouts / history. go('/profile')
  // re-runs the profile factory which picks the new effectiveRole from
  // getSmokeRole() and renders the passenger view.
  //
  // BD-AUTH-POLICY-01C-2 — backend-ON switches the session role on the server instead.
  if (isBackendEnabled()) {
    wireServerRoleSwitch(root, root.querySelector('#pf2-act-role-switch'), root.querySelector('#pf2-role-switch-err'),
      'passenger', switchRole, ownsScreen);
  } else {
    root.querySelector('#pf2-act-role-switch')?.addEventListener('click', () => {
      setSmokeRole('passenger');
      go('/profile');
    });
  }

  const logoutBtn = root.querySelector('#pf2-act-logout');
  wireExplicitLogout(root, logoutBtn, logoutBtn.querySelector('.pf2-action-row__label'), logout, ownsScreen);

  // IP pane is re-rendered when state changes (see refreshIpPane), so every
  // interactive control inside #pf2-pane-ip is wired through delegation. This
  // keeps clicks working after the pane innerHTML is replaced.
  const ipPane = root.querySelector('#pf2-pane-ip');

  function scrollToChecklist() {
    ipPane?.querySelector('.pf2-ip-checklist')
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // Switch pane only when it is not already showing — re-clicking the active tab
  // would replay the pane reveal for nothing.
  function showPane(paneId) {
    const tab = root.querySelector(`.pf2-tab[data-pane="${paneId}"]`);
    if (tab && !tab.classList.contains('pf2-tab--active')) tab.click();
  }

  // Blocked-state CTA, shared by Overview and Taxi/IP: land on the requirement
  // that is actually unmet. Profile-data and license / OSAGO blockers go to the
  // profile edit action (opens /onboarding, the only writer of the fields
  // readiness reads); waybill / medical / permit go to the Taxi/IP checklist,
  // which carries their row actions. Focus moves to an existing control; nothing
  // is opened, saved or submitted from here.
  function routeToMissingRequirement(current) {
    if (firstMissingRequirement(current).target === 'checklist') {
      showPane('ip');
      scrollToChecklist();
      return;
    }
    showPane('overview');
    const editBtn = root.querySelector('#pf2-edit');
    editBtn?.scrollIntoView({ block: 'center' });
    editBtn?.focus({ preventScroll: true });
  }

  function maybeShowPermitWarn() {
    if (user.get().taxiPermit) return;
    const warn = ipPane?.querySelector('#pf2-ip-permit-warn');
    if (!warn) return;
    warn.hidden = false;
    warn.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // Open the Documents tab and target a specific doc panel (waybill / medical
  // / taxiRegistry). Used by readiness checklist row actions.
  function openDocAction(key) {
    root.querySelector('.pf2-tab[data-pane="docs"]')?.click();
    const docsPane = root.querySelector('#pf2-pane-docs');
    const panel = docsPane?.querySelector(`[data-doc-panel="${key}"]`);
    if (panel) {
      panel.hidden = false;
      panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  ipPane?.addEventListener('change', (e) => {
    const tog = e.target.closest('#pf2-ip-online-toggle');
    if (!tog) return;
    const current = user.get();
    const state = getTaxiReadinessState(current);
    if (state === 'blocked') {
      tog.checked = false;
      if (current.driverOnline) user.set({ driverOnline: false });
      routeToMissingRequirement(current);
      return;
    }
    const on = tog.checked;
    if (on && !isDriverLineReady(current)) {
      tog.checked = false;
      user.set({ driverOnline: false });
      syncDriverStatusDom(root, current, false);
      return;
    }
    user.set({ driverOnline: on });
    syncDriverStatusDom(root, current, on);
  });

  ipPane?.addEventListener('click', (e) => {
    // Blocked-state toggle: keep the same missing-requirement route as the CTA.
    const togLabel = e.target.closest('.pf2-ip-toggle');
    if (togLabel && getTaxiReadinessState(user.get()) === 'blocked') {
      e.preventDefault();
      routeToMissingRequirement(user.get());
      return;
    }

    if (e.target.closest('#pf2-ip-goto-actions')) {
      routeToMissingRequirement(user.get());
      return;
    }

    const readinessBtn = e.target.closest('[data-readiness-action]');
    if (readinessBtn) {
      const action = readinessBtn.dataset.readinessAction;
      if (action === 'waybill') {
        user.set({ waybillOpen: true });
        setDocumentStatus('waybill', 'uploaded');
        syncDriverStatusDom(root, user.get(), user.get().driverOnline);
        refreshReadinessDom();
        refreshDocsPane();
      } else if (action === 'medical') {
        user.set({ medicalCheckPassed: true });
        setDocumentStatus('medicalCheck', 'uploaded');
        syncDriverStatusDom(root, user.get(), user.get().driverOnline);
        refreshReadinessDom();
        refreshDocsPane();
      } else if (action === 'permit') {
        openDocAction('taxiRegistry');
      }
      return;
    }

    // "Выйти на линию" — blocked button stays disabled, otherwise toggles online.
    const goBtn = e.target.closest('#pf2-ip-go-online');
    if (goBtn) {
      if (goBtn.disabled) return;
      const current = user.get();
      const nextOnline = !current.driverOnline;
      if (nextOnline && !isDriverLineReady(current)) {
        scrollToChecklist();
        return;
      }
      user.set({ driverOnline: nextOnline });
      syncDriverStatusDom(root, current, nextOnline);
      maybeShowPermitWarn();
      return;
    }

    const checkReadyBtn = e.target.closest('#pf2-ip-check-ready');
    if (e.target.closest('#pf2-ip-open-shift') || checkReadyBtn) {
      maybeShowPermitWarn();
      // #1185 — with the permit already marked the warning stays hidden, and «Проверить отметки»
      // used to do nothing at all. Same transient label as its sibling stubs.
      if (checkReadyBtn && user.get().taxiPermit && checkReadyBtn.dataset.busy !== '1') {
        checkReadyBtn.dataset.busy = '1';
        const orig = checkReadyBtn.innerHTML;
        checkReadyBtn.textContent = 'Разрешение отмечено';
        setTimeout(() => { checkReadyBtn.innerHTML = orig; delete checkReadyBtn.dataset.busy; }, 1500);
      }
      return;
    }

    // BD-PROFILE-01 (F6) — «Продлить разрешение» is a UI-only stub: give it the
    // same transient "Скоро здесь" feedback its siblings use (no nav/mutation).
    const permitBtn = e.target.closest('.pf2-ip-permit-btn');
    if (permitBtn) {
      if (permitBtn.dataset.busy !== '1') {
        permitBtn.dataset.busy = '1';
        const orig = permitBtn.textContent;
        permitBtn.textContent = 'Скоро здесь';
        setTimeout(() => { permitBtn.textContent = orig; delete permitBtn.dataset.busy; }, 1500);
      }
      return;
    }

    // BD-PROFILE-01 (F7) — «Подключить парк» chevron row is a dead nav affordance
    // (no /fleet route exists today); flash the row label instead of dead-ending.
    const fleetRow = e.target.closest('#pf2-ip-park-fleet');
    if (fleetRow) {
      const nameEl = fleetRow.querySelector('.pf2-ip-park-name');
      if (nameEl && nameEl.dataset.busy !== '1') {
        nameEl.dataset.busy = '1';
        const orig = nameEl.textContent;
        nameEl.textContent = 'Скоро здесь';
        setTimeout(() => { nameEl.textContent = orig; delete nameEl.dataset.busy; }, 1500);
      }
      return;
    }
  });

  // ── Payouts tab interactions ──────────────────────────────────────────────

  root.querySelector('#pf2-po-history-btn')?.addEventListener('click', () => {
    root.querySelector('#pf2-po-history-block')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  // BD-RIDE-HISTORY-D-01 — a completed-ride payout row opens its trip receipt.
  // BD-ERROR-01C-G — delegated on the persistent #pf2-po-trips-mount (not the
  // re-injected #pf2-po-trips-block) so the handler survives a lazy fill / retry.
  root.querySelector('#pf2-po-trips-mount')?.addEventListener('click', (e) => {
    const row = e.target.closest('[data-receipt-trip]');
    if (!row) return;
    const tripId = row.dataset.receiptTrip;
    if (tripId) go(`/receipt?tripId=${encodeURIComponent(tripId)}`);
  });

  // BD-PROFILE-01 (F11) — saved payout-method rows carry a chevron but had no
  // handler (they have no id; only the add-card row does). Delegate on the
  // methods block so every saved row flashes "Скоро здесь" like its siblings;
  // skip the add-card row, which is a disabled placeholder.
  root.querySelector('#pf2-po-methods-block')?.addEventListener('click', (e) => {
    const row = e.target.closest('.pf2-po-method-row');
    if (!row || row.id === 'pf2-po-add-card-btn') return;
    const nameEl = row.querySelector('.pf2-po-method-name');
    if (!nameEl || nameEl.dataset.busy === '1') return;
    nameEl.dataset.busy = '1';
    const orig = nameEl.textContent;
    nameEl.textContent = 'Скоро здесь';
    setTimeout(() => { nameEl.textContent = orig; delete nameEl.dataset.busy; }, 1500);
  });

  // BD-PROFILE-D-03 — empty payouts CTA (state H) routes the driver to nearby
  // orders so the empty state has a single forward action.
  root.querySelector('#pf2-po-empty-cta')?.addEventListener('click', () => go('/driver-map'));

  // Informational help only; no SOS delivery is implied by a no-op button.
  root.querySelector('#pf2-safety-sos')?.addEventListener('click', () => {
    root.querySelector('#pf2-safety-help')?.focus();
  });
}

// ── Main factory ──────────────────────────────────────────────────────────────

export default function profile(renderContext, { logout = performLocalLogout, switchRole = null, syncRole = null } = {}) {
  // A sheet left by a previous mount (its root is gone) releases its focus trap.
  closeEnrollmentSheet();
  const root = document.createElement('section');
  root.className = 'screen screen--profile';
  const ownsScreen = () => renderContext ? renderContext.isCurrent() : true;
  const u = user.get();

  // ?role= selects a view without changing the persisted role. Passenger data
  // no longer accepts synthetic ?state= overlays; driver previews stay intact.
  const q = getHashQuery();
  const roleParam = q.get('role');
  const stateParam = q.get('state');

  // BD-SMOKE-ROLE-01 — the per-tab role override picks which profile *view*
  // renders, so a passenger tab and a driver tab show their own role even
  // though the profile DATA (name, vehicle, docs) is the shared user. The
  // explicit ?role= preview param still wins over the override.
  const effectiveRole = getSmokeRole() || u.role;

  let view;
  if (renderContext?.guestReadOnly === true) view = 'guest';
  else if (roleParam === 'driver') view = 'driver';
  else if (roleParam === 'passenger') view = 'passenger';
  else if (!u.onboarded || effectiveRole === 'guest') view = 'guest';
  else if (effectiveRole === 'driver') view = 'driver';
  else view = 'passenger';

  // #784 CUT-6 — reset the server-history cache BEFORE the synchronous render so this mount's first
  // paint always takes the null→local branch (true render-then-hydrate). This is also the cross-user
  // privacy boundary: the prior user's/role's server history can never flash on a re-mount (post-logout
  // included) — the cache is read only in this render path, now nulled before any paint. The fetch
  // below re-populates it for the current viewer.
  serverHistoryEntries = null;

  if (view === 'guest') {
    renderGuest(root);
  } else if (view === 'driver') {
    root.classList.add('pf2-dashboard');
    // BD-PROFILE-D-03 — loading / skeleton preview (state J). ?state=loading
    // renders the non-interactive driver skeleton; any other value falls
    // through to the live dashboard (where ?state=empty drives the payouts
    // empty state).
    if (stateParam === 'loading') renderDriverSkeleton(root);
    else renderDriver(root, u, logout, ownsScreen, switchRole);
  } else {
    const model = readPassengerProfile();
    // Router generation + account identity fence late completions, including
    // reads that settle before the router attaches this root.
    const accountSnapshot = JSON.stringify(u);
    // Local stale-UI fence, not bearer selection for transport. A credential
    // change invalidates the old projection even in offline/demo mode.
    const authSnapshot = getAuthToken();
    const backendAddress = getApiBase();
    const smokeRole = getSmokeRole();
    const isCurrent = () => (renderContext ? renderContext.isCurrent() : document.body.contains(root))
      && JSON.stringify(user.get()) === accountSnapshot
      && getSmokeRole() === smokeRole && getAuthToken() === authSnapshot
      && getApiBase() === backendAddress;
    renderPassenger(root, u, model, isCurrent, logout, ownsScreen, switchRole);
    if (model.backend) {
      loadPassengerHistory(model).then(history => {
        if (!isCurrent()) return;
        model.history = history;
        replaceHistorySection(root);
        wirePassengerHistoryRetry(root, model, isCurrent);
      });
      refreshPassengerContext(root, model, isCurrent);
    }
  }

  // BD-RIDE-D-09 follow-up — deep-link into the ride history section.
  // /profile?section=history is the canonical "В историю поездок" target
  // for both the driver earnings terminal and the passenger COMPLETED
  // handoff. The history section is rendered inline by both views (anchor
  // #profile-history-section), so the deep-link only needs to scroll it
  // into view once the freshly-built root is attached to the document.
  // overview / ip / docs / payouts / security tabs stay untouched: the
  // driver overview tab is already the default active pane and hosts the
  // history section, so no tab switch is needed for `section=history`.
  // #784 CUT-6 — history READ hydrate (render-then-hydrate; the render above used the local
  // readRideHistoryStatus, so OFF is byte-identical). When the backend is on, fetch the viewer's
  // server history, scope it to the current role (matching readRideHistoryStatus's currentHistoryRole
  // = getSmokeRole() || role), cache it, and re-render the history section in place. A transient/auth
  // failure is caught — the locally-rendered history stays.
  if (isBackendEnabled() && view === 'driver') {
    const scopeRole = (effectiveRole === 'passenger' || effectiveRole === 'driver') ? effectiveRole : null;
    listHistoryFromBackend()
      .then((items) => {
        if (!document.body.contains(root)) return;
        const all = Array.isArray(items) ? items : [];
        applyDriverTripCounts(root, countDriverHistoryTrips(all));
        const serverScoped = scopeRole ? all.filter((e) => e && e.role === scopeRole) : all;
        // Merge with the role-scoped LOCAL history so local-only data survives the transition: the
        // passenger's just-submitted rating/tags/comment (local-only) and a locally-completed trip the
        // driver hasn't terminalized server-side yet (not in /history). readRideHistoryStatus is scoped
        // to currentHistoryRole (getSmokeRole() || role) — the same role as scopeRole.
        let localScoped = [];
        try { const r = readRideHistoryStatus(); localScoped = Array.isArray(r.entries) ? r.entries : []; } catch { localScoped = []; }
        serverHistoryEntries = mergeServerAndLocalHistory(serverScoped, localScoped);
        replaceHistorySection(root);
      })
      .catch(() => { /* transient/auth read failure — keep the local-rendered history */ });
  }

  const sectionParam = q.get('section');
  if (sectionParam === 'history') {
    const scrollToHistory = () => {
      const target = root.querySelector('#profile-history-section');
      if (target && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => requestAnimationFrame(scrollToHistory));
    } else {
      setTimeout(scrollToHistory, 0);
    }
  }

  // #1086 — backend-ON: adopt the server session's active role on mount (not for the Guest view or
  // an explicit ?role= preview). app.js re-renders /profile when the role changed. A macrotask starts
  // the read only once the router has mounted this root: the session read publishes a reconciling
  // snapshot, which must not reach the router's post-loader admission check.
  if (isBackendEnabled() && typeof syncRole === 'function' && view !== 'guest' && !roleParam) {
    setTimeout(() => { if (ownsScreen() && root.isConnected) void syncRole(); }, 0);
  }

  return root;
}
