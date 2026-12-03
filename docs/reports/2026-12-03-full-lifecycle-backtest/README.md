# Backtest Adaptive dengan seluruh data harga yang tersimpan

Snapshot dibekukan **03-12-2026 08:24:58 WIB**. Histori Adaptive: 27-11-2026 02:12:20 sampai 03-12-2026 08:17:03 WIB. Analisis ini menyimpan hasil penelitian dan proposal; tidak mengubah worker, pengaman, atau policy live.

## Cakupan dan batas data

- 346 entry Adaptive dari ledger aktif dan arsip, dideduplikasi; 30,647 observasi harga AMM dan 39,897 sampel WS sesudah penyambungan per mint.
- 183 entry cukup untuk perbandingan yang sama bagi semua kandidat; 10 mempunyai ketidaksesuaian harga entry/router dan dikeluarkan. Histori lain tetap diaudit, tetapi tidak diisi menggunakan harga terakhir untuk mengarang exit.
- 52 dari entry pembanding mempunyai kejadian akhir yang teramati: 16 berakhir pada bukti dua kali AMM no-route, 36 pada histori trade −100%. Ini bukan klaim bahwa seluruh 346 token mempunyai arsip WS sampai akhir kehidupan on-chain.
- Penutupan shadow karena Lead pindah token, tab reload, timeout lama, atau shadow masih aktif merupakan data terpotong. Harga yang terjadi setelah akhir observasi tidak diketahui.
- Sampel pembanding memuat 132 simbol pertama dengan cap 90s dan 51 simbol berulang yang dapat memakai timeout lebih panjang. Cap setelah rugpull tetap 60s.
- Seleksi cakupan dapat lebih banyak memasukkan rugpull yang cepat teramati dibanding trade menang lama yang tidak mempunyai shadow. Hasil sampel tidak boleh dianggap mewakili semua token yang pernah dipantau.

## Metode

Entry dipertahankan seperti histori, hanya aturan exit yang dibandingkan. Harga dari seluruh lane, shadow yang selesai, checkpoint aktif, dan berkas shadow stream disambungkan pada waktu absolut dan dinormalisasi terhadap harga entry masing-masing. Return shadow yang memakai acuan entry berbeda tidak langsung dipakai.

WS dan AMM dapat memicu TP/SL/trailing; harga fill selalu memakai quote AMM pertama sesudah pemicu, maksimal menunggu 15s. Timestamp WS yang hanya mempunyai detik ditempatkan pada akhir detik (+999ms) supaya tidak mengambil quote yang sebenarnya mendahului sinyal. Tidak ada interpolasi atau asumsi fill tepat pada ambang. Sensitivitas memakai delay 2s/5s dan tambahan slippage sell 1%. Ini tetap estimasi dari sampel harga, bukan rekonstruksi semua frame WS atau eksekusi swap historis.

Fee mengikuti model dashboard: 1% buy + 1% sell dan 0,000225 SOL per transaksi; rugpull dihitung biaya buy saja. Harga SOL/USD diperkirakan dari rasio stake historis. Semua hasil dolar utama memakai stake tetap **$0,50 per entry**. Fee merupakan estimasi, bukan biaya transaksi yang sudah benar-benar dibayar.

Sebanyak 3430 kombinasi diteliti. Pembagian kronologis: **128 latih dan 55 uji**, dengan data uji mulai 02-12-2026 03:26:05 WIB. Kombinasi tanpa TP/SL hanya pembanding penelitian dan tidak ditawarkan sebagai policy live. Kandidat tidak dipilih ulang berdasarkan laba data uji.

Untuk proses adaptive, tiap keputusan hanya memakai 12 lintasan terdahulu yang sudah cukup teramati pada saat keputusan, dengan review pada bucket 15 menit. Pemeringkatan memakai estimasi net setelah fee. Uji proses yang lebih terkendali membatasi SL minimal −30% dan jumlah rug pada window latih tidak lebih besar daripada baseline pada window yang sama; ini membatasi fitting, bukan menjamin hasil masa depan. Entry di luar sampel yang tidak bisa disimulasikan memakai hasil asli hanya untuk melanjutkan konteks pengaman, dan tidak dimasukkan ke laba pembanding.

## SL keluar sebelum pemulihan

Dari 43 STOP LOSS, 40 memiliki observasi lanjutan. Sebanyak 32 sempat kembali ke harga entry dan 14 sempat mencapai +60%. Ini kesempatan yang terlihat setelah kejadian, bukan laba yang otomatis bisa direalisasikan.

Tujuh dari 14 pemulihan +60% tersebut adalah simbol pertama dan baru mencapai +60% setelah detik ke-90. Melonggarkan SL saja tetap tidak menangkapnya bila cap 90s dipertahankan. Data per token tersedia di `sl-recovery.json`.

## Perbandingan pada 183 entry yang sama

| Skenario | Net seluruh sampel | Net 55 data baru | Rug seluruh sampel | Rug 55 data baru |
|---|---:|---:|---:|---:|
| Baseline TP60 / SL−20 / 90s | $-1.20 | $+0.61 | 24 | 6 |
| Hanya SL menjadi −25 | $-0.23 | $+0.98 | 25 | 6 |
| TP60 / SL−20 / timeout600s | $+1.50 | $+2.18 | 27 | 7 |
| TP160 / SL−20 / timeout600s | $+6.84 | $+2.50 | 27 | 7 |
| Proposal terbaru TP200 / SL−25 / TR90–30 / 600s | $+4.13 | $+2.90 | 29 | 7 |
| Kandidat risiko latih terkendali TP160 / SL−25 / TR20–8 / 600s | $+1.62 | $+1.25 | 24 | 6 |

