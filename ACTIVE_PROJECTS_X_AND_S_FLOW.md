# Dokumentasi Project Aktif & Alur Lengkap (`/x` dan `/s`)

> **Terakhir diperbarui:** `2026-12-01 08:49 WIB`  
> **Lokasi repo:** `/home/bbliong/project/crypto-bot`

---

## 1. Ringkasan Service & Timer yang Sedang Aktif

Daftar proses `systemd --user` yang sedang berjalan saat ini:

| Unit Systemd | Port / Jadwal | URL Publik | Script Utama | Fungsi |
| :--- | :--- | :--- | :--- | :--- |
| `crypto-bot-flash-syndicate.service` | Worker background | — | `scripts/run-flash-syndicate.ts` | Bot eksekutor utama proyek `/x` (deteksi RPC + WS, filter keamanan, eksekusi 5 lane, shadow watch, trigger auto-promote). |
| `crypto-bot-flash-dashboard.service` | Port `4193` | `https://cr.bbliong.io/x` | `scripts/serve-flash-syndicate-dashboard.mjs` | Dashboard web & API untuk proyek `/x` (posisi live, histori trade 5 lane, policy adaptif, log aktivitas). |
| `crypto-bot-hierarchy-dashboard.service` | Port `4194` + scan `30m` | `https://cr.bbliong.io/s` | `scripts/serve-syndicate-hierarchy-dashboard.mjs` | Dashboard web & API untuk proyek `/s` (peta Dev, Relayer, Lead MM/Sniper, Bundler, rotasi & timeline token). |
| `crypto-bot-supervisor-summary.timer` | Tiap `15m` (`*:00,15,30,45`) | — | `scripts/supervisor-summary.mjs` | Timer non-AI yang menjalankan scanner `/s`, menghitung backtest rolling 12 trade + `auto-promote`, dan menulis ringkasan 4 bagian ke file `.md`/log. |
| `chrome-x-cdp.service` | CDP `127.0.0.1:9223` | — | `/home/bbliong/bin/start-chrome-x-cdp.sh` | Browser Chrome CDP untuk koneksi/akses GMGN & alat bantu scraping. |
| `crypto-bot-follower-dashboard.service` | Port `4192` | `https://cr.bbliong.io/add-fol` | `scripts/serve-wallet-follower-dashboard.mjs` | Dashboard web pemantau Smart Wallet Follower & Swap Comparison Radar. |

*(Reverse proxy host menggunakan `caddy.service` yang meneruskan trafik domain `cr.bbliong.io` ke port lokal di atas.)*

---

## 2. Alur Hubungan Antar Project (`/s` $\rightarrow$ `/x`)

```mermaid
flowchart LR
  S1["/s: syndicate-hierarchy-scanner.mjs\n(Scan on-chain 15m/30m + manual)"] --> S2["data/syndicate-hierarchy/state.json\n& history.jsonl"]
  S2 --> SUI["/s Web UI\nserve-syndicate-hierarchy-dashboard.mjs\n(Port 4194)"]
  S2 -->|"Poll tiap 30s\nsyncDynamicRpcSubscriptions()"| X1["/x Worker\nrun-flash-syndicate.ts"]
  X1 --> X2["data/follower-flash/\ntrades.jsonl, rejected-watches.jsonl,\nactivity.log, flash-multi-lane-state.json"]
  X2 --> X3["adaptive-lane-helper.mjs\n(auto-promote pasca-trade/shadow\n+ timer 15m non-AI)"]
  X3 --> X4["data/follower-flash/\nflash-adaptive-policy.json"]
  X4 -->|"Reload otomatis\nloadAdaptivePolicy()"| X1
  X2 & X4 --> XUI["/x Web UI\nserve-flash-syndicate-dashboard.mjs\n(Port 4193)"]
```

---

## 3. Alur Detail Project `/s` (`https://cr.bbliong.io/s`) — Syndicate Hierarchy & Rotation Radar

