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

1. **`pauseEntries: false` & Only `WS CONFIRMED` Mode A**:
   - Dilarang menyetel `pauseEntries: true` pada kebijakan adaptif Lane 5.
   - Selalu pertahankan `allowNoDevStale: false` (hanya `⚡ WS CONFIRMED`, hindari `NO-DEV-STALE` yang mayoritas rug cepat) dan `allowModeB: false`, serta `enableStall4sGuard: false` & `ignorePartialRemoveMinSol: 15`.
2. **Regime Standar (`ON_SHIFT_LIVE` / Mayoritas `POST_EXIT_SHADOW` Bertahan `>= 300s`):**
   - Gunakan konfigurasi juara backtest **`EXTENDED_RUNNER`**:
     - `tpPercent: 150`, `trailingTriggerPercent: 0`, `trailingDistancePercent: 0` (*No-Trail* di bawah `+150%` agar koreksi tengah tidak menendang runner)
     - `hardTimeoutSeconds: 295`, `maxPoolAgeSeconds: 315` (keluar sebelum dinding rug `320s–400s`)
     - `stopLossPercent: -25`
3. **Regime Siaga Saat Jeda Panjang (`OFF_SHIFT` / Jeda `>= 45m` & Transisi/Estafet Dev) — `DEFENSIVE_RUNNER`:**
   - **Dilarang kembali ke `Cap 34s / Stall4s ON` (`FAST_RUG_DEFENSE`)** karena backtest 133 token membuktikan `Cap 34s` tidak mencegah rug `< 34s` dan justru mengunci bot di kondisi rugi (*Catch-22*).
   - Cukup perketat ke **`DEFENSIVE_RUNNER`** (`maxPoolAgeSeconds: 280`, `hardTimeoutSeconds: 260`, `tpPercent: 120`, `trailingTriggerPercent: 0`, `trailingDistancePercent: 0`, `stopLossPercent: -20`, `allowNoDevStale: false`, `allowModeB: false`, `enableStall4sGuard: false`), lalu naikkan kembali ke `EXTENDED_RUNNER` (`Cap 315s / TP +150%`) setelah `postExitShadowSummary` menunjukkan token pasca-bangun bertahan `>= 300s`.
4. **Adaptasi Window `WS TICK GATE` (`wsGateMaxPoolAgeSeconds` — Mode A):**
   - Standar (`wsGateMaxPoolAgeSeconds: 35`) jika gelombang bundler sindikat aktif masuk di `<= 30s`.
   - Jika `rejectedLast60m` menunjukkan pola `ABORTED_OR_NO_BUNDLER_WAVE` pada detik ke-35 tetapi sesudahnya bundler tetap masuk (`synBundFinal >= 5` / `addBuySolFinal >= 100` / runner >100%) — misalnya saat Dev baru menunda gelombang ke `37s–78s` — AI Supervisor 15-menitan **WAJIB langsung menaikkan `wsGateMaxPoolAgeSeconds: 90`** (atau hingga `120`) pada `flash-adaptive-policy.json` agar Lane 5 tetap menangkap entry telat (sementara Lane 1–4 tetap `<= 35s`). Turunkan kembali ke `35`–`45` hanya jika pola `> 35s` berbalik menjadi rug cepat sebelum TP.
