import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { MultiScenarioDryRunEngine } from '../src/multi-scenario-dryrun-engine.js';
import type { WalletTradeSignal } from '../src/wallet-follower-lane.js';

console.log('Testing AP-LATEGEN-MOON 100% Scenario Logic...');

// Create fresh isolated test directory
const testDir = path.resolve(process.cwd(), 'data/test-ap-lategen-moon-tmp');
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
const sMoon = engine.scenarios.ap_lategen_moon_100;
assert.ok(sMoon, 'ap_lategen_moon_100 scenario must exist');
assert.strictEqual(sMoon.name, 'AP-LATEGEN-MOON 100% (Gen 4-5 Moonshot Runner)');
console.log('✅ Scenario ap_lategen_moon_100 initialized correctly.');

// 2. Simulate generations of token 'TEST_MOON'
const symbol = 'TEST_MOON';
const now = Date.now();

// Gen 1: Mint1 -> Must be rejected
const sigGen1: WalletTradeSignal = {
  action: 'buy',
  mint: 'MoonMint1111111111111111111111111111111111',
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

const trackerGen1 = engine['net10Trackers']['ap_lategen_moon_100']?.get(sigGen1.mint);
assert.ok(trackerGen1, 'Tracker must exist');
assert.strictEqual(trackerGen1.status, 'TERMINATED', 'Gen 1 must be TERMINATED / SKIPPED');
console.log('✅ Gen 1 rejected as expected.');

// Gen 2 & 3: Mint2 & Mint3 -> Advance generation (jeda realistis 300s antar pool)
const t0 = Math.floor(now / 1000);
const sigGen2: WalletTradeSignal = { ...sigGen1, mint: 'MoonMint2222222222222222222222222222222222', txHash: 'tx_gen2', timestamp: t0 + 300 };
engine.handleTargetBuy(sigGen2, true);
const sigGen3: WalletTradeSignal = { ...sigGen1, mint: 'MoonMint3333333333333333333333333333333333', txHash: 'tx_gen3', timestamp: t0 + 600 };
engine.handleTargetBuy(sigGen3, true);

// Gen 4: Mint4 -> Must be accepted into PENDING_GRACE_WINDOW (jeda 300s >= 180s)
const sigGen4: WalletTradeSignal = {
  ...sigGen1,
  mint: 'MoonMint4444444444444444444444444444444444',
  priceUsd: 0.000040,
  txHash: 'tx_gen4',
  timestamp: t0 + 900
};
engine.handleTargetBuy(sigGen4, true);

const trackerGen4 = engine['net10Trackers']['ap_lategen_moon_100']?.get(sigGen4.mint);
assert.ok(trackerGen4, 'Tracker must exist');
assert.strictEqual(trackerGen4.status, 'PENDING_GRACE_WINDOW', 'Gen 4 must enter PENDING_GRACE_WINDOW');
console.log('✅ Gen 4 correctly accepted into PENDING_GRACE_WINDOW!');

// Evaluate Grace Window 25s completion for Gen 4
engine.evaluateApLateGenEntry(sigGen4.mint, 'ap_lategen_moon_100', 0.000045);
assert.strictEqual(trackerGen4.status, 'ACTIVE_RIDING', 'Gen 4 must enter ACTIVE_RIDING after Grace Window');

// Verify open position created in ap_lategen_moon_100
assert.strictEqual(sMoon.openPositions.length, 1, 'ap_lategen_moon_100 must have 1 open position');
const pos = sMoon.openPositions[0];
assert.strictEqual(pos.symbol, symbol);
console.log('✅ Position opened successfully in ap_lategen_moon_100 at price $', pos.avgEntryPriceUsd);

// 3. Test Profit Targets:
// Price rises +30% ($0.000045 -> $0.0000585) -> AP-LATEGEN 30% would exit, but MOON 100% must HOLD!
engine.evaluateApPrice(sMoon, pos, 0.0000585);
assert.strictEqual(sMoon.openPositions.length, 1, 'Position must remain open at +30% gain (Holding for +100% Moonshot)');
console.log('✅ At +30% gain, position is correctly HELD (not sold prematurely).');

// Price rises to +100% ($0.000045 -> $0.000090) -> Must trigger NET_TP_100%_FULL!
engine.evaluateApPrice(sMoon, pos, 0.000090);
assert.strictEqual(sMoon.openPositions.length, 0, 'Position must close at +100% gain');
assert.strictEqual(sMoon.closedTrades.length, 1, 'Trade must be closed');
assert.strictEqual(sMoon.wins, 1, 'Trade must be recorded as WIN');
assert.strictEqual(sMoon.closedTrades[0].exitReason, 'NET_TP_100%_FULL');
console.log('✅ At +100% gain, position is FULLY EXITED with NET_TP_100%_FULL! Realized PnL: +$', sMoon.realizedPnl.toFixed(2));

// 4. Test Gen 6 Rejection
// Advance to Gen 5 then Gen 6
const sigGen5: WalletTradeSignal = { ...sigGen1, mint: 'MoonMint5555555555555555555555555555555555', txHash: 'tx_gen5' };
engine.handleTargetBuy(sigGen5, true);
const sigGen6: WalletTradeSignal = { ...sigGen1, mint: 'MoonMint6666666666666666666666666666666666', txHash: 'tx_gen6' };
engine.handleTargetBuy(sigGen6, true);

const trackerGen6 = engine['net10Trackers']['ap_lategen_moon_100']?.get(sigGen6.mint);
assert.ok(trackerGen6, 'Tracker must exist');
assert.strictEqual(trackerGen6.status, 'TERMINATED', 'Gen 6 must be TERMINATED / SKIPPED');
console.log('✅ Gen 6 rejected as expected (Strictly Gen 4 & 5 only).');

// 4. Test Stop Loss (-20% requires 3 distinct ticks)
const sigSlToken: WalletTradeSignal = {
  ...sigGen1,
  symbol: 'TEST_SL',
  tokenName: 'TEST_SL',
  mint: 'MoonMintSL111111111111111111111111111111',
  priceUsd: 0.000100,
  txHash: 'tx_sl_token'
};
// Set token generation to 4
engine['tokenGenerations'].set('TEST_SL', { generation: 4, firstSeenAt: now, lastSeenAt: now, mint: sigSlToken.mint });
engine.handleTargetBuy(sigSlToken, true);
engine.evaluateApLateGenEntry(sigSlToken.mint, 'ap_lategen_moon_100', 0.000100);
assert.strictEqual(sMoon.openPositions.length, 1, 'Must have opened position for TEST_SL');
const slPos = sMoon.openPositions[0];

// Tick 1 at -22% ($0.000078 <= -20%) -> Breach count 1, should NOT exit yet
engine.evaluateApPrice(sMoon, slPos, 0.000078);
assert.strictEqual(sMoon.openPositions.length, 1, 'Tick 1 of drop must NOT trigger exit (requires 3 ticks)');
assert.strictEqual(slPos.slBreachCount, 1, 'slBreachCount must be 1');

// Tick 2 at -25% ($0.000075) -> Breach count 2, should NOT exit yet
engine.evaluateApPrice(sMoon, slPos, 0.000075);
assert.strictEqual(sMoon.openPositions.length, 1, 'Tick 2 of drop must NOT trigger exit (requires 3 ticks)');
assert.strictEqual(slPos.slBreachCount, 2, 'slBreachCount must be 2');

// Tick 3 at -28% ($0.000072) -> Breach count 3, MUST trigger STOP_LOSS_20%_ENTRY!
engine.evaluateApPrice(sMoon, slPos, 0.000072);
assert.strictEqual(sMoon.openPositions.length, 0, 'Tick 3 of drop MUST trigger stop loss exit');
const lastClosed = sMoon.closedTrades[0];
assert.strictEqual(lastClosed.exitReason, 'STOP_LOSS_20%_ENTRY');
assert.strictEqual(sMoon.losses, 1, 'Must record 1 loss');
console.log('✅ Stop Loss -20% requiring 3 distinct ticks verified perfectly.');

// 5. Test Hard Timeout 600s
const sigTimeoutToken: WalletTradeSignal = {
  ...sigGen1,
  symbol: 'TEST_TIMEOUT',
  tokenName: 'TEST_TIMEOUT',
  mint: 'MoonMintTO111111111111111111111111111111',
  priceUsd: 0.000100,
  txHash: 'tx_to_token'
};
engine['tokenGenerations'].set('TEST_TIMEOUT', { generation: 4, firstSeenAt: now, lastSeenAt: now, mint: sigTimeoutToken.mint });
engine.handleTargetBuy(sigTimeoutToken, true);
engine.evaluateApLateGenEntry(sigTimeoutToken.mint, 'ap_lategen_moon_100', 0.000100);
assert.strictEqual(sMoon.openPositions.length, 1, 'Must have opened position for TEST_TIMEOUT');
const toPos = sMoon.openPositions[0];

// Age = 300s -> Not timed out
toPos.openedAt = Date.now() - 300_000;
engine.evaluateApPrice(sMoon, toPos, 0.000105);
assert.strictEqual(sMoon.openPositions.length, 1, 'At 300s, 600s timeout must NOT trigger');

// Age = 601s -> Timed out!
toPos.openedAt = Date.now() - 601_000;
engine.evaluateApPrice(sMoon, toPos, 0.000105);
assert.strictEqual(sMoon.openPositions.length, 0, 'At 601s, 600s timeout MUST trigger');
const toClosed = sMoon.closedTrades[0];
assert.strictEqual(toClosed.exitReason, 'MAX_AGE_600S_TIMEOUT');
console.log('✅ Hard Timeout 600s verified perfectly.');

// Cleanup test dir
fs.rmSync(testDir, { recursive: true, force: true });

console.log('\n🎉 ALL AP-LATEGEN-MOON 100% UNIT TESTS PASSED FLAWLESSLY!\n');
process.exit(0);