### A. Komponen & File Utama
- **Scanner Inti:** `scripts/syndicate-hierarchy-scanner.mjs` (`runHierarchyScan`)
- **Timeline Analyzer On-Chain:** `scripts/syndicate-token-timeline.mjs` (`analyzeTokenTimeline`)
- **Web Server & Scheduler 30m:** `scripts/serve-syndicate-hierarchy-dashboard.mjs` (Port `4194`, `SYNDICATE_SCAN_INTERVAL_MS=1800000`)
- **Penyimpanan Data:**
  - `data/syndicate-hierarchy/state.json` — snapshot terbaru status shift, daftar Dev, Relayer, Lead MM/Sniper, Bundler, Handoff, dan Alerts.
  - `data/syndicate-hierarchy/history.jsonl` — histori hasil setiap pemindaian.
  - `data/syndicate-hierarchy/token-timelines/` — cache timeline transaksi per mint token.

### B. Alur Kerja Pemindaian (`runHierarchyScan`)
1. **Gabung Daftar Wallet (Seeded + Auto-Discovered):**
   - Memuat daftar bawaan (`SEED_DEVS`, `SEED_HANDOFFS`, `SEED_RELAYERS`, `SEED_LEADS`, `SEED_CORE_BUNDLERS`) lalu menggabungkannya dengan wallet yang pernah ditemukan otomatis di `state.json` sebelumnya (sambil menyaring alamat CEX & wallet mati/eksternal).
2. **Ambil Saldo Awal (`getBalancesMap`):**
   - Mengambil saldo SOL terkini seluruh Dev, Relayer, dan Lead melalui Solana RPC.
3. **Inspeksi Chokepoint Relayer (`GWMHifiB`, `B7StC42h`, dll.):**
   - Membaca `getSignaturesForAddress` + detail transaksi (`getTxsConcurrent`) untuk melacak transfer SOL $\ge 1.0$ SOL masuk/keluar relayer dalam jendela `30m`, `2h`, dan `24h`.
   - Menghasilkan alert otomatis seperti `DEV_ROTATION_DETECTED` (saat Dev lama mengirim dana besar lewat relayer ke wallet Dev baru) atau `EX_WHALE_RELAYER_WAKEUP`.
4. **Pemetaan Aktivitas Dev, Lead, & Bundler:**
   - Menilai status `Shift` (mis. `ON_SHIFT_LIVE`), saldo & peluncuran `activeDev`, aktivitas `activeLead` (Lead MM Anchor `F393sG5z` & Sniper/Ex-Whale `3azG8rmt`), serta menghitung kesiapan ratusan wallet `Bundler` (jumlah wallet siap $\ge 0.3$ SOL, penuh $\ge 1.5$ SOL, dan total SOL).
5. **Simpan & Tayangkan ke Dashboard `/s`:**
   - Menulis `state.json` dan menambah baris ke `history.jsonl`.
   - Server port `4194` melayani UI dan endpoint:
     - `GET /api/state` — state hierarki terbaru + metadata interval scan.
     - `GET /api/history` — histori scan.
     - `GET /api/recent-tokens` & `GET /api/token-timeline` — inspeksi kronologi on-chain per token.
     - `POST /api/scan` — memicu pemindaian manual dari tombol UI (*Scan Sekarang*).

---

## 4. Alur Detail Project `/x` (`https://cr.bbliong.io/x`) — Flash Syndicate Zero-Rug Scalper

### A. Komponen & File Utama
- **Worker Eksekutor:** `scripts/run-flash-syndicate.ts`
- **Otak Backtest & Promosi Policy:** `scripts/adaptive-lane-helper.mjs`
- **Ringkasan Otomatis 15m (Non-AI):** `scripts/supervisor-summary.mjs`
- **Web Server Dashboard:** `scripts/serve-flash-syndicate-dashboard.mjs` (Port `4193`)
- **Penyimpanan Data (`data/follower-flash/`):**
  - `trades.jsonl` — histori seluruh trade (entry, exit, durasi, PnL, alasan keluar, mode simulasi/real).
  - `rejected-watches.jsonl` — histori token ditolak gerbang awal + hasil `POST_EXIT_SHADOW` (pantauan setelah exit).
  - `flash-adaptive-policy.json` — aturan aktif **Lane 5** yang sedang dipakai saat ini.
  - `adaptive-policy-history.jsonl` — riwayat perubahan policy Lane 5.
  - `flash-multi-lane-state.json` & `active-position.json` — state runtime 5 lane & posisi aktif.
  - `flash-settings.json` & `flash-wallet.json` — konfigurasi setting & wallet eksekutor.
  - `activity.log` — log real-time detik-demi-detik (trigger RPC, WS gate, AMM snapshot, trailing/SL/TP/rugpull, shadow, dan reload policy).
  - `supervisor-summary-latest.md` & `supervisor-summary.log` — laporan 4 bagian otomatis tiap 15 menit (tanpa AI).

