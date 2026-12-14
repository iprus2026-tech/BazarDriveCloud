import {
  user, REQUIRED_DOCS, shiftMarksFromDocuments, projectSessionName, ownsProfileName, readNameDraft, keepNameDraft,
  clearNameDraft,
} from '../state.js';
import { isPlausiblePlate, VEHICLE_TEXT_MAX } from '../garage.js';
import { go, consumePendingAction } from '../router.js';
import { escapeHtml } from '../util.js';
import { getApiBase, getSessionToken, isBackendEnabled } from '../api_config.js';
import { getAuthPhone, getAuthUserId, getAuthOwnerVersion } from '../auth_token.js';
import { apiFetch, putProfileName, revokeUnacceptedSession } from '../api_client.js';
import { resetLocalSession } from '../mock_auth.js';
import { clearSmokeRole } from '../smoke_role.js';
import {
  submitDriverEnrollment, readDriverEnrollment, enrollmentView, renderEnrollmentCard, enrollmentErrorText,
} from '../driver_enrollment.js';

// ── Inline SVG constants ─────────────────────────────────────────────────────
const SVG_BACK = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>
</svg>`;

const SVG_PERSON = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 3.582-7 8-7s8 3 8 7"/>
</svg>`;

const SVG_CAR = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M5 17h14M7 17v2M17 17v2"/>
  <path d="M5 17v-3l2-5h10l2 5v3"/>
  <circle cx="8" cy="14" r="1.2" fill="currentColor"/>
  <circle cx="16" cy="14" r="1.2" fill="currentColor"/>
</svg>`;

const SVG_EYE = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/>
  <circle cx="12" cy="12" r="3"/>
</svg>`;

const SVG_CHECK_SM = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M20 6 9 17l-5-5"/>
</svg>`;

const SVG_CHECK_LG = `<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M20 6 9 17l-5-5"/>
</svg>`;

const SVG_SHIELD = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
</svg>`;

const SVG_CLOCK = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>
</svg>`;

const SVG_CAMERA = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M3 9a2 2 0 0 1 2-2h2l2-3h6l2 3h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
  <circle cx="12" cy="13" r="3.5"/>
</svg>`;

const SVG_UPLOAD = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
  <path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>
</svg>`;

const SVG_DOC = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/>
  <path d="M14 3v6h6"/>
</svg>`;

const SVG_WALLET = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <rect x="3" y="6" width="18" height="14" rx="3"/>
  <path d="M16 13h2"/><path d="M3 10h18"/>
</svg>`;

const SVG_FEED = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h10"/>
</svg>`;

const SVG_BELL = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M6 8a6 6 0 0 1 12 0c0 6 3 7 3 7H3s3-1 3-7"/>
  <path d="M10 21a2 2 0 0 0 4 0"/>
</svg>`;

const SVG_CHEVRON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="m9 18 6-6-6-6"/>
</svg>`;

const SVG_CAR_SM = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M5 17h14M7 17v2M17 17v2"/>
  <path d="M5 17v-3l2-5h10l2 5v3"/>
  <circle cx="8" cy="14" r="1.2" fill="currentColor"/>
  <circle cx="16" cy="14" r="1.2" fill="currentColor"/>
