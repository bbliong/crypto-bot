# AGENTS.md — Standing Instructions for AI Agents in `crypto-bot`

## 🚨 Mandatory Operational Rule: Always Commit After Execution (Easy Rollback)

Setiap AI Agent (Hermes, Claude, Antigravity, dsb.) yang bekerja pada repositori `crypto-bot` **WAJIB** mematuhi aturan siklus kerja ini:

1. **Commit Berkala Setelah Tiap Eksekusi Terverifikasi**:
   - Setelah selesai melakukan patch/penambahan file (baik script runner, konfigurasi filter, perbaikan lane, dsb.) dan hasil uji/verifikasi dinyatakan berhasil:
   - **SEGERA lakukan git commit sebelum berpindah ke task/topik berikutnya.**
   - Format commit message: `feat(...)`, `fix(...)`, `refactor(...)`, atau `chore(...)` dengan deskripsi jelas mengenai apa yang diubah.
   - **Tujuan**: Memastikan user atau agent dapat melakukan rollback instan dan aman (`git reset --hard HEAD~1` atau `git checkout <hash>`) jika ada eksperimen atau langkah berikutnya yang menyebabkan regresi.

2. **Dilarang Menumpuk Perubahan (Atomic Steps)**:
   - Kerjakan perbaikan 1 per 1 (one small verified step at a time).
   - Jangan menumpuk perubahan multi-fase atau multi-worker dalam satu status dirty tanpa commit.

3. **Verifikasi Sebelum Mengklaim Sukses**:
   - Selalu periksa log proses (`journalctl`, status file state, port socket, atau DOM via CDP) untuk memastikan perubahan benar-benar aktif di runtime, bukan sekadar tertulis di disk.

---

## 🏗️ Ringkasan Arsitektur Repo Saat Ini

- **Master Chrome Scraper & Feed Hub**:
  - Service: `crypto-bot-chrome-feed.service`
  - Runner: `scripts/run-chrome-feed.mjs` $\rightarrow$ `src/distribution-watch-four-tabs.ts --paperLane feed`
  - Port WebSocket Feed: `ws://127.0.0.1:8765`
  - Chrome Remote Debugging (CDP): `http://127.0.0.1:9223`
  - Tab 1: New Pair (`https://gmgn.ai/trend?chain=sol&ref=bFC8902n&tab=new_pair`) $\rightarrow$ Filter: MC 10k–100k
  - Tab 2: Trending (`https://gmgn.ai/trend?chain=sol&ref=bFC8902n&tab=trending`) $\rightarrow$ Filter: Age $\ge$ 20m, MC $\ge$ 10k, Holders $\ge$ 100

- **Trading Paper Workers (Headless WS Consumers)**:
  - `crypto-bot-momentum-worker.service` (`scripts/run-momentum-worker.mjs`)
  - `crypto-bot-trend20m-worker.service` (`scripts/run-trend20m-worker.mjs`)
  - `crypto-bot-bounce-worker.service` (`scripts/run-bounce-worker.mjs`)
  - `crypto-bot-smartmoney-worker.service` (`scripts/run-smartmoney-worker.mjs`)
  - `crypto-bot-syndicate-worker.service` (`scripts/run-syndicate-worker.mjs`)
  - Seluruh worker ini terpisah dari Chrome dan mengonsumsi feed via WebSocket `ws://127.0.0.1:8765`.

---

## 🧠 Standing Adaptive Supervisor Rules (Lane 5 — `/x`)

**Prinsip Utama:** Tidak ada parameter permanen yang kaku. Seluruh aturan keluar (`tpPercent`, `trailingTriggerPercent`, `trailingDistancePercent`, `hardTimeoutSeconds`, `maxPoolAgeSeconds`, `stopLossPercent`, `wsGateMaxPoolAgeSeconds`) **WAJIB menyesuaikan kondisi live** tiap 15 menit (serta otomatis pasca-trade/pasca-shadow via `auto-promote`) berdasarkan `rollingBacktest` (Equal-Weight maksimal 6 token + `POST_EXIT_SHADOW`).

### Sampel Evaluasi (Disetujui User 3 Desember 2026)
- Evaluasi tetap tiap 15 menit dan auto-promote pasca-event.
- Gunakan maksimal 6 token Adaptive unik terbaru yang entry dalam 2 jam terakhir (waktu review sebagai acuan).
- Jika hanya ada 1–5 histori valid dalam 2 jam, gunakan yang tersedia; jangan tambah histori lama.
- Hanya jika rentang 2 jam kosong, gunakan maksimal 6 histori valid terakhir lintas waktu agar bot bisa mengevaluasi setelah lama tidak aktif.
- Seluruh arsip dan shadow tetap disimpan. Batas ini hanya untuk sampel optimasi; bootstrap state simbol/pasca-rug tetap membaca histori lengkap.

