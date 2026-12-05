import { Connection, PublicKey } from '@solana/web3.js';

const conn = new Connection('https://solana-rpc.publicnode.com');
const TARGET_WHALE = '3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34';

const pools = [
  // Pasangan 1: S&P500
  { symbol: 'S&P500 Gen 1', type: 'RUGPULL', dur: '65s', pool: '6NvFkHyoKWoHxquPFbAKWLCiP8DVXEhFFSGpNv2bf8RE' },
  { symbol: 'S&P500 Gen 2', type: 'WINNER', dur: '38.2m', pool: '7SvZjap8unNccqMDJcgRXW8YATqguhzGq7e5pex8cxC2' },

  // Pasangan 2: Lemon
  { symbol: 'Lemon Gen 1', type: 'RUGPULL', dur: '31s', pool: 'H3mq9TwWkc8svzLHShEjoWn4vaNfWuY7FDsAFDLg9fXm' },
  { symbol: 'Lemon Gen 2', type: 'WINNER', dur: '20.1m', pool: 'A7yUkgUijCrvibx2k9MZQXALLj4CFvetrVo1pQdarbgB' },

  // Pasangan 3: AI
  { symbol: 'AI Gen 2', type: 'RUGPULL', dur: '108s', pool: 'J8XAT196AnxJwp3hyzCsWsVwWQ8TrKNUzmW8GU1Y7MG7' },
  { symbol: 'AI Gen 1', type: 'WINNER', dur: '9.7m', pool: 'DRsUEMfT4BqdJR99FnMT3GVav2puT8rYu87GFxmxZhBg' },

  // Pasangan 4: MAGGIE
  { symbol: 'MAGGIE Gen 3', type: 'RUGPULL', dur: '33s', pool: '7bkbM6SWg9ejxf7VzN66ikhzxiELynpifhbQ8WnMX1eH' },
  { symbol: 'MAGGIE Gen 4', type: 'WINNER', dur: '30.5m', pool: 'Awyoo69uDCgpUt1z2bJRYNHYizjXhmS3CdpVCopXUDVP' },

  // Pasangan 5: GOOBLO
  { symbol: 'GOOBLO Gen 1', type: 'RUGPULL', dur: '58s', pool: 'AiCgZujfXvV3gFGC7SxLXKyLcMLfhYvMaS6subz9yapm' },
  { symbol: 'GOOBLO Gen 2', type: 'WINNER', dur: '43.1m', pool: 'CVq6n1HfdKHeR7zAUTh9NhEg3CXydqj3vkpePWqCVAWQ' },

  // CULPER
  { symbol: 'CULPER Gen 1', type: 'RUGPULL', dur: '113s', pool: '4XH3NYnaSMY2M6zxfvQpy7iZiwxNxZaeDyn7VB7FWW4K' }
];

