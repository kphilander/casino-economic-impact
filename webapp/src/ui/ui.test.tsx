/** Server-side render of each view for representative analyses. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { loadModel } from '../engine/data';
import { computeScenario, defaultAnalysis, type Analysis } from '../engine/scenario';
import { ResultsView } from './ResultsView';
import { SensitivityView } from './SensitivityView';
import { MethodView } from './MethodView';
import { InputsPanel } from './InputsPanel';
import { CompareView } from './CompareView';

const cases: [string, string, Analysis][] = [
  ['resort by department with modules', 'NV', {
    ...defaultAnalysis(),
    netImpact: { enabled: true, nonResidentShare: 50, recaptureShare: 10 },
    construction: { enabled: true, cost: 300, localShare: 60, years: 2 },
  }],
  ['tribal with a compact revenue share', 'OK', {
    ...defaultAnalysis(), state: 'Oklahoma', ownership: 'tribal',
    revenue: { gaming: 200, food: 20, lodging: null, other: null, total: null },
    gamingTax: { customRate: 0.06, slotSharePct: 70 },
  }],
  ['online sportsbook', 'NJ', {
    ...defaultAnalysis(), state: 'New Jersey', propertyType: 'ONLINE_SPORTSBOOK',
    revenue: { gaming: 150, food: null, lodging: null, other: null, total: null },
  }],
];

describe('views render', () => {
  for (const [name, abbrev, a] of cases) {
    test(name, async () => {
      const model = await loadModel(abbrev);
      const r = computeScenario(a, model)!;
      const results = renderToStaticMarkup(<ResultsView r={r} model={model} />);
      expect(results).toContain('Economic impact');
      expect(results).toContain('All taxes');
      expect(results).toContain('Supplier and induced jobs by industry');
      expect(results).toContain('How the model calculates this');
      expect(results).toContain('Leontief inverse');
      expect(results).toContain('Social Security');
      expect(results).toContain('What these values measure');
      if (r.payrollAdjustment) expect(results).toContain('<strong>Gaming-tax adjustment.</strong>');
      if (a.construction.enabled) expect(results).toContain('Job-years');
      if (a.netImpact.enabled) expect(results).toContain('Net new impact');
      if (a.ownership === 'tribal') expect(results).toContain('Tribal revenue share (compact)');
      expect(renderToStaticMarkup(<SensitivityView analysis={a} model={model} result={r} />)).toContain('Multi-year projection');
      const inputs = renderToStaticMarkup(<InputsPanel analysis={a} update={() => {}} result={r} />);
      expect(inputs).toContain('Annual revenue');
      expect(inputs).toContain('Reset all inputs');
      if (a.propertyType === '721120') expect(inputs).toContain('Total revenue: $');
    });
  }

  test('method and comparison views', async () => {
    const model = await loadModel('PA');
    const method = renderToStaticMarkup(<MethodView model={model} />);
    expect(method).toContain('Multipliers for Pennsylvania');
    expect(method).toContain('TwoRegion_Summary_ValueAdded_2019');
    expect(method).toContain('How the model calculates a result');
    expect(method).toContain('All 71 industries');
    const compare = renderToStaticMarkup(<CompareView scenarios={[]} onAdd={() => {}} onRemove={() => {}} onLoad={() => {}} />);
    expect(compare).toContain('There are no scenarios');
    const one = renderToStaticMarkup(<CompareView scenarios={[{ id: 's1', name: 'Base', analysis: defaultAnalysis() }]}
      onAdd={() => {}} onRemove={() => {}} onLoad={() => {}} onRename={() => {}} />);
    expect(one).toContain('Rename');
  });

  test('field help is behind an info button; warnings stay visible', () => {
    const a = defaultAnalysis();
    const html = renderToStaticMarkup(<InputsPanel analysis={a} update={() => {}} result={null} />);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toMatch(/<p class="hint" id="[^"]+" hidden="">The model uses the input-output tables/);
    const total = renderToStaticMarkup(<InputsPanel analysis={{ ...a, inputMode: 'total', revenue: { ...a.revenue, total: 100 } }} update={() => {}} result={null} />);
    expect(total).toMatch(/<p class="hint" id="[^"]+">The model uses the gambling coefficients for all of this revenue/);
    expect(total).toContain('<legend class="pair-label">');
  });

  test('the optional complimentaries section shows the gaming output it implies', () => {
    const a = defaultAnalysis();
    const empty = renderToStaticMarkup(<InputsPanel analysis={a} update={() => {}} result={null} />);
    expect(empty).toContain('Complimentaries (optional)');
    expect(empty).not.toContain('GGR less');
    const html = renderToStaticMarkup(<InputsPanel analysis={{ ...a, comps: { food: 10, lodging: 20, other: null } }} update={() => {}} result={null} />);
    expect(html).toContain('2 entered');
    expect(html).toContain('GGR less');
    const total = renderToStaticMarkup(<InputsPanel analysis={{ ...a, inputMode: 'total' }} update={() => {}} result={null} />);
    expect(total).not.toContain('Complimentaries (optional)');
  });
});

describe('edge cases of December 2026', () => {
  test('observed zero direct jobs with wages: the explainer names the BEA-ratio round', async () => {
    const model = await loadModel('NJ');
    const a: Analysis = {
      ...defaultAnalysis(), state: 'New Jersey', propertyType: 'ONLINE_CASINO',
      revenue: { gaming: 100, food: null, lodging: null, other: null, total: null },
      known: { ...defaultAnalysis().known, gaming: { jobs: 0, wages: 5 } },
    };
    const html = renderToStaticMarkup(<ResultsView r={computeScenario(a, model)!} model={model} />);
    expect(html).toContain('BEA ratio (wages but no jobs)');
    expect(html).toContain('A round with wages but no jobs has no average wage');
  });

  test('a zero-output gaming stream explains itself instead of revenue x coefficient', async () => {
    const model = await loadModel('PA');
    const a: Analysis = {
      ...defaultAnalysis(), state: 'Pennsylvania', propertyType: '713210',
      known: { ...defaultAnalysis().known, gaming: { jobs: 500, wages: null } },
      revenue: { gaming: 300, food: 20, lodging: null, other: 5, total: null }, comps: { food: 300, lodging: null, other: null },
    };
    const r = computeScenario(a, model)!;
    // The explainer shows the first stream, which is the zero-output gaming stream.
    expect(r.streams[0].revenue).toBe(0);
    const html = renderToStaticMarkup(<ResultsView r={r} model={model} />);
    expect(html).toContain('no output, because the complimentaries equal or exceed GGR');
    expect(html).toContain('Direct jobs are observed');
    // No national rate (tribal) with observed wages: direct jobs are zero, not the rate.
    const tribal = computeScenario({ ...a, ownership: 'tribal', known: { ...a.known, gaming: { jobs: null, wages: 20 } } }, model)!;
    const t = renderToStaticMarkup(<ResultsView r={tribal} model={model} />);
    expect(t).toContain('zero, because the stream has no output and no national rate applies');
    expect(t).not.toContain('the national rate on all of GGR');
  });

  test('construction alone renders the construction card only', async () => {
    const model = await loadModel('NV');
    const a: Analysis = {
      ...defaultAnalysis(), revenue: { gaming: null, food: null, lodging: null, other: null, total: null },
      construction: { enabled: true, cost: 100, localShare: 60, years: 2 },
    };
    const r = computeScenario(a, model)!;
    const html = renderToStaticMarkup(<ResultsView r={r} model={model} />);
    expect(html).toContain('Construction phase (one time)');
    expect(html).not.toContain('Economic impact');
  });
});

test('zero local production and construction only have usable result views', async () => {
  const model = await loadModel('NJ');
  const a: Analysis = { ...defaultAnalysis(), state: 'New Jersey', propertyType:'ONLINE_CASINO', onlineLocalPct:0 };
  const zero = computeScenario(a, model)!;
  const markup = renderToStaticMarkup(<ResultsView r={zero} model={model}/>);
  expect(markup).not.toMatch(/NaN|Infinity/);
  expect(markup).toContain('No local production');
  a.revenue.gaming = 0;
  a.construction = {enabled:true, cost:100, localShare:60, years:2};
  const build = computeScenario(a, model)!;
  expect(renderToStaticMarkup(<ResultsView r={build} model={model}/>)).toContain('Job-years');
});

describe('footer links', () => {
  test('the white paper link points to the PDF that the build serves', async () => {
    const { WHITE_PAPER_URL } = await import('../brand');
    const { existsSync } = await import('node:fs');
    expect(WHITE_PAPER_URL).toBe('/tools/economic-impact/GEMS-2026-Methodology.pdf');
    expect(existsSync(new URL('../../public/GEMS-2026-Methodology.pdf', import.meta.url))).toBe(true);
  });
});
