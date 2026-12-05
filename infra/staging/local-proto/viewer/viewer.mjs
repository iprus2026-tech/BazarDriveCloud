import { MAX_SNAPSHOT_BYTES, parseCompact } from './snapshot.mjs';
import { createPolling } from './polling.mjs';

async function readSnapshot(signal) {
  const response = await fetch('/api/snapshot', {
    method: 'GET', mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error', signal,
  });
  const length = Number(response.headers.get('Content-Length'));
  if (!response.ok || response.headers.get('Content-Type') !== 'application/json; charset=utf-8'
      || !Number.isInteger(length) || length < 1 || length > MAX_SNAPSHOT_BYTES) {
    await response.body?.cancel();
    throw new Error('Unavailable');
  }
  const bytes = new Uint8Array(length);
  const reader = response.body.getReader();
  let used = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (used + value.length > length) {
        await reader.cancel();
        throw new Error('Invalid size');
      }
      bytes.set(value, used);
      used += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  if (used !== length) throw new Error('Incomplete snapshot');
  return parseCompact(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
}

const labels = {
  timeout: 'Время чтения истекло. Текущее состояние не подтверждено.',
  error: 'Ошибка чтения. Текущее состояние не подтверждено.',
  invalid: 'Наблюдение не подтверждено источником.',
  hidden: 'Опрос приостановлен.',
  loading: 'Ожидание снимка.',
};

function show(id, value) {
  document.getElementById(id).textContent = value ?? '—';
}

function render(view, notice) {
  show('freshness', view.freshness);
  show('current', view.serviceStatus);
  show('source', view.source);
  show('instance', view.sourceInstance);
  show('generation', view.generation);
  show('observed', view.observedAt);
  show('age', view.age === null ? null : Math.floor(view.age / 1000) + ' с');
  show('release', view.releaseRef);
  const stale = view.freshness === 'STALE';
  const warning = stale ? 'Снимок устарел. Последнее известное состояние: ' + view.lastKnownStatus + '. Это не текущий статус.' : '';
  const message = labels[notice] || warning || (view.freshness === 'UNKNOWN' ? 'Подтверждённого наблюдения нет.' : '');
  document.getElementById('notice').textContent = message;
  document.getElementById('summary').dataset.freshness = view.freshness;
}

const polling = createPolling({ load: readSnapshot, render });
document.getElementById('refresh').addEventListener('click', () => void polling.refresh());
document.addEventListener('visibilitychange', () => polling.setVisible(!document.hidden));
window.addEventListener('pagehide', () => polling.setVisible(false));
window.addEventListener('pageshow', () => polling.setVisible(!document.hidden));
polling.setVisible(!document.hidden);
