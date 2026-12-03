# Rute GMGN dan pembanding PumpSwap Adaptive

Worker Flash memeriksa hop yang menangani mint pada `routePlan`. Jika tracker
memiliki alamat PumpSwap yang dituju, quote buy harus menunjuk ke alamat itu.
Nama luar seperti `jupiter` tidak mengidentifikasi pool. Posisi menyimpan pool
yang benar-benar dikembalikan. Saat exit, worker mencoba pool posisi. Jika
rutenya tidak cocok atau tidak bisa dipakai, worker meminta quote tanpa
penguncian pool dan memilih keluaran SOL yang lebih besar dari quote valid.

Untuk Lane 5, `adaptive-entry-waits.jsonl` mencatat gate, selesai tunggu,
keputusan cek ulang, tiap percobaan dan quote valid pertama. Catatan rute hanya
memuat metadata pool dan nilai quote. `adaptive-exit-routes.jsonl` mencatat
quote sell utama dan cadangan.

Di dry-run, pembanding membaca pool dengan SDK resmi PumpSwap dan RPC Solana.
Ia meminta quote buy setelah penundaan dan cek ulang Adaptive pada sinyal yang
sama dengan GMGN. SDK menangani fee pool dan dampak jumlah swap. Pembanding
mendukung dua orientasi pool SOL/token. Pool tanpa pasangan SOL dan cadangan
SOL di bawah modal diberi alasan gagal tersendiri. Posisi simulasi menggunakan
quote sell berkala, TP, SL, trailing, cap umur, pengaman hold, dan sinyal exit
darurat yang sama. Data price quote disampel setiap dua detik. Pengaman hold
dihitung dari salinan state Adaptive saat sinyal siap, tanpa mengubah state
guard atau riwayat yang dipakai auto-promote. Perbandingan ini mengukur
ketersediaan quote, bukan transaksi yang berhasil masuk blok.

Varian pemulihan memakai quote buy yang sama dengan pembanding PumpSwap.
Ia mencatat acuan harga tertinggi yang sudah diamati sebelum penurunan lebih
dari 20% di pool yang sama. Jika harga belum kembali ke acuan sebelum entry,
varian ini dapat meminta quote sell saat mencapai 98% harga acuan dan terlihat
profit bruto. TP, SL, trailing, cap dan exit darurat masih bisa mendahului
target. Target 98% bersifat eksperimen paper. Dump sebelum tracker berlangganan
dapat terlewat. Sampel penurunan harga tidak mengidentifikasi wallet penyebabnya.

`adaptive-paper-comparison.jsonl` menggabungkan hasil paper dengan ID sinyal
yang sama. Perhitungan GMGN mengikuti model dashboard. PumpSwap memakai fee
di dalam quote SDK dan estimasi base serta priority fee untuk jalur RPC biasa.
Simulasi sensitivitas menerapkan kira-kira 1% harga lebih buruk per sisi pada
proceeds. Angka ini tidak termasuk tip relay opsional atau deposit akun token.
Quote yang tidak tersedia karena RPC error dicatat sebagai hasil yang belum
dapat dinilai. Cadangan nol yang diamati dicatat sebagai kerugian penuh model.

Untuk menampilkan hitungan sinyal, median dan p90 latensi, kegagalan, serta
perbandingan harga dan laba yang mempunyai pasangan di pool sama:

```sh
node scripts/report-flash-paper-routes.mjs
```

Kumpulkan minimal 30 sinyal berurutan. Periksa jumlah pasangan dan jumlah
salah rute sebelum menilai jalur mana yang unggul.
