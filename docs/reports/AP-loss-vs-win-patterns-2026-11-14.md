# AP family — pola token LOSS vs WIN

**Snapshot ledger:** 14 Nov 2026, immutable AP input; scope seluruh 15 lane `s14*`.
**Metode:** outcome historis AP + bounded join quote monitor dalam `[openedAt, closedAt]`; ini audit deskriptif, bukan klaim predictive/causal dan bukan live test.

## Ringkasan denominator
- **516 trade-row** di 15 lane dan **92 mint unik**.
- Outcome baris: **320 WIN / 196 LOSS**; PnL row-sum WIN **$345.62**, LOSS **$-558.07**.
- Mint dengan setidaknya satu LOSS: **54**; kategori mint: `{'MIXED': 33, 'LOSS': 21, 'WIN': 38}`. **33 mint punya hasil campuran antar-lane**, jadi 516 baris bukan 516 token independen.
- Dari LOSS, **103/196** trade-row mencapai ROI ≤ -99.999%; median ROI WIN 12.16% vs LOSS -100.00%, median durasi WIN 35.55s vs LOSS 115.67s.

## Kesamaan/perbedaan yang terukur
- Quote monitor bounded-join: WIN 320/320 trade-row punya event monitor; LOSS 196/196.
- Baris dengan minimal satu error `little pool hit`: WIN 6/320; LOSS 95/196. Error quote tidak membuktikan rugpull on-chain.
- Event unavailable: WIN 344 total pada 7 baris; LOSS 13462 total pada 97 baris. Median unavailable di baris terdampak: WIN 32, LOSS 43.
- Error terbanyak WIN: `[('little pool hit (v2)', 343), ('TimeoutError: signal timed out', 1)]`; LOSS: `[('little pool hit (v2)', 13321), ('jupiter has no route', 98), ('little pool hit', 43)]`.
- Rata-rata sukses quote monitor per baris: WIN 15.05, LOSS 8.56; total sukses WIN 4817, LOSS 1677.
- Exit alasan terbanyak WIN: `[('NET_TP_10%_FULL', 144), ('STOP_LOSS_20%_ENTRY', 37), ('MAX_AGE_4M_TIMEOUT', 32), ('NET_TP_5%_FULL', 30), ('S14_WHALE_3_CONSECUTIVE_SELLS (Whale sell 3x beruntun signifikan >= 3 SOL | Wave Ride Complete)', 17)]`.
- Exit alasan terbanyak LOSS: `[('MAX_AGE_4M_TIMEOUT (Kolam Kering / Rugpull)', 85), ('STOP_LOSS_20%_ENTRY', 55), ('MAX_AGE_4M_TIMEOUT', 18), ('WHALE_3_CONSECUTIVE_SELLS', 18), ('S14_ALPHA_WHALE_3_CONSECUTIVE_SELLS (Whale sell 3x beruntun signifikan >= 3 SOL | Wave Ride Complete)', 6)]`.