### 1. Hard Guardrails (NEVER BREAK)
- **ALWAYS:** `pauseEntries: false`, `allowNoDevStale: false`, `allowModeA: true`, `allowModeB: false`, `enableStall4sGuard: false`, `ignorePartialRemoveMinSol: 15`, `zeroLagMinBundlerDumpUsd: 1000`.
- **NEVER:** `pauseEntries: true`, `allowModeB: true`, `enableStall4sGuard: true`, atau `Cap 34s / Stall4s ON`.

### Pengaman Tambahan Adaptive (Disetujui User 1 Desember 2026)
- Evaluasi 15 menit dan auto-promote tetap berlaku.
- Lane 5 memakai batas hold tambahan: simbol pertama 90 detik, satu entry berikutnya setelah rugpull 60 detik. Timeout efektif adalah nilai terkecil dengan timeout policy dinamis; TP/SL/trailing dan cap umur pool tetap bisa keluar lebih awal.
- Simbol dibaca dari metadata GMGN berdasarkan mint. Jangan menggabungkan label placeholder `SYNDICATE` menjadi satu keluarga.
- Status pada `adaptive-guard-state.json` harus bertahan melewati restart dan pergantian policy; jangan reset daftar simbol atau pemicu rugpull pada review 15 menit.
- Konfigurasi pengaman terpisah di `adaptive-guard-config.json`; supervisor policy tidak boleh menonaktifkan atau mengubah pengaman ini tanpa instruksi user.
- Evaluator harus menghitung terminal rugpull −100% dan menjalankan pengaman yang sama. Detail: `docs/flash-adaptive-guards.md`.

### Tunggu Entry Adaptive (Disetujui User 3 Desember 2026)
- Setelah gate entry lolos, Lane 5 menunggu minimal 10 detik sejak sinyal asli, lalu memeriksa ulang keamanan, kondisi WS, kelayakan policy dan umur pool, serta mengambil quote BUY baru. Lane 1–4 tetap langsung berjalan.
- Waktu sinyal, tunggu, cek ulang, quote dan entry/batal disimpan di `adaptive-entry-waits.jsonl`; posisi dan histori trade menyimpan `adaptiveEntryWait`. Durasi hold 90/60 detik dihitung sejak posisi benar-benar dibuka.
- Review 15 menit, TP/SL/trailing, sampel 6 token/2 jam, dan guardrails tetap berlaku. Supervisor rutin tidak boleh menghapus penundaan ini. Detail: `docs/flash-adaptive-entry-wait.md`.

### Pemantauan Setelah Paper Exit (Disetujui User 2 Desember 2026)
- Websocket shadow pasca-exit berlanjut sampai pool tidak lagi mempunyai route (dua respons no-liquidity) atau ada entry Dev/Lead ke mint lain. Penarikan LP besar dengan quote masih tersedia tidak langsung menutup shadow.
- Quote AMM shadow tiap 10 detik, dengan prioritas posisi aktif. Shadow pasca-exit tidak memakai timeout 10 menit atau batas antrean riset token ditolak.
- Sampel harga berlanjut ke `shadow-prices/*.jsonl`; checkpoint `shadow-active-state.json` dipulihkan setelah restart. Snapshot WS tetap berselang minimal 2 detik, bukan arsip semua frame websocket mentah.

### 2. Aturan Pemilihan Dinamis (Top 5 Kandidat Backtest — Bebas dari Preset Kaku)
Jalankan `node scripts/adaptive-lane-helper.mjs report`. Mesin backtest otomatis menggabungkan histori **in-trade + `POST_EXIT_SHADOW` (hingga pool mati atau Dev/Lead masuk mint lain; quote tiap 10s)** pada maksimal 6 token bersih terbaru dalam 2 jam dan melakukan *grid search* dinamis untuk menghasilkan **`rollingBacktest.top5Candidates`** (5 kombinasi parameter dengan keuntungan terbesar):

1. **Utama (Default):** Langsung gunakan **Kandidat #1 (`rollingBacktest.top5Candidates[0]` / `recommendedRegime` & `recommendedParams`)** — karena sudah merupakan kombinasi `TP`, `Trailing`, `Timeout`, `Cap`, dan `SL` dengan total profit tertinggi pada data live + shadow terbaru.
2. **Safety Check Rugpull (`rugsUnder220s >= 2`):**
   - Jika Kandidat #1 menghasilkan `rugs === 0` pada simulasi sampel tersebut $\rightarrow$ **tetap pakai Kandidat #1**.
   - Jika Kandidat #1 menelan `rugs > 0` atau menahan terlalu lama (`hardTimeoutSeconds > 240`) saat live baru saja terkena rug `< 220s` $\rightarrow$ pilih kandidat tertinggi di `top5Candidates` (#2..#5) yang `rugs === 0` atau paling aman.
