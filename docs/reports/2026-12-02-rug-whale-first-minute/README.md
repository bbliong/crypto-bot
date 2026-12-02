# Pengurangan token whale pada menit pertama PumpSwap

Sampel tetap: delapan trade paper −100% yang sudah dikonfirmasi dengan penarikan likuiditas on-chain pada audit malam 30 November–pagi 1 Desember 2026. Ini bukan inventaris seluruh rugpull sepanjang sejarah bot. Sebanyak 165 respons transaksi diperiksa ulang; seluruh waktu WIB.

Wallet whale: `3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34`. Semua pengurangan di bawah dihitung dari saldo pembelian awal whale, setelah memperhitungkan pembelian ulang. Ini bukan persentase dari total supply. Awal waktu adalah instruksi `CreatePool` PumpSwap, bukan pool DAMM awal atau entry bot. Observasi menit pertama memakai transaksi sampai detik ke-59.

| Token | Umur PumpSwap saat drain | Pengurangan 30s | Pengurangan 60s | Pengurangan terakhir sebelum drain | Pertama ≥20% | Sisa waktu sebelum drain |
|---|---:|---:|---:|---:|---:|---:|
| SLOP `ghYNG3Lh` | 24s | Belum mencapai umur ini | Belum mencapai umur ini | 13.75% | Tidak tercapai | — |
| NAT `2qemG2ii` | 85s | 3.25% | 5.32% | 8.06% | Tidak tercapai | — |
| NAT `9W8vGLqm` | 118s | 2.99% | 5.19% | 10.25% | Tidak tercapai | — |
| Valueless `C2betVQo` | 151s | 5.18% | 20.84% | 36.90% | 59s | 92s |
| GPU `6zFzEf5b` | 71s | 12.28% | 27.26% | 32.43% | 36s | 35s |
| GPU `46t3dB68` | 37s | 4.36% | Belum mencapai umur ini | 6.43% | Tidak tercapai | — |
| geeg `Fp19Kgs5` | 148s | 4.86% | 20.50% | 31.19% | 54s | 94s |
| geeg `6PAXQrwZ` | 158s | 1.12% | 20.69% | 34.39% | 59s | 99s |

**Hanya 2 dari 6 rugpull selain geeg memperlihatkan pola serupa:** Valueless C2betVQo (20,84%) dan GPU 6zFzEf5b (27,26%) pada menit pertama. Dua NAT hanya berkurang sekitar 5% pada menit pertama dan masing-masing sekitar 8,06% serta 10,25% pada observasi terakhir sebelum LP ditarik.

Dua token cepat sudah drain sebelum menit pertama: SLOP ghYNG3Lh pada 24s dan GPU 46t3dB68 pada 37s. Nilai 60s untuk keduanya adalah tidak tersedia, bukan nol. Sebelum drain, whale masih hanya berkurang sekitar 13,75% dan 6,43%; keduanya tidak mencapai ambang 20%.

Pada seluruh delapan token, pengurangan ≥20% sebelum umur 60s muncul pada 4/8 token, atau 4/6 token yang masih hidup saat observasi menit pertama. Untuk enam token selain geeg, angkanya 2/6 keseluruhan atau 2/4 yang masih hidup pada menit pertama. Mengabaikan token yang mati cepat akan membuat cakupan sinyal terlihat lebih baik daripada kenyataan.

Keempat sinyal ≥20% muncul ketika posisi Lane 5 masih terbuka. GPU 6zFzEf5b mencapainya pada umur 36s, menyisakan 35s sebelum drain. Valueless mencapainya pada 59s, menyisakan 92s. Geeg Fp19 dan 6PAX mencapainya pada 54s dan 59s, dengan sisa waktu 94s dan 99s. Ini waktu observasi saldo, bukan simulasi harga sell atau hasil eksekusi.

Dua NAT membuktikan bahwa rugpull tidak mengharuskan whale menghabiskan atau menjual sebagian besar token lebih dahulu. Pada observasi terakhir sebelum drain, saldo whale masih sekitar 91,94% dan 89,75% dari pembelian awalnya. Penarikan LP oleh dev tetap dapat terjadi. Studi ini tidak mengukur semua whale atau semua wallet lain.

Dalam pembanding historis sebelumnya, pengurangan ≥20% pada menit pertama juga ditemukan pada 4/23 trade menang dan 7/8 trade loss yang mempunyai data memadai serta belum drain pada saat observasi tersebut. Sebagian posisi pembanding sudah keluar sebelum pengamatan menit pertama. Karena itu angka tersebut tidak boleh diperlakukan sebagai hasil backtest aturan exit.

Pola ini layak diteliti bersama sinyal lain, tetapi tidak cukup sebagai pengaman tunggal: empat dari delapan rugpull dalam sampel ini terjadi tanpa ambang 20% tercapai sebelum rugpull, dan ada trade menang yang juga memenuhinya.

## Bukti penarikan LP utama