## Semua mint yang pernah mengalami LOSS
| Symbol | Mint | Loss rows | Win rows | Lane terdampak LOSS |
|---|---|---:|---:|---|
| SCRAP | `4875HE…PVWh` | 8 | 2 | s14_alpha_net10, s14_net5, s14_alpha_net5, s14_beta_net5, s14_g45_net10, s14_alpha_g45_net10, s14_beta_g45_net10, s14_alpha_3m_net10 |
| FRENS | `HJS7j1…jzvi` | 7 | 3 | s14_alpha_net10, s14_net5, s14_alpha_net5, s14_beta_net5, s14_g45_net10, s14_alpha_g45_net10, s14_beta_g45_net10 |
| rape | `4VjGtw…C3Bp` | 7 | 0 | s14_alpha_net10, s14_net5, s14_alpha_net5, s14_beta_net5, s14_g45_net10, s14_alpha_g45_net10, s14_beta_g45_net10 |
| tinfoil | `7DdF8R…DfMh` | 7 | 0 | s14_alpha_net10, s14_net5, s14_alpha_net5, s14_beta_net5, s14_g45_net10, s14_alpha_g45_net10, s14_beta_g45_net10 |
| CRO | `BAZKSU…2Zmw` | 6 | 0 | s14, s14_alpha, s14_beta, s14_net10, s14_alpha_net10, s14_beta_net10 |
| CSI | `8L2qiG…xJmp` | 6 | 0 | s14, s14_alpha, s14_beta, s14_net10, s14_alpha_net10, s14_beta_net10 |
| LEAP | `CuSdwA…Uhqu` | 6 | 0 | s14, s14_alpha, s14_beta, s14_net10, s14_alpha_net10, s14_beta_net10 |
| SI | `4EcRUg…NpQu` | 6 | 0 | s14, s14_alpha, s14_beta, s14_net10, s14_alpha_net10, s14_beta_net10 |
| STONK | `4uD4aL…muM5` | 6 | 0 | s14, s14_alpha, s14_beta, s14_net10, s14_alpha_net10, s14_beta_net10 |
| SWJ | `6HLb9s…xbPM` | 6 | 0 | s14, s14_alpha, s14_beta, s14_net10, s14_alpha_net10, s14_beta_net10 |
| SWJ | `6L65YK…Cbz8` | 6 | 0 | s14, s14_alpha, s14_beta, s14_net10, s14_alpha_net10, s14_beta_net10 |
| SWJ | `6jahQZ…Q9Eh` | 6 | 0 | s14, s14_alpha, s14_beta, s14_net10, s14_alpha_net10, s14_beta_net10 |
| Speed | `FfSvBT…Yief` | 6 | 0 | s14, s14_alpha, s14_beta, s14_net10, s14_alpha_net10, s14_beta_net10 |
| UwU | `5bFCMs…dcab` | 6 | 0 | s14, s14_alpha, s14_beta, s14_net10, s14_alpha_net10, s14_beta_net10 |
| JAMES | `FyiNj2…VG5S` | 5 | 0 | s14, s14_alpha, s14_beta, s14_alpha_net10, s14_beta_net10 |
| LEAP | `6teAYe…hYoN` | 5 | 1 | s14, s14_alpha, s14_beta, s14_net10, s14_beta_net10 |
| WIO | `6PHWNj…3E9z` | 5 | 0 | s14, s14_alpha, s14_beta, s14_alpha_net10, s14_beta_net10 |
| WIO | `Bqkipa…SoDW` | 5 | 0 | s14, s14_alpha, s14_beta, s14_alpha_net10, s14_beta_net10 |
| 比特币 | `B42t2u…aZ7u` | 5 | 1 | s14, s14_alpha, s14_beta, s14_net10, s14_alpha_net10 |
| NEVER | `FsKXDX…1HaD` | 4 | 2 | s14, s14_alpha, s14_beta, s14_net10 |
| PPA | `v6a5Fj…UakW` | 4 | 1 | s14_alpha, s14_beta, s14_alpha_net10, s14_beta_net10 |
| SI | `3f8maN…6VbE` | 4 | 2 | s14_alpha, s14_beta, s14_alpha_net10, s14_beta_net10 |
| Sakura | `FRdmtv…a58L` | 4 | 2 | s14_alpha, s14_beta, s14_alpha_net10, s14_beta_net10 |
| Buffape | `J5hYfj…XHp9` | 3 | 3 | s14_net10, s14_alpha_net10, s14_beta_net10 |
| CRO | `EWhq9L…xYrW` | 3 | 3 | s14, s14_alpha, s14_beta |
| GIGAPIG | `BEwQoM…WCMW` | 3 | 3 | s14, s14_alpha, s14_beta |
| GTAFY | `2vobBt…4bhN` | 3 | 7 | s14_3m_net10, s14_alpha_3m_net10, s14_beta_3m_net10 |
| Pnut | `ExK743…WfQX` | 3 | 7 | s14_3m_net10, s14_alpha_3m_net10, s14_beta_3m_net10 |
| RWA | `BcztMQ…1oSY` | 3 | 3 | s14, s14_alpha, s14_beta |
| SWJ | `9UeH8g…WXoh` | 3 | 3 | s14, s14_alpha, s14_beta |
| Speed | `49EkeG…9BzX` | 3 | 3 | s14, s14_alpha, s14_beta |
| Speed | `H4QTtT…fyQQ` | 3 | 3 | s14_net10, s14_alpha_net10, s14_beta_net10 |
| tinfoil | `2myuZ3…GkjM` | 3 | 4 | s14_g45_net10, s14_alpha_g45_net10, s14_beta_g45_net10 |
| tinfoil | `3E3Ugh…vq74` | 3 | 7 | s14_3m_net10, s14_alpha_3m_net10, s14_beta_3m_net10 |
| 鹏仔 | `4ucyxB…x8QQ` | 3 | 7 | s14_3m_net10, s14_alpha_3m_net10, s14_beta_3m_net10 |
| AUTISM | `9oZiNi…sQCA` | 2 | 4 | s14, s14_net10 |
| COCO | `4qGo46…faPf` | 2 | 4 | s14, s14_net10 |
| Cole | `DfXxT4…Pvss` | 2 | 4 | s14, s14_net10 |
| DOGE | `DG2yCE…A4J2` | 2 | 0 | s14, s14_net10 |
| JENSEN | `egPc9t…YR1F` | 2 | 0 | s14, s14_net10 |
| LEAP | `AcvidB…6Rs6` | 2 | 0 | s14, s14_net10 |
| SI | `Fze7d7…6wMP` | 2 | 2 | s14_alpha, s14_alpha_net10 |
| SWJ | `AfNUJF…zsZt` | 2 | 0 | s14, s14_net10 |
| UwU | `2mGpTq…BJoz` | 2 | 4 | s14_alpha, s14_beta |
| WIO | `83eftY…AYCo` | 2 | 2 | s14_alpha, s14_beta |
| zero | `3NnFBU…3dez` | 2 | 0 | s14, s14_net10 |
| CSI | `5fyGXD…kMYo` | 1 | 2 | s14 |
| CSI | `9QmK6w…hv5a` | 1 | 0 | s14 |
| CSI | `CnM44X…N6N9` | 1 | 5 | s14_beta |
| DOGE | `CijG49…8E7R` | 1 | 1 | s14 |
| FOOD | `4cHpeW…ijXR` | 1 | 5 | s14_alpha |
| SWJ | `23HFuX…NZYR` | 1 | 5 | s14 |
| 小瓜 | `YrVdEr…edpi` | 1 | 5 | s14_net10 |
| 比特币 | `c96di5…2GUN` | 1 | 5 | s14_net10 |

