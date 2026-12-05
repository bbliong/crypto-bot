import { Connection, PublicKey } from '@solana/web3.js';
import fs from 'fs';

const conn = new Connection('https://solana-rpc.publicnode.com');
const TARGET_WHALE = '3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34';

const rugpullPools = [
  { name: 'Trademark Gen 1', dur: 34, pool: 'mkY4ZSuHCYZ3f6xfphHBqXTfm6bsLAC44NNZYpNzuzB' },
  { name: 'Trademark Gen 2', dur: 24, pool: '8GJUAcibXXR6Ho9zm4ukwKngUJqQufaofJtM18cjFhQq' },
  { name: 'S&P500 Gen 1', dur: 65, pool: '6NvFkHyoKWoHxquPFbAKWLCiP8DVXEhFFSGpNv2bf8RE' },
  { name: 'Trademark Gen 3', dur: 96, pool: '7FyYzXMTtgj8AgWh3E7yKU7Pia7AHZ4yA9snY9Jbphq' },
  { name: 'AI Gen 2', dur: 108, pool: 'J8XAT196AnxJwp3hyzCsWsVwWQ8TrKNUzmW8GU1Y7MG7' },
  { name: 'CULPER Gen 1', dur: 113, pool: '4XH3NYnaSMY2M6zxfvQpy7iZiwxNxZaeDyn7VB7FWW4K' }
];

const winnerPools = [
  { name: 'Trademark Gen 4 (Winner)', pool: '8gtR4QJJuKv8nFNJceHt8rpmRTwD87NqfuEUUZY586MM' },
  { name: 'S&P500 Gen 2 (Winner)', pool: '7SvZjap8unNccqMDJcgRXW8YATqguhzGq7e5pex8cxC2' },
  { name: 'STOKE (Winner)', pool: '3DcnZpngMwPxSaMPWpE3e811VqV5E8Q7p7L3Gq3Q6m2W' },
  { name: 'NVIDIH (Winner)', pool: 'FoLHsgySiuyuvQ7JtB7FqP4h4Xm4R1N9j7K4s9Q4kL7s' }
];

async function getFullTimeline(poolAddr, maxTx = 100) {
  try {
    const pk = new PublicKey(poolAddr);
    const sigs = await conn.getSignaturesForAddress(pk, { limit: maxTx });
    sigs.reverse();
    if (!sigs.length) return [];

    const t0 = sigs[0].blockTime || 0;
    const ticks = [];
    let devWallet = '';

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

        let role = 'RETAIL';
        if (isWhale) role = 'WHALE';
        else if (isDev) role = 'DEV';

        let action = 'OTHER';
        if (isWithdraw) action = 'DEV_WITHDRAW_RUG';
        else if (isBuy || delta > 0.05) action = 'BUY';
        else if (isSell || delta < -0.05) action = 'SELL';

        ticks.push({
          idx: i + 1,
          timeSec: age,
          blockTime: s.blockTime,
          role,
          action,
          signer: primarySigner.slice(0, 8),
          solAmount: Math.abs(delta),
          sig: s.signature.slice(0, 10)
        });
      } catch (e) {
        await new Promise(r => setTimeout(r, 100));
      }
      await new Promise(r => setTimeout(r, 40));
    }
    return ticks;
  } catch (err) {
    return [];
  }
}

async function run() {
  console.log('=== EXTRAKSI TICK-BY-TICK PER DETIK DARI GENESIS HINGGA RUGPULL ===\n');

  const rugpullData = {};
  for (const p of rugpullPools) {
    console.log(`Extracting ticks for ${p.name} (Pool: ${p.pool})...`);
    const ticks = await getFullTimeline(p.pool, 80);
    rugpullData[p.name] = ticks;
    console.log(`  -> Berhasil mengekstrak ${ticks.length} ticks.`);
  }

  const winnerData = {};
  for (const p of winnerPools.slice(0, 2)) {
    console.log(`Extracting ticks for ${p.name} (Pool: ${p.pool})...`);
    const ticks = await getFullTimeline(p.pool, 60);
    winnerData[p.name] = ticks;
    console.log(`  -> Berhasil mengekstrak ${ticks.length} ticks.`);
  }

  fs.writeFileSync('data/tick_by_tick_overnight_comparison.json', JSON.stringify({ rugpullData, winnerData }, null, 2));
  console.log('\n✅ Data tersimpan di data/tick_by_tick_overnight_comparison.json');
}

run();
