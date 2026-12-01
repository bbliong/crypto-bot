// Audit metadata only: these functions never choose or change trading rules.
const RULE_FIELDS = [
  'regime', 'tpPercent', 'trailingTriggerPercent', 'trailingDistancePercent',
  'hardTimeoutSeconds', 'maxPoolAgeSeconds', 'stopLossPercent',
  'wsGateMaxPoolAgeSeconds', 'pauseEntries', 'allowNoDevStale', 'allowModeA',
  'allowModeB', 'enableStall4sGuard', 'zeroLagMinBundlerDumpUsd', 'ignorePartialRemoveMinSol',
];

export function captureTradePolicy(policy, capturedAtMs = Date.now()) {
  return Object.fromEntries([
    ...RULE_FIELDS.filter(key => policy[key] !== undefined).map(key => [key, policy[key]]),
    ['updatedAtMs', policy.updatedAtMs], ['capturedAtMs', capturedAtMs],
  ]);
}

function ruleKey(policy) {
  return JSON.stringify(RULE_FIELDS.map(key => policy?.[key] ?? null));
}

export function observeTradePolicy(position, policy, capturedAtMs = Date.now()) {
  const timeline = position.adaptivePolicyTimeline ||= [];
  const previous = timeline.at(-1) || position.adaptivePolicyEntry;
  if (!previous || ruleKey(previous) !== ruleKey(policy)) {
    timeline.push(captureTradePolicy(policy, capturedAtMs));
  }
}

export function buildTradePolicyAudit(trade, history = []) {
  if (trade.laneId !== 'lane5') return null;
  const ordered = history.filter(p => Number.isFinite(p.updatedAtMs))
    .slice().sort((a, b) => a.updatedAtMs - b.updatedAtMs);
  const at = time => ordered.filter(p => p.updatedAtMs <= time).at(-1);
  const phase = (saved, time) => {
    if (saved) return { source: 'recorded', policy: { ...saved } };
    const old = at(time);
    return old ? { source: 'reconstructed', policy: captureTradePolicy(old, old.updatedAtMs) }
      : { source: 'unavailable', policy: null };
  };
  const entry = phase(trade.adaptivePolicyEntry, trade.entryTime);
  const exit = phase(trade.adaptivePolicyExit, trade.exitTime);
  // Native timelines contain observations made by the worker. Old trades can
  // only be estimated from policy file write times, which may precede reload.
  const recorded = Array.isArray(trade.adaptivePolicyTimeline) ? trade.adaptivePolicyTimeline : [];
  const candidates = trade.adaptivePolicyEntry ? recorded.map(policy => ({ source: 'recorded', policy }))
    : [
      ...ordered.filter(p => trade.entryTime < p.updatedAtMs && p.updatedAtMs < trade.exitTime)
        .map(p => ({ source: 'reconstructed', policy: captureTradePolicy(p, p.updatedAtMs) })),
      ...recorded.map(policy => ({ source: 'recorded', policy })),
    ];
  candidates.sort((a, b) => a.policy.capturedAtMs - b.policy.capturedAtMs);
  const changes = [];
  let previous = entry.policy;
  for (const item of candidates) {
    if (!(trade.entryTime < item.policy.capturedAtMs && item.policy.capturedAtMs < trade.exitTime)) continue;
    if (!previous || ruleKey(previous) !== ruleKey(item.policy)) changes.push(item);
    previous = item.policy;
  }
  return { entry, exit, changes };
}
