import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { MultiScenarioDryRunEngine } from '../src/multi-scenario-dryrun-engine.js';
import type { WalletTradeSignal } from '../src/wallet-follower-lane.js';

console.log('Testing AP-PATTERN15S Universal All-Gen Scenario Logic...');

// Create fresh isolated test directory
const testDir = path.resolve(process.cwd(), 'data/test-ap-pattern15s-tmp');
if (fs.existsSync(testDir)) {
  fs.rmSync(testDir, { recursive: true, force: true });
}
fs.mkdirSync(testDir, { recursive: true });

// Create fresh engine in test dir
const engine = new MultiScenarioDryRunEngine(testDir);
engine.startBundlerResearchTracker = () => {};
engine.queryGmgnTokenStatRaw = async () => null;
engine.bundlerResolver = async () => null;

// Connect paper execution handler for quotes (standard AP flow)
engine.onTradeAction = (action, id, signal, details) => {
  const ticket = details.quoteTicket;
  if (!ticket) return;
  if (action === 'BUY') {
    const units = Math.floor((details.stakeUsd || 5) / signal.priceUsd * 1e6).toString();
    const tokens = Number(units) / 1e6;
    engine.syncRealBuyExecution(id, signal.mint, (details.stakeUsd || 5) / tokens, tokens, details.stakeUsd || 5,
      { ...ticket, baseUnits: units, decimals: 6 });
  } else if (action === 'SELL') {
    engine.syncRealSellExecution(id, signal.mint, details.priceUsd,
      ticket.tokens * details.priceUsd, details.reason, ticket);
  }
};

// 1. Verify scenario existence
const sPattern15s = engine.scenarios.ap_pattern15s_30;
assert.ok(sPattern15s, 'ap_pattern15s_30 scenario must exist');
console.log('✅ Scenario ap_pattern15s_30 initialized correctly:', sPattern15s.name);

const now = Date.now();

// 2. Test Gen 1 Token with Whale Modal >= 10 SOL (All-Gen Acceptance!)
const sigGen1: WalletTradeSignal = {
  action: 'buy',
  mint: 'Mint1111111111111111111111111111111111111111',
  symbol: 'TEST_GEN1_RUNNER',
  tokenName: 'TEST_GEN1_RUNNER',
  tokenAmount: 10000,
  solAmount: 15, // >= 10 SOL
  usdAmount: 1200, // >= $1,000
  remainingHolding: 10000,
  priceUsd: 0.000020,
  txHash: 'tx_gen1_whale',
  timestamp: Math.floor(now / 1000),
  isFirstBuy: true,
  isOpenOrClose: true
};
engine.handleTargetBuy(sigGen1, true);

// Verify Gen 1 is accepted into PENDING_GRACE_WINDOW (All-Gen Mode)
const trackerGen1 = engine['net10Trackers']['ap_pattern15s_30']?.get(sigGen1.mint);
assert.ok(trackerGen1, 'Tracker must exist');
assert.strictEqual(trackerGen1.status, 'PENDING_GRACE_WINDOW', 'Gen 1 with Whale >= 10 SOL must enter PENDING_GRACE_WINDOW');
console.log('✅ Gen 1 with Whale >= 10 SOL successfully entered PENDING_GRACE_WINDOW in All-Gen Mode!');

// Simulate 15s evaluation with valid surge (+15%) and retain 100%
// Price surged from 0.000020 to 0.000023 (+15%)
trackerGen1.initialHolding = 10000;
trackerGen1.currentRemainingHolding = 10000; // 100% retained
engine.evaluateApPattern15sEntry(sigGen1.mint, 'ap_pattern15s_30', 0.000023);

assert.strictEqual(trackerGen1.status, 'ACTIVE_RIDING', 'Gen 1 must enter ACTIVE_RIDING');
assert.strictEqual(trackerGen1.hasEntered, true, 'hasEntered must be true');
assert.strictEqual(sPattern15s.openPositions.length, 1, 'Open position must be created');
console.log('✅ Gen 1 position entered successfully at price:', trackerGen1.entryPrice);

const posGen1 = sPattern15s.openPositions.find(p => p.mint === sigGen1.mint);
console.log('Open position details:', posGen1);
const tpPrice = posGen1!.avgEntryPriceUsd * 1.32;
engine.updatePriceTick(sigGen1.mint, tpPrice);

