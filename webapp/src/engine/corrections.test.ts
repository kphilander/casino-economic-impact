import { test, expect } from 'vitest';
import { loadModel, STATES } from './data';
import { computeScenario, defaultAnalysis, type Analysis } from './scenario';
import { activityResponse } from './activities';
import { totals, METRICS } from './io';
import { decodeAnalysis, encodeAnalysis } from './share';

async function calculate(ab: string, overrides: Partial<Analysis> = {}) {
  const model = await loadModel(ab);
  const a = { ...defaultAnalysis(), state: model.state, revenue: { gaming: 100, food: 0, lodging: 0, other: 0, total: 100 }, ...overrides };
  return computeScenario(a, model)!;
}

test('closed response equals the household spending loop for each profile in all 50 states', async () => {
  expect(STATES).toHaveLength(50);
  for (const { abbrev } of STATES) {
    const m = await loadModel(abbrev);
    expect(m.householdColumn[m.index.GFGN]).toBeGreaterThanOrEqual(0);
    expect(m.household.inState).toBeCloseTo(m.household.instateShare * m.household.share!, 8);
    // Sum the successive rounds directly, without the closed inverse.
    let round = m.householdColumn.slice();
    const unit = new Float64Array(m.n);
    for (let k = 0; k < 80; k++) {
      const pay = round.reduce((s, v, i) => s + v * m.householdRow[i], 0);
      round = round.map((v, i) => {
        unit[i] += v;
        return round.reduce((s, x, j) => s + x * m.A.data[i*m.n+j], pay*m.householdColumn[i]);
      });
    }
    for (const key of ['gambling', 'online'] as const) {
      const response = activityResponse(m, key);
      const income = totals(response).compensation;
      for (const metric of METRICS) {
        const expected = unit.reduce((s, v, i) => s + v * (metric === 'output' ? 1 : m.coefficients[metric][i]), 0);
        expect(totals(response)[metric].induced).toBeCloseTo(expected*(income.direct+income.indirect), 9);
      }
    }
  }
});

test('stand-alone jobs and ranges count each dollar once across the comps limit', async () => {
  const a = { propertyType: '713210', revenue: { gaming: 300, food: 20, lodging: 0, other: 5, total: 325 } } as const;
  const total = await calculate('PA', { ...a, inputMode: 'total' });
  expect(total.totals.jobs.direct).toBeCloseTo(944.8552, 3);
  for (const food of [0,30,294.999,295,330]) {
    const r = await calculate('PA',{ ...a, comps: { food, other: 5, lodging: 0 } });
    expect(r.totals.output.direct).toBeCloseTo(325, 9);
    expect(r.totals.jobs.direct).toBeCloseTo(total.totals.jobs.direct, 9);
    expect(r.totals.jobsRange!.direct[0]).toBeCloseTo(total.totals.jobsRange!.direct[0], 9);
    expect(r.gamingTax!.amount).toBeCloseTo(120.24);
  }
});

test('whole-property observations are explicit, zero is valid and fields survive sharing', async () => {
  const known = defaultAnalysis().known;
  known.food.jobs = 200;
  const a = await calculate('IL', {propertyType:'713210',inputMode:'total',known});
  expect(a.totals.jobs.direct).toBeCloseTo(290.7247,3);
  const b = await calculate('IL', {...a.analysis,known:{...a.analysis.known,total:{jobs:0,wages:0}}});
  expect(b.totals.jobs.direct).toBe(0);
  expect(b.totals.cashWages.direct).toBe(0);
  expect(decodeAnalysis(encodeAnalysis(b.analysis))).toEqual(b.analysis);
});

test('online production is distinct from market GGR', async () => {
  const known = defaultAnalysis().known;
  known.gaming = {jobs:0,wages:0};
  const a = await calculate('NJ',{propertyType:'ONLINE_CASINO',known});
  expect(a.totals.jobs.direct).toBe(0);
  expect(a.totals.compensation.direct).toBe(0);
  const r = await calculate('NJ',{...a.analysis,onlineLocalPct:0});
  expect(r.totals.output.total).toBe(0);
  expect(r.fiscal.totals.all.total).toBeCloseTo(22.25);
});

test('casino hotel total uses a separately calibrated intercept',async()=>{
  const r=await calculate('NV',{inputMode:'total',dollarYear:2023});
  expect(r.totals.jobs.direct).toBeCloseTo(519.63*Math.exp(-.9924*.0675),8);
  expect(r.totals.jobsRange!.direct[1]/r.totals.jobs.direct).toBeCloseTo(1.3659);
});

test('known departments are taxed separately, including employee Additional Medicare',async()=>{
  const known=defaultAnalysis().known;
  known.gaming={jobs:100,wages:25};
  known.food={jobs:900,wages:22.5};
  const r=await calculate('NV',{known,revenue:{gaming:100,food:100,lodging:0,other:0,total:200}});
  const direct=r.fiscal.basis.effects.direct;
  expect(direct.income.federal).toBeCloseTo((100 * 52023 + 900 * 925) / 1e6,7);
  expect(direct.payroll.federal).toBeCloseTo(6.5423,7);
});

test('license-specific schedules and overrides',async()=>{
  expect((await calculate('MA',{propertyType:'713290'})).gamingTax!.amount).toBe(49);
  expect((await calculate('IL',{propertyType:'722410'})).gamingTax!.amount).toBe(35);
  expect((await calculate('MI')).gamingTax!.amount).toBe(23);
  expect((await calculate('MA',{propertyType:'713290',gamingTax:{customRate:.1,slotSharePct:70}})).gamingTax!.amount).toBe(10);
});

test('sports handle and volume drive different excises',async()=>{
  const a = {propertyType:'ONLINE_SPORTSBOOK',sportsHandle:1000,mobileWagersM:30} as const;
  const r=await calculate('IL',a);
  expect(r.gamingTax!.amount).toBeCloseTo(36);
  expect(r.fiscal.lines.find(x=>x.key==='wager_excise')!.direct).toBeCloseTo(2.5);
  expect((await calculate('TN',a)).gamingTax!.amount).toBeCloseTo(18.5);
  expect(decodeAnalysis(encodeAnalysis(r.analysis))).toEqual(r.analysis);
});

test('construction can run with zero operating revenue', async()=>{
  const r=await calculate('NV',{revenue:{gaming:0,food:0,other:0,lodging:0,total:0},construction:{enabled:true,cost:100,years:2,localShare:60}});
  expect(r.totals.jobs.total).toBe(0);
  expect(r.construction!.localSpend).toBe(60);
  expect(r.construction!.annualJobs).toBeCloseTo(r.construction!.impact.jobs.total/2);
});

test('a wage-only tax fallback in one department reconciles with the other departments', async () => {
  const known = defaultAnalysis().known;
  known.gaming = { jobs: 0, wages: 10 };
  known.food = { jobs: 100, wages: 8 };
  const r = await calculate('NJ', { known, revenue: { gaming: 100, food: 20, lodging: 0, other: 0, total: 120 } });
  const inc = r.fiscal.basis.effects.direct.income;
  expect(inc.federal + inc.stateLocal).toBeCloseTo(inc.total, 9);
  expect(inc.perWorker.federal * 100 / 1e6).toBeCloseTo(inc.federal, 9);
  const t = r.fiscal.totals;
  expect(t.federal.total + t.stateLocal.total).toBeCloseTo(t.all.total, 9);
});
