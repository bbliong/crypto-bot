import { readFileSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const dataDir = join(__dirname, '../data');

// 1. Reset dryrun-3scenarios-live.json
const liveFile = join(dataDir, 'dryrun-3scenarios-live.json');
if (existsSync(liveFile)) {
  const data = JSON.parse(readFileSync(liveFile, 'utf8'));

  const makeFreshScenario = (id, name, desc) => ({
    id,
    name,
    description: desc,
    initialCash: 40.0,
    availableCash: 40.0,
    investedCash: 0,
    totalFeesPaid: 0,
    realizedPnl: 0,
    unrealizedPnl: 0,
    totalPortfolioValue: 40.0,
    apCapitalVersion: 2,
    wins: 0,
    losses: 0,
    totalTrades: 0,
    winRate: '0.0',
    openPositions: [],
    closedTrades: [],
    recentEvents: [],
    apBoughtMints: [],
    apTrackers: {},
    apReservedCashUsd: 0
  });

  // Backup before resetting
  const bakFile = join(dataDir, `backup-dryrun-before-moonshot-reset-${Date.now()}.json`);
  copyFileSync(liveFile, bakFile);
  console.log(`📦 State lama di-backup ke ${bakFile}`);

  data.ap_smartmoney_convergence_30 = makeFreshScenario(
    'SCENARIO_AP_SMARTMONEY_MOONSHOT_SCALP_30',
    '🚀🧠 AP-SMARTMONEY [MOONSHOT SCALP 18%]',
    'PAPER ONLY · Saldo Awal $40.00. Modal $5.00/entry. Dual-Path Trigger (BC>=5 OR 5mk $800) + Clean CTO (dev close) + Twitter 0 rename + Holders 80-5000 + Canary Exit ($40). Exit: Net TP +18%, Timeout 30s, SL -10%.'
  );

  data.ap_smartmoney_convergence_30_g = makeFreshScenario(
    'SCENARIO_AP_SMARTMONEY_MOONSHOT_RUNNER_60',
    '🚀💎 AP-SMARTMONEY [MOONSHOT RUNNER 35%]',
    'PAPER ONLY · Saldo Awal $40.00. Modal $5.00/entry. Dual-Path Trigger (BC>=5 OR 5mk $800) + Clean CTO (dev close) + Twitter 0 rename + Holders 80-5000 + Canary Exit ($50). Exit: Net TP +35%, Timeout 60s, SL -12%.'
  );

  writeFileSync(liveFile, JSON.stringify(data, null, 2), 'utf8');
  console.log('✅ Berhasil me-reset ap_smartmoney_convergence_30 dan ap_smartmoney_convergence_30_g di dryrun-3scenarios-live.json');
}

// 2. Backup and fresh start for smartmoney-convergence-events.jsonl
const convFile = join(dataDir, 'smartmoney-convergence-events.jsonl');
if (existsSync(convFile)) {
  const bakFile = join(dataDir, `smartmoney-convergence-events.jsonl.bak_${Date.now()}`);
  copyFileSync(convFile, bakFile);
  writeFileSync(convFile, '', 'utf8'); // Fresh empty file
  console.log(`✅ File convergence event lama di-backup ke ${bakFile} dan di-reset bersih.`);
}
