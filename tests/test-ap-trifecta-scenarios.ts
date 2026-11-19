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

// 7. Test DYNAMIC FOMO CAP (Whale Modal Besar vs Standar)
console.log('\n--- Testing Dynamic FOMO Cap Scenarios ---');

// Case A: 50 SOL Whale First Buy, Surge +100% (Cap mengembang ke 125% -> HARUS LOLOS ENTRY)
const sig50Sol: WalletTradeSignal = {
  action: 'buy',
  mint: 'Mint50SolWhale111111111111111111111111111111',
  symbol: 'WHALE50_TEST',
  tokenName: 'WHALE50_TEST',
  tokenAmount: 200000,
  solAmount: 50.0,
  usdAmount: 3750,
  remainingHolding: 200000,
  priceUsd: 0.000040,
  txHash: 'tx_50sol',
  timestamp: Math.floor(now / 1000),
  isFirstBuy: true,
  isOpenOrClose: true
};

engine['tokenGenerations'].set('WHALE50_TEST', {
  generation: 4,
  firstSeenAt: now,
  lastSeenAt: now,
  mints: [sig50Sol.mint]
});

engine.handleTargetBuy(sig50Sol, true);
engine['bundlerResearchTrackers'].set(sig50Sol.mint, {
  timer: null,
  sampleCount: 4,
  firstSeenAt: now,
  prevBundlerPct: 0.0,
  active: true,
  failureCount: 0,
  nextPollAt: 0,
  holdersHistory: [
    { holders: 15, timestamp: now },
    { holders: 25, timestamp: now + 20000 } // Inflow = +10 (<= 25)
  ]
} as any);

const entryPrice50Sol = 0.000080; // +100% surge dari firstPrice 0.000040
engine.evaluateApTrifectaEntry(sig50Sol.mint, 'ap_trifecta_lategen_30', entryPrice50Sol);

const tracker50Sol = engine['net10Trackers']['ap_trifecta_lategen_30']?.get(sig50Sol.mint);
assert.strictEqual(tracker50Sol?.status, 'ACTIVE_RIDING', 'Whale 50 SOL dengan surge +100% harus LOLOS via Dynamic Cap (125%)');
console.log('✅ Test Dynamic Cap 50 SOL PASSED: Surge +100% lolos (Cap: 125%).');

// Case B: 15 SOL Whale First Buy, Surge +70% (Cap tetap 50% kaku -> HARUS DITOLAK REJECT_FOMO_CAP)
const sig15Sol: WalletTradeSignal = {
  action: 'buy',
  mint: 'Mint15SolWhale111111111111111111111111111111',
  symbol: 'WHALE15_TEST',
  tokenName: 'WHALE15_TEST',
  tokenAmount: 50000,
  solAmount: 15.0,
  usdAmount: 1125,
  remainingHolding: 50000,
  priceUsd: 0.000040,
  txHash: 'tx_15sol',
  timestamp: Math.floor(now / 1000),
  isFirstBuy: true,
  isOpenOrClose: true
};

engine['tokenGenerations'].set('WHALE15_TEST', {
  generation: 4,
  firstSeenAt: now,
  lastSeenAt: now,
  mints: [sig15Sol.mint]
});

engine.handleTargetBuy(sig15Sol, true);
engine['bundlerResearchTrackers'].set(sig15Sol.mint, {
  timer: null,
  sampleCount: 4,
  firstSeenAt: now,
  prevBundlerPct: 0.0,
  active: true,
  failureCount: 0,
  nextPollAt: 0,
  holdersHistory: [
    { holders: 15, timestamp: now },
    { holders: 25, timestamp: now + 20000 }
  ]
} as any);

const entryPrice15Sol = 0.000068; // +70% surge dari firstPrice 0.000040
engine.evaluateApTrifectaEntry(sig15Sol.mint, 'ap_trifecta_lategen_30', entryPrice15Sol);

const tracker15Sol = engine['net10Trackers']['ap_trifecta_lategen_30']?.get(sig15Sol.mint);
assert.strictEqual(tracker15Sol?.status, 'TERMINATED', 'Whale 15 SOL dengan surge +70% harus DITOLAK (Cap tetap 50%)');
console.log('✅ Test Dynamic Cap 15 SOL PASSED: Surge +70% ditolak pada Base Cap 50%.');

// Case C: 50 SOL Whale First Buy, Surge +100%, TETAPI Whale Dump (remRatio < 0.70 -> HARUS DITOLAK)
const sig50Dump: WalletTradeSignal = {
  action: 'buy',
  mint: 'Mint50Dump111111111111111111111111111111111',
  symbol: 'WHALE50_DUMP',
  tokenName: 'WHALE50_DUMP',
  tokenAmount: 200000,
  solAmount: 50.0,
  usdAmount: 3750,
  remainingHolding: 200000,
  priceUsd: 0.000040,
  txHash: 'tx_50dump',
  timestamp: Math.floor(now / 1000),
  isFirstBuy: true,
  isOpenOrClose: true
};