## Per-lane check
| Lane | Closed | Win | Loss | PnL row-sum |
|---|---:|---:|---:|---:|
| AP1 (`s14`) | 78 | 45 | 33 | $0.20 |
| AP1-3m-10% (`s14_3m_net10`) | 9 | 5 | 4 | $-5.31 |
| AP2 (`s14_alpha`) | 62 | 34 | 28 | $-26.54 |
| AP2-3m-10% (`s14_alpha_3m_net10`) | 9 | 4 | 5 | $-5.15 |
| AP2-45s-10% (`s14_alpha_g45_net10`) | 14 | 9 | 5 | $-6.09 |
| AP2-10% (`s14_alpha_net10`) | 80 | 56 | 24 | $-37.43 |
| AP2-5% (`s14_alpha_net5`) | 14 | 10 | 4 | $-2.89 |
| AP3 (`s14_beta`) | 61 | 34 | 27 | $-26.51 |
| AP3-3m-10% (`s14_beta_3m_net10`) | 9 | 5 | 4 | $-4.67 |
| AP3-45s-10% (`s14_beta_g45_net10`) | 13 | 8 | 5 | $-6.78 |
| AP3-10% (`s14_beta_net10`) | 62 | 43 | 19 | $-39.72 |
| AP3-5% (`s14_beta_net5`) | 14 | 10 | 4 | $-2.28 |
| AP1-45s-10% (`s14_g45_net10`) | 14 | 9 | 5 | $-6.18 |
| AP1-10% (`s14_net10`) | 63 | 38 | 25 | $-39.82 |
| AP1-5% (`s14_net5`) | 14 | 10 | 4 | $-3.28 |

## WebSocket pattern — subset only
- Tick evidence berasal dari **snapshot berbeda** (`sourceStateSha256=64c38fe87856fc4f9f3566140e1d86076fc077849e3144f4f40835d942a1060c`), bukan ledger 516-row di atas.
- Pada snapshot tick tersebut: 496 trade-row, 90 mint, 98 matched windows, 35220 tick unik di window; capture `INCOMPLETE`.
- Matched-window metrics WIN: `{'matchedWindows': 46, 'avgTokenActivityRows': 1021.89, 'avgTokenStatRows': 367.13, 'avgBuys': 704.11, 'avgSells': 317.78, 'medianActivityPuLowHighLastPct': [-3.037, 17.92, 14.032], 'medianTokenStatPLowHighLastPct': [-2.868, 16.074, 14.22]}`.
- Matched-window metrics LOSS: `{'matchedWindows': 52, 'avgTokenActivityRows': 637.48, 'avgTokenStatRows': 248.38, 'avgBuys': 438.96, 'avgSells': 197.37, 'medianActivityPuLowHighLastPct': [-71.121, 9.568, -54.34], 'medianTokenStatPLowHighLastPct': [-4.133, 6.667, -0.308]}`.
- Arah temuan pada subset: LOSS punya price-event tail jauh lebih buruk; WIN menunjukkan ekspansi harga lebih kuat. Jumlah BUY/SELL lebih besar pada WIN, tetapi ukuran sampel dan coverage tidak cukup untuk menjadikannya gate prediktif. `token_activity.pu` adalah harga event; bukan quote/fill AMM.

## Batas interpretasi
- Lane AP mereplay mint yang sama; bandingkan row-level hanya secara deskriptif dan laporkan mint-level kategori campuran.
- Quote monitor adalah route quote yang tidak dipilih sebagai eksekusi; unavailable error seperti `little pool hit` menunjukkan provider tak memberi route, bukan bukti penyebab on-chain.
- Capture WebSocket INCOMPLETE dan tidak mencakup semua mint/window. Mint tanpa tick tidak dianggap tidak bergerak.
- PnL row-sum lintas lane bukan modal/portfolio PnL independen. Jangan menjumlahkan varian sebagai eksperimen independen.
- Raw evidence lengkap per baris dan source hashes: `data/reports/ap-loss-win-patterns-20261114/loss-win-evidence.json`.
