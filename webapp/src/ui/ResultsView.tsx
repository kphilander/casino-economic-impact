import { ACTIVITIES } from '../engine/activities';
import type { RegionalModel } from '../engine/io';
import type { Effects } from '../engine/impact';
import type { Fiscal } from '../engine/fiscal';
import { NON_GAMING_TOPI_SHARE, PROPERTY_TYPES, isOnline, type ScenarioResult } from '../engine/scenario';
import { jobs, money, pct, ratio } from './format';
import {
  ConstructionExplain, DefinitionsExplain, FiscalExplain, ImpactExplain, IndustriesExplain, NetExplain,
} from './Explain';

const EFFECT_HEADS = ['Direct', 'Supplier', 'Induced', 'Total'] as const;

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

function niceCeil(x: number): number {
  if (!(x > 0)) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(x)));
  for (const s of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (s * mag >= x) return s * mag;
  return 10 * mag;
}

/**
 * Point value and range on a ruled axis from 0. The lower label sits to the
 * left of its tick and the upper label to the right of its tick, so the two
 * never overlap; the axis leaves room on the right for the upper label.
 */
function RangeAxis({ value, lower, upper, fmt, label }: {
  value: number; lower: number; upper: number; fmt: (n: number) => string; label: string;
}) {
  const max = niceCeil(Math.max(upper, value) * 1.25);
  const pos = (x: number) => Math.max(0, Math.min(100, (100 * x) / max));
  const lo = pos(lower), hi = pos(upper), v = pos(value);
  const loFar = lo > 18;
  return (
    <div className="axis" role="img" aria-label={label}>
      <div className="axis-track" aria-hidden="true">
        <div className="axis-rule" />
        <div className="axis-band" style={{ left: `${lo}%`, width: `${hi - lo}%` }} />
        <div className="axis-tick" style={{ left: `${lo}%` }} />
        <div className="axis-tick" style={{ left: `${hi}%` }} />
        <div className="axis-dot" style={{ left: `${v}%` }} />
      </div>
      <div className="axis-labels" aria-hidden="true">
        {loFar && <span style={{ left: 0 }}>0</span>}
        <span style={{ left: `${lo}%`, transform: loFar ? 'translateX(-100%)' : undefined, padding: loFar ? '0 6px 0 0' : '0 0 0 6px' }}>{fmt(lower)}</span>
        <span style={{ left: `${hi}%`, paddingLeft: 6 }}>{fmt(upper)}</span>
      </div>
    </div>
  );
}

function Headline({ r }: { r: ScenarioResult }) {
  const t = r.totals;
  const range = t.jobsRange;
  return (
    <section className="headline" aria-labelledby="headline-label">
      <p className="hl-label" id="headline-label">Jobs supported</p>
      <div className="hl-row">
        <span className="hl-value">{jobs(t.jobs.total)}</span>
        <span className="hl-unit">jobs in {r.analysis.state}, direct, supplier and induced</span>
      </div>
      {range && range.total[1] > range.total[0] && (
        <RangeAxis value={t.jobs.total} lower={range.total[0]} upper={range.total[1]} fmt={jobs}
          label={`${jobs(t.jobs.total)} jobs, 90% range ${jobs(range.total[0])} to ${jobs(range.total[1])}`} />
      )}
      <p className="hl-caption">
        {range && <strong>90% range: {jobs(range.total[0])} to {jobs(range.total[1])} jobs. </strong>}
        Direct jobs: {jobs(t.jobs.direct)}.
      </p>
      <div className="figures-strip">
        <Stat label="GDP (value added)" value={money(t.gdp.total)} sub={`${money(t.gdp.direct)} direct`} />
        <Stat label="Labor income" value={money(t.compensation.total)} sub="employee compensation" />
        <Stat label="Output" value={money(t.output.total)} sub={t.output.direct > 0 ? `multiplier ${ratio(t.output.total / t.output.direct)}` : 'No local production'} />
        <Stat label={r.analysis.inputMode === 'total' && !isOnline(r.analysis.propertyType) ? 'Taxes excluding statutory gaming tax' : 'Tax revenue'} value={money(r.fiscal.totals.all.total)}
          sub={`${money(r.fiscal.totals.stateLocal.total)} state and local`} />
      </div>
    </section>
  );
}

