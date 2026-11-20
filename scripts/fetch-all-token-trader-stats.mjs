import http from 'http';
import WebSocket from 'ws';
import fs from 'fs';

// Read all unique tokens from live store
const rawData = JSON.parse(fs.readFileSync("data/dryrun-3scenarios-live.json", "utf8"));
const genData = JSON.parse(fs.readFileSync("data/token-generations-state.json", "utf8"));

const targetScenarios = [
  "ap_pattern15s_30_g", "ap_trifecta_allgen_30_g",
  "ap_golden_rules_30_g", "ap_trifecta_lategen_30_g",
  "ap_lategen_30_g", "ap_lategen_moon_100_g"
];

const uniqueTokens = new Map();
for (const sc of targetScenarios) {
  for (const t of rawData[sc]?.closedTrades || []) {
    if (!uniqueTokens.has(t.mint)) {
      uniqueTokens.set(t.mint, {
        mint: t.mint,
        symbol: t.symbol,
        isWin: t.isWin,
        pnl: t.realizedPnlUsd,
        roi: t.roiPct,
        trades: []
      });
    }
    uniqueTokens.get(t.mint).trades.push({
      scenario: sc,
      isWin: t.isWin,
      pnl: t.realizedPnlUsd,
      roi: t.roiPct
    });
  }
}

const tokenList = Array.from(uniqueTokens.values()).map(t => {
  const normSym = t.symbol.toUpperCase().trim();
  let gen = 1;
  if (genData[normSym]) {
    const mints = genData[normSym].mints || [];
    gen = mints.includes(t.mint) ? mints.indexOf(t.mint) + 1 : (genData[normSym].generation || 1);
  }
  const hasLoss = t.trades.some(x => !x.isWin);
  const hasWin = t.trades.some(x => x.isWin);
  const outcome = (hasLoss && !hasWin) ? "LOSS" : (hasWin && !hasLoss) ? "WIN" : "MIXED";
  return {
    mint: t.mint,
    symbol: t.symbol,
    gen,
    outcome,
    samplePnl: t.trades[0].pnl
  };
});

console.log(`Querying GMGN VAS Token Trader Stat for ${tokenList.length} tokens...`);

http.get("http://127.0.0.1:9223/json", (res) => {
  let body = "";
  res.on("data", chunk => body += chunk);
  res.on("end", () => {
    const tabs = JSON.parse(body);
    const gmgnTab = tabs.find(t => t.url && t.url.includes("gmgn.ai"));
    const ws = new WebSocket(gmgnTab.webSocketDebuggerUrl);
    ws.on("open", () => {
      const expr = `
        (async () => {
          const tokens = ${JSON.stringify(tokenList)};
          const stats = [];
          for (const item of tokens) {
            try {
              const url = "/vas/api/v1/token_trader_stat/sol/" + item.mint;
              const res = await fetch(url);
              const json = await res.json();
              
              const urlStat = "/api/v1/token_stat/sol/" + item.mint;
              const resStat = await fetch(urlStat);
              const jsonStat = await resStat.json();
              
              stats.push({
                symbol: item.symbol,
                mint: item.mint,
                gen: item.gen,
                outcome: item.outcome,
                traderStat: json.data || {},
                tokenStat: jsonStat.data || {}
              });
            } catch(e) {
              stats.push({
                symbol: item.symbol,
                mint: item.mint,
                gen: item.gen,
                outcome: item.outcome,
                error: e.message
              });
            }
          }
          return stats;
        })()
      `;
      ws.send(JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: {
          expression: expr,
          awaitPromise: true,
          returnByValue: true
        }
      }));
    });
    ws.on("message", (msg) => {
      const data = JSON.parse(msg.toString());
      const stats = data.result?.result?.value || [];
      fs.writeFileSync("data/comparison-token-trader-stats.json", JSON.stringify(stats, null, 2));
      console.log(`Saved comparison stats for ${stats.length} tokens to data/comparison-token-trader-stats.json!`);
      ws.close();
    });
  });
});
