# GMGN WebSocket & Token Reverse Engineering Reference Manual

> **Dokumentasi Hasil Reverse Engineering Internal GMGN.ai**  
> Sumber: Memori runtime Next.js Webpack (`window.webpackChunk_N_E`), CDP inspection (Port 9223), modul Webpack `76536`, `479131`, `692424`, `368085`, `200862`, `631222`, dan live WebSocket frame capturing.  
> Terakhir diperbarui: 2026-11-20

---

## 1. Ringkasan Eksekutif

Pemeriksaan runtime pada GMGN.ai melalui Chrome Remote Debugging Protocol (CDP) berhasil mengekstrak seluruh registry WebSocket internal, kamus pemetaan field (*payload abbreviation dictionary*), dan endpoint REST token yang digunakan oleh antarmuka GMGN. 

### Temuan Kunci:
1. **GMGN WebSocket Channel Enum Lengkap (`module 479131` export `vr`)**: Memuat 60+ channel resmi untuk koin, wallet, KOL, smart money, order routing, dan monitoring.
2. **Channel `token_activity_info_all`**: Mengirimkan trade publik sub-second yang **langsung menyematkan label trader resmi GMGN (`tts`)**, seperti `["bundler"]`, `["dev"]`, `["sniper"]`, `["top_holder"]`, `["smart_degen"]`, dan `["whale"]`, lengkap dengan sisa balance (`b`) dan realized profit (`rp`).
3. **Channel `token_tag_holding`**: Mengalirkan perubahan holding dompet secara real-time berdasarkan kategori wallet (`bundler_wallets`, `creator_wallets`, `rat_trader_wallets`, dll.).
4. **Channel Global `smartmoney_wallet_activity`**: Feed global yang mengalirkan setiap transaksi buy/sell seluruh Smart Degen di Solana tanpa perlu memasukkan daftar wallet satu per satu.
5. **Endpoint REST Khusus**: Endpoint analitik seperti `/api/v1/token_bundler_stat/sol/{mint}`, `/api/v1/token_dev_info/sol/{mint}`, dan `/api/v1/token_security_sol/sol/{mint}`.

---

## 2. Katalog Lengkap WebSocket Channel GMGN (`vr`)

Berdasarkan definisi enum di `module 479131`:

```typescript
export const GMGN_WS_CHANNELS = {
  // Token Specific
  token_activity: "token_activity",                     // Trade dasar publik
  token_activity_info_all: "token_activity_info_all",   // Trade publik + Wallet Tags + Balance
  token_stat: "token_stat",                             // Metrik harga, volume 1m/5m, launchpad status
  token_trade_stat: "token_trade_stat",                 // Jumlah wallet aktif per kategori tag
  token_holding: "token_holding",                       // Detail holding holder
  token_tag_holding: "token_tag_holding",               // Holding spesifik wallet ber-tag (bundler, dev, dll)
  token_transfer: "token_transfer",                     // On-chain token transfer events
  token_user_activity: "token_user_activity",           // Aktivitas user spesifik pada token
  token_social_info: "token_social_info",               // Update metadata sosial (Twitter/TG/Website)
  token_signal: "token_signal",                         // Signal alerts GMGN
  kline: "kline",                                       // Candlestick OHLCV real-time

  // Wallet & Following
  following_wallet_activity: "following_wallet_activity", // Transaksi wallet yang di-follow user
  following_user_activity: "following_user_activity",
  wallet_activity: "wallet_activity_info",                // Transaksi wallet spesifik
  wallet_trade_data: "wallet_trade_data",
  wallet_token_activity: "wallet_token_activity",
  wallet_event_top_fomo: "wallet_event_top_fomo",

  // Global Radars & Feeds
  smartmoney_wallet_activity: "smartmoney_wallet_activity", // Feed transaksi seluruh Smart Money Solana
  kol_wallet_activity: "kol_wallet_activity",               // Feed transaksi seluruh KOL/Influencer
  callout_unified: "callout_unified",
  callout_global: "callout_global",
  callout_radar: "callout_radar",

  // Market & Trenches
  new_pair: "new_pair",
  new_pool_info: "new_pool_info",
  new_pair_update: "new_pair_update",
  new_launched_info: "new_launched_info",
  trenches_update: "trenches_update",
  trenches_delta: "trenches_delta",
  trending_update: "trending_update",
  trending_multichain_update: "trending_multichain_update",
  trending_rank: "trending_rank",

  // System & Orders
  heartbeat: "heartbeat",
  ack: "ack",
  major_coin_price: "major_coin_price",
  swap_order_info: "swap_order_info",
  limit_order_info: "limit_order_info",
  strategy_order_info: "strategy_order_info",
  tg_processed_order_info: "tg_processed_order_info",
  twitter_monitor_basic: "twitter_monitor_basic",
  twitter_monitor_token: "twitter_monitor_token"
};
```

