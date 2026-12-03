# Membatasi re-entry menjadi satu kali

Menggunakan snapshot dan seluruh asumsi yang sama dengan uji token-cycles sebelumnya: 117 token, 81 latih / 36 uji, sesi observasi 600s, stake $0,50 per order, cooldown 60s, fee dan buffer slippage tetap. Parameter tidak dipilih ulang; hanya maksimum re-entry diubah dari 2 ke 1.

| Model | Order pada 36 token uji | Re-entry | Fee | Net | Failure/no-route |
|---|---:|---:|---:|---:|---:|
| SL tetap, tanpa re-entry | 36 | 0 | $1.40 | $+1.94 | 6 |
| Exit kesehatan, tanpa re-entry | 36 | 0 | $1.40 | $+1.56 | 6 |
| Exit kesehatan, maksimal 1 re-entry | 53 | 17 | $2.12 | $+1.50 | 6 |
| Exit kesehatan, maksimal 2 re-entry | 60 | 24 | $2.40 | $+1.01 | 7 |

Tujuh order yang berasal dari re-entry kedua menyumbang net **$-0.49**, termasuk fee **$0.28**. Membatasi satu re-entry memperbaiki hasil sekitar $0,49 dan menurunkan failure dari 7 menjadi 6. Namun hasilnya masih sedikit di bawah exit kesehatan tanpa re-entry ($1,56).

Angka merupakan replay eksploratif dengan proxy quote buy, bukan order historis yang benar-benar dieksekusi. Seluruh keterbatasan studi terdahulu tetap berlaku. Ini perbandingan pada dataset uji yang sama, bukan sampel uji baru yang belum pernah diperiksa. Semua trade asli serta order pertama hasil replay harus identik pada kedua batas; script memverifikasinya per token. Tidak ada policy/worker live atau order baru yang diubah.

```bash
node scripts/research-one-reentry.mjs \
  data/research/2026-12-03-recent-stop-loss/dataset.json \
  docs/reports/2026-12-03-token-cycles/analysis.json \
  /tmp/one-reentry-reproduction
node --test scripts/test-research-token-cycles.mjs
```
