// Shared presentation only. Trading controls and policy decisions stay in their dashboards.
export const dashboardStyles = `
:root {
  color-scheme: dark; --bg: #0a1018; --bg-dark: #0a1018;
  --panel: #101b27; --bg-panel: #101b27; --card: #142230; --card-bg: #142230;
  --border: #263848; --border-hi: #3c5366; --text: #edf4f8; --muted: #a0b2c2;
  --primary: #73dacf; --indigo: #73dacf; --cyan: #7cc9f7;
  --emerald: #68dbb0; --amber: #f4c47a; --rose: #fb8798;
}
html { scroll-behavior: smooth; scroll-padding-top: 24px; }
body { background: radial-gradient(ellipse at 0 0, #163038 0, transparent 650px), var(--bg); padding: 28px 28px 40px; font-size: 14px; line-height: 1.6; }
.container { max-width: 1480px; }
.container > *, .section, .scenario-panel, .history-card, .tier-block { min-width: 0; }
.header { border: 0; margin-bottom: 24px; padding-bottom: 0; align-items: flex-start; gap: 20px; }
.header h1, .header-title h1 { background: none; -webkit-text-fill-color: currentColor; color: #edf4f8; font-size: clamp(1.6rem, 3vw, 2.15rem); letter-spacing: -.035em; line-height: 1.2; }
.header-subtitle, .subtitle { font-size: .87rem; max-width: 760px; margin-top: 10px; color: var(--muted); }
.eyebrow { display: block; font-size: .68rem; font-weight: 800; letter-spacing: .17em; color: var(--primary); margin-bottom: 10px; }
.workspace-nav { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 24px; }
.workspace-nav a { display: inline-flex; align-items: center; justify-content: center; gap: 8px; padding: 9px 16px; min-height: 44px; border: 1px solid transparent; border-radius: 10px; text-decoration: none; color: var(--muted); font-weight: 650; font-size: .84rem; }
.workspace-nav a:hover { background: var(--card); color: var(--text); }
.workspace-nav a[aria-current=page] { background: #1b363d; color: #96eee0; border-color: #31565c; }
.workspace-nav .nav-spacer { flex: 1; }
.connection-strip { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-bottom: 20px; font-size: .78rem; color: var(--muted); }
.connection-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--amber); flex-shrink: 0; }
.connection-strip[data-tone=good] .connection-dot { background: var(--emerald); }
.connection-strip[data-tone=bad] .connection-dot { background: var(--rose); }
.connection-strip[data-tone=bad] { color: #ffc0ca; }
.section-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; margin: 26px 0 14px; }
.section-heading h2 { font-size: 1.05rem; font-weight: 700; letter-spacing: -.015em; }
.quiet { color: var(--muted); font-size: .78rem; }
.overview-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; margin-bottom: 16px; }
.overview-card { background: linear-gradient(145deg, #162633, #101b27); border: 1px solid var(--border); border-radius: 16px; padding: 20px; min-width: 0; }
.overview-card.primary { border-color: #396160; background: linear-gradient(120deg, #183c3e, #142731); }
.overview-label { font-size: .75rem; color: #bfd0db; font-weight: 600; }
.overview-value { font-size: clamp(1.6rem, 3vw, 2.1rem); font-weight: 750; letter-spacing: -.035em; line-height: 1.25; margin: 9px 0; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.overview-note { color: var(--muted); font-size: .75rem; }
.positive { color: var(--emerald); } .negative { color: var(--rose); }
.rules-strip { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 16px 18px; background: #101f2b; border: 1px solid #2a4251; border-radius: 14px; margin-bottom: 22px; font-size: .78rem; }
.rule-chip { padding: 5px 10px; background: #182e3b; color: #d2e4ed; border-radius: 6px; font-variant-numeric: tabular-nums; }
.rule-chip.guard { color: #9ae9d5; background: #193a36; }
.rules-strip .quiet { flex-basis: 100%; }
.section, .history-card, .scenario-panel { background: var(--panel); border-color: var(--border); border-radius: 16px; box-shadow: none; }
.section, .history-header { padding: 20px; }
.panel-header { padding: 20px; background: transparent; border-color: var(--border); }
.panel-title { font-size: 1rem; gap: 10px; flex-wrap: wrap; }
.panel-desc { color: var(--muted); font-size: .8rem; line-height: 1.6; }
.stat-mini-grid { gap: 10px; }
.mini-stat { background: #142230; border-color: var(--border); border-radius: 10px; }
.mini-label { color: #a0b2c2; }
.mini-val { font-size: 1.4rem; letter-spacing: -.025em; }
.mini-sub { font-size: .72rem; line-height: 1.5; overflow-wrap: anywhere; }
.nav-btn, .lane-btn, .ftab, .btn { min-height: 40px; border-radius: 8px; }
.nav-btn.active, .lane-btn.active, .ftab.active { background: #21474c; border-color: #4b807e; color: #b5fff0; box-shadow: none; }
.btn, .btn-stake-save { background: #a0e8d6; border-color: #a0e8d6; color: #102e2b; box-shadow: none; font-weight: 750; }
.btn:hover, .btn-stake-save:hover { background: #c0f8e7; color: #102e2b; }
button, a, input, select, summary { -webkit-tap-highlight-color: transparent; }
button, input, select { font: inherit; }
button { cursor: pointer; }
button:disabled { cursor: wait; opacity: .55; }
:focus-visible { outline: 2px solid #a0e8d6; outline-offset: 4px; }
.filter-toolbar { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px; padding: 16px 0; }
.filter-field { display: flex; flex-direction: column; gap: 6px; flex: 1 1 220px; color: var(--muted); font-size: .75rem; }
.filter-field input, .filter-field select { width: 100%; background: #0c1722; color: var(--text); border: 1px solid var(--border-hi); border-radius: 9px; padding: 10px 12px; min-height: 44px; font-size: .86rem; }
.filter-field.narrow { flex: 0 1 200px; }
.table-wrap, .table-scroll-touch { max-width: 100%; overscroll-behavior-x: contain; }
table th { font-size: .68rem; letter-spacing: .03em; text-transform: uppercase; color: #a0b2c2; background: #0e1924; line-height: 1.5; }
table td { border-color: #243442; padding: 14px 12px; }
tbody tr:hover { background: #182936; }
.history-footer { display: flex; align-items: center; justify-content: center; gap: 14px; flex-wrap: wrap; padding: 20px; color: var(--muted); font-size: .8rem; }
.mobile-row-action { display: none; }
.empty-state { padding: 28px; text-align: center; color: var(--muted); }
.fold-panel { border: 1px solid var(--border); border-radius: 14px; margin: 20px 0; background: var(--panel); }
.fold-panel > summary { padding: 18px 20px; cursor: pointer; font-size: .86rem; color: #d7e7ef; font-weight: 650; }
.fold-panel > summary small { color: var(--muted); font-weight: 400; margin-left: 10px; }
.fold-panel .autobuy-bar { margin: 0; border: 0; border-top: 1px solid var(--border); border-radius: 0 0 14px 14px; box-shadow: none; }
.footer-note { margin: 24px 0; font-size: .74rem; color: var(--muted); }
.mobile-dock { display: none; }
@media (min-width: 769px) { .overview-grid .overview-card { min-height: 150px; } }
@media (max-width: 1000px) { .overview-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 768px) {
  html { scroll-padding-top: 12px; }
  body { padding: 20px 14px calc(85px + env(safe-area-inset-bottom)); }
  .header { gap: 14px; margin-bottom: 18px; }
  .header h1, .header-title h1 { font-size: 1.7rem; }
  .header-subtitle, .subtitle { font-size: .8rem; }
  .workspace-nav { gap: 2px; margin-bottom: 18px; }
  .workspace-nav a { padding: 8px 10px; font-size: .8rem; }
  .workspace-nav .nav-spacer, .workspace-nav .desktop-nav { display: none; }
  .connection-strip { font-size: .73rem; gap: 6px; align-items: flex-start; }
  .connection-dot { margin-top: 7px; }
  .connection-strip span:last-child { flex: 1; }
  .overview-grid { gap: 10px; }
  .overview-card { padding: 15px 13px; border-radius: 12px; }
  .overview-label { font-size: .72rem; }
  .overview-value { font-size: 1.65rem; margin: 8px 0; }
  .overview-note { font-size: .7rem; }
  .rules-strip { padding: 14px; gap: 7px; }
  .rule-chip { font-size: .73rem; padding: 5px 8px; }
  .section, .history-header, .panel-header { padding: 16px; }
  .section-title { font-size: .95rem; }
  .filter-field, .filter-field.narrow { flex: 1 1 100%; }
  input:not([type=checkbox]), select { font-size: 16px !important; min-height: 44px; max-width: 100%; }
  .responsive-cards { min-width: 0 !important; width: 100%; display: block; border-collapse: separate; }
  .responsive-cards > thead { display: none; }
  .responsive-cards > tbody { display: flex; flex-direction: column; gap: 12px; padding: 8px; }
  .responsive-cards > tbody > tr { display: grid; grid-template-columns: minmax(0,1fr) minmax(0,1fr); gap: 12px; padding: 16px; border: 1px solid #2d4252; border-radius: 12px; background: #13222e; }
  .responsive-cards > tbody > tr > td { min-width: 0; display: block; border: 0; padding: 0; white-space: normal !important; overflow-wrap: anywhere; font-size: .8rem; }
  .responsive-cards > tbody > tr > td:before { content: attr(data-label); display: block; color: var(--muted); font: 500 .65rem/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; letter-spacing: .02em; margin-bottom: 5px; }
  .responsive-cards > tbody > tr > td[colspan] { grid-column: 1 / -1; padding: 20px 0 !important; }
  .responsive-cards > tbody > tr > td[colspan]:before { display: none; }
  .trade-history > tbody > tr > td:nth-child(2) { grid-column: 1 / -1; grid-row: 1; }
  .trade-history > tbody > tr > td:nth-child(2) a:first-child { font-size: 1rem !important; }
  .trade-history > tbody > tr > td:nth-child(3), .trade-history > tbody > tr > td:nth-child(11), .trade-history > tbody > tr > td:nth-child(12) { grid-column: 1 / -1; }
  .trade-history > tbody > tr:not(.expanded-row) > td:nth-child(5),
  .trade-history > tbody > tr:not(.expanded-row) > td:nth-child(9),
  .trade-history > tbody > tr:not(.expanded-row) > td:nth-child(10),
  .trade-history > tbody > tr:not(.expanded-row) > td:nth-child(12) { display: none; }
  .trade-history > tbody > tr > td.mobile-row-action { display: block; grid-column: 1 / -1; border-top: 1px solid var(--border); padding-top: 10px; }
  .mobile-row-action:before { display: none !important; }
  .mobile-row-action button { width: 100%; min-height: 40px; background: none; border: 0; color: #94e4d5; text-align: left; font-size: .78rem; }
  .mobile-dock { display: grid; grid-template-columns: repeat(4, 1fr); position: fixed; bottom: 0; left: 0; right: 0; z-index: 100; padding: 8px 10px calc(8px + env(safe-area-inset-bottom)); background: #0e1b25f5; backdrop-filter: blur(16px); border-top: 1px solid #34505b; }
  .mobile-dock a { display: flex; align-items: center; justify-content: center; min-height: 42px; text-decoration: none; color: #a8bfcc; font-size: .75rem; font-weight: 650; border-radius: 8px; }
  .mobile-dock a[aria-current=page] { color: #b1f3e2; background: #1e3b40; }
}
@media (prefers-reduced-motion: reduce) { html { scroll-behavior: auto; } * { animation: none !important; transition: none !important; } }
`;