3. **Auto-Promote Pasca-Trade:** `run-flash-syndicate.ts` otomatis memanggil `node scripts/adaptive-lane-helper.mjs auto-promote` setiap kali trade Lane 5 selesai atau `POST_EXIT_SHADOW` selesai, sehingga *next trade* langsung memakai pemenang terbaru tanpa harus menunggu menit ke-15.
4. **Penyesuaian Forensik Live:** Jangan terpaku pada nama preset lama (`SHORT_CYCLE`, `DEFENSIVE`, `SCALP`, `EXTENDED`); selalu terapkan angka persis dari pemenang `top5Candidates` yang paling sesuai kondisi *on-chain* saat ini.

### 3. Aturan `wsGateMaxPoolAgeSeconds`
- Set **`120`** (atau `90`) jika di `rejectedLast60m` ada `ABORTED_OR_NO_BUNDLER_WAVE` pada gate `<= 35s` yang setelahnya `synBundFinal >= 5` atau `addBuySolFinal >= 100` atau `peakGainPct >= 100`, atau saat gelombang PumpSwap sering telat `> 35s`.
- Set **`35`** hanya jika gelombang sindikat masuk `<= 30s` dan entry `> 35s` terbukti rug sebelum TP.

### 4. Prosedur 5 Tahap Tiap 15 Menit (Ikuti Berurutan)
1. **Crawl:** Jalankan `node scripts/syndicate-hierarchy-scanner.mjs --once`
2. **Collect & Dynamic Grid Backtest:** Jalankan `node scripts/adaptive-lane-helper.mjs report`
3. **Analyze:** Cek:
   - `rollingBacktest.top5Candidates` (Top 5 kandidat profit tertinggi + `recommendedRegime`, `recommendedParams`, `rugsUnder220s`, `decoyMismatchSample`)
   - `deepPatternForensics` (`shiftFlags`, `activeDexes`, `activeTokensLiveDex`, `activityLogSignals.poolTooOld`, `exWhaleRecentInjectionsWib`)
   - `postExitShadowSummary` & `rejectedLast60m`
4. **Apply Policy (Tanpa Konfirmasi User — KHUSUS Parameter Policy):**
   Terapkan parameter dari kandidat terpilih di `top5Candidates` dengan menjalankan:
   ```bash
   node scripts/adaptive-lane-helper.mjs apply '{"regime":"<LABEL_KANDIDAT>","tpPercent":<TP>,"trailingTriggerPercent":<TRIG>,"trailingDistancePercent":<DIST>,"hardTimeoutSeconds":<TO>,"maxPoolAgeSeconds":<CAP>,"stopLossPercent":<SL>,"wsGateMaxPoolAgeSeconds":<GATE>,"allowNoDevStale":false,"allowModeA":true,"allowModeB":false,"enableStall4sGuard":false,"pauseEntries":false,"zeroLagMinBundlerDumpUsd":1000,"ignorePartialRemoveMinSol":15,"reason":"...","planSummary":"..."}'
   ```
   - **🚫 DILARANG AUTO-PATCH KODE DI SIKLUS 15 MENIT:** AI Supervisor rutin tiap 15 menit **hanya boleh** memperbarui parameter policy (`flash-adaptive-policy.json` via `apply`), **DILARANG mengedit file kode produksi (`.ts`/`.mjs`) atau me-restart service secara otonom**.
   - Jika `deepPatternForensics`, log error, atau `decoyMismatchSample` menunjukkan dugaan bug / DEX baru / anomali wallet, **cukup catat dan laporkan jelas ke user** (beserta bukti log singkatnya) agar user dapat meninjau atau meminta perbaikan secara terpisah.
5. **Report ke User (Bahasa Indonesia Sederhana & Mudah Dibaca):**
   Gunakan bahasa sehari-hari yang ringkas dan **hindari istilah/kode teknis mentah** (seperti nama flag JSON, `DYN_TOP1_...`, `zeroLagMin...`, dsb.) kecuali ada masalah. Wajib ikuti struktur rapi 4 bagian ini:
   - **(1) Kondisi Lapangan & Aktivitas 15m:** Status shift, saldo Dev aktif, jumlah & total SOL bundler siap, ringkasan singkat trade/jebakan 15m terakhir, serta ringkasan shadow.
   - **(2) Top 5 Kandidat Rumus (Maksimal 6 Token):** Tabel 5 baris rapi dengan kolom `Rank | Take Profit | Trailing | Timeout | Stop Loss | Profit sampel | Menang / Rug | Status (⭐ DIPAKAI)`.
   - **(3) Perbandingan Performa Lane:** Tabel kecil membandingkan `Lane 1`, `Lane 4`, dan `Lane 5` (`15m Terakhir`, `Total Profit`, `Menang / Rug`).
   - **(4) Rumus Aktif Untuk Next Trade & Alasan:** Tampilkan aturan angka mudah dibaca (`TP`, `Trailing`, `Timeout`, `Stop Loss`, `Gate`), alasan singkat 1–2 kalimat, dan cukup tulis `Guardrails aman ✓` (tanpa mengulang daftar flag tiap iterasi).