Baris proposal terbaru dipilih dari 12 trade matang terakhir yang berada di dalam periode data baru; hasil 55 trade pada baris itu bukan validasi independen atas pemilihan proposal tersebut. Kandidat risiko latih terkendali dipilih dari data latih dengan rug dan drawdown tidak melebihi baseline pada data latih.

## Hasil proses adaptive tanpa memakai data masa depan

Review 15 menit menghasilkan 136 keputusan. Pada 55 entry uji, proses terkendali menghasilkan net **$+1.44**, dibanding baseline **$+0.61**. Rug berubah dari 6 menjadi 7. Pada seluruh 183 entry, net proses terkendali **$+0.67**.

Pemeriksaan prefix memastikan keputusan sebelumnya tetap identik ketika 46 entry masa depan dibuang. Seluruh timestamp input training tidak melampaui waktu keputusan. Riwayat keputusan tersedia di `decision-audit.json`.

## Kandidat berikutnya pada snapshot ini

Kandidat tertinggi pada 12 lintasan matang terakhir: **TP +200%, SL -25%, trailing aktif +90% dengan jarak 30 poin persentase, timeout 600s, cap umur pool 640s**. Pengaman simbol pertama 90s dan setelah rugpull 60s tetap aktif; timeout efektif memakai batas yang paling pendek.

Net fit 12 trade **$+0.94**, dibanding baseline **$-0.14**, masing-masing 1 dan 1 rugpull. Ini kandidat **uji paper**, bukan parameter permanen atau bukti laba masa depan. Dibanding seluruh histori pembanding, proposal lebih menguntungkan tetapi jumlah rug meningkat dari 24 menjadi 29; kandidat tidak boleh disebut sudah lebih aman.

Alternatif yang lebih konservatif dari data latih adalah TP +160%, SL -25%, trailing +20% / jarak 8 poin, timeout 600s. Pada 55 data uji, net $+1.25 dan 6 rug, sama dengan jumlah rug baseline. Pada 12 matang terakhir alternatif ini lebih kecil labanya; pemilihan antara menjaga modal dan mengikuti kondisi baru belum bisa disamakan dengan jaminan keselamatan.

## Dampak memperpanjang pengaman simbol pertama

Pengaman tidak diubah. Eksperimen berikut memakai 116 entry yang sama, proposal terbaru yang sama, dan cap pasca-rug tetap 60s:

| Cap simbol pertama | Net 116 entry | Rug |
|---|---:|---:|
| 90s | $-0.45 | 29 |
| 120s | $-0.49 | 32 |
| 180s | $-0.74 | 35 |
| 240s | $-1.51 | 36 |
| 300s | $-0.36 | 36 |
| 600s | $+0.82 | 40 |

Perpanjangan sampai 600s memungkinkan sebagian pemulihan tertangkap, tetapi rug bertambah 11 kasus pada sampel eksperimen ini. Ini tidak mendukung menghapus pengaman secara menyeluruh.

## Sensitivitas dan ketidakpastian

Pemeriksaan delay dan slippage tersedia di `backtest.json`. Beberapa replay delay tidak lagi mempunyai quote cukup untuk satu entry, sehingga jumlah unsupported selalu dicantumkan dan tidak diam-diam dihitung nol. Pada data uji, delay dapat kebetulan meningkatkan harga fill sekaligus menambah rug; hasil tersebut tidak berarti eksekusi lambat lebih baik.

Bootstrap 2.000 kali dengan blok jam entry pada kandidat profit latih tertinggi menghasilkan selisih net terhadap baseline dengan rentang persentil 95% **$-1.96 sampai $+5.70**. Rentang melintasi nol. Ini tidak membuktikan keunggulan stabil di masa depan dan belum memasukkan perubahan entry, market impact ukuran besar, atau semua korelasi antar-wallet.

Lintasan sampai failure juga diuji dengan hold 900s/1800s/tanpa timeout pada sampel yang sesuai (`longHorizon`). Data yang terpotong tidak diperlakukan sebagai harga akhir token. Sampel dengan akhir diketahui lebih banyak berisi rugpull dan tidak cocok dijadikan satu-satunya dasar mengoptimalkan seluruh populasi.

Compound pada JSON memakai modal $20, entry 5% saldo, minimum $0,25, fee di atas, serta cadangan principal untuk posisi yang bertumpuk. Harga quote tidak dihitung ulang untuk ukuran entry yang membesar dan drawdown hanya mengikuti saldo saat penutupan, bukan seluruh perubahan harga posisi terbuka.

## Reproduksi

```bash
node scripts/research-flash-full-timeline.mjs \
  data/research/2026-12-03-full-lifecycle-backtest/snapshot.json \
  data/research/2026-12-03-full-lifecycle-backtest
node scripts/research-flash-full-backtest.mjs \
  data/research/2026-12-03-full-lifecycle-backtest/dataset.json \
  /tmp/flash-backtest-reproduction
node --test scripts/test-research-flash-full-backtest.mjs
```

Snapshot dan dataset besar disimpan lokal dalam `data/research/2026-12-03-full-lifecycle-backtest/` dan tidak dimasukkan ke Git. Hash sumber disimpan pada `validation.json`. Seluruh data besar diproses lewat script; laporan ini memuat ringkasan dan hasil per entry.