---

## 3. Kamus Pemetaan Field Token WebSocket

GMGN mengompresi payload WebSocket menggunakan singkatan huruf 1-3 karakter. Berikut adalah kamus pemetaan resmi dari dekompilasi `module 76536`:

### A. Channel `token_activity_info_all` (Fungsi Mapper: `tZ`)

| Singkatan | Nama Field Asli | Tipe | Penjelasan & Nilai Penting |
| :--- | :--- | :--- | :--- |
| `tts` | `maker_token_tags` | `string[]` | **Kunci utama**: `["bundler"]`, `["dev"]`, `["sniper"]`, `["top_holder"]`, `["smart_degen"]`, `["whale"]`, `["rat_trader"]` |
| `ts` | `maker_tags` | `string[]` | Tag bot/platform: `["sandwich_bot"]`, `["axiom"]`, `["photon"]`, `["gmgn"]` |
| `m` | `maker` | `string` | Alamat wallet trader pembuat transaksi |
| `e` | `event` | `string` | Jenis aksi: `'buy'` atau `'sell'` |
| `ba` | `base_amount` | `string/num` | Jumlah token yang ditransaksikan |
| `qa` | `quote_amount` | `string/num` | Jumlah SOL yang ditransaksikan |
| `au` | `amount_usd` | `number` | Nilai transaksi dalam USD |
| `pu` | `price_usd` | `string/num` | Harga token per unit dalam USD saat eksekusi |
| `b` | `balance` | `number` | **Sisa token yang masih dipegang wallet setelah trade** |
| `hba` | `history_bought_amount` | `number` | Akumulasi total token yang pernah dibeli wallet ini |
| `hsa` | `history_sold_amount` | `number` | Akumulasi total token yang pernah dijual wallet ini |
| `rp` | `realized_profit` | `number` | Realized profit wallet ini pada token tersebut ($) |
| `up` | `unrealized_profit` | `number` | Unrealized profit wallet ini pada token tersebut ($) |
| `tt` | `total_trade` | `number` | Total frekuensi transaksi wallet pada token ini |
| `tf` | `tip_fee` | `string/num` | **Jito Tip Fee (bribe bundle MEV)** |
| `pf` | `priority_fee` | `string/num` | Solana priority compute fee |
| `gn` / `gu` | `gas_native` / `gas_usd` | `string/num` | Biaya gas transaksi |
| `ooc` | `is_open_or_close` | `number` | `1` jika membuka posisi dari 0 atau menutup habis hingga 0; `0` jika intermediate trade |
| `ex` | `exchange` | `string` | AMM exchange: `'pump_amm'`, `'raydium'`, dll |
| `pa` | `pair_address` | `string` | Alamat pool / pair AMM |
| `h` | `tx_hash` | `string` | Solana transaction signature |
| `t` | `timestamp` | `number` | Unix timestamp detik |

---

### B. Channel `token_tag_holding` (Kamus Tag: `iG` & Holder: `iW`)

