# Tambahan tunggu 10 detik pada seluruh histori tersimpan

Snapshot dibekukan **03-12-2026 10:48:44 WIB**. Seluruh 2.189 eksekusi tersimpan diperiksa sebagai sumber harga, dengan 649 mint unik. Tidak ada perubahan worker, policy, atau order.

## Cakupan

- **Adaptive asli:** 348 entry. Keduanya dapat direplay pada 217 token yang sama; 121 tidak mempunyai lintasan cukup untuk salah satu/kedua exit dan 10 mempunyai ketidaksesuaian harga entry. Hasil 131 token tersebut tidak dikarang atau digabung ke laba.
- **Seluruh token unik:** 649. Untuk 301 mint tanpa Adaptive, entry lane paling awal dipakai sebagai referensi sintetis, lalu diberlakukan aturan exit pembanding yang sama. Ini perluasan studi harga, bukan klaim bahwa Adaptive benar-benar pernah membeli semua token itu. 275 dapat dibandingkan, 364 tidak cukup data, 10 harga tidak konsisten.
- Lima lane pada token yang sama tidak dihitung sebagai lima peluang independen. Perluasan referensi token dapat mengubah konteks simbol pertama; hasil 275 dan 217 saling tumpang-tindih dan tidak boleh dijumlahkan.
- Pemilihan pasangan yang outcome-nya cukup teramati dapat menimbulkan bias seleksi. Sampel dengan cakupan 600s yang ditentukan lebih awal juga ditampilkan terpisah.

## Aturan perbandingan

TP +75%, SL −20%, tanpa trailing, hold 270s, cap umur pool 310s dipakai sama pada kedua skenario agar konsisten dengan studi entry-wait sebelumnya. Pengaman simbol pertama/pasca-rug dipertahankan dari metadata yang tersedia dan bootstrap. Waktu hold dimulai pada entry baru; umur pool tidak direset.

Timer 10s dihitung relatif terhadap waktu buy/posisi dibuka pada histori, sebagai proxy akhir pemeriksaan dan buy quote sukses. Timestamp WS gate lolos tidak sama dengan titik itu dan belum menjadi field eksplisit histori trade. Setelah timer, model menunggu quote berikutnya dengan latency 2s dan toleransi maksimal 15s. Bila route sudah gagal sebelum buy, entry dilewatkan.

Stake tetap **$0,50 per order**. Fee: model dashboard 1% buy + 1% sell serta 0,000225 SOL per transaksi. Harga SOL/USD diperkirakan dari stake historis. Buy tertunda diberi premium 1%, sell diberi diskon 1%; ini bukan harga buy historis yang benar-benar diarsipkan. Replay tidak menjalankan ulang seluruh pemeriksaan bundler/security atau pemilihan policy 15 menit berdasarkan outcome baru.

## Hasil perbandingan berpasangan

| Cakupan | Token dengan hasil berpasangan | Net tanpa tunggu | Net tunggu10 | Perubahan | Failure tanpa → tunggu10 | Entry dilewatkan |
|---|---:|---:|---:|---:|---:|---:|
| Adaptive asli | 217 | $+3.35 | $+5.67 | $+2.32 | 30 → 23 | 7 |
| Seluruh mint, termasuk referensi lane lain | 275 | $-21.46 | $-13.29 | $+8.17 | 80 → 61 | 19 |

Hasil mendukung bahwa tambahan tunggu dapat menghindari sebagian token yang segera kehilangan route, tetapi belum mengubah seluruh histori yang dapat dihitung menjadi profit. Angka merupakan replay strategi, bukan PnL yang benar-benar direalisasikan bot.

## Pemeriksaan pada sampel cakupan 600s yang tetap

| Cakupan | Token | Net tanpa tunggu | Net tunggu10 | Failure tanpa → tunggu10 |
|---|---:|---:|---:|---:|
| Adaptive asli | 119 | $-1.79 | $-0.44 | 30 → 23 |
| Seluruh mint | 147 | $-16.34 | $-10.43 | 58 → 42 |

Sampel cakupan tetap masih negatif dalam kedua skenario. Keuntungan absolut bergantung pada cakupan data: histori dengan failure cepat lebih mudah dinyatakan selesai, sementara pemenang lama yang arsipnya terputus lebih sering dikeluarkan. Karena itu angka positif 217 token tidak boleh dijual sebagai bukti seluruh bot pasti profit.

## Pemeriksaan tambahan memakai snapshot rules entry

Bila snapshot entry policy tersedia, parameter pada snapshot tersebut ditahan tetap selama replay. Ini tidak merekonstruksi perubahan rules di tengah trade.

| Token berpasangan dengan snapshot | Net tanpa tunggu | Net tunggu10 | Failure tanpa → tunggu10 |
|---:|---:|---:|---:|
| 101 | $+0.80 | $+3.79 | 12 → 7 |

## Interpretasi

Penambahan 10s membaik secara arah pada ketiga pemeriksaan, namun belum merupakan hasil forward dari fitur wait yang dipasang pada bot. Entry sintetis, quote buy proxy, histori yang tidak lengkap, dan asumsi rules tetap membuat cakupan ini berbeda dari menjalankan ulang bot secara menyeluruh.

Calon implementasi perlu timestamp akhir seluruh gate, observasi pra-entry, quote buy/sell baru, serta cek ulang kondisi gate sebelum buy. Tidak boleh langsung memakai quote lama setelah timer selesai. Menunggu tidak membuktikan whale/LP aman. Evaluasi tetap mengikuti batas 6 token unik / 2 jam; studi seluruh histori ini hanya penelitian untuk menilai perubahan.

## Reproduksi

```bash
node scripts/research-all-entry-wait.mjs \
  data/research/2026-12-03-all-entry-wait/snapshot.json \
  data/research/2026-12-03-all-entry-wait/dataset.json \
  /tmp/all-entry-wait-reproduction
node scripts/research-all-entry-wait.mjs \
  data/research/2026-12-03-all-entry-wait/all-token-reference-snapshot.json \
  data/research/2026-12-03-all-entry-wait/all-token-reference/dataset.json \
  /tmp/all-token-entry-wait-reproduction
node --test scripts/test-research-entry-wait.mjs
```

Snapshot dan dataset besar dipertahankan lokal di direktori data tersebut. Semua exclude reason dan nilai per-token tersedia pada CSV/JSON.