async function analyzePool(item) {
  const pk = new PublicKey(item.pool);
  const sigs = await conn.getSignaturesForAddress(pk, { limit: 100 });
  sigs.reverse();
  if (!sigs.length) return null;

  const t0 = sigs[0].blockTime || 0;
  let devWallet = '';
  let devWithdrawSec = null;
  let devWithdrawSol = 0;

  let whaleBuys = 0, whaleSells = 0;
  let retailBuys = 0, retailSells = 0;
  let retailBuySol = 0, retailSellSol = 0;
  const retailWallets = new Set();

  for (let i = 0; i < sigs.length; i++) {
    const s = sigs[i];
    const age = (s.blockTime || 0) - t0;
    try {
      const tx = await conn.getParsedTransaction(s.signature, { maxSupportedTransactionVersion: 1 });
      if (!tx) continue;

      const signers = tx.transaction.message.accountKeys.filter(k => k.signer).map(k => k.pubkey.toBase58());
      const primarySigner = signers[0] || '';

      if (i === 0) devWallet = primarySigner;

      const isWhale = signers.includes(TARGET_WHALE);
      const isDev = (primarySigner === devWallet) || signers.includes(devWallet);

      const logs = tx.meta?.logMessages || [];
      const isBuy = logs.some(l => l.includes('Instruction: Buy'));
      const isSell = logs.some(l => l.includes('Instruction: Sell'));
      const isWithdraw = logs.some(l => l.includes('Withdraw') || l.includes('RemoveAllLiquidity') || l.includes('ClosePosition'));

      const pre = (tx.meta?.preBalances?.[0] || 0) / 1e9;
      const post = (tx.meta?.postBalances?.[0] || 0) / 1e9;
      const fee = (tx.meta?.fee || 0) / 1e9;
      const delta = pre - post - fee;

      if (isDev && isWithdraw && devWithdrawSec === null) {
        devWithdrawSec = age;
        devWithdrawSol = post - pre;
      }

      if (isWhale) {
        if (isBuy || delta > 0.05) whaleBuys++;
        else if (isSell || delta < -0.05) whaleSells++;
      } else if (!isDev) {
        retailWallets.add(primarySigner);
        if (isBuy || delta > 0.02) {
          retailBuys++;
          retailBuySol += Math.max(0, delta);
        } else if (isSell || delta < -0.02) {
          retailSells++;
          retailSellSol += Math.abs(Math.min(0, delta));
        }
      }
    } catch (e) {
      // throttle backoff
      await new Promise(r => setTimeout(r, 100));
    }
    await new Promise(r => setTimeout(r, 60));
  }

  return {
    ...item,
    devWallet,
    devWithdrawSec,
    devWithdrawSol,
    totalSigs: sigs.length,
    whaleBuys,
    whaleSells,
    retailBuys,
    retailSells,
    retailBuySol,
    retailSellSol,
    netRetailSol: retailBuySol - retailSellSol,
    uniqueRetail: retailWallets.size
  };
}

async function run() {
  console.log('=== FORENSIK TICK-BY-TICK SELURUH KOIN RUGPULL VS WINNER DI BLOCKCHAIN ===\n');
  const results = [];

  for (const item of pools) {
    process.stdout.write(`Scanning ${item.symbol} (${item.type})... `);
    try {
      const res = await analyzePool(item);
      if (res) {
        results.push(res);
        console.log('DONE!');
      } else {
        console.log('FAILED (No Sigs)');
      }
    } catch (err) {
      console.log('ERROR: ' + err.message);
    }
  }

  console.log('\n' + '='.repeat(120));
  console.log(`${'TOKEN & GEN'.padEnd(16)} | ${'TIPE'.padEnd(10)} | ${'UMUR'.padEnd(6)} | ${'RETAIL BUYS'.padEnd(14)} | ${'RETAIL SELLS'.padEnd(14)} | ${'NET SOL RITEL'.padEnd(14)} | ${'DEV WITHDRAW'.padEnd(22)} | HASIL`);
  console.log('='.repeat(120));

  for (const r of results) {
    const sym = r.symbol.padEnd(16);
    const tp = (r.type === 'RUGPULL' ? '🔴 RUGPULL' : '🟢 WINNER').padEnd(10);
    const dur = r.dur.padEnd(6);
    const rb = `${r.retailBuys}x (+${r.retailBuySol.toFixed(1)}S)`.padEnd(14);
    const rs = `${r.retailSells}x (-${r.retailSellSol.toFixed(1)}S)`.padEnd(14);
    const net = `${r.netRetailSol > 0 ? '+' : ''}${r.netRetailSol.toFixed(2)} SOL`.padEnd(14);
    const devW = (r.devWithdrawSec !== null ? `Detik ${r.devWithdrawSec}s (+${r.devWithdrawSol.toFixed(1)}S)` : 'Tidak Withdraw').padEnd(22);
    const status = r.retailSells >= r.retailBuys ? 'Sniper Dump' : 'Accumulation';
    console.log(`${sym} | ${tp} | ${dur} | ${rb} | ${rs} | ${net} | ${devW} | ${status}`);
  }
  console.log('='.repeat(120));
}

run();