export function isDashboardRug(trade) {
  const reason = String(trade.exitReason || '');
  return Number(trade.pnlPercent || 0) <= -99 ||
    (trade.exitPriceUsd != null && Number(trade.exitPriceUsd) === 0) ||
    /^RUG(?:PULL)?(?:_|$)/i.test(reason) || reason === 'DEV_EARLY_REMOVE';
}

export const dashboardClient = `
${isDashboardRug.toString()}

const expandedDashboardRows = new Set();
function enhanceDashboardTables() {
  document.querySelectorAll('table.responsive-cards').forEach(table => {
    const labels = Array.from(table.tHead?.rows[0]?.cells || []).map(c => c.textContent.trim());
    Array.from(table.tBodies[0]?.rows || []).forEach(row => {
      if (row.dataset.labelled || row.cells[0]?.colSpan > 1) return;
      row.dataset.labelled = '1';
      Array.from(row.cells).forEach((cell, i) => { cell.dataset.label = labels[i] || ''; });
      if (!table.classList.contains('trade-history')) return;
      const key = row.dataset.tradeKey;
      const cell = row.insertCell();
      cell.className = 'mobile-row-action';
      const btn = document.createElement('button');
      btn.type = 'button';
      const sync = () => {
        const open = expandedDashboardRows.has(key);
        row.classList.toggle('expanded-row', open);
        btn.setAttribute('aria-expanded', String(open));
        btn.textContent = open ? 'Tutup rincian −' : 'Lihat harga, fee, simulasi & rules +';
      };
      btn.onclick = () => {
        if (expandedDashboardRows.has(key)) expandedDashboardRows.delete(key);
        else expandedDashboardRows.add(key);
        sync();
      };
      cell.appendChild(btn);
      sync();
    });
  });
}
function dashboardConnection(tone, message) {
  const el = document.getElementById('connection-status');
  el.dataset.tone = tone;
  const text = el.querySelector('[data-status-text]');
  if (text.textContent !== message) text.textContent = message;
}
`;

export function workspaceNav(page) {
  return `<nav class="workspace-nav" aria-label="Dashboard"><a href="/x" ${page === 'x' ? 'aria-current="page"' : ''}>◈ &nbsp; Flash Trade</a><a href="/s" ${page === 's' ? 'aria-current="page"' : ''}>◎ &nbsp; Radar Sindikat</a><span class="nav-spacer"></span><a class="desktop-nav" href="${page === 'x' ? '#trade-history' : '#token-investigation'}">${page === 'x' ? 'Riwayat trade ↓' : 'Telusuri token ↓'}</a></nav>`;
}

export const connectionStrip = '<div class="connection-strip" id="connection-status" role="status" data-tone="waiting"><i class="connection-dot" aria-hidden="true"></i><span data-status-text>Menghubungkan ke dashboard…</span></div>';
