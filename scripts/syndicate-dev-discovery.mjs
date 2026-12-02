// Presentation-only reconstruction. Historical candidates never enter the
// scanner/worker wallet list through this module.
export function buildDevDiscovery(state, history, excludedWallets = new Set()) {
  const byAddress = new Map();
  const touch = address => {
    if (!address || typeof address !== 'string') return null;
    if (!byAddress.has(address)) byAddress.set(address, {
      addr: address, label: null, gen: null, inCurrentScan: false,
      firstSeenAtMs: null, lastSeenAtMs: null, sources: [], funding: [],
      current: null, historicalBalanceSol: null, historicalBalanceAtMs: null,
    });
    return byAddress.get(address);
  };
  const label = (row, text) => {
    if (!text) return;
    row.label = text;
    const gen = String(text).match(/\bDev\s+(\d+)\b/i)?.[1];
    if (gen) row.gen = Number(gen);
  };
  const seen = (row, ms, source) => {
    if (!row.sources.includes(source)) row.sources.push(source);
    if (!Number.isFinite(ms) || ms <= 0) return;
    row.firstSeenAtMs = Math.min(row.firstSeenAtMs || ms, ms);
    row.lastSeenAtMs = Math.max(row.lastSeenAtMs || ms, ms);
  };
  for (const snapshot of [...history].sort((a, b) => (a.tsMs || 0) - (b.tsMs || 0))) {
    const row = touch(snapshot.activeDevAddr);
    if (!row) continue;
    const at = Number(snapshot.tsMs);
    label(row, snapshot.activeDevLabel);
    seen(row, at, 'SCAN_HISTORY');
    if (Number.isFinite(snapshot.activeDevSol) && (!row.historicalBalanceAtMs || at >= row.historicalBalanceAtMs)) {
      row.historicalBalanceSol = snapshot.activeDevSol;
      row.historicalBalanceAtMs = at;
    }
  }
  for (const handoff of state?.handoffs || []) {
    const from = touch(handoff.fromDev), to = touch(handoff.toDev);
    if (!from || !to) continue;
    const at = Date.parse(String(handoff.timeWib || '').replace(' ', 'T') + '+07:00');
    seen(to, null, 'HANDOFF');
    if (!from.sources.includes('HANDOFF')) from.sources.push('HANDOFF');
    to.funding.push({ fromDev: handoff.fromDev, relayer: handoff.relayer || null,
      sol: Number(handoff.sol), timeWib: handoff.timeWib || null,
      atMs: Number.isFinite(at) ? at : null });
  }
  for (const dev of state?.devs || []) {
    const row = touch(dev.addr);
    if (!row) continue;
    label(row, dev.label);
    row.gen = dev.gen || row.gen;
    row.inCurrentScan = true;
    row.current = dev;
    // Only an existing observation can establish discovery time. The current
    // scan time does not prove this wallet was newly discovered in this scan.
    if (!row.sources.includes('CURRENT_SCAN')) row.sources.push('CURRENT_SCAN');
    row.lastSeenAtMs = Math.max(row.lastSeenAtMs || 0, Number(state.updatedAtMs) || 0) || null;
  }
  const rows = [...byAddress.values()].map(row => {
    row.label ||= row.gen ? `Dev ${row.gen}` : `Kandidat ${row.addr.slice(0, 8)}`;
    row.funding.sort((a, b) => (b.atMs || 0) - (a.atMs || 0));
    const knownCex = excludedWallets.has(row.addr);
    const balance = row.current?.balanceSol ?? row.historicalBalanceSol;
    const highBalance = Number(balance) >= 2500;
    const cexSource = !row.inCurrentScan && row.funding.some(f => excludedWallets.has(f.fromDev));
    const status = row.current?.status || 'HISTORICAL_ONLY';
    const lastTxMs = Number(row.current?.lastTxSec) > 0 ? Number(row.current.lastTxSec) * 1000 : null;
    const recentTx = lastTxMs && state.updatedAtMs - lastTxMs >= -1000 && state.updatedAtMs - lastTxMs <= 30 * 60 * 1000;
    const activityConfirmed = !knownCex && !highBalance && !cexSource && row.inCurrentScan && status !== 'NO_DATA' && !!recentTx;
    const sourceLabels = row.funding.map(f => byAddress.get(f.fromDev)?.label || f.fromDev);
    const legacySourceFilterMatch = !row.inCurrentScan && sourceLabels.some(text => /Dev (?:20|22|23|25)\b/.test(text));
    return { ...row, lastTxMs, activityConfirmed, status,
      displayLabel: knownCex ? `Wallet CEX (${row.addr.slice(0, 8)})` : row.label,
      monitoring: knownCex ? 'EXCLUDED_CEX' : cexSource ? 'EXCLUDED_CEX_SOURCE' : highBalance ? 'EXCLUDED_HIGH_BALANCE' : row.inCurrentScan ? 'IN_CURRENT_SCAN' : 'HISTORICAL_ONLY',
      legacySourceFilterMatch,
      balanceSol: row.inCurrentScan ? row.current.balanceSol : null,
      balanceObservedAtMs: row.inCurrentScan ? state.updatedAtMs : null,
      discoveryAtMs: row.firstSeenAtMs,
      fundingAtMs: row.funding.at(-1)?.atMs || null,
      explanation: knownCex ? 'Alamat berada dalam daftar pengecualian CEX.' : cexSource ? 'Sumber handoff berada dalam daftar CEX; peran penerima perlu diverifikasi.' : highBalance ? 'Saldo teramati ≥2.500 SOL; perlu verifikasi klasifikasi wallet.' : row.inCurrentScan
        ? (status === 'NO_DATA' ? 'Masuk daftar scan; histori transaksi belum tersedia pada snapshot ini.' : 'Masuk daftar scan saat ini.')
        : legacySourceFilterMatch ? 'Tercatat di arsip handoff; sumbernya cocok dengan filter teks lama. Belum masuk daftar scan saat ini.'
          : 'Pernah tercatat dalam histori; belum masuk daftar scan saat ini.',
    };
  });
  rows.sort((a, b) => (b.fundingAtMs || b.discoveryAtMs || 0) - (a.fundingAtMs || a.discoveryAtMs || 0) || (b.gen || 0) - (a.gen || 0) || a.addr.localeCompare(b.addr));
  const eligible = rows.filter(r => !r.monitoring.startsWith('EXCLUDED_'));
  const activeDev = eligible.filter(r => r.activityConfirmed).sort((a, b) => b.lastTxMs - a.lastTxMs)[0] || null;
  return { rows, activeDev, latestKnownDev: eligible[0] || null,
    counts: { total: rows.length, inCurrentScan: rows.filter(r => r.monitoring === 'IN_CURRENT_SCAN').length,
      historicalOnly: rows.filter(r => r.monitoring === 'HISTORICAL_ONLY').length,
      excluded: rows.filter(r => r.monitoring.startsWith('EXCLUDED_')).length,
      active: rows.filter(r => r.activityConfirmed).length },
    note: 'Label Auto-Detected adalah riwayat penemuan kandidat, bukan konfirmasi aktivitas saat ini. Arsip ini tidak menambahkan wallet ke worker trading.' };
}
