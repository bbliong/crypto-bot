# Hasil implementasi DEV_HOLDING_BAND

## Lokasi dan status

- Worktree baru: `/home/bbliong/project/crypto-bot-dev-holding-band`.
- Branch: `feat/dev-holding-band`, dibuat dari `feat/headless-websocket-all-lanes` pada commit `761659b`.
- Implementasi dan pengujian hanya dilakukan di worktree baru. Working tree live tidak diubah, service tidak direstart, dan policy tidak diterapkan.
- Verifikasi runtime dilakukan melalui runner dalam tes terisolasi, respons API/WS tiruan, serta pemeriksaan posisi yang dipulihkan dan catatan `trades.jsonl`. Perubahan ini belum diaktifkan pada service live.

## Perubahan perilaku Lane 5

| Pegangan dev | Hasil dengan konfigurasi bawaan aktif |
| --- | --- |
| 55,0% atau lebih kecil | Jalur normal, stake normal |
| Lebih dari 55% sampai dengan 70,0% | Kelas `DEV_HOLDING_BAND`, tetap wajib lolos seluruh gerbang lain |
| 70,1% dan 100% | Ditolak dengan `DEV_HOLDING_EXCESSIVE`, melalui mekanisme shadow yang sudah ada |

Posisi BAND memakai stake normal dikali 0,5 sejak permintaan quote BUY, termasuk nominal order jika Lane 5 dipilih untuk perdagangan riil. Contoh: stake normal $5 menjadi $2,50. Batas hold adalah nilai terkecil antara timeout policy aktif, pengaman simbol/pasca-rug yang berlaku, dan 60 detik. Policy 45 detik tetap menghasilkan hold maksimum 45 detik.

TP, SL, trailing, batas umur pool, pemeriksaan WS, penundaan entry 10 detik dan pemeriksaan keamanan ulang tetap mengikuti alur yang berlaku. Lane 1–4 tidak memperoleh pengecualian band. Jika pegangan dev naik di atas 70% ketika pemeriksaan ulang, entry tetap dibatalkan. Jika pegangan turun setelah sinyal BAND, pembatasan BAND tetap dipertahankan untuk sinyal tersebut.

Posisi dan histori trade menyimpan `entryClass: "DEV_HOLDING_BAND"`, `devHoldingPct`, serta salinan parameter `devHoldingBand`. `behaviorState` juga menyimpan kelas, persentase dev dan parameter efektif pada entry. Data ini bertahan ketika posisi dipulihkan setelah restart atau policy berubah. Timeout BAND diberi alasan keluar `DEV_HOLDING_BAND_CAP_60S` jika batas BAND yang menentukan exit.

Kegagalan gerbang lain menyimpan alasan aslinya, misalnya kegagalan gelombang WS, pool ditarik, policy tidak memenuhi syarat, atau jebakan burner dev. Token BAND yang dibatalkan tetap memakai shadow watch yang ada. Perbandingan paper PumpSwap dan backtest memakai batas BAND yang sama; perhitungan sampel backtest tetap equal-weight.

Konversi data GMGN dinormalisasi pada jalur baru agar tepat 55% tidak salah masuk BAND akibat angka pecahan JavaScript (`55.00000000000001`). Jalur saat konfigurasi tidak aktif tetap memakai perilaku lama.

## Konfigurasi dan cara menonaktifkan

Konfigurasi berada pada file yang sama dengan `enableD1`, yaitu `data/follower-flash/adaptive-behavior-config.json`:

```json
"devHoldingBand": {
  "enabled": true,
  "minExclusive": 55,
  "maxInclusive": 70,
  "stakeFactor": 0.5,
  "timeoutCapSeconds": 60
}
```

File bawaan di branch ini mengaktifkan BAND sesuai perintah user. Direktori `data/` biasanya diabaikan Git, sehingga hanya file konfigurasi tersebut yang sengaja dimasukkan ke commit. Tidak ada file data live yang disalin atau diubah.

Untuk menonaktifkan, ubah **hanya** `devHoldingBand.enabled` menjadi `false`; pertahankan `enableD1` dan pengaturan lain. File/kunci yang tidak tersedia, JSON yang rusak, atau konfigurasi BAND tidak valid juga mengembalikan batas lama: tolak di atas 55% pada pengaturan normal. Pembaca tidak membuat file konfigurasi secara otomatis.

