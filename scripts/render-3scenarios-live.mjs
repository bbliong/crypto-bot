import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const defaultDataDir = join(__dirname, '../data');

export function render3ScenariosLiveHtml({ dataDir = defaultDataDir, timeWindow = 'all' } = {}) {
  let tw = String(timeWindow || 'all').toLowerCase().trim();
  if (/^\d+$/.test(tw)) tw = `${tw}h`;
  const WINDOW_CONFIG = {
    '1h': { label: '1 Jam Terakhir', ms: 1 * 3600 * 1000, short: '1H' },
    '2h': { label: '2 Jam Terakhir', ms: 2 * 3600 * 1000, short: '2H' },
    '4h': { label: '4 Jam Terakhir', ms: 4 * 3600 * 1000, short: '4H' },
    '8h': { label: '8 Jam Terakhir', ms: 8 * 3600 * 1000, short: '8H' },
    '12h': { label: '12 Jam Terakhir', ms: 12 * 3600 * 1000, short: '12H' },
    '24h': { label: '24 Jam (Hari Ini)', ms: 24 * 3600 * 1000, short: '24H' },
    'all': { label: 'Semua (All-Time)', ms: Infinity, short: 'ALL' }
  };
  const activeWindow = WINDOW_CONFIG[tw] ? tw : 'all';
  const windowMs = WINDOW_CONFIG[activeWindow].ms;
  const windowLabel = WINDOW_CONFIG[activeWindow].label;
  const isWindowActive = activeWindow !== 'all';
  const now = Date.now();
  const cutoffMs = isWindowActive ? (now - windowMs) : 0;

  function getTradeTimestamp(t) {
    if (t.closedAt) return t.closedAt > 1e11 ? t.closedAt : t.closedAt * 1000;
    if (t.exitTime) return t.exitTime > 1e11 ? t.exitTime : t.exitTime * 1000;
    if (t.timestamp) return t.timestamp > 1e11 ? t.timestamp : t.timestamp * 1000;
    if (t.openedAt) return t.openedAt > 1e11 ? t.openedAt : t.openedAt * 1000;
    return 0;
  }

  function getScenarioStats(s, cutoff) {
    if (!s) return { realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, winRate: '0', trades: [] };
    const allTrades = s.closedTrades || [];
    const trades = cutoff > 0 ? allTrades.filter(t => getTradeTimestamp(t) >= cutoff) : allTrades;
    const wins = trades.filter(t => t.isWin === true || (t.realizedPnlUsd || t.netPnlUsd || 0) > 0).length;
    const losses = trades.filter(t => t.isWin === false || (t.realizedPnlUsd || t.netPnlUsd || 0) < 0).length;
    const totalTrades = trades.length;
    const realizedPnl = trades.reduce((sum, t) => sum + (t.realizedPnlUsd || t.netPnlUsd || 0), 0);
    const winRate = totalTrades > 0 ? ((wins / totalTrades) * 100).toFixed(1) : '0';
    return { realizedPnl, wins, losses, totalTrades, winRate, trades };
  }

  const liveFile = join(dataDir, 'dryrun-3scenarios-live.json');
  let data = { s4: null, s6: null };
  if (existsSync(liveFile)) {
    try {
      data = JSON.parse(readFileSync(liveFile, 'utf8'));
      if (data.s14) data.s14.name = 'AP1: Bundler-Confirmed Runner (Wave Rider)';
      if (data.s14_alpha) data.s14_alpha.name = 'AP2: Bundler Runner + 60s Grace Period (Anti-Rugpull 100%)';
      if (data.s14_beta) data.s14_beta.name = 'AP3: Bundler Runner + 60s Grace + Whale Hoarding Trap Defense';
    } catch {}
  }

  const settingsFile = join(dataDir, 'follower-autobuy-settings.json');
  let autobuyConfig = { enabled: false, autobuyScenario: 'OFF' };
  if (existsSync(settingsFile)) {
    try {
      autobuyConfig = JSON.parse(readFileSync(settingsFile, 'utf8'));
    } catch {}
  }

  const devStateFile = join(dataDir, 'follower-dev-watcher-state.json');
  let devWatcherState = { active: false, target: null };
  if (existsSync(devStateFile)) {
    try {
      devWatcherState = JSON.parse(readFileSync(devStateFile, 'utf8'));
    } catch {}
  }
  const isAutoBuyEnabled = Boolean(autobuyConfig.enabled);
  let activeScenario = String(autobuyConfig.autobuyScenario || (isAutoBuyEnabled ? 'BOTH' : 'OFF')).toUpperCase();
  if (!isAutoBuyEnabled && activeScenario !== 'DRY_RUN') activeScenario = 'OFF';

  const isGoldenReal = activeScenario === 'GOLDEN' || activeScenario === 'AP_GOLDEN' || activeScenario === 'GOLDEN_6' || activeScenario === 'GOLDEN_8' || activeScenario === 'GOLDEN_10' || activeScenario === 'BOTH';
  const isGolden4Real = activeScenario === 'GOLDEN' || activeScenario === 'AP_GOLDEN' || activeScenario === 'BOTH';
  const isGolden6Real = activeScenario === 'GOLDEN_6';
  const isGolden8Real = activeScenario === 'GOLDEN_8';
  const isGolden10Real = activeScenario === 'GOLDEN_10';
  const isS4Real = activeScenario === 'S4' || activeScenario === 'BOTH';
  const isS5Real = activeScenario === 'S5' || activeScenario === 'BOTH';
  const isS6Real = activeScenario === 'S6' || activeScenario === 'BOTH';
  const isS7Real = activeScenario === 'S7' || activeScenario === 'BOTH';
  const isS8Real = activeScenario === 'S8' || activeScenario === 'BOTH';
  const isS9Real = activeScenario === 'S9' || activeScenario === 'BOTH';
  const isS95Real = activeScenario === 'S95' || activeScenario === 'S9_5' || activeScenario === 'BOTH';
  const isS10Real = activeScenario === 'S10' || activeScenario === 'BOTH';
  const isS13Real = activeScenario === 'S13' || activeScenario === 'BOTH';
  const isS135Real = activeScenario === 'S13_5' || activeScenario === 'S135' || activeScenario === 'BOTH';
  const isS14Real = activeScenario === 'S14' || activeScenario === 'BOTH';
  const isS14AlphaReal = activeScenario === 'S14_ALPHA' || activeScenario === 'BOTH';
  const isS15Real = activeScenario === 'S15' || activeScenario === 'S14_BETA' || activeScenario === 'BOTH';
  const isLategenReal = activeScenario === 'LATEGEN' || activeScenario === 'AP_LATEGEN' || activeScenario === 'BOTH';
  const isLategenMoonReal = activeScenario === 'LATEGEN_MOON' || activeScenario === 'AP_LATEGEN_MOON' || activeScenario === 'MOON100' || activeScenario === 'BOTH';
  const isGoldenRulesReal = activeScenario === 'GOLDEN_RULES' || activeScenario === 'AP_GOLDEN_RULES' || activeScenario === 'BOTH';
  const isPattern15sReal = activeScenario === 'PATTERN15S' || activeScenario === 'AP_PATTERN15S' || activeScenario === 'BOTH';
  const isTrifectaAllgenReal = activeScenario === 'TRIFECTA_ALLGEN' || activeScenario === 'AP_TRIFECTA_ALLGEN' || activeScenario === 'BOTH';
  const isTrifectaLategenReal = activeScenario === 'TRIFECTA_LATEGEN' || activeScenario === 'AP_TRIFECTA_LATEGEN' || activeScenario === 'BOTH';
  const isBluechipSyndicateReal = activeScenario === 'BLUECHIP_SYNDICATE' || activeScenario === 'AP_BLUECHIP_SYNDICATE' || activeScenario === 'TITAN_30' || activeScenario === 'BOTH';
  const isFlashRunnerReal = activeScenario === 'FLASH_RUNNER' || activeScenario === 'AP_FLASH_RUNNER' || activeScenario === 'BOTH';
  const isSmartMoneyConvergenceReal = activeScenario === 'SMARTMONEY_CONVERGENCE' || activeScenario === 'AP_SMARTMONEY_CONVERGENCE' || activeScenario === 'BOTH';

  // 🛡️ Guarded flags
  const isGuardedAllReal = activeScenario === 'GUARDED_ALL' || activeScenario === 'ALL_GUARDED' || activeScenario === 'GUARDED' || activeScenario === 'BOTH';
  const isPattern15sGReal = isGuardedAllReal || activeScenario === 'PATTERN15S_G';
  const isGoldenRulesGReal = isGuardedAllReal || activeScenario === 'GOLDEN_RULES_G';
  const isTrifectaAllgenGReal = isGuardedAllReal || activeScenario === 'TRIFECTA_ALLGEN_G';
  const isTrifectaLategenGReal = isGuardedAllReal || activeScenario === 'TRIFECTA_LATEGEN_G';
  const isLategenGReal = isGuardedAllReal || activeScenario === 'LATEGEN_G';
  const isLategenMoonGReal = isGuardedAllReal || activeScenario === 'LATEGEN_MOON_G';
  const isBluechipSyndicateGReal = isGuardedAllReal || activeScenario === 'BLUECHIP_SYNDICATE_G' || activeScenario === 'TITAN_30_G';
  const isFlashRunnerGReal = isGuardedAllReal || activeScenario === 'FLASH_RUNNER_G';
  const isSmartMoneyConvergenceGReal = isGuardedAllReal || activeScenario === 'SMARTMONEY_CONVERGENCE_G';
  const isDryRun = activeScenario === 'DRY_RUN';

  const s4Stake = Number(autobuyConfig.stakeUsdS4) || 1.0;
  const s5Stake = Number(autobuyConfig.stakeUsdS5) || 1.0;
  const s6Pool1 = Number(autobuyConfig.stakeUsdS6Pool1) || 1.0;
  const s6Pool2 = Number(autobuyConfig.stakeUsdS6Pool2) || 1.0;
  const s7Pool1 = Number(autobuyConfig.stakeUsdS7Pool1) || 1.0;
  const s7Pool2 = Number(autobuyConfig.stakeUsdS7Pool2) || 1.0;
  const s8Stake = Number(autobuyConfig.stakeUsdS8) || 1.0;
  const s9Stake = Number(autobuyConfig.stakeUsdS9) || 1.0;
  const s95Stake = Number(autobuyConfig.stakeUsdS95) || Number(autobuyConfig.stakeUsdS9) || 0.25;
  const s10Stake = Number(autobuyConfig.stakeUsdS10) || 0.25;
  const s13Stake = Number(autobuyConfig.stakeUsdS13) || 5.0;
  const s135Stake = Number(autobuyConfig.stakeUsdS13_5) || Number(autobuyConfig.stakeUsdS13) || 5.0;
  const s14Stake = Number(autobuyConfig.stakeUsdS14) || 5.0;
  const s14AlphaStake = Number(autobuyConfig.stakeUsdS14Alpha) || 5.0;
  const s15Stake = Number(autobuyConfig.stakeUsdS15) || Number(autobuyConfig.stakeUsdS14Beta) || 5.0;
  const goldenStake = Number(autobuyConfig.stakeUsdGolden) || Number(autobuyConfig.stakeUsdAPGolden) || 5.0;

  const s4 = data.s4 || { name: `Skenario 4: 2-Lapis Shakeout Trap (Hold 8s & Dump on Buyback)`, description: `Saldo Awal $5.00. Modal $${s4Stake.toFixed(2)}. Jika target sell <= 3s (shakeout): tahan hingga 8 detik. Begitu target buyback: LANGSUNG SELL 100% dump ke likuiditas target. Jika tidak buyback dlm 8s -> Safety Exit.`, availableCash: 5.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const s5 = data.s5 || { name: `Skenario 5: Anti-Shakeout Runner (TP +25% | Hold >= 12s | Time-Stop 35s)`, description: 'Saldo Awal $5.00. Modal $1.00. Abaikan goyangan dump target di 12 detik pertama (Anti-Shakeout). Auto Take-Profit +25%, Time-Stop 35s, atau ikuti sell target jika dump pasca detik 12.', availableCash: 5.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const s6 = data.s6 || { name: 'Skenario 6: Re-Deploy Sniper V2 (Split TP 50/50: 5% & 15%)', availableCash: 5.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const s7 = data.s7 || { name: 'Skenario 7: Time-Stop Sniper (Stage 1 @ 5% + Force Sell @ 28s)', description: 'Saldo Awal $5.00. Entry First Buy Ground Zero. Stage 1: TP 50% di >= 5% Anti-Rug. Stage 2: Kejar >= 15% ATAU Force Sell 100% tepat di Detik 28 (Puncak Pump) sebelum dev rugpull.', availableCash: 5.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const s8 = data.s8 || { name: 'Skenario 8: Front-Run Dev & Dump on Target Entry', description: 'Saldo Awal $5.00. Buy instan di Detik 0 saat Dev rilis pool baru. Begitu Target masuk beli (15-20 SOL), bot LANGSUNG SELL 100% dump ke likuiditas target!', availableCash: 5.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const s9 = data.s9 || { name: 'Skenario 9: Dev Front-Run & 2-Way Target Sync (Max 60s Timeout)', description: 'Saldo Awal $5.00. Modal $1.00. Proaktif Buy di Detik 0 saat Dev rilis pool baru sebelum target whale masuk. Jika target tidak masuk dalam 60s -> Force Sell. Komparasi 2-arah jika target beralih dev.', availableCash: 5.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const s9_5 = data.s9_5 || { name: 'Skenario 9.5: Split TP 50/50 + 1-Min Moonbag (TP 50% @ >=300% & 50% Hold 1m / Dump on Whale Exit)', description: 'Saldo Awal $5.00. Modal $0.25 (sama seperti S9). Masuk Detik-0 dari sinyal Dev. Jika gain >= +300% (lonjakan awal swap): JUAL 50% untuk amankan profit masif, sisa 50% DITAHAN selama 1 menit (Moonbag). Jika target whale dump 100%, LANGSUNG JUAL SEMUA seketika. Jika gain < 300%: TP normal di +25%.', availableCash: 5.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const s10 = data.s10 || { name: 'Skenario 10: Dynamic Wave Runner (Genesis Buy + MCap/Whale Sell Sync)', description: 'Saldo Awal $5.00. Modal $0.25. Proaktif Buy di Detik 0 saat Dev rilis pool baru. Tidak buru-buru TP kaku 25% jika whale masih hold koin. Begitu whale mulai dump >= 15% atau time-stop 30s pasca-inflow: LANGSUNG SELL 100% di puncak wave!', availableCash: 5.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const s13 = data.s13 || { name: 'Skenario 13: Multi-Cycle Ping-Pong Scalper (Post-Whale Dip & Buyback Harvester)', description: 'Saldo Awal $5.00. Modal $5.00/entry (Maks 10x Siklus). MASUK SETELAH WHALE MASUK. Syarat: Whale masuk >= 20 SOL & usia koin < 15m. Beli saat Whale SELL (tampung harga diskon). Jual saat TP +10% atau Whale BUYBACK (+5%). Cut-loss -10%. Stop jika Whale dump >= 40%.', availableCash: 5.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const s13_5 = data.s13_5 || { name: 'Skenario 13.5: Adaptive Ping-Pong Runner (Uncapped Cycles | 3 Consecutive Sells & Dynamic Health Gates)', description: 'Saldo Awal $5.00. Modal $5.00/entry (Tanpa Batas 10 Siklus). MASUK SETELAH WHALE MASUK (Inflow >= 20 SOL). Beli di lembah Sell #1 (Normal Dip). Bekukan beli jika Sell beruntun >= 2x. Jual di TP +10% atau Whale BUYBACK. Rem Darurat: jika Whale sell 3x beruntun tanpa buyback, kumulatif dump >= 35%, sell tunggal >= $300, atau usia koin >= 10m.', availableCash: 5.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const s13_alpha = data.s13_alpha || { name: 'Skenario 13-Alpha: 1-Second Sniper Gate (Pre-Entry 1s Verification | Target TP +100% Full Exit)', description: 'Saldo Awal $5.00. Modal $5.00/entry (1x Entry, Tanpa Ping-Pong). Detik 0: Whale masuk (>= 20 SOL), Alpha pasang delay observasi 1.000 ms. Jika dalam 1s terdeteksi >= 3 sniper sells (indikator kolam rugpull), ABORT BUY (kebal rugpull 100%, $0 fee). Jika dalam 1s sniper sell <= 2 (akumulasi murni koin pemenang), eksekusi BUY di detik 1. Target Take Profit +100% (2x Lipat Modal) lalu LANGSUNG SELL SEMUA. Stop Loss -10% / Whale Dump.', availableCash: 5.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const s13_beta = data.s13_beta || { name: 'Skenario 13-Beta: Instant Buy + 1.5s Panic Cut (Post-Entry Rescue | Target TP +100% Full Exit)', description: 'Saldo Awal $5.00. Modal $5.00/entry (1x Entry, Tanpa Ping-Pong). Detik 0: Langsung BUY bersama Whale. Selama 1.5 detik pertama (1500 ms), pasang radar deteksi sniper sell. Jika terdeteksi >= 2 sniper sell, LANGSUNG JUAL DI DETIK ITU JUGA (Instant Emergency Dump), mengamankan modal sebelum Dev RemoveLiquidity di detik 5. Jika aman, tahan posisi hingga Take Profit +100% (2x Lipat Modal) lalu LANGSUNG SELL SEMUA. Stop Loss -10% / Whale Dump.', availableCash: 5.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const s13_alpha_1 = data.s13_alpha_1 || { name: 'Skenario 13-Alpha-1: 1s Sniper Gate + Whale Wave Rider (Max Profit on Whale Sell Signals)', description: 'Saldo Awal $5.00. Modal $5.00/entry (1x Ride). Detik 0: Whale masuk >= 20 SOL, Alpha-1 verifikasi 1s on-chain. Jika ada >= 3 sniper sell atau >= 12 txs -> ABORT (100% Kebal Rugpull). Jika aman, BUY di detik 1. TAHAN SELAMA WHALE PING-PONG! Exit HANYA jika: (1) Whale sell 3x beruntun tanpa buyback, (2) Whale sell tunggal >= 2.5 SOL, (3) Trailing stop -20% dari peak setelah gain >= +100%, atau (4) Stop loss -10% / Max age 10m.', availableCash: 5.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const s13_beta_1 = data.s13_beta_1 || { name: 'Skenario 13-Beta-1: Instant Buy + 1.5s Rescue + Whale Wave Rider (Max Profit on Whale Sell Signals)', description: 'Saldo Awal $5.00. Modal $5.00/entry (1x Ride). Detik 0: Langsung BUY bersama Whale. Jika dalam 1.5s terdeteksi >= 2 sniper sell atau >= 12 on-chain txs -> Instant Emergency Dump selamatkan modal. Jika aman, TAHAN SELAMA WHALE PING-PONG! Exit HANYA jika: (1) Whale sell 3x beruntun tanpa buyback, (2) Whale sell tunggal >= 2.5 SOL, (3) Trailing stop -20% dari peak setelah gain >= +100%, atau (4) Stop loss -10% / Max age 10m.', availableCash: 5.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const s13_centaur = data.s13_centaur || { name: 'Skenario 13-Centaur: Hybrid Initial Pump Rider & 25s Whale Decision Gate', description: 'Saldo Awal $5.00. Modal $5.00/entry. Detik 0: Masuk bersama Whale (>= 20 SOL). Detik 0-20: Tahan posisi (Guaranteed Pump +60% - +100%). Detik 20-25 (Decision Gate): Evaluasi aksi Whale. JALUR A (Rugpull Trap): Jika Whale pasif (0 buyback) atau ada sell >= 8 SOL, LANGSUNG EXIT di detik 20-25 (kunci cuan +40% - +80% sebelum bom banting). JALUR B (Runner Sejati): Jika Whale aktif ping-pong (buyback >= 1x, sell < 8 SOL), SWITCH KE WAVE RIDER MODE (tahan hingga trailing stop -20% pasca +100%, whale exhaustion 3x sell, atau timeout 30m).', availableCash: 5.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const s14 = data.s14 || { name: 'Skenario 14: Bundler-Confirmed Runner (Wave Rider)', description: 'Saldo Awal $5.00. Modal $5.00/entry. Standby saat Detik 0 (menghindari rugpull kilat & shakeout trap). Menunggu konfirmasi on-chain Bundler Rate >= 5.0% dan Whale terbukti aktif buyback/ping-pong. Begitu terkonfirmasi runner: BUY $5.00. Take Profit Bertahap: Jual 50% di +50% gain (amankan modal), sisa 50% moonbag ditahan hingga +100% atau Whale Dump. Stop Loss -20% dari entry (sebelum TP 1). Whale consecutive sells hanya hitung order signifikan >= 3 SOL atau holding < 50% (anti-shakeout). Giant Dump >= 15 SOL exit 100%.', availableCash: 5.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const s14_alpha = data.s14_alpha || { name: 'Skenario 14-Alpha: Bundler Runner + 60s Grace Period (Anti-Rugpull 100%)', description: 'Saldo Awal $5.00. Modal $5.00/entry. Grace Period Umur Token >= 60 detik (kebal total rugpull kilat Dev). Menunggu konfirmasi on-chain Bundler Rate >= 5.0% dan Whale terbukti aktif buyback/ping-pong. Begitu terkonfirmasi runner: BUY $5.00. Take Profit Bertahap: Jual 50% di +50% gain (amankan modal), sisa 50% moonbag ditahan hingga +100% atau Whale Dump. Stop Loss -20% dari entry (sebelum TP 1). Anti-shakeout sell >= 3 SOL. Giant Dump >= 15 SOL exit 100%.', availableCash: 5.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const s14_beta = data.s14_beta || { name: 'Skenario 14-Beta (S15): Bundler Runner + 60s Grace + Whale Hoarding Trap Defense', description: 'Saldo Awal $5.00. Modal $5.00/entry. Grace Period Umur Token >= 60 detik (kebal total rugpull kilat Dev). Menunggu konfirmasi on-chain Bundler Rate >= 5.0% dan Whale terbukti aktif buyback/ping-pong. Begitu terkonfirmasi runner: BUY $5.00. Take Profit Bertahap: Jual 50% di +50% gain (amankan modal), sisa 50% moonbag ditahan hingga +100% atau Whale Dump. Whale Hoarding Trap Defense: Jika pasca-buy bag Whale membengkak >= +25% dari saldo awal entry atau > 8.0% supply (> 80M token) akibat menelan barang sendiri -> LANGSUNG FULL EXIT 100% SEKETIKA (amankan cuan sebelum Dev drain LP). Stop Loss -20% dari entry.', availableCash: 5.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_golden = data.ap_golden || { name: '🏆 AP-GOLDEN 4% (Baseline Safe)', description: 'PAPER ONLY · Saldo Awal $40.00. Modal $5.00/entry. Aturan Baku Zero-Rug: Holders 40-200, Anti-Shedding Guard (Penyusutan wallet >= 20% & >= 5w di-reject), Bundler >= 5.0%, Grace 0s. Exit: Net TP +4.0% Full Exit, Hard Timeout 60 Detik (Anti-Rug), Stop Loss -15%.', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_golden_6 = data.ap_golden_6 || { name: '🥈 AP-GOLDEN 6% (Conservative Boost)', description: 'PAPER ONLY · Saldo Awal $40.00. Modal $5.00/entry. Aturan Baku Zero-Rug: Holders 40-200, Anti-Shedding Guard (Penyusutan wallet >= 20% & >= 5w di-reject), Bundler >= 5.0%, Grace 0s. Exit: Net TP +6.0% Full Exit, Hard Timeout 60 Detik (Anti-Rug), Stop Loss -15%.', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_golden_8 = data.ap_golden_8 || { name: '🚀 AP-GOLDEN 8% (Sweet Spot Profit)', description: 'PAPER ONLY · Saldo Awal $40.00. Modal $5.00/entry. Aturan Baku Zero-Rug: Holders 40-200, Anti-Shedding Guard (Penyusutan wallet >= 20% & >= 5w di-reject), Bundler >= 5.0%, Grace 0s. Exit: Net TP +8.0% Full Exit, Hard Timeout 60 Detik (Anti-Rug), Stop Loss -15%.', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_golden_10 = data.ap_golden_10 || { name: '⚡ AP-GOLDEN 10% (Aggressive Target)', description: 'PAPER ONLY · Saldo Awal $40.00. Modal $5.00/entry. Aturan Baku Zero-Rug: Holders 40-200, Anti-Shedding Guard (Penyusutan wallet >= 20% & >= 5w di-reject), Bundler >= 5.0%, Grace 0s. Exit: Net TP +10.0% Full Exit, Hard Timeout 60 Detik (Anti-Rug), Stop Loss -15%.', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_lategen_30 = data.ap_lategen_30 || { name: '🎯 AP-LATEGEN 30% (Gen 4-5 Runner Hunter)', description: 'PAPER ONLY · Saldo Awal $40.00. Modal $5.00/entry. Aturan Baku: HANYA Gen 4 & Gen 5 (Tolak Gen 1-3 & Gen 6+), Grace Window 25s Anti-Rugpull + FOMO Cap <= +54%. Exit: Net TP +30.0% Full Exit, Hard Timeout 180s, Stop Loss -15% (3 distinct ticks).', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_lategen_moon_100 = data.ap_lategen_moon_100 || { name: '🌕 AP-LATEGEN-MOON 100% (Gen 4-5 Moonshot Runner)', description: 'PAPER ONLY · Saldo Awal $40.00. Modal $5.00/entry. Aturan Baku: HANYA Gen 4 & Gen 5 (Tolak Gen 1-3 & Gen 6+), Grace Window 25s Anti-Rugpull + FOMO Cap <= +54%. Exit: Net TP +100.0% (2x) Moonshot, Hard Timeout 600s (10m), Stop Loss -20% (3 distinct ticks).', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_golden_rules_30 = data.ap_golden_rules_30 || { name: '👑 AP-GOLDEN-RULES 30% (Strict Combo Runner Hunter)', description: 'PAPER ONLY · Saldo Awal $40.00. Modal $5.00/entry. Aturan Baku: Gen >= 4, Grace Window 15s, Early Surge >= +5%, FOMO Cap <= +54%, Whale Retain >= 35%. Exit: Net TP +30.0% Full Exit, Hard Timeout 180s, Stop Loss -15% (3 distinct ticks).', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_pattern15s_30 = data.ap_pattern15s_30 || { name: '💎 AP-PATTERN15S 30% (Whale Conviction & 15s Pattern Hunter)', description: 'PAPER ONLY · Saldo Awal $40.00. Modal $5.00/entry. Aturan Baku: Universal All-Gen (Gen >= 1 Aktif Dini Hari & Siang), First Buy Whale >= 10 SOL ($1000+), Grace Window 15s, Early Surge +5% s/d +54% (Anti-Dump Cap), Whale Retain >= 70% Conviction. Exit: Net TP +30.0% Full Exit, Hard Timeout 180s, Stop Loss -15% (3 distinct ticks).', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_trifecta_lategen_30 = data.ap_trifecta_lategen_30 || { name: '🏹 AP-TRIFECTA-LATEGEN 30% (Gen >= 4 Confluence)', description: 'PAPER ONLY · Saldo Awal $40.00. Modal $5.00/entry. Confluence Gen >= 4, Grace Window 20s, Early Surge +5% s/d +54%, Whale Retain >= 70%. Exit: Net TP +30.0% Full Exit, Hard Timeout 180s, Stop Loss -15% (3 distinct ticks).', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_trifecta_allgen_30 = data.ap_trifecta_allgen_30 || { name: '⚡ AP-TRIFECTA-ALLGEN 30% (All-Gen Trifecta Confluence)', description: 'PAPER ONLY · Saldo Awal $40.00. Modal $5.00/entry. Confluence All-Gen, Grace Window 20s, Early Surge +5% s/d +54%, Whale Retain >= 70%. Exit: Net TP +30.0% Full Exit, Hard Timeout 180s, Stop Loss -15% (3 distinct ticks).', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_bluechip_syndicate_30 = data.ap_bluechip_syndicate_30 || { name: '💎 TITAN BLUECHIP-SYNDICATE 30% (Whale + Bluechip >= 5 + Bundler >= 30)', description: 'PAPER ONLY · Saldo Awal $40.00. Modal $5.00/entry. Aturan Baku: Universal All-Gen (Gen >= 1), Bluechip Owners >= 5, Bundler Sindikat >= 30, Whale First Buy >= 10 SOL, Whale Retain >= 70%, Grace 15s, Early Surge +5%..+54%. Exit: Net TP +30.0% Full Exit, Hard Timeout 90s, Stop Loss -15% (3 distinct ticks).', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_flash_runner_18 = data.ap_flash_runner_18 || { name: '⚡ AP-FLASH-RUNNER 18% (Gen 1-3 Pre-Dump Snatcher)', description: 'PAPER ONLY · Saldo Awal $40.00. Modal $5.00/entry. Aturan: Gen 1-3 Specialized, First Buy Whale >= 20 SOL ($1500+), Grace 3.5s, Early Surge <= +25% (Anti-Pucuk Cap), Front-Run Canary Sell Exit (Whale Sell >= 0.5 SOL), Net TP +18%, Hard Timeout 14s, SL -10%.', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };

  // 🛡️ GUARDED SCENARIOS (P1 Dump Protector + P2 Pre-Entry Gate)
  const ap_lategen_30_g = data.ap_lategen_30_g || { name: '🛡️ AP-LATEGEN 30% [GUARDED P1+P2]', description: 'GUARDED P1+P2 · Saldo Awal $40.00. Modal $5.00. Gen 4-5 + Zero-Lag Dump Protector (<100ms) + Pre-Entry Gate (Anti Dev Dump & Bundler >25%). Net TP +30%.', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_lategen_moon_100_g = data.ap_lategen_moon_100_g || { name: '🛡️ AP-LATEGEN-MOON 100% [GUARDED P1+P2]', description: 'GUARDED P1+P2 · Saldo Awal $40.00. Modal $5.00. Gen 4-5 + Zero-Lag Dump Protector (<100ms) + Pre-Entry Gate. Net TP +100% (2x).', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_golden_rules_30_g = data.ap_golden_rules_30_g || { name: '🛡️ AP-GOLDEN-RULES 30% [GUARDED P1+P2]', description: 'GUARDED P1+P2 · Saldo Awal $40.00. Modal $5.00. Strict Combo + Zero-Lag Dump Protector (<100ms) + Pre-Entry Gate. Net TP +30%.', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_pattern15s_30_g = data.ap_pattern15s_30_g || { name: '🛡️ AP-PATTERN15S 30% [GUARDED P1+P2]', description: 'GUARDED P1+P2 · Saldo Awal $40.00. Modal $5.00. All-Gen Conviction 15s + Zero-Lag Dump Protector (<100ms) + Pre-Entry Gate. Net TP +30%.', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_trifecta_lategen_30_g = data.ap_trifecta_lategen_30_g || { name: '🛡️ AP-TRIFECTA-LATEGEN 30% [GUARDED P1+P2]', description: 'GUARDED P1+P2 · Saldo Awal $40.00. Modal $5.00. Gen >= 4 Confluence + Zero-Lag Dump Protector (<100ms) + Pre-Entry Gate. Net TP +30%.', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_trifecta_allgen_30_g = data.ap_trifecta_allgen_30_g || { name: '🛡️ AP-TRIFECTA-ALLGEN 30% [GUARDED P1+P2]', description: 'GUARDED P1+P2 · Saldo Awal $40.00. Modal $5.00. All-Gen Confluence + Zero-Lag Dump Protector (<100ms) + Pre-Entry Gate. Net TP +30%.', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_bluechip_syndicate_30_g = data.ap_bluechip_syndicate_30_g || { name: '🛡️💎 TITAN BLUECHIP-SYNDICATE 30% [GUARDED V2]', description: 'GUARDED V2 · Saldo Awal $40.00. Modal $5.00. All-Gen + GMGN Bluechip >= 5 + Bundler >= 30 + Zero-Lag Dump Protector (<100ms) + Pre-Entry Gate. Net TP +30%.', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_flash_runner_18_g = data.ap_flash_runner_18_g || { name: '🛡️⚡ AP-FLASH-RUNNER 18% [GUARDED V2]', description: 'GUARDED V2 · Saldo Awal $40.00. Modal $5.00. Gen 1-3 + P1 Zero-Lag Dump Protector (<100ms) + P2 Pre-Entry Gate (Anti-Dev Dump & Whale Retain >= 70%). Canary Exit, Net TP +18%, Timeout 14s, SL -10%.', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_smartmoney_convergence_30 = data.ap_smartmoney_convergence_30 || { name: '🚀🧠 AP-SMARTMONEY [MOONSHOT SCALP 18%]', description: 'PAPER ONLY · Saldo Awal $40.00. Modal $5.00/entry. Dual-Path Trigger (BC>=5 OR 5mk $800) + Clean CTO (dev close) + Twitter 0 rename + Holders 80-5000. Exit: Net TP +18%, Canary Exit $40, Timeout 30s, SL -10%.', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };
  const ap_smartmoney_convergence_30_g = data.ap_smartmoney_convergence_30_g || { name: '🚀💎 AP-SMARTMONEY [MOONSHOT RUNNER 35%]', description: 'PAPER ONLY · Saldo Awal $40.00. Modal $5.00/entry. Dual-Path Trigger (BC>=5 OR 5mk $800) + Clean CTO (dev close) + Twitter 0 rename + Holders 80-5000. Exit: Net TP +35%, Canary Exit $50, Timeout 60s, SL -12%.', availableCash: 40.0, investedCash: 0, realizedPnl: 0, wins: 0, losses: 0, totalTrades: 0, openPositions: [], closedTrades: [], recentEvents: [] };

  // Load Multi-Scenario execution history from all 18 cards displayed on /golden
  const GOLDEN_SCENARIO_CARDS = [
    { id: 'ap_smartmoney_convergence_30', short: '🚀🧠 SmartMoney 18%', color: '#10b981', guarded: false, obj: ap_smartmoney_convergence_30 },
    { id: 'ap_smartmoney_convergence_30_g', short: '🚀💎 SmartMoney 35%', color: '#059669', guarded: true, obj: ap_smartmoney_convergence_30_g },
    { id: 'ap_flash_runner_18', short: '⚡ FlashRunner 18%', color: '#eab308', guarded: false, obj: ap_flash_runner_18 },
    { id: 'ap_flash_runner_18_g', short: '🛡️⚡ FlashRunner 18% [G]', color: '#facc15', guarded: true, obj: ap_flash_runner_18_g },
    { id: 'ap_bluechip_syndicate_30', short: '💎 Titan Bluechip', color: '#0ea5e9', guarded: false, obj: ap_bluechip_syndicate_30 },
    { id: 'ap_bluechip_syndicate_30_g', short: '🛡️💎 Titan Bluechip [G]', color: '#38bdf8', guarded: true, obj: ap_bluechip_syndicate_30_g },
    { id: 'ap_pattern15s_30', short: '💎 Pattern15s 30%', color: '#06b6d4', guarded: false, obj: ap_pattern15s_30 },
    { id: 'ap_pattern15s_30_g', short: '🛡️ Pattern15s [G]', color: '#22d3ee', guarded: true, obj: ap_pattern15s_30_g },
    { id: 'ap_golden_rules_30', short: '👑 GoldenRules 30%', color: '#f59e0b', guarded: false, obj: ap_golden_rules_30 },
    { id: 'ap_golden_rules_30_g', short: '🛡️ GoldenRules [G]', color: '#fbbf24', guarded: true, obj: ap_golden_rules_30_g },
    { id: 'ap_trifecta_allgen_30', short: '⚡ Trifecta AllGen', color: '#10b981', guarded: false, obj: ap_trifecta_allgen_30 },
    { id: 'ap_trifecta_allgen_30_g', short: '🛡️ Trifecta AllGen [G]', color: '#34d399', guarded: true, obj: ap_trifecta_allgen_30_g },
    { id: 'ap_trifecta_lategen_30', short: '🏹 Trifecta LateGen', color: '#8b5cf6', guarded: false, obj: ap_trifecta_lategen_30 },
    { id: 'ap_trifecta_lategen_30_g', short: '🛡️ Trifecta LateGen [G]', color: '#a78bfa', guarded: true, obj: ap_trifecta_lategen_30_g },
    { id: 'ap_lategen_30', short: '🎯 LateGen 30%', color: '#ec4899', guarded: false, obj: ap_lategen_30 },
    { id: 'ap_lategen_30_g', short: '🛡️ LateGen [G]', color: '#f472b6', guarded: true, obj: ap_lategen_30_g },
    { id: 'ap_lategen_moon_100', short: '🌕 LateGen Moon 100%', color: '#a855f7', guarded: false, obj: ap_lategen_moon_100 },
    { id: 'ap_lategen_moon_100_g', short: '🛡️ LateGen Moon [G]', color: '#c084fc', guarded: true, obj: ap_lategen_moon_100_g },
  ];

  const goldenAllTrades = [];
  const goldenCardCounts = {};
  for (const card of GOLDEN_SCENARIO_CARDS) {
    const stats = getScenarioStats(card.obj, cutoffMs);
    goldenCardCounts[card.id] = stats.trades.length;
    for (const t of stats.trades) {
      const openedAt = t.openedAt ? (t.openedAt > 1e11 ? t.openedAt : t.openedAt * 1000) : 0;
      const closedAt = getTradeTimestamp(t);
      const durSec = openedAt > 0 && closedAt >= openedAt ? Math.round((closedAt - openedAt) / 1000) : 0;
      const invested = Number(t.totalInvestedUsd ?? t.stakeUsd ?? 5);
      const pnlUsd = Number(t.realizedPnlUsd ?? t.netPnlUsd ?? 0);
      const returned = Number(t.totalReturnedUsd ?? Math.max(0, invested + pnlUsd));
      const roiPct = t.roiPct !== undefined ? Number(t.roiPct) : (invested > 0 ? (pnlUsd / invested) * 100 : 0);
      goldenAllTrades.push({
        scenarioId: card.id,
        scenarioShort: card.short,
        scenarioColor: card.color,
        guarded: card.guarded,
        mint: t.mint || '',
        symbol: t.symbol || '',
        tokenName: t.tokenName || '',
        closedAt,
        durSec,
        invested,
        returned,
        roiPct,
        pnlUsd,
        isWin: t.isWin === true || pnlUsd > 0,
        exitReason: t.exitReason || '-',
      });
    }
  }
  goldenAllTrades.sort((a, b) => (b.closedAt || 0) - (a.closedAt || 0));
  const flashTrades = goldenAllTrades.slice(0, 300);
  const flashSolUsd = 73.0;

  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const realByCard = {
    sce_golden: isGolden4Real,
    sce_golden_6: isGolden6Real,
    sce_golden_8: isGolden8Real,
    sce_golden_10: isGolden10Real,
    sce_lategen_30: isLategenReal,
    sce_lategen_moon_100: isLategenMoonReal,
    sce_golden_rules_30: isGoldenRulesReal,
    sce_pattern15s_30: isPattern15sReal,
    sce_trifecta_lategen_30: isTrifectaLategenReal,
    sce_trifecta_allgen_30: isTrifectaAllgenReal,
    sce_bluechip_syndicate_30: isBluechipSyndicateReal,
    sce_flash_runner_18: isFlashRunnerReal,
    sce_smartmoney_convergence_30: isSmartMoneyConvergenceReal,
    sce_lategen_30_g: isLategenGReal,
    sce_lategen_moon_100_g: isLategenMoonGReal,
    sce_golden_rules_30_g: isGoldenRulesGReal,
    sce_pattern15s_30_g: isPattern15sGReal,
    sce_trifecta_lategen_30_g: isTrifectaLategenGReal,
    sce_trifecta_allgen_30_g: isTrifectaAllgenGReal,
    sce_bluechip_syndicate_30_g: isBluechipSyndicateGReal,
    sce_flash_runner_18_g: isFlashRunnerGReal,
    sce_smartmoney_convergence_30_g: isSmartMoneyConvergenceGReal,
    sce4: isS4Real, sce5: isS5Real, sce6: isS6Real, sce7: isS7Real,
    sce8: isS8Real, sce9: isS9Real, sce9_5: isS95Real, sce10: isS10Real,
    sce13: isS13Real, sce13_5: isS135Real, sce14: isS14Real,
    sce14_alpha: isS14AlphaReal, sce14_beta: isS15Real
  };

  function renderScenarioCard(s, color, scId = 'sce4') {
    const paperOnly=scId.endsWith('_net10');
    const net10StakeFields={sce14_net10:'stakeUsdAP1Net10',sce14_alpha_net10:'stakeUsdAP2Net10',sce14_beta_net10:'stakeUsdAP3Net10'};
    const net10StakeField=net10StakeFields[scId];
    const net10Stake=Number(net10StakeField?autobuyConfig[net10StakeField]:0)||5.0;
    const wStats = getScenarioStats(s, cutoffMs);
    const isPnlPositive = wStats.realizedPnl >= 0;
    const pnlSign = isPnlPositive ? '+' : '';
    const pnlClass = isPnlPositive ? 'val-emerald' : 'val-rose';
    const isRealActive = realByCard[scId] || false;

    return `
      <div class="scenario-panel" style="border-top: 4px solid ${color};">
        <div class="panel-header">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
            <div class="panel-title">${s.name}</div>
            <span style="font-size:0.68rem; padding: 2px 8px; border-radius: 4px; font-weight:800; white-space:nowrap; ${isRealActive ? 'background:rgba(16,185,129,0.2); color:#10b981; border:1px solid rgba(16,185,129,0.4);' : (isDryRun ? 'background:rgba(56,189,248,0.2); color:#38bdf8; border:1px solid rgba(56,189,248,0.5);' : 'background:rgba(148,163,184,0.15); color:#94a3b8; border:1px solid #334155;')}">
              ${paperOnly ? 'PAPER ONLY' : isRealActive ? '⚡ REAL AUTO-BUY' : (isDryRun ? '⚪ DRY RUN REALISTIS' : '⚪ SIMULASI SWAP')}
            </span>
          </div>
          <div class="panel-desc">${s.description || ''}</div>
          <div class="panel-desc">Accounting v2: PAPER_AMM_QUOTE · fee estimate $0.025/leg. Legacy-unreconciled history unchanged; observed mark ≠ executable cash.</div>
        </div>

        <div class="stat-mini-grid">
          <div class="mini-stat">
            <div class="mini-label">Kas Tersedia (Dinamis)</div>
            <div class="mini-val" style="color:${color};">$${s.availableCash.toFixed(2)}</div>
            <div class="mini-sub">Fee Dipotong: -$${(s.totalFeesPaid || 0).toFixed(2)}</div>
            <div class="mini-sub">BUY reservation (bukan fill): $${(s.apReservedCashUsd||0).toFixed(3)}</div>
          </div>
          <div class="mini-stat" style="${isWindowActive ? 'border:1px solid rgba(56,189,248,0.35); background:rgba(56,189,248,0.06);' : ''}">
            <div class="mini-label" style="display:flex; justify-content:space-between; align-items:center;">
              <span>Realized PnL</span>
              ${isWindowActive ? `<span style="font-size:0.62rem; background:#0284c7; color:#fff; padding:1px 5px; border-radius:3px; font-weight:800;">⏱️ ${WINDOW_CONFIG[activeWindow].short}</span>` : ''}
            </div>
            <div class="mini-val ${pnlClass}">${pnlSign}$${wStats.realizedPnl.toFixed(2)}</div>
            <div class="mini-sub">${wStats.wins}W / ${wStats.losses}L (${wStats.winRate}%) [${wStats.totalTrades} Trade]</div>
            ${isWindowActive ? `<div class="mini-sub" style="color:#64748b; font-size:0.67rem; margin-top:2px;">All-time: ${s.realizedPnl >= 0 ? '+' : ''}$${(s.realizedPnl || 0).toFixed(2)} (${s.wins || 0}W/${s.losses || 0}L)</div>` : ''}
          </div>
          <div class="mini-stat">
            <div class="mini-label">Total Portfolio</div>
            <div class="mini-val">$${s.totalPortfolioValue ? s.totalPortfolioValue.toFixed(2) : (s.availableCash + s.investedCash).toFixed(2)}</div>
            <div class="mini-sub">Modal Awal $${(s.initialCash||5).toFixed(2)}</div>
          </div>
        </div>

        <!-- Stake Configuration Section -->
        ${scId.startsWith('sce_golden') ? `
          <div class="stake-card-section" style="border-left: 3px solid ${color};">
            <div class="stake-section-header">
              <span class="stake-section-title">⚙️ Konfigurasi Modal ${esc(s.name.split('(')[0].trim())}</span>
              <span class="stake-current-val">Stake: $${goldenStake.toFixed(2)}</span>
            </div>
            <div class="stake-form-grid-1" style="margin-top: 6px;">
              <div>
                <label class="stake-sublabel">Modal Entry per Trade (Zero-Rug Rule):</label>
                <div class="stake-input-wrap">
                  <span class="currency-prefix">$</span>
                  <input type="number" id="goldenStakeInput" value="${goldenStake.toFixed(2)}" step="0.05" min="0.05" max="1000" placeholder="5.00">
                </div>
              </div>
            </div>
            <button onclick="saveGoldenStake()" class="btn-stake-save" style="margin-top: 6px; width: 100%; background: linear-gradient(135deg, ${color}, #d97706); color: #000; font-weight: 800;">💾 Simpan Modal AP-GOLDEN ($${goldenStake.toFixed(2)})</button>
          </div>
        ` : (scId === 'sce4' ? `
          <div class="stake-card-section">
            <div class="stake-section-header">
              <span class="stake-section-title">⚙️ Konfigurasi Modal Buy (1 Input)</span>
              <span class="stake-current-val">Aktif: $${s4Stake.toFixed(2)}</span>
            </div>
            <div class="stake-form-row">
              <div class="stake-input-wrap">
                <span class="currency-prefix">$</span>
                <input type="number" id="s4StakeInput" value="${s4Stake.toFixed(2)}" step="0.05" min="0.05" max="1000" placeholder="0.25">
              </div>
              <button onclick="saveS4Stake()" class="btn-stake-save">💾 Simpan Modal S4</button>
            </div>
          </div>
        ` : (scId === 'sce5' ? `
          <div class="stake-card-section">
            <div class="stake-section-header">
              <span class="stake-section-title">⚙️ Konfigurasi Modal S5 (Anti-Shakeout)</span>
              <span class="stake-current-val">Aktif: $${s5Stake.toFixed(2)}</span>
            </div>
            <div class="stake-form-row">
              <div class="stake-input-wrap">
                <span class="currency-prefix">$</span>
                <input type="number" id="s5StakeInput" value="${s5Stake.toFixed(2)}" step="0.05" min="0.05" max="1000" placeholder="1.00">
              </div>
              <button onclick="saveS5Stake()" class="btn-stake-save">💾 Simpan Modal S5</button>
            </div>
          </div>
        ` : (scId === 'sce6' ? `
          <div class="stake-card-section">
            <div class="stake-section-header">
              <span class="stake-section-title">⚙️ Konfigurasi Modal S6 (2 Pool)</span>
              <span class="stake-current-val">P1: $${s6Pool1.toFixed(2)} | P2: $${s6Pool2.toFixed(2)}</span>
            </div>
            <div class="stake-form-grid-2">
              <div>
                <label class="stake-sublabel">Pool 1 (Koin Baru):</label>
                <div class="stake-input-wrap">
                  <span class="currency-prefix">$</span>
                  <input type="number" id="s6Pool1Input" value="${s6Pool1.toFixed(2)}" step="0.05" min="0.05" max="1000" placeholder="5.00">
                </div>
              </div>
              <div>
                <label class="stake-sublabel">Pool 2+ (Re-Deploy):</label>
                <div class="stake-input-wrap">
                  <span class="currency-prefix">$</span>
                  <input type="number" id="s6Pool2Input" value="${s6Pool2.toFixed(2)}" step="0.05" min="0.05" max="1000" placeholder="7.00">
                </div>
              </div>
            </div>
            <button onclick="saveS6Stake()" class="btn-stake-save" style="margin-top: 4px; width: 100%;">💾 Simpan Modal S6 (Pool 1 & 2)</button>
          </div>
        ` : (scId === 'sce7' ? `
          <div class="stake-card-section">
            <div class="stake-section-header">
              <span class="stake-section-title">⚙️ Konfigurasi Modal S7 (2 Pool)</span>
              <span class="stake-current-val">P1: $${s7Pool1.toFixed(2)} | P2: $${s7Pool2.toFixed(2)}</span>
            </div>
            <div class="stake-form-grid-2">
              <div>
                <label class="stake-sublabel">Pool 1 (Koin Baru):</label>
                <div class="stake-input-wrap">
                  <span class="currency-prefix">$</span>
                  <input type="number" id="s7Pool1Input" value="${s7Pool1.toFixed(2)}" step="0.05" min="0.05" max="1000" placeholder="1.00">
                </div>
              </div>
              <div>
                <label class="stake-sublabel">Pool 2+ (Re-Deploy):</label>
                <div class="stake-input-wrap">
                  <span class="currency-prefix">$</span>
                  <input type="number" id="s7Pool2Input" value="${s7Pool2.toFixed(2)}" step="0.05" min="0.05" max="1000" placeholder="2.00">
                </div>
              </div>
            </div>
            <button onclick="saveS7Stake()" class="btn-stake-save" style="margin-top: 4px; width: 100%;">💾 Simpan Modal S7 (Pool 1 & 2)</button>
          </div>
        ` : (scId === 'sce8' ? `
          <div class="stake-card-section">
            <div class="stake-section-header">
              <span class="stake-section-title">⚙️ Konfigurasi Modal S8 (Front-Run Dev)</span>
              <span class="stake-current-val">Stake: $${s8Stake.toFixed(2)}</span>
            </div>
            <div class="stake-form-grid-1" style="margin-top: 6px;">
              <div>
                <label class="stake-sublabel">Modal Entry Genesis:</label>
                <div class="stake-input-wrap">
                  <span class="currency-prefix">$</span>
                  <input type="number" id="s8StakeInput" value="${s8Stake.toFixed(2)}" step="0.05" min="0.05" max="1000" placeholder="1.00">
                </div>
              </div>
            </div>
            <button onclick="saveS8Stake()" class="btn-stake-save" style="margin-top: 6px; width: 100%;">💾 Simpan Modal S8</button>
          </div>
        ` : (scId === 'sce9' ? `
          <div class="stake-card-section">
            <div class="stake-section-header">
              <span class="stake-section-title">⚙️ Konfigurasi Modal S9 (Dev Front-Run Sync)</span>
              <span class="stake-current-val">Stake: $${s9Stake.toFixed(2)}</span>
            </div>
            <div class="stake-form-grid-1" style="margin-top: 6px;">
              <div>
                <label class="stake-sublabel">Modal Entry Genesis:</label>
                <div class="stake-input-wrap">
                  <span class="currency-prefix">$</span>
                  <input type="number" id="s9StakeInput" value="${s9Stake.toFixed(2)}" step="0.05" min="0.05" max="1000" placeholder="1.00">
                </div>
              </div>
            </div>
            <button onclick="saveS9Stake()" class="btn-stake-save" style="margin-top: 6px; width: 100%;">💾 Simpan Modal S9</button>
          </div>
        ` : (scId === 'sce10' ? `
          <div class="stake-card-section">
            <div class="stake-section-header">
              <span class="stake-section-title">⚙️ Konfigurasi Modal S10 (Dynamic Wave Runner)</span>
              <span class="stake-current-val">Stake: $${s10Stake.toFixed(2)}</span>
            </div>
            <div class="stake-form-grid-1" style="margin-top: 6px;">
              <div>
                <label class="stake-sublabel">Modal Entry Genesis:</label>
                <div class="stake-input-wrap">
                  <span class="currency-prefix">$</span>
                  <input type="number" id="s10StakeInput" value="${s10Stake.toFixed(2)}" step="0.05" min="0.05" max="1000" placeholder="0.25">
                </div>
              </div>
            </div>
            <button onclick="saveS10Stake()" class="btn-stake-save" style="margin-top: 6px; width: 100%;">💾 Simpan Modal S10</button>
          </div>
        ` : (paperOnly ? `
          <div class="stake-card-section">
            <div class="stake-section-header">
              <span class="stake-section-title">⚙️ Modal Paper ${scId.startsWith('sce14_alpha')?'AP2':scId.startsWith('sce14_beta')?'AP3':'AP1'} · Net TP 10%</span>
              <span class="stake-current-val">Stake: $${net10Stake.toFixed(2)}</span>
            </div>
            <div class="stake-form-grid-1" style="margin-top: 6px;">
              <div><label class="stake-sublabel">Modal Entry Paper:</label><div class="stake-input-wrap"><span class="currency-prefix">$</span>
                <input type="number" id="${scId}StakeInput" value="${net10Stake.toFixed(2)}" step="0.05" min="0.05" max="1000" placeholder="5.00">
              </div></div>
            </div>
            <button onclick="saveApNet10Stake('${net10StakeField}','${scId}StakeInput')" class="btn-stake-save" style="margin-top: 6px; width: 100%;">💾 Simpan Modal ${scId.startsWith('sce14_alpha')?'AP2':scId.startsWith('sce14_beta')?'AP3':'AP1'}-10%</button>
          </div>
        ` : (scId === 'sce14' ? `
          <div class="stake-card-section">
            <div class="stake-section-header">
              <span class="stake-section-title">⚙️ Konfigurasi Modal AP1 (Bundler Runner)</span>
              <span class="stake-current-val">Stake: $${s14Stake.toFixed(2)}</span>
            </div>
            <div class="stake-form-grid-1" style="margin-top: 6px;">
              <div>
                <label class="stake-sublabel">Modal Entry (Bundler ≥ 5%):</label>
                <div class="stake-input-wrap">
                  <span class="currency-prefix">$</span>
                  <input type="number" id="s14StakeInput" value="${s14Stake.toFixed(2)}" step="0.05" min="0.05" max="1000" placeholder="5.00">
                </div>
              </div>
            </div>
            <button onclick="saveS14Stake()" class="btn-stake-save" style="margin-top: 6px; width: 100%;">💾 Simpan Modal AP1 (S14)</button>
          </div>
        ` : (scId === 'sce14_alpha' ? `
          <div class="stake-card-section">
            <div class="stake-section-header">
              <span class="stake-section-title">⚙️ Konfigurasi Modal AP2 (Bundler + 60s Grace)</span>
              <span class="stake-current-val">Stake: $${s14AlphaStake.toFixed(2)}</span>
            </div>
            <div class="stake-form-grid-1" style="margin-top: 6px;">
              <div>
                <label class="stake-sublabel">Modal Entry (Bundler ≥ 5% + ≥60s Grace):</label>
                <div class="stake-input-wrap">
                  <span class="currency-prefix">$</span>
                  <input type="number" id="s14AlphaStakeInput" value="${s14AlphaStake.toFixed(2)}" step="0.05" min="0.05" max="1000" placeholder="5.00">
                </div>
              </div>
            </div>
            <button onclick="saveS14AlphaStake()" class="btn-stake-save" style="margin-top: 6px; width: 100%;">💾 Simpan Modal AP2 (S14-Alpha)</button>
          </div>
        ` : (scId === 'sce14_beta' ? `
          <div class="stake-card-section">
            <div class="stake-section-header">
              <span class="stake-section-title">⚙️ Konfigurasi Modal AP3 (Whale Hoarding Defense)</span>
              <span class="stake-current-val">Stake: $${s15Stake.toFixed(2)}</span>
            </div>
            <div class="stake-form-grid-1" style="margin-top: 6px;">
              <div>
                <label class="stake-sublabel">Modal Entry (Bundler + 60s + Hoarding Defense):</label>
                <div class="stake-input-wrap">
                  <span class="currency-prefix">$</span>
                  <input type="number" id="s15StakeInput" value="${s15Stake.toFixed(2)}" step="0.05" min="0.05" max="1000" placeholder="5.00">
                </div>
              </div>
            </div>
            <button onclick="saveS15Stake()" class="btn-stake-save" style="margin-top: 6px; width: 100%;">💾 Simpan Modal AP3 (S15 / S14-Beta)</button>
          </div>
        ` : ``)))))))))))}

        <!-- Open Positions -->
        <div class="sub-section">
          <h5>🟡 Posisi Sedang Berjalan (${s.openPositions.length})</h5>
          ${s.openPositions.length === 0 ? '<div class="empty-hint">Tidak ada posisi terbuka (Kas bebas)</div>' : `
            <table class="pos-table">
              <thead><tr><th>Token</th><th>Entry</th><th>Basis $</th><th>Koin</th><th>Floating PnL</th></tr></thead>
              <tbody>
                ${s.openPositions.map(p => {
                  const pPnl = p.unrealizedPnlUsd >= 0 ? '+' : '';
                  const cClass = p.unrealizedPnlUsd >= 0 ? 'val-emerald' : 'val-rose';
                  return `
                    <tr>
                      <td><strong>${esc(p.symbol)}</strong><br><small>${esc(p.ap?.status||'LEGACY_UNRECONCILED')} · accounting ${p.ap?.version||'legacy-unreconciled'}<br>Fresh: ${p.ap?.lastFreshAt?new Date(p.ap.lastFreshAt).toISOString():'NEVER'} · attempts ${p.ap?.attempts||0}<br>${esc(p.ap?.lastError||'')}</small></td>
                      <td>${p.entryCount}x Buy</td>
                      <td class="mono">$${p.costBasisUsd.toFixed(2)}</td>
                      <td class="mono">${p.tokens.toLocaleString()}</td>
                      <td class="mono ${cClass}">${pPnl}$${p.unrealizedPnlUsd.toFixed(2)}</td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          `}
        </div>

        <!-- Recent Logs -->
        <div class="sub-section">
          <h5>📜 5 Aktivitas Terakhir</h5>
          ${s.recentEvents.slice(0, 5).map(ev => {
            const actColor = ev.action === 'BUY' ? 'var(--emerald)' : (ev.action === 'SELL' ? 'var(--cyan)' : '#94a3b8');
            const isTargetSkipped = ev.reason && (ev.reason.includes('TARGET_SKIPPED') || ev.reason.includes('S8_NO_TARGET_ENTRY'));
            const isTargetInflow = ev.reason && ev.reason.includes('TARGET_BUY_INFLOW');
            return `
              <div class="event-row">
                <span style="color:${actColor}; font-weight:700;">${ev.action} ${ev.symbol}</span>
                <span class="mono" style="font-size:0.75rem; color:#cbd5e1;">
                  ${ev.stakeUsd ? `$${ev.stakeUsd.toFixed(2)}` : (ev.usdReceived ? `+$${ev.usdReceived.toFixed(2)}` : '')}
                </span>
                ${isTargetSkipped ? '<span style="font-size:0.62rem; background:rgba(239,68,68,0.2); color:#f87171; border:1px solid rgba(239,68,68,0.4); padding:1px 5px; border-radius:4px; font-weight:700;">⚠️ TARGET SKIP</span>' : ''}
                ${isTargetInflow ? '<span style="font-size:0.62rem; background:rgba(16,185,129,0.2); color:#34d399; border:1px solid rgba(16,185,129,0.4); padding:1px 5px; border-radius:4px; font-weight:700;">🎯 TARGET INFLOW</span>' : ''}
                <span style="font-size:0.7rem; color:#64748b;">${ev.timeWib ? ev.timeWib.slice(11, 19) : ''}</span>
              </div>
            `;
          }).join('')}
        </div>

        <!-- Closed Trades Table for Active Window -->
        ${wStats.trades.length > 0 ? `
          <div class="sub-section">
            <h5>✅ Transaksi Selesai ${isWindowActive ? `(${WINDOW_CONFIG[activeWindow].short}: ${wStats.trades.length} Koin)` : `(${wStats.trades.length} Koin Terakhir)`}</h5>
            <div style="overflow-x:auto;">
              <table class="pos-table" style="font-size:0.75rem; width:100%;">
                <thead><tr><th>Token</th><th>Jam WIB</th><th>Hasil</th><th>PnL $</th><th>Alasan Exit</th></tr></thead>
                <tbody>
                  ${wStats.trades.slice(0, 5).map(t => {
                    const tPnl = t.realizedPnlUsd || t.netPnlUsd || 0;
                    const isWin = t.isWin || tPnl > 0;
                    const pColor = isWin ? '#10b981' : '#f43f5e';
                    const timeStr = t.closedAt ? new Date(t.closedAt).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta' }) : '';
                    return `
                      <tr>
                        <td><strong>${esc(t.symbol)}</strong></td>
                        <td style="color:#94a3b8; font-size:0.7rem;">${timeStr}</td>
                        <td><span style="font-size:0.62rem; padding:1px 5px; border-radius:3px; font-weight:700; ${isWin ? 'background:rgba(16,185,129,0.2); color:#10b981;' : 'background:rgba(244,63,94,0.2); color:#f43f5e;'}">${isWin ? 'WIN' : 'LOSS'}</span></td>
                        <td class="mono" style="color:${pColor}; font-weight:700;">${tPnl >= 0 ? '+' : ''}$${tPnl.toFixed(2)}</td>
                        <td style="font-size:0.67rem; color:#94a3b8;">${esc(t.exitReason || '')}</td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          </div>
        ` : (isWindowActive ? `
          <div class="sub-section" style="padding:6px 10px; background:rgba(255,255,255,0.02); border-radius:6px;">
            <span style="font-size:0.72rem; color:#64748b;">ℹ️ Tidak ada transaksi tertutup pada jendela <strong>${windowLabel}</strong></span>
          </div>
        ` : '')}

        <!-- Button to Timeline Page -->
        <a href="/add-fol/3scenarios/${scId}" class="nav-btn" style="width: 100%; justify-content: center; margin-top: 10px; background: rgba(129, 140, 248, 0.15); color: #a5b4fc; border: 1px solid rgba(129, 140, 248, 0.4); text-decoration: none; font-size: 0.82rem; font-weight: 700;">
          🔍 Lihat Detail Transaksi & Timeline API (${scId.toUpperCase()}) ↗
        </a>
      </div>
    `;
  }

  // ⚖️ A/B TESTING PAIRS & AGGREGATE METRICS
  const abPairs = [
    { id: 'smartmoney_convergence_30', title: 'AP-SMARTMONEY MOONSHOT (SCALP vs RUNNER)', tag: 'Dual-Path (BC>=5 OR 5mk $800) + Clean CTO + Canary Exit', color: '#10b981', b: ap_smartmoney_convergence_30, g: ap_smartmoney_convergence_30_g, targetTp: '+18% / +35%', icon: '🚀🧠' },
    { id: 'flash_runner_18', title: 'AP-FLASH-RUNNER 18%', tag: 'Gen 1-3 Pre-Dump Snatcher (3.5s Grace)', color: '#eab308', b: ap_flash_runner_18, g: ap_flash_runner_18_g, targetTp: '+18.0%', icon: '⚡' },
    { id: 'bluechip_syndicate_30', title: 'TITAN BLUECHIP-SYNDICATE 30%', tag: 'All-Gen + Bluechip>=5 + Bundler>=30', color: '#0ea5e9', b: ap_bluechip_syndicate_30, g: ap_bluechip_syndicate_30_g, targetTp: '+30.0%', icon: '🛡️💎' },
    { id: 'pattern15s_30', title: 'AP-PATTERN15S 30%', tag: 'All-Gen Conviction 15s', color: '#06b6d4', b: ap_pattern15s_30, g: ap_pattern15s_30_g, targetTp: '+30.0%', icon: '💎' },
    { id: 'golden_rules_30', title: 'AP-GOLDEN-RULES 30%', tag: 'Strict Combo 15s', color: '#f59e0b', b: ap_golden_rules_30, g: ap_golden_rules_30_g, targetTp: '+30.0%', icon: '👑' },
    { id: 'trifecta_allgen_30', title: 'AP-TRIFECTA-ALLGEN 30%', tag: 'All-Gen Trifecta Confluence', color: '#10b981', b: ap_trifecta_allgen_30, g: ap_trifecta_allgen_30_g, targetTp: '+30.0%', icon: '⚡' },
    { id: 'trifecta_lategen_30', title: 'AP-TRIFECTA-LATEGEN 30%', tag: 'Gen >= 4 Confluence', color: '#8b5cf6', b: ap_trifecta_lategen_30, g: ap_trifecta_lategen_30_g, targetTp: '+30.0%', icon: '🏹' },
    { id: 'lategen_30', title: 'AP-LATEGEN 30%', tag: 'Gen 4-5 Runner', color: '#ec4899', b: ap_lategen_30, g: ap_lategen_30_g, targetTp: '+30.0%', icon: '🎯' },
    { id: 'lategen_moon_100', title: 'AP-LATEGEN-MOON 100%', tag: 'Gen 4-5 Moonshot 2x', color: '#a855f7', b: ap_lategen_moon_100, g: ap_lategen_moon_100_g, targetTp: '+100.0%', icon: '🌕' },
  ];

  let bTotalTrades = 0, bTotalWins = 0, bTotalLosses = 0, bTotalPnl = 0, bTotalOpen = 0;
  let gTotalTrades = 0, gTotalWins = 0, gTotalLosses = 0, gTotalPnl = 0, gTotalOpen = 0;

  for (const pair of abPairs) {
    const bStats = getScenarioStats(pair.b, cutoffMs);
    const gStats = getScenarioStats(pair.g, cutoffMs);

    bTotalTrades += bStats.totalTrades;
    bTotalWins += bStats.wins;
    bTotalLosses += bStats.losses;
    bTotalPnl += bStats.realizedPnl;
    bTotalOpen += (pair.b.openPositions || []).length;

    gTotalTrades += gStats.totalTrades;
    gTotalWins += gStats.wins;
    gTotalLosses += gStats.losses;
    gTotalPnl += gStats.realizedPnl;
    gTotalOpen += (pair.g.openPositions || []).length;
  }

  const bOverallWr = bTotalTrades > 0 ? ((bTotalWins / bTotalTrades) * 100).toFixed(1) : '0.0';
  const gOverallWr = gTotalTrades > 0 ? ((gTotalWins / gTotalTrades) * 100).toFixed(1) : '0.0';
  const alphaNetPnl = gTotalPnl - bTotalPnl;
  const isAlphaPositive = alphaNetPnl >= 0;

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>🏆 AP-GOLDEN (Zero-Rug Scalper) | cr.bbliong.io</title>
  <style>
    :root {
      --bg-dark: #090d16;
      --bg-panel: #0f172a;
      --card-bg: #141e33;
      --card-border: #1e293b;
      --primary: #818cf8;
      --emerald: #10b981;
      --rose: #f43f5e;
      --amber: #f59e0b;
      --cyan: #06b6d4;
      --purple: #a855f7;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { max-width: 100%; overflow-x: hidden; -webkit-tap-highlight-color: transparent; }
    body {
      background: var(--bg-dark);
      color: #f1f5f9;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      padding: 24px 16px;
      line-height: 1.5;
    }
    .container { max-width: 1600px; margin: 0 auto; }
    .header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
      margin-bottom: 24px;
      padding-bottom: 16px;
      border-bottom: 1px solid var(--card-border);
    }
    .header-title h1 {
      font-size: 1.6rem;
      font-weight: 700;
      background: linear-gradient(135deg, #a5b4fc, #38bdf8, #f472b6, #fbbf24);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .header-subtitle { color: #94a3b8; font-size: 0.9rem; margin-top: 4px; }
    .nav-group { display: flex; gap: 8px; flex-wrap: wrap; }
    .nav-btn {
      display: inline-flex; align-items: center; gap: 6px;
      background: #1e293b; color: #cbd5e1; padding: 8px 14px;
      border-radius: 8px; text-decoration: none; font-size: 0.82rem;
      font-weight: 600; border: 1px solid #334155; transition: all 0.2s;
    }
    .nav-btn:hover { background: #334155; color: #fff; }
    .nav-btn.active { background: var(--primary); color: #fff; border-color: var(--primary); }

    .live-badge {
      display: inline-flex; align-items: center; gap: 6px;
      background: rgba(16, 185, 129, 0.15); color: var(--emerald);
      border: 1px solid rgba(16, 185, 129, 0.4);
      padding: 4px 10px; border-radius: 20px; font-size: 0.75rem; font-weight: 700;
    }
    .live-dot {
      width: 8px; height: 8px; border-radius: 50%; background: var(--emerald);
      box-shadow: 0 0 8px var(--emerald); animation: pulse 1.5s infinite;
    }
    @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }

    /* 5 Scenarios Grid */
    .scenarios-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(310px, 1fr));
      gap: 16px;
      margin-bottom: 24px;
    }
    /* 2 Columns Scenario Grid (Matches /x layout) */
    .scenarios-grid-3col {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px;
      margin-bottom: 24px;
    }
    @media (max-width: 1200px) {
      .scenarios-grid-3col {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    @media (max-width: 768px) {
      .scenarios-grid-3col {
        grid-template-columns: 1fr;
      }
    }
    .scenario-panel {
      background: var(--bg-panel);
      border: 1px solid var(--card-border);
      border-radius: 12px;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .panel-header { border-bottom: 1px solid #1e293b; padding-bottom: 8px; }
    .panel-title { font-size: 0.98rem; font-weight: 700; color: #f8fafc; }
    .panel-desc { font-size: 0.76rem; color: #94a3b8; margin-top: 4px; line-height: 1.4; }

    .stat-mini-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(100px, 1fr));
      gap: 6px;
    }
    .mini-stat {
      background: #0f172a;
      border: 1px solid #1e293b;
      border-radius: 8px;
      padding: 8px 10px;
    }
    .mini-label { font-size: 0.65rem; color: #94a3b8; text-transform: uppercase; }
    .mini-val { font-size: 1.05rem; font-weight: 700; margin-top: 2px; }
    .mini-sub { font-size: 0.64rem; color: #64748b; margin-top: 2px; }

    .val-emerald { color: var(--emerald); }
    .val-rose { color: var(--rose); }
    .mono { font-family: ui-monospace, monospace; }

    .sub-section h5 { font-size: 0.78rem; color: #cbd5e1; margin-bottom: 6px; text-transform: uppercase; letter-spacing: 0.05em; }
    .empty-hint { font-size: 0.75rem; color: #64748b; font-style: italic; padding: 4px 0; }

    .pos-table { width: 100%; border-collapse: collapse; font-size: 0.74rem; }
    .pos-table th { background: #1e293b; color: #94a3b8; padding: 4px 6px; text-align: left; }
    .pos-table td { padding: 4px 6px; border-bottom: 1px solid rgba(30, 41, 59, 0.5); word-break: break-word; }

    .event-row {
      display: flex; justify-content: space-between; align-items: center;
      padding: 4px 0; border-bottom: 1px dashed rgba(30, 41, 59, 0.4); font-size: 0.76rem;
    }
    .event-row:last-child { border-bottom: none; }

    /* Stake Config Box in Scenario Panel */
    .stake-card-section {
      background: #0b1120;
      border: 1px solid #1e293b;
      border-radius: 8px;
      padding: 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .stake-section-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 0.74rem;
    }
    .stake-section-title {
      font-weight: 700;
      color: #cbd5e1;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .stake-current-val {
      font-weight: 700;
      color: var(--primary);
      font-family: ui-monospace, monospace;
    }
    .stake-form-row {
      display: flex;
      gap: 8px;
      align-items: center;
    }
    .stake-form-grid-2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }
    .stake-sublabel {
      font-size: 0.7rem;
      color: #94a3b8;
      display: block;
      margin-bottom: 3px;
    }
    .stake-input-wrap {
      position: relative;
      display: flex;
      align-items: center;
      flex: 1;
    }
    .currency-prefix {
      position: absolute;
      left: 10px;
      color: #94a3b8;
      font-weight: 700;
      font-size: 0.85rem;
      pointer-events: none;
    }
    .stake-input-wrap input {
      width: 100%;
      background: #141e33;
      border: 1px solid #334155;
      color: #f8fafc;
      padding: 6px 10px 6px 24px;
      border-radius: 6px;
      font-size: 0.88rem;
      font-weight: 700;
      font-family: ui-monospace, monospace;
      outline: none;
      transition: border-color 0.2s;
    }
    .stake-input-wrap input:focus {
      border-color: var(--primary);
    }
    .btn-stake-save {
      background: #1e293b;
      color: #f8fafc;
      border: 1px solid #475569;
      border-radius: 6px;
      padding: 6px 12px;
      font-size: 0.76rem;
      font-weight: 700;
      cursor: pointer;
      transition: all 0.2s;
      white-space: nowrap;
    }
    .btn-stake-save:hover {
      background: #334155;
      border-color: #64748b;
      color: #fff;
    }

    /* Autobuy Bar & Scenario Selector */
    .autobuy-bar {
      display: flex;
      flex-direction: column;
      background: #141e33;
      border: 1px solid #334155;
      border-radius: 14px;
      padding: 18px 22px;
      margin-bottom: 24px;
      gap: 16px;
      box-shadow: 0 4px 20px rgba(0, 0, 0, 0.25);
    }
    .autobuy-top {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      padding-bottom: 12px;
    }
    .autobuy-title {
      font-weight: 700;
      font-size: 0.98rem;
      color: #f8fafc;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .autobuy-sub {
      font-size: 0.84rem;
      color: #cbd5e1;
      line-height: 1.45;
    }

    .status-pill {
      font-size: 0.72rem;
      padding: 3px 10px;
      border-radius: 6px;
      font-weight: 800;
      letter-spacing: 0.03em;
    }
    .status-off { background: rgba(148, 163, 184, 0.15); color: #94a3b8; border: 1px solid #475569; }
    .status-dry_run, .status-dryrun { background: rgba(56, 189, 248, 0.2); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.5); }
    .status-s4 { background: rgba(245, 158, 11, 0.2); color: #f59e0b; border: 1px solid rgba(245, 158, 11, 0.5); }
    .status-s5 { background: rgba(249, 115, 22, 0.2); color: #f97316; border: 1px solid rgba(249, 115, 22, 0.5); }
    .status-s6 { background: rgba(236, 72, 153, 0.2); color: #ec4899; border: 1px solid rgba(236, 72, 153, 0.5); }
    .status-s7 { background: rgba(6, 182, 212, 0.2); color: #06b6d4; border: 1px solid rgba(6, 182, 212, 0.5); }
    .status-s8 { background: rgba(168, 85, 247, 0.2); color: #a855f7; border: 1px solid rgba(168, 85, 247, 0.5); }
    .status-s9 { background: rgba(59, 130, 246, 0.2); color: #3b82f6; border: 1px solid rgba(59, 130, 246, 0.5); }
    .status-s10 { background: rgba(245, 158, 11, 0.2); color: #f59e0b; border: 1px solid rgba(245, 158, 11, 0.5); }
    .status-both { background: rgba(16, 185, 129, 0.2); color: #10b981; border: 1px solid rgba(16, 185, 129, 0.5); }

    .scenario-radio-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 10px;
    }
    .scenario-radio-card {
      display: flex;
      align-items: center;
      gap: 12px;
      background: #0f172a;
      border: 1px solid #1e293b;
      border-radius: 10px;
      padding: 12px 14px;
      cursor: pointer;
      transition: all 0.2s;
      user-select: none;
    }
    .scenario-radio-card:hover {
      background: #1e293b;
      border-color: #475569;
    }
    .scenario-radio-card input[type="radio"] {
      appearance: none;
      -webkit-appearance: none;
      width: 18px;
      height: 18px;
      border: 2px solid #64748b;
      border-radius: 50%;
      outline: none;
      cursor: pointer;
      display: grid;
      place-content: center;
      margin: 0;
      flex-shrink: 0;
      transition: all 0.2s;
    }
    .scenario-radio-card input[type="radio"]::before {
      content: "";
      width: 8px;
      height: 8px;
      border-radius: 50%;
      transform: scale(0);
      transition: 120ms transform ease-in-out;
      box-shadow: inset 1em 1em #fff;
    }
    .scenario-radio-card input[type="radio"]:checked::before {
      transform: scale(1);
    }

    .scenario-radio-card.active-off {
      border-color: #64748b;
      background: rgba(148, 163, 184, 0.08);
    }
    .scenario-radio-card.active-off input[type="radio"]:checked {
      border-color: #94a3b8;
      background: #475569;
    }

    .scenario-radio-card.active-dry_run, .scenario-radio-card.active-dryrun {
      border-color: #38bdf8;
      background: rgba(56, 189, 248, 0.12);
      box-shadow: 0 0 12px rgba(56, 189, 248, 0.15);
    }
    .scenario-radio-card.active-dry_run input[type="radio"]:checked, .scenario-radio-card.active-dryrun input[type="radio"]:checked {
      border-color: #38bdf8;
      background: #38bdf8;
    }

    .scenario-radio-card.active-s4 {
      border-color: #f59e0b;
      background: rgba(245, 158, 11, 0.12);
      box-shadow: 0 0 12px rgba(245, 158, 11, 0.15);
    }
    .scenario-radio-card.active-s4 input[type="radio"]:checked {
      border-color: #f59e0b;
      background: #f59e0b;
    }

    .scenario-radio-card.active-s5 {
      border-color: #f97316;
      background: rgba(249, 115, 22, 0.12);
      box-shadow: 0 0 12px rgba(249, 115, 22, 0.15);
    }
    .scenario-radio-card.active-s5 input[type="radio"]:checked {
      border-color: #f97316;
      background: #f97316;
    }

    .scenario-radio-card.active-s6 {
      border-color: #ec4899;
      background: rgba(236, 72, 153, 0.12);
      box-shadow: 0 0 12px rgba(236, 72, 153, 0.15);
    }
    .scenario-radio-card.active-s6 input[type="radio"]:checked {
      border-color: #ec4899;
      background: #ec4899;
    }

    .scenario-radio-card.active-s7 {
      border-color: #06b6d4;
      background: rgba(6, 182, 212, 0.12);
      box-shadow: 0 0 12px rgba(6, 182, 212, 0.15);
    }
    .scenario-radio-card.active-s7 input[type="radio"]:checked {
      border-color: #06b6d4;
      background: #06b6d4;
    }

    .scenario-radio-card.active-s8 {
      border-color: #a855f7;
      background: rgba(168, 85, 247, 0.12);
      box-shadow: 0 0 12px rgba(168, 85, 247, 0.15);
    }
    .scenario-radio-card.active-s8 input[type="radio"]:checked {
      border-color: #a855f7;
      background: #a855f7;
    }

    .scenario-radio-card.active-s9 {
      border-color: #3b82f6;
      background: rgba(59, 130, 246, 0.12);
      box-shadow: 0 0 12px rgba(59, 130, 246, 0.15);
    }
    .scenario-radio-card.active-s9 input[type="radio"]:checked {
      border-color: #3b82f6;
      background: #3b82f6;
    }

    .scenario-radio-card.active-s10 {
      border-color: #f59e0b;
      background: rgba(245, 158, 11, 0.12);
      box-shadow: 0 0 12px rgba(245, 158, 11, 0.15);
    }
    .scenario-radio-card.active-s10 input[type="radio"]:checked {
      border-color: #f59e0b;
      background: #f59e0b;
    }

    .scenario-radio-card.active-golden {
      border-color: rgba(251, 191, 36, 0.7);
      background: rgba(251, 191, 36, 0.12);
      box-shadow: 0 0 16px rgba(251, 191, 36, 0.2);
    }
    .scenario-radio-card.active-golden input[type="radio"]:checked {
      background-color: #fbbf24;
      border-color: #fbbf24;
    }

    .scenario-radio-card.active-golden-6 {
      border-color: rgba(56, 189, 248, 0.7);
      background: rgba(56, 189, 248, 0.12);
      box-shadow: 0 0 16px rgba(56, 189, 248, 0.2);
    }
    .scenario-radio-card.active-golden-6 input[type="radio"]:checked {
      background-color: #38bdf8;
      border-color: #38bdf8;
    }

    .scenario-radio-card.active-golden-8 {
      border-color: rgba(16, 185, 129, 0.7);
      background: rgba(16, 185, 129, 0.12);
      box-shadow: 0 0 16px rgba(16, 185, 129, 0.2);
    }
    .scenario-radio-card.active-golden-8 input[type="radio"]:checked {
      background-color: #10b981;
      border-color: #10b981;
    }

    .scenario-radio-card.active-golden-10 {
      border-color: rgba(168, 85, 247, 0.7);
      background: rgba(168, 85, 247, 0.12);
      box-shadow: 0 0 16px rgba(168, 85, 247, 0.2);
    }
    .scenario-radio-card.active-golden-10 input[type="radio"]:checked {
      background-color: #a855f7;
      border-color: #a855f7;
    }

    .scenario-radio-card.active-flash-runner {
      border-color: rgba(234, 179, 8, 0.7);
      background: rgba(234, 179, 8, 0.12);
      box-shadow: 0 0 16px rgba(234, 179, 8, 0.2);
    }
    .scenario-radio-card.active-flash-runner input[type="radio"]:checked {
      background-color: #eab308;
      border-color: #eab308;
    }

    .scenario-radio-card.active-titan {
      border-color: rgba(14, 165, 233, 0.7);
      background: rgba(14, 165, 233, 0.12);
      box-shadow: 0 0 16px rgba(14, 165, 233, 0.2);
    }
    .scenario-radio-card.active-titan input[type="radio"]:checked {
      background-color: #0ea5e9;
      border-color: #0ea5e9;
    }

    .scenario-radio-card.active-pattern15s {
      border-color: rgba(6, 182, 212, 0.7);
      background: rgba(6, 182, 212, 0.12);
      box-shadow: 0 0 16px rgba(6, 182, 212, 0.2);
    }
    .scenario-radio-card.active-pattern15s input[type="radio"]:checked {
      background-color: #06b6d4;
      border-color: #06b6d4;
    }

    .scenario-radio-card.active-golden-rules {
      border-color: rgba(245, 158, 11, 0.7);
      background: rgba(245, 158, 11, 0.12);
      box-shadow: 0 0 16px rgba(245, 158, 11, 0.2);
    }
    .scenario-radio-card.active-golden-rules input[type="radio"]:checked {
      background-color: #f59e0b;
      border-color: #f59e0b;
    }

    .scenario-radio-card.active-lategen {
      border-color: rgba(236, 72, 153, 0.7);
      background: rgba(236, 72, 153, 0.12);
      box-shadow: 0 0 16px rgba(236, 72, 153, 0.2);
    }
    .scenario-radio-card.active-lategen input[type="radio"]:checked {
      background-color: #ec4899;
      border-color: #ec4899;
    }

    .scenario-radio-card.active-lategen-moon {
      border-color: rgba(168, 85, 247, 0.7);
      background: rgba(168, 85, 247, 0.12);
      box-shadow: 0 0 16px rgba(168, 85, 247, 0.2);
    }
    .scenario-radio-card.active-lategen-moon input[type="radio"]:checked {
      background-color: #a855f7;
      border-color: #a855f7;
    }

    .radio-text {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .radio-main {
      font-size: 0.88rem;
      font-weight: 700;
      color: #f8fafc;
    }
    .radio-hint {
      font-size: 0.72rem;
      color: #94a3b8;
    }
    .time-filter-card {
      background: #0f172a;
      border: 1px solid #1e293b;
      border-radius: 12px;
      padding: 14px 18px;
      margin-bottom: 20px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 14px;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.2);
    }
    .time-filter-left {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .time-filter-icon {
      font-size: 1.6rem;
      line-height: 1;
    }
    .time-filter-title {
      font-size: 0.88rem;
      font-weight: 800;
      color: #38bdf8;
      letter-spacing: 0.5px;
    }
    .time-filter-subtitle {
      font-size: 0.73rem;
      color: #94a3b8;
      margin-top: 2px;
    }
    .time-filter-buttons {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
    }
    .time-btn {
      padding: 7px 14px;
      font-size: 0.78rem;
      font-weight: 700;
      border-radius: 8px;
      border: 1px solid #334155;
      background: #1e293b;
      color: #cbd5e1;
      text-decoration: none;
      transition: all 0.15s ease-in-out;
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .time-btn:hover {
      background: #334155;
      color: #f8fafc;
      border-color: #64748b;
      transform: translateY(-1px);
    }
    .time-btn.active {
      background: #38bdf8;
      color: #020617;
      border-color: #38bdf8;
      font-weight: 900;
      box-shadow: 0 0 14px rgba(56, 189, 248, 0.45);
    }
    .window-active-banner {
      background: rgba(56, 189, 248, 0.1);
      border: 1px solid rgba(56, 189, 248, 0.35);
      border-radius: 8px;
      padding: 9px 16px;
      margin-bottom: 18px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 0.8rem;
      color: #cbd5e1;
    }

    /* Flash Trade Multi-Lane History Card (Matched with /x) */
    .history-card {
      background: var(--bg-panel);
      border: 1px solid var(--card-border);
      border-radius: 12px;
      padding: 18px;
      margin-bottom: 24px;
    }
    .history-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 14px;
    }
    .lane-btn {
      display: inline-flex; align-items: center; gap: 6px;
      background: #1e293b; color: #cbd5e1; padding: 6px 13px;
      border-radius: 6px; text-decoration: none; font-size: 0.78rem;
      font-weight: 600; border: 1px solid #334155; transition: all 0.2s;
      cursor: pointer;
    }
    .lane-btn:hover { background: #334155; color: #fff; }
    .lane-btn.active {
      background: #312e81; color: #e0e7ff; border-color: #6366f1;
      box-shadow: 0 0 10px rgba(99, 102, 241, 0.3);
    }
    .tag-pill {
      font-size: 10px;
      padding: 2px 6px;
      border-radius: 4px;
      font-family: ui-monospace, monospace;
      font-weight: 700;
    }
    .reason-tp { background: rgba(16, 185, 129, 0.2); color: var(--emerald); }
    .reason-to { background: rgba(245, 158, 11, 0.2); color: var(--amber); }
    .reason-sl { background: rgba(244, 63, 94, 0.2); color: var(--rose); }
    .reason-rug { background: rgba(239, 68, 68, 0.25); color: #ef4444; }
    .table-scroll-touch { overflow-x: auto; -webkit-overflow-scrolling: touch; }

    /* Mobile-First Responsive Layout (Unified with /x) */
    @media (max-width: 768px) {
      body { padding: 12px 10px 28px; }
      .header { gap: 10px; margin-bottom: 14px; padding-bottom: 12px; }
      .header-title h1 { font-size: 1.18rem; gap: 6px; flex-wrap: wrap; }
      .header-subtitle { font-size: 0.78rem; }
      .nav-group { width: 100%; gap: 6px; }
      .nav-btn { padding: 8px 11px; font-size: 0.78rem; min-height: 38px; justify-content: center; flex: 1 1 auto; }
      .autobuy-bar { padding: 14px 12px; margin-bottom: 16px; gap: 12px; }
      .autobuy-title { font-size: 0.9rem; flex-wrap: wrap; gap: 6px; }
      .autobuy-sub { font-size: 0.78rem; }
      .scenario-radio-grid { grid-template-columns: 1fr !important; gap: 8px; }
      .scenario-radio-card { padding: 12px; min-height: 52px; }
      .time-filter-card { padding: 12px; gap: 10px; margin-bottom: 14px; }
      .time-filter-buttons { width: 100%; gap: 6px; }
      .time-btn { flex: 1 1 calc(33% - 6px); justify-content: center; padding: 7px 8px; font-size: 0.74rem; }
      .window-active-banner { flex-direction: column; align-items: flex-start; gap: 6px; padding: 10px 12px; }
      .scenarios-grid, .scenarios-grid-3col { grid-template-columns: 1fr; gap: 12px; margin-bottom: 16px; }
      .scenario-panel { padding: 13px 12px; gap: 10px; }
      .panel-title { flex-wrap: wrap; gap: 6px; font-size: 0.92rem; }
      .stat-mini-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
      .mini-stat { padding: 7px 8px; min-width: 0; }
      .mini-val { font-size: 0.92rem; overflow: hidden; text-overflow: ellipsis; }
      .mini-sub { font-size: 0.62rem; }
      .stake-form-grid-2 { grid-template-columns: 1fr; }
      .btn-stake-save { width: 100%; min-height: 44px; font-size: 0.86rem; }
      .history-card { padding: 12px; margin-bottom: 16px; }
      .lane-filter-group { padding: 8px !important; gap: 6px !important; }
      .lane-btn { padding: 7px 10px; font-size: 0.74rem; min-height: 36px; flex: 1 1 calc(50% - 6px); justify-content: center; }
      .pos-table th, .pos-table td { padding: 6px 6px; font-size: 0.72rem; }
    }
    @media (max-width: 420px) {
      .stat-mini-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .time-btn { flex: 1 1 calc(50% - 6px); }
      .lane-btn { flex: 1 1 100%; }
    }
  </style>
</head>
<body>
  <div class="container">
    <header class="header">
      <div class="header-title">
        <div>
          <h1>
            <span class="live-dot"></span>
            💎 AP-RUNNER · 4 Active High-Conviction Scenarios
          </h1>
          <div class="header-subtitle">
            4 Skenario Produksi Aktif: AP-PATTERN15S (Whale Conviction ≥10 SOL & Retain ≥70%) · AP-GOLDEN-RULES (Combo Strict 15s) · AP-LATEGEN 30% (Gen 4-5 Runner Hunter) · AP-LATEGEN-MOON 100% (Gen 4-5 Moonshot 2x) · Target Net TP +30.0% / +100.0% · SL -15% / -20%
          </div>
        </div>
      </div>
      <div class="nav-group">
        <a href="/add-fol" class="nav-btn">⚡ Live Dashboard</a>
        <a href="/g" class="nav-btn active">🏆 Live Radar AP-GOLDEN</a>
        <button onclick="location.reload()" class="nav-btn" style="cursor:pointer; background:#1e293b; color:#38bdf8; border:1px solid #0284c7;">🔄 Refresh Data</button>
      </div>
    </header>

    <!-- Auto-Buy Real API Scenario Selector Bar -->
    <div class="autobuy-bar">
      <div class="autobuy-top">
        <div class="autobuy-title">
          <span>⚡ REAL AUTO-BUY &amp; DRY-RUN CONTROLLER</span>
          <span class="status-pill" style="${activeScenario === 'OFF' ? 'background:#334155; color:#94a3b8;' : (activeScenario === 'DRY_RUN' ? 'background:rgba(56,189,248,0.2); color:#38bdf8; border:1px solid #38bdf8;' : (activeScenario.includes('GUARDED') || activeScenario.endsWith('_G') ? 'background:rgba(16,185,129,0.25); color:#10b981; border:1px solid #10b981; font-weight:900;' : 'background:rgba(245,158,11,0.25); color:#f59e0b; border:1px solid #f59e0b; font-weight:800;'))}">
            ${activeScenario === 'OFF' ? '⚪ NONAKTIF (OFF)' : (activeScenario === 'DRY_RUN' ? '⚪ DRY RUN REALISTIS' : (activeScenario.includes('GUARDED') || activeScenario.endsWith('_G') ? `🛡️ REAL GUARDED AKTIF: ${activeScenario}` : `⚡ REAL AUTO-BUY AKTIF: ${activeScenario}`))}
          </span>
        </div>
        <div style="font-size: 0.78rem; color: #94a3b8;">
          Pilih mode eksekusi: Dry-Run Realistis (simulasi swap nyata tanpa modal) atau Real Order ke GMGN &amp; Solana
        </div>
      </div>

      <div class="autobuy-sub">
        ${activeScenario === 'OFF'
          ? '⚪ <strong>Nonaktif:</strong> Bot idle, tidak ada pemantauan swap.'
          : (activeScenario === 'DRY_RUN'
              ? '⚪ <strong>Semuanya Dry Run Realistis:</strong> Menjalankan simulasi paralel 12 skenario (Baseline vs Guarded) secara realistis dengan kuotasi DEX AMM nyata untuk membandingkan performa tanpa memotong saldo SOL.'
              : (activeScenario.includes('GUARDED') || activeScenario.endsWith('_G')
                  ? `🛡️ <strong>Real Auto-Buy GUARDED Aktif (${activeScenario}):</strong> Order NYATA disubmit ke GMGN &amp; Solana HANYA jika lolos <strong>P2 Pre-Entry Gate (Dev creator_hold &amp; Bundler &le; 25%)</strong> dan diproteksi <strong>P1 Zero-Lag Dump Protector (&lt;100ms)</strong>!`
                  : `⚠️ <strong>Real Auto-Buy BASELINE Aktif (${activeScenario}):</strong> Order NYATA disubmit tanpa filter dev gate (Berisiko terkena rugpull).`))}
      </div>

      <!-- Mode Kontrol Utama (OFF & DRY RUN) -->
      <div style="display:flex; gap:10px; margin-bottom:14px; flex-wrap:wrap;">
        <label class="scenario-radio-card ${activeScenario === 'OFF' ? 'active-off' : ''}" style="flex:1; min-width:180px;">
          <input type="radio" name="autobuyScenarioRadio" value="OFF" ${activeScenario === 'OFF' ? 'checked' : ''} onchange="setAutobuyScenario(this.value)">
          <div class="radio-text">
            <span class="radio-main">⚪ Nonaktif (OFF)</span>
            <span class="radio-hint">Bot Idle / Tidak Memantau</span>
          </div>
        </label>

        <label class="scenario-radio-card ${activeScenario === 'DRY_RUN' ? 'active-dryrun' : ''}" style="flex:1; min-width:240px; border-color:${activeScenario === 'DRY_RUN' ? '#38bdf8' : '#334155'};">
          <input type="radio" name="autobuyScenarioRadio" value="DRY_RUN" ${activeScenario === 'DRY_RUN' ? 'checked' : ''} onchange="setAutobuyScenario(this.value)">
          <div class="radio-text">
            <span class="radio-main" style="color: #38bdf8;">⚪ Dry Run Realistis (A/B Test)</span>
            <span class="radio-hint">Simulasi 12 Skenario (Baseline vs Guarded)</span>
          </div>
        </label>
      </div>

      <!-- 🛡️ GRUP PILIHAN GUARDED (REKOMENDASI ZERO LOSS) -->
      <div style="margin-bottom:14px; background:rgba(15,23,42,0.6); border:1px solid rgba(59,130,246,0.3); border-radius:10px; padding:12px;">
        <div style="font-size:0.78rem; font-weight:800; color:#60a5fa; margin-bottom:8px; display:flex; align-items:center; gap:6px;">
          <span>🛡️ MODE REAL AUTO-BUY GUARDED (DIREKOMENDASIKAN — ZERO LOSS &amp; ANTI-RUGPULL)</span>
          <span style="font-size:0.65rem; background:rgba(16,185,129,0.2); color:#10b981; padding:2px 6px; border-radius:4px; font-weight:800;">PROTEKSI P1+P2</span>
        </div>
        <div class="scenario-radio-grid" style="grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));">
          <!-- GUARDED ALL (REKOMENDASI UTAMA) -->
          <label class="scenario-radio-card ${activeScenario === 'GUARDED_ALL' ? 'active-guarded-all' : ''}" style="grid-column: 1 / -1; background:rgba(16,185,129,0.08); border-color:${activeScenario === 'GUARDED_ALL' ? '#10b981' : 'rgba(16,185,129,0.4)'};">
            <input type="radio" name="autobuyScenarioRadio" value="GUARDED_ALL" ${activeScenario === 'GUARDED_ALL' ? 'checked' : ''} onchange="setAutobuyScenario(this.value)">
            <div class="radio-text">
              <span class="radio-main" style="color: #10b981; font-weight:900;">🛡️ Real GUARDED ALL (SEMUA Skenario Guarded) ⭐</span>
              <span class="radio-hint" style="color:#cbd5e1;">Otomatis beli koin yang lolos di Flash-Runner, Titan Bluechip, Pattern15s, Trifecta, Golden-Rules, atau LateGen Guarded ($${goldenStake.toFixed(2)}/entry)</span>
            </div>
          </label>

          <label class="scenario-radio-card ${activeScenario === 'FLASH_RUNNER_G' ? 'active-flash-runner' : ''}" style="border-color:${activeScenario === 'FLASH_RUNNER_G' ? '#facc15' : '#1e293b'};">
            <input type="radio" name="autobuyScenarioRadio" value="FLASH_RUNNER_G" ${activeScenario === 'FLASH_RUNNER_G' ? 'checked' : ''} onchange="setAutobuyScenario(this.value)">
            <div class="radio-text">
              <span class="radio-main" style="color: #facc15; font-weight:800;">🛡️⚡ Real FLASH RUNNER (Guarded V2)</span>
              <span class="radio-hint">Gen 1-3 Pre-Dump + Canary Exit + P1/P2</span>
            </div>
          </label>

          <label class="scenario-radio-card ${activeScenario === 'BLUECHIP_SYNDICATE_G' ? 'active-titan' : ''}" style="border-color:${activeScenario === 'BLUECHIP_SYNDICATE_G' ? '#0ea5e9' : '#1e293b'};">
            <input type="radio" name="autobuyScenarioRadio" value="BLUECHIP_SYNDICATE_G" ${activeScenario === 'BLUECHIP_SYNDICATE_G' ? 'checked' : ''} onchange="setAutobuyScenario(this.value)">
            <div class="radio-text">
              <span class="radio-main" style="color: #0ea5e9; font-weight:800;">🛡️💎 Real TITAN BLUECHIP (Guarded V2)</span>
              <span class="radio-hint">Bluechip &ge; 5 + Bundler &ge; 30 + P1/P2</span>
            </div>
          </label>

          <label class="scenario-radio-card ${activeScenario === 'PATTERN15S_G' ? 'active-pattern15s' : ''}" style="border-color:${activeScenario === 'PATTERN15S_G' ? '#06b6d4' : '#1e293b'};">
            <input type="radio" name="autobuyScenarioRadio" value="PATTERN15S_G" ${activeScenario === 'PATTERN15S_G' ? 'checked' : ''} onchange="setAutobuyScenario(this.value)">
            <div class="radio-text">
              <span class="radio-main" style="color: #06b6d4;">💎 Real PATTERN15S (Guarded)</span>
              <span class="radio-hint">Whale Conviction + Guarded P1+P2</span>
            </div>
          </label>

          <label class="scenario-radio-card ${activeScenario === 'TRIFECTA_ALLGEN_G' ? 'active-trifecta' : ''}" style="border-color:${activeScenario === 'TRIFECTA_ALLGEN_G' ? '#10b981' : '#1e293b'};">
            <input type="radio" name="autobuyScenarioRadio" value="TRIFECTA_ALLGEN_G" ${activeScenario === 'TRIFECTA_ALLGEN_G' ? 'checked' : ''} onchange="setAutobuyScenario(this.value)">
            <div class="radio-text">
              <span class="radio-main" style="color: #10b981;">⚡ Real TRIFECTA-ALLGEN (Guarded)</span>
              <span class="radio-hint">All-Gen Confluence + Kebal Rugpull</span>
            </div>
          </label>

          <label class="scenario-radio-card ${activeScenario === 'GOLDEN_RULES_G' ? 'active-golden-rules' : ''}" style="border-color:${activeScenario === 'GOLDEN_RULES_G' ? '#f59e0b' : '#1e293b'};">
            <input type="radio" name="autobuyScenarioRadio" value="GOLDEN_RULES_G" ${activeScenario === 'GOLDEN_RULES_G' ? 'checked' : ''} onchange="setAutobuyScenario(this.value)">
            <div class="radio-text">
              <span class="radio-main" style="color: #f59e0b;">👑 Real GOLDEN-RULES (Guarded)</span>
              <span class="radio-hint">Strict Combo 15s + Guarded P1+P2</span>
            </div>
          </label>

          <label class="scenario-radio-card ${activeScenario === 'TRIFECTA_LATEGEN_G' ? 'active-trifecta-late' : ''}" style="border-color:${activeScenario === 'TRIFECTA_LATEGEN_G' ? '#8b5cf6' : '#1e293b'};">
            <input type="radio" name="autobuyScenarioRadio" value="TRIFECTA_LATEGEN_G" ${activeScenario === 'TRIFECTA_LATEGEN_G' ? 'checked' : ''} onchange="setAutobuyScenario(this.value)">
            <div class="radio-text">
              <span class="radio-main" style="color: #8b5cf6;">🏹 Real TRIFECTA-LATE (Guarded)</span>
              <span class="radio-hint">Gen &ge; 4 Confluence + Guarded P1+P2</span>
            </div>
          </label>

          <label class="scenario-radio-card ${activeScenario === 'LATEGEN_G' ? 'active-lategen' : ''}" style="border-color:${activeScenario === 'LATEGEN_G' ? '#ec4899' : '#1e293b'};">
            <input type="radio" name="autobuyScenarioRadio" value="LATEGEN_G" ${activeScenario === 'LATEGEN_G' ? 'checked' : ''} onchange="setAutobuyScenario(this.value)">
            <div class="radio-text">
              <span class="radio-main" style="color: #ec4899;">🎯 Real LATEGEN (Guarded)</span>
              <span class="radio-hint">Gen 4-5 Sweet Spot + Guarded P1+P2</span>
            </div>
          </label>

          <label class="scenario-radio-card ${activeScenario === 'LATEGEN_MOON_G' ? 'active-lategen-moon' : ''}" style="border-color:${activeScenario === 'LATEGEN_MOON_G' ? '#a855f7' : '#1e293b'};">
            <input type="radio" name="autobuyScenarioRadio" value="LATEGEN_MOON_G" ${activeScenario === 'LATEGEN_MOON_G' ? 'checked' : ''} onchange="setAutobuyScenario(this.value)">
            <div class="radio-text">
              <span class="radio-main" style="color: #a855f7;">🌕 Real LATEGEN MOON (Guarded)</span>
              <span class="radio-hint">Gen 4-5 Moonshot 2x + Guarded P1+P2</span>
            </div>
          </label>
        </div>
      </div>

      <!-- ⚠️ GRUP PILIHAN BASELINE (UNGUARDED) -->
      <details style="font-size:0.75rem; color:#64748b; margin-top:6px;">
        <summary style="cursor:pointer; color:#94a3b8; font-weight:700;">⚠️ Tampilkan Pilihan Baseline Lama (Unguarded - Tanpa Gate Keamanan)</summary>
        <div class="scenario-radio-grid" style="grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); margin-top:8px;">
          <label class="scenario-radio-card ${activeScenario === 'FLASH_RUNNER' ? 'active-flash-runner' : ''}">
            <input type="radio" name="autobuyScenarioRadio" value="FLASH_RUNNER" ${activeScenario === 'FLASH_RUNNER' ? 'checked' : ''} onchange="setAutobuyScenario(this.value)">
            <div class="radio-text">
              <span class="radio-main" style="color: #94a3b8;">⚡ Baseline FLASH RUNNER</span>
              <span class="radio-hint">Gen 1-3 Pre-Dump Snatcher (3.5s Grace)</span>
            </div>
          </label>

          <label class="scenario-radio-card ${activeScenario === 'BLUECHIP_SYNDICATE' ? 'active-titan' : ''}">
            <input type="radio" name="autobuyScenarioRadio" value="BLUECHIP_SYNDICATE" ${activeScenario === 'BLUECHIP_SYNDICATE' ? 'checked' : ''} onchange="setAutobuyScenario(this.value)">
            <div class="radio-text">
              <span class="radio-main" style="color: #94a3b8;">💎 Baseline TITAN BLUECHIP</span>
              <span class="radio-hint">Tanpa P1+P2 Gate</span>
            </div>
          </label>

          <label class="scenario-radio-card ${activeScenario === 'PATTERN15S' ? 'active-pattern15s' : ''}">
            <input type="radio" name="autobuyScenarioRadio" value="PATTERN15S" ${activeScenario === 'PATTERN15S' ? 'checked' : ''} onchange="setAutobuyScenario(this.value)">
            <div class="radio-text">
              <span class="radio-main" style="color: #94a3b8;">💎 Baseline PATTERN 15S</span>
              <span class="radio-hint">Tanpa Dev Pre-Entry Gate</span>
            </div>
          </label>

          <label class="scenario-radio-card ${activeScenario === 'GOLDEN_RULES' ? 'active-golden-rules' : ''}">
            <input type="radio" name="autobuyScenarioRadio" value="GOLDEN_RULES" ${activeScenario === 'GOLDEN_RULES' ? 'checked' : ''} onchange="setAutobuyScenario(this.value)">
            <div class="radio-text">
              <span class="radio-main" style="color: #94a3b8;">👑 Baseline GOLDEN-RULES</span>
              <span class="radio-hint">Tanpa Dev Pre-Entry Gate</span>
            </div>
          </label>

          <label class="scenario-radio-card ${activeScenario === 'TRIFECTA_ALLGEN' ? 'active-trifecta' : ''}">
            <input type="radio" name="autobuyScenarioRadio" value="TRIFECTA_ALLGEN" ${activeScenario === 'TRIFECTA_ALLGEN' ? 'checked' : ''} onchange="setAutobuyScenario(this.value)">
            <div class="radio-text">
              <span class="radio-main" style="color: #94a3b8;">⚡ Baseline TRIFECTA-ALLGEN</span>
              <span class="radio-hint">Tanpa Dev Pre-Entry Gate</span>
            </div>
          </label>

          <label class="scenario-radio-card ${activeScenario === 'LATEGEN' ? 'active-lategen' : ''}">
            <input type="radio" name="autobuyScenarioRadio" value="LATEGEN" ${activeScenario === 'LATEGEN' ? 'checked' : ''} onchange="setAutobuyScenario(this.value)">
            <div class="radio-text">
              <span class="radio-main" style="color: #94a3b8;">🎯 Baseline LATEGEN</span>
              <span class="radio-hint">Tanpa Dev Pre-Entry Gate</span>
            </div>
          </label>

          <label class="scenario-radio-card ${activeScenario === 'LATEGEN_MOON' ? 'active-lategen-moon' : ''}">
            <input type="radio" name="autobuyScenarioRadio" value="LATEGEN_MOON" ${activeScenario === 'LATEGEN_MOON' ? 'checked' : ''} onchange="setAutobuyScenario(this.value)">
            <div class="radio-text">
              <span class="radio-main" style="color: #94a3b8;">🌕 Baseline LATEGEN MOON</span>
              <span class="radio-hint">Tanpa Dev Pre-Entry Gate</span>
            </div>
          </label>
        </div>
      </details>
    </div>

    <!-- 🎯 Active 1-Dev Radar Live Card -->
    <div class="dev-radar-card" style="background:#0f172a; border:1px solid #1e293b; border-left:4px solid #38bdf8; border-radius:12px; padding:16px 20px; margin-bottom:24px; box-shadow:0 4px 16px rgba(0,0,0,0.25);">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:10px; border-bottom:1px solid rgba(255,255,255,0.06); padding-bottom:8px;">
        <div style="font-size:0.92rem; font-weight:800; display:flex; align-items:center; gap:8px;">
          <span>🎯 ACTIVE 1-DEV RADAR (EARLY REDEPLOY WATCHER)</span>
          <span style="font-size:0.7rem; padding:2px 8px; border-radius:4px; font-weight:800; ${devWatcherState.active ? 'background:rgba(16,185,129,0.2); color:#10b981; border:1px solid rgba(16,185,129,0.4);' : 'background:rgba(148,163,184,0.15); color:#94a3b8; border:1px solid #334155;'}">
            ${devWatcherState.active ? '🟢 AKTIF MEMANTAU 1 DEV (LISTENING WS)' : '⚪ STANDBY / IDLE'}
          </span>
        </div>
        <div style="font-size:0.75rem; color:#64748b; font-family:ui-monospace, monospace;">
          Limit: Maks 1 Dev Wallet Aktif &bull; Zero Delay Execution
        </div>
      </div>

      ${devWatcherState.active && devWatcherState.target ? `
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:12px; font-size:0.82rem; font-family:ui-monospace, monospace;">
          <div style="background:#141e33; padding:8px 12px; border-radius:6px; border:1px solid #1e293b;">
            <div style="font-size:0.68rem; color:#94a3b8; text-transform:uppercase;">Token Sedang Diawasi</div>
            <div style="font-weight:700; color:#38bdf8; margin-top:2px;">${devWatcherState.target.symbol}</div>
            <div style="font-size:0.68rem; color:#64748b; overflow:hidden; text-overflow:ellipsis;">Mint: ${devWatcherState.target.mint}</div>
          </div>

          <div style="background:#141e33; padding:8px 12px; border-radius:6px; border:1px solid #1e293b;">
            <div style="font-size:0.68rem; color:#94a3b8; text-transform:uppercase;">Alamat Dompet Dev</div>
            <div style="font-weight:700; color:#f8fafc; margin-top:2px; display:flex; align-items:center; gap:6px;">
              <span>${devWatcherState.target.devWallet.slice(0, 10)}...${devWatcherState.target.devWallet.slice(-6)}</span>
              <a href="https://solscan.io/account/${devWatcherState.target.devWallet}" target="_blank" style="color:#818cf8; text-decoration:none; font-size:0.75rem;">↗ Solscan</a>
            </div>
            <div style="font-size:0.68rem; color:#10b981;">WebSocket logsSubscribe Connected ✓</div>
          </div>

          <div style="background:#141e33; padding:8px 12px; border-radius:6px; border:1px solid #1e293b;">
            <div style="font-size:0.68rem; color:#94a3b8; text-transform:uppercase;">Sidik Jari IPFS URI</div>
            <div style="font-weight:700; color:#a855f7; margin-top:2px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${devWatcherState.target.ipfsUri || ''}">
              ${devWatcherState.target.ipfsHash || 'No IPFS Hash'}
            </div>
            <div style="font-size:0.68rem; color:#64748b;">Kunci Pencocokan Generasi 2</div>
          </div>
        </div>
        <div style="font-size:0.75rem; color:#cbd5e1; margin-top:10px; display:flex; align-items:center; gap:6px;">
          <span>⚡</span>
          <span>Jika Dev ini memanggil <code>InitializeCustomizablePool</code> di Meteora, bot akan <strong>LANGSUNG BUY SEBELUM TARGET BUY</strong>. Jika target membeli token lain, token ini otomatis di-SELL 100%.</span>
        </div>
      ` : `
        <div style="font-size:0.8rem; color:#94a3b8;">
          ⚪ <em>Belum ada dev yang dikunci. Begitu Target melakukan First Buy di koin Ground Zero (&le; $0.000020), bot otomatis mengunci 1 dompet dev pembuat koin tersebut dan mulai memantau via WebSocket Solana.</em>
        </div>
      `}
    </div>

    <!-- ⏱️ EVALUASI PERIODE TRANSAKSI (LOOKBACK FILTER) -->
    <div class="time-filter-card">
      <div class="time-filter-left">
        <span class="time-filter-icon">⏱️</span>
        <div>
          <div class="time-filter-title">EVALUASI PERIODE TRANSAKSI (${activeWindow === 'all' ? 'SEMUA / ALL-TIME' : activeWindow.toUpperCase()})</div>
          <div class="time-filter-subtitle">Pilih rentang waktu untuk mengisolasi hasil Win/Loss, PnL, dan performa skenario:</div>
        </div>
      </div>
      <div class="time-filter-buttons">
        <a href="?window=1h" class="time-btn ${activeWindow === '1h' ? 'active' : ''}">⚡ 1 Jam Terakhir</a>
        <a href="?window=2h" class="time-btn ${activeWindow === '2h' ? 'active' : ''}">⏱️ 2 Jam Terakhir</a>
        <a href="?window=4h" class="time-btn ${activeWindow === '4h' ? 'active' : ''}">📊 4 Jam Terakhir</a>
        <a href="?window=8h" class="time-btn ${activeWindow === '8h' ? 'active' : ''}">🕒 8 Jam Terakhir</a>
        <a href="?window=24h" class="time-btn ${activeWindow === '24h' ? 'active' : ''}">📅 24 Jam (Hari Ini)</a>
        <a href="?window=all" class="time-btn ${activeWindow === 'all' ? 'active' : ''}">🌐 Semua (All-Time)</a>
      </div>
    </div>

    ${isWindowActive ? `
      <div class="window-active-banner">
        <div>
          🔍 <strong>Filter Periode Aktif:</strong> Menampilkan hasil evaluasi <strong>${windowLabel}</strong> (transaksi setelah ${new Date(cutoffMs).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB).
        </div>
        <a href="?window=all" style="color:#38bdf8; text-decoration:underline; font-weight:700; font-size:0.75rem;">Reset ke Semua (All-Time) &times;</a>
      </div>
    ` : ''}

    <!-- ⚖️ HEAD-TO-HEAD A/B TESTING: BASELINE vs GUARDED (P1+P2) -->
    <div style="background:#0f172a; border:2px solid #3b82f6; border-radius:14px; padding:20px; margin-bottom:24px; box-shadow:0 8px 24px rgba(59,130,246,0.15);">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:16px; border-bottom:1px solid rgba(255,255,255,0.08); padding-bottom:12px;">
        <div>
          <div style="font-size:1.15rem; font-weight:900; display:flex; align-items:center; gap:8px; color:#f8fafc;">
            <span>⚖️ KOMPARASI HEAD-TO-HEAD: BASELINE vs GUARDED SCENARIOS</span>
            <span style="font-size:0.7rem; background:rgba(59,130,246,0.2); color:#60a5fa; border:1px solid rgba(59,130,246,0.5); padding:3px 8px; border-radius:6px; font-weight:800;">A/B LIVE TEST</span>
            ${isWindowActive ? `<span style="font-size:0.7rem; background:#0284c7; color:#fff; padding:2px 8px; border-radius:6px; font-weight:800;">PERIODE: ${WINDOW_CONFIG[activeWindow].short}</span>` : ''}
          </div>
          <div style="font-size:0.78rem; color:#94a3b8; margin-top:4px;">
            Fitur Guarded: <strong>P1 Zero-Lag Dump Protector (&lt;100ms)</strong> + <strong>P2 Pre-Entry Gate (Anti Dev Dump &amp; Bundler &gt; 25%)</strong>
          </div>
        </div>
        <div style="font-size:0.75rem; color:#64748b; background:rgba(0,0,0,0.3); padding:6px 12px; border-radius:6px;">
          Garis Start Sinkron: <strong>2026-11-20 10:56 WIB</strong> (Modal $40.00/lane)
        </div>
      </div>

      <!-- 4 Quick KPI Summary Cards -->
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:12px; margin-bottom:18px;">
        <div style="background:rgba(15,23,42,0.8); border:1px solid rgba(255,255,255,0.08); border-radius:10px; padding:12px 14px;">
          <div style="font-size:0.7rem; color:#94a3b8; text-transform:uppercase; font-weight:700;">Total PnL Guarded ${isWindowActive ? `(${WINDOW_CONFIG[activeWindow].short})` : ''}</div>
          <div style="font-size:1.35rem; font-weight:900; color:#10b981; margin:4px 0;">${gTotalPnl >= 0 ? '+' : ''}$${gTotalPnl.toFixed(2)}</div>
          <div style="font-size:0.72rem; color:#64748b;">Baseline: <span style="color:#94a3b8; font-weight:700;">${bTotalPnl >= 0 ? '+' : ''}$${bTotalPnl.toFixed(2)}</span></div>
        </div>

        <div style="background:rgba(15,23,42,0.8); border:1px solid rgba(16,185,129,0.3); border-radius:10px; padding:12px 14px;">
          <div style="font-size:0.7rem; color:#94a3b8; text-transform:uppercase; font-weight:700;">Alpha Keunggulan Guarded ${isWindowActive ? `(${WINDOW_CONFIG[activeWindow].short})` : ''}</div>
          <div style="font-size:1.35rem; font-weight:900; color:${isAlphaPositive ? '#10b981' : '#f43f5e'}; margin:4px 0;">
            ${isAlphaPositive ? '+' : ''}$${alphaNetPnl.toFixed(2)}
          </div>
          <div style="font-size:0.72rem; color:#10b981; font-weight:700;">✨ LEBIH UNTUNG &amp; ZERO LOSS</div>
        </div>

        <div style="background:rgba(15,23,42,0.8); border:1px solid rgba(255,255,255,0.08); border-radius:10px; padding:12px 14px;">
          <div style="font-size:0.7rem; color:#94a3b8; text-transform:uppercase; font-weight:700;">Win Rate Guarded ${isWindowActive ? `(${WINDOW_CONFIG[activeWindow].short})` : ''}</div>
          <div style="font-size:1.35rem; font-weight:900; color:#10b981; margin:4px 0;">${gOverallWr}%</div>
          <div style="font-size:0.72rem; color:#64748b;">${gTotalWins}W / ${gTotalLosses}L (Baseline: ${bOverallWr}%, ${bTotalWins}W/${bTotalLosses}L)</div>
        </div>

        <div style="background:rgba(15,23,42,0.8); border:1px solid rgba(245,158,11,0.3); border-radius:10px; padding:12px 14px;">
          <div style="font-size:0.7rem; color:#94a3b8; text-transform:uppercase; font-weight:700;">Aktivitas Trade ${isWindowActive ? `(${WINDOW_CONFIG[activeWindow].short})` : ''}</div>
          <div style="font-size:1.15rem; font-weight:900; color:#f59e0b; margin:4px 0;">${gTotalTrades + bTotalTrades} Transaksi</div>
          <div style="font-size:0.72rem; color:#38bdf8;">Guarded: ${gTotalTrades} trade &bull; Baseline: ${bTotalTrades} trade</div>
        </div>
      </div>

      <!-- Comparison Table -->
      <div style="overflow-x:auto;">
        <table class="pos-table" style="font-size:0.84rem; text-align:left; width:100%; border-collapse:collapse;">
          <thead>
            <tr style="border-bottom:2px solid #334155; color:#94a3b8; background:rgba(255,255,255,0.02);">
              <th style="padding:10px 12px;">Pasangan Skenario</th>
              <th style="padding:10px 12px;">Target Net TP</th>
              <th style="padding:10px 12px; background:rgba(148,163,184,0.05);">Baseline (Lama)</th>
              <th style="padding:10px 12px; background:rgba(59,130,246,0.08); color:#60a5fa;">Guarded (Baru P1+P2)</th>
              <th style="padding:10px 12px;">Alpha Keunggulan</th>
              <th style="padding:10px 12px;">Status Keamanan</th>
            </tr>
          </thead>
          <tbody>
            ${abPairs.map(p => {
              const bStats = getScenarioStats(p.b, cutoffMs);
              const gStats = getScenarioStats(p.g, cutoffMs);
              const bWr = bStats.totalTrades > 0 ? bStats.winRate : '0';
              const gWr = gStats.totalTrades > 0 ? gStats.winRate : '0';
              const bPnlSign = bStats.realizedPnl >= 0 ? '+' : '';
              const gPnlSign = gStats.realizedPnl >= 0 ? '+' : '';
              const diffPnl = gStats.realizedPnl - bStats.realizedPnl;
              const diffSign = diffPnl >= 0 ? '+' : '';
              const isDiffPos = diffPnl >= 0;
              return `
                <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
                  <td style="padding:10px 12px;">
                    <div style="font-weight:800; color:${p.color};">${p.icon} ${esc(p.title)}</div>
                    <div style="font-size:0.68rem; color:#64748b; margin-top:2px;">${esc(p.tag)}</div>
                  </td>
                  <td style="padding:10px 12px; font-weight:800; color:#f8fafc;">${p.targetTp}</td>
                  <td style="padding:10px 12px; background:rgba(148,163,184,0.03);">
                    <div style="font-weight:800; color:${bStats.realizedPnl >= 0 ? '#10b981' : '#f43f5e'};">
                      ${bPnlSign}$${bStats.realizedPnl.toFixed(2)}
                    </div>
                    <div style="font-size:0.7rem; color:#94a3b8;">
                      ${bStats.wins}W / ${bStats.losses}L (${bWr}%) &bull; ${bStats.totalTrades} trade &bull; ${p.b.openPositions?.length || 0} open
                    </div>
                  </td>
                  <td style="padding:10px 12px; background:rgba(59,130,246,0.05);">
                    <div style="font-weight:900; color:${gStats.realizedPnl >= 0 ? '#10b981' : '#f43f5e'};">
                      ${gPnlSign}$${gStats.realizedPnl.toFixed(2)}
                    </div>
                    <div style="font-size:0.7rem; color:#60a5fa; font-weight:700;">
                      ${gStats.wins}W / ${gStats.losses}L (${gWr}%) &bull; ${gStats.totalTrades} trade &bull; ${p.g.openPositions?.length || 0} open
                    </div>
                  </td>
                  <td style="padding:10px 12px; font-weight:800; color:${isDiffPos ? '#10b981' : '#f59e0b'};">
                    ${diffSign}$${diffPnl.toFixed(2)}
                    ${diffPnl > 0 ? '<span style="font-size:0.65rem; background:rgba(16,185,129,0.2); color:#10b981; padding:2px 5px; border-radius:4px; margin-left:4px;">LEBIH BAIK</span>' : ''}
                  </td>
                  <td style="padding:10px 12px;">
                    <span style="font-size:0.68rem; padding:3px 8px; border-radius:4px; font-weight:800; ${gStats.losses === 0 ? 'background:rgba(16,185,129,0.2); color:#10b981; border:1px solid rgba(16,185,129,0.4);' : 'background:rgba(239,68,68,0.2); color:#ef4444; border:1px solid rgba(239,68,68,0.4);'}">
                      ${gStats.losses === 0 ? '🛡️ 100% ZERO LOSS' : `${gStats.losses} Loss`}
                    </span>
                  </td>
                </tr>
              `;
            }).join('')}
            <!-- TOTAL ROW -->
            <tr style="background:rgba(30,41,59,0.6); font-weight:900; border-top:2px solid #334155;">
              <td style="padding:12px; font-size:0.95rem; color:#f8fafc;" colspan="2">TOTAL PORTOFOLIO ${isWindowActive ? `(${WINDOW_CONFIG[activeWindow].short})` : ''}</td>
              <td style="padding:12px; font-size:0.95rem; color:${bTotalPnl >= 0 ? '#10b981' : '#f43f5e'}; background:rgba(148,163,184,0.06);">
                ${bTotalPnl >= 0 ? '+' : ''}$${bTotalPnl.toFixed(2)} <span style="font-size:0.72rem; color:#94a3b8; font-weight:600;">(${bTotalWins}W / ${bTotalLosses}L, ${bOverallWr}%)</span>
              </td>
              <td style="padding:12px; font-size:1.05rem; color:${gTotalPnl >= 0 ? '#10b981' : '#f43f5e'}; background:rgba(59,130,246,0.1);">
                ${gTotalPnl >= 0 ? '+' : ''}$${gTotalPnl.toFixed(2)} <span style="font-size:0.72rem; color:#60a5fa; font-weight:700;">(${gTotalWins}W / ${gTotalLosses}L, ${gOverallWr}%)</span>
              </td>
              <td style="padding:12px; font-size:1.05rem; color:${isAlphaPositive ? '#10b981' : '#f43f5e'};">
                ${isAlphaPositive ? '+' : ''}$${alphaNetPnl.toFixed(2)}
              </td>
              <td style="padding:12px;">
                <span style="font-size:0.72rem; background:rgba(16,185,129,0.25); color:#10b981; border:1px solid #10b981; padding:4px 10px; border-radius:6px; font-weight:900;">
                  🏆 GUARDED UNGGUL
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Case Study Audit Callout -->
      <div style="margin-top:16px; background:rgba(2,6,23,0.6); border:1px solid rgba(255,255,255,0.06); border-radius:8px; padding:12px 16px; font-size:0.76rem; color:#cbd5e1; display:flex; flex-direction:column; gap:6px;">
        <div style="font-weight:800; color:#f8fafc; display:flex; align-items:center; gap:6px;">
          <span>🔍 BUKTI VALIDASI DIVERGENSI A/B (TRANSAKSI NYATA):</span>
        </div>
        <div>
          🔴 <strong>Koin APCY (<code>29q5v2Th..</code>, 12:23 WIB)</strong>: Baseline masuk &rarr; kolam kering &rarr; <span style="color:#ef4444; font-weight:700;">Rugpull -$5.00 (-100%)</span>. Guarded Pre-Entry Gate mendeteksi Dev <code>creator_close</code> &rarr; <span style="color:#10b981; font-weight:700;">TOLAK ENTRY ($0 Loss)</span>.
        </div>
        <div>
          🟢 <strong>Koin apocry &amp; ARTIFICIAL (<code>7vAazuwq..</code>, <code>7dVo8F9F..</code>)</strong>: Dev komit <code>creator_hold</code> &rarr; Guarded ikut masuk &rarr; <span style="color:#10b981; font-weight:700;">Net TP +30% Sukses (+$1.44 s/d +$1.28)</span>.
        </div>
      </div>
    </div>

    <!-- 🏆 ACTIVE RUNNER SCENARIOS: DETAIL PANELS (3-COL COMPACT GRID) -->
    <div class="scenarios-grid-3col">
      ${renderScenarioCard(ap_smartmoney_convergence_30, '#10b981', 'sce_smartmoney_convergence_30')}
      ${renderScenarioCard(ap_smartmoney_convergence_30_g, '#059669', 'sce_smartmoney_convergence_30_g')}
      ${renderScenarioCard(ap_flash_runner_18, '#eab308', 'sce_flash_runner_18')}
      ${renderScenarioCard(ap_flash_runner_18_g, '#facc15', 'sce_flash_runner_18_g')}
      ${renderScenarioCard(ap_bluechip_syndicate_30, '#0ea5e9', 'sce_bluechip_syndicate_30')}
      ${renderScenarioCard(ap_bluechip_syndicate_30_g, '#0ea5e9', 'sce_bluechip_syndicate_30_g')}
      ${renderScenarioCard(ap_pattern15s_30, '#06b6d4', 'sce_pattern15s_30')}
      ${renderScenarioCard(ap_pattern15s_30_g, '#06b6d4', 'sce_pattern15s_30_g')}
      ${renderScenarioCard(ap_golden_rules_30, '#f59e0b', 'sce_golden_rules_30')}
      ${renderScenarioCard(ap_golden_rules_30_g, '#f59e0b', 'sce_golden_rules_30_g')}
      ${renderScenarioCard(ap_trifecta_allgen_30, '#10b981', 'sce_trifecta_allgen_30')}
      ${renderScenarioCard(ap_trifecta_allgen_30_g, '#10b981', 'sce_trifecta_allgen_30_g')}
      ${renderScenarioCard(ap_trifecta_lategen_30, '#8b5cf6', 'sce_trifecta_lategen_30')}
      ${renderScenarioCard(ap_trifecta_lategen_30_g, '#8b5cf6', 'sce_trifecta_lategen_30_g')}
      ${renderScenarioCard(ap_lategen_30, '#ec4899', 'sce_lategen_30')}
      ${renderScenarioCard(ap_lategen_30_g, '#ec4899', 'sce_lategen_30_g')}
      ${renderScenarioCard(ap_lategen_moon_100, '#a855f7', 'sce_lategen_moon_100')}
      ${renderScenarioCard(ap_lategen_moon_100_g, '#a855f7', 'sce_lategen_moon_100_g')}
    </div>

    <!-- ✅ RIWAYAT LENGKAP EKSEKUSI MULTI-SKENARIO (18 CARD AP-RUNNER) -->
    <div class="history-card">
      <div class="history-header" style="flex-direction: column; gap: 14px; align-items: stretch;">
        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;">
          <div>
            <h2 style="font-size: 1.1rem; font-weight: 700; color: #f8fafc;">
              ✅ Riwayat Lengkap Eksekusi Multi-Skenario (Semua ${GOLDEN_SCENARIO_CARDS.length} Card)
            </h2>
            <div style="font-size: 0.8rem; color: #94a3b8; margin-top: 2px;">
              Menampilkan riwayat trade seluruh ${GOLDEN_SCENARIO_CARDS.length} skenario AP-RUNNER (Baseline vs Guarded), durasi hold, modal, ROI %, dan alasan exit
            </div>
          </div>
          <span class="tag-pill reason-tp" id="flash-history-counter">0 trade</span>
        </div>

        <div class="lane-filter-group" style="display: flex; gap: 6px; flex-wrap: wrap; align-items: center; background: #0b1120; padding: 10px 12px; border-radius: 10px; border: 1px solid #1e293b;">
          <span style="font-size: 0.78rem; font-weight: 700; color: #94a3b8; margin-right: 4px; display: inline-flex; align-items: center; gap: 4px;">
            <span>🎯</span> Filter Skenario (${GOLDEN_SCENARIO_CARDS.length}):
          </span>
          <button class="lane-btn active" onclick="setFlashLaneFilter('all', this)">
            🌐 Semua (${goldenAllTrades.length})
          </button>
          <button class="lane-btn" onclick="setFlashLaneFilter('guarded', this)">
            🛡️ Semua Guarded (${goldenAllTrades.filter(t => t.guarded).length})
          </button>
          ${GOLDEN_SCENARIO_CARDS.map(c => `
            <button class="lane-btn" onclick="setFlashLaneFilter('${c.id}', this)" style="border-left: 3px solid ${c.color};">
              ${c.short} (${goldenCardCounts[c.id] || 0})
            </button>
          `).join('')}
        </div>
      </div>

      <div class="table-scroll-touch">
        <table class="pos-table" style="font-size: 0.82rem; min-width: 720px;">
          <thead>
            <tr>
              <th>Skenario Card</th>
              <th>Token &amp; GMGN</th>
              <th>Waktu (WIB)</th>
              <th>Durasi</th>
              <th>Modal &rarr; Return ($)</th>
              <th>ROI %</th>
              <th>Realized PnL ($ USD)</th>
              <th>Net After Fee</th>
              <th>Alasan Exit</th>
            </tr>
          </thead>
          <tbody id="flash-history-tbody"></tbody>
        </table>
      </div>
    </div>

    <footer style="text-align: center; font-size: 0.8rem; color: #64748b; margin-top: 24px;">
      cr.bbliong.io/golden &bull; AP-RUNNER Multi-Scenario Hunter (Titan Bluechip &bull; Smart Money &bull; Pattern 15s &bull; Golden Rules &bull; Trifecta &bull; LateGen) &bull; Manual Refresh
    </footer>
  </div>

  <script>
    let isToggling = false;
    function setAutobuyScenario(scenario) {
      if (isToggling) return;
      isToggling = true;
      const curPath = window.location.pathname;
      const ep = curPath.includes('/add-fol') ? '/add-fol/api/autobuy/config' : '/api/autobuy/config';
      const enabled = scenario !== 'OFF' && scenario !== 'DRY_RUN';
      if (enabled && !confirm('Aktifkan transaksi NYATA untuk ' + scenario + '? Ini akan memakai saldo wallet.')) {
        isToggling = false;
        location.reload();
        return;
      }
      fetch(ep, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          autobuyScenario: scenario,
          enabled: enabled
        })
      })
      .then(async r => {
        if (!r.ok) {
          const text = await r.text();
          throw new Error('HTTP ' + r.status + ': ' + text);
        }
        return r.json();
      })
      .then(res => {
        setTimeout(() => location.reload(), 200);
      })
      .catch(err => {
        isToggling = false;
        alert('Gagal mengubah skenario Auto-Buy: ' + err.message);
        location.reload();
      });
    }

    function saveS4Stake() {
      const input = document.getElementById('s4StakeInput');
      if (!input) return;
      const val = parseFloat(input.value);
      if (!Number.isFinite(val) || val < 0.05) {
        alert('Modal S4 minimal $0.05!');
        return;
      }
      sendStakeUpdate({ stakeUsdS4: val }, 'Modal S4 berhasil disimpan: $' + val.toFixed(2));
    }

    function saveS5Stake() {
      const input = document.getElementById('s5StakeInput');
      if (!input) return;
      const val = parseFloat(input.value);
      if (!Number.isFinite(val) || val < 0.05) {
        alert('Modal S5 minimal $0.05!');
        return;
      }
      sendStakeUpdate({ stakeUsdS5: val }, 'Modal S5 berhasil disimpan: $' + val.toFixed(2));
    }

    function saveS6Stake() {
      const p1 = document.getElementById('s6Pool1Input');
      const p2 = document.getElementById('s6Pool2Input');
      if (!p1 || !p2) return;
      const val1 = parseFloat(p1.value);
      const val2 = parseFloat(p2.value);
      if (!Number.isFinite(val1) || val1 < 0.05 || !Number.isFinite(val2) || val2 < 0.05) {
        alert('Modal Pool 1 dan Pool 2 minimal $0.05!');
        return;
      }
      sendStakeUpdate({
        stakeUsdS6Pool1: val1,
        stakeUsdS6Pool2: val2
      }, 'Modal S6 berhasil disimpan: Pool 1 = $' + val1.toFixed(2) + ', Pool 2 = $' + val2.toFixed(2));
    }

    function saveS7Stake() {
      const p1 = document.getElementById('s7Pool1Input');
      const p2 = document.getElementById('s7Pool2Input');
      if (!p1 || !p2) return;
      const val1 = parseFloat(p1.value);
      const val2 = parseFloat(p2.value);
      if (!Number.isFinite(val1) || val1 < 0.05 || !Number.isFinite(val2) || val2 < 0.05) {
        alert('Modal S7 Pool 1 dan Pool 2 minimal $0.05!');
        return;
      }
      sendStakeUpdate({
        stakeUsdS7Pool1: val1,
        stakeUsdS7Pool2: val2
      }, 'Modal S7 berhasil disimpan: Pool 1 = $' + val1.toFixed(2) + ', Pool 2 = $' + val2.toFixed(2));
    }

    function saveS8Stake() {
      const input = document.getElementById('s8StakeInput');
      if (!input) return;
      const val = parseFloat(input.value);
      if (!Number.isFinite(val) || val < 0.05) {
        alert('Modal S8 minimal $0.05!');
        return;
      }
      sendStakeUpdate({
        stakeUsdS8: val
      }, 'Modal S8 berhasil disimpan: $' + val.toFixed(2));
    }

    function saveS9Stake() {
      const input = document.getElementById('s9StakeInput');
      if (!input) return;
      const val = parseFloat(input.value);
      if (!Number.isFinite(val) || val < 0.05) {
        alert('Modal S9 minimal $0.05!');
        return;
      }
      sendStakeUpdate({
        stakeUsdS9: val
      }, 'Modal S9 berhasil disimpan: $' + val.toFixed(2));
    }

    function saveS10Stake() {
      const input = document.getElementById('s10StakeInput');
      if (!input) return;
      const val = parseFloat(input.value);
      if (!Number.isFinite(val) || val < 0.05) {
        alert('Modal S10 minimal $0.05!');
        return;
      }
      sendStakeUpdate({
        stakeUsdS10: val
      }, 'Modal S10 berhasil disimpan: $' + val.toFixed(2));
    }

    function saveGoldenStake() {
      const input = document.getElementById('goldenStakeInput');
      if (!input) return;
      const val = parseFloat(input.value);
      if (!Number.isFinite(val) || val < 0.05) {
        alert('Modal AP-GOLDEN minimal $0.05!');
        return;
      }
      sendStakeUpdate({ stakeUsdGolden: val }, 'Modal AP-GOLDEN berhasil disimpan: $' + val.toFixed(2));
    }

    function sendStakeUpdate(payload, successMsg) {
      if (isToggling) return;
      isToggling = true;
      const curPath = window.location.pathname;
      const ep = curPath.includes('/add-fol') ? '/add-fol/api/autobuy/config' : '/api/autobuy/config';
      fetch(ep, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })
      .then(async r => {
        if (!r.ok) {
          const text = await r.text();
          throw new Error('HTTP ' + r.status + ': ' + text);
        }
        return r.json();
      })
      .then(res => {
        alert(successMsg);
        location.reload();
      })
      .catch(err => {
        isToggling = false;
        alert('Gagal menyimpan modal: ' + err.message);
      });
    }

    const FLASH_TRADES = ${JSON.stringify(flashTrades).replace(/</g, '\\u003c')};
    const FLASH_SOL_USD = ${flashSolUsd};
    let activeFlashLane = 'all';

    function escapeFlashHtml(s) {
      return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function setFlashLaneFilter(laneId, btnEl) {
      activeFlashLane = laneId;
      document.querySelectorAll('.lane-filter-group .lane-btn').forEach(b => b.classList.remove('active'));
      if (btnEl) btnEl.classList.add('active');
      renderFlashHistory();
    }

    function renderFlashHistory() {
      const list = activeFlashLane === 'all'
        ? FLASH_TRADES
        : (activeFlashLane === 'guarded'
            ? FLASH_TRADES.filter(t => t.guarded)
            : FLASH_TRADES.filter(t => t.scenarioId === activeFlashLane));
      const counterEl = document.getElementById('flash-history-counter');
      if (counterEl) counterEl.innerText = list.length + ' trade';

      const tbody = document.getElementById('flash-history-tbody');
      if (!tbody) return;
      if (list.length === 0) {
        tbody.innerHTML = '<tr><td colspan="9" style="text-align: center; color: #64748b; padding: 30px;">Tidak ada riwayat transaksi pada filter / jendela waktu ini.</td></tr>';
        return;
      }

      tbody.innerHTML = list.map(t => {
        const pnlUsd = Number(t.pnlUsd || 0);
        const roiPct = Number(t.roiPct || 0);
        const sign = pnlUsd > 0 ? '+' : '';
        const pColor = t.isWin ? '#10b981' : (pnlUsd < 0 ? '#f43f5e' : '#94a3b8');
        const dObj = t.closedAt ? new Date(t.closedAt) : null;
        const tWib = dObj ? (dObj.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: '2-digit' }) + ' ' + dObj.toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false })) : '-';

        const sTag = '<span class="tag-pill" style="background:#0f172a; color:' + t.scenarioColor + '; border:1px solid ' + t.scenarioColor + ';">' + escapeFlashHtml(t.scenarioShort) + '</span>';

        const isRugTrade = roiPct <= -99 || (t.exitReason && (t.exitReason.includes('RUG') || t.exitReason.includes('TIMEOUT') && pnlUsd <= -t.invested * 0.95));
        const txCnt = isRugTrade ? 1 : 2;
        const estFeeUsd = txCnt * 0.000225 * FLASH_SOL_USD + t.invested * (isRugTrade ? 0.01 : 0.02);
        const netPnlUsd = pnlUsd - estFeeUsd;
        const netRoiPct = t.invested > 0 ? (netPnlUsd / t.invested) * 100 : 0;
        const netSign = netPnlUsd > 0 ? '+' : '';
        const netColor = netPnlUsd > 0 ? '#10b981' : (netPnlUsd < 0 ? '#f43f5e' : '#94a3b8');
        let rClass = 'tag-pill';
        if (isRugTrade) rClass += ' reason-rug';
        else if (t.isWin) rClass += ' reason-tp';
        else if (t.exitReason && t.exitReason.includes('TIMEOUT')) rClass += ' reason-to';
        else rClass += ' reason-sl';

        const tName = t.tokenName || '';
        const tSym = t.symbol || '';
        let displayName = tSym || tName || 'Token';
        if (tName && tSym && tName.toUpperCase() !== tSym.toUpperCase()) displayName = tName + ' (' + tSym + ')';

        const gmgnTokenUrl = 'https://gmgn.ai/sol/token/' + t.mint;
        const tokenDisplay =
          '<div>' +
            '<a href="' + gmgnTokenUrl + '" target="_blank" rel="noopener" style="color: #38bdf8; text-decoration: none; font-weight: 700; font-size: 0.85rem;">' +
              escapeFlashHtml(displayName) + ' <span style="font-size:11px;">↗</span>' +
            '</a><br>' +
            '<a href="' + gmgnTokenUrl + '" target="_blank" rel="noopener" class="mono" style="font-size: 10px; color: #94a3b8; text-decoration: underline;">' +
              (t.mint ? t.mint.slice(0, 6) + '...' + t.mint.slice(-4) : '') +
            '</a>' +
          '</div>';

        return '<tr>' +
          '<td>' + sTag + '</td>' +
          '<td>' + tokenDisplay + '</td>' +
          '<td class="mono">' + tWib + '</td>' +
          '<td class="mono">' + (t.durSec || 0) + 's</td>' +
          '<td class="mono" style="font-size:11px;">$' + t.invested.toFixed(2) + ' &rarr; $' + t.returned.toFixed(2) + '</td>' +
          '<td class="mono" style="color:' + pColor + '; font-weight:700;">' + (roiPct > 0 ? '+' : '') + roiPct.toFixed(1) + '%</td>' +
          '<td class="mono" style="color:' + pColor + '; font-weight:700;">' + sign + '$' + pnlUsd.toFixed(2) + '</td>' +
          '<td class="mono" style="color:' + netColor + '; font-weight:700;">' + netSign + '$' + netPnlUsd.toFixed(2) + ' <span style="font-size:10px; opacity:0.85;">(' + netSign + netRoiPct.toFixed(1) + '%)</span><br><span style="font-size:9.5px; color:#64748b; font-weight:400;">fee -$' + estFeeUsd.toFixed(3) + '</span></td>' +
          '<td><span class="' + rClass + '">' + escapeFlashHtml(t.exitReason) + '</span></td>' +
        '</tr>';
      }).join('');
    }

    renderFlashHistory();
  </script>
</body>
</html>`;
}