function Notes({ r }: { r: ScenarioResult }) {
  const a = r.analysis;
  const notes: [string, string][] = [];
  const online = isOnline(a.propertyType);
  const tribal = a.ownership === 'tribal' && !online;
  if (a.propertyType === 'ONLINE_SPORTSBOOK') {
    if (!a.sportsHandle && a.state !== 'Tennessee') notes.push(['Partial tax estimate', 'Federal wagering excise is excluded until you enter handle.']);
    if (a.state === 'Illinois' && a.mobileWagersM == null && a.gamingTax.customRate == null)
      notes.push(['Missing wager count', 'The Illinois per-wager tax is excluded. Enter mobile wagers in millions.']);
  }
  if (a.propertyType === '713210' && r.directJobsRate && a.inputMode === 'department')
    notes.push(['Stand-alone employment', 'The all-receipts estimate is allocated in proportion to department revenue. These allocations are not measured departmental staffing.']);
  if (r.payrollAdjustment) {
    const p = r.payrollAdjustment;
    notes.push(['Gaming-tax adjustment', `The gaming tax decreases direct labor income of gaming by ${pct(1 - p.factor)} (${money(p.directChange)}). The labor model uses a rate of ${pct(p.rate)}. The adjustment comes from a comparison of the model with the 2022 Economic Census. Direct GDP does not change.`]);
  }
  if (r.directJobsRate) {
    const j = r.directJobsRate;
    notes.push(['Direct jobs', `Modeled direct jobs on eligible streams use a national rate of ${j.perMillion.toFixed(2)} jobs per $1M of revenue (2023 dollars) at a gaming tax rate of ${pct(j.rate)}. The state coefficient is ${j.stateCoefficient.toFixed(2)}. The rate comes from the 2022 Economic Census. It is the same for small and large casinos, but large casinos usually have fewer jobs per revenue dollar. If you have observed jobs, enter them.`]);
  }
  const g = r.gamingAccounts;
  if (g && g.valueAdded > 0)
    notes.push(['Gaming accounts', `Implied gross operating surplus is ${money(g.impliedSurplus)} (${pct(g.impliedSurplus / g.valueAdded, 1)} of direct gaming GDP). This residual uses a national cost structure.`]);
  if (g && g.impliedSurplus < 0) {
    notes.push(['High gaming tax', `Direct labor income (${money(g.compensation)}), the ${tribal ? 'revenue share' : 'gaming tax'} (${money(g.gamingTax)}) and other direct taxes (${money(g.otherTopi)}) of gaming are more than its direct GDP (${money(g.valueAdded)}). The model gives gaming the same GDP and supplier purchases for each revenue dollar in all states. At this tax rate, direct GDP is possibly too low and supplier effects are possibly too high. If you have observed jobs and wages, enter them.`]);
  }
  if (r.totals.jobsRange) {
    const d = r.totals.jobsRange.direct;
    const partial = r.streams.some((s) => !s.impact.jobsRange && s.impact.sources.jobs === 'model');
    notes.push(['Jobs range', `Direct jobs: ${jobs(r.totals.jobs.direct)}. The 90% range is ${jobs(d[0])} to ${jobs(d[1])}. The range comes from a comparison of the model with 2022 Economic Census jobs per revenue dollar across states.${partial ? ' The range is for gaming jobs only. Other departments use their point values.' : ''} Supplier and induced jobs are model values. No observed data is available for them.`]);
  }
  if (tribal) {
    notes.push(['Tribal ownership', 'The compact revenue share replaces the gaming tax. The gaming enterprise is on trust land, so the model includes no direct taxes on production for it. There is no range for jobs, because the Economic Census does not include most tribal casinos.']);
  }
  if (online) {
    notes.push(['Online operator', 'Operator filings cover multiple locations. The local production share is an assumption. Gaming taxes use full GGR. Enter in-state jobs and wages if available.']);
  }
  if (a.inputMode === 'total' && !online) {
    notes.push(['Total revenue only', 'The model uses the gambling coefficients for all of the total revenue. It calculates no gaming tax for this revenue. To use the correct industries for lodging, food and other revenue, enter revenue by department.']);
  }
  if (!online && a.inputMode === 'total' && Object.entries(a.known).some(([key,k]) => key !== 'total' && (k.jobs != null || k.wages != null)))
    notes.push(['Department observations retained', 'Total mode ignores departmental inputs. Enter whole-property observations to replace modeled values.']);
  const user = r.streams.filter((s) => s.impact.sources.jobs === 'user' || s.impact.sources.compensation === 'user');
  if (user.length) notes.push(['Observed data', `Observed jobs or wages replace the direct values of the model for: ${user.map((s) => s.label.toLowerCase()).join(', ')}.`]);
  if (!notes.length) return null;
  return <ul className="notes">{notes.map(([label, text]) => <li key={label}><strong>{label}.</strong> {text}</li>)}</ul>;
}

