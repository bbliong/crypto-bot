import WebSocket from 'ws';
import http from 'http';

const REJECTED_MINTS = [
  { mint: '4zuC4eNNY7x3GCdrHmqMeu5BYTVFpn8wudRiD73sRp29', time: '11:36:58' },
  { mint: '6dcVjXp3FtXuPBoDiJ4KsmnRqGfADTXXM2TRixFoNNac', time: '11:50:40' },
  { mint: 'FecRvGHe6VKSZuq1jBwWSWP75KXU2KDgZHDSKNrgudXD', time: '11:56:44' },
  { mint: 'CMk9MfPjFMYp5JVGqSL9FbQ9pBcbENzkvvmrroXnbY3N', time: '12:16:12' },
  { mint: 'B7iYXfCd7CBcZ9WrX8jrNwnzND4oTpT56py2dpAQpuR3', time: '12:27:38' },
  { mint: '7HoAk191ADmFqHWdzSWWuCkKXPtjibo73zKd7NAs1ntz', time: '12:47:49' },
  { mint: '9qG9Go71c6ZSmAoPAUUgn7PiV7Bixd4mpMxntZQGrk6m', time: '12:48:57' },
  { mint: '775kx8Hr2twhjY3Hzgvv7G1JSi4NWadggttFDD19Htgz', time: '12:53:11' },
  { mint: '6wXXdMgxAFnCBaPhmZxt9N9DMgWRp8qzBvfeRKaZGoaT', time: '12:57:59' },
  { mint: 'DTwGo7fiLFLJ9Bgg3VhPFrwcHtEh1zKEAm7Vwjebgkir', time: '13:16:23' },
  { mint: 'FkEAAv4APheuwj93cxFVKBYxzU49JfBVUxJbukxHtsMh', time: '13:16:57' },
];

http.get('http://127.0.0.1:9223/json/list', (res) => {
  let body = '';
  res.on('data', chunk => body += chunk);
  res.on('end', async () => {
    const list = JSON.parse(body);
    const tab2 = list.find(t => t.url && t.url.includes('gmgn.ai'));
    if (!tab2) {
      console.error('No GMGN tab found');
      process.exit(1);
    }

    const ws = new WebSocket(tab2.webSocketDebuggerUrl);
    ws.on('open', async () => {
      const expr = `
        (async () => {
          const mints = ${JSON.stringify(REJECTED_MINTS)};
          const results = [];
          
          for (const item of mints) {
            const m = item.mint;
            try {
              const [rDev, rStat, rCandles] = await Promise.all([
                fetch('/api/v1/token_dev_info/sol/' + m).then(r => r.json()).catch(() => null),
                fetch('/api/v1/token_stat/sol/' + m).then(r => r.json()).catch(() => null),
                fetch('/api/v1/token_mcap_candles/sol/' + m + '?resolution=1m&limit=50').then(r => r.json()).catch(() => null),
              ]);
              
              const devData = rDev?.data || {};
              const statData = rStat?.data || {};
              const candles = rCandles?.data?.list || [];

              const devBal = Number(devData.creator_token_balance || statData.creator_token_balance || 0);
              const devPctReal = Number(((devBal / 1_000_000_000) * 100).toFixed(2));
              const creatorHoldRate = Number((Number(statData.creator_hold_rate || 0) * 100).toFixed(2));

              let openMc = 0;
              let peakMc = 0;
              let lastMc = 0;
              let candleCount = candles.length;
              let peakGainPct = 0;
              let lifespanMinutes = candleCount;

              if (candles.length > 0) {
                openMc = Number(candles[0].open || 0);
                let maxMc = 0;
                for (const c of candles) {
                  const h = Number(c.high || c.close || 0);
                  if (h > maxMc) maxMc = h;
                }
                peakMc = maxMc;
                lastMc = Number(candles[candles.length - 1].close || 0);
                if (openMc > 0 && peakMc > 0) {
                  peakGainPct = Number((((peakMc - openMc) / openMc) * 100).toFixed(1));
                }
              }

              results.push({
                mint: m,
                time: item.time,
                devPctReal,
                creatorHoldRate,
                candleCount,
                lifespanMinutes,
                openMc: Math.round(openMc),
                peakMc: Math.round(peakMc),
                lastMc: Math.round(lastMc),
                peakGainPct
              });
            } catch (err) {
              results.push({ mint: m, time: item.time, error: err.message });
            }
          }
          return results;
        })()
      `;

      ws.send(JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: { expression: expr, awaitPromise: true, returnByValue: true }
      }));
    });

    ws.on('message', (msg) => {
      const resp = JSON.parse(msg);
      if (resp.id === 1) {
        console.log('DATA_OUTPUT:' + JSON.stringify(resp.result?.result?.value));
        ws.close();
        process.exit(0);
      }
    });
  });
});
