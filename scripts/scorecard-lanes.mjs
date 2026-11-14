export const SCORECARD_LANES = Object.freeze({
  s14_net10: { label: 'AP1-10%', fullName: 'AP1-10%: Bundler Runner Net 10%', rules: 'Bundler Rate ≥ 5.0% · Saldo Awal $20.00 · Modal $5.00/entry · Full Exit Net TP +10%', type: 'NET10', color: '#34d399' },
  s14_alpha_net10: { label: 'AP2-10%', fullName: 'AP2-10%: Bundler + 60s Grace Net 10%', rules: 'Grace Period ≥ 60s · Bundler ≥ 5.0% · Saldo Awal $20.00 · Modal $5.00/entry · Exit Net TP +10%', type: 'NET10', color: '#34d399' },
  s14_beta_net10: { label: 'AP3-10%', fullName: 'AP3-10%: Bundler + Grace + Hoarding Net 10%', rules: 'Grace ≥ 60s · Bundler ≥ 5.0% · Whale Hoarding Defense (+25% bag) · Exit Net TP +10%', type: 'NET10', color: '#34d399' },
  s14: { label: 'AP1', fullName: 'AP1: Bundler-Confirmed Runner (Wave Rider)', rules: 'Bundler Rate ≥ 5.0% · Saldo Awal $5.00 · Modal $5.00/entry · Multi-Stage TP (+50% / +100%)', type: 'STANDARD', color: '#38bdf8' },
  s14_alpha: { label: 'AP2', fullName: 'AP2: Bundler Runner + 60s Grace Period', rules: 'Grace Period ≥ 60s · Bundler ≥ 5.0% · Saldo Awal $5.00 · Modal $5.00/entry · TP 50% / 100%', type: 'STANDARD', color: '#38bdf8' },
  s14_beta: { label: 'AP3', fullName: 'AP3: Bundler Runner + 60s Grace + Hoarding Defense', rules: 'Grace ≥ 60s · Bundler ≥ 5% · Whale Hoarding Trap Defense · Saldo $5.00 · Modal $5.00', type: 'STANDARD', color: '#38bdf8' },

  s14_net5: { label: 'AP1-5%', fullName: 'AP1-5%: Bundler Runner Net 5%', rules: 'Bundler Rate ≥ 5.0% · Saldo Awal $40.00 · Modal $5.00/entry · Full Exit Net TP +5%', type: 'NET5', color: '#34d399' },
  s14_alpha_net5: { label: 'AP2-5%', fullName: 'AP2-5%: Bundler + 60s Grace Net 5%', rules: 'Grace Period ≥ 60s · Bundler ≥ 5.0% · Saldo Awal $40.00 · Modal $5.00/entry · Net TP +5%', type: 'NET5', color: '#34d399' },
  s14_beta_net5: { label: 'AP3-5%', fullName: 'AP3-5%: Bundler + Grace + Hoarding Net 5%', rules: 'Grace ≥ 60s · Bundler ≥ 5.0% · Hoarding Defense · Saldo Awal $40.00 · Net TP +5%', type: 'NET5', color: '#34d399' },

  s14_g45_net10: { label: 'AP1-45s-10%', fullName: 'AP1-45s-10%: Bundler Runner · 45s Grace · Net 10%', rules: 'Bundler Rate ≥ 5.0% · Grace 45s · Saldo Awal $40.00 · Modal $5.00/entry · Net TP +10%', type: 'NET10', color: '#34d399' },
  s14_alpha_g45_net10: { label: 'AP2-45s-10%', fullName: 'AP2-45s-10%: Bundler · 45s Grace · Net 10%', rules: 'Bundler Rate ≥ 5.0% · Grace 45s · Alpha rules · Saldo Awal $40.00 · Net TP +10%', type: 'NET10', color: '#34d399' },
  s14_beta_g45_net10: { label: 'AP3-45s-10%', fullName: 'AP3-45s-10%: Bundler · 45s Grace · Hoarding · Net 10%', rules: 'Bundler Rate ≥ 5.0% · Grace 45s · Hoarding Defense · Saldo Awal $40.00 · Net TP +10%', type: 'NET10', color: '#34d399' },

  s14_3m_net10: { label: 'AP1-3m-10%', fullName: 'AP1-3m-10%: Bundler Runner · 3m Token Delay · Net 10%', rules: 'Bundler Rate ≥ 5.0% · Token age ≥ 180s · Saldo Awal $40.00 · Modal $5.00/entry · Net TP +10%', type: 'NET10', color: '#34d399' },
  s14_alpha_3m_net10: { label: 'AP2-3m-10%', fullName: 'AP2-3m-10%: Bundler · 3m Token Delay · Net 10%', rules: 'Bundler Rate ≥ 5.0% · Token age ≥ 180s · Alpha rules · Saldo Awal $40.00 · Net TP +10%', type: 'NET10', color: '#34d399' },
  s14_beta_3m_net10: { label: 'AP3-3m-10%', fullName: 'AP3-3m-10%: Bundler · 3m Token Delay · Hoarding · Net 10%', rules: 'Bundler Rate ≥ 5.0% · Token age ≥ 180s · Hoarding Defense · Saldo Awal $40.00 · Net TP +10%', type: 'NET10', color: '#34d399' }
});

export const AP_QUOTE_LANE = Object.freeze({
  s14: 'SCENARIO_14_BUNDLER_RUNNER',
  s14_alpha: 'SCENARIO_14_ALPHA_60S_GRACE',
  s14_beta: 'SCENARIO_14_BETA_HOARDING_DEFENSE',
  s14_net10: 'SCENARIO_14_BUNDLER_RUNNER_NET10',
  s14_alpha_net10: 'SCENARIO_14_ALPHA_60S_GRACE_NET10',
  s14_beta_net10: 'SCENARIO_14_BETA_HOARDING_DEFENSE_NET10',
  s14_net5: 'SCENARIO_14_BUNDLER_RUNNER_NET5',
  s14_alpha_net5: 'SCENARIO_14_ALPHA_60S_GRACE_NET5',
  s14_beta_net5: 'SCENARIO_14_BETA_HOARDING_DEFENSE_NET5',
  s14_g45_net10: 'SCENARIO_14_BUNDLER_RUNNER_G45_NET10',
  s14_alpha_g45_net10: 'SCENARIO_14_ALPHA_45S_GRACE_NET10',
  s14_beta_g45_net10: 'SCENARIO_14_BETA_45S_HOARDING_NET10',
  s14_3m_net10: 'SCENARIO_14_BUNDLER_RUNNER_3M_NET10',
  s14_alpha_3m_net10: 'SCENARIO_14_ALPHA_3M_GRACE_NET10',
  s14_beta_3m_net10: 'SCENARIO_14_BETA_3M_HOARDING_NET10'
});

export const ALL_SCORECARD_LANES = Object.freeze([
  's14_net10', 's14_alpha_net10', 's14_beta_net10',
  's14', 's14_alpha', 's14_beta',
  's14_net5', 's14_alpha_net5', 's14_beta_net5',
  's14_g45_net10', 's14_alpha_g45_net10', 's14_beta_g45_net10',
  's14_3m_net10', 's14_alpha_3m_net10', 's14_beta_3m_net10'
]);
