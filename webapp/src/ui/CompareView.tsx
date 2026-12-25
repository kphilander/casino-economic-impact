import { useState } from 'react';
import { computeScenario, PROPERTY_TYPES, type Analysis, type ScenarioResult } from '../engine/scenario';
import { useModels } from './useModels';
import { jobs, money, pct, signedPct } from './format';
import { LATEST_CPI_YEAR } from '../engine/prices';

export interface SavedScenario { id: string; name: string; analysis: Analysis }

const MAX = 4;

/** The inputs that most often differ between scenarios. */
function describe(a: Analysis): string {
  const tax = a.gamingTax.customRate != null ? `${pct(a.gamingTax.customRate)} ${a.ownership === 'tribal' ? 'revenue share' : 'tax'}` : 'statutory tax';
  return [a.ownership === 'tribal' ? 'Tribal' : PROPERTY_TYPES[a.propertyType].label, tax, `${a.dollarYear ?? LATEST_CPI_YEAR} $`].join(' · ');
}

const ROWS: [string, (r: ScenarioResult) => number, (n: number) => string][] = [
  ['Revenue modeled', (r) => r.streams.reduce((s, x) => s + x.revenue, 0), money],
  ['Jobs supported', (r) => r.totals.jobs.total, jobs],
  ['Direct jobs', (r) => r.totals.jobs.direct, jobs],
  ['GDP (value added)', (r) => r.totals.gdp.total, money],
  ['Labor income', (r) => r.totals.compensation.total, money],
  ['Output', (r) => r.totals.output.total, money],
  ['Gaming tax', (r) => r.gamingTax?.amount ?? 0, money],
  ['State and local taxes', (r) => r.fiscal.totals.stateLocal.total, money],
  ['All taxes', (r) => r.fiscal.totals.all.total, money],
];

export function CompareView(props: {
  scenarios: SavedScenario[];
  onAdd: () => void;
  onRemove: (id: string) => void;
  onLoad: (a: Analysis) => void;
  onRename?: (id: string, name: string) => void;
}) {
  const { scenarios } = props;
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const { models } = useModels(scenarios.map((s) => s.analysis.state));
  const results = scenarios.map((s) => {
    const m = models[s.analysis.state];
    return m ? computeScenario(s.analysis, m) : undefined;
  });
  const base = results[0];

  return (
    <div className="compare">
      <div className="view-head">
        <div>
          <h2>Compare scenarios</h2>
          <p>
            Add a maximum of {MAX} versions of the analysis. For example, use different states, tax rates or revenue. The first version is the baseline.
            The model calculates each scenario with the model of its state. The percentage below a value is its change from the baseline.
          </p>
        </div>
        <button type="button" className="btn primary" onClick={props.onAdd} disabled={scenarios.length >= MAX}>Add current analysis</button>
      </div>
      {scenarios.length === 0 ? (
        <p className="empty">There are no scenarios. Make an analysis, then add it here.</p>
      ) : (
        <div className="table-wrap">
          <table className="compare-table">
            <thead>
              <tr>
                <th scope="col">Metric</th>
                {scenarios.map((s, i) => (
                  <th scope="col" key={s.id}>
                    {editing?.id === s.id ? (
                      <form className="scn-rename" onSubmit={(e) => { e.preventDefault(); props.onRename?.(s.id, editing.name); setEditing(null); }}>
                        <input aria-label="Scenario name" value={editing.name} autoFocus
                          onChange={(e) => setEditing({ id: s.id, name: e.target.value })}
                          onKeyDown={(e) => { if (e.key === 'Escape') setEditing(null); }} />
                        <button type="submit" className="link">OK</button>
                      </form>
                    ) : (
                      <span className="scn-name">{i === 0 ? 'Baseline: ' : ''}{s.name}</span>
                    )}
                    <span className="scn-meta">{describe(s.analysis)}</span>
                    <span className="scn-actions">
                      <button type="button" className="link" onClick={() => props.onLoad(s.analysis)}>Load</button>
                      {props.onRename && <button type="button" className="link" onClick={() => setEditing({ id: s.id, name: s.name })}>Rename</button>}
                      <button type="button" className="link" onClick={() => props.onRemove(s.id)}>Remove</button>
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ROWS.map(([label, get, fmt]) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  {results.map((r, i) => {
                    if (r === undefined) return <td key={i} className="muted">…</td>;
                    if (r === null) return <td key={i} className="muted">no revenue</td>;
                    // Construction only: the rows are operating values, which it does not have.
                    if (r.streams.length === 0) return <td key={i} className="muted">construction only</td>;
                    const v = get(r);
                    const b = base && base.streams.length ? get(base) : 0;
                    return (
                      <td key={i}>
                        {fmt(v)}
                        {i > 0 && base && b !== 0 && <span className="delta">{signedPct(v / b - 1)}</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