5. **Deep Forensic Pattern Audit & 5-Stage Pipeline Wajib Tiap 15 Menit (Tanpa Menunggu Konfirmasi):**
   Setiap siklus evaluasi 15-menitan (maupun audit ad-hoc) **WAJIB** mengikuti alur baku 5 tahap berikut:
   - **Tahap 1 — Crawling Data (Hit Endpoint & Jalankan Scanner):**
     1. `node scripts/syndicate-hierarchy-scanner.mjs --once` $\rightarrow$ hit Solana RPC (`https://solana-rpc.publicnode.com` / `getSolanaRpcUrl()`) untuk memindai Dev Lineage (Dev 4..16+), Relayer (`GWMHifiB`, `B7StC42h`), Lead MM (`F393sG5z`), Sniper (`3azG8rmt`), & 210 Bundler army $\rightarrow$ simpan ke `data/syndicate-hierarchy/state.json` & `history.jsonl`.
     2. `node scripts/adaptive-lane-helper.mjs report` $\rightarrow$ hit Solana RPC (`getSignaturesForAddress` & `getTransaction` pada `F393sG5z`, `3azG8rmt`, dan Dev aktif untuk mendeteksi `activeMints` + program DEX `PumpSwap`/`Meteora_DAMM_v2`/`Meteora_VirtualPool`/`PumpFun_Bonding`) serta hit DexScreener API (`https://api.dexscreener.com/latest/dex/tokens/{mint}`) untuk menarik `dexId`, `pairCreatedWib`, `fdvUsd`, `liquidityUsd`, `liquiditySol`, `vol24hUsd`, dan `buys24h/sells24h`.
   - **Tahap 2 — Collecting Data (Kumpulkan File & Log Runtime):**
     - `data/follower-flash/trades.jsonl` (trade & exit reason Lane 1–5)
     - `data/follower-flash/rejected-watches.jsonl` (`POST_EXIT_SHADOW` & `REJECTED` WS Gate)
     - `data/follower-flash/activity.log` (600 baris terakhir: `[POOL TOO OLD]`, `[LOW INIT LP REJECT]`, `[PRE-ENTRY SECURITY REJECT]`, `[WS GATE TIMEOUT]`, `[WS BUNDLER CONFIRMED]`, `[SOLANA RPC TRIGGER]`)
     - `data/follower-flash/flash-adaptive-policy.json`, `flash-settings.json`, `flash-wallet.json`, dan `data/syndicate-hierarchy/state.json`
   - **Tahap 3 — Serialize Data (Payload JSON Terstruktur):**
     - Output JSON dari `adaptive-lane-helper.mjs report` menserialisasi seluruh data mentah menjadi: `laneComparisonAll`, `last15TradesPerLane`, `last15MinTradesPerLane`, `last60MinTradesPerLane`, `postExitShadowSummary`, `rejectedLast60m`, `deepPatternForensics` (`shiftFlags`, `activeDexes`, `exWhaleRecentInjectionsWib`, `walletProbes`, `activeTokensLiveDex`, `activityLogSignals`), dan `hierarchy`.
   - **Tahap 4 — Summary & Analisa Pergeseran Pola (Pattern Diff):**
     - Bandingkan data live terhadap pola sebelumnya: (a) Pergeseran DEX & mekanisme exit (`RemoveAllLiquidity` vs `Sell` + `SweepCreatorFee`); (b) Koin runner (`vol > $50k` / `fdv > $50k`) yang digoreng sindikat namun terlewat di `trades.jsonl` (cek `[POOL TOO OLD]` / gate reject); (c) Timing gelombang bundler & korelasi injeksi `30.02 SOL` dari `B7StC42h -> 3azG8rmt`; (d) Rasio survival `POST_EXIT_SHADOW`.
   - **Tahap 5 — Update Rules / Patch Otomatis & Commit:**
     - Langsung jalankan `node scripts/adaptive-lane-helper.mjs apply '<json>'` untuk menyesuaikan rule (`regime`, `wsGateMaxPoolAgeSeconds` `35`/`90`/`120`, TP, Cap/TO, SL) ke `flash-adaptive-policy.json` & `adaptive-policy-history.jsonl` (auto hot-reload ke `crypto-bot-flash-syndicate.service` & dashboard `/x`) tanpa menunggu konfirmasi user.
     - Jika ada pergeseran pola struktural (misal DEX/program baru atau bug filter di kode), langsung patch kode runner terkait, verifikasi (`npx tsc --noEmit` & `journalctl --user`), restart service bila perlu, **commit ke Git seketika**, lalu sampaikan ringkasan lengkap ke user.
