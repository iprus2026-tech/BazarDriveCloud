import { channel } from 'node:diagnostics_channel';
import { exact, isGeneration, isId } from './protocol.mjs';

const entered = channel('bazardrive.synthetic.pv1.planner.enter');

export function snapshot(value) {
  if (!exact(value, ['resourceInstance', 'generation', 'modeA', 'modeB'])
      || Object.values(Object.getOwnPropertyDescriptors(value)).some(d => !Object.hasOwn(d, 'value'))
      || !isId(value.resourceInstance) || !isGeneration(value.generation)
      || !['A', 'B'].includes(value.modeA) || !['A', 'B'].includes(value.modeB)) {
    throw new TypeError('Invalid synthetic snapshot');
  }
  return Object.freeze({ resourceInstance: value.resourceInstance, generation: value.generation,
    modeA: value.modeA, modeB: value.modeB });
}

function stepsFor(actionId, target, argValue, state) {
  if (actionId === 'fixture.audit_check' && target === 'UNIT_A' && argValue === 'DENY_DDL') {
    return Object.freeze(['CHECK_DENIAL']);
  }
  if (actionId !== 'fixture.set_mode' || !['UNIT_A', 'UNIT_B', 'PAIR_AB'].includes(target)
      || !['A', 'B'].includes(argValue)) throw new TypeError('Invalid planner input');
  const steps = [];
  if (target !== 'UNIT_B' && state.modeA !== argValue) steps.push('SET_A');
  if (target !== 'UNIT_A' && state.modeB !== argValue) steps.push('SET_B');
  return Object.freeze(steps);
}

// Fixed implementation; no injectable action, probe, worker or target handle.
// Fixture controls only suspend/resume the one calculation at its entry boundary.
export function makePlanner() {
  let paused = false, wake = null;
  async function calculate(actionId, target, value, state, signal) {
    entered.publish(null);
    if (paused && !signal.aborted) {
      await new Promise(resolve => {
        function release() {
          wake = null;
          signal.removeEventListener('abort', release);
          resolve();
        }
        wake = release;
        signal.addEventListener('abort', release, { once: true });
      });
    }
    if (signal.aborted) return null;
    return stepsFor(actionId, target, value, state);
  }
  return { calculate, pause() { paused = true; }, resume() { paused = false; wake?.(); } };
}
