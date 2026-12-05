import { Connection, PublicKey } from '@solana/web3.js';

const conn = new Connection('https://api.mainnet-beta.solana.com');

const pools = [
  { label: 'Trademark Gen 1 (Rugpull 34s)', pool: 'mkY4ZSuHCYZ3f6xfphHBqXTfm6bsLAC44NNZYpNzuzB' },
  { label: 'Trademark Gen 2 (Rugpull 24s)', pool: '8GJUAcibXXR6Ho9zm4ukwKngUJqQufaofJtM18cjFhQq' },
  { label: 'Trademark Gen 3 (Rugpull 96s)', pool: '7FyYzXMTtgj8AgWh3E7yKU7Pia7AHZ4yA9snY9Jbphq' },
  { label: 'Trademark Gen 4 (Winner 20m)', pool: '8gtR4QJJuKv8nFNJceHt8rpmRTwD87NqfuEUUZY586MM' }
];

const TARGET_WHALE = '3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34';
const DEV_TRADEMARK = 'DbVza4wbvFZ1WGm44yMLtQnL8ry9cQfSUZaL9BnRuzLX';

async function run() {
  console.log('=== FORENSIK HUBUNGAN WHALE & PEMBELI RITEL LUAR DI POOL TRADEMARK ===\n');

  for (const item of pools) {
    console.log(`Analyzing ${item.label} (Pool: ${item.pool})...`);
    try {
      const pubkey = new PublicKey(item.pool);
      const sigs = await conn.getSignaturesForAddress(pubkey, { limit: 100 });
      console.log(`  -> Total Transaksi Nyata di Pool On-Chain: ${sigs.length} transaksi`);

      let whaleTx = 0;
      let devTx = 0;
      let retailTx = 0;
      const retailSigners = new Set();
      const timeline = [];

      // Periksa masing-masing transaksi kronologis dari paling awal
      sigs.reverse();
      const t0 = sigs[0].blockTime || 0;

      for (let i = 0; i < sigs.length; i++) {
        const s = sigs[i];
        const ageSec = (s.blockTime || 0) - t0;
        try {
          const tx = await conn.getParsedTransaction(s.signature, { maxSupportedTransactionVersion: 0 });
          if (!tx) continue;

          const signers = tx.transaction.message.accountKeys.filter(k => k.signer).map(k => k.pubkey.toBase58());
          const primarySigner = signers[0] || '';

          let role = 'RETAIL';
          if (signers.includes(TARGET_WHALE)) {
            role = 'WHALE';
            whaleTx++;
          } else if (signers.includes(DEV_TRADEMARK)) {
            role = 'DEV';
            devTx++;
          } else {
            retailTx++;
            retailSigners.add(primarySigner);
          }

          // Cek instruksi utama (Swap Buy/Sell, Initialize, RemoveLiquidity)
          const logMsgs = tx.meta?.logMessages || [];
          let actionType = 'SWAP';
          if (logMsgs.some(l => l.includes('Initialize') || l.includes('CreatePool'))) actionType = 'POOL_INIT';
          else if (logMsgs.some(l => l.includes('RemoveLiquidity') || l.includes('withdraw'))) actionType = 'REMOVE_LIQUIDITY (RUGPULL)';
          else if (logMsgs.some(l => l.includes('Instruction: Buy'))) actionType = 'BUY';
          else if (logMsgs.some(l => l.includes('Instruction: Sell'))) actionType = 'SELL';

          timeline.push({
            idx: i + 1,
            ageSec,
            role,
            signer: primarySigner.slice(0, 8),
            action: actionType,
            sig: s.signature.slice(0, 12)
          });
        } catch (err) {
          // RPC throttling delay
          await new Promise(r => setTimeout(r, 400));
        }
        await new Promise(r => setTimeout(r, 120));
      }

      console.log(`  -> Komposisi: Whale: ${whaleTx} tx | Dev: ${devTx} tx | RETAIL LUAR: ${retailTx} tx (${retailSigners.size} wallet)`);
      console.log('  -> Kronologi Kejadian:');
      timeline.forEach(t => {
        console.log(`     #${t.idx.toString().padStart(2, ' ')} [Detik ke-${t.ageSec.toString().padStart(2, ' ')}s] [${t.role.padEnd(6, ' ')}] Signer: ${t.signer}... | Aksi: ${t.action}`);
      });
      console.log('\n--------------------------------------------------------------\n');
    } catch (err) {
      console.error(`Error analyzing pool: ${err.message}`);
    }
  }
}

run();
