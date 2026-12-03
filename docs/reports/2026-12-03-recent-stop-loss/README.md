# STOP LOSS lalu harga pulih: enam dan dua belas jam terakhir

Snapshot: **2026-12-03 09:10:26 WIB**. Analisis read-only pada harga yang tersimpan, menggunakan snapshot policy entry/exit masing-masing trade. Tidak menerapkan perubahan policy.

## Temuan utama

Dalam 6 jam terakhir terdapat **11 trade Adaptive, 2 STOP LOSS pada 2 token unik**. Jika Lane 1/2/4/5 dijumlahkan terdapat 8 eksekusi STOP LOSS pada **4 token unik**: wINU, AGI, MoonMan, dan Omni. Dalam 12 jam terdapat 29 trade Adaptive dan 7 STOP LOSS; 6 sempat kembali ke harga entry, dan 5 sempat mencapai +60%.

| Token | Entry WIB | Hold saat SL | PnL asli | SL aktif saat exit | Timeout efektif | Peak AMM setelah exit | Waktu peak WIB |
|---|---|---:|---:|---:|---:|---:|---|
| Galcremie `CpmCRsiz` | 2026-12-02 21:31:22 | 12s | -15.83% | -15% | 90s | +169.40% | 2026-12-02 21:37:05 |
| charity `8RkHEhSA` | 2026-12-02 21:50:14 | 6s | -21.20% | -15% | 270s | -13.17% | 2026-12-02 21:50:42 |
| charity `B6Gmywk5` | 2026-12-02 21:52:13 | 9s | -18.80% | -15% | 150s | +432.39% | 2026-12-02 22:13:23 |
| ENCLAUS `HxUV47TW` | 2026-12-02 23:22:49 | 2s | -14.93% | -15% | 90s | +8.36% | 2026-12-02 23:23:52 |
| ENCLAUS `8Be5Ye5Y` | 2026-12-02 23:26:44 | 1s | -16.97% | -15% | 60s | +125.95% | 2026-12-02 23:45:36 |
| AGI `8Lr3SUEy` | 2026-12-03 05:34:42 | 12s | -23.08% | -20% | 60s | +708.17% | 2026-12-03 05:57:15 |
| Omni `3Ni6UMuT` | 2026-12-03 07:51:12 | 11s | -15.29% | -15% | 90s | +135.54% | 2026-12-03 07:57:04 |

Peak merupakan quote AMM yang benar-benar tersimpan setelah exit, relatif terhadap harga entry. Ini bukan klaim bot bisa menjual tepat di puncak. Penutupan shadow karena Lead pindah token bukan bukti token sudah mati.

## Seluruh lane: empat token dalam enam jam

| Token | Entry WIB | Lane yang SL dan PnL | Peak AMM setelah SL | Waktu peak WIB | Hasil Adaptive |
|---|---|---|---:|---|---|
| wINU `ENDZYff7` | 2026-12-03 04:27:34 | lane1: -15.74%; lane2: -15.17%; lane4: -13.74% | +573.49% | 2026-12-03 04:45:35 | +8.84% / TIMEOUT_60S |
| AGI `8Lr3SUEy` | 2026-12-03 05:34:42 | lane5: -23.08% | +708.17% | 2026-12-03 05:57:15 | -23.08% / STOP_LOSS |
| MoonMan `2QF5GUxk` | 2026-12-03 06:15:46 | lane1: -13.59%; lane2: -11.90%; lane4: -11.90% | +640.94% | 2026-12-03 06:34:17 | +23.01% / TIMEOUT_60S |
| Omni `3Ni6UMuT` | 2026-12-03 07:51:12 | lane5: -15.29% | +135.54% | 2026-12-03 07:57:04 | -15.29% / STOP_LOSS |

Peak pada tabel ini dihitung terhadap harga entry lane STOP LOSS pertama masing-masing token. Pada wINU dan MoonMan, Lane 1/2/4 terkena SL sementara Adaptive keluar positif, masing-masing +8,84% dan +23,01%, tetapi tetap timeout 60s sebelum kenaikan jauh lebih besar. Jadi daftar dashboard lintas-lane tidak boleh disamakan dengan semua entry Adaptive terkena STOP LOSS.

## Dua kasus terbaru

**AGI `8Lr3SUEy...`:** entry 3 Desember 05.34.42, keluar 05.34.55 pada −23,08% setelah sekitar 12 detik. Rules exit: SL −20%, TP +60%, timeout 60s, cap umur pool 100s; status simbol pertama dengan pengaman 90s. Timeout policy 60s menjadi batas efektif yang lebih pendek. Harga baru kembali ke entry pada hold sekitar 72s, mencapai +60% pada sekitar 732s, dan peak quote +708,17% pada hold sekitar 1.352s (05.57.15).