- SLOP mint `ghYNG3Lh28jaua9Fr2E4ebhbAciJJmCpPsEUoJySy3z`; pool `6jvEM7gWHgcrWNRnRiJSdVTgz6uGmcbRPyFoVDqWATiK`; [2026-11-30T22:57:26+07:00 — drain 104.421 SOL](https://solscan.io/tx/32ivhGseiqm4cXrSVma86izFa37MS96DHWsNW7hoQEvGDt1GbyzamgrYiY6SpkGkDwqtQAwgJAJoa4KchTWPN7uV).
- NAT mint `2qemG2iivT9H2pxQMhDuzF3fkYFJPdW2tRixmqTmpCJf`; pool `H2593SyYmfJ1DC2wLzyYLChnXk1eLdMQwNjxxmZkyNmN`; [2026-11-30T23:07:28+07:00 — drain 134.252 SOL](https://solscan.io/tx/26WqP9v87Spgh4dQDgX3sfLL1CCPt7R6hHQPdWomoPUgp7HsepCLomh8ZUk61E4e8uHjWMyy8om3CCeWBRd9C4T4).
- NAT mint `9W8vGLqmiJiGKdrSp26BERUR5F29omYDVpwGzc4synVM`; pool `DjKKskTZYLZwQKANKqWP4TaK515WprRsU7npLPk9UCq5`; [2026-11-30T23:10:07+07:00 — drain 141.329 SOL](https://solscan.io/tx/3gL8YUcn8VAwhdaPKuS883daicAAahkzqqp6Ar4ojd6FHGQ2F3RwsNdNv5TVB4v1cyr6STQ2T1v6ZD3netnKgEf4).
- Valueless mint `C2betVQo9LcVPNGtoW5VGR4uBgnFikRoEvyTVFSEtbE8`; pool `4sTo6MhidzWjNQ9gg4VYTh5ENaFd5cNGPHsn5PP492Cz`; [2026-12-01T00:13:47+07:00 — drain 123.318 SOL](https://solscan.io/tx/3jTEC11NJ6aoZR5i1ZHUascACQJ6GSADA7V8yXdRvaGnY63Hp7g3VqqpmsWPHW9i2CsZvduQwE3CY3UpvkWUPGZp).
- GPU mint `6zFzEf5bfDLsy6sYjEnhAYiHG3ZyFmpF3EWC2x3stnwL`; pool `8mYUFEAfwkxWwLscfuYwJDksCF2gqXM6FDyxdawcqH1p`; [2026-12-01T01:07:25+07:00 — drain 107.161 SOL](https://solscan.io/tx/2PdhiDFUXoiJrRh3FiD9cftABGwAB7RTqyhon1tykApPpmKGaNrCJv4GanYnXVUc87rJAAqLM9ZzcxVFjthatobS).
- GPU mint `46t3dB68YFQBRbUAZYvT85grEUHdXDnumjF4mpHYLWbC`; pool `CDgeKkNcM4B3KBKjQdLWjv1FqfoybkL3r9oCSdSiEJH3`; [2026-12-01T01:08:31+07:00 — drain 114.939 SOL](https://solscan.io/tx/2nytSpfZRb2B7LF2w6X7C7bGWk2QKoa3Zb615ho9STYG4VGRQ9mW6yir1bdgzjhuF7PeYTnXWU4bbTZ8csHzDNH4).
- geeg mint `Fp19Kgs5TiFagrtQRp7oCaFd7NFptbNiUofYrEsNnDee`; pool `4kEr8Y2GbUcHupjwEy43tapesaN2A9HxkGePA7EAfJxM`; [2026-12-01T04:17:37+07:00 — drain 130.501 SOL](https://solscan.io/tx/4mz5fc6VBqo8KvzMQc2XErndR7ZHnd8MdNrRe6Gz4XLwU1zU7Kx99uFrnsTcvfongye7oRqJLjLV183szqtkMSFb).
- geeg mint `6PAXQrwZ3cdhgM6dkLHsRZrjRJuCMUchisdZPRgkDh1H`; pool `3q5RHLLwz7FXzYDXv83kE7wwdzTr6a9dpMftXX3PzkaL`; [2026-12-01T04:30:39+07:00 — drain 124.938 SOL](https://solscan.io/tx/4Yk8Za7f8aNA7VuUDu9NCLaHm6DzVvpks9N2zJ9oTs45ix6vSJiLSRVzHdUT9RsTHiWNd8f6X23PpgMTzHhNNr5h).

## Reproduksi dan pemeriksaan

```bash
python3 scripts/research-rug-whale-first-minute.py \
  docs/reports/2026-12-02-rug-whale-first-minute/input.json \
  data/research/2026-12-02-rug-whale-first-minute/raw \
  docs/reports/2026-12-02-rug-whale-first-minute
```

Script memeriksa signature respons, status sukses, instruksi pembuatan/penarikan pool, cadangan utama habis lebih dari 99,99%, pagination wallet mencakup awal sampai drain, serta rekonsiliasi perubahan token dengan saldo terakhir. Semua transaksi whale dibatasi sebelum waktu blok drain; transaksi dalam detik yang sama dijumlahkan agar tidak mengasumsikan urutan. Hash input, script, sumber audit, serta 165 respons mentah tersimpan dalam JSON. Respons mentah dipertahankan lokal di direktori data di atas dan tidak dimasukkan ke Git.
