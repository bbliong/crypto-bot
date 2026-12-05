import { Connection, PublicKey } from "@solana/web3.js";

const conn = new Connection("https://api.mainnet-beta.solana.com");

const TARGET_WHALE = "3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34";

async function inspectTransactions(mintStr, tokenName) {
  console.log(`\n======================================================`);
  console.log(`🔍 DETAIL TRANSAKSI TICK-BY-TICK: ${tokenName}`);
  console.log(`======================================================`);
  
  const mintPk = new PublicKey(mintStr);
  const sigs = await conn.getSignaturesForAddress(mintPk, { limit: 100 });
  const sorted = [...sigs].reverse();
  const genesisTime = sorted[0].blockTime || 0;
  
  for (let i = 0; i < Math.min(15, sorted.length); i++) {
    const s = sorted[i];
    const dt = (s.blockTime || genesisTime) - genesisTime;
    
    // Parse transaction
    try {
      const tx = await conn.getParsedTransaction(s.signature, { maxSupportedTransactionVersion: 0 });
      if (!tx) continue;
      
      const accounts = tx.transaction.message.accountKeys.map(k => k.pubkey.toBase58());
      const signer = accounts[0];
      const isTarget = accounts.includes(TARGET_WHALE);
      
      // Deteksi aksi (Buy vs Sell vs Create vs Transfer)
      let action = "UNKNOWN";
      let solTransferred = 0;
      
      const logs = tx.meta?.logMessages || [];
      if (logs.some(l => l.includes("Instruction: Buy") || l.includes("BuyExactQuoteIn") || l.includes("buy_exact_quote_in"))) {
        action = "BUY";
      } else if (logs.some(l => l.includes("Instruction: Sell") || l.includes("SellExactQuoteIn") || l.includes("sell_exact_quote_in"))) {
        action = "SELL";
      } else if (logs.some(l => l.includes("Instruction: Initialize") || l.includes("Instruction: CreatePool") || l.includes("CreateIdempotent"))) {
        action = "CREATE_POOL";
      } else if (logs.some(l => l.includes("Withdraw") || l.includes("RemoveLiquidity"))) {
        action = "REMOVE_LIQUIDITY (RUG)";
      }
      
      // Hitung perubahan SOL signer
      const preSol = tx.meta?.preBalances[0] || 0;
      const postSol = tx.meta?.postBalances[0] || 0;
      const solDiff = (postSol - preSol) / 1e9;
      
      const role = isTarget ? "🐋 TARGET WHALE" : (signer.slice(0, 8) + "...");
      console.log(`   [#${i+1}] +${dt}s | ${action.padEnd(11)} | SolDiff: ${solDiff > 0 ? "+" : ""}${solDiff.toFixed(3)} SOL | Actor: ${role} | Sig: ${s.signature.slice(0, 10)}...`);
    } catch (e) {
      console.log(`   [#${i+1}] +${dt}s | ERR: ${e.message}`);
    }
    await new Promise(r => setTimeout(r, 200));
  }
}

async function run() {
  // 1. BANK (G1 - Sore): Koin yang rugpull kilat
  await inspectTransactions("BBv5ajTPxfZaaUBkginrs7WgLSDhAergkg4dBhNyDdcZ", "BANK (G1 - Sore - Rugpull 57s)");
  
  // 2. BMT (G2 - Semalam): Koin runner yang terbang ribuan persen
  await inspectTransactions("5an3J1W6AehJPk9PCMZ2ASFMELraREyGALAE5uwLwGKq", "BMT (G2 - Semalam - Runner 47m)");
}

run();
