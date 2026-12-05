import { MAX_SNAPSHOT_BYTES, parseCompact, SnapshotRegister } from './snapshot.mjs';

// The caller provides a byte stream, never a path or a request parameter.
// Memory is constant even for an unterminated or very large line.
export function attachFixture(input, clock) {
  const register = new SnapshotRegister(clock);
  const bytes = Buffer.alloc(MAX_SNAPSHOT_BYTES);
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let used = 0;
  let discard = false;
  let closed = false;

  input.on('data', chunk => {
    if (closed) return;
    for (const byte of chunk) {
      if (byte === 10) {
        if (!discard) {
          const end = used && bytes[used - 1] === 13 ? used - 1 : used;
          try {
            register.publish(parseCompact(decoder.decode(bytes.subarray(0, end))));
          } catch {
            register.invalidate();
          }
        }
        used = 0;
        discard = false;
      } else if (!discard) {
        if (used === bytes.length) {
          discard = true;
          register.invalidate();
        } else {
          bytes[used++] = byte;
        }
      }
    }
  });
  function disconnect() {
    if (closed) return;
    closed = true;
    register.invalidate();
  }
  input.once('end', disconnect);
  input.once('error', disconnect);
  input.once('close', disconnect);
  return () => register.read();
}