Konfigurasi dibaca sekali untuk setiap sinyal melalui tracker WS, lalu dipertahankan selama pemeriksaan ulang sinyal itu. Perubahan konfigurasi berlaku untuk sinyal berikutnya tanpa restart. Posisi BAND yang sudah dibuka tetap memegang batasnya sendiri. Validasi mencegah batas atas melebihi 70%, stake factor di luar rentang lebih dari 0 sampai 1, dan timeout cap di luar rentang lebih dari 0 sampai 60 detik.

## Hasil tes

**112 tes lulus, 0 gagal, 0 dibatalkan, 0 dilewati.** `git diff --check` juga lulus.

Cakupan pengujian meliputi batas 55,0/61,4/70,0/70,1/100%; konfigurasi hilang, dinonaktifkan dan rusak; pembacaan ulang per sinyal; stake quote/order; TP/SL policy; timeout policy yang lebih pendek; batas hold saat policy membesar, guard simbol dinonaktifkan, WS sepi atau posisi dipindah ke background; shadow beserta alasan penolakan; penanda pada posisi, `behaviorState`, pemulihan state, dan `trades.jsonl`; serta kesesuaian batas BAND dalam backtest.

Perintah untuk mengulang suite dari root worktree:

```bash
node --import tsx --test \
  scripts/test-flash-adaptive-*.mjs \
  scripts/test-flash-pumpswap-paper.mjs \
  tests/flash-adaptive-*.test.mjs \
  tests/flash-dev-holding-band.test.mjs \
  tests/flash-worker-guards.test.mjs \
  tests/flash-shadow-lifecycle.test.mjs \
  tests/flash-trade-policy-audit.test.mjs \
  tests/flash-dump-recovery.test.mjs \
  tests/flash-dashboard-policy-audit.test.mjs \
  tests/codex-adaptive-engine.test.mjs \
  tests/codex-adaptive-wave-v3.test.ts
```

Tes berjalan dengan direktori sementara dan adapter order tiruan; tidak mengirim transaksi atau memperbarui policy live.

## Daftar file yang berubah

| File | Perubahan |
| --- | --- |
| `data/follower-flash/adaptive-behavior-config.json` | Konfigurasi bawaan BAND aktif pada worktree baru |
| `scripts/flash-dev-holding-band.mjs` | Pembaca konfigurasi, klasifikasi, batas hold dan alasan exit |
| `scripts/run-flash-syndicate.ts` | Integrasi gerbang Lane 5, stake, timeout, shadow, log dan pencatatan trade |
| `scripts/flash-pumpswap-paper.mjs` | Batas hold dan penanda BAND pada perbandingan paper langsung |
| `scripts/flash-adaptive-simulation.mjs` | Batas hold BAND pada simulasi/backtest |
| `scripts/test-flash-adaptive-entry-integration.mjs` | Tes alur entry, konfigurasi, gerbang lain, stake/order dan persistensi |
| `scripts/test-flash-pumpswap-paper.mjs` | Tes batas hold BAND pada perbandingan paper |
| `tests/flash-dev-holding-band.test.mjs` | Tes konfigurasi, batas band dan penggabungan batas hold |
| `tests/flash-worker-guards.test.mjs` | Tes timer/WS posisi aktif dan background |
| `tests/flash-adaptive-simulation.test.mjs` | Tes kesesuaian batas hold pada backtest |
| `HASIL-DEV-HOLDING-BAND.md` | Ringkasan hasil dan petunjuk menonaktifkan |

## Commit implementasi

- `f2bc056` — konfigurasi dan helper BAND beserta tes dasar.
- `8a352ff` — integrasi entry/exit Lane 5, pencatatan, shadow dan tes runtime.
- `21c5606` — kesesuaian batas hold BAND dalam backtest.
- `ae718ff` — ketepatan batas 55% saat konversi rate/saldo GMGN.

Setiap langkah implementasi di-commit setelah tes berhasil. Laporan ini disimpan dalam commit dokumentasi tersendiri.
