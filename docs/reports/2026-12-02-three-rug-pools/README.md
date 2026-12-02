# Sinyal sebelum rugpull pada tiga pool

Tanggal kejadian: **1 Desember 2026**, seluruh waktu WIB. Analisis memakai transaksi Solana RPC, snapshot RPC audit sebelumnya, serta harga paper yang tersimpan. Sebanyak **232 respons transaksi** dipertahankan beserta hash. Pemeriksaan ini tidak mengubah worker atau policy.

Tiga tautan yang diberikan adalah pool Meteora DAMM v2 awal. Likuiditas utama yang dipakai trade bot berada di pool PumpSwap lain. Waktu rugpull di bawah adalah penarikan hampir seluruh cadangan SOL dari **pool PumpSwap utama**, bukan transaksi terakhir atau penarikan sisa kecil di DAMM v2.

| Token / pool awal | Mulai pool awal | Mulai PumpSwap | Tarik LP utama | Umur sejak awal / PumpSwap | SOL ditarik |
|---|---|---|---|---|---|
| geeg `Fp19Kgs5` / `D3MmNaFR` | 04:14:57 | 04:15:09 | 04:17:37 | 2m 40s / 2m 28s | 130.501 |
| geeg `6PAXQrwZ` / `GnRiiGwk` | 04:27:41 | 04:28:01 | 04:30:39 | 2m 58s / 2m 38s | 124.938 |
| jack `8tJCVkG4` / `2KqLrwJD` | 10:55:39 | 10:55:56 | 11:09:39 | 14m 00s / 13m 43s | 189.344 |

## Kecepatan distribusi whale

Wallet whale yang diperiksa: `3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34`. Persentase berikut adalah **pengurangan bersih jumlah token relatif terhadap pembelian awal whale**, sesudah memperhitungkan pembelian ulang. Ini bukan persentase total supply token. Menit pertama dihitung dari pembuatan pool PumpSwap; data dibatasi sampai detik ke-59.

| Token | Modal awal whale, sekitar SOL | Pengurangan bersih menit pertama | Pengurangan bersih sebelum rug | Total SOL hasil jual, sekitar | Penjualan terbesar sekali transaksi |
|---|---|---|---|---|---|
| geeg `Fp19Kgs5` | 50.01 | 20.50% | 31.19% | 39.70 | 10.58 SOL / 10.24% saldo token saat itu |
| geeg `6PAXQrwZ` | 50.01 | 20.69% | 34.39% | 43.03 | 10.99 SOL / 10.16% saldo token saat itu |
| jack `8tJCVkG4` | 85.00 | 3.53% | 33.95% | 156.28 | 2.32 SOL / 1.10% saldo token saat itu |

Jumlah penjualan SOL merupakan arus masuk bersih wallet yang disesuaikan fee transaksi dan WSOL, masih bisa mengandung rent akun atau transfer lain dalam transaksi yang sama. Angka tersebut bukan bukti laba bersih wallet. Total pembelian termasuk pembelian ulang tersedia dalam JSON.

Dua geeg mengalami pengurangan sekitar 20% pada menit pertama, sedangkan jack baru 3,53%. Ketika rugpull terjadi, ketiganya justru sudah berkurang hampir sama, 31–34%. Jadi **kecepatan distribusi lebih membedakan ketiga contoh ini daripada persentase akhir kepemilikan whale**.

Pada geeg Fp19, penjualan 10,58 SOL terjadi pukul 04.15.54, **103 detik sebelum rugpull**. Pada geeg 6PAX, penjualan 10,99 SOL terjadi pukul 04.28.37, **122 detik sebelum rugpull**. Masing-masing menjual sekitar 10,2% saldo token whale pada saat transaksi. Jack tidak mempunyai satu penjualan whale ≥10 SOL; penjualan terbesarnya sekitar 2,32 SOL dan whale tetap melakukan pembelian ulang. Tidak ditemukan swap wallet Lead terpantau pada ketiganya sebelum drain.

## Penarikan LP kecil juga terjadi pada pool utama

