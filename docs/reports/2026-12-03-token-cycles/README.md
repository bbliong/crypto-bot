# Uji awal kesehatan harga token dan adaptive re-entry

Penelitian offline, tanpa perubahan worker, rules live, atau pengiriman order. Input: snapshot dan dataset lengkap yang dipertahankan pada `data/research/2026-12-03-recent-stop-loss/`.

## Cara kerja yang diuji

- Satu posisi per token pada satu waktu; beli ulang hanya setelah posisi sebelumnya selesai. Stake $0,50 per order, maksimal dua beli ulang, cooldown 60 detik.
- Umur token dihitung dari umur yang sudah teramati saat sinyal, bukan dari umur akhirnya. Entry ulang menunggu umur minimum, penurunan dari puncak setelah exit, kemudian rebound dan quote terakhir naik.
- Quote harus aktif: minimal tiga quote dalam 30s dengan rentang minimal 15s dan tidak ada jeda >15s. Route tersedia hanya syarat minimum, bukan bukti token aman dari penarikan LP.
- Exit kesehatan menggunakan batas rugi darurat −40%, kerusakan struktur harga (lebih rendah >3% dari low 30s sebelumnya), atau soft −20% bertahan minimal 10s tanpa rebound 5%. Ini proxy harga; bukan pengukuran lengkap kesehatan LP/holder/wallet.
- Cap simbol pertama 90s dipertahankan pada setiap ronde token pertama; entry awal pasca-rug memakai 60s. Entry ulang lainnya maksimal 120s per ronde. Penelitian ini belum mereplay pemicu pasca-rug lintas-token secara penuh.
- Setelah kerugian terealisasi token melewati $0,25, tidak membuka ronde baru. Ini batas berhenti menambah transaksi, bukan jaminan kerugian maksimum $0,25.
- Sampel analisis tetap per token: seluruh order dan fee satu token dijumlahkan. Untuk evaluator live nanti, beberapa order pada mint yang sama harus tetap dihitung satu token dalam batas 6 token / 2 jam.

## Cakupan dan pemisahan waktu

Dari 346 entry sumber, 117 token memiliki quote cukup hingga horizon sesi 600s atau failure lebih awal. Sampel tetap: 81 token latih dan 36 token uji kronologis. Ada 72 kombinasi re-entry (dua mode exit × tiga umur × tiga dip × dua rebound × dua TP). Kandidat dipilih berdasarkan net data latih, bukan hasil data uji.

Jendela 10 menit ini merupakan pilot yang bisa dibandingkan secara konsisten. Hasilnya tidak mewakili seluruh siklus token berdurasi 30–60 menit, dan seleksi cakupan dapat lebih banyak memasukkan token dengan failure cepat.

## Hasil data uji

| Model | Token uji | Order | Beli ulang | Fee | Net | Failure/no-route |
|---|---:|---:|---:|---:|---:|---:|
| SL tetap −20% | 36 | 36 | 0 | $1.40 | $+1.94 | 6 |
| Exit kesehatan tanpa rebuy | 36 | 36 | 0 | $1.40 | $+1.56 | 6 |
| Exit kesehatan + rebuy terpilih | 36 | 60 | 24 | $2.40 | $+1.01 | 7 |

Kandidat re-entry terpilih pada data latih: umur teramati minimal **120s**, dip minimal **25%**, rebound minimal **10%**, TP rebuy **60%**, trailing rebuy aktif **20%** dengan jarak **8 poin persentase**. Dua order tambahan maksimal; tidak menambah posisi ketika order lama masih terbuka.

Pada seluruh sampel, ketiga model masih negatif; kandidat rebuy hanya memperbaiki bagian data latih dan gagal mengungguli baseline di data uji. Ini tidak mendukung mengaktifkan pola sederhana dip/rebound tersebut sebagai rules live. Jumlah token rugi bisa berkurang sementara total laba juga turun karena fee lebih banyak dan keuntungan pemenang terpotong.

## Batas bukti

1. Quote buy pada waktu beli ulang hipotetis tidak tersimpan. Harga buy menggunakan proxy quote harga dengan premium 1%; harga sell didiskon 1%. Ada delay 2s dan fill harus memakai quote berikutnya maksimal menunggu 15s. Ini simulasi eksploratif, bukan bukti order historis pasti dapat dieksekusi.
2. Fee mengikuti model dashboard: 1% buy + 1% sell dan 0,000225 SOL per leg; harga SOL/USD diperkirakan dari rasio stake historis. Slippage buffer merupakan tambahan terhadap fee tersebut.
3. Seri LP reserve, pertumbuhan holder, volume dan aliran wallet lengkap secara kronologis tidak tersedia pada semua token. Angka agregat akhir shadow tidak dipakai sebagai fitur entry karena akan membocorkan masa depan.
4. Harga yang turun lalu naik seperti gunung dapat diketahui setelah kejadian; strategi harus mengenali perubahan struktur secara online. Umur akhir, puncak masa depan, dan klasifikasi menang/rug tidak digunakan sebagai pemicu entry.
5. Hasil per-token belum memasukkan keterbatasan saldo portfolio saat beberapa token berjalan bersamaan atau interaksi seluruh guard lintas-token. Tidak boleh dipromosikan sebagai hasil end-to-end bot.

## Rancangan lanjutan

Pisahkan token menjadi kandidat baru, aktif tetapi struktur melemah, pulih dengan konfirmasi, dan berhenti diperdagangkan. Pertahankan hard exit dan budget risiko; gunakan aliran pembelian bersih, LP, serta aktivitas holder bila seri waktunya tersedia. Untuk setiap calon rebuy, minta quote buy dan sell baru dan catat request/response serta snapshot fitur. Validasi paper forward diperlukan sebelum menyimpulkan adaptive buy menguntungkan. Evaluasi parameter tetap 15 menit dengan maksimal 6 token unik dalam 2 jam; jangan memberi bobot lebih besar kepada token yang menghasilkan banyak order.

## Reproduksi

```bash
node scripts/research-token-cycles.mjs \
  data/research/2026-12-03-recent-stop-loss/dataset.json \
  /tmp/token-cycle-reproduction
node --test scripts/test-research-token-cycles.mjs
```
