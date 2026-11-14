# Pola Snipers Poller: Loss vs Win dan Token dengan Symbol Berulang

Analisis snapshot **2026-11-15T00:14:32+07:00 WIB**. File sumber dibaca sekali dan di-hash sebagai snapshot; file yang berubah sesudah snapshot dicatat terpisah.

## Ringkasan
- Arsip poller: **127,349 sampel**, **215 mint**, periode **2026-11-10T14:47:02.952+07:00 s.d. 2026-11-14T17:22:39.561+07:00**.
- File sumber yang berubah setelah snapshot saat analisis: **1**.
- Terhubung ke AP paper ledger: **92/92 mint**; ledger berisi 516 trade-row yang diringkas menjadi {'MIXED': 33, 'LOSS': 21, 'WIN': 38} mint-category.
- Di antara cohort symbol berulang 2–5 mint dengan jarak antar-monitor maksimum 5 menit, ada **38 cohort**; **5** memuat minimal satu mint WIN dan satu mint LOSS.
- **Kesimpulan awal:** pola angka `snipers` tidak memisahkan LOSS dan WIN secara jelas. Banyak mint di kedua kategori mulai pada 19.95%, lalu catatan menjadi 0% dalam beberapa detik; pada AP entry hampir semua sampel tercatat 0%.

## Perbandingan per mint (bukan per baris lane)
`Snipers` adalah `top70_sniper_hold_rate × 100` (persentase supply yang dipegang cohort top-70 sniper menurut GMGN), bukan hitungan wallet sniper.

| Hasil ledger AP | Mint | Start poll 19.95% | Entry cocok | Entry >0% | Pernah >0% setelah +30s | Median share sampel >0% (run pertama) |
|---|---:|---:|---:|---:|---:|---:|
| WIN | 38 | 29 | 38 | 0 | 9 | 0.67% |
| LOSS | 21 | 18 | 21 | 1 | 4 | 0.67% |
| MIXED | 33 | 27 | 33 | 0 | 7 | 0.67% |

| Hasil AP | Median Snipers +0–60s | Mint zero ≥50% sampel +0–60s |
|---|---:|---:|
| WIN | 0.0% | 38/38 |
| LOSS | 0.0% | 20/21 |
| MIXED | 0.0% | 33/33 |

## Cohort symbol sama (waktu mulai monitoring berurutan, gap antar-start ≤5 menit)
Ticker/symbol yang sama tidak membuktikan deployer atau token lineage yang sama. Hasil di bawah hanya grouping by symbol dan mint berbeda.

- **SI** — 3 mint, rentang 4.0 menit: WIN(F9rPW9k) → LOSS(4EcRUgk) → MIXED(3f8maNY). Snipers awal→entry: F9rPW9k 19.95%→entry 0.00%; 4EcRUgk 0.00%→entry 0.00%; 3f8maNY 19.95%→entry 0.00%.
- **CSI** — 3 mint, rentang 3.92 menit: LOSS(9QmK6wz) → MIXED(5fyGXDm) → WIN(G2MWmJs). Snipers awal→entry: 9QmK6wz 0.00%→entry 0.00%; 5fyGXDm 19.95%→entry 0.00%; G2MWmJs 19.95%→entry 0.00%.
- **SWJ** — 3 mint, rentang 2.58 menit: LOSS(6L65YKF) → NO_AP_LEDGER(Ggb1cL3) → WIN(GnU6t5T). Snipers awal→entry: 6L65YKF 19.95%→entry 0.00%; Ggb1cL3 n/a→entry n/a; GnU6t5T 19.95%→entry 0.00%.
- **JAMES** — 2 mint, rentang 3.84 menit: LOSS(FyiNj2R) → WIN(Gm8qWat). Snipers awal→entry: FyiNj2R 19.95%→entry 0.00%; Gm8qWat 19.95%→entry 0.00%.
- **WIO** — 5 mint, rentang 8.84 menit: LOSS(6PHWNju) → LOSS(Bqkipas) → WIN(H8KTWgE) → NO_AP_LEDGER(54XRMNp) → MIXED(83eftYZ). Snipers awal→entry: 6PHWNju 19.95%→entry 0.00%; Bqkipas 19.95%→entry 0.00%; H8KTWgE 19.95%→entry 0.00%; 54XRMNp n/a→entry n/a; 83eftYZ 19.95%→entry 0.00%.

Catatan anomali entry: satu-satunya mint pure-LOSS dengan Snipers >0% di sekitar entry adalah JENSEN (`egPc9t6g7G9fGFTq5hezhXWyoReZxpXAYad7pY5YR1F`) pada 0.01%; seluruh 300 sampel poller-nya juga tercatat 0.01%. Jadi angka positif ini bukan sinyal WIN pada snapshot tersebut.

Pada kelima cohort ini, nilai sekitar entry tidak membentuk pemisah konsisten antara mint LOSS dan WIN. Sampel Snipers yang sama-sama 0% di entry berarti metrik ini, dalam arsip lama, tidak membantu membedakan hasil pada titik entry.

## Batas interpretasi
1. Label WIN/LOSS berasal dari hasil **paper AP** yang diagregasi per mint. `LOSS` bukan bukti independen bahwa LP benar-benar ditarik; perlu transaksi/reserve on-chain untuk menyebut rugpull terkonfirmasi.
2. Arsip poller lama menyimpan nilai normalisasi `snipers`, bukan respons API mentah. Karena kode lama mengubah field `top70_sniper_hold_rate` yang null/hilang menjadi 0, angka 0 historis bisa berarti nilai provider 0 **atau** data kosong; sumber lama tidak bisa membedakannya.
3. Setelah perubahan penyimpanan, `rawTokenStat` tersedia untuk sampel baru, tetapi saat snapshot ini **0/127,349** baris poller historis memiliki payload mentah.
4. Arsip WebSocket token-stat terpisah: **54,326 record** di 20 file; key raw yang mengandung `sniper`: `{}`. Sniper rate yang dianalisis di sini berasal dari HTTP GMGN token_stat poller, bukan WebSocket token-stat.
5. Poller berjalan sekitar 2 detik per query dan berhenti setelah jendela terbatas; interval yang hilang bukan bukti Snipers tetap atau nol.

## File bukti
- Tick rows untuk seluruh mint yang match AP: **55,302 baris**, `data/reports/sniper-poller-patterns-20261115/sniper-poller-matched-ticks.csv`.
- Ringkasan per mint, cohort generasi, statistik coverage, dan SHA-256 sumber: `data/reports/sniper-poller-patterns-20261115/sniper-poller-evidence.json`.
- Arsip sumber poller: `data/research-bundler-timeseries.jsonl`.
