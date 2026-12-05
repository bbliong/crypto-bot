# Hasil POST-EXIT CONTINUATION RE-ENTRY Lane 5

Implementasi selesai di branch `feat/post-exit-reentry`, worktree `/home/bbliong/project/crypto-bot-post-exit-reentry`. Dasar: HEAD branch live `feat/headless-websocket-all-lanes` saat mulai, `3ce48eb9959057a9766593d579d8af50f3a6ffad`.

Working tree live tidak diubah. Tidak ada restart service, apply policy, deployment, atau transaksi ke jaringan saat pengerjaan.

## Perilaku

- Konfigurasi bawaan yang ditambahkan: aktif, maksimal **2 re-entry per mint**, kenaikan minimal **15% dari harga exit**, jendela **180 detik sejak exit**, faktor stake **1,0**.
- Exit awal memenuhi syarat jika PnL **lebih besar dari −50%**, harga exit positif, dan bukan exit rugpull, pencabutan LP, no-route, atau shutdown. Exit awal rugi kecil masih memenuhi syarat sesuai ambang mandat.
- Shadow `POST_EXIT_SHADOW` yang sudah ada menilai harga WS dan quote AMM. Ketika syarat terpenuhi, Lane 5 menunggu minimal **10 detik**, memeriksa ulang keamanan, policy, guard, posisi terbuka, kelangsungan shadow/pool, dan cap umur pool; kemudian meminta quote BUY baru. Quote baru juga harus masih mencapai ambang kenaikan. Gate umur sinyal pool baru tidak dipakai ulang pada continuation; cap umur pool policy tetap berlaku.
- Tidak boleh ada posisi mint yang sama di lane mana pun atau daftar posisi background. Frame berulang tidak membuka entry ganda. Lane 1–4 tidak menerima re-entry ini.
- Posisi diberi `entryClass: REENTRY_1` atau `REENTRY_2`. `parentExitReason` dan `parentPnl` (persen) tersimpan di posisi, `behaviorState`, state di disk, serta `trades.jsonl`. Audit tunggu entry juga mencatat kelas re-entry.
- Setelah re-entry untung, exit tersebut menjadi patokan harga dan waktu baru bagi re-entry berikutnya. Re-entry impas/rugi kecil tidak meneruskan rantai. PnL **≤ −50%** atau exit rug/LP/no-route memblokir rantai mint itu seterusnya. Kerugian pada mint lain tidak memblokir mint ini; **D1 tetap OFF**.
- Jumlah re-entry dan larangan mint dibangun kembali dari seluruh arsip trade serta posisi terbuka saat startup. Kandidat beserta konfigurasi exit-nya tersimpan dalam checkpoint shadow. Restart tidak menghapus batas jumlah atau menghidupkan kandidat lama yang sudah dipakai.
- Re-entry menunggu sisa jendela guard posisi induk: first-symbol **90 detik**, post-rug **60 detik**, dihitung sejak entry induk. Pemicu post-rug baru juga dihormati. Guard untuk posisi baru tetap dipasang melalui mekanisme lama; batas hold dihitung sejak posisi baru benar-benar dibuka. `pauseEntries` tetap membatalkan entry, termasuk ketika quote sedang diproses.
- Parameter TP/SL/trailing/timeout/cap memakai policy aktif. Stake = **stake normal saat entry × faktor band (jika ada) × faktor re-entry**. Mint band tetap menyimpan `devHoldingBand` dan kelas band dalam `behaviorState.selectedClass`; batas hold band **60 detik** tetap berlaku, termasuk sesudah restart/perubahan policy. `entryClass` posisi menyimpan urutan re-entry.
- Shadow tetap berhenti sesuai mekanisme lama: dua respons tanpa likuiditas atau Dev/Lead berpindah token. Sinyal penarikan LP membatalkan kelayakan re-entry walaupun shadow riset masih berjalan. Asal entry yang hanya boleh paper tetap tidak boleh mengirim real BUY pada re-entry.

## File yang diubah

