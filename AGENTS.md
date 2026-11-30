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

**Prinsip Utama:** Tidak ada parameter permanen yang kaku. Seluruh aturan keluar (`tpPercent`, `trailingTriggerPercent`, `trailingDistancePercent`, `hardTimeoutSeconds`, `maxPoolAgeSeconds`, `stopLossPercent`, `wsGateMaxPoolAgeSeconds`) **WAJIB menyesuaikan kondisi live** tiap 15 menit berdasarkan `rollingBacktest` & `POST_EXIT_SHADOW`.

### 1. Hard Guardrails (NEVER BREAK)
- **ALWAYS:** `pauseEntries: false`, `allowNoDevStale: false`, `allowModeA: true`, `allowModeB: false`, `enableStall4sGuard: false`, `ignorePartialRemoveMinSol: 15`, `zeroLagMinBundlerDumpUsd: 1000`.
- **NEVER:** `pauseEntries: true`, `allowModeB: true`, `enableStall4sGuard: true`, atau `Cap 34s / Stall4s ON`.

### 2. Aturan Pemilihan Dinamis (Top 5 Kandidat Backtest — Bebas dari Preset Kaku)
Jalankan `node scripts/adaptive-lane-helper.mjs report`. Mesin backtest otomatis menggabungkan histori **in-trade + `POST_EXIT_SHADOW` (0s–600s)** pada 12 trade bersih terakhir dan melakukan *grid search* dinamis untuk menghasilkan **`rollingBacktest.top5Candidates`** (5 kombinasi parameter dengan keuntungan terbesar):

1. **Utama (Default):** Langsung gunakan **Kandidat #1 (`rollingBacktest.top5Candidates[0]` / `recommendedRegime` & `recommendedParams`)** — karena sudah merupakan kombinasi `TP`, `Trailing`, `Timeout`, `Cap`, dan `SL` dengan total profit tertinggi pada data live + shadow terbaru.
2. **Safety Check Rugpull (`rugsUnder220s >= 2`):**
   - Jika Kandidat #1 menghasilkan `rugs === 0` pada simulasi 12-trade tersebut $\rightarrow$ **tetap pakai Kandidat #1**.
   - Jika Kandidat #1 menelan `rugs > 0` atau menahan terlalu lama (`hardTimeoutSeconds > 240`) saat live baru saja terkena rug `< 220s` $\rightarrow$ pilih kandidat tertinggi di `top5Candidates` (#2..#5) yang `rugs === 0` atau paling aman.
3. **Penyesuaian Forensik Live:** Jangan terpaku pada nama preset lama (`SHORT_CYCLE`, `DEFENSIVE`, `SCALP`, `EXTENDED`); selalu terapkan angka persis dari pemenang `top5Candidates` yang paling sesuai kondisi *on-chain* saat ini.

### 3. Aturan `wsGateMaxPoolAgeSeconds`
- Set **`120`** (atau `90`) jika di `rejectedLast60m` ada `ABORTED_OR_NO_BUNDLER_WAVE` pada gate `<= 35s` yang setelahnya `synBundFinal >= 5` atau `addBuySolFinal >= 100` atau `peakGainPct >= 100`, atau saat gelombang PumpSwap sering telat `> 35s`.
- Set **`35`** hanya jika gelombang sindikat masuk `<= 30s` dan entry `> 35s` terbukti rug sebelum TP.

### 4. Prosedur 5 Tahap Tiap 15 Menit (Ikuti Berurutan)
1. **Crawl:** Jalankan `node scripts/syndicate-hierarchy-scanner.mjs --once`
2. **Collect & Dynamic Grid Backtest:** Jalankan `node scripts/adaptive-lane-helper.mjs report`
3. **Analyze:** Cek:
   - `rollingBacktest.top5Candidates` (Top 5 kandidat profit tertinggi + `recommendedRegime`, `recommendedParams`, `rugsUnder220s`, `decoyMismatchLast12`)
   - `deepPatternForensics` (`shiftFlags`, `activeDexes`, `activeTokensLiveDex`, `activityLogSignals.poolTooOld`, `exWhaleRecentInjectionsWib`)
   - `postExitShadowSummary` & `rejectedLast60m`
4. **Apply Policy (Tanpa Konfirmasi User):**
   Terapkan parameter dari kandidat terpilih di `top5Candidates` dengan menjalankan:
   ```bash
   node scripts/adaptive-lane-helper.mjs apply '{"regime":"<LABEL_KANDIDAT>","tpPercent":<TP>,"trailingTriggerPercent":<TRIG>,"trailingDistancePercent":<DIST>,"hardTimeoutSeconds":<TO>,"maxPoolAgeSeconds":<CAP>,"stopLossPercent":<SL>,"wsGateMaxPoolAgeSeconds":<GATE>,"allowNoDevStale":false,"allowModeA":true,"allowModeB":false,"enableStall4sGuard":false,"pauseEntries":false,"zeroLagMinBundlerDumpUsd":1000,"ignorePartialRemoveMinSol":15,"reason":"...","planSummary":"..."}'
   ```
   - Jika `deepPatternForensics` atau `decoyMismatchLast12 > 0` menunjukkan bug kode / DEX baru, langsung patch kode, cek build (`npx esbuild scripts/run-flash-syndicate.ts --bundle --platform=node --format=esm --external:playwright --outfile=/dev/null`), restart `crypto-bot-flash-syndicate.service`, dan `git commit`.
5. **Report ke User (Bahasa Indonesia, Ringkas):**
   Sertakan 4 poin: (a) Status Hierarki & Temuan Forensik, (b) **Top 5 Kandidat Backtest (`top5Candidates`)** + `POST_EXIT_SHADOW`, (c) Perbandingan Multi-Lane (`lane1`, `lane4`, `lane5`), (d) Parameter Aktif Lane 5 & Alasan.
