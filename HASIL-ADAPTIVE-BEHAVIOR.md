# Hasil engineering Adaptive Lane 5

Branch `feat/adaptive-behavior-state` dibuat dari `f6cc3f3` di worktree terpisah. Pengujian memakai runner dan file sementara. Worker live tetap memakai checkout semula, dengan mode dan policy yang sedang berjalan.

## Data yang tersedia untuk backtest

Setiap entry Lane 5 menyimpan `behaviorState` pada posisi. Saat posisi ditutup, runner menyalin snapshot entry ke baris mint tersebut di `data/follower-flash/trades.jsonl`. Hasil aktual ada di `behaviorOutcome` dan pengamatan selama posisi ada di `shapeSoFar`.

| Field | Arti |
| --- | --- |
| `creatorId`, `creatorSource` | Wallet creator dari target aktif di `data/follower-dev-watcher-state.json` bila mint persis cocok. Sumber berikutnya adalah creator dari respons GMGN untuk mint yang sama pada pemeriksaan keamanan. Nilai kosong disimpan sebagai `null`. |
| `creatorStatsIntraday` | Jumlah mint selesai (`n`), jumlah rug, jumlah rug cepat, rasio rug 0–1, dan hasil terakhir menurut waktu exit. Hitungan memakai hari kalender WIB dan informasi yang sudah tersedia saat entry. Rasio tanpa sampel bernilai `null`. |
| `seriesKey`, `seriesPos` | Simbol yang dinormalisasi dan urutan mint unik menurut waktu entry Adaptive. Simbol placeholder seperti `SYNDICATE` menghasilkan `null`. |
| `prevSeriesOutcome`, `prevSeriesPnl` | Kategori dan PnL **persen** dari mint tepat sebelumnya dalam seri. Keduanya `null` bila hasil pendahulu belum diketahui. |
| `regimeFlag` | `SAME` atau `CHANGED` membandingkan creator dengan mint entry terbanyak hari ini dan kemarin WIB. Seri pada peringkat teratas atau hari tanpa creator menghasilkan `UNKNOWN`. Kedua identitas dominan ikut disimpan. |
| `selectedClass`, `effectiveParams` | Kelas `CURRENT_POLICY` mencatat policy yang benar-benar dipakai. Snapshot berisi regime, stake, TP, SL, trailing, timeout setelah guard, cap umur pool dan gate WS saat entry. Perubahan policy setelah entry tetap tercatat di `adaptivePolicyTimeline`. |
| `shapeSoFar` | Label pada 10, 30, dan 60 detik sejak entry Lane 5. Perhitungan memakai kutipan AMM yang sudah diterima sampai batas waktu itu dan harga entry posisi tersebut. Checkpoint setelah posisi tutup tetap `null`. |

Runner membangun indeks sekali saat startup dari arsip trade dan state yang tersedia, lalu memperbaruinya pada entry dan exit. Pemeriksaan baca-saja terhadap histori saat pengerjaan menemukan **440 mint Lane 5**, semuanya belum memiliki snapshot creator. Trade tersebut menyumbang histori seri. Statistik creator mulai terisi dari entry yang memiliki identitas.

## Definisi classifier yang perlu dicocokkan dengan Muse

Spec menyebut `seri/analyze` tanpa menyertakan kode atau ambang numeriknya. Checkout ini tidak memuat classifier tersebut, dan koneksi baca SSH ke Muse ditolak. Snapshot menandai implementasi lokal dengan `classifierVersion: "local-v1"`. Kesetaraan label dengan riset Muse dan angka profit riset belum terverifikasi.

- Label terminal menggunakan PnL ≤ −99%. Untuk D1, **RUG_CEPAT berarti umur pool saat exit di bawah 100 detik**. Tepat 100 detik masuk RUG_LAMBAT. Angka ini mengikuti konvensi ringkasan shadow helper lokal. Jika histori lama tidak punya waktu pembuatan pool, umur dihitung dari entry.
- Untuk label bentuk lokal diperlukan sedikitnya dua sampel AMM setelah entry. BUKIT berarti puncak ≥ +10%, PnL terakhir > −10%, dan penurunan dari puncak ≥ 5 poin persentase. DATAR berarti seluruh pergerakan ada di antara −5% dan +5%. Prefix lainnya diberi BELUM_JELAS. Untuk outcome akhir yang bukan rug, kategori sisanya adalah HIDUP. Outcome menggambarkan hasil sampai exit trade. File shadow pasca-exit tetap tersedia untuk analisis lanjutan.
- Sebelum menilai D1 terhadap hasil studi, cocokkan ambang, titik awal waktu, dan label dengan classifier Muse. Pengujian di bawah memverifikasi implementasi dan integrasi lokal.

## Cara aktivasi pada versi ini

Kedua file berikut adalah contoh konfigurasi bagi operator setelah kode branch ini digunakan. Keduanya belum dibuat di direktori data operasional.

| Fitur | File relatif ke root deployment | Isi untuk mengaktifkan | Berlaku |
| --- | --- | --- | --- |
| Logging | Otomatis pada runner versi ini | Tanpa konfigurasi | Mulai entry Lane 5 berikutnya yang dibuka oleh versi ini |
| Manual lock | `data/follower-flash/adaptive-manual-lock.json` | `{"locked":true}` | Pada panggilan helper. `apply` dan `auto-promote` yang hendak menulis mengeluarkan `ADAPTIVE MANUAL LOCK` ke stderr dan keluar dengan kode 2. Policy dan histori policy tetap utuh. |
| Gate D1 | `data/follower-flash/adaptive-behavior-config.json` | `{"enableD1":true}` | Dibaca per sinyal Adaptive. Gate diperiksa selama tunggu dan sesudah quote BUY sebelum membuka posisi. |

Untuk membuka lock, isi `{"locked":false}` atau hapus file lock. File lock yang gagal dibaca atau JSON-nya rusak menolak penulisan dengan pesan alasan. Untuk mematikan D1, isi `{"enableD1":false}` atau hapus file konfigurasi perilaku. Default D1 adalah OFF.

Penolakan D1 tercatat di `adaptive-entry-waits.jsonl` dengan fase `CANCELLED` dan alasan `D1_PREV_SERIES_RUG_CEPAT`. Mint yang dilewati menjadi pendahulu dengan hasil belum diketahui, sehingga satu rug hanya memveto kandidat berikutnya dalam seri. Histori pembatalan ini dibaca kembali saat startup. Entry lane lain, stake, exit, dan guard 90/60 detik menggunakan aturan yang sudah berjalan.

## Verifikasi

```sh
node --import tsx --test scripts/test-flash-adaptive-*.mjs tests/flash-*.test.mjs
```

**68 tes lulus, 0 gagal, 0 dilewati.** Uji integrasi membaca record trade dan audit pembatalan dari disk. Cakupan mencakup batas hari WIB dan rug cepat, snapshot saat restart dengan policy aktif, pencocokan creator per mint, pembatalan ketika quote sedang diproses, isolasi lane, dan proteksi kedua penulis policy. Uji lock membandingkan byte file policy serta histori sebelum dan sesudah penolakan. Verifikasi ini memakai fixture dan pembacaan arsip. Aktivasi live serta replay performa Muse berada di luar hasil uji ini.
