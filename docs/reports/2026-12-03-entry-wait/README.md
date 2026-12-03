# Waktu tunggu setelah rules entry lolos

Penelitian offline untuk tujuan user: menambahkan observasi sebelum buy setelah seluruh pemeriksaan lolos. Tidak ada perubahan rules live atau transaksi. Dataset dibekukan pada studi recent-stop-loss; input besar tetap lokal dan hanya ringkasan yang dibawa ke percakapan.

## Titik awal waktu dan keterbatasan

Field trade tidak menyimpan timestamp eksplisit `rulesPassedAtMs`. Log WS BUNDLER CONFIRMED menandai lolos gate/security sebelum pekerjaan quote dan sinkronisasi pool; ini tidak sama dengan waktu posisi dibuka. Replay tambahan wait memakai waktu buy/entry lama sebagai proxy akhir pemeriksaan beserta quote sukses. Harga sebelum entry lama belum lengkap. Hasil ini belum merupakan replay timer persis dari WS gate pertama.

Untuk uji forward yang tepat, timestamp gate/security selesai, quote siap, mulai pending, cek ulang, dan buy harus dipisahkan. Selama pending, WS dan quote tetap diamati; fresh quote dan rules diperiksa kembali sebelum entry, serta dibatalkan bila route tidak tersedia atau kondisi gate berubah.

## Berapa lama jatuh sebelum memantul?

Definisi terukur: penurunan minimal 10% dari puncak yang sudah terlihat, kemudian rebound minimal 5%, dalam 60s setelah entry historis. Hanya token dengan pola teramati yang masuk statistik durasi. Angka bukan estimasi untuk rugpull yang mati sebelum ada pantulan.

| Kelompok | Jumlah | Puncak ke dasar, mean / median | Dasar ke bounce, mean / median | Entry lama ke bounce, mean / median |
|---|---:|---:|---:|---:|
| Semua pola | 69 | 6.6s / 4.0s | 7.3s / 6.0s | 23.2s / 20.0s |
| Failure <=180s dengan pola | 7 | 8.6s / 6.0s | 6.3s / 4.0s | 25.4s / 22.0s |
| Tanpa failure teramati <=180s, dengan pola | 62 | 6.4s / 3.4s | 7.4s / 6.0s | 22.9s / 19.2s |
| Trade paper menang dengan pola | 35 | 7.1s / 4.0s | 6.3s / 6.0s | 25.1s / 20.0s |

Untuk 69 pola, entry lama ke dasar rata-rata 15,9s, median 12s. Quote mempunyai cadence berbeda, sekitar 2s saat trade dan 10s pada shadow; urutan quote berdekatan juga bisa berasal dari lane berbeda. Median lebih berguna daripada menganggap angka subdetik sebagai presisi waktu pasar. Durasi bounce kelompok failure dan pemenang hampir sama; waktu saja belum menjadi pemisah.

## Bundler dan pembeli lain

Data per-wallet berurutan belum diarsipkan untuk lima token baru yang dikirim user. Berkas shadow-prices berisi harga; ringkasan shadow menyimpan agregat buy/sell dan himpunan buyer, bukan seluruh transaksi bertimestamp dan maker. Karena itu agregat akhir tidak dipakai untuk menjelaskan fase sebelum entry.

Pada audit on-chain sebelumnya ada 16 fase yang seluruh jendelanya tercakup transaksi pool, berasal dari delapan token. Contoh empat rugpull berikut memiliki data fase jatuh yang lengkap. Net positif berarti pembelian bersih, net negatif penjualan bersih.

| Token / fase jatuh | Durasi fase | Net whale | Net bundler dikenali | Net wallet belum terklasifikasi |
|---|---:|---:|---:|---:|
| Valueless `C2betVQo` | 12.0s | -12.18 SOL | +2.62 SOL | +1.12 SOL |
| GPU `6zFzEf5b` | 2.0s | -12.09 SOL | +0.40 SOL | +1.12 SOL |
| geeg `Fp19Kgs5` | 16.0s | -15.74 SOL | +4.13 SOL | +2.49 SOL |
| geeg `6PAXQrwZ` | 6.0s | -13.32 SOL | +0.73 SOL | +1.39 SOL |

Pada fase bounce contoh-contoh itu, bundler yang dikenali dan wallet lain juga masih net buy. Ini sesuai kondisi whale melepas token dan pembelian lain menyerapnya, namun tidak membuktikan pembeli lain manusia atau bahwa bounce sehat. Pola whale net sell + bundler/unknown net buy juga muncul pada FTCG yang trade paper-nya menang: fase jatuh whale −12,43 SOL, bundler +1,10 SOL, dan wallet belum terklasifikasi +4,20 SOL.

