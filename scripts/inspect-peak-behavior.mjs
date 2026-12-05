import { Connection, PublicKey } from '@solana/web3.js';

const conn = new Connection('https://solana-rpc.publicnode.com');
const TARGET_WHALE = '3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34';
const DEV_TRADEMARK = 'DbVza4wbvFZ1WGm44yMLtQnL8ry9cQfSUZaL9BnRuzLX';

// Ambil pool Trademark Gen 4
// Puncak di detik 733s (12:13 WIB), Dev withdraw di 1177s (19:37 WIB)
// Kita inspect window 700s s/d 760s (Di sekitar puncak)
async function inspectPeakVolume() {
  const pk = new PublicKey('8gtR4QJJuKv8nFNJceHt8rpmRTwD87NqfuEUUZY586MM');
  const sigs = await conn.getSignaturesForAddress(pk, { limit: 1000 });
  sigs.reverse();
  const t0 = sigs[0].blockTime;

  // Filter transaksi di detik 680s s/d 780s (Window puncak)
  const peakSigs = sigs.filter(s => {
    const age = s.blockTime - t0;
    return age >= 680 && age <= 780;
  });

  console.log(`=== ANALISIS TRANSAKSI LUAR / RITEL DI SEKITAR PUNCAK HARGA (DETIK 680 - 780s) ===`);
  console.log(`Total Tx di Window Puncak: ${peakSigs.length} tx\n`);

  let retailBuys = 0, retailSells = 0;
  let retailBuySol = 0, retailSellSol = 0;
  let whaleBuys = 0, whaleSells = 0;

  for (let i = 0; i < Math.min(60, peakSigs.length); i++) {
    const s = peakSigs[i];
    const age = s.blockTime - t0;
    const tx = await conn.getParsedTransaction(s.signature, { maxSupportedTransactionVersion: 1 });
    if (!tx) continue;
    const signers = tx.transaction.message.accountKeys.filter(k => k.signer).map(k => k.pubkey.toBase58());
    const isWhale = signers.includes(TARGET_WHALE);
    const isDev = signers.includes(DEV_TRADEMARK);

    const logs = tx.meta?.logMessages || [];
    const isBuy = logs.some(l => l.includes('Instruction: Buy'));
    const isSell = logs.some(l => l.includes('Instruction: Sell'));

    const pre = (tx.meta?.preBalances?.[0] || 0) / 1e9;
    const post = (tx.meta?.postBalances?.[0] || 0) / 1e9;
    const fee = (tx.meta?.fee || 0) / 1e9;
    const delta = pre - post - fee;

    if (isWhale) {
      if (isBuy) whaleBuys++;
      if (isSell) whaleSells++;
    } else if (!isDev) {
      if (isBuy || delta > 0.05) { retailBuys++; retailBuySol += Math.max(0, delta); }
      if (isSell || delta < -0.05) { retailSells++; retailSellSol += Math.abs(Math.min(0, delta)); }
    }
  }

  console.log(`Aktivitas Ritel/Luar di Sekitar Puncak:`);
  console.log(`  • Retail Buys : ${retailBuys}x (+${retailBuySol.toFixed(2)} SOL)`);
  console.log(`  • Retail Sells: ${retailSells}x (-${retailSellSol.toFixed(2)} SOL)`);
  console.log(`  • Whale Buys  : ${whaleBuys}x | Whale Sells: ${whaleSells}x`);
}

inspectPeakVolume();
