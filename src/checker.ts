import type { Event, Result } from "./types.js";

export interface CheckerInput {
  events: readonly Event[];
  startedPuts: ReadonlyArray<{ key: string; value: string }>;
  inFlight: { key: string; value: string } | null;
  recovered: ReadonlyMap<string, string> | null;
  recoveryError: string | null;
  previousRecovered?: ReadonlyMap<string, string>;
  previousAcked?: ReadonlyMap<string, string>;
  putsSincePreviousRecovery?: ReadonlyArray<{ key: string; value: string }>;
}

function sortKeys(keys: Iterable<string>): string[] {
  return Array.from(keys).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function check(input: CheckerInput): Result {
  // Rule 1: Recovery threw -> RECOVERY_CRASHED (key: null)
  if (input.recoveryError !== null || input.recovered === null) {
    return {
      passed: false,
      signature: "RECOVERY_CRASHED",
      key: null,
      message: input.recoveryError ?? "Recovery failed",
    };
  }

  const lastAcked = new Map<string, string>();
  for (const ev of input.events) {
    if (ev.type === "ack") {
      lastAcked.set(ev.key, ev.value);
    }
  }

  const startedKeys = new Set<string>();
  const startedValues = new Map<string, Set<string>>();
  for (const put of input.startedPuts) {
    startedKeys.add(put.key);
    let values = startedValues.get(put.key);
    if (!values) {
      values = new Set<string>();
      startedValues.set(put.key, values);
    }
    values.add(put.value);
  }

  const recoveredKeys = sortKeys(input.recovered.keys());

  // Rule 2: A recovered key not in startedKeys -> PHANTOM_KEY
  for (const key of recoveredKeys) {
    if (!startedKeys.has(key)) {
      return {
        passed: false,
        signature: "PHANTOM_KEY",
        key,
        message: `Recovered key "${key}" was never written by any started put`,
      };
    }
  }

  // Rule 3: A recovered (key, v) with v not in startedValues[key] -> CORRUPT_VALUE
  for (const key of recoveredKeys) {
    const value = input.recovered.get(key) as string;
    const allowedValues = startedValues.get(key);
    if (!allowedValues || !allowedValues.has(value)) {
      return {
        passed: false,
        signature: "CORRUPT_VALUE",
        key,
        message: `Recovered value "${value}" for key "${key}" was never written`,
      };
    }
  }

  // Rule 4: A recovered (key, v) with v !== lastAcked[key] and not equal to in-flight put's value for that key -> STALE_VALUE
  for (const key of recoveredKeys) {
    const value = input.recovered.get(key) as string;
    const ackedVal = lastAcked.get(key);
    const matchesInFlight =
      input.inFlight !== null &&
      input.inFlight.key === key &&
      input.inFlight.value === value;
    const previousValue = input.previousRecovered?.get(key);
    const hasAckSincePreviousRecovery =
      lastAcked.get(key) !== input.previousAcked?.get(key);
    const matchesPreviousRecovery =
      input.previousRecovered?.has(key) === true &&
      previousValue === value &&
      !hasAckSincePreviousRecovery;

    if (value !== ackedVal && !matchesInFlight && !matchesPreviousRecovery) {
      return {
        passed: false,
        signature: "STALE_VALUE",
        key,
        message: `Recovered stale value "${value}" for key "${key}" (expected "${ackedVal ?? "<none>"}")`,
      };
    }
  }

  // Rule 5: A key in lastAcked missing from recovered -> ACKED_KEY_LOST
  for (const key of sortKeys(lastAcked.keys())) {
    if (!input.recovered.has(key)) {
      return {
        passed: false,
        signature: "ACKED_KEY_LOST",
        key,
        message: `Acked key "${key}" is missing after recovery`,
      };
    }
  }

  if (input.previousRecovered !== undefined) {
    const laterPuts = input.putsSincePreviousRecovery ?? [];
    for (const key of sortKeys(input.previousRecovered.keys())) {
      const previousValue = input.previousRecovered.get(key);
      if (previousValue === undefined) {
        continue;
      }
      const currentValue = input.recovered.get(key);
      if (
        currentValue === undefined ||
        (currentValue !== previousValue &&
          !laterPuts.some(
            (put) => put.key === key && put.value === currentValue,
          ))
      ) {
        return {
          passed: false,
          signature: "STALE_VALUE",
          key,
          message: `Previously recovered value for "${key}" changed without a later put`,
        };
      }
    }

    for (const key of recoveredKeys) {
      if (input.previousRecovered.has(key)) {
        continue;
      }
      const value = input.recovered.get(key);
      if (
        value !== undefined &&
        !laterPuts.some((put) => put.key === key && put.value === value)
      ) {
        return {
          passed: false,
          signature: "STALE_VALUE",
          key,
          message: `Recovered value for new key "${key}" has no later put`,
        };
      }
    }
  }

  // Rule 6: Otherwise passed
  return { passed: true };
}