- `Fp19Kgs5`: [04:15:39 — 1.106061 SOL](https://solscan.io/tx/46cvtbq4w1tkhXdatTKYx7RezniNzoThyfqCUAoeQ3Bpoyw4tWowpYcsPHnwhQbYyfY8BiMCeewetscAaLPzDift), sekitar 1.00% cadangan pool utama; **118 detik sebelum drain**. SOL dan token berkurang bersamaan dan instruksi `Withdraw` membakar LP.
- `6PAXQrwZ`: [04:28:46 — 1.134631 SOL](https://solscan.io/tx/2j17umRMRojtbd2F7YZRXx5knGQ8kmKnjgv3wKYi2r8D8oDkmhJNDoN5b63UQJEC4xVdNBCWcdhyDLtP2Qt1s1h4), sekitar 1.00% cadangan pool utama; **113 detik sebelum drain**. SOL dan token berkurang bersamaan dan instruksi `Withdraw` membakar LP.

Log bot mengabaikan kedua penarikan ini karena nilainya di bawah batas 15 SOL. Label log menyebutnya “decoy”, tetapi saldo akun transaksi membuktikan bahwa penarikan berasal dari pool utama. Besaran SOL saja tidak membuktikan identitas pool. Pada jack, riwayat creator tidak mempunyai transaksi di antara blok pembuatan PumpSwap dan transaksi drain; tidak ada penarikan LP kecil terpisah seperti pada dua geeg.

Namun, pada sampel historis 16 token yang diperiksa untuk 90 detik pertama, penarikan LP parsial muncul pada **6/8 token dengan paper −100% dan 7/7 token dengan paper menang**; satu token paper loss lainnya tidak memilikinya. Sampel ini dipilih untuk riset dan tidak mewakili semua token. Penarikan 1% belum layak menjadi pemicu exit tunggal.

Ketiga creator menerima **100% LP yang dicetak pada pembuatan PumpSwap**. Sebelum drain, creator geeg masih memegang sekitar 99% LP awal, sedangkan creator jack 100%. Risiko kontrol likuiditas ada sejak awal pada ketiganya; hal ini menjelaskan kemampuan menarik LP, tetapi tidak menentukan waktunya.

## Pembanding terhadap trade menang

Pada audit sebelumnya, penjualan whale/lead ≥10 SOL ketika posisi paper masih terbuka muncul pada **4/8 trade rugpull dan 12/25 trade menang**. Karena itu, penjualan besar saja bukan pemisah rugpull dan menang.

Dari 42 trade historis, 37 mempunyai pool utama dan pembelian awal whale yang bisa diidentifikasi serta belum drain saat observasi menit pertama. Pengurangan bersih whale ≥20% saat itu muncul pada **4/6 trade rugpull, 4/23 trade menang, dan 7/8 trade loss**. Tiga trade tidak memiliki identitas pool utama yang cukup; dua rugpull sudah terjadi sebelum menit pertama. Ini perbandingan deskriptif: sebagian posisi paper sudah keluar sebelum detik ke-60, sehingga angka ini bukan hasil simulasi aturan exit.

## Bundler, arus pembelian, dan harga

Dalam jendela 15 detik sebelum sampai 30 detik sesudah penjualan besar, bundler yang dikenali justru masih net buy: sekitar **+10,50 SOL pada Fp19 dan +6,84 SOL pada 6PAX**. Wallet lain yang belum terklasifikasi juga net buy sekitar +15,34 dan +15,51 SOL. Data ini tidak mendukung kesimpulan bahwa semua bundler sudah keluar lebih dahulu. Wallet belum terklasifikasi belum dapat disebut pembeli manusia.

Harga positif dan aktivitas ramai tidak menghalangi drain. Quote AMM paper terakhir pada dua geeg masih sekitar **+41,20% dan +34,72%** terhadap harga entry, sekitar setengah detik sebelum waktu blok drain. Pada jack, quote terakhir yang tersimpan sekitar **+34,82%**, tetapi sudah berumur **62 detik** saat drain; satu menit terakhir tidak tercakup shadow lama. Observasi harga sebelum sinyal tidak menjamin harga sell setelah sinyal.

Jack telah ditutup Lane 5 pada **10.58.41 WIB**, dengan PnL paper tercatat **+39,93%**, lalu dev menarik likuiditas utama pada 11.09.39. Label trade menang dan kejadian rugpull setelah exit bisa berlaku bersamaan. Angka PnL di sini mengikuti histori paper, bukan perhitungan tambahan laba bersih setelah semua fee.

## Interpretasi yang didukung data

Kandidat untuk penelitian berikutnya adalah kombinasi **kecepatan pengurangan token whale pada umur pool yang sama**, penarikan LP dari pool utama, penguasaan LP oleh dev, dan arus pembelian bersih. Ketiga contoh ini belum membuktikan aturan prediksi. Evaluasi berikutnya perlu memasukkan token yang rug sebelum 60 detik, membedakan sinyal sebelum dan sesudah exit aktual, serta memakai quote sesudah sinyal dan biaya transaksi.

## Alamat dan bukti penarikan utama

- **geeg** mint `Fp19Kgs5TiFagrtQRp7oCaFd7NFptbNiUofYrEsNnDee`; creator `BoqttVXZ8miUBWqAozsbJ1RfFEXXVow6C9VkgNJotKqw`; pool utama `4kEr8Y2GbUcHupjwEy43tapesaN2A9HxkGePA7EAfJxM`; [transaksi drain](https://solscan.io/tx/4mz5fc6VBqo8KvzMQc2XErndR7ZHnd8MdNrRe6Gz4XLwU1zU7Kx99uFrnsTcvfongye7oRqJLjLV183szqtkMSFb).
- **geeg** mint `6PAXQrwZ3cdhgM6dkLHsRZrjRJuCMUchisdZPRgkDh1H`; creator `3ANbPy4x1kBnC55HX8xviFzbW2vjLyhY226V578SguyG`; pool utama `3q5RHLLwz7FXzYDXv83kE7wwdzTr6a9dpMftXX3PzkaL`; [transaksi drain](https://solscan.io/tx/4Yk8Za7f8aNA7VuUDu9NCLaHm6DzVvpks9N2zJ9oTs45ix6vSJiLSRVzHdUT9RsTHiWNd8f6X23PpgMTzHhNNr5h).
- **jack** mint `8tJCVkG4AZvBbuwVtWUGjPgxKkX8g38TC8ZhpWLVPid1`; creator `3ANbPy4x1kBnC55HX8xviFzbW2vjLyhY226V578SguyG`; pool utama `B9gocr3b3qZhkGdjEqPBKXHfrfaE7diEVd7Y9tbpKw9f`; [transaksi drain](https://solscan.io/tx/2r9AFyxa8gApSwujfgCA3yDN2Ma9CoUSC6spxmXzCu58SFFZBEF4zosbg4NtbWxkcFdKass15nKWLigQgHq8gSaA).

## Reproduksi

Input dan respons RPC dipertahankan sebagai snapshot. Respons mentah berada lokal di `data/research/2026-12-02-three-rug-pools/raw/`; hash setiap respons tercantum dalam `analysis.json`. Berkas respons mentah tidak dimasukkan ke Git. Pengambilan Solscan melalui web diblokir verifikasi browser; bukti diperiksa dari respons RPC dan snapshot sebelumnya.

```bash
python3 scripts/research-three-rug-pools.py \
  docs/reports/2026-12-02-three-rug-pools/input.json \
  docs/reports/2026-12-02-three-rug-pools \
  --raw-dir data/research/2026-12-02-three-rug-pools/raw
```

Assertions memeriksa kecocokan signature respons, status transaksi, instruksi pembuatan/penarikan pool, identitas pool dan mint, penguasaan LP awal, konsistensi perubahan saldo whale sampai saldo akhir, serta cakupan pagination creator/Lead untuk jack. Perbandingan kecepatan historis berasal dari audit terdahulu yang hash sumbernya disimpan pada input.