engine['tokenGenerations'].set('WHALE50_DUMP', {
  generation: 4,
  firstSeenAt: now,
  lastSeenAt: now,
  mints: [sig50Dump.mint]
});

engine.handleTargetBuy(sig50Dump, true);
const tracker50Dump = engine['net10Trackers']['ap_trifecta_lategen_30']?.get(sig50Dump.mint);
if (tracker50Dump) {
  // Simulasi whale jualan 60% muatannya
  tracker50Dump.whaleRemainingHolding = 80000; // 80k / 200k = 40% < 70% min retention
}

engine.evaluateApTrifectaEntry(sig50Dump.mint, 'ap_trifecta_lategen_30', 0.000080);
assert.strictEqual(tracker50Dump?.status, 'TERMINATED', 'Whale 50 SOL yang dump harus DITOLAK seketika (Zero Exit Guard)');
console.log('✅ Test Whale Dump Guard PASSED: Whale 50 SOL buang muatan langsung ditolak.');

// Case D: 50 SOL Whale First Buy, Surge +140% (Melebihi Max Ceiling 130% -> HARUS DITOLAK)
const sig50Pucuk: WalletTradeSignal = {
  action: 'buy',
  mint: 'Mint50Pucuk11111111111111111111111111111111',
  symbol: 'WHALE50_PUCUK',
  tokenName: 'WHALE50_PUCUK',
  tokenAmount: 200000,
  solAmount: 50.0,
  usdAmount: 3750,
  remainingHolding: 200000,
  priceUsd: 0.000040,
  txHash: 'tx_50pucuk',
  timestamp: Math.floor(now / 1000),
  isFirstBuy: true,
  isOpenOrClose: true
};

engine['tokenGenerations'].set('WHALE50_PUCUK', {
  generation: 4,
  firstSeenAt: now,
  lastSeenAt: now,
  mints: [sig50Pucuk.mint]
});

engine.handleTargetBuy(sig50Pucuk, true);
engine['bundlerResearchTrackers'].set(sig50Pucuk.mint, {
  timer: null,
  sampleCount: 4,
  firstSeenAt: now,
  prevBundlerPct: 0.0,
  active: true,
  failureCount: 0,
  nextPollAt: 0,
  holdersHistory: [
    { holders: 15, timestamp: now },
    { holders: 25, timestamp: now + 20000 }
  ]
} as any);

const entryPrice50Pucuk = 0.000098; // +145% surge (> 130% ceiling)
engine.evaluateApTrifectaEntry(sig50Pucuk.mint, 'ap_trifecta_lategen_30', entryPrice50Pucuk);

const tracker50Pucuk = engine['net10Trackers']['ap_trifecta_lategen_30']?.get(sig50Pucuk.mint);
assert.strictEqual(tracker50Pucuk?.status, 'TERMINATED', 'Whale 50 SOL dengan surge +145% harus DITOLAK (> 130% Ceiling)');
console.log('✅ Test Max Ceiling 130% PASSED: Surge +145% ditolak demi cegah pucuk ekstrem.');

// 8. Test ANTI-RAPID-FIRE MACHINEGUN FILTER (Jeda re-deploy < 180s)
console.log('\n--- Testing Anti-Rapid Fire & Dead Pool Safeguards ---');

const sigRapidSpam: WalletTradeSignal = {
  action: 'buy',
  mint: 'MintRapidSpam1111111111111111111111111111111',
  symbol: 'RAPID_SPAM',
  tokenName: 'RAPID_SPAM',
  tokenAmount: 100000,
  solAmount: 25.0,
  usdAmount: 2000,
  remainingHolding: 100000,
  priceUsd: 0.000040,
  txHash: 'tx_rapid_spam',
  timestamp: Math.floor(now / 1000),
  isFirstBuy: true,
  isOpenOrClose: true
};

// Set token generation state with rapid-fire gap: 60s (< 180s)
engine['tokenGenerations'].set('RAPID_SPAM', {
  generation: 4,
  firstSeenAt: now - 60000,
  lastSeenAt: now,
  lastDeployAt: now,
  lastGapSec: 60, // 🚨 Jeda hanya 60 detik!
  lastMint: sigRapidSpam.mint,
  mints: [sigRapidSpam.mint]
});

engine.handleTargetBuy(sigRapidSpam, true);
const trackerLateGenRapid = engine['net10Trackers']['ap_trifecta_lategen_30']?.get(sigRapidSpam.mint);
const trackerAllGenRapid = engine['net10Trackers']['ap_trifecta_allgen_30']?.get(sigRapidSpam.mint);

