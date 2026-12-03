# Pola dump awal dan pantulan pertama

Lima mint unik dari tujuh tautan user. Halaman GMGN tidak dapat dibaca oleh web tool; analisis ini memakai snapshot quote bot, bukan pembacaan visual grafik GMGN. Tidak ada perubahan rules live.

## Ruang lingkup harga

Data harga dimulai pada entry bot, saat umur pool tercatat/diestimasi sekitar 31–50 detik. Urutan harga sejak pool lahir sampai sebelum entry tidak lengkap pada snapshot ini. Umur pool memakai timestamp/estimasi yang tersimpan, bukan verifikasi genesis on-chain baru. Kegagalan menemukan pola sesudah entry tidak membuktikan pola tersebut tidak terjadi sebelum entry.

## Definisi pola yang bisa diuji secara kausal

Dalam 60 detik setelah entry, harga turun minimal 10% dari running peak yang sudah teramati, lalu memantul minimal 5% dari low. Varian pantulan gagal menunggu peak pantulan masih di bawah harga entry lalu turun lagi minimal 3%. Label rugpull/akhir hidup tidak dipakai sebagai fitur. Pembanding memakai quote AMM, bukan harga chart atau seluruh frame WS.

| Token | Pola dump–bounce sesudah entry | Failure route sejak entry | Batas bukti |
|---|---|---:|---|
| Omni `2Z6Qbn5H` | Belum terlihat pada quote tersimpan | 34.29s | Fase sebelum entry belum tersedia lengkap |
| GROKIA `5H98MJ8e` | Belum terlihat pada quote tersimpan | 33.54s | Fase sebelum entry belum tersedia lengkap |
| ENCLAUS `H24Vnxa8` | Dump 15.33% pada 14.00s; bounce 8.37% pada 22.00s; gagal 24.00s | 74.77s | Fase sebelum entry belum tersedia lengkap |
| SPEEDY `EPPDKioh` | Belum terlihat pada quote tersimpan | 2.36s | Sangat sedikit observasi sesudah entry |
| ENCLAUS `HxUV47TW` | Dump 14.82% pada 2.28s; bounce 6.32% pada 2.47s | Tidak terkonfirmasi | Shadow berakhir karena Lead pindah token |

ENCLAUS H24 menunjukkan contoh paling jelas: dump dari peak awal ke −8,02% terhadap entry pada detik 14, bounce ke sekitar −0,32% pada detik 22, lalu turun ke −3,94% pada detik 24. Failure tercatat sekitar detik 74,77. Jadi signal pantulan gagal tersedia sekitar 51 detik sebelumnya.

SPEEDY EPP hanya mempunyai dua quote positif sebelum kegagalan pada 2,36 detik sesudah entry. Quote kedua masih sekitar +6,15%; pola dump–bounce tidak sempat terlihat pada arsip post-entry. Stop berdasarkan pantulan sesudah entry tidak dapat melindungi kasus ini dari data yang tersedia. Filter entry membutuhkan observasi pra-entry.

ENCLAUS Hx memiliki dump dan bounce, tetapi shadow berhenti karena Lead pindah token. Tidak ada bukti terminal route pada snapshot ini. Chart bisa memperlihatkan kejadian kemudian, namun waktu rugpull tidak boleh dikarang dari penutupan shadow.

## Pembanding lain

Pada 208 token dengan data cukup untuk label failure 180s: pola ditemukan pada **69 token**. Hanya **7** kemudian mengalami failure dalam 180s; **62** tidak mengalami failure dalam jendela itu. **35** pola terjadi pada token yang trade paper-nya menang. Dari **39** failure cepat, pola tidak muncul pada **32**. Ini tidak mendukung penggunaan dump–bounce sebagai label rugpull tunggal.

Contoh failure lain yang mempunyai dump–bounce sesudah entry:

| Token | Bounce sejak entry | Failure sejak entry |
|---|---:|---:|
| INFINITE `9bqT7Skf` | 18.00s | 93.63s |
| Valueless `C2betVQo` | 34.00s | 133.24s |
| GPU `6zFzEf5b` | 10.00s | 50.60s |
| geeg `Fp19Kgs5` | 48.00s | 129.53s |
| geeg `6PAXQrwZ` | 22.00s | 138.85s |
| BUFFETT `HB6ZaNwZ` | 24.00s | 98.40s |

Contoh trade paper menang yang juga mempunyai pola serupa: KLM ANNbz8ih (+73,49%), KarenBench D8fhBzVG (+15,01%), KarenBench 9y232wZY (+35,11%), dan Fortnite2 HsZ3LZC4 (+20,50%). Ini label hasil trade, bukan klaim pool tidak pernah rugpull kemudian.

## Membandingkan dua jenis exit pada 36 token yang sama

Sesi 600s, stake $0,50, quote berikutnya setelah delay 2s, buffer sell 1%, dan model fee dashboard. Aturan dasar tetap SL−20 / TP75 / hold270 dengan pengaman asli. Signal bounce hanya boleh mendahului pemicu exit dasar; sell yang sudah terpicu tidak bisa dibatalkan oleh informasi kemudian. Tidak ada entry baru.

| Model | Net sesudah biaya | Failure | Trade diubah |
|---|---:|---:|---:|
| Aturan dasar | $+1.94 | 6 | 0 |
| Jual saat pantulan pertama | $+0.76 | 5 | 8 |
| Jual ketika pantulan pertama gagal | $+2.06 | 5 | 3 |

Varian pantulan gagal mengubah hanya tiga kasus:

| Token | Signal sejak entry | PnL replay dasar | PnL replay exit pantulan gagal |
|---|---:|---:|---:|
| ENCLAUS `H24Vnxa8` | 24.00s | -100.00% | -1.41% |
| ENCLAUS `8Be5Ye5Y` | 31.30s | +13.00% | -8.94% |
| MoonMan `2QF5GUxk` | 16.00s | +42.41% | -6.66% |

Pada H24, exit lebih awal menghindari failure besar. Pada ENCLAUS 8Be dan MoonMan, signal yang sama justru memotong pemulihan yang menguntungkan. Perbaikan net sekitar $0,12 hanya berasal dari tiga perubahan pada sampel kecil yang sudah pernah diperiksa; ini eksplorasi, bukan validasi independen untuk mengaktifkan aturan live.

## Implikasi untuk entry dan data berikutnya

Jangan menyamakan setiap pantulan pertama dengan rugpull. Kandidat filter entry harus mengamati fase sebelum buy: apakah bounce merebut kembali level yang hilang, apakah terbentuk higher low, bagaimana arus beli/jual serta cadangan LP saat itu. Sampel harga pra-entry, quote buy/sell, dan seri fitur LP/wallet perlu diarsipkan sejak WS gate. Status quote tersedia sendiri belum menunjukkan LP aman dari penarikan mendadak.

`analysis.json` menyimpan seluruh kasus pembanding yang cocok, varian threshold 10/15% dan rebound 5/10%, metadata lima token, serta replay exit. Tidak ada candle pra-entry yang direkonstruksi atau diinterpolasi sebagai bukti.

```bash
node scripts/research-first-bounce.mjs \
  data/research/2026-12-03-recent-stop-loss/dataset.json \
  /tmp/first-bounce-reproduction
```