#### Kamus Tag Kategori Wallet (`iG`):
```javascript
const iG = {
  ch: "chain",
  a: "token_address",
  sm: "smart_wallets",        // Smart money / degens
  f: "fresh_wallets",         // Wallet baru dibuat
  rn: "renowned_wallets",     // Top trader terkenal
  ct: "creator_wallets",      // Creator / Dev wallet
  sn: "sniper_wallets",       // Sniper bot
  rt: "rat_trader_wallets",   // Insider / Rat traders
  w: "whale_wallets",         // Whale besar
  t: "top_wallets",           // Top 10 / 70 holders
  bd: "bundler_wallets",      // Bundler cluster wallets
  ua: "updatedAt"
};
```

#### Struktur Record Holder (`h[]` di dalam `token_tag_holding` & `token_holding`):
- `wa`: `wallet_address`
- `aa`: `account_address` (Token Account Address)
- `b`: `balance` (Holding saat ini)
- `ttgs`: `token_tags` (`["bundler"]`, `["dev"]`, dll)
- `boa` / `boc` / `bof`: `bought_amount`, `bought_cost`, `bought_fee`
- `soa` / `soi` / `sof`: `sold_amount`, `sold_income`, `sold_fee`
- `hba` / `hsa`: `history_bought_amount`, `history_sold_amount`
- `hrp`: `history_realized_profit`
- `tb` / `ts`: `total_buys`, `total_sells`
- `sha`: `start_holding_at` (timestamp pertama kali memegang token)
- `lat`: `last_active_timestamp` (timestamp aktivitas terakhir)

---

### C. Channel `token_stat` (Fungsi Mapper: `ri`)

| Singkatan | Nama Field Asli | Penjelasan |
| :--- | :--- | :--- |
| `p` | `price` | Harga real-time USD |
| `p1m`, `p5m`, `p1h` | `price_1m`, `price_5m`, dll | Perubahan harga dalam rentang waktu |
| `bv1m`, `bv5m` | `buy_volume_1m`, `buy_volume_5m` | Volume BUY dalam USD |
| `sv1m`, `sv5m` | `sell_volume_1m`, `sell_volume_5m` | Volume SELL dalam USD |
| `v1m`, `v5m` | `volume_1m`, `volume_5m` | Total volume dalam USD |
| `b1m`, `s1m` | `buys_1m`, `sells_1m` | Frekuensi jumlah transaksi buy vs sell |
| `lps` | `launchpad_status` | Status bonding curve Pump.fun / Raydium launchpad |
| `ni` | `image_dup` | Nilai `1` jika gambar logo token terdeteksi duplikat/copycat |

---

## 4. Channel Global `smartmoney_wallet_activity`

Format subscription ke koneksi WebSocket aktif:
```json
{
  "action": "subscribe",
  "channel": "smartmoney_wallet_activity",
  "data": [{ "chain": "sol" }],
  "id": "sub_smart_money"
}
```

Format payload yang diterima saat terjadi trade dari dompet Smart Degen di Solana:
```json
{
  "c": "sol",
  "s": "sell",                                         // 'buy' atau 'sell'
  "m": "4gG4V4iPrwfimbmG3ZzMLKJx8ursKxB8dkfW4PbiLjDa", // Smart money wallet
  "ts": 1795136699,
  "a": "5yK1F7qMGfZdhwMHrLsW2oi3Bqf63PmZpG4uhGywpump", // Mint address token
  "ba": "5yK1F7q...",                                  // Base token amount
  "b": "0",                                            // Sisa token (0 = Exit habis)
  "au": "92.71",                                       // Nilai trade dalam USD
  "ooc": 1,                                            // 1 = Full Entry atau Full Exit
  "tgs": ["smart_degen", "gmgn"],                      // Tags dompet
  "pu": "0.000007159",                                 // Harga eksekusi USD
  "tsl": "goge",                                       // Simbol token
  "tkn": "goge coin"                                   // Nama token
}
```

---

## 5. Direktori REST API Token GMGN (via Browser CDP Session)

Karena browser CDP menyimpan cookie sesi GMGN dan bearer token, endpoint REST berikut dapat diakses langsung menggunakan `fetch()` di dalam konteks browser page:

### 1. `GET /api/v1/token_bundler_stat/sol/{mint}`
Mengembalikan profil bundler cluster secara lengkap:
```json
{
  "code": 0,
  "data": {
    "bundler_count": 92,                     // Jumlah wallet bundler yang terhubung
    "bundler_swaps": 0,
    "bundler_hold_ratio": "9.34",            // % token yang masih dipegang bundler saat ini
    "bundler_max_hold_ratio": "60.6039",     // % token yang dipegang bundler saat deploy/launch
    "bundler_swap_ratio": "201.38",
    "bundler_swap_quote_amount": "1450.51"   // Total SOL yang sudah dicairkan oleh bundler
  }
}
```

### 2. `GET /api/v1/token_dev_info/sol/{mint}`
Memantau status Developer & Creator:
```json
{
  "code": 0,
  "data": {
    "address": "fwQccoqo...",
    "creator_address": "ByjZvHY...",
    "creator_token_status": "creator_close",  // "creator_close" (dev sudah buang habis) vs "creator_hold"
    "top_10_holder_rate": "0.0321",          // % kepemilikan Top 10 Holders
    "creator_open_count": 0,                 // Riwayat jumlah token yang pernah dibuat dev ini
    "twitter_del_post_token_count": 0,       // Indikator dev menghapus postingan Twitter
    "cto_flag": 0                            // Apakah sudah Community Takeover (CTO)
  }
}
```

### 3. `GET /api/v1/token_security_sol/sol/{mint}`
Pemeriksaan keamanan on-chain instan:
```json
{
  "code": 0,
  "data": {
    "address": "fwQccoqo...",
    "renounced_mint": true,                  // Mint authority di-revoke
    "renounced_freeze_account": true,        // Freeze authority di-revoke
    "burn_ratio": "0",                       // % LP yang dibakar
    "buy_tax": "0",                          // Pajak beli
    "sell_tax": "0",                         // Pajak jual
    "lock_summary": {
      "is_locked": false,
      "lock_percent": "0"
    }
  }
}
```

---

## 6. Arsitektur Penerapan Strategis untuk `crypto-bot`

```mermaid
flowchart TD
    subgraph GMGN_WebSocket ["GMGN WebSocket Hub (ws://127.0.0.1:8765 / CDP)"]
        W1["token_activity_info_all"]
        W2["token_tag_holding"]
        W3["smartmoney_wallet_activity"]
        W4["following_wallet_activity"]
    end

    subgraph Bot_Consumers ["Crypto-Bot Execution Lanes"]
        L1["Whale Follower Lane (scripts/run-wallet-follower.ts)"]
        L2["Smart Money Worker (scripts/run-smartmoney-worker.mjs)"]
        L3["Zero-Lag Dump Protector"]
    end

    W4 -->|"Target Whale Buys/Sells"| L1
    W1 -->|"Check maker tags: tts == 'bundler' / 'dev'"| L3
    W2 -->|"Check live bundler holding drop"| L3
    W3 -->|"Global Solana Smart Degen Feed"| L2
    L3 -->|"Trigger INSTANT FORCE EXIT (<100ms)"| L1
```

### Action Plan Integrasi:
1. **Zero-Lag Bundler & Dev Dump Protection**:
   - Gantikan polling REST 5s `/api/v1/token_stat/` dengan subscription ke `token_activity_info_all` dan `token_tag_holding`.
   - Begitu terdeteksi transaksi SELL dengan label `tts.includes('bundler')` atau `tts.includes('dev')` dengan nominal di atas ambang batas ($50+), **langsung eksekusi panic sell exit dalam hitungan milidetik** tanpa menunggu candle berikutnya.
2. **Upgrade Headless Smart Money Worker**:
   - `crypto-bot-smartmoney-worker.service` dapat dialihkan untuk langsung mengonsumsi channel `smartmoney_wallet_activity`, memotong latensi pembacaan DOM dan meng-cover seluruh token potensial di Solana.