assert.strictEqual(trackerLateGenRapid?.status, 'TERMINATED', 'Rapid-fire spam (gap 60s < 180s) harus TERMINATED di LateGen');
assert.strictEqual(trackerAllGenRapid?.status, 'TERMINATED', 'Rapid-fire spam (gap 60s < 180s) harus TERMINATED di AllGen');
console.log('✅ Test Anti-Rapid Fire PASSED: Token re-deploy dalam 60s (< 180s) sukses ditolak!');

// 9. Test ANTI-FROZEN LIQUIDITY (Inflow < 5 dalam grace window)
const sigFrozenPool: WalletTradeSignal = {
  action: 'buy',
  mint: 'MintFrozenPool111111111111111111111111111111',
  symbol: 'FROZEN_POOL',
  tokenName: 'FROZEN_POOL',
  tokenAmount: 100000,
  solAmount: 25.0,
  usdAmount: 2000,
  remainingHolding: 100000,
  priceUsd: 0.000040,
  txHash: 'tx_frozen',
  timestamp: Math.floor(now / 1000),
  isFirstBuy: true,
  isOpenOrClose: true
};

engine['tokenGenerations'].set('FROZEN_POOL', {
  generation: 4,
  firstSeenAt: now - 600000,
  lastSeenAt: now,
  lastDeployAt: now,
  lastGapSec: 600, // Jeda aman 10 menit
  lastMint: sigFrozenPool.mint,
  mints: [sigFrozenPool.mint]
});

engine.handleTargetBuy(sigFrozenPool, true);
// Mock holders history: Inflow mati kutu (20 -> 22, delta +2 < +5)
engine['bundlerResearchTrackers'].set(sigFrozenPool.mint, {
  timer: null,
  sampleCount: 4,
  firstSeenAt: now,
  prevBundlerPct: 0.0,
  active: true,
  failureCount: 0,
  nextPollAt: 0,
  holdersHistory: [
    { holders: 20, timestamp: now },
    { holders: 22, timestamp: now + 20000 } // Inflow = +2 (< 5)
  ]
} as any);

engine.evaluateApTrifectaEntry(sigFrozenPool.mint, 'ap_trifecta_lategen_30', 0.000045);
const trackerFrozen = engine['net10Trackers']['ap_trifecta_lategen_30']?.get(sigFrozenPool.mint);
assert.strictEqual(trackerFrozen?.status, 'TERMINATED', 'Frozen pool (inflow +2 < +5) harus TERMINATED (REJECT_FROZEN_LIQUIDITY)');
console.log('✅ Test Anti-Frozen Liquidity PASSED: Token dengan inflow mati kutu (+2 < +5) sukses ditolak!');

// 10. Test ANTI-LOW LIQUIDITY (Holders < 15)
const sigLowLiq: WalletTradeSignal = {
  action: 'buy',
  mint: 'MintLowLiq111111111111111111111111111111111',
  symbol: 'LOW_LIQ',
  tokenName: 'LOW_LIQ',
  tokenAmount: 100000,
  solAmount: 25.0,
  usdAmount: 2000,
  remainingHolding: 100000,
  priceUsd: 0.000040,
  txHash: 'tx_low_liq',
  timestamp: Math.floor(now / 1000),
  isFirstBuy: true,
  isOpenOrClose: true
};

engine['tokenGenerations'].set('LOW_LIQ', {
  generation: 4,
  firstSeenAt: now - 600000,
  lastSeenAt: now,
  lastDeployAt: now,
  lastGapSec: 600,
  lastMint: sigLowLiq.mint,
  mints: [sigLowLiq.mint]
});

engine.handleTargetBuy(sigLowLiq, true);
// Mock holders history: Holders total < 15
engine['bundlerResearchTrackers'].set(sigLowLiq.mint, {
  timer: null,
  sampleCount: 4,
  firstSeenAt: now,
  prevBundlerPct: 0.0,
  active: true,
  failureCount: 0,
  nextPollAt: 0,
  holdersHistory: [
    { holders: 5, timestamp: now },
    { holders: 12, timestamp: now + 20000 } // currentHolders = 12 (< 15)
  ]
} as any);

engine.evaluateApTrifectaEntry(sigLowLiq.mint, 'ap_trifecta_lategen_30', 0.000045);
const trackerLowLiq = engine['net10Trackers']['ap_trifecta_lategen_30']?.get(sigLowLiq.mint);
assert.strictEqual(trackerLowLiq?.status, 'TERMINATED', 'Low liquidity pool (holders 12 < 15) harus TERMINATED');
console.log('✅ Test Anti-Low Liquidity PASSED: Token dengan holders 12 (< 15) sukses ditolak!');

// 11. Cleanup test dir
fs.rmSync(testDir, { recursive: true, force: true });
console.log('\n🎉 ALL AP-TRIFECTA & DYNAMIC FOMO CAP TESTS PASSED SUCCESSFULLY!');
process.exit(0);
