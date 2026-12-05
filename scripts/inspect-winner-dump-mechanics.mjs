import { Connection, PublicKey } from '@solana/web3.js';
import fs from 'fs';

const conn = new Connection('https://solana-rpc.publicnode.com');
const TARGET_WHALE = '3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34';

// Sample 3 tokens winner: Trademark Gen 4, AI Gen 1, NVIDIH
const samplePools = [
  { name: 'Trademark Gen 4 (Winner)', pool: '8gtR4QJJuKv8nFNJceHt8rpmRTwD87NqfuEUUZY586MM' },
  { name: 'AI Gen 1 (Winner)', pool: 'DRsUEMfT4BqdJR99FnMT3GVav2puT8rYu87GFxmxZhBg' },
  { name: 'NVIDIH (Winner)', pool: 'FoLHsgySiuyuvQ7JNwsQt3jNLFpcg8iB2THHJ774Xpnq' }
];

async function inspectPoolEndGame(item) {
  const pk = new PublicKey(item.pool);
  console.log(`\n=========================================================`);
  console.log(`🔍 INVESTIGASI ANATOMI DUMP PADA ${item.name}`);
  console.log(`=========================================================`);

  let allSigs = [];
  let before = undefined;
  while (true) {
    const sigs = await conn.getSignaturesForAddress(pk, { limit: 1000, before });
    if (!sigs.length) break;
    allSigs.push(...sigs);
    before = sigs[sigs.length - 1].signature;
    if (sigs.length < 1000) break;
  }
  console.log(`Total Transaksi di Pool: ${allSigs.length} tx`);
  allSigs.reverse(); // genesis first
  const t0 = allSigs[0].blockTime;
  const tEnd = allSigs[allSigs.length - 1].blockTime;
  const durSec = tEnd - t0;
  console.log(`Durasi Hidup Kolam: ${Math.floor(durSec/60)}m ${durSec%60}s (${durSec}s)`);

  // Cari siapa Dev (signer genesis)
  const genesisTx = await conn.getParsedTransaction(allSigs[0].signature, { maxSupportedTransactionVersion: 1 });
  const devWallet = genesisTx ? genesisTx.transaction.message.accountKeys.find(k => k.signer)?.pubkey.toBase58() : '';
  console.log(`Dev Wallet: ${devWallet}`);

  // Cek apakah Dev melakukan transaksi apapun di fase akhir (misal 50 transaksi terakhir)
  const last50Sigs = allSigs.slice(-50);
  console.log(`\n--- Memeriksa 50 Transaksi Terakhir (Fase Dump / Kematian Kolam) ---`);
  
  let devActions = [];
  let whaleActions = [];
  let retailSells = 0;
  let retailBuys = 0;
  let withdrawEvent = null;

  for (let i = 0; i < last50Sigs.length; i++) {
    const s = last50Sigs[i];
    const age = s.blockTime - t0;
    try {
      const tx = await conn.getParsedTransaction(s.signature, { maxSupportedTransactionVersion: 1 });
      if (!tx) continue;
      const signers = tx.transaction.message.accountKeys.filter(k => k.signer).map(k => k.pubkey.toBase58());
      const isDev = signers.includes(devWallet);
      const isWhale = signers.includes(TARGET_WHALE);
      const logs = tx.meta?.logMessages || [];

      let act = 'OTHER';
      if (logs.some(l => l.includes('Instruction: Buy'))) act = 'BUY';
      else if (logs.some(l => l.includes('Instruction: Sell'))) act = 'SELL';
      else if (logs.some(l => l.includes('Withdraw') || l.includes('Remove') || l.includes('Close'))) act = 'WITHDRAW';

      const pre = (tx.meta?.preBalances?.[0] || 0) / 1e9;
      const post = (tx.meta?.postBalances?.[0] || 0) / 1e9;
      const fee = (tx.meta?.fee || 0) / 1e9;
      const delta = pre - post - fee;

      if (act === 'WITHDRAW') {
        withdrawEvent = { age, signer: signers[0], sig: s.signature };
      }

      if (isDev) {
        devActions.push({ age, act, sol: delta, sig: s.signature.slice(0, 10) });
      } else if (isWhale) {
        whaleActions.push({ age, act, sol: delta, sig: s.signature.slice(0, 10) });
      } else {
        if (act === 'SELL') retailSells++;
        if (act === 'BUY') retailBuys++;
      }
    } catch {}
    await new Promise(r => setTimeout(r, 40));
  }

  console.log(`\nRingkasan 50 Transaksi Terakhir:`);
  console.log(`  • Apakah Dev menarik likuiditas (Withdraw/RemoveLiquidity)? : ${withdrawEvent ? `YA! di detik ${withdrawEvent.age}s oleh ${withdrawEvent.signer.slice(0,8)}...` : 'TIDAK! (Likuiditas tidak ditarik)'}`);
  console.log(`  • Aktivitas Dev di fase akhir    : ${devActions.length} tx (${JSON.stringify(devActions)})`);
  console.log(`  • Aktivitas Whale di fase akhir  : ${whaleActions.length} tx (Total Sell Whale: ${whaleActions.filter(x => x.act === 'SELL').length}x)`);
  console.log(`  • Aktivitas Luar/Ritel/Sniper    : ${retailBuys} Buys | ${retailSells} Sells`);
}

async function run() {
  for (const p of samplePools) {
    await inspectPoolEndGame(p);
  }
}

run();
