import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

// Load known Tier 1, Tier 2, Tier 3, Tier 4 wallets from census
const DEV_WALLET = 'CM6dzYKMru3ewtoR737ZyesGfyFobc5tA9AJKYYrHCpG';
const MM_WALLET = 'F393sG5z8sjAWMTehMnpPizNKfkTYMoieXuYQRwrXyUk';

// Load census file
const censusFile = '/home/bbliong/.gemini/antigravity-cli/brain/099caba4-edb8-40f1-9327-59eed1b58aa6/.system_generated/steps/12124/output.txt';
const censusText = fs.readFileSync(censusFile, 'utf8');

const coreBundlers = new Set<string>(); // Tier 3 (muncul >= 4 token)
const rotationalBundlers = new Set<string>(); // Tier 4 (muncul 1-3 token)

const walletBlocks = censusText.split(/\[#\d+\]\s+/).slice(1);
for (const block of walletBlocks) {
  const matchAddr = block.match(/^([1-9A-HJ-NP-za-km-z]{32,44})/);
  if (!matchAddr) continue;
  const addr = matchAddr[1];
  if (addr === DEV_WALLET || addr === MM_WALLET) continue;

  const matchTokens = block.match(/Muncul di (\d+) token/);
  const count = matchTokens ? parseInt(matchTokens[1], 10) : 0;
  if (count >= 4) {
    coreBundlers.add(addr);
  } else {
    rotationalBundlers.add(addr);
  }
}

console.log(`Loaded Core Bundlers (Tier 3): ${coreBundlers.size} wallets`);
console.log(`Loaded Rotational Bundlers (Tier 4): ${rotationalBundlers.size} wallets`);

// Load trades from data/follower-flash/trades.jsonl
const tradesFile = '/home/bbliong/project/crypto-bot/data/follower-flash/trades.jsonl';
const tradesLines = fs.readFileSync(tradesFile, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);

const tokenTradesMap = new Map<string, any>();
for (const t of tradesLines) {
  if (!tokenTradesMap.has(t.mint)) {
    tokenTradesMap.set(t.mint, {
      mint: t.mint,
      symbol: t.symbol,
      entryTime: t.entryTime,
      lanes: {}
    });
  }
  const item = tokenTradesMap.get(t.mint);
  item.lanes[t.laneId || 'single'] = t;
}

console.log(`Total unique tokens from trades.jsonl: ${tokenTradesMap.size}`);

async function main() {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9223');
  const ctx = browser.contexts()[0];
  const page = ctx.pages().find(p => p.url().includes('gmgn.ai')) || ctx.pages()[0];

  // Target tokens: tokens that have 3 lanes (the ones tested today)
  const tokensToAnalyze: any[] = [];
  for (const [mint, data] of tokenTradesMap.entries()) {
    if (data.lanes.lane1 || data.lanes.lane2 || data.lanes.lane3) {
      tokensToAnalyze.push(data);
    }
  }

  console.log(`Analyzing ${tokensToAnalyze.length} tokens with 3-lane execution...`);

  // Also get dev activities to measure exact Add and Remove timing
  const devActs = await page.evaluate(async (dev) => {
    try {
      const res = await fetch(`https://gmgn.ai/vas/api/v1/wallet_activity/sol?wallet=${dev}&type=add&type=remove&limit=60`);
      return await res.json();
    } catch {
      return null;
    }
  }, DEV_WALLET);

  const actList = devActs?.data?.activities || [];
  const tokenDevTiming = new Map<string, { addTime?: number; remTime?: number; rugDelaySec?: number }>();
  for (const a of actList) {
    const mint = a.token?.address;
    if (!mint) continue;
    if (!tokenDevTiming.has(mint)) tokenDevTiming.set(mint, {});
    const timing = tokenDevTiming.get(mint)!;
    if (a.event_type === 'add' && !timing.addTime) timing.addTime = a.timestamp;
    if (a.event_type === 'remove' && !timing.remTime) timing.remTime = a.timestamp;
  }
  for (const timing of tokenDevTiming.values()) {
    if (timing.addTime && timing.remTime) {
      timing.rugDelaySec = timing.remTime - timing.addTime;
    }
  }

  const results: any[] = [];

  for (let i = 0; i < tokensToAnalyze.length; i++) {
    const item = tokensToAnalyze[i];
    const mint = item.mint;
    const sym = item.symbol;

    console.log(`[${i + 1}/${tokensToAnalyze.length}] Fetching on-chain & GMGN data for ${sym} (${mint.slice(0, 8)}...)...`);

    const data = await page.evaluate(async (m) => {
      try {
        const [rHolders, rBundler, rTrades] = await Promise.all([
          fetch(`/vas/api/v1/token_holders/sol/${m}?limit=30`).then(r => r.json()).catch(() => null),
          fetch(`/api/v1/token_bundler_stat/sol/${m}`).then(r => r.json()).catch(() => null),
          fetch(`/vas/api/v1/token_trades/sol/${m}?limit=100`).then(r => r.json()).catch(() => null)
        ]);
        return {
          holders: rHolders?.data?.list || [],
          bundlerStat: rBundler?.data || null,
          trades: rTrades?.data?.history || []
        };
      } catch (e) {
        return { holders: [], bundlerStat: null, trades: [] };
      }
    }, mint);

    // 1. Calculate holding shares
    let devPct = 0;
    let mmPct = 0;
    let coreBundlersCount = 0;
    let coreBundlersPct = 0;
    let rotBundlersCount = 0;
    let rotBundlersPct = 0;
    let otherBundlersPct = 0;

    for (const h of data.holders) {
      const addr = h.address;
      const pct = (Number(h.amount_percentage) || 0) * 100;
      if (addr === DEV_WALLET) {
        devPct += pct;
      } else if (addr === MM_WALLET) {
        mmPct += pct;
      } else if (coreBundlers.has(addr)) {
        coreBundlersCount++;
        coreBundlersPct += pct;
      } else if (rotationalBundlers.has(addr)) {
        rotBundlersCount++;
        rotBundlersPct += pct;
      } else {
        const tags = Array.isArray(h.tags) ? h.tags.map(String) : [];
        if (tags.includes('bundler') || tags.includes('creator')) {
          otherBundlersPct += pct;
        }
      }
    }

    const totalInsiderPct = devPct + mmPct + coreBundlersPct + rotBundlersPct + otherBundlersPct;

    // 2. Timing and Rugpull
    const timing = tokenDevTiming.get(mint);
    let rugDelaySec: number | null = null;
    if (timing?.rugDelaySec) {
      rugDelaySec = timing.rugDelaySec;
    } else {
      // Check from lane exit reason if DEV_EARLY_REMOVE
      for (const laneKey of ['lane1', 'lane2', 'lane3']) {
        const l = item.lanes[laneKey];
        if (l && l.exitReason === 'DEV_EARLY_REMOVE') {
          rugDelaySec = l.elapsedSeconds;
          break;
        }
      }
    }

    // 3. Price Trajectory from trades
    const tradeList = (data.trades || []).filter((x: any) => x.price_usd && Number(x.price_usd) > 0);
    tradeList.sort((a: any, b: any) => (a.timestamp || 0) - (b.timestamp || 0));

    let t0 = tradeList.length > 0 ? tradeList[0].timestamp : Math.floor(item.entryTime / 1000);
    const priceTrajectory: Record<string, number> = {};
    const checkSeconds = [0, 5, 10, 15, 18, 20, 25, 30, 40, 50];

    const l1EntryPrice = item.lanes.lane1?.entryPriceUsd || (tradeList.length > 0 ? Number(tradeList[0].price_usd) : 0);
    priceTrajectory['0s'] = l1EntryPrice;

    for (const sec of checkSeconds) {
      if (sec === 0) continue;
      const targetTs = t0 + sec;
      const validTrades = tradeList.filter((x: any) => x.timestamp <= targetTs);
      if (validTrades.length > 0) {
        priceTrajectory[`${sec}s`] = Number(validTrades[validTrades.length - 1].price_usd);
      }
    }

    results.push({
      symbol: sym,
      mint,
      entryTime: item.entryTime,
      devPct: Number(devPct.toFixed(2)),
      mmPct: Number(mmPct.toFixed(2)),
      coreBundlersCount,
      coreBundlersPct: Number(coreBundlersPct.toFixed(2)),
      rotBundlersCount,
      rotBundlersPct: Number(rotBundlersPct.toFixed(2)),
      totalInsiderPct: Number(totalInsiderPct.toFixed(2)),
      bundlerReportedRatio: Number(data.bundlerStat?.bundler_hold_ratio || 0),
      rugDelaySec,
      lane1: item.lanes.lane1 ? {
        win: item.lanes.lane1.pnlPercent > 0,
        pnlPercent: item.lanes.lane1.pnlPercent,
        pnlUsd: item.lanes.lane1.pnlUsd,
        elapsed: item.lanes.lane1.elapsedSeconds,
        exitReason: item.lanes.lane1.exitReason
      } : null,
      lane2: item.lanes.lane2 ? {
        win: item.lanes.lane2.pnlPercent > 0,
        pnlPercent: item.lanes.lane2.pnlPercent,
        pnlUsd: item.lanes.lane2.pnlUsd,
        elapsed: item.lanes.lane2.elapsedSeconds,
        exitReason: item.lanes.lane2.exitReason
      } : null,
      lane3: item.lanes.lane3 ? {
        win: item.lanes.lane3.pnlPercent > 0,
        pnlPercent: item.lanes.lane3.pnlPercent,
        pnlUsd: item.lanes.lane3.pnlUsd,
        elapsed: item.lanes.lane3.elapsedSeconds,
        exitReason: item.lanes.lane3.exitReason
      } : null,
      priceTrajectory
    });

    await new Promise(r => setTimeout(r, 200));
  }

  const outPath = '/home/bbliong/project/crypto-bot/data/follower-flash/syndicate-crosscheck-report.json';
  fs.writeFileSync(outPath, JSON.stringify(results, null, 2), 'utf8');
  console.log(`\nSuccessfully analyzed ${results.length} tokens! Saved report to ${outPath}`);
}

main().catch(console.error);