| File | Perubahan |
| --- | --- |
| `scripts/flash-post-exit-reentry.mjs` | Pembaca/validasi konfigurasi, histori per mint, kandidat exit, syarat pemicu dan penolakan. |
| `scripts/run-flash-syndicate.ts` | Integrasi shadow WS/AMM, tunggu dan quote baru, guard, stake band, pemulihan histori, metadata posisi/trade. |
| `data/follower-flash/adaptive-behavior-config.json` | Kunci `reentry` aktif dengan angka bawaan mandat; `enableD1` tetap `false`. |
| `tests/flash-post-exit-reentry.test.mjs` | 6 tes aturan/config/histori. |
| `scripts/test-flash-post-exit-reentry-integration.mjs` | 29 tes alur runner produksi dengan waktu, browser, dan quote tiruan. |
| `HASIL-REENTRY.md` | Laporan ini. |

## Verifikasi

**158 tes lulus, 0 gagal** pada suite akhir:

```bash
node --import tsx --test --test-reporter=spec \
  tests/flash-*.test.mjs \
  tests/codex-adaptive-engine.test.mjs \
  tests/codex-adaptive-wave-v3.test.ts \
  scripts/test-flash-adaptive-*.mjs \
  scripts/test-flash-post-exit-reentry-integration.mjs \
  scripts/test-flash-pumpswap-paper.mjs \
  scripts/test-flash-recovery-quote-trial.mjs
```

Cakupan meliputi pemicu WS dan AMM, tunggu 10 detik, quote yang turun lagi, parent trade, rantai dan batas jumlah, rug permanen, jendela kedaluwarsa saat menunggu, konfigurasi nonaktif/berubah, guard 90/60, pause/LP/rotasi saat quote, posisi background, cap pool, band beserta perkalian stake, pemulihan setelah restart, larangan real BUY untuk asal paper, serta regresi adaptive/band/shadow/policy/worker.

Bukti alur runtime berasal dari pemanggilan metode runner produksi dalam tes terisolasi: log re-entry diperiksa, posisi baru diamati, checkpoint dipulihkan, dan record `trades.jsonl` dibaca ulang. **Fitur belum diaktifkan di runtime service live**, sesuai batas pengerjaan.

Pemeriksaan TypeScript langsung untuk runner **lulus**:

```bash
node node_modules/typescript/bin/tsc --noEmit --target es2023 \
  --module nodenext --moduleResolution nodenext --esModuleInterop \
  --skipLibCheck scripts/run-flash-syndicate.ts
```

Temuan pemeriksaan tambahan di luar suite lulus di atas:

- `npm run typecheck`: **203 error bawaan repo**. Dibandingkan dengan checkout terisolasi commit dasar; hasil identik setelah normalisasi path. Tidak ada tambahan error.
- `tests/browser-swap-route.test.ts`: **4 lulus, 2 gagal**. Dua kegagalan `DistributionProfit4Runtime` pada baris 188 dan 276 juga terjadi pada commit dasar, dengan assertion yang sama. Tidak diperbaiki dalam lingkup re-entry.
- `git diff --check` lulus. HEAD live tetap `3ce48eb9959057a9766593d579d8af50f3a6ffad`; file untracked live yang sudah ada tidak disentuh.

## Konfigurasi dan cara menonaktifkan

Ubah hanya `reentry.enabled` menjadi `false` dalam `data/follower-flash/adaptive-behavior-config.json`, sambil mempertahankan kunci konfigurasi lain. File hilang, kunci `reentry` hilang, atau konfigurasi tidak valid juga menonaktifkan pembuatan kandidat baru dan mempertahankan alur entry/exit biasa.

Konfigurasi dibaca **setiap exit Lane 5**, tanpa restart. Perubahan berlaku untuk exit berikutnya; kandidat yang sudah terbentuk tetap memakai salinan konfigurasi pada exit induknya. Ini juga berlaku saat menonaktifkan.

Rentang valid: `maxPerMint` bilangan bulat 1–10; `minPostExitGainPct` >0 sampai 500; `windowSeconds` >0 sampai 1800; `stakeFactor` >0 sampai 2. Jika objek `reentry` ada, nilai yang tidak diisi memakai angka bawaan termasuk `enabled: true`.

Perubahan sudah dipisah menjadi commit aturan dasar, integrasi runner, dan verifikasi batas keamanan; masing-masing dibuat setelah tes langkah tersebut lulus.
