import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { MultiScenarioDryRunEngine } from '../src/multi-scenario-dryrun-engine.js';
import type { WalletTradeSignal } from '../src/wallet-follower-lane.js';

console.log('Testing AP-TRIFECTA Scenarios (LateGen & AllGen Confluence)...');

// 1. Create fresh isolated test directory
const testDir = path.resolve(process.cwd(), 'data/test-ap-trifecta-tmp');
if (fs.existsSync(testDir)) {
  fs.rmSync(testDir, { recursive: true, force: true });
}
fs.mkdirSync(testDir, { recursive: true });

// 2. Initialize engine
const engine = new MultiScenarioDryRunEngine(testDir);
engine.startBundlerResearchTracker = () => {};
engine.queryGmgnTokenStatRaw = async () => null;
engine.bundlerResolver = async () => null;

// Mock paper execution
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

// 3. Verify scenario existence
const sLateGen = engine.scenarios.ap_trifecta_lategen_30;
const sAllGen = engine.scenarios.ap_trifecta_allgen_30;

assert.ok(sLateGen, 'ap_trifecta_lategen_30 scenario must exist');
assert.ok(sAllGen, 'ap_trifecta_allgen_30 scenario must exist');
console.log('✅ Skenario ap_trifecta_lategen_30 terinisialisasi:', sLateGen.name);
console.log('✅ Skenario ap_trifecta_allgen_30 terinisialisasi:', sAllGen.name);

const now = Date.now();

// 4. Test Token Gen 1 (Harus Ditolak LateGen, Diterima AllGen)
const sigGen1: WalletTradeSignal = {
  action: 'buy',
  mint: 'MintGen11111111111111111111111111111111111111',
  symbol: 'GEN1_TEST',
  tokenName: 'GEN1_TEST',
  tokenAmount: 50000,
  solAmount: 20,
  usdAmount: 1600,
  remainingHolding: 50000,
  priceUsd: 0.000030,
  txHash: 'tx_gen1',
  timestamp: Math.floor(now / 1000),
  isFirstBuy: true,
  isOpenOrClose: true
};

engine.handleTargetBuy(sigGen1, true);

const trackerLateGen1 = engine['net10Trackers']['ap_trifecta_lategen_30']?.get(sigGen1.mint);
const trackerAllGen1 = engine['net10Trackers']['ap_trifecta_allgen_30']?.get(sigGen1.mint);

assert.strictEqual(trackerLateGen1?.status, 'TERMINATED', 'Gen 1 harus TERMINATED di ap_trifecta_lategen');
assert.strictEqual(trackerAllGen1?.status, 'PENDING_GRACE_WINDOW', 'Gen 1 harus masuk PENDING_GRACE_WINDOW di ap_trifecta_allgen');
console.log('✅ Test Gating Gen 1 PASSED: Ditolak di LateGen, Diterima di AllGen.');

// 5. Test Token Gen 4 (Harus Diterima oleh Keduanya!)
const sigGen4: WalletTradeSignal = {
  action: 'buy',
  mint: 'MintGen44444444444444444444444444444444444444',
  symbol: 'GEN4_TEST',
  tokenName: 'GEN4_TEST',
  tokenAmount: 80000,
  solAmount: 25,
  usdAmount: 2000,
  remainingHolding: 80000,
  priceUsd: 0.000040,
  txHash: 'tx_gen4',
  timestamp: Math.floor(now / 1000),
  isFirstBuy: true,
  isOpenOrClose: true
};

// Set token generation state
engine['tokenGenerations'].set('GEN4_TEST', {
  generation: 4,
  firstSeenAt: now,
  lastSeenAt: now,
  mints: [sigGen4.mint]
});

engine.handleTargetBuy(sigGen4, true);

const trackerLateGen4 = engine['net10Trackers']['ap_trifecta_lategen_30']?.get(sigGen4.mint);
const trackerAllGen4 = engine['net10Trackers']['ap_trifecta_allgen_30']?.get(sigGen4.mint);

assert.strictEqual(trackerLateGen4?.status, 'PENDING_GRACE_WINDOW', 'Gen 4 harus PENDING_GRACE_WINDOW di LateGen');
assert.strictEqual(trackerAllGen4?.status, 'PENDING_GRACE_WINDOW', 'Gen 4 harus PENDING_GRACE_WINDOW di AllGen');
console.log('✅ Test Gating Gen 4 PASSED: Keduanya masuk PENDING_GRACE_WINDOW.');

// 6. Test Konfirmasi Entry (Simulasi 20s dengan Surge +15%, Whale Retain 100%, Inflow 10)
// Pasang mock bundler research tracker
engine['bundlerResearchTrackers'].set(sigGen4.mint, {
  timer: null,
  sampleCount: 4,
  firstSeenAt: now,
  prevBundlerPct: 1.5,
  active: true,
  failureCount: 0,
  nextPollAt: 0,
  holdersHistory: [
    { holders: 20, timestamp: now },
    { holders: 30, timestamp: now + 20000 } // Inflow = +10 (<= 25)
  ]
} as any);

const entryPrice = 0.000046; // +15% surge (antaraf +5% s.d. +50%)
engine.evaluateApTrifectaEntry(sigGen4.mint, 'ap_trifecta_lategen_30', entryPrice);
engine.evaluateApTrifectaEntry(sigGen4.mint, 'ap_trifecta_allgen_30', entryPrice);

assert.strictEqual(trackerLateGen4?.status, 'ACTIVE_RIDING', 'Gen 4 harus ACTIVE_RIDING di LateGen');
assert.strictEqual(trackerAllGen4?.status, 'ACTIVE_RIDING', 'Gen 4 harus ACTIVE_RIDING di AllGen');

assert.strictEqual(sLateGen.openPositions.length, 1, 'LateGen harus memiliki 1 open position');
assert.strictEqual(sAllGen.openPositions.length, 1, 'AllGen harus memiliki 1 open position');

console.log('✅ Test Confluence Entry PASSED: Posisi berhasil dibuka di kedua skenario!');
console.log('   - LateGen Posisi:', sLateGen.openPositions[0].symbol, 'CostBasis:', sLateGen.openPositions[0].costBasisUsd);
console.log('   - AllGen Posisi :', sAllGen.openPositions[0].symbol, 'CostBasis:', sAllGen.openPositions[0].costBasisUsd);

// 7. Cleanup test dir
fs.rmSync(testDir, { recursive: true, force: true });
console.log('\n🎉 ALL AP-TRIFECTA UNIT TESTS PASSED SUCCESSFULLY!');
