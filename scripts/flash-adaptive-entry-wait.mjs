export const ADAPTIVE_ENTRY_WAIT_MS = 10_000;

// The signal is captured after entry gates pass, independently of quote latency.
// Cancellation never consumes a symbol/post-rug hold guard.
export async function runAdaptiveEntryWait({ audit, check, revalidate, enter, record,
  now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const emit = (phase, reason) => {
    if (['ENTERED', 'CANCELLED'].includes(audit.phase)) return;
    audit.phase = phase;
    if (reason) audit.reason = reason;
    record({ ...audit, recordedAtMs: now() });
  };
  const cancel = reason => {
    if (audit.phase !== 'CANCELLED') audit.cancelledFromPhase = audit.phase;
    emit('CANCELLED', reason);
    return audit;
  };
  try {
    audit.waitStartedAtMs = now();
    emit('WAITING');
    const deadline = audit.rulesPassedAtMs + audit.delayMs;
    while (now() < deadline) {
      const reason = check();
      if (reason) return cancel(reason);
      await sleep(Math.min(250, deadline - now()));
    }
    const reason = check();
    if (reason) return cancel(reason);
    audit.waitCompletedAtMs = now();
    emit('RECHECKING');
    const rejected = await revalidate();
    audit.recheckedAtMs = now();
    const finalReason = rejected || check();
    if (finalReason) return cancel(finalReason);
    emit('READY');
    const entered = await enter(audit, emit);
    if (!entered) return cancel(audit.reason || check() || 'ENTRY_NOT_OPENED');
    emit('ENTERED');
  } catch (error) {
    cancel(`ENTRY_ERROR: ${error?.message || error}`);
  }
  return audit;
}

export function poolEntryAgeBlockReason({ poolAgeSeconds, gateSeconds, maxPoolAgeSeconds }) {
  if (!Number.isFinite(poolAgeSeconds)) return 'POOL_AGE_UNAVAILABLE';
  if (maxPoolAgeSeconds <= gateSeconds && poolAgeSeconds >= maxPoolAgeSeconds) return 'ADAPTIVE_POOL_AGE_CAP';
  if (poolAgeSeconds > gateSeconds) return 'WS_GATE_AGE_LIMIT';
  if (poolAgeSeconds >= maxPoolAgeSeconds) return 'ADAPTIVE_POOL_AGE_CAP';
}

export function adaptiveEntryBlockReason({ running, enabled, eligible, browserReady,
  tracker, poolAgeSeconds, gateSeconds, maxPoolAgeSeconds }) {
  if (!running) return 'RUNNER_STOPPED';
  if (!enabled) return 'RUNNER_DISABLED';
  if (!eligible) return 'POLICY_NO_LONGER_ELIGIBLE';
  if (!browserReady) return 'BROWSER_UNAVAILABLE';
  if (!tracker) return 'WS_TRACKER_UNAVAILABLE';
  if (tracker.removed || (!tracker.isPumpSwap && tracker.currentLpPct < 10)) return 'POOL_REMOVED_DURING_WAIT';
  const minLp = tracker.isPumpSwap ? 1 : 55;
  if (tracker.initLpPct <= minLp || (!tracker.isPumpSwap && tracker.currentLpPct <= minLp && tracker.addBuySol < 20)) return 'LOW_LP_RATIO_TRAP';
  return poolEntryAgeBlockReason({ poolAgeSeconds, gateSeconds, maxPoolAgeSeconds });
}
