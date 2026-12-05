import WebSocket from 'ws';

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
        params: { expression: expr, awaitPromise: true, returnByValue: true }
      }));
    });
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.id === 1) {
        ws.close();
        resolve(msg.result?.result?.value);
      }
    });
    ws.on('error', reject);
  });
}

async function run() {
  const winners = [
    { sym: 'RUGGED', mint: '3n7jT5cq3qBy8r1ZQH7tzJB6o9y4F7q6fJWZMgNjqdZg', roi: '+35.0%' },
    { sym: 'MISU', mint: 'Et8SkZh8WUCH9wJoqxxMpkPySrBd69qoBgNn5MTJb7TE', roi: '+29.1%' },
    { sym: 'FIONA', mint: 'CLYwGKaU5Um8LsDc7JeXxvcqQ7nPE1KxdnTxSAoTyum9', roi: '+28.3%' },
    { sym: '泵寿命', mint: 'CW33BM3EhrZ8wYoGTTCocq8hUnT4WkPF6ojFF5KAVpc5', roi: '+28.1%' }
  ];

  const rugs = [
    { sym: 'COOKIE', mint: '7vzpvrB2dcgYSHrZ5REsZRVdrqMpVUPvLDi62htrGzE3', roi: '-100% (Rug)' },
    { sym: 'BIAOQING', mint: '5hPzv7NCmGm2r37EAJdNqkFUrKSoxZE1CYvLBBqwdCLp', roi: '-100% (Rug)' },
    { sym: 'FIONA', mint: 'EmUh5ojQ5iguaU4vumzWwA86fT6TgSDzp1XHaSWhhf1D', roi: '-100% (Rug)' },
    { sym: 'FIONA', mint: '6UE4K8fVY1wt4977X6G23B6MBAZMMvShoXCPvgNARB2z', roi: '-27.6% (SL)' }
  ];

  async function analyzeGroup(tokens, label) {
    console.log('\n========================================================================================');
    console.log(label);
    console.log('========================================================================================');
    for (const t of tokens) {
      const expr = `(async () => {
        try {
          const [r1, r2, r3] = await Promise.all([
            fetch('/api/v1/token_bundler_stat/sol/' + '${t.mint}').then(r => r.json()).catch(() => null),
            fetch('/api/v1/token_dev_info/sol/' + '${t.mint}').then(r => r.json()).catch(() => null),
            fetch('/api/v1/token_stat/sol/' + '${t.mint}').then(r => r.json()).catch(() => null)
          ]);
          return { bundler: r1?.data, dev: r2?.data, stat: r3?.data };
        } catch (e) { return null; }
      })()`;

      const res = await cdpEval(expr);
      const bMax = res?.bundler?.bundler_max_hold_ratio ? Number(res.bundler.bundler_max_hold_ratio).toFixed(1) + '%' : '0.0%';
      const bCur = res?.bundler?.bundler_hold_ratio ? Number(res.bundler.bundler_hold_ratio).toFixed(1) + '%' : '0.0%';
      const bDump = res?.bundler?.bundler_swap_quote_amount ? Number(res.bundler.bundler_swap_quote_amount).toFixed(0) + ' SOL' : '0 SOL';
      const bCount = res?.bundler?.bundler_count || 0;
      const devStatus = res?.dev?.creator_token_status || 'unknown';
      const top10 = res?.stat?.top_10_holder_rate ? (Number(res.stat.top_10_holder_rate) * 100).toFixed(1) + '%' : 'N/A';
      const snipers = res?.stat?.top70_sniper_hold_rate ? (Number(res.stat.top70_sniper_hold_rate) * 100).toFixed(1) + '%' : 'N/A';

      console.log(`${t.sym.padEnd(10)} [${t.mint.slice(0, 8)}...] | ROI: ${t.roi.padEnd(12)} | Dev: ${devStatus.padEnd(14)} | Bundler: ${String(bCount).padStart(2)} w (${bMax.padStart(5)}) | Dumped: ${bDump.padStart(10)} | Top10: ${top10.padStart(6)} | Snipers: ${snipers}`);
    }
  }

  await analyzeGroup(winners, '🏆 KELOMPOK WINNERS (Pemenang Cuan +28% s/d +35%)');
  await analyzeGroup(rugs, '💀 KELOMPOK RUGPULLS (Kolam Kering / Rugpull -100%)');
  console.log('========================================================================================\n');
}

run().catch(console.error);
