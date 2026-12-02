import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDevDiscovery } from '../scripts/syndicate-dev-discovery.mjs';

const now = Date.parse('2026-12-02T15:00:00+07:00');
function fixture() {
  return {
    state: { updatedAtMs: now, devs: [{ addr:'dev22', label:'Dev 22 (Auto-Detected)', gen:22, balanceSol:.0015, status:'NO_DATA', lastTxSec:null }],
      summary: { activeDev:{ addr:'dev22', label:'Dev 22 (Auto-Detected)' } },
      handoffs:[
        {fromDev:'dev22',toDev:'dev23',sol:243.82,timeWib:'2026-11-30 23:10:19',relayer:'relayer23'},
        {fromDev:'dev23',toDev:'dev24',sol:136.18,timeWib:'2026-12-01 04:27:21',relayer:'relayer24'},
      ] },
    history:[
      {tsMs:Date.parse('2026-11-30T23:15:00+07:00'),activeDevAddr:'dev23',activeDevLabel:'Dev 23 (Auto-Detected)',activeDevSol:243},
      {tsMs:Date.parse('2026-12-01T04:37:00+07:00'),activeDevAddr:'dev24',activeDevLabel:'Dev 24 (Auto-Detected)',activeDevSol:136},
    ],
  };
}

test('historical Dev 23/24 remain visible after the scanner drops them; their funding source is preserved', () => {
  const {state,history} = fixture();
  const before = structuredClone(state);
  const result = buildDevDiscovery(state,history);
  assert.equal(result.latestKnownDev.addr,'dev24');
  assert.equal(result.activeDev,null);
  assert.equal(result.counts.historicalOnly,2);
  const dev23 = result.rows.find(d=>d.addr==='dev23');
  assert.equal(dev23.monitoring,'HISTORICAL_ONLY');
  assert.equal(dev23.balanceSol,null);
  assert.equal(dev23.historicalBalanceSol,243);
  assert.equal(dev23.legacySourceFilterMatch,true);
  assert.equal(dev23.funding[0].fromDev,'dev22');
  assert.equal(dev23.discoveryAtMs,Date.parse('2026-11-30T23:15:00+07:00'));
  assert.equal(dev23.fundingAtMs,Date.parse('2026-11-30T23:10:19+07:00'));
  assert.deepEqual(state,before,'Presentation reconstruction must not restore trading targets');
});

test('NO_DATA fallback is never shown as confirmed active; recent real scan activity is distinct from detection time', () => {
  const {state,history} = fixture();
  state.devs[0].lastTxSec = now/1000 - 30;
  assert.equal(buildDevDiscovery(state,history).activeDev,null);
  state.devs[0].status = 'ACTIVE_DEV';
  assert.equal(buildDevDiscovery(state,history).activeDev.addr,'dev22');
  assert.equal(buildDevDiscovery(state,history).rows.find(d=>d.addr==='dev22').discoveryAtMs,null,'Current scan does not invent a first detection date');
  state.devs[0].lastTxSec = now/1000 - 3600;
  assert.equal(buildDevDiscovery(state,history).activeDev,null);
});

test('CEX addresses, their unverified recipients and high-balance candidates stay visible with separate restrictions', () => {
  const {state,history} = fixture();
  history.push({tsMs:now+1000,activeDevAddr:'cex',activeDevLabel:'Dev 99',activeDevSol:5000});
  state.handoffs.push({fromDev:'cex',toDev:'cexRecipient',sol:500,timeWib:'2026-12-02 15:05:00'});
  const result = buildDevDiscovery(state,history,new Set(['cex']));
  assert.equal(result.rows.find(d=>d.addr==='cex').monitoring,'EXCLUDED_CEX');
  assert.equal(result.rows.find(d=>d.addr==='cexRecipient').monitoring,'EXCLUDED_CEX_SOURCE');
  assert.equal(result.latestKnownDev.addr,'dev24');
  assert.equal(result.counts.excluded,2);
  assert.equal(result.activeDev,null);
});

test('a later scan can show a previously missing wallet as monitored without losing discovery history', () => {
  const {state,history} = fixture();
  state.devs.push({addr:'dev24',label:'Dev 24',gen:24,status:'ACTIVE_NOW',balanceSol:15,lastTxSec:now/1000-60});
  const result=buildDevDiscovery(state,history);
  assert.equal(result.activeDev.addr,'dev24');
  const row=result.rows.find(d=>d.addr==='dev24');
  assert.equal(row.monitoring,'IN_CURRENT_SCAN');
  assert.equal(row.funding[0].sol,136.18);
  assert.equal(row.discoveryAtMs,Date.parse('2026-12-01T04:37:00+07:00'));
  assert.equal(row.fundingAtMs,Date.parse('2026-12-01T04:27:21+07:00'));
  assert.equal(row.balanceObservedAtMs,now);
});

test('empty snapshots and missing handoff times do not invent activity or dates', () => {
  assert.equal(buildDevDiscovery(null,[]).rows.length,0);
  const result=buildDevDiscovery({updatedAtMs:now,handoffs:[{fromDev:'old',toDev:'new',sol:100}]},[]);
  assert.equal(result.rows.find(d=>d.addr==='new').discoveryAtMs,null);
  assert.equal(result.activeDev,null);
});