assert.strictEqual(sPattern15s.openPositions.length, 0, 'Position must be closed after TP');
assert.strictEqual(sPattern15s.closedTrades.length, 1, 'Closed trade recorded');
assert.strictEqual(sPattern15s.closedTrades[0].isWin, true, 'Trade must be WIN');
console.log('✅ Gen 1 runner hit Net TP +30% successfully! PnL: $' + sPattern15s.closedTrades[0].realizedPnlUsd.toFixed(2));

// 3. Test Token with Whale Modal < 10 SOL (Must be skipped)
const sigMiniBait: WalletTradeSignal = {
  action: 'buy',
  mint: 'MintMiniBait222222222222222222222222222222222',
  symbol: 'MINI_BAIT',
  tokenName: 'MINI_BAIT',
  tokenAmount: 1000,
  solAmount: 2.5, // < 10 SOL
  usdAmount: 200, // < $1,000
  remainingHolding: 1000,
  priceUsd: 0.000010,
  txHash: 'tx_mini',
  timestamp: Math.floor((now + 60_000) / 1000),
  isFirstBuy: true,
  isOpenOrClose: true
};
engine.handleTargetBuy(sigMiniBait, true);
const trackerMini = engine['net10Trackers']['ap_pattern15s_30']?.get(sigMiniBait.mint);
assert.strictEqual(trackerMini?.status, 'TERMINATED', 'Mini whale < 10 SOL must be TERMINATED / SKIPPED');
console.log('✅ Mini whale < 10 SOL skipped as expected.');

// 4. Test Whale Shedding (Retain < 70%)
const sigShedding: WalletTradeSignal = {
  action: 'buy',
  mint: 'MintShedding333333333333333333333333333333333',
  symbol: 'SHEDDING_TOKEN',
  tokenName: 'SHEDDING_TOKEN',
  tokenAmount: 50000,
  solAmount: 20, // >= 10 SOL
  usdAmount: 1600,
  remainingHolding: 50000,
  priceUsd: 0.000050,
  txHash: 'tx_shed',
  timestamp: Math.floor((now + 120_000) / 1000),
  isFirstBuy: true,
  isOpenOrClose: true
};
engine.handleTargetBuy(sigShedding, true);
const trackerShed = engine['net10Trackers']['ap_pattern15s_30']?.get(sigShedding.mint);
assert.strictEqual(trackerShed?.status, 'PENDING_GRACE_WINDOW');

// Whale dumped from 50,000 to 20,000 (only 40% retained < 70%)
trackerShed.whalePeakHolding = 50000;
trackerShed.whaleRemainingHolding = 20000;
engine.evaluateApPattern15sEntry(sigShedding.mint, 'ap_pattern15s_30', 0.000055);
assert.strictEqual(trackerShed?.status, 'TERMINATED', 'Whale shedding must be TERMINATED');
console.log('✅ Whale shedding < 70% rejected correctly.');

// 5. Test Early Surge Anti-Dump Cap > +54% (e.g. +60% like PS5/GTA)
const sigFomo: WalletTradeSignal = {
  action: 'buy',
  mint: 'MintFomo4444444444444444444444444444444444444',
  symbol: 'FOMO_TOKEN',
  tokenName: 'FOMO_TOKEN',
  tokenAmount: 30000,
  solAmount: 15, // Standard whale <= 20 SOL (Base Cap 54%)
  usdAmount: 1200,
  remainingHolding: 30000,
  priceUsd: 0.000010,
  txHash: 'tx_fomo',
  timestamp: Math.floor((now + 180_000) / 1000),
  isFirstBuy: true,
  isOpenOrClose: true
};
engine.handleTargetBuy(sigFomo, true);
const trackerFomo = engine['net10Trackers']['ap_pattern15s_30']?.get(sigFomo.mint);
trackerFomo.whalePeakHolding = 30000;
trackerFomo.whaleRemainingHolding = 30000;
// Price pumped +60% (above 54% Anti-Dump cap)
engine.evaluateApPattern15sEntry(sigFomo.mint, 'ap_pattern15s_30', 0.000016);
assert.strictEqual(trackerFomo?.status, 'TERMINATED', 'Surge > 54% must be TERMINATED (Anti-Dump cap)');
console.log('✅ Early Surge > 54% rejected correctly (Anti-Dump cap).');

// Clean up test dir
fs.rmSync(testDir, { recursive: true, force: true });

console.log('\n🎉 ALL AP-PATTERN15S ALL-GEN SCENARIO UNIT TESTS PASSED PERFECTLY!\n');
process.exit(0);
