import { Connection, PublicKey } from "@solana/web3.js";

const conn = new Connection("https://api.mainnet-beta.solana.com");

const tokens = [
  // Group A: Kemarin Sore (Rugpull < 2 menit)
  { name: "CURVD (G1 - Sore)", mint: "As7LtfBTj7a5yZt84eW9p3H7tV7a4o9R8rE5m2k7m9L" },
  { name: "BANK (G1 - Sore)", mint: "BBv5ajTPxfZaaUBkginrs7WgLSDhAergkg4dBhNyDdcZ" },
  { name: "大火箭 (G2 - Sore)", mint: "HSyVgza2QDSTUU6QPEQqn4uGFxzSdonEFoDwNVaR1b1V" },
  
  // Group B: Semalam (Runner Panjang > 15-40 menit)
  { name: "BMT (G2 - Semalam)", mint: "5an3J1W6AehJPk9PCMZ2ASFMELraREyGALAE5uwLwGKq" },
  { name: "Pepetide (G2 - Semalam)", mint: "2cPZUG2SeEethK5sWMt1GcnVxe1v57rHFRxc61ToR2i7" },
  { name: "FAIR (Semalam)", mint: "B3osEwi1iWEnZtUoBFqJuZW4C7yEYnP4mSt4e7d5qh9U" },
  { name: "HWAN (Semalam)", mint: "rAAJXcoAaJHF687E3Cd8i1zNHzrK4SPqMUVsbMpy7jm" }
];

async function analyzeOnChain(t) {
  try {
    const mintPk = new PublicKey(t.mint);
    // Ambil 50 signatures tertua (genesis s/d detik awal)
    // getSignaturesForAddress mengembalikan newest first, jadi kita ambil batch dan reverse
    const sigs = await conn.getSignaturesForAddress(mintPk, { limit: 100 });
    if (!sigs || sigs.length === 0) {
      console.log(`\n❌ ${t.name}: Tidak ada signature ditemukan`);
      return;
    }
    
    // Urutkan dari Genesis (tertua ke terbaru)
    const sorted = [...sigs].reverse();
    const genesisTime = sorted[0].blockTime || 0;
    
    console.log(`\n======================================================`);
    console.log(`🪙 ${t.name} (Mint: ${t.mint.slice(0, 8)}...)`);
    console.log(`   Total txs ditemukan: ${sorted.length} txs`);
    console.log(`   Genesis Time: ${new Date(genesisTime * 1000).toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta" })}`);
    
    // Hitung berapa tx dalam 0-1 detik, 0-3 detik, 0-10 detik pasca genesis
    let txs_1s = 0;
    let txs_3s = 0;
    let txs_10s = 0;
    let txs_30s = 0;
    let txs_60s = 0;
    
    for (const s of sorted) {
      const dt = (s.blockTime || genesisTime) - genesisTime;
      if (dt <= 1) txs_1s++;
      if (dt <= 3) txs_3s++;
      if (dt <= 10) txs_10s++;
      if (dt <= 30) txs_30s++;
      if (dt <= 60) txs_60s++;
    }
    
    console.log(`   ⏱️ Kepadatan Transaksi On-Chain Pasca Genesis:`);
    console.log(`      • Detik 0 s/d 1 : ${txs_1s} txs`);
    console.log(`      • Detik 0 s/d 3 : ${txs_3s} txs`);
    console.log(`      • Detik 0 s/d 10: ${txs_10s} txs`);
    console.log(`      • Detik 0 s/d 30: ${txs_30s} txs`);
    console.log(`      • Detik 0 s/d 60: ${txs_60s} txs`);
    
    // Analisis 5 transaksi pertama untuk melihat siapa yang masuk
    console.log(`   📋 5 Transaksi Pertama:`);
    for (let i = 0; i < Math.min(5, sorted.length); i++) {
      const s = sorted[i];
      const dt = (s.blockTime || genesisTime) - genesisTime;
      console.log(`      [#${i+1}] +${dt}s | Sig: ${s.signature.slice(0, 16)}... | Err: ${Boolean(s.err)}`);
    }
  } catch (err) {
    console.log(`\n❌ ${t.name} ERR: ${err.message}`);
  }
}

async function run() {
  for (const t of tokens) {
    await analyzeOnChain(t);
    // Delay agar tidak terkena 429 rate limit
    await new Promise(r => setTimeout(r, 600));
  }
}

run();