### B. Alur Kerja End-to-End `/x`

#### Tahap 1 — Deteksi Real-Time On-Chain (Solana RPC WebSocket)
1. **Langganan Wallet Dinamis (`syncDynamicRpcSubscriptions`):**
   - Worker berlangganan log transaksi Solana RPC untuk `Lead MM Anchor (F393sG5z)`, `Sniper / Ex-Whale (3azG8rmt)`, daftar `Bundler`, serta daftar `Dev` statis + dinamis yang dibaca ulang tiap `30 detik` dari `data/syndicate-hierarchy/state.json` (hasil `/s`).
2. **Pemicu Pool Baru & Re-Trigger Migrasi PumpSwap:**
   - Saat Dev/Lead/Sniper berinteraksi dengan mint baru, `handleNewPoolDetected` mencatat umur pool awal dan persentase sisa LP awal.
   - Jika token awalnya terdeteksi di kurva awal/Meteora lalu sepi sebelum migrasi ke PumpSwap (`retriggerableDevMints`), ketika `Lead MM` masuk setelah migrasi atau konfirmasi DexScreener terpenuhi (`fetchLivePumpSwapStats`), bot dapat melakukan *re-trigger* dan memperbarui langganan WS (`ensureTokenSubscribed(mint, force)`).

#### Tahap 2 — Gerbang Gelombang & Keamanan (`GMGN WS` + `checkTokenSecurityOnce`)
1. **WS Tick Gate:**
   - Bot berlangganan kanal GMGN sub-second (`token_activity` & `token_stat`) untuk memantau arus masuk secara live sebelum membeli.
   - Syarat masuk default: minimal `>= 18` pembeli unik dan `>= 8 SOL` masuk sebelum umur pool melewati `wsGateMaxPoolAgeSeconds` (saat ini `120 detik` untuk mengakomodasi gelombang PumpSwap yang sering masuk setelah detik ke-35).
   - Bila token migrasi dari Meteora ke PumpSwap di tengah pemantauan, bot otomatis melakukan *re-subscribe* WS ke pool PumpSwap yang baru.
2. **Pemeriksaan Keamanan & Penentuan Mode (`checkTokenSecurityOnce`):**
   - Menolak token umpan sekali pakai (`SINGLE_TOKEN_BURNER_DEV_TRAP`) dan menyatukan evaluasi `resolvedPoolMode` (`Mode A` vs `Mode B`) antara Gate dan Executor agar tidak terjadi *silent skip*.
   - Jika ditolak (`PRE-ENTRY SECURITY REJECT`), token tetap dipantau lewat **Shadow Watch** (`5 detik` interval) hingga LP ditarik / selesai, lalu disimpan ke `rejected-watches.jsonl`.

#### Tahap 3 — Eksekusi Paralel 5 Lane (`executeParallelEntry`)
Saat gelombang terkonfirmasi, `resolveTargetLanes` menentukan lane mana saja yang masuk (bila masuk awal/normal seluruh lane yang aktif ikut masuk; bila masuk terlambat `LATE->L5`, hanya **Lane 5** yang mengeksekusi):

| Lane | Nama | Take Profit | Trailing | Timeout | Stop Loss | Catatan Khusus |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **Lane 1** | ⚡ Flash Front-Run Scalper | `+35%` | — | `45s` | `-15%` | Scalper cepat; keluar bila momentum macet di `+4s`. |
| **Lane 2** | 🚀 Moonbag Trailing Runner | `+100%` | `8%` (aktif setelah `+25%`) | `60s` | `-15%` | Mengejar lanjutan dengan trailing ketat. |
| **Lane 3** | 🛡️ Anti-Rug Sentinel | `+14%` | — | `18s` | `-12%` | Dilengkapi *Zero-Lag Dump Protector* (`<100ms`). |
| **Lane 4** | 🧪 Scalper No-Stale-Dev | `+35%` | — | `45s` | `-15%` | A/B test Lane 1 (abaikan stale dev saat `LP > 55%`). |
| **Lane 5** | 🧠 AI Adaptive Regime | **Dinamis** *(dari `flash-adaptive-policy.json`)* | **Dinamis** | **Dinamis** | **Dinamis** | Dilengkapi *Zero-Lag Dump Protector* + batas umur pool (`maxPoolAgeSeconds`) + aturan adaptif pasca-trade. |

