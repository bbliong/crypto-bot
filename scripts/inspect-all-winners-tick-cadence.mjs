import { Connection, PublicKey } from '@solana/web3.js';
import fs from 'fs';

const conn = new Connection('https://solana-rpc.publicnode.com');
const TARGET_WHALE = '3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34';

const winnerPools = [
  { symbol: 'BTC (Gen 1)', pool: 'EqqQCuv7Ezxm7gBQDVk8UjsDNHC4JTBRDCjRtsuYjeYm', timeWib: '00:29 WIB' },
  { symbol: 'BTC (Gen 2)', pool: 'Ai6xpo9DGXvVwXPw4ZWBEvDcxkNES1Ynn4bMo4Zx8xHz', timeWib: '00:55 WIB' },
  { symbol: 'STOKE', pool: '3DcnZpngMwPxSaMPosppqdAkV97snd5yJxJ9xdCxsrAg', timeWib: '01:37 WIB' },
  { symbol: 'NVIDIH', pool: 'FoLHsgySiuyuvQ7JNwsQt3jNLFpcg8iB2THHJ774Xpnq', timeWib: '04:51 WIB' },
  { symbol: 'PUSSY', pool: 'D2STHVhx266kXNQY39ewtuzTVaCKK1SWkw6r15qG8y8Q', timeWib: '05:55 WIB' },
  { symbol: 'S&P500 (Gen 2)', pool: '7SvZjap8unNccqMDJcgRXW8YATqguhzGq7e5pex8cxC2', timeWib: '06:40 WIB' },
  { symbol: 'Trademark (Gen 4)', pool: '8gtR4QJJuKv8nFNJceHt8rpmRTwD87NqfuEUUZY586MM', timeWib: '07:36 WIB' },
  { symbol: 'AI (Gen 1)', pool: 'DRsUEMfT4BqdJR99FnMT3GVav2puT8rYu87GFxmxZhBg', timeWib: '08:04 WIB' },
  { symbol: 'QUINN (Gen 1)', pool: '6oGWx9c6VpgGfVLMgrNYSAmUYUzZxr2194btYVAA318Z', timeWib: '08:18 WIB' },
  { symbol: 'QUINN (Gen 2)', pool: 'CSM64mJFy2HXbSPBUmsUwJ9yQv7GU9mS5SiDE2YYYvig', timeWib: '08:32 WIB' }
];

async function parsePoolInitialTicks(item, maxTx = 60) {
  const pk = new PublicKey(item.pool);
  const sigs = await conn.getSignaturesForAddress(pk, { limit: maxTx });
  sigs.reverse(); // start from genesis (t0)
  if (!sigs.length) return null;

  const t0 = sigs[0].blockTime || 0;
  let devWallet = '';

  const ticks = [];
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

      const pre = (tx.meta?.preBalances?.[0] || 0) / 1e9;
      const post = (tx.meta?.postBalances?.[0] || 0) / 1e9;
      const fee = (tx.meta?.fee || 0) / 1e9;
      const delta = pre - post - fee;

      let role = 'RETAIL';
      if (isWhale) role = 'WHALE';
      else if (isDev) role = 'DEV';

      let action = 'OTHER';
      if (isBuy || delta > 0.05) action = 'BUY';
      else if (isSell || delta < -0.05) action = 'SELL';

      ticks.push({
        idx: i + 1,
        timeSec: age,
        role,
        action,
        signer: primarySigner,
        delta
      });
    } catch (e) {
      await new Promise(r => setTimeout(r, 60));
    }
    await new Promise(r => setTimeout(r, 30));
  }

  // Analisis statistik 5 detik dan 10 detik pertama
  const ticks5s = ticks.filter(t => t.timeSec <= 5);
  const ticks10s = ticks.filter(t => t.timeSec <= 10);

  const retailBuys5s = ticks5s.filter(t => t.role === 'RETAIL' && t.action === 'BUY').length;
  const retailSells5s = ticks5s.filter(t => t.role === 'RETAIL' && t.action === 'SELL').length;

  const retailBuys10s = ticks10s.filter(t => t.role === 'RETAIL' && t.action === 'BUY').length;
  const retailSells10s = ticks10s.filter(t => t.role === 'RETAIL' && t.action === 'SELL').length;

  // Breakdown second by second
  const secBySec = {};
  for (let s = 0; s <= 10; s++) {
    const atSec = ticks.filter(t => t.timeSec === s);
    const rb = atSec.filter(t => t.role === 'RETAIL' && t.action === 'BUY').length;
    const rs = atSec.filter(t => t.role === 'RETAIL' && t.action === 'SELL').length;
    const wb = atSec.filter(t => t.role === 'WHALE' && t.action === 'BUY').length;
    const ws = atSec.filter(t => t.role === 'WHALE' && t.action === 'SELL').length;
    secBySec[s] = { rb, rs, wb, ws, total: atSec.length };
  }

  return {
    ...item,
    ticksAnalyzed: ticks.length,
    retailBuys5s,
    retailSells5s,
    retailBuys10s,
    retailSells10s,
    ratio10s: retailSells10s === 0 ? 'CLEAN (0 Sell)' : `${(retailBuys10s / retailSells10s).toFixed(1)}:1`,
    secBySec
  };
}

async function run() {
  console.log('=== MEMULAI ANALISIS TICK-BY-TICK SELURUH 10 TOKEN PEMENANG SEJAK 00:00 WIB ===\n');
  const results = [];

  for (const item of winnerPools) {
    process.stdout.write(`Analyzing ${item.symbol} (${item.timeWib})... `);
    const res = await parsePoolInitialTicks(item, 50);
    if (res) {
      results.push(res);
      console.log(`DONE! (5s: ${res.retailBuys5s}B/${res.retailSells5s}S | 10s: ${res.retailBuys10s}B/${res.retailSells10s}S)`);
    } else {
      console.log('FAILED');
    }
  }

  fs.writeFileSync('data/all_winners_tick_breakdown.json', JSON.stringify(results, null, 2));
  console.log('\n✅ Data tersimpan di data/all_winners_tick_breakdown.json');
}

run();