**Omni `3Ni6UMuT...`:** entry 3 Desember 07.51.12, keluar 07.51.24 pada −15,29% setelah sekitar 11 detik. Rules exit: SL −15%, TP +60%, timeout 90s. Simbol ini bukan simbol pertama dan tidak terkena cap pasca-rug. Harga kembali ke entry pada hold sekitar 31s, mencapai +60% pada sekitar 212s, dan peak quote +135,54% pada sekitar 351s (07.57.04).

## Pemisahan dampak SL dan durasi

Berikut replay yang menggunakan data tersedia, WS/AMM sebagai pemicu, dan quote AMM berikutnya sebagai estimasi fill. Mengubah SL saja mempertahankan TP, trailing, timeout, cap umur pool, dan pengaman asli. Angka belum dipotong biaya tambahan.

| Token | Asli | Hanya SL −25% | Proposal runner: TP200 / SL−25 / trailing90–30 / hold600, pengaman tetap |
|---|---:|---:|---:|
| Galcremie `CpmCRsiz` | -15.83% | +30.18% (TIMEOUT) | +30.18% (TIMEOUT) |
| charity `8RkHEhSA` | -21.20% | -57.48% (SL) | -57.48% (SL) |
| charity `B6Gmywk5` | -18.80% | +14.94% (TIMEOUT) | +87.18% (TRAIL) |
| ENCLAUS `HxUV47TW` | -14.93% | -37.31% (TP) | -37.31% (SL) |
| ENCLAUS `8Be5Ye5Y` | -16.97% | +14.74% (TIMEOUT) | +14.74% (TIMEOUT) |
| AGI `8Lr3SUEy` | -23.08% | -4.22% (TIMEOUT) | +11.04% (TIMEOUT) |
| Omni `3Ni6UMuT` | -15.29% | +25.85% (TIMEOUT) | +105.59% (TRAIL) |

Pada AGI, SL −25% saja masih keluar sekitar −4,22% pada timeout 60s. Proposal runner tetap terkena pengaman simbol pertama 90s, sehingga estimasi keluarnya sekitar +11,04%; tidak menangkap puncak +708% yang baru terjadi 22 menit setelah entry. Pada Omni, SL −25% saja memberikan estimasi +25,85% pada timeout 90s, sementara proposal runner memberi estimasi +105,59% lewat trailing sekitar hold 401s.

Dua kasus yang memburuk dengan SL lebih longgar adalah charity `8RkHEhSA...` dan ENCLAUS `HxUV47TW...`. ENCLAUS ini juga memperlihatkan perbedaan harga WS dan quote: pada replay SL−25, pemicu tercatat TP dari WS tetapi quote fill berikutnya negatif. Label pemicu TP tidak berarti fill pasti untung. Ini alasan harga WS tidak diperlakukan sebagai harga eksekusi.

## Rules saat itu dan perubahan terbaru

Tidak ditemukan perubahan parameter antara snapshot entry dan exit pada ketujuh kasus. Kerugian ini bukan akibat rules berganti di tengah hold.

Pada snapshot ini policy terbaru diperbarui **2026-12-03 09:04:44 WIB**, dengan DYN_TOP1_TP75_NOTRAIL_TO270_SL20. Jumlah entry Adaptive sesudah policy itu: **0**. Semua kasus di atas terjadi sebelum pembaruan sampel maksimal 6 token dalam 2 jam pada 09.04.44; data ini belum menilai hasil entry sesudah pembaruan tersebut.

Perubahan 6 histori/2 jam memperbarui pemilihan sampel optimasi. Proposal runner +200%/SL−25/600s dari riset sebelumnya belum diterapkan ke evaluator live. Karena itu jangan menganggap trade historis sudah menggunakan proposal tersebut.

## Interpretasi

Dugaan bahwa sejumlah token dijual sebelum pemulihan didukung quote tersimpan. Penyebabnya berbeda per token: SL −15/−20 memotong drawdown awal, timeout 60/90 menghentikan hold sebelum kenaikan lanjutan, dan pengaman simbol pertama atau pasca-rug membatasi durasi walaupun timeout umum diperpanjang. Harga WS dan harga quote juga dapat berbeda.

Data ini mendukung menguji kedua lapisan exit secara terpisah dan menilai seluruh trade, termasuk rugpull, bukan melonggarkan SL hanya berdasarkan dua token yang kemudian naik. Hasil per-token di sini merupakan studi kasus yang dipilih karena STOP LOSS, bukan validasi strategi atas semua token.

## Reproduksi

```bash
node scripts/research-flash-full-timeline.mjs \
  data/research/2026-12-03-recent-stop-loss/snapshot.json \
  data/research/2026-12-03-recent-stop-loss
node scripts/research-recent-stop-loss.mjs \
  data/research/2026-12-03-recent-stop-loss/snapshot.json \
  data/research/2026-12-03-recent-stop-loss/dataset.json \
  /tmp/recent-stop-loss-reproduction
```

Snapshot lengkap dan dataset disimpan lokal di direktori data tersebut. Hash input/script tersimpan pada analysis.json. Semua data besar diproses melalui script; yang dilaporkan adalah ringkasan, metadata rules aktual, dan hasil tujuh kasus.