#### Tahap 4 — Pemantauan Live, Exit, & Post-Exit Shadow
1. **Tick & AMM Snapshot:**
   - Selama posisi terbuka, worker mengecek harga tiap detik dari GMGN WS ditambah kuotasi AMM aktual setiap `2 detik`.
   - **Emergency LP Remove:** Jika terdeteksi penarikan penuh likuiditas (`WS REMOVE`), seluruh posisi aktif langsung dipotong darurat.
   - **Exit Normal:** Menutup posisi saat menyentuh `TAKE_PROFIT`, `TRAILING_STOP`, `STOP_LOSS`, `TIMEOUT`, `POOL_AGE_CAP`, atau `MOMENTUM_STALL_4S` (khusus lane scalper).
2. **Post-Exit Shadow Watch:**
   - Begitu seluruh lane selesai pada suatu token, worker **tetap memantau** token tersebut (AMM tiap `5 detik` + WS hingga maksimal `10 menit` atau sampai `LP_REMOVED`) dan menyimpannya ke `rejected-watches.jsonl` (`POST_EXIT_SHADOW`). Data ini sangat penting agar backtest tahu apakah sebuah token masih terus terbang setelah bot keluar atau justru langsung rugpull.

#### Tahap 5 — Optimasi Adaptif Otomatis (`Auto-Promote` + Timer 15 Menit Non-AI)
1. **Auto-Promote Seketika (`POST_TRADE` & `POST_SHADOW`):**
   - Setiap kali `Lane 5` menutup posisi atau `POST_EXIT_SHADOW` selesai, `run-flash-syndicate.ts` langsung memanggil `node scripts/adaptive-lane-helper.mjs auto-promote` secara non-blocking lalu memanggil `loadAdaptivePolicy(true)` agar trade berikutnya langsung memakai setelan terbaik terbaru.
2. **Cara Kerja Mesin Backtest (`computeRollingBacktest`):**
   - Menggabungkan data `in-trade` + `POST_EXIT_SHADOW` (`0s–600s`) dari **12 trade bersih terakhir**.
   - Melakukan *grid search* ribuan kombinasi parameter (`TP`, `Trailing Trigger/Distance`, `Timeout`, `MaxPoolAge`, `Stop Loss`) untuk menghasilkan `top5Candidates`.
   - **Safety Check Otomatis:** Jika `rugsUnder220s >= 2` dan Kandidat #1 menelan `rugs > 0` atau menahan `> 240s` saat rawan rug cepat, `selectPromotedCandidate` otomatis memilih kandidat tertinggi di Top 5 yang `rugs === 0` (atau paling aman), sambil selalu menjaga **Hard Guardrails** (`pauseEntries: false`, `allowNoDevStale: false`, `allowModeA: true`, `allowModeB: false`, `enableStall4sGuard: false`, `ignorePartialRemoveMinSol: 15`, `zeroLagMinBundlerDumpUsd: 1000`).
3. **Ringkasan Otomatis Tiap 15 Menit (Tanpa AI):**
   - `crypto-bot-supervisor-summary.timer` menjalankan `scripts/supervisor-summary.mjs` setiap menit `00, 15, 30, 45`:
     1. Menjalankan `syndicate-hierarchy-scanner.mjs --once` (sinkronisasi `/s`).
     2. Menjalankan `adaptive-lane-helper.mjs report` dan `auto-promote --trigger SUMMARY_15M`.
     3. Menulis laporan 4 bagian ke `data/follower-flash/supervisor-summary-latest.md` dan `supervisor-summary.log`.

#### Tahap 6 — Dashboard Web `/x` (`serve-flash-syndicate-dashboard.mjs`, Port `4193`)
- Menyajikan antarmuka web `https://cr.bbliong.io/x` dengan endpoint:
  - `GET /api/state` — data live 5 lane, histori `trades.jsonl`, `flash-adaptive-policy.json`, dan log.
  - `POST /api/settings`, `POST /api/autobuy/config`, `POST /api/autobuy/toggle` — ubah pengaturan bot/autobuy.
  - `POST /api/reclaim-rent` / `POST /api/autobuy/reclaim-rent` — klaim kembali rent akun token SPL yang sudah kosong.
