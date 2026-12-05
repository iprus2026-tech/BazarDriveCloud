import { pathToFileURL } from 'node:url';

export const START = Date.UTC(2026, 0, 1);
export function observation(changes = {}) {
  return {
    schemaVersion: 1, source: 'synthetic-fixture', sourceInstance: 1, generation: 1,
    observedAt: new Date(START).toISOString(), serviceStatus: 'HEALTHY', releaseRef: 'fixture-r1',
    ...changes,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let generation = 0;
  function publish() {
    const frame = observation({ generation: ++generation, observedAt: new Date().toISOString() });
    process.stdout.write(JSON.stringify(frame) + '\n');
  }
  const timer = setInterval(publish, 30_000);
  process.stdout.on('error', error => {
    clearInterval(timer);
    if (error.code !== 'EPIPE') process.exitCode = 1;
  });
  publish();
}
