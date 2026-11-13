import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getQuotedUnitPriceUsd,
  matchTradeComparison
} from '../scripts/scorecard-trade-comparison.mjs';

test('derives BUY quote unit price from SOL input and token output', () => {
  const row = {
    type: 'AP_PAPER_QUOTE',
    request: { solUsd: 100 },
    quote: { inAmount: '1000000000', inDecimals: 9, outAmount: '2000000', outDecimals: 6 },
    ticket: { side: 'BUY' }
  };
  assert.equal(getQuotedUnitPriceUsd(row), 50);
});

test('derives SELL quote unit price from token input and SOL output', () => {
  const row = {
    type: 'AP_MONITOR_QUOTE',
    request: { solUsd: 100 },
    quote: { inAmount: '2000000', inDecimals: 6, outAmount: '1000000000', outDecimals: 9 },
    ticket: { side: 'SELL' }
  };
  assert.equal(getQuotedUnitPriceUsd(row), 50);
});

test('uses selected AP entry/exit quotes, tolerating entry timestamp skew but rejecting post-exit quotes', () => {
  const quotes = [
    { type: 'AP_PAPER_QUOTE', probe: 1, selected: false, request: { solUsd: 100 }, quote: { inAmount: '1000000000', inDecimals: 9, outAmount: '2000000', outDecimals: 6 }, ticket: { lane: 'L1', mint: 'mint-a', side: 'BUY', requestedAt: 990 } },
    { type: 'AP_PAPER_QUOTE', probe: 2, selected: true, request: { solUsd: 100 }, quote: { inAmount: '1000000000', inDecimals: 9, outAmount: '1000000', outDecimals: 6 }, ticket: { lane: 'L1', mint: 'mint-a', side: 'BUY', requestedAt: 1001 } },
    { type: 'AP_MONITOR_QUOTE', selected: false, request: { solUsd: 100 }, quote: { inAmount: '2000000', inDecimals: 6, outAmount: '1000000000', outDecimals: 9 }, ticket: { lane: 'L1', mint: 'mint-a', side: 'SELL', requestedAt: 1998 } },
    { type: 'AP_MONITOR_QUOTE', selected: true, request: { solUsd: 100 }, quote: { inAmount: '2000000', inDecimals: 6, outAmount: '1000000000', outDecimals: 9 }, ticket: { lane: 'L1', mint: 'mint-a', side: 'SELL', requestedAt: 1999 } },
    { type: 'AP_MONITOR_QUOTE', selected: true, request: { solUsd: 100 }, quote: { inAmount: '2000000', inDecimals: 6, outAmount: '2000000000', outDecimals: 9 }, ticket: { lane: 'L1', mint: 'mint-a', side: 'SELL', requestedAt: 2001 } },
    { type: 'AP_PAPER_QUOTE', request: { solUsd: 1 }, quote: { inAmount: '1', inDecimals: 0, outAmount: '1', outDecimals: 0 }, ticket: { lane: 'OTHER', mint: 'mint-a', side: 'BUY', requestedAt: 1000 } },
    { type: 'AP_PAPER_QUOTE', request: { solUsd: 1 }, quote: { inAmount: '1', inDecimals: 0, outAmount: '1', outDecimals: 0 }, ticket: { lane: 'L1', mint: 'other-mint', side: 'BUY', requestedAt: 1000 } }
  ];
  const result = matchTradeComparison({
    quotes,
    whaleEvents: [],
    lane: 'L1',
    mint: 'mint-a',
    openedAt: 1000,
    closedAt: 2000
  });
  assert.equal(result.apBuy.at, 1001);
  assert.equal(result.apBuy.priceUsd, 100);
  assert.equal(result.apSell.at, 1999);
  assert.equal(result.apSell.priceUsd, 50);
});

test('selects first observed whale BUY before AP entry and nearest prior SELL before exit', () => {
  const result = matchTradeComparison({
    quotes: [], lane: 'L1', mint: 'abcdefgh-token', openedAt: 200, closedAt: 500,
    whaleEvents: [
      { mintPrefix: 'abcdefgh', side: 'BUY', at: 100, priceUsd: 0.1 },
      { mintPrefix: 'abcdefgh', side: 'SELL', at: 300, priceUsd: 0.2 },
      { mintPrefix: 'abcdefgh', side: 'SELL', at: 450, priceUsd: 0.3 },
      { mintPrefix: 'abcdefgh', side: 'BUY', at: 480, priceUsd: 0.4 },
      { mintPrefix: 'different', side: 'BUY', at: 150, priceUsd: 9 }
    ]
  });
  assert.deepEqual(result.whaleBuy, { at: 100, priceUsd: 0.1, fullExit: false });
  assert.deepEqual(result.whaleSell, { at: 450, priceUsd: 0.3, fullExit: false });
});

test('returns null when no matched event or valid AMM quote exists', () => {
  const result = matchTradeComparison({ quotes: [], whaleEvents: [], lane: 'L1', mint: 'mint-a', openedAt: 1, closedAt: 2 });
  assert.deepEqual(result, { whaleBuy: null, apBuy: null, whaleSell: null, apSell: null });
  assert.equal(getQuotedUnitPriceUsd({ ticket: { side: 'BUY' }, quote: { inAmount: '0' } }), null);
});
