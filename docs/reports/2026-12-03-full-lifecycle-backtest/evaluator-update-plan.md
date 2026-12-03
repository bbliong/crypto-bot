# Pembaruan evaluator yang diperlukan sebelum proposal dipakai otomatis

Analisis ini tidak menerapkan proposal ke worker atau policy live.

1. Sambungkan harga memakai waktu absolut dan rebasing ke harga entry; baca seluruh berkas shadow stream, checkpoint aktif, serta shadow selesai. Pertahankan WS sebagai pemicu dan quote AMM sebagai fill.
2. Jangan memotong lintasan hanya karena exitReason berisi LP_REMOVE apabila quote exit masih tersedia. Kasus Omni `2Z6Qbn5H...` menunjukkan evaluator sekarang berhenti pada 24s walaupun hasilnya bukan terminal −100%; kandidat SL lebih longgar kemudian dianggap unsupported.
3. Pisahkan sampel yang matang/cukup untuk horizon kandidat dari sampel yang berhenti karena Lead pindah, tab reload, atau belum selesai. NATOC `9kSwMcAL...` berhenti pada 137s; data itu tidak membuktikan apa yang terjadi pada 180s atau 600s.
4. Sesuaikan replay dengan cadence quote shadow 10s. Evaluator sekarang menolak quote timeout yang terlambat lebih dari 2s. Jangan mengatasi kekurangan data dengan mengasumsikan fill memakai harga terakhir; gunakan harga observasi berikutnya atau tandai unsupported beserta pengaruhnya.
5. Perluas pencarian timeout hingga 600s, TP hingga 300%, SL −15/−20/−25/−30, dan trailing tambahan 60–20 serta 90–30. SL ekstrem dan TP/SL nonaktif tetap hanya pembanding riset. Optimalkan estimasi net dengan model fee yang sama seperti dashboard.
6. Evaluasi tetap 15 menit dan auto-promote setelah trade/shadow. Gunakan 12 lintasan yang matang pada waktu review dan laporkan jumlah serta usia data yang dikecualikan. Jangan menggunakan sampel shadow yang baru terjadi di masa depan dalam replay historis.
7. Pertahankan file/state pengaman simbol pertama 90s dan pasca-rug 60s; jangan reset simbol atau pemicu saat ganti policy. Pertahankan seluruh hard guardrails AGENTS.md.
8. Batasi kandidat fitting agar SL tidak lebih lebar dari −30% dan rug pada window latih tidak melebihi baseline window yang sama. Tetap laporkan rug aktual berikutnya; batas latih bukan jaminan menurunkan rug.
9. Proposal snapshot tersedia di recommended-policy.json. Uji paper dan bandingkan sebelum menganggapnya aturan real; pola yang menang pada 12 sampel terbaru belum mempunyai hasil masa depan independen.