`OTHER_UNCLASSIFIED` tidak berarti pembeli asli: dapat mencakup manusia, bot, MEV, atau wallet sindikat yang belum dikenali. Angka antar-fase tidak dibandingkan mentah sebagai laju karena durasinya berbeda. Timing dalam detik blok juga tidak membuktikan urutan sebab-akibat intradetik.

## Replay tambahan tunggu

Sampel tetap 117 token yang cukup untuk sesi 600s, dibagi 81 latih / 36 uji. Stake $0,50, TP75/SL−20/hold270/cap310, guard asli tetap. Delayed buy memakai quote berikutnya setelah latency 2s, maksimal tambahan tunggu quote 15s, dan premium buy 1%; sell didiskon 1%. Fee mengikuti model dashboard. Entry bergeser sehingga hold dan guard dimulai pada entry baru, sedangkan cap umur pool tetap menghitung umur pool.

Perubahan waktu saja:

| Tambahan tunggu | Net 81 latih | Net 36 uji | Entry uji | Failure sesudah entry |
|---|---:|---:|---:|---:|
| 0s | $-4.28 | $+1.97 | 36 | 6 |
| 5s | $-5.26 | $+1.67 | 34 | 4 |
| 10s | $-3.08 | $+2.31 | 34 | 4 |
| 15s | $-3.01 | $+1.71 | 34 | 4 |
| 20s | $-2.80 | $+0.58 | 34 | 5 |
| 30s | $-0.57 | $+0.76 | 32 | 4 |

Wait-only selalu meminta quote tersedia sebelum buy. Pada 10s, dua token yang sudah kehilangan route dilewatkan; tidak diasumsikan bisa membeli token yang sudah gagal. Hasil 10s menarik pada data uji, tetapi dipilih setelah membandingkan beberapa waktu pada cohort yang sudah pernah diperiksa, sehingga tidak boleh disebut waktu optimal tervalidasi. Seluruh hasil latih wait-only masih negatif.

Varian tambahan filter harga: menolak penurunan >=10%, kenaikan >=15% untuk mencegah mengejar harga, atau dump >=10% yang belum kembali ke 98% quote awal sekaligus rebound 5%. Filter diperiksa menggunakan observasi sampai quote baru tiba, sebelum buy. Ini filter eksploratif, bukan replay seluruh gate bundler/security asli.

| Wait + filter harga | Net latih | Net uji | Entry uji | Failure |
|---|---:|---:|---:|---:|
| 5s | $-6.09 | $+1.06 | 29 | 4 |
| 10s | $-2.96 | $+0.67 | 24 | 4 |
| 15s | $-2.39 | $-0.23 | 21 | 4 |
| 20s | $-1.04 | $-0.72 | 20 | 4 |
| 30s | $+0.61 | $+0.42 | 19 | 3 |

Pemilihan berdasarkan data latih memilih 30s + filter harga: net latih +$0,61 dan net uji +$0,42, dengan failure uji 3 dibanding baseline 6. Namun entry berkurang dari 36 menjadi 19 dan net uji lebih kecil daripada baseline +$1,97. Menunggu dan menyaring lebih ketat menurunkan jumlah entry/failure sekaligus melewatkan peluang menang.

## Rancangan rule uji berikutnya

Kandidat pilot adalah pending 10s sesudah akhir seluruh checks, dengan pengambilan quote baru dan validasi ulang rules asli sebelum buy. Angka ini kandidat eksperimen forward, bukan parameter yang sudah diterapkan. Jangan menambahkan filter harga drop/rebound kaku dari contoh pemenang/rug tertentu tanpa validasi. Jika tidak ada route atau fase dump belum pulih, calon entry dapat dibatalkan menurut rule yang didefinisikan dan dicatat.

Pending perlu menyimpan `rulesPassedAtMs`, `waitStartedAtMs`, `recheckAtMs`, quote buy/sell dan pool yang dipakai, perubahan LP, volume buy/sell, maker wallet beserta status known/unknown, serta alasan entry/cancel. Data pra-entry tetap diarsipkan untuk token yang dilewatkan agar evaluasi tidak hanya mempelajari token yang dibeli. Pemilihan parameter tetap maksimal 6 token unik dalam 2 jam dengan fallback yang telah disetujui.

```bash
node scripts/research-entry-wait.mjs \
  data/research/2026-12-03-recent-stop-loss/dataset.json \
  docs/reports/2026-12-01-lead-whale-audit/rugpull-fund-flow-analysis.json \
  /tmp/entry-wait-reproduction
```
