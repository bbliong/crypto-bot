import { Connection, PublicKey } from '@solana/web3.js';

const conn = new Connection('https://solana-rpc.publicnode.com');

const TARGET_WHALE = '3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34';
const DEV_TRADEMARK = 'DbVza4wbvFZ1WGm44yMLtQnL8ry9cQfSUZaL9BnRuzLX';

const pools = [
  { gen: 1, label: 'Trademark Gen 1 (Rugpull 34s)', pool: 'mkY4ZSuHCYZ3f6xfphHBqXTfm6bsLAC44NNZYpNzuzB' },
  { gen: 2, label: 'Trademark Gen 2 (Rugpull 24s)', pool: '8GJUAcibXXR6Ho9zm4ukwKngUJqQufaofJtM18cjFhQq' },
  { gen: 3, label: 'Trademark Gen 3 (Rugpull 96s)', pool: '7FyYzXMTtgj8AgWh3E7yKU7Pia7AHZ4yA9snY9Jbphq' },
  { gen: 4, label: 'Trademark Gen 4 (Winner 20m)', pool: '8gtR4QJJuKv8nFNJceHt8rpmRTwD87NqfuEUUZY586MM' }
];

async function parsePoolTx(poolAddr, maxSigs = 60) {
  const pk = new PublicKey(poolAddr);
  const sigs = await conn.getSignaturesForAddress(pk, { limit: maxSigs });
  sigs.reverse(); // start from genesis
  if (!sigs.length) return [];

  const t0 = sigs[0].blockTime || 0;
  const parsedRows = [];

  for (let i = 0; i < sigs.length; i++) {
    const s = sigs[i];
    const age = (s.blockTime || 0) - t0;
    try {
      const tx = await conn.getParsedTransaction(s.signature, { maxSupportedTransactionVersion: 1 });
      if (!tx) continue;

      const signers = tx.transaction.message.accountKeys.filter(k => k.signer).map(k => k.pubkey.toBase58());
      const primarySigner = signers[0] || '';

      let role = 'RETAIL';
      if (signers.includes(TARGET_WHALE)) role = 'WHALE';
      else if (signers.includes(DEV_TRADEMARK)) role = 'DEV';

      // Hitung SOL transfer / delta pada signer
      const preBal = (tx.meta?.preBalances?.[0] || 0) / 1e9;
      const postBal = (tx.meta?.postBalances?.[0] || 0) / 1e9;
      const fee = (tx.meta?.fee || 0) / 1e9;
      const netSolSpent = preBal - postBal - fee; // positif jika beli (setor SOL), negatif jika jual (terima SOL)

      const logs = tx.meta?.logMessages || [];
      let isBuy = logs.some(l => l.includes('Instruction: Buy'));
      let isSell = logs.some(l => l.includes('Instruction: Sell'));
      let isDrain = logs.some(l => l.includes('withdraw') || l.includes('Remove') || l.includes('ClosePosition'));

      parsedRows.push({
        idx: i + 1,
        age,
        role,
        signer: primarySigner,
        isBuy,
        isSell,
        isDrain,
        solDelta: netSolSpent,
        sig: s.signature
      });
    } catch (e) {
      // ignore individual parse fail
    }
    await new Promise(r => setTimeout(r, 60));
  }
  return parsedRows;
}

async function run() {
  console.log('=== ANALISIS HUBUNGAN WHALE VS PEMBELI LUAR (RETAIL) PADA TRADEMARK ===\n');

  for (const p of pools) {
    console.log(`Processing ${p.label}...`);
    const rows = await parsePoolTx(p.pool, 50);

    const whaleRows = rows.filter(r => r.role === 'WHALE');
    const retailRows = rows.filter(r => r.role === 'RETAIL');
    const devRows = rows.filter(r => r.role === 'DEV');

    const retailBuys = retailRows.filter(r => r.isBuy || r.solDelta > 0.05);
    const retailSells = retailRows.filter(r => r.isSell || r.solDelta < -0.05);
    const totalRetailSolIn = retailBuys.reduce((sum, r) => sum + Math.max(0, r.solDelta), 0);
    const totalRetailSolOut = retailSells.reduce((sum, r) => sum + Math.abs(Math.min(0, r.solDelta)), 0);

    const uniqueRetailWallets = new Set(retailRows.map(r => r.signer)).size;
    const drainEvent = rows.find(r => r.isDrain || (r.role === 'DEV' && r.idx > 1));

    console.log(`  -> Total Tx Dianalisis    : ${rows.length} tx`);
    console.log(`  -> Transaksi Target Whale : ${whaleRows.length} tx`);
    console.log(`  -> Transaksi Ritel Luar   : ${retailRows.length} tx (${uniqueRetailWallets} unique wallets)`);
    console.log(`     - Retail BUY           : ${retailBuys.length}x (Total Inflow: +${totalRetailSolIn.toFixed(2)} SOL)`);
    console.log(`     - Retail SELL          : ${retailSells.length}x (Total Outflow: -${totalRetailSolOut.toFixed(2)} SOL)`);
    console.log(`     - Net SOL dari Ritel   : ${totalRetailSolIn - totalRetailSolOut > 0 ? '+' : ''}${(totalRetailSolIn - totalRetailSolOut).toFixed(2)} SOL`);
    if (drainEvent) {
      console.log(`  -> ⚠️ DEV REMOVELIQUIDITY : Terjadi di Detik ke-${drainEvent.age}s (Tx #${drainEvent.idx})`);
    } else {
      console.log(`  -> 🟢 Dev Liquidity       : Tidak ada penarikan likuiditas oleh Dev di 50 tx pertama!`);
    }
    console.log('\n--------------------------------------------------------------------------------\n');
  }
}

run();
