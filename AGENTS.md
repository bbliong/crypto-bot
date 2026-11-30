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

**Prinsip Utama: TIDAK ADA PARAMETER BAKU YANG KAKU — Seluruh parameter keluar (`tpPercent`, `trailingTriggerPercent`, `trailingDistancePercent`, `hardTimeoutSeconds`, `maxPoolAgeSeconds`, `stopLossPercent`, `wsGateMaxPoolAgeSeconds`) WAJIB selalu disesuaikan secara otonom tiap 15 menit mengikuti distribusi performa real & `POST_EXIT_SHADOW` terkini.**

1. **Pagar Pengaman Dasar (`pauseEntries: false` & Only `WS CONFIRMED` Mode A)**:
   - Dilarang menyetel `pauseEntries: true` pada kebijakan adaptif Lane 5.
   - Selalu pertahankan `allowNoDevStale: false` (hanya `⚡ WS CONFIRMED`, hindari `NO-DEV-STALE` yang mayoritas rug cepat) dan `allowModeB: false`, serta `enableStall4sGuard: false` & `ignorePartialRemoveMinSol: 15`.
   - Dilarang kembali ke `Cap 34s / Stall4s ON` (`FAST_RUG_DEFENSE`).
2. **Evaluasi & Penyesuaian Regime Secara Dinamis (Tanpa Menunggu Konfirmasi User):**
   - **`SHORT_CYCLE_RUNNER` (Saat pola rugpull maju ke `< 220s` atau mayoritas winner gagal menembus `+100%` — seperti pola shift malam 29–30 Nov):**
     - Segera aktifkan jika dalam 6–10 trade `pump_amm` terakhir muncul `>= 2` rugpull pada hold `90–220s` ATAU `< 20%` winner menyentuh TP `>= 100%`.
     - Contoh parameter teruji (backtest +146.1% malam / +847.3% clean all): `tpPercent: 100`, `trailingTriggerPercent: 35`, `trailingDistancePercent: 12`, `hardTimeoutSeconds: 105`, `maxPoolAgeSeconds: 145`, `stopLossPercent: -20`. Jangan memaksakan `No-Trail` / `Cap 280s` jika kondisi pasar membuktikan profit puncak hanya `+25%–+70%` dan LP dicabut di `109–189s`.
   - **`DEFENSIVE_RUNNER` (Saat `OFF_SHIFT` / jeda `>= 45m` / estafet Dev, namun tanpa tren rug `< 150s`):**
     - Dapat memakai konfigurasi menengah (`tpPercent: 80–120`, trailing adaptif sesuai puncak terbaru, `hardTimeoutSeconds: 130–260`, `maxPoolAgeSeconds: 160–280`, `stopLossPercent: -20`).
   - **`EXTENDED_RUNNER` (Hanya saat kondisi runner panjang terbukti aktif live):**
     - Naikkan kembali ke `tpPercent: 150`, `trailingTriggerPercent: 0` (atau trailing longgar), `hardTimeoutSeconds: 295`, `maxPoolAgeSeconds: 315`, `stopLossPercent: -25` **hanya jika** live trade dan `POST_EXIT_SHADOW` terbaru benar-benar membuktikan pool baru konsisten bertahan `>= 300s` dan berulang kali tembus `>= +120%`.
   - **Kalibrasi Rolling-Backtest Wajib:** Setiap kali terjadi pergeseran pola (misal `>= 2` loss beruntun di hold/exit reason yang sama), langsung jalankan simulasi rolling backtest pada trade terbaru dan sesuaikan `TP / Trailing / Hold / Cap` pada iterasi 15-menitan itu juga!
3. **Adaptasi Window `WS TICK GATE` (`wsGateMaxPoolAgeSeconds` — Mode A):**
   - Standar (`wsGateMaxPoolAgeSeconds: 35`) jika gelombang bundler sindikat aktif masuk di `<= 30s`.
   - Jika `rejectedLast60m` menunjukkan pola `ABORTED_OR_NO_BUNDLER_WAVE` pada detik ke-35 tetapi sesudahnya bundler tetap masuk (`synBundFinal >= 5` / `addBuySolFinal >= 100` / runner >100%), AI Supervisor 15-menitan **WAJIB langsung menaikkan `wsGateMaxPoolAgeSeconds: 90`** (atau hingga `120`) pada `flash-adaptive-policy.json` agar Lane 5 tetap menangkap entry telat. Turunkan kembali ke `35`–`45` hanya jika pola `> 35s` berbalik menjadi rug cepat sebelum TP.
4. **Deep Forensic Pattern Audit & 5-Stage Pipeline Wajib Tiap 15 Menit (Tanpa Menunggu Konfirmasi):**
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