function EffectCells({ e, fmt }: { e: Effects; fmt: (n: number) => string }) {
  return (
    <>
      <td>{fmt(e.direct)}</td>
      <td>{fmt(e.indirect)}</td>
      <td>{fmt(e.induced)}</td>
      <td className="total">{fmt(e.total)}</td>
    </>
  );
}

export function ImpactTable({ t }: { t: Pick<ScenarioResult['totals'], 'jobs' | 'fte' | 'compensation' | 'gdp' | 'output'> }) {
  const rows: [string, Effects, (n: number) => string][] = [
    ['Jobs', t.jobs, jobs],
    ['Full-time equivalents', t.fte, jobs],
    ['Labor income', t.compensation, money],
    ['GDP (value added)', t.gdp, money],
    ['Output', t.output, money],
  ];
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr><th scope="col">Impact</th>{EFFECT_HEADS.map((h) => <th scope="col" key={h}>{h}</th>)}<th scope="col">Multiplier</th></tr>
        </thead>
        <tbody>
          {rows.map(([label, e, fmt]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <EffectCells e={e} fmt={fmt} />
              <td className="muted">{e.direct > 0 ? ratio(e.total / e.direct) : '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Streams({ r }: { r: ScenarioResult }) {
  if (r.streams.length < 2) return null;
  return (
    <section className="card">
      <h3>By revenue stream</h3>
      <div className="table-wrap">
        <table>
          <thead><tr><th scope="col">Stream</th><th scope="col">Revenue</th><th scope="col" className="left">Industry</th><th scope="col">Jobs</th><th scope="col">GDP</th><th scope="col">Labor income</th></tr></thead>
          <tbody>
            {r.streams.map((s) => (
              <tr key={s.key}>
                <th scope="row">{s.label}</th>
                <td>{money(s.revenue)}</td>
                <td className="muted left">{ACTIVITIES[s.activity].label} ({ACTIVITIES[s.activity].sector})</td>
                <td>{jobs(s.impact.jobs.total)}</td>
                <td>{money(s.impact.gdp.total)}</td>
                <td>{money(s.impact.compensation.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function FiscalTable({ fiscal, showGamingNote }: { fiscal: Fiscal; showGamingNote: boolean }) {
  const subtotal = (label: string, e: Effects, cls: string) => (
    <tr className={cls}><th scope="row">{label}</th><EffectCells e={e} fmt={money} /><td /></tr>
  );
  return (
    <>
      <div className="table-wrap">
        <table>
          <thead><tr><th scope="col">Tax</th>{EFFECT_HEADS.map((h) => <th scope="col" key={h}>{h}</th>)}<th scope="col" className="left">Level</th></tr></thead>
          <tbody>
            {fiscal.lines.map((l) => (
              <tr key={l.key}>
                <th scope="row">{l.label}{l.note && <span className="row-note">{l.note}</span>}</th>
                <EffectCells e={l} fmt={money} />
                <td className="muted left level">{l.level === 'federal' ? 'Federal' : l.level === 'all' ? 'All levels' : 'State and local'}</td>
              </tr>
            ))}
            {subtotal('State and local', fiscal.totals.stateLocal, 'subtotal')}
            {subtotal('Federal', fiscal.totals.federal, 'subtotal')}
            {subtotal('All taxes', fiscal.totals.all, 'grand')}
          </tbody>
        </table>
      </div>
      <p className="footnote">
        {showGamingNote && `For the gaming stream, the gaming tax replaces the gaming part of the direct taxes on production in the I-O model. The model keeps the other ${pct(NON_GAMING_TOPI_SHARE)} (property taxes and licenses). `}
        Payroll and income taxes use cash wages. Direct payroll and income taxes use each department’s average pay. Supplier and induced taxes use separate effect averages.
        {fiscal.incomeTaxMethod === 'per_worker' ? ' For income taxes, the model counts each job as a single filer at the average wage. It uses 2025 federal, state and typical local tax schedules.' : ''}
      </p>
    </>
  );
}

function Industries({ r, model }: { r: ScenarioResult; model: RegionalModel }) {
  const v = r.totals.rippleJobsByIndustry;
  const total = v.reduce((s, x) => s + x, 0);
  if (!(total > 0)) return null;
  const top = Array.from(v, (jobsN, i) => ({ i, jobsN, name: model.industries[i].name, code: model.industries[i].code }))
    .sort((x, y) => y.jobsN - x.jobsN)
    .slice(0, 10);
  const max = top[0].jobsN;
  const profiled = r.streams.some((s) => (s.activity === 'gambling' || s.activity === 'online') && s.revenue > 0);
  return (
    <section className="card">
      <h3>Supplier and induced jobs by industry</h3>
      <p className="card-sub">The ten largest of {model.industries.length} industries in {r.analysis.state}. Total: {jobs(total)} jobs.</p>
      <ol className="bars">
        {top.map((x) => (
          <li key={x.code}>
            <span className="bar-label">{x.name}</span>
            <span className="bar-track"><span className="bar" style={{ width: `${(100 * x.jobsN) / max}%` }} /></span>
            <span className="bar-value">{jobs(x.jobsN)}</span>
          </li>
        ))}
      </ol>
      {profiled && <p className="footnote">Gaming supply chains use the pattern of StateIO industry 713 (amusement, gambling and recreation), with ratios for the gambling industry.</p>}
      <IndustriesExplain r={r} model={model} top={top.map((x) => x.i)} />
    </section>
  );
}

function Net({ r }: { r: ScenarioResult }) {
  if (!r.net) return null;
  const t = r.net.totals;
  return (
    <section className="card">
      <h3>Net new impact</h3>
      <p className="card-sub">{pct(r.net.share)} of revenue is new to {r.analysis.state}. The tax lines above are gross values.</p>
      <div className="mini-stats">
        <Stat label="Net jobs" value={jobs(t.jobs.total)} />
        <Stat label="Net GDP" value={money(t.gdp.total)} />
        <Stat label="Net labor income" value={money(t.compensation.total)} />
        <Stat label="Net output" value={money(t.output.total)} />
      </div>
      <NetExplain r={r} />
    </section>
  );
}

function Construction({ r }: { r: ScenarioResult }) {
  const c = r.construction;
  if (!c) return null;
  return (
    <section className="card">
      <h3>Construction phase (one time)</h3>
      <p className="card-sub">{money(c.localSpend)} spent in the state, of a total of {money(c.cost)}, during {c.years} {c.years === 1 ? 'year' : 'years'}. Jobs are job-years.</p>
      <div className="mini-stats">
        <Stat label="Job-years" value={jobs(c.impact.jobs.total)} sub={`${jobs(c.annualJobs)} each year`} />
        <Stat label="GDP" value={money(c.impact.gdp.total)} />
        <Stat label="Labor income" value={money(c.impact.compensation.total)} />
        <Stat label="Tax revenue" value={money(c.fiscal.totals.all.total)} />
      </div>
      <ConstructionExplain r={r} />
    </section>
  );
}

export function ResultsView({ r, model }: { r: ScenarioResult; model: RegionalModel }) {
  const a = r.analysis;
  const title = a.name.trim() || `${PROPERTY_TYPES[a.propertyType].label}, ${a.state}`;
  if (r.streams.length === 0 && !r.gamingTax && r.construction) {
    // Construction only: no operating revenue was entered.
    return (
      <div className="results">
        <div className="results-head">
          <h2>{title}</h2>
          <p>Construction impact in {a.state}, in {r.dollarYear} dollars. Enter annual revenue to see the impact of operations.</p>
        </div>
        <Construction r={r} />
      </div>
    );
  }
  return (
    <div className="results">
      <div className="results-head">
        <h2>{title}</h2>
        <p>Annual impact in {a.state}, in {r.dollarYear} dollars. Supplier effects are purchases from industries in the state. Induced effects are household purchases from labor income.</p>
      </div>
      <Headline r={r} />
      <DefinitionsExplain />
      <Notes r={r} />
      <section className="card">
        <h3>Economic impact</h3>
        <ImpactTable t={r.totals} />
        <ImpactExplain r={r} />
      </section>
      <Streams r={r} />
      <section className="card">
        <h3>Tax revenue</h3>
        <FiscalTable fiscal={r.fiscal} showGamingNote={!!r.gamingTax && !r.gamingTax.tribal} />
        <FiscalExplain r={r} />
      </section>
      <Industries r={r} model={model} />
      <Net r={r} />
      <Construction r={r} />
    </div>
  );
}
