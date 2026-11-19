import { Connection, PublicKey } from "@solana/web3.js";
import { execSync } from "child_process";

const conn = new Connection("https://api.mainnet-beta.solana.com", "confirmed");

const mints = [
  { sym: "GTAVI (02:21)", mint: "CZSpB57ucvkU61JPsx4WiJ1PXhvcsEGkPkVC5SexAPA8" },
  { sym: "GTAVI (02:31)", mint: "9ZUqDXh6GCfWgWGawE9w72kUns3Y1k9XdYf3XEDjPQME" },
  { sym: "DacityCoin (02:51)", mint: "ADURRwWVeibAcj8YcaFy6gxatFFx2UJpccaEnQ6YJk43" },
  { sym: "PS5 (04:05)", mint: "GNbCGxMvJYFRkJSVgRgGeF9Xzo8GEEovdXbsiXWVKemY" },
  { sym: "NVIDIANS (07:41)", mint: "83x5XgbEZaPPe8KQ13TV2ca2PW4Hyi1GwzX4bi4ygz57" },
  { sym: "NVIDIANS (08:08)", mint: "GtVUBcQAxrB39vim7rp1TMtdDKxbeQ9eSufuCtNf4Vx3" },
  { sym: "GTAVI (10:14)", mint: "e2hcCiFi6tHcE3AnvxwRqW753JcEoqPkgztKZsFvCee" },
  { sym: "IDRENT (17:47)", mint: "9QotfRX8ttmgbMggF4kCynSH4LSP4tx7APRYqqTrN7RR" },
  { sym: "IDRENT (17:52)", mint: "DdCLKX4mDz1gbuaxWtKxNrGKtEJEeGHxxiyjM93D3UWG" }
];

console.log("Mengekstrak Pair Address untuk 9 token...");
const mintToPa = {};

for (const { mint } of mints) {
  try {
    const cmd = `journalctl --user-unit=crypto-bot-wallet-follower.service --since="2026-11-18 00:00:00" --grep="${mint}" --grep="pa" -n 2 --no-pager`;
    const out = execSync(cmd, { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
    for (const line of out.split("\n")) {
      if (line.includes("Raw: ")) {
        const d = JSON.parse(line.slice(line.indexOf("Raw: ") + 5));
        if (d.pa) {
          mintToPa[mint] = d.pa;
          break;
        }
      }
    }
  } catch (e) {}
}

console.log("=" .repeat(120));
console.log("HASIL AUDIT ON-CHAIN 100% RIIL DARI SOLANA RPC: 9 TOKEN 'FLAT' (18 NOV 2026)");
console.log("=" .repeat(120));

for (const p of mints) {
  const pa = mintToPa[p.mint];
  if (!pa) {
    console.log(`${p.sym.padEnd(20)} | Mint: ${p.mint.slice(0, 8)}... | ❌ Tidak ada pair address`);
    continue;
  }

  const paPk = new PublicKey(pa);
  const acc = await conn.getAccountInfo(paPk);
  const lamports = acc?.lamports || 0;
  const sol = lamports / 1e9;

  // Cek kapan pool pertama kali dibuat dan kapan tx terakhir
  const sigs = await conn.getSignaturesForAddress(paPk, { limit: 100 });
  const oldestSig = sigs[sigs.length - 1];
  const newestSig = sigs[0];

  const poolCreated = oldestSig ? new Date(oldestSig.blockTime * 1000).toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta" }) : "N/A";
  const poolLastTx = newestSig ? new Date(newestSig.blockTime * 1000).toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta" }) : "N/A";
  const totalTxs = sigs.length;

  const isRugged = sol < 0.1;
  const verdict = isRugged ? `🚨 RUGPULL 100% (Sisa Pool: ${sol.toFixed(4)} SOL)` : `🟢 MASIH HIDUP (${sol.toFixed(2)} SOL)`;

  console.log(`${p.sym.padEnd(20)} | Pool: ${pa.slice(0, 8)}... | Dibuat: ${poolCreated} | Tx Terakhir: ${poolLastTx} (${totalTxs} txs) | Status: ${verdict}`);
}
console.log("=" .repeat(120));
