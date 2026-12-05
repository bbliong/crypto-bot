import WebSocket from 'ws';
import fs from 'fs';

async function cdpEval(expr) {
  const tabsRes = await fetch('http://127.0.0.1:9223/json');
  const tabs = await tabsRes.json();
  const pageTab = tabs.find(t => t.type === 'page' && t.url.includes('gmgn.ai'));
  if (!pageTab) throw new Error('No GMGN tab found');

  return new Promise((resolve, reject) => {
    const ws = new WebSocket(pageTab.webSocketDebuggerUrl);
    ws.on('open', () => {
      ws.send(JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: {
          expression: expr,
          awaitPromise: true,
          returnByValue: true
        }
      }));
    });
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.id === 1) {
        ws.close();
        if (msg.result?.exceptionDetails) {
          reject(new Error(JSON.stringify(msg.result.exceptionDetails)));
        } else {
          resolve(msg.result?.result?.value);
        }
      }
    });
    ws.on('error', reject);
  });
}

async function main() {
  const live = JSON.parse(fs.readFileSync('data/dryrun-3scenarios-live.json', 'utf8'));
  const smTrades = live.ap_smartmoney_convergence_30.closedTrades.slice(-25); // last 25 trades

  console.log(`Auditing last ${smTrades.length} trades with GMGN Indicators via CDP...`);

  const testList = smTrades.map(t => ({
    symbol: t.tokenSymbol || t.symbol,
    mint: t.mint,
    pnl: t.realizedPnlUsd,
    roi: t.roiPct,
    isWin: t.isWin || t.roiPct > 0
  }));

  const expr = `(async () => {
    const list = ${JSON.stringify(testList)};
    const audit = [];
    for (const t of list) {
      try {
        const rDev = await (await fetch('/api/v1/token_dev_info/sol/' + t.mint)).json();
        const rTrader = await (await fetch('/vas/api/v1/token_trader_stat/sol/' + t.mint)).json();
        const rStat = await (await fetch('/api/v1/token_stat/sol/' + t.mint)).json();

        const dev = rDev.data || {};
        const trader = rTrader.data || {};
        const stat = rStat.data || {};

        audit.push({
          symbol: t.symbol,
          mint: t.mint,
          pnl: t.pnl,
          roi: t.roi,
          isWin: t.isWin,
          twitterRenames: dev.twitter_name_change_history?.length || 0,
          devStatus: dev.creator_token_status,
          top10Rate: dev.top_10_holder_rate,
          bluechipCount: trader.bluechip_owner_count || 0,
          insiderCount: trader.insider_count || 0,
          bundlerCount: trader.bundler_count || 0,
          sniperCount: trader.sniper_count || 0,
          freshCount: trader.fresh_wallet_count || 0,
          smartDegenCount: trader.smart_degen_count || 0,
          isWash: stat.is_wash_trading || false,
          ratRate: stat.rat_trader_amount_rate || 0
        });
      } catch (e) {
        audit.push({ symbol: t.symbol, mint: t.mint, error: e.message });
      }
    }
    return audit;
  })()`;

  const results = await cdpEval(expr);
  console.log("\n=========================================================================================================");
  console.log(String("Symbol").padEnd(10) + " | " + 
              String("Outcome").padEnd(12) + " | " +
              String("Twitter Renames").padEnd(16) + " | " +
              String("Dev Status").padEnd(14) + " | " +
              String("Bluechip").padEnd(9) + " | " +
              String("Insiders").padEnd(9) + " | " +
              String("Bundlers").padEnd(9) + " | " +
              String("Snipers").padEnd(8));
  console.log("---------------------------------------------------------------------------------------------------------");

  let preventedLosses = 0;
  let falseRejections = 0;

  for (const r of results) {
    if (r.error) continue;
    const outcome = `${r.isWin ? 'WIN ' : 'LOSS'} (${r.roi > 0 ? '+' : ''}${r.roi.toFixed(1)}%)`;
    console.log(
      r.symbol.padEnd(10) + " | " +
      outcome.padEnd(12) + " | " +
      String(r.twitterRenames).padEnd(16) + " | " +
      String(r.devStatus || '-').padEnd(14) + " | " +
      String(r.bluechipCount).padEnd(9) + " | " +
      String(r.insiderCount).padEnd(9) + " | " +
      String(r.bundlerCount).padEnd(9) + " | " +
      String(r.sniperCount).padEnd(8)
    );

    // Filter rule: If twitterRenames > 0, reject!
    if (r.twitterRenames > 0) {
      if (!r.isWin) preventedLosses += Math.abs(r.pnl);
      else falseRejections += r.pnl;
    }
  }

  console.log(`\nAudit Summary:`);
  console.log(`Prevented loss by blocking serial rename devs: $${preventedLosses.toFixed(2)} USD`);
}

main().catch(console.error);
