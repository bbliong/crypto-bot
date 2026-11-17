import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { MultiScenarioDryRunEngine } from '../src/multi-scenario-dryrun-engine.js';
import type { WalletTradeSignal } from '../src/wallet-follower-lane.js';

console.log('Testing AP-LATEGEN Scenario Logic...');

// Create fresh isolated test directory
const testDir = path.resolve(process.cwd(), 'data/test-ap-lategen-tmp');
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
const sLateGen = engine.scenarios.ap_lategen_30;
assert.ok(sLateGen, 'ap_lategen_30 scenario must exist');
assert.strictEqual(sLateGen.name, 'AP-LATEGEN 30% (Gen 4 & 5 Runner Hunter)');
console.log('✅ Scenario ap_lategen_30 initialized correctly.');

// 2. Simulate 5 generations of token 'TEST_CYBER'
const symbol = 'TEST_CYBER';
const now = Date.now();

// Gen 1: Mint1
const sigGen1: WalletTradeSignal = {
  action: 'buy',
  mint: 'Mint1111111111111111111111111111111111111111',
  symbol,
  tokenName: symbol,
  tokenAmount: 1000,
  solAmount: 30,
  usdAmount: 2400,
  remainingHolding: 1000,
  priceUsd: 0.000030,
  txHash: 'tx_gen1',
  timestamp: Math.floor(now / 1000),
  isFirstBuy: true,
  isOpenOrClose: true
};
engine.handleTargetBuy(sigGen1, true);

// Verify Gen 1 is rejected by ap_lategen
const trackerGen1 = engine['net10Trackers']['ap_lategen_30']?.get(sigGen1.mint);
assert.ok(trackerGen1, 'Tracker must exist');
assert.strictEqual(trackerGen1.status, 'TERMINATED', 'Gen 1 must be TERMINATED / SKIPPED');
console.log('✅ Gen 1 rejected as expected.');

// Gen 2: Mint2 (5 minutes later)
const sigGen2: WalletTradeSignal = {
  ...sigGen1,
  mint: 'Mint2222222222222222222222222222222222222222',
  timestamp: Math.floor((now + 300_000) / 1000),
  txHash: 'tx_gen2'
};
engine.handleTargetBuy(sigGen2, true);
const trackerGen2 = engine['net10Trackers']['ap_lategen_30']?.get(sigGen2.mint);
assert.strictEqual(trackerGen2?.status, 'TERMINATED', 'Gen 2 must be TERMINATED / SKIPPED');
console.log('✅ Gen 2 rejected as expected.');

// Gen 3: Mint3 (10 minutes later)
const sigGen3: WalletTradeSignal = {
  ...sigGen1,
  mint: 'Mint3333333333333333333333333333333333333333',
  timestamp: Math.floor((now + 600_000) / 1000),
  txHash: 'tx_gen3'
};
engine.handleTargetBuy(sigGen3, true);
const trackerGen3 = engine['net10Trackers']['ap_lategen_30']?.get(sigGen3.mint);
assert.strictEqual(trackerGen3?.status, 'TERMINATED', 'Gen 3 must be TERMINATED / SKIPPED');
console.log('✅ Gen 3 rejected as expected.');

// Gen 4: Mint4 (15 minutes later) -> SWEET SPOT!
const sigGen4: WalletTradeSignal = {
  ...sigGen1,
  mint: 'Mint4444444444444444444444444444444444444444',
  timestamp: Math.floor((now + 900_000) / 1000),
  txHash: 'tx_gen4'
};
engine.handleTargetBuy(sigGen4, true);
const trackerGen4 = engine['net10Trackers']['ap_lategen_30']?.get(sigGen4.mint);
assert.strictEqual(trackerGen4?.status, 'PENDING_GRACE_WINDOW', 'Gen 4 must enter PENDING_GRACE_WINDOW');
assert.strictEqual(trackerGen4?.generation, 4, 'Gen 4 must be recognized as generation 4');
console.log('✅ Gen 4 correctly entered PENDING_GRACE_WINDOW!');

// Simulate Grace Window Completion at second 25 for Gen 4
engine.evaluateApLateGenEntry(sigGen4.mint, 'ap_lategen_30', 0.000045);
assert.strictEqual(trackerGen4?.status, 'ACTIVE_RIDING', 'Gen 4 must transition to ACTIVE_RIDING after Grace Window');
assert.strictEqual(trackerGen4?.hasEntered, true, 'hasEntered must be true');

// Verify open position created in ap_lategen_30
const posGen4 = sLateGen.openPositions.find(p => p.mint === sigGen4.mint);
assert.ok(posGen4, 'Open position must be created for Gen 4');
assert.strictEqual(posGen4.symbol, symbol);
console.log('✅ Gen 4 position opened successfully at price:', posGen4.avgEntryPriceUsd, 'tokens:', posGen4.tokens);

// Simulate Price Tick: +32% Gain (Hitting TP +30%)
const tpPrice = posGen4.avgEntryPriceUsd * 1.32;
engine.updatePriceTick(sigGen4.mint, tpPrice);

// Verify Take Profit triggered
assert.strictEqual(sLateGen.openPositions.length, 0, 'Position must be closed after hitting TP');
assert.strictEqual(sLateGen.closedTrades.length, 1, 'Trade must be in closedTrades');
const trade = sLateGen.closedTrades[0];
console.log('✅ Gen 4 Hit TP successfully! PnL: $' + trade.realizedPnlUsd.toFixed(2), 'Reason:', trade.exitReason);
assert.strictEqual(trade.isWin, true, 'Trade must be a WIN');
assert.ok(trade.realizedPnlUsd > 0, 'Realized PnL must be positive');

// Gen 5: Mint5 (20 minutes later) -> ALSO SWEET SPOT!
const sigGen5: WalletTradeSignal = {
  ...sigGen1,
  mint: 'Mint5555555555555555555555555555555555555555',
  timestamp: Math.floor((now + 1200_000) / 1000),
  txHash: 'tx_gen5'
};
engine.handleTargetBuy(sigGen5, true);
const trackerGen5 = engine['net10Trackers']['ap_lategen_30']?.get(sigGen5.mint);
assert.strictEqual(trackerGen5?.status, 'PENDING_GRACE_WINDOW', 'Gen 5 must enter PENDING_GRACE_WINDOW');
assert.strictEqual(trackerGen5?.generation, 5, 'Gen 5 must be recognized as generation 5');
console.log('✅ Gen 5 correctly accepted into PENDING_GRACE_WINDOW!');

// Gen 6: Mint6 (25 minutes later) -> BEYOND SWEET SPOT, MUST BE REJECTED!
const sigGen6: WalletTradeSignal = {
  ...sigGen1,
  mint: 'Mint6666666666666666666666666666666666666666',
  timestamp: Math.floor((now + 1500_000) / 1000),
  txHash: 'tx_gen6'
};
engine.handleTargetBuy(sigGen6, true);
const trackerGen6 = engine['net10Trackers']['ap_lategen_30']?.get(sigGen6.mint);
assert.strictEqual(trackerGen6?.status, 'TERMINATED', 'Gen 6 must be TERMINATED / SKIPPED');
console.log('✅ Gen 6 rejected as expected (Strictly Gen 4 & 5 only).');

// Clean up test dir
fs.rmSync(testDir, { recursive: true, force: true });

console.log('\n🎉 ALL AP-LATEGEN SCENARIO UNIT TESTS (GEN 1-3 REJECTED, GEN 4-5 ACCEPTED, GEN 6 REJECTED) PASSED PERFECTLY!\n');
process.exit(0);