</svg>`;

// ── Document checklist ────────────────────────────────────────────────────────
const DOCS = [
  { id: 'dl',      label: 'Водительское удостоверение',        required: true  },
  { id: 'osago',   label: 'ОСАГО для такси',                    required: true  },
  { id: 'permit',  label: 'Разрешение / реестр такси',          required: true  },
  { id: 'waybill', label: 'Путевой лист',                        required: false },
  { id: 'med',     label: 'Медосмотр',                           required: false },
  // (`tech` is intentionally absent from DOC_ID_TO_KEY — no equivalent in
  // the canonical driverDocuments model.)
  { id: 'tech',    label: 'Техосмотр / предрейсовый контроль',  required: false },
];

// Maps onboarding's checklist ids to canonical driverDocuments keys so
// finish() can write a complete driverDocuments patch alongside the legacy
// documentsReady flag. Keys not listed here (e.g. `tech`) have no
// counterpart in REQUIRED_DOCS and are ignored.
const DOC_ID_TO_KEY = {
  dl:      'driverLicense',
  osago:   'taxiOsago',
  permit:  'taxiRegistry',
  waybill: 'waybill',
  med:     'medicalCheck',
};

const BODY_TYPES = ['Седан', 'Минивэн', 'Внедорожник', 'Хэтчбек'];

// #1185 — the first run: the user picked passenger or driver on the welcome screen a moment ago
// and nothing else exists yet (no phone, not registered). Onboarding does not ask «Кто вы?»
// again. Not this case: a guest, an onboarded profile, a user with no role (welcome «Войти»),
// and someone coming back to an unfinished registration with a phone already stored — there the
// role step stays the first screen.
export function roleAlreadyChosen(u) {
  return !!u && u.onboarded !== true && !u.phone
    && (u.role === 'passenger' || u.role === 'driver');
}

const REQ_DOC_COUNT = DOCS.filter((d) => d.required).length; // 3

// BD-AUTH-OTP-CLIENT-01 (#1143) — OTP limits from the server (BD-AUTH-HARDEN-01, #824).
// The code length comes from the request response: `codeLength`, else the dev-mode echo's length,
// else the server default (6). Only a plausible 4..10 is accepted (the server's OTP_LENGTH range).
const OTP_DEFAULT_LENGTH = 6;
const isOtpLength = (n) => Number.isInteger(n) && n >= 4 && n <= 10;
function otpLengthFrom(resp) {
  if (resp && isOtpLength(resp.codeLength)) return resp.codeLength;
  const echoed = resp && typeof resp.devCode === 'string' ? resp.devCode.length : 0;
  return isOtpLength(echoed) ? echoed : OTP_DEFAULT_LENGTH;
}
// A 429 wait for people: under a minute in seconds, otherwise whole minutes rounded up.
function otpWaitText(seconds) {
  return seconds < 60 ? `${seconds} с` : `${Math.ceil(seconds / 60)} мин`;
}

// ── Step sequences ────────────────────────────────────────────────────────────
// #1185 — obvious-garbage guards for the wizard's own fields. They are deliberately loose: the
// accepted plate FORMATS are an open product decision (#1178), so this only refuses input that is
// not a phone / not a plate at all.
// A phone is 10 digits, or 11 with the 7/8 trunk prefix.
export function isPlausiblePhone(raw) {
  const digits = String(raw == null ? '' : raw).replace(/\D/g, '');
  return digits.length === 10 || (digits.length === 11 && (digits[0] === '7' || digits[0] === '8'));
}

// The plate rule and the text cap live in garage.js — the garage add / edit sheets use the same.
export { isPlausiblePlate, VEHICLE_TEXT_MAX };

function formatPhoneDisplay(raw) {
  const d = String(raw ?? '').replace(/\D/g, '');
  if (d.length === 10) return `+7 ${d.slice(0, 3)} ${d.slice(3, 6)}-${d.slice(6, 8)}-${d.slice(8)}`;
  if (d.length === 11) return `+${d[0]} ${d.slice(1, 4)} ${d.slice(4, 7)}-${d.slice(7, 9)}-${d.slice(9)}`;
  return raw ? `+7 ${escapeHtml(raw)}` : '+7';
}

function stepsFor(role) {
  return role === 'driver'
    ? ['role', 'phone', 'otp', 'profile', 'car', 'docs', 'done']
    : ['role', 'phone', 'otp', 'profile', 'done'];
}

// Reads the query string off the current hash route. Mirrors the parser used
// by profile.js / active_ride.js so deep links such as #/onboarding?step=phone
// resolve consistently. Returns an empty URLSearchParams for a plain
// #/onboarding so the normal flow is untouched.
function getHashQuery() {
  const hash = (typeof window !== 'undefined' && window.location.hash) || '';
  const qi = hash.indexOf('?');
  return qi === -1 ? new URLSearchParams() : new URLSearchParams(hash.slice(qi + 1));
}

// ── Dot progress indicator ────────────────────────────────────────────────────
function renderDots(current, total) {
  return Array.from({ length: total }, (_, i) => {
    const cls = i < current ? 'ob-dot ob-dot--done'
              : i === current ? 'ob-dot ob-dot--active'
              : 'ob-dot';
    return `<span class="${cls}" aria-hidden="true"></span>`;
  }).join('');
}

// ── Shared header (back button + dots) ───────────────────────────────────────
function renderHeader(showBack, step, total) {
  return `
    <div class="ob-header">
      ${showBack
        ? `<button type="button" class="bd-iconbtn" id="ob-back" aria-label="Назад">${SVG_BACK}</button>`
        : `<div class="ob-header__spacer" aria-hidden="true"></div>`
      }
      <div class="ob-dots" role="progressbar"
           aria-valuenow="${step + 1}" aria-valuemax="${total}"
           aria-label="Шаг ${step + 1} из ${total}">
        ${renderDots(step, total)}
      </div>
      <div class="ob-header__spacer" aria-hidden="true"></div>
    </div>
  `;
}

// ── Step renderers ────────────────────────────────────────────────────────────
function renderRole(draft, step, total) {
  const roles = [
    { key: 'passenger', label: 'Пассажир',  sub: 'Ищу поездку или попутчика',            icon: SVG_PERSON, mod: 'info'  },
    { key: 'driver',    label: 'Водитель',   sub: 'Принимаю заказы и вывожу заработок',   icon: SVG_CAR,    mod: 'accent'},
    { key: 'guest',     label: 'Гость',      sub: 'Просматриваю ленту без регистрации',   icon: SVG_EYE,    mod: 'muted' },
  ];

  return `
    ${renderHeader(true, step, total)}
    <div class="ob-scroll">
      <h1 class="ob-title">Кто вы?</h1>
      <p class="ob-subtitle">Выберите роль — это поможет настроить приложение под вас</p>
      <div class="ob-role-list">
        ${roles.map((r) => `
          <button type="button"
                  class="ob-role-card${draft.role === r.key ? ' ob-role-card--selected' : ''}"
                  data-role="${r.key}">
            <div class="ob-role-icon ob-role-icon--${r.mod}">${r.icon}</div>
            <div class="ob-role-text">
              <span class="ob-role-label">${r.label}</span>
              <span class="ob-role-sub">${r.sub}</span>
            </div>
            <div class="ob-role-check${draft.role === r.key ? ' ob-role-check--on' : ''}" aria-hidden="true">
              ${draft.role === r.key ? SVG_CHECK_SM : ''}
            </div>
          </button>
        `).join('')}
      </div>
    </div>
    <div class="ob-footer">
      <button type="button" class="bd-btn primary" id="ob-next"${draft.role ? '' : ' disabled'}>
        Продолжить
      </button>
    </div>
  `;
}

function renderPhone(draft, step, total) {
  return `
    ${renderHeader(true, step, total)}
    <div class="ob-scroll">
      <h1 class="ob-title">Введите номер</h1>
      <p class="ob-subtitle">Отправим СМС-код для подтверждения. Данные в безопасности.</p>
      <div class="ob-phone-row">
        <div class="ob-country-btn" aria-label="Код страны: Россия, +7">
          <span class="ob-flag" aria-hidden="true">🇷🇺</span>
          <span class="ob-country-code">+7</span>
        </div>
        <input class="bd-input ob-phone-input"
               id="ob-phone-input"
               type="tel"
               inputmode="numeric"
               placeholder="(900) 000-00-00"
               autocomplete="tel"
               aria-label="Номер телефона"
               value="${escapeHtml(draft.phone)}">
      </div>
      <p class="ob-hint">
        ${SVG_SHIELD}
        <span>Номер используется только для входа и не передаётся третьим лицам</span>
      </p>
    </div>
    <div class="ob-footer">
      <p class="ob-subtitle" id="ob-err" role="alert" hidden></p>
      <button type="button" class="bd-btn primary" id="ob-next">Получить код</button>
    </div>
  `;
}

function renderOTP(phone, codeLength, step, total) {
  return `
    ${renderHeader(true, step, total)}
    <div class="ob-scroll">
      <h1 class="ob-title">Введите код</h1>
      <p class="ob-subtitle">Код отправлен на номер ${formatPhoneDisplay(phone)}</p>
      <div class="ob-otp-wrap">
        <div class="ob-otp-boxes" aria-label="Поля ввода кода">
          ${Array.from({ length: codeLength }, (_, i) =>
            `<div class="ob-otp-box" id="ob-otp-box-${i}" aria-hidden="true"></div>`
          ).join('')}
        </div>
        <input class="ob-otp-hidden"
               id="ob-otp-input"
               type="tel"
               inputmode="numeric"
               maxlength="${codeLength}"
               autocomplete="one-time-code"
               aria-label="Код подтверждения из ${codeLength} цифр">
      </div>
      <p class="ob-otp-resend">
        ${SVG_CLOCK}
        <span>Выслать снова через <strong>59&nbsp;сек</strong></span>
      </p>
    </div>
    <div class="ob-footer">
      <p class="ob-subtitle" id="ob-err" role="alert" hidden></p>
      <button type="button" class="bd-btn primary" id="ob-next" disabled>Подтвердить</button>
    </div>
  `;
}

function nameSaveFailure(error) {
  // Only transient or uncertain writes offer a manual retry of the same pair.
  switch (error.status) {
    case 403:
      return { action: 'leave', message: error.code === 'PHONE_NOT_VERIFIED'
        ? 'Сервер не разрешил менять имя: требуется подтверждённый телефон.'
        : 'Сервер не разрешил менять имя этого профиля.' };
    case 404:
      return { action: 'leave', message: 'Эта версия сервера не поддерживает сохранение имени. Можно продолжить без изменения профиля.' };
    case 413:
      return { action: 'edit', message: 'Размер запроса больше 4 КиБ. Сократите введённый текст, включая лишние пробелы.' };
    case 400:
    case 422:
      return { action: 'edit', message: 'Проверьте формат: имя — 1–64 символа, фамилия — до 64, без управляющих символов.' };
    case 503:
      return { action: 'retry', message: 'Сервис временно недоступен. Черновик остался в форме; попробуйте позже.' };
  }
  if (error.code === 'NETWORK' || error.code === 'ABORTED') {
    return { action: 'retry', message: 'Нет ответа по сети. Сохранение не подтверждено. Проверьте соединение и повторите попытку.' };
  }
  if (error.status >= 400 && error.status < 500) {
    return { action: 'leave', message: 'Сервер отклонил изменение. Можно выйти из редактора без сохранения.' };
  }
  return { action: 'retry', message: 'Не получено корректное подтверждение имени. Проверьте профиль или повторите сохранение вручную.' };
}

function renderProfile(draft, step, total, nameOnly, displayOnly) {
  return `
    ${renderHeader(true, step, nameOnly ? 1 : total)}
    <div class="ob-scroll">
      <h1 class="ob-title">Ваш профиль</h1>
      <p class="ob-subtitle">Имя в профиле пассажира и водителя</p>
      ${displayOnly ? `<p class="ob-subtitle" id="ob-current-name">Текущее имя: ${escapeHtml(displayOnly)}</p>` : ''}
      <div class="ob-avatar-wrap" aria-hidden="true">
        <div class="ob-avatar-circle">${SVG_PERSON}</div>
        <div class="ob-avatar-cam">${SVG_CAMERA}</div>
        <p class="ob-avatar-hint">Добавить фото</p>
      </div>
      <div class="bd-field">
        <label class="bd-label" for="ob-firstname">Имя</label>
        <input class="bd-input" id="ob-firstname"
               type="text" autocomplete="given-name"
               placeholder="Алексей"
               value="${escapeHtml(draft.firstName)}">
      </div>
      <div class="bd-field">
        <label class="bd-label" for="ob-lastname">Фамилия</label>
        <input class="bd-input" id="ob-lastname"
               type="text" autocomplete="family-name"
               placeholder="Иванов"
               value="${escapeHtml(draft.lastName)}">
      </div>
    </div>
    <div class="ob-footer">
      <p class="ob-subtitle" id="ob-err" role="alert" hidden></p>
      <button type="button" class="bd-btn primary" id="ob-next">${nameOnly ? 'Сохранить имя' : 'Продолжить'}</button>
      <button type="button" class="bd-btn ghost" id="ob-skip">${nameOnly ? 'Отмена' : 'Пропустить'}</button>
      <button type="button" class="bd-btn ghost" id="ob-name-login" hidden>Подтвердить вход</button>
    </div>
  `;
}

function renderCar(draft, step, total) {
  return `
    ${renderHeader(true, step, total)}
    <div class="ob-scroll">
      <h1 class="ob-title">Ваш автомобиль</h1>
      <p class="ob-subtitle">Данные о машине видны пассажирам при бронировании</p>
      <div class="bd-field">
        <label class="bd-label" for="ob-make">Марка</label>
        <input class="bd-input" id="ob-make"
               type="text" placeholder="Toyota, Kia, Hyundai…" maxlength="${VEHICLE_TEXT_MAX}"
               value="${escapeHtml(draft.vehicleMake)}">
      </div>
      <div class="bd-field">
        <label class="bd-label" for="ob-model">Модель</label>
        <input class="bd-input" id="ob-model"
               type="text" placeholder="Camry, Rio, Accent…" maxlength="${VEHICLE_TEXT_MAX}"
               value="${escapeHtml(draft.vehicleModel)}">
      </div>
      <div class="ob-row-2">
        <div class="bd-field">
          <label class="bd-label" for="ob-year">Год</label>
          <input class="bd-input" id="ob-year"
                 type="number" inputmode="numeric"
                 placeholder="2020"
                 value="${escapeHtml(draft.vehicleYear)}">
        </div>
        <div class="bd-field">
          <label class="bd-label" for="ob-color">Цвет</label>
          <input class="bd-input" id="ob-color"
                 type="text" placeholder="Серебристый" maxlength="${VEHICLE_TEXT_MAX}"
                 value="${escapeHtml(draft.vehicleColor)}">
        </div>
      </div>
      <div class="bd-field">
        <label class="bd-label" for="ob-plate">Госномер</label>
        <input class="bd-input ob-plate-input" id="ob-plate"
               type="text" placeholder="А 123 АА 77" maxlength="16"
               autocomplete="off"
               value="${escapeHtml(draft.vehiclePlate)}">
      </div>
      <div class="bd-field">
        <p class="bd-label" id="ob-bodytype-label">Тип кузова</p>
        <div class="ob-body-types" role="group" aria-labelledby="ob-bodytype-label">
          ${BODY_TYPES.map((t) =>
            `<button type="button"
                     class="ob-body-chip${draft.vehicleBody === t ? ' ob-body-chip--active' : ''}"
                     data-body="${escapeHtml(t)}">${escapeHtml(t)}</button>`
          ).join('')}
        </div>
      </div>
    </div>
    <div class="ob-footer">
      <p class="ob-subtitle" id="ob-err" role="alert" hidden></p>
      <button type="button" class="bd-btn primary" id="ob-next">Продолжить</button>
    </div>
  `;
}

function renderDocs(draft, step, total) {
  return `
    ${renderHeader(true, step, total)}
    <div class="ob-scroll">
      <h1 class="ob-title">Документы</h1>
      <p class="ob-subtitle">
        Загрузите документы, чтобы выйти на линию.
        Обязательные отмечены <span aria-label="обязательный">●</span>
      </p>
      <div class="ob-doc-progress">
        <div class="ob-doc-progress-row">
          <span>Обязательные</span>
          <span id="ob-req-count">0&nbsp;/&nbsp;${REQ_DOC_COUNT}</span>
        </div>
        <div class="ob-progress-track" role="progressbar"
             aria-valuenow="0" aria-valuemax="${REQ_DOC_COUNT}"
             aria-label="Загружено обязательных документов">
          <div class="ob-progress-fill" id="ob-prog-fill" data-pct="0"></div>
        </div>
      </div>
      <fieldset class="ob-docs-fieldset" id="ob-docs-fieldset">
        <legend class="sr-only">Список документов водителя</legend>
        ${DOCS.map((doc) => `
          <label class="ob-doc-card${draft.docs.has(doc.id) ? ' ob-doc-card--done' : ''}" data-id="${doc.id}">
            <div class="ob-doc-icon${draft.docs.has(doc.id) ? ' ob-doc-icon--done' : ''}">
              <span class="ob-doc-icon__upload">${SVG_UPLOAD}</span>
              <span class="ob-doc-icon__check">${SVG_CHECK_SM}</span>
            </div>
            <div class="ob-doc-text">
              <span class="ob-doc-name">${escapeHtml(doc.label)}</span>
              <span class="ob-doc-sub ob-doc-sub--hint">${doc.required ? 'Обязательно' : 'Необязательно'}</span>
            </div>
            ${doc.required ? `<span class="ob-req-dot" aria-hidden="true">●</span>` : ''}
            <input type="checkbox" class="ob-doc-check"
                   data-id="${doc.id}"
                   data-required="${doc.required}"
                   aria-label="${escapeHtml(doc.label)}"${draft.docs.has(doc.id) ? ' checked' : ''}>
          </label>
        `).join('')}
      </fieldset>
    </div>
    <div class="ob-footer">
      <button type="button" class="bd-btn primary" id="ob-next">Продолжить</button>
      <button type="button" class="bd-btn ghost" id="ob-skip">Загружу позже</button>
    </div>
  `;
}

function renderDone(draft) {
  const isDriver = draft.role === 'driver';
  const cards = isDriver
    ? [
        { svg: SVG_DOC,    label: 'Загрузите документы',   sub: 'Нужно для выхода на линию', cls: 'ob-done-card--warn' },
        { svg: SVG_CAR_SM, label: 'Проверьте данные авто',  sub: 'Марка, модель, госномер',   cls: '' },
        { svg: SVG_WALLET, label: 'Настройте выплаты',      sub: 'Привяжите карту или счёт',  cls: '' },
      ]
    : [
        { svg: SVG_FEED, label: 'Смотрите ленту',           sub: 'Поездки и попутчики рядом',  cls: '' },
        { svg: SVG_BELL, label: 'Включите уведомления',     sub: 'Не пропустите нужные рейсы', cls: '' },
      ];

  return `
    <div class="ob-done">
      <div class="ob-done-glow" aria-hidden="true"></div>
      <div class="ob-done-icon" aria-hidden="true">${SVG_CHECK_LG}</div>
      <h1 class="ob-done-title">Добро пожаловать!</h1>
      <p class="ob-done-sub">
        ${isDriver
          ? 'Профиль создан. Загрузите документы и выходите на линию.'
          : 'Профиль создан. Ищите поездки и попутчиков в ленте.'}
      </p>
      <div class="ob-done-cards">
        ${cards.map((c) => `
          <div class="ob-done-card ${c.cls}">
            <div class="ob-done-card-icon">${c.svg}</div>
            <div class="ob-done-card-text">
              <span class="ob-done-card-name">${c.label}</span>
              <span class="ob-done-card-sub">${c.sub}</span>
            </div>
            ${SVG_CHEVRON}
          </div>
        `).join('')}
      </div>
      <div class="ob-done-footer">
        <button type="button" class="bd-btn primary" id="ob-finish">
          Перейти в приложение
        </button>
      </div>
    </div>
  `;
}

// ── Main screen factory ───────────────────────────────────────────────────────
export default function onboarding(renderContext = { isCurrent: () => true }, auth = null) {
  const root = document.createElement('section');
  root.className = 'screen screen--onboarding';

  // Accumulated draft — cleared on finish
  const currentUser = user.get();
  const recoveredLogin = auth?.recoveredLogin ?? null;
  const sessionUser = auth?.currentUser?.();
  let nameOnly = getHashQuery().get('step') === 'name' && currentUser.onboarded === true
    && !recoveredLogin && !auth?.hasUncommittedLogin?.()
    && (!isBackendEnabled() || (sessionUser?.userId && sessionUser.userId === getAuthUserId()));

  // Deep-link support: #/onboarding?step=phone routes here from the passenger
  // "needs phone" gate (profile.js). For an already-onboarded user this runs a
  // trimmed phone→otp verification that flips phoneVerified WITHOUT rebuilding
  // the rest of the profile, so the user is not bounced back to the gate.
  const startAtPhone = getHashQuery().get('step') === 'phone';
  // Working role: keep a real passenger/driver role; otherwise fall back to
  // passenger for the phone flow (a safe default — never persisted on its own).
  const knownRole = ['passenger', 'driver'].includes(recoveredLogin?.expectedRole)
    ? recoveredLogin.expectedRole
    : (currentUser.role === 'passenger' || currentUser.role === 'driver')
      ? currentUser.role
      : null;
  const verifyPhoneOnly = startAtPhone && currentUser.onboarded === true;
  const verifyReturnRoute = () => (knownRole === 'driver' ? '/profile' : '/profile?role=passenger');
  // Pre-fill the docs checklist from the canonical driverDocuments state so
  // re-edit reflects uploads made via Profile → Documents (not just the
  // legacy documentsReady flag).
  const prefillDocs = currentUser.role === 'driver'
    ? DOCS
        .filter((d) => {
          const key = DOC_ID_TO_KEY[d.id];
          if (!key) return false;
          const s = currentUser.driverDocuments?.[key]?.status;
          return s === 'uploaded' || s === 'review_required';
        })
        .map((d) => d.id)
    : [];
  const editingProfile = currentUser.onboarded === true && !verifyPhoneOnly && !recoveredLogin;
  const draft = {
    role: knownRole ?? (startAtPhone ? 'passenger' : (currentUser.role ?? null)),
    // Prefill the existing number for the verify flow so the user re-confirms
    // their own phone rather than typing it from scratch.
    phone: recoveredLogin?.phone
      ? String(recoveredLogin.phone).replace(/\D/g, '')
      : ((verifyPhoneOnly || editingProfile) && currentUser.phone) ? String(currentUser.phone).replace(/\D/g, '') : '',
    // An onboarded user who reopens the wizard («Изменить») edits what is stored, so the
    // steps start from it — finish() writes the whole draft back.
    firstName: editingProfile ? (currentUser.firstName || '') : '',
    lastName: editingProfile ? (currentUser.lastName || '') : '',
    vehicleMake: editingProfile ? (currentUser.vehicleMake || '') : '',
    vehicleModel: editingProfile ? (currentUser.vehicleModel || '') : '',
    vehicleYear: editingProfile ? (currentUser.vehicleYear || '') : '',
    vehiclePlate: editingProfile ? (currentUser.vehiclePlate || '') : '',
    vehicleColor: editingProfile ? (currentUser.vehicleColor || '') : '',
    vehicleBody: (editingProfile && currentUser.vehicleBody) || 'Седан',
    docs: new Set(prefillDocs),
  };

  let step = 0;
  let otpAdvanceTimer = null;
  let codeLength = OTP_DEFAULT_LENGTH; // protocol state, never part of the editable form draft
  let otpSubmitting = false;
  let verifiedResponseReceived = recoveredLogin !== null;
  let passengerIdentity = nameOnly ? sessionUser : recoveredLogin?.user ?? null;
  let otpGeneration = 0;
  let otpAttempt = recoveredLogin ? {
    generation: 0,
    phone: '+7' + (draft.phone || '').slice(-10),
    requested: true,
  } : null;
  let confirmedAttempt = recoveredLogin ? {
    generation: 0,
    phone: recoveredLogin.phone || currentUser.phone || null,
  } : null;
  let recoveredAuthority = recoveredLogin !== null;
  let expiredOwnerId = null;
  let accountBoundaryResetDuringLogin = false;
  let rebuildProfileAfterVerify = false;
  let detachSubmitting = false;
  // BD-AUTH-POLICY-01C-1 (K4): the "Вход выполнен" state after a verified login whose chosen
  // role is not granted. The identity stays installed; the card offers the driver application,
  // continuing as passenger (when that grant exists) and logging out. Backend-ON only.
  // { attempt, roles, model, busy, error }
  let access = null;
  // #1177 — true while a reloaded, already verified login is being confirmed with the server.
  let resuming = false;

  const ownsScreen = () => renderContext.isCurrent();
  const expectedAuthRole = () => (verifyPhoneOnly && !rebuildProfileAfterVerify)
    ? (knownRole ?? 'passenger')
    : draft.role;
  const normalizedPhone = () => '+7' + (draft.phone || '').slice(-10);
  const ownsAttempt = attempt => ownsScreen() && attempt !== null
    && attempt === otpAttempt && attempt.generation === otpGeneration
    && attempt.phone === normalizedPhone();

  function invalidateOtpAttempt() {
    ++otpGeneration;
    otpAttempt = null;
    confirmedAttempt = null;
    passengerIdentity = null;
    verifiedResponseReceived = false;
    otpSubmitting = false;
    access = null;
    clearOtpAdvanceTimer();
  }

  function clearAccountDerivedDraft() {
    draft.firstName = '';
    draft.lastName = '';
    draft.vehicleMake = '';
    draft.vehicleModel = '';
    draft.vehicleYear = '';
    draft.vehiclePlate = '';
    draft.vehicleColor = '';
    draft.vehicleBody = 'Седан';
    draft.docs.clear();
  }

  function canContinueAuthority() {
    const role = expectedAuthRole();
    return ['passenger', 'driver'].includes(role)
      && (recoveredAuthority || ownsAttempt(confirmedAttempt))
      && auth?.roleConfirmed?.(role) === true;
  }

  function clearOtpAdvanceTimer() {
    if (otpAdvanceTimer !== null) {
      clearTimeout(otpAdvanceTimer);
      otpAdvanceTimer = null;
    }
  }

  // Inline error under the current step's footer (#ob-err exists on the phone + otp steps). Empty
  // string clears it. Only used on the live-backend path; the mock path never errors.
  function setStepError(msg) {
    let el = root.querySelector('#ob-err');
    if (!el && msg) {
      el = document.createElement('p');
      el.id = 'ob-err';
      el.setAttribute('role', 'alert');
      root.appendChild(el);
    }
    if (!el) return;
    el.textContent = msg || '';
    el.hidden = !msg;
  }

  // R17 / CUT-2 (#784): verify the OTP against the live backend, persist the minted bearer token
  // (auth_token.setAuth), then run the existing success path. On failure show an inline error and let
  // the user retry. The mock path (backend OFF) is unchanged below.
  async function verifyOtpWithBackend() {
    const attempt = otpAttempt;
    if (!ownsAttempt(attempt) || !attempt.requested) return;
    const otpInput = root.querySelector('#ob-otp-input');
    const nextBtn  = root.querySelector('#ob-next');
    const code = otpInput ? otpInput.value.replace(/\D/g, '').slice(0, codeLength) : '';
    const phone = attempt.phone;
    // Disable the field + button while the verify is in flight so an edit can't reset the
    // re-entrancy guard and fire a DUPLICATE verify (which would burn a server attempt).
    if (otpInput) otpInput.disabled = true;
    if (nextBtn) nextBtn.disabled = true;
    try {
      if (!auth) throw Object.assign(new Error('handoff unavailable'), { code: 'SESSION_PROTOCOL' });
      let result;
      if (verifiedResponseReceived) {
        result = await auth.resumeLogin();
      } else {
        const accept = auth.beginLogin({
          isCurrent: () => ownsAttempt(attempt),
          expectedRole: expectedAuthRole(),
          onAccountReplaced: () => {
            accountBoundaryResetDuringLogin = true;
            clearAccountDerivedDraft();
          },
          resetAccount: ({ accountSwitch, nextUserId } = {}) => {
            const resetOk = resetLocalSession({ allowForeignDetach: true,
              clearAccountStateOnForeignDetach: true, nextUserId });
            if (resetOk === false) return false;
            accountBoundaryResetDuringLogin = true;
            // Any reset invalidates account-derived values captured before OTP,
            // including legacy local-only profiles with no prior bearer userId.
            clearAccountDerivedDraft();
            if (accountSwitch || (expiredOwnerId && expiredOwnerId !== nextUserId)) consumePendingAction();
            return true;
          },
        });
        const verifyBase = getApiBase();
        const r = await apiFetch('/auth/otp/verify', { method: 'POST', body: { phone, code } });
        if (!ownsAttempt(attempt)) {
          const lateToken = typeof r?.token === 'string' ? r.token.trim() : '';
          if (lateToken && verifyBase === getApiBase()) {
            // Best-effort cleanup only. The response was observed, so revoke the
            // newly minted session without ever installing it as local authority.
            // A lost response or failed cleanup still needs a later server guarantee.
            try { await revokeUnacceptedSession(lateToken); } catch {}
          }
          return;
        }
        result = await accept(r, phone);
        if (!ownsAttempt(attempt)) return;
        verifiedResponseReceived = result.handoffInstalled === true;
      }
      if (!ownsAttempt(attempt)) return;
      if (!result.ok && result.handoffInstalled !== true) {
        const ecode = result.code;
        invalidateOtpAttempt();
        const phoneIdx = steps().indexOf('phone');
        if (phoneIdx >= 0) step = phoneIdx;
        render();
        setStepError(
          ['PASSENGER_AUTHORITY_REQUIRED', 'ROLE_AUTHORITY_REQUIRED'].includes(ecode)
            ? 'Сервер не подтвердил выбранную роль. Запросите новый код.'
            : ecode === 'AUTH_STORAGE_FAILED'
              ? 'Не удалось сохранить вход. Запросите новый код.'
              : 'Не удалось подтвердить новый вход. Запросите код ещё раз.',
        );
        return;
      }
      // K4: a verified login whose chosen role is not granted keeps the identity and opens the
      // "Вход выполнен" state instead of a dead-end error (full onboarding flow only).
      if (!result.ok && result.handoffInstalled === true && (!verifyPhoneOnly || rebuildProfileAfterVerify)
          && Array.isArray(result.roles)
          && (result.code === 'ROLE_NOT_GRANTED'
            || (result.code === 'ROLE_AUTHORITY_REQUIRED' && !result.roles.includes(expectedAuthRole())))) {
        const chosen = expectedAuthRole();
        // ROLE_NOT_GRANTED from the switch (first try or a retry through resumeLogin) means the
        // grant vanished since verify: drop it.
        enterAccess(attempt, result.roles.filter(role => result.code !== 'ROLE_NOT_GRANTED' || role !== chosen));
        return;
      }
      if (!result.ok) throw Object.assign(new Error('handoff failed'), { code: result.code });
      completeVerifiedLogin(result, attempt);
    } catch (err) {
      if (!ownsAttempt(attempt)) return;
      otpSubmitting = false;
      if (otpInput) otpInput.disabled = false;
      if (nextBtn) nextBtn.disabled = false;
      const ecode = err && err.code;
      setStepError(
        verifiedResponseReceived ? (
          ['PASSENGER_AUTHORITY_REQUIRED', 'ROLE_AUTHORITY_REQUIRED'].includes(ecode)
            ? 'Сервер не подтвердил выбранную роль.'
          : ecode === 'ROLE_SWITCH_FAILED' ? 'Не удалось переключить роль. Повторите попытку.'
          : ecode === 'LOCAL_DATA_ORIGIN_UNKNOWN' ? 'Не удалось установить прежний сервер профиля. Данные на устройстве сохранены и скрыты. Чтобы начать заново без этих данных, подтвердите выход.'
          : ecode === 'AUTH_STORAGE_FAILED' ? 'Не удалось сохранить вход. Проверьте доступ к хранилищу и запросите новый код.'
          : ecode === 'AUTH_IDENTITY_MISMATCH' ? 'Учётная запись не совпала. Повторите проверку входа.'
          : 'Не удалось подтвердить вход. Повторите проверку сессии.'
        )
        // #1143: the per-phone lock (failed checks across codes) carries a wait; a new code does not help.
        : ecode === 'OTP_LOCKED' && err.retryAfterSeconds
          ? `Слишком много неверных попыток. Повторите через ${otpWaitText(err.retryAfterSeconds)}.`
        : (err && err.status === 429) || ecode === 'OTP_LOCKED' ? 'Слишком много попыток. Запросите код заново.'
        : (err && err.status === 0) || ecode === 'NETWORK' ? 'Не удалось связаться с сервером. Попробуйте ещё раз.'
        : 'Неверный код. Попробуйте ещё раз.',
      );
    }
  }

  // The shared success tail of a confirmed backend login (verify, or a role adopted from the
  // "Вход выполнен" state).
  function completeVerifiedLogin(result, attempt) {
    passengerIdentity = result.user;
    confirmedAttempt = attempt;
    clearSmokeRole();
    if (result.restoredLocalAccount && user.get().onboarded === true) {
      if (!auth.finishLogin()) { returnToAuthVerification(); return; }
      // The completed profile was hidden, not a new registration. Restore
      // only fresh auth facts; never pass its car/documents through finish().
      const profile = user.get();
      if (profile.role !== result.user.activeRole || profile.phone !== attempt.phone
          || profile.phoneVerified !== result.user.phoneVerified) {
        user.set({ role: result.user.activeRole, phone: attempt.phone, phoneVerified: result.user.phoneVerified });
      }
      go(readNameDraft(result.user.userId) ? '/onboarding?step=name' : '/profile');
      return;
    }
    if (!verifyPhoneOnly && (!currentUser.onboarded || accountBoundaryResetDuringLogin)) {
      user.set({
        welcomeSeen: true,
        onboarded: false,
        role: result.user.activeRole,
        phoneVerified: result.user.phoneVerified,
        phone: attempt.phone,
      });
    }
    if (verifyPhoneOnly) { completePhoneVerification(); } else { next(); }
  }

  // ── "Вход выполнен" (K4) ──────────────────────────────────────────────────
  const accessIsCurrent = current => access === current && ownsAttempt(current.attempt);

  // Programmatic focus on the card heading whenever the state appears or changes.
  function focusAccessTitle() {
    root.querySelector('#ob-title')?.focus({ preventScroll: true });
  }

  function enterAccess(attempt, roles) {
    access = { attempt, roles: Array.from(roles || []), model: null, busy: false, error: '' };
    otpSubmitting = false;
    if (expectedAuthRole() === 'driver') {
      // Show an application already on file (e.g. PENDING) before offering to apply.
      void runAccess(() => readDriverEnrollment());
      return;
    }
    render();
    focusAccessTitle();
  }

  async function runAccess(operation) {
    const current = access;
    if (!current || current.busy) return;
    current.busy = true;
    current.error = '';
    render();
    try {
      const model = await operation();
      if (!accessIsCurrent(current)) return;
      current.model = model;
      current.roles = Array.from(model.roles);
    } catch (err) {
      if (!accessIsCurrent(current)) return;
      current.error = enrollmentErrorText(err);
    }
    current.busy = false;
    render();
    focusAccessTitle();
  }

  async function adoptAccessRole(role) {
    const current = access;
    if (!current || current.busy) return;
    current.busy = true;
    current.error = '';
    render();
    let result;
    try { result = await auth.adoptRole(role); } catch { result = { ok: false, code: 'ROLE_SWITCH_FAILED' }; }
    if (!accessIsCurrent(current)) return;
    current.busy = false;
    if (result?.ok === true) {
      access = null;
      draft.role = role;
      completeVerifiedLogin(result, current.attempt);
      return;
    }
    current.error = result?.code === 'ROLE_NOT_GRANTED'
      ? enrollmentErrorText({ code: 'ROLE_NOT_GRANTED' })
      : 'Не удалось переключить роль. Повторите попытку.';
    render();
    focusAccessTitle();
  }

  // «Выйти»: the existing server-first onboarding detach (#1027).
  async function exitAccess() {
    const current = access;
    if (!current || current.busy) return;
    current.busy = true;
    current.error = '';
    render();
    let result;
    try { result = await auth?.detach?.({ intent: 'abandon', isCurrent: ownsScreen }); }
    catch { result = { ok: false, code: 'NETWORK' }; }
    if (!ownsScreen() || access !== current) return;
    current.busy = false;
    if (result?.ok !== true) current.error = 'Не удалось безопасно завершить вход. Повторите попытку.';
    render();
    focusAccessTitle();
  }

  function renderAccess() {
    const chosen = expectedAuthRole();
    const passengerAvailable = access.roles.includes('passenger') && chosen !== 'passenger';
    const view = chosen === 'driver'
      ? enrollmentView(access.model ?? { status: 'NONE', driverGranted: false }, { passengerAvailable })
      : { status: 'NONE', title: 'Роль пассажира не выдана',
        body: 'Для этого аккаунта роль пассажира не выдана. Выйдите и войдите с другим номером.',
        actions: ['exit'] };
    return renderHeader(false, step, totalSteps())
      + renderEnrollmentCard(view, { idPrefix: 'ob', busy: access.busy, error: access.error, lead: 'Вход выполнен.' });
  }

  function attachAccessListeners() {
    const handlers = {
      apply: () => runAccess(() => submitDriverEnrollment()),
      refresh: () => runAccess(() => readDriverEnrollment()),
      'continue-driver': () => adoptAccessRole('driver'),
      'continue-passenger': () => adoptAccessRole('passenger'),
      exit: () => exitAccess(),
    };
    root.querySelectorAll('[data-enroll-action]').forEach((button) => {
      const handler = handlers[button.dataset.enrollAction];
      if (handler) button.addEventListener('click', () => { void handler(); });
    });
  }

  // #1177 — a reload during full onboarding loses the in-memory handoff, but the server session
  // is still valid. After the role is chosen again, the stored login is confirmed through the
  // server (auth.adoptRole: role switch + session read — the K4 path) and the flow continues at
  // the profile step with no second OTP. A role that is not granted opens the «Вход выполнен»
  // card (driver application / continue as passenger / exit). Any other failure falls back to
  // the ordinary phone -> code flow. The role is always the user's explicit choice on this
  // screen: nothing is resumed automatically.
  let resumeTried = false;
  function reloadedLoginResumable() {
    if (resumeTried || !isBackendEnabled() || recoveredLogin || verifyPhoneOnly || startAtPhone
        || currentUser.onboarded === true || otpAttempt || confirmedAttempt) return null;
    return auth?.resumableLogin?.() ?? null;
  }
  async function resumeReloadedLogin(role) {
    const resumable = reloadedLoginResumable();
    if (!resumable || !['passenger', 'driver'].includes(role)) { next(); return; }
    resumeTried = true;
    const previousPhone = draft.phone;
    draft.phone = String(resumable.phone).replace(/\D/g, '');
    const otpIdx = steps().indexOf('otp');
    // The stored phone must be exactly what this screen would verify, or the attempt is not ours.
    if (normalizedPhone() !== resumable.phone || otpIdx < 0) {
      draft.phone = previousPhone;
      next();
      return;
    }
    const attempt = { generation: otpGeneration, phone: resumable.phone, requested: true };
    otpAttempt = attempt;
    step = otpIdx;
    resuming = true;
    render();
    let result;
    try { result = await auth.adoptRole(role); } catch { result = { ok: false, code: 'ROLE_SWITCH_FAILED' }; }
    if (!ownsAttempt(attempt)) return;
    resuming = false;
    if (result?.ok === true || result?.code === 'ROLE_NOT_GRANTED') {
      // This attempt stands on an installed, already verified login — exactly the state a fresh
      // verify leaves behind. If the user steps Back onto the code step, continuing must
      // re-confirm it (auth.resumeLogin), never POST /auth/otp/verify for a code nobody
      // requested (Codex P2 on #1194).
      verifiedResponseReceived = true;
    }
    if (result?.ok === true) {
      completeVerifiedLogin(result, attempt);
      return;
    }
    if (result?.code === 'ROLE_NOT_GRANTED') {
      enterAccess(attempt, result.roles || []);
      return;
    }
    invalidateOtpAttempt();
    const phoneIdx = steps().indexOf('phone');
    step = phoneIdx >= 0 ? phoneIdx : 0;
    render();
    setStepError('Не удалось продолжить вход без кода. Подтвердите номер ещё раз.');
  }

  function advanceFromOtpOnce() {
    if (!ownsScreen()) return;
    if (otpSubmitting) return;
    if (currentStep() !== 'otp') return;
    otpSubmitting = true;
    clearOtpAdvanceTimer();
    if (isBackendEnabled()) {
      verifyOtpWithBackend();
      return;
    }
    if (verifyPhoneOnly) {
      completePhoneVerification();
      return;
    }
    next();
  }

  // Verify-only entry starts as phone→otp. If that verification crossed an
  // account/local-profile boundary, expand THIS mounted lifecycle into the
  // full authoritative profile flow so the verified handoff remains owned.
  function steps() {
    return (verifyPhoneOnly && !rebuildProfileAfterVerify)
      ? ['phone', 'otp']
      : stepsFor(draft.role);
  }
  function totalSteps() { return steps().length; }
  function currentStep() { return steps()[step]; }

  // Explicit recovered authority resumes at profile without a second OTP.
  if (nameOnly || recoveredLogin) {
    const profileIdx = steps().indexOf('profile');
    if (profileIdx >= 0) step = profileIdx;
  } else if (startAtPhone) {
    const phoneIdx = steps().indexOf('phone');
    if (phoneIdx >= 0) step = phoneIdx;
  } else if (roleAlreadyChosen(currentUser) && !reloadedLoginResumable()) {
    // #1185 — the welcome screen's «Начать» already asked «Кто вы?» and stored the answer; with the
    // backend ON the app comes straight here, and the same question was asked a second time. The
    // flow opens on the phone step with that role; «Назад» still leads to the role step, where it
    // can be changed. A reloaded, already verified login keeps the role step (#1177: there the
    // role is the explicit choice that resumes the login).
    const phoneIdx = steps().indexOf('phone');
    if (phoneIdx >= 0) step = phoneIdx;
  }

  function openPhoneStep(message) {
    invalidateOtpAttempt();
    recoveredAuthority = false;
    step = expectedAuthRole() ? steps().indexOf('phone') : 0;
    render();
    setStepError(message);
  }

  function returnToAuthVerification() {
    auth?.markLoginStale?.();
    openPhoneStep('Учётная запись изменилась. Подтвердите номер ещё раз.');
  }

  // Recheck at each UI commit; the bearer was persisted immediately after verify.
  function canFinishAuth() {
    if (!isBackendEnabled() || canContinueAuthority()) return true;
    returnToAuthVerification();
    return false;
  }

  function completePhoneVerification() {
    if (!canFinishAuth()) return;
    if (isBackendEnabled()) {
      if (accountBoundaryResetDuringLogin) {
        // The old account-scoped profile was intentionally cleared. Rebuild the
        // new identity in THIS screen lifecycle so roleConfirmed()/finishLogin()
        // keep the already-verified handoff and never require a second OTP.
        user.set({ phoneVerified: passengerIdentity.phoneVerified, role: passengerIdentity.activeRole,
          phone: confirmedAttempt.phone, onboarded: false, welcomeSeen: true });
        draft.role = passengerIdentity.activeRole;
        rebuildProfileAfterVerify = true;
        const profileIdx = steps().indexOf('profile');
        step = profileIdx >= 0 ? profileIdx : 0;
        render();
        return;
      }
      user.set({ phoneVerified: passengerIdentity.phoneVerified, role: passengerIdentity.activeRole,
        phone: confirmedAttempt.phone, onboarded: true, welcomeSeen: true });
      if (auth.finishLogin()) go(verifyReturnRoute());
      return;
    }
    const patch = { phoneVerified: true };
    if (draft.phone) patch.phone = draft.phone;
    user.set(patch);
    go(verifyReturnRoute());
  }

  function next() {
    if (!ownsScreen()) return;
    clearOtpAdvanceTimer();
    step = Math.min(step + 1, totalSteps() - 1);
    render();
  }

  async function detach(intent) {
    if (!ownsScreen() || detachSubmitting) return;
    detachSubmitting = true;
    const buttons = ['ob-back', 'ob-next'].map(id => root.querySelector('#' + id))
      .filter(Boolean).map(button => ({ button, disabled: button.disabled }));
    for (const { button } of buttons) button.disabled = true;
    setStepError('Завершаем вход…');
    let result;
    try { result = await auth?.detach?.({ intent, isCurrent: ownsScreen }); }
    catch { result = { ok: false, code: 'NETWORK' }; }
    if (!ownsScreen()) return;
    detachSubmitting = false;
    for (const { button, disabled } of buttons) button.disabled = disabled;
    if (result?.ok !== true) {
      setStepError('Не удалось безопасно завершить вход. Повторите попытку.');
    }
  }

  function back() {
    if (!ownsScreen() || detachSubmitting) return;
    if (nameOnly) { go('/profile'); return; }
    if (isBackendEnabled() && currentStep() === 'otp') invalidateOtpAttempt();
    clearOtpAdvanceTimer();
    if (step === 0) {
      const fullOnboardingFlow = !verifyPhoneOnly || rebuildProfileAfterVerify;
      if (isBackendEnabled() && fullOnboardingFlow) {
        const hadHandoff = auth?.hasUncommittedLogin?.() === true;
        if (hadHandoff) {
          void detach('abandon');
          return;
        }
      }
      go(fullOnboardingFlow ? '/welcome' : verifyReturnRoute());
      return;
    }
    step--;
    render();
  }

  function finish() {
    if (!canFinishAuth()) return;
    const backend = isBackendEnabled();
    const role = backend ? passengerIdentity.activeRole : draft.role;
    if (backend && !auth.finishLogin()) return;

    // #1185 — never the phone: displayName is public (posts, offers, chat), and «Пропустить» on
    // the name step used to publish the user's number as their name.
    const displayName = [draft.firstName, draft.lastName].filter(Boolean).join(' ')
      || 'Пользователь';
    const requiredDocIds = DOCS.filter((d) => d.required).map((d) => d.id);
    const documentsReady = role === 'driver'
      && requiredDocIds.every((id) => draft.docs.has(id));

    const idToKey = DOC_ID_TO_KEY;
    const prevDocs = accountBoundaryResetDuringLogin ? {} : (currentUser.driverDocuments || {});
    const driverDocuments = {};
    for (const key of REQUIRED_DOCS) {
      const onboardingId = Object.keys(idToKey).find((id) => idToKey[id] === key);
      const checked = onboardingId ? draft.docs.has(onboardingId) : false;
      const prev = prevDocs[key];
      if (checked) {
        const carryOver = prev && (prev.status === 'uploaded'
          || prev.status === 'review_required');
        driverDocuments[key] = carryOver ? prev : { status: 'uploaded' };
      } else {
        driverDocuments[key] = { status: 'missing' };
      }
    }

    const phoneVerified = backend
      ? passengerIdentity.phoneVerified
      : currentUser.phoneVerified || !!draft.phone;
    const phone = backend ? confirmedAttempt.phone : draft.phone;

    user.set({
      onboarded: true,
      welcomeSeen: true,
      role,
      phone,
      ...(!backend && { firstName: draft.firstName, lastName: draft.lastName, displayName }),
      city: '',
      vehicleMake: draft.vehicleMake,
      vehicleModel: draft.vehicleModel,
      vehicleYear: draft.vehicleYear,
      vehiclePlate: draft.vehiclePlate,
      vehicleColor: draft.vehicleColor,
      vehicleBody: draft.vehicleBody,
      phoneVerified,
      documentsReady,
      driverDocuments,
      // #1185 — «Путевой лист» / «Медосмотр» ticked here are the same fact as the line-readiness
      // marks the gate reads; without them the driver saw both documents added and the gate at 5/7.
      ...shiftMarksFromDocuments(driverDocuments),
    });
    const pending = consumePendingAction();
    if (pending) pending();
    else go(role === 'driver' ? '/profile' : '/feed');
  }

  function render() {
    if (access) {
      root.innerHTML = renderAccess();
      root.dataset.step = 'access';
      attachAccessListeners();
      return;
    }
    if (resuming) {
      root.innerHTML = `<div class="ob-state" data-ob-step="loading">
        <p class="ob-loading-message" role="status" aria-live="polite">Проверяем вход…</p>
      </div>`;
      root.dataset.step = 'resuming';
      return;
    }
    const name = currentStep();
    const total = totalSteps();

    if (name === 'otp') {
      clearOtpAdvanceTimer();
      otpSubmitting = false;
    }

    switch (name) {
      case 'role':    root.innerHTML = renderRole(draft, step, total);    break;
      case 'phone':   root.innerHTML = renderPhone(draft, step, total);   break;
      case 'otp':     root.innerHTML = renderOTP(draft.phone, codeLength, step, total); break;
      case 'profile': {
        const account = user.get();
        if (isBackendEnabled()) {
          draft.firstName = account.firstName || '';
          draft.lastName = account.lastName || '';
          if (ownsProfileName(passengerIdentity)) Object.assign(draft, readNameDraft(passengerIdentity.userId));
        }
        const displayOnly = !account.firstName && !account.lastName && account.displayName;
        root.innerHTML = renderProfile(draft, nameOnly ? 0 : step, total, nameOnly, displayOnly);
        break;
      }
      case 'car':     root.innerHTML = renderCar(draft, step, total);     break;
      case 'docs':    root.innerHTML = renderDocs(draft, step, total);    break;
      case 'done':    root.innerHTML = renderDone(draft);                  break;
      default:        root.innerHTML = renderRole(draft, step, total);
    }

    root.dataset.step = name;
    attachListeners(name);
  }

  function wireNameStep(nextBtn, skipBtn, backBtn) {
    const first = root.querySelector('#ob-firstname');
    const last = root.querySelector('#ob-lastname');
    const login = root.querySelector('#ob-name-login');
    const backend = isBackendEnabled();
    const owner = passengerIdentity;
    const token = backend ? getSessionToken() : null;
    const base = backend ? getApiBase() : null;
    const credential = { base, token, userId: owner?.userId, sessionId: owner?.sessionId,
      ownerVersion: backend ? getAuthOwnerVersion() : null };
    const verifiedPhone = backend ? getAuthPhone() : null;
    const mounted = () => ownsScreen() && root.querySelector('#ob-firstname') === first;
    const ownsSession = () => ownsProfileName(owner) && token === getSessionToken() && base === getApiBase()
      && credential.ownerVersion === getAuthOwnerVersion() && (nameOnly
        ? auth?.currentUser?.()?.sessionId === owner.sessionId : canContinueAuthority());
    const original = backend || editingProfile ? user.get() : {};
    const changed = () => draft.firstName !== (original.firstName || '') || draft.lastName !== (original.lastName || '');
    const saveLabel = nameOnly ? 'Сохранить имя' : 'Сохранить имя и продолжить';
    const advance = () => nameOnly ? go('/profile') : next();
    let blockedUntil = null;
    let busy = false;
    if (backend && changed()) {
      nextBtn.textContent = saveLabel;
      setStepError('Есть несохранённый черновик. Проверьте имя перед сохранением.');
    }

    function onInput(field) {
      if (!mounted() || busy) return;
      // An input event for ONE field is not consent to a silent fill of the other.
      if (field === first) {
        if (draft.firstName === first.value) return;
        draft.firstName = first.value;
      } else {
        if (draft.lastName === last.value) return;
        draft.lastName = last.value;
      }
      if (backend && ownsSession()) {
        if (changed()) keepNameDraft(owner.userId, draft);
        else clearNameDraft();
      }
      if (blockedUntil === 'leave') return;
      blockedUntil = null;
      nextBtn.disabled = false;
      nextBtn.textContent = changed() || nameOnly ? saveLabel : 'Продолжить';
      setStepError('');
    }
    first.addEventListener('input', () => onInput(first));
    last.addEventListener('input', () => onInput(last));
    function reauthenticate() {
      if (!mounted() || busy) return;
      if (nameOnly) go('/onboarding?step=phone');
      else returnToAuthVerification();
    }
    skipBtn.addEventListener('click', () => {
      if (!mounted() || busy) return;
      if (backend) {
        if (!ownsSession()) { reauthenticate(); return; }
        clearNameDraft();
      }
      draft.firstName = original.firstName || '';
      draft.lastName = original.lastName || '';
      advance();
    });
    login.addEventListener('click', reauthenticate);
    nextBtn.addEventListener('click', async () => {
      if (!mounted() || busy || blockedUntil) return;
      if (backend && !ownsSession()) {
        setStepError('Вход изменился. Подтвердите его перед сохранением.');
        login.hidden = false;
        return;
      }
      if (first.value !== draft.firstName || last.value !== draft.lastName) {
        // Show the proposal in the inputs. Do not persist it or issue a PUT
        // until a separate click confirms this exact pair, unchanged since now.
        draft.firstName = first.value;
        draft.lastName = last.value;
        nextBtn.textContent = 'Сохранить';
        skipBtn.textContent = 'Оставить без изменений';
        setStepError('Поля изменились при автозаполнении. Сохранить показанные имя и фамилию?');
        return;
      }
      if (!changed()) {
        if (backend) clearNameDraft();
        advance(); // including a legacy display-only name: no split, validation or write
        return;
      }
      if (!backend) {
        draft.firstName = draft.firstName.trim();
        draft.lastName = draft.lastName.trim();
        if (nameOnly) user.set({ firstName: draft.firstName, lastName: draft.lastName,
          displayName: [draft.firstName, draft.lastName].filter(Boolean).join(' ') || 'Пользователь' });
        advance();
        return;
      }
      keepNameDraft(owner.userId, draft);
      if (!draft.firstName.trim()) {
        setStepError('Введите имя. Чтобы оставить профиль без изменений, не сохраняйте черновик.');
        return;
      }
      busy = true;
      const controls = [first, last, nextBtn, skipBtn, backBtn];
      for (const control of controls) control.disabled = true;
      setStepError('Сохраняем имя…');
      try {
        const saved = await putProfileName(draft, owner);
        if (!mounted()) return;
        if (!ownsSession()) {
          setStepError('Вход изменился. Подтверждение имени не применено.');
          login.hidden = false;
          return;
        }
        projectSessionName(owner, saved);
        clearNameDraft();
        advance();
      } catch (error) {
        if (error.status === 401) {
          const rejected = auth?.rejectCurrentSession(credential, mounted());
          if (!mounted()) return;
          if (rejected) {
            expiredOwnerId = owner.userId;
            nameOnly = false;
            // These are hints for a NEW login, not authority. Never switch to a
            // stale role or prefill an unrelated phone from the local demo row.
            draft.role = owner.activeRole;
            draft.phone = (verifiedPhone || '').replace(/\D/g, '');
            openPhoneStep('Сессия истекла. Войдите снова в тот же аккаунт, чтобы продолжить с черновиком.');
          } else {
            setStepError('Вход изменился. Старый запрос не подтвердил имя.');
            login.hidden = false;
          }
          return;
        }
        if (!mounted()) return;
        const failure = nameSaveFailure(error);
        blockedUntil = failure.action === 'retry' ? null : failure.action;
        nextBtn.textContent = blockedUntil ? saveLabel : 'Повторить сохранение';
        setStepError(failure.message);
      } finally {
        busy = false;
        if (mounted()) {
          for (const control of controls) control.disabled = false;
          nextBtn.disabled = !!blockedUntil;
        }
      }
    });
  }

  // ── Event wiring per step ─────────────────────────────────────────────────
  function attachListeners(stepName) {
    const backBtn   = root.querySelector('#ob-back');
    const nextBtn   = root.querySelector('#ob-next');
    const skipBtn   = root.querySelector('#ob-skip');
    const finishBtn = root.querySelector('#ob-finish');

    if (backBtn)   backBtn.addEventListener('click', back);
    if (finishBtn) finishBtn.addEventListener('click', finish);

    switch (stepName) {

      case 'role':
        root.querySelectorAll('.ob-role-card').forEach((card) => {
          card.addEventListener('click', () => {
            if (detachSubmitting) return;
            draft.role = card.dataset.role;
            root.querySelectorAll('.ob-role-card').forEach((c) => {
              c.classList.remove('ob-role-card--selected');
              const check = c.querySelector('.ob-role-check');
              if (check) {
                check.classList.remove('ob-role-check--on');
                check.innerHTML = '';
              }
            });
            card.classList.add('ob-role-card--selected');
            const check = card.querySelector('.ob-role-check');
            if (check) {
              check.classList.add('ob-role-check--on');
              check.innerHTML = SVG_CHECK_SM;
            }
            if (nextBtn) nextBtn.disabled = false;
          });
        });

        if (nextBtn) {
          nextBtn.addEventListener('click', () => {
            if (!draft.role || detachSubmitting) return;
            if (draft.role === 'guest') {
              if (isBackendEnabled()) {
                void detach('guest');
                return;
              }
              user.set({ welcomeSeen: true, role: 'guest' });
              consumePendingAction();
              go('/feed');
              return;
            }
            // #1177 — a reloaded, already verified login skips phone and code.
            if (reloadedLoginResumable()) {
              void resumeReloadedLogin(draft.role);
              return;
            }
            next();
          });
        }
        break;

      case 'phone': {
        const phoneInput = root.querySelector('#ob-phone-input');
        if (phoneInput) {
          phoneInput.addEventListener('input', () => {
            const previousPhone = normalizedPhone();
            draft.phone = phoneInput.value.replace(/\D/g, '');
            if (isBackendEnabled() && normalizedPhone() !== previousPhone) invalidateOtpAttempt();
            setStepError('');
          });
        }
        if (nextBtn) nextBtn.addEventListener('click', async () => {
          // #1185 — an empty, «12» or 16-digit number is not a phone in either mode.
          if (!isPlausiblePhone(draft.phone)) {
            setStepError('Введите номер полностью: 10 цифр после +7');
            return;
          }
          // R17 / CUT-2 (#784): on a live backend, request the OTP (POST /auth/otp/request) before
          // advancing to the code step; on failure show an inline error and stay. Mock path advances.
          if (!isBackendEnabled()) { next(); return; }
          // Normalize to E.164 ONCE (last 10 digits handles a 10-digit input AND an 11-digit
          // 7…/8…-prefixed one), and FREEZE the field + button while the request is in flight so the
          // requested number can't diverge from the one used to verify/persist.
          invalidateOtpAttempt();
          const attempt = { generation: otpGeneration, phone: normalizedPhone(), requested: false };
          otpAttempt = attempt;
          const phone = attempt.phone;
          setStepError('');
          nextBtn.disabled = true;
          if (phoneInput) phoneInput.disabled = true;
          try {
            const resp = await apiFetch('/auth/otp/request', { method: 'POST', body: { phone } });
            if (!ownsAttempt(attempt)) return;
            attempt.requested = true;
            // Match the UI to the server's code length (#1143: codeLength, then devCode, then 6).
            codeLength = otpLengthFrom(resp);
            next();
          } catch (err) {
            if (!ownsAttempt(attempt)) return;
            nextBtn.disabled = false;
            if (phoneInput) phoneInput.disabled = false;
            const wait = err && err.retryAfterSeconds;
            setStepError(err && err.code === 'INVALID_PHONE'
              ? 'Неверный номер телефона.'
              // #1143: a limit refusal (resend pause / hourly caps) — retrying now is refused again.
              : err && err.status === 429
                ? (wait ? `Слишком много запросов кода. Повторите через ${otpWaitText(wait)}.` : 'Слишком много запросов кода. Повторите позже.')
              : 'Не удалось отправить код. Попробуйте ещё раз.');
          }
        });
        break;
      }

      case 'otp': {
        const otpInput = root.querySelector('#ob-otp-input');
        if (otpInput) {
          otpInput.addEventListener('input', () => {
            setStepError(''); // editing the code clears any prior inline error (mirrors the phone step)
            const val = otpInput.value.replace(/\D/g, '').slice(0, codeLength);
            otpInput.value = val;
            for (let i = 0; i < codeLength; i++) {
              const box = root.querySelector(`#ob-otp-box-${i}`);
              if (!box) continue;
              box.textContent = val[i] ?? '';
              box.classList.toggle('ob-otp-box--filled', Boolean(val[i]));
              box.classList.toggle('ob-otp-box--active', i === val.length && val.length < codeLength);
            }
            if (nextBtn) nextBtn.disabled = val.length !== codeLength;
            clearOtpAdvanceTimer();
            if (val.length < codeLength) otpSubmitting = false;
            if (val.length === codeLength) {
              // Full-length code: auto-advance exactly once (mock accepts any digits; backend verifies).
              otpSubmitting = false;
              otpAdvanceTimer = setTimeout(advanceFromOtpOnce, 320);
            }
          });
          // Tap on box row focuses the hidden input
          const boxRow = root.querySelector('.ob-otp-boxes');
          if (boxRow) boxRow.addEventListener('click', () => otpInput.focus());
          otpInput.focus();
        }
        if (nextBtn) nextBtn.addEventListener('click', () => {
          const val = otpInput ? otpInput.value.replace(/\D/g, '').slice(0, codeLength) : '';
          if (val.length !== codeLength) return;
          advanceFromOtpOnce();
        });
        break;
      }

      case 'profile': {
        wireNameStep(nextBtn, skipBtn, backBtn);
        break;
      }

      case 'car': {
        const carFields = [
          ['#ob-make',  'vehicleMake'],
          ['#ob-model', 'vehicleModel'],
          ['#ob-year',  'vehicleYear'],
          ['#ob-color', 'vehicleColor'],
          ['#ob-plate', 'vehiclePlate'],
        ];
        carFields.forEach(([sel, key]) => {
          const el = root.querySelector(sel);
          if (el) el.addEventListener('input', () => { draft[key] = el.value.trim(); });
        });
        // #1185 — typing in any car field clears the step's validation message.
        root.querySelector('.ob-scroll')?.addEventListener('input', () => setStepError(''));
        root.querySelectorAll('.ob-body-chip').forEach((chip) => {
          chip.addEventListener('click', () => {
            draft.vehicleBody = chip.dataset.body;
            root.querySelectorAll('.ob-body-chip').forEach((c) => {
              c.classList.toggle('ob-body-chip--active', c === chip);
            });
          });
        });
        if (nextBtn) nextBtn.addEventListener('click', () => {
          // #1185 — «!!!» is not a plate, and an 80-character model is not a model.
          if (!isPlausiblePlate(draft.vehiclePlate)) {
            setStepError('Проверьте госномер: буквы и цифры, например А 123 АА 77');
            return;
          }
          const tooLong = [draft.vehicleMake, draft.vehicleModel, draft.vehicleColor]
            .some((v) => String(v || '').length > VEHICLE_TEXT_MAX);
          if (tooLong) {
            setStepError(`Марка, модель и цвет — не длиннее ${VEHICLE_TEXT_MAX} символов`);
            return;
          }
          next();
        });
        break;
      }

      case 'docs': {
        const updateDocProgress = () => {
          const allReq   = root.querySelectorAll('.ob-doc-check[data-required="true"]');
          const doneReq  = root.querySelectorAll('.ob-doc-check[data-required="true"]:checked');
          const count    = doneReq.length;
          const total2   = allReq.length;
          const pctInt   = total2 > 0 ? Math.round((count / total2) * 100) : 0;

          const countEl  = root.querySelector('#ob-req-count');
          if (countEl) countEl.textContent = `${count} / ${total2}`;

          const fill    = root.querySelector('#ob-prog-fill');
          const track   = root.querySelector('.ob-progress-track');
          if (fill)  fill.dataset.pct = String(pctInt);
          if (track) {
            track.setAttribute('aria-valuenow', String(count));
          }

          root.querySelectorAll('.ob-doc-check').forEach((cb) => {
            const card = cb.closest('.ob-doc-card');
            const icon = card?.querySelector('.ob-doc-icon');
            if (card) card.classList.toggle('ob-doc-card--done', cb.checked);
            if (icon) icon.classList.toggle('ob-doc-icon--done', cb.checked);
          });
        };

        root.querySelectorAll('.ob-doc-check').forEach((cb) => {
          cb.addEventListener('change', () => {
            const id = cb.dataset.id;
            if (id) {
              if (cb.checked) draft.docs.add(id);
              else draft.docs.delete(id);
            }
            updateDocProgress();
          });
        });
        updateDocProgress();
        if (nextBtn) nextBtn.addEventListener('click', next);
        if (skipBtn) skipBtn.addEventListener('click', next);
        break;
      }

      // 'done' handled by the finishBtn listener above
    }
  }

  render();
  return root;
}
