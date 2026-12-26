/**
 * Fiscal effects: non-duplicative tax lines by level of government.
 *
 * - The statutory gaming tax replaces the gaming share of the gaming stream's
 *   direct taxes on production and imports (TOPI). StateIO gives every state
 *   the national TOPI intensity of 713, so the gaming tax embedded in it is a
 *   national average unrelated to the state's own rate. Direct taxes on gaming
 *   = statutory gaming tax + nonGamingShare x modeled direct TOPI of the
 *   gaming stream (fiscalAssumptions.json). Supplier and induced TOPI are kept.
 * - Tribal gaming pays compact revenue sharing, not state gaming, sales or
 *   property taxes on trust land, so the gaming stream's direct TOPI is
 *   replaced entirely by the revenue share, if one is entered.
 * - Payroll and income taxes use estimated cash wages and filled jobs of each
 *   effect.
 */
import { EFFECTS, type Effect } from './io';
import type { Effects } from './impact';
import {
  incomeTax, payrollTax, type FederalPayroll, type IncomeTax, type IncomeTaxTables,
  type PayrollTax, type StatePayroll,
} from './tax';

/** 'all' is the fallback income-tax line, which cannot be divided by level; it is in neither subtotal. */
export type Level = 'federal' | 'state_local' | 'all';

export interface FiscalLine extends Effects {
  key: 'wager_excise' | 'gaming' | 'topi' | 'payroll_federal' | 'payroll_state' | 'income_federal' | 'income_state_local' | 'income_combined';
  label: string;
  level: Level;
  note: string | null;
}

export interface Fiscal {
  lines: FiscalLine[];
  totals: { all: Effects; federal: Effects; stateLocal: Effects };
  incomeTaxMethod: IncomeTax['method'];
  /** What the lines were computed from, for display of the computation. */
  basis: {
    effects: Record<Effect, { cashWages: number; jobs: number; payroll: PayrollTax; income: IncomeTax }>;
    topi: { modeledDirect: number; gamingStreamTopi: number; removed: number; retainedShare: number; tribal: boolean; replaced: boolean };
    statePayroll: StatePayroll | undefined;
    federalPayroll: FederalPayroll;
  };
}

export interface FiscalData {
  stateName: string;
  statePayroll: StatePayroll | undefined;
  federalPayroll: FederalPayroll;
  incomeTax: IncomeTaxTables;
  nonGamingShare: number;
}

export interface FiscalInput {
  sportsHandle?: number;
  directGroups?: { wages: number; jobs: number }[];
  cashWages: Effects;
  jobs: Effects;
  topi: Effects;
  /** Statutory gaming tax or compact revenue share, if any. */
  gamingTax?: { amount: number; effectiveRate: number } | null;
  /** Modeled direct TOPI of the stream the gaming tax applies to. */
  gamingStreamTopi?: number;
  tribal?: boolean;
}

function line(key: FiscalLine['key'], label: string, level: Level, v: Partial<Record<Effect, number>>, note: string | null = null): FiscalLine {
  const direct = v.direct ?? 0;
  const indirect = v.indirect ?? 0;
  const induced = v.induced ?? 0;
  return { key, label, level, direct, indirect, induced, total: direct + indirect + induced, note };
}

function sumLines(lines: FiscalLine[]): Effects {
  const out = { direct: 0, indirect: 0, induced: 0, total: 0 };
  for (const l of lines) for (const e of [...EFFECTS, 'total'] as const) out[e] += l[e];
  return out;
}

const pct = (r: number) => `${(r * 100).toFixed(1)}%`;

export function buildFiscal(input: FiscalInput, data: FiscalData): Fiscal {
  const { gamingTax = null, gamingStreamTopi = 0, tribal = false } = input;
  const lines: FiscalLine[] = [];
  let topiDirect = input.topi.direct;
  if (tribal) {
    topiDirect -= gamingStreamTopi;
    if (gamingTax) {
      lines.push(line('gaming', 'Tribal revenue share (compact)', 'state_local',
        { direct: gamingTax.amount }, `${pct(gamingTax.effectiveRate)} of GGR`));
    }
  } else if (gamingTax) {
    topiDirect -= (1 - data.nonGamingShare) * gamingStreamTopi;
    lines.push(line('gaming', 'Gaming tax (statutory, on GGR)', 'state_local',
      { direct: gamingTax.amount }, `${pct(gamingTax.effectiveRate)} effective rate`));
  }
  lines.push(line('topi', gamingTax ? 'Other taxes on production and imports' : 'Taxes on production and imports',
    'state_local', { direct: topiDirect, indirect: input.topi.indirect, induced: input.topi.induced },
    'I-O model values for sales, property, excise and license taxes. Most are state and local taxes.'));

  if (input.sportsHandle && input.sportsHandle > 0)
    lines.push(line('wager_excise', 'Federal wagering excise', 'federal',
      { direct: input.sportsHandle * 0.0025 }, '0.25% of authorized handle'));
  const payroll = {} as Record<Effect, PayrollTax>;
  const income = {} as Record<Effect, IncomeTax>;
  for (const e of EFFECTS) {
    payroll[e] = payrollTax(input.cashWages[e], input.jobs[e], data.statePayroll, data.federalPayroll);
    income[e] = incomeTax(input.cashWages[e], input.jobs[e], data.incomeTax, data.stateName, data.statePayroll);
  }
  // Calculate caps and brackets before aggregation. Per-worker figures are
  // weighted averages for display, never the tax base for another calculation.
  if (input.directGroups && input.directGroups.length > 1 && input.jobs.direct > 0) {
    const groups = input.directGroups.map(({ wages, jobs }) => ({
      p: payrollTax(wages, jobs, data.statePayroll, data.federalPayroll),
      i: incomeTax(wages, jobs, data.incomeTax, data.stateName, data.statePayroll),
    }));
    const sum = (f: (x: typeof groups[number]) => number) => groups.reduce((a, x) => a + f(x), 0);
    const p = payroll.direct;
    for (const k of ['federal','state','total','employer','employee'] as const)
      p[k] = sum(x => x.p[k]);
    for (const k of Object.keys(p.parts) as (keyof PayrollTax['parts'])[])
      p.parts[k] = sum(x => x.p.parts[k]);
    const i = income.direct;
    for (const k of ['federal','state','local','stateLocal','total'] as const)
      i[k] = sum(x => x.i[k]);
    for (const k of ['federal','state','local'] as const)
      i.perWorker[k] = i[k] * 1e6 / input.jobs.direct;
  }
  // The method is per worker if any round has jobs and wages to tax per
  // worker. A round with wages but no jobs (observed zero direct jobs with
  // observed wages) falls back to the BEA ratio; its tax is divided between
  // levels in the proportions of the per-worker rounds, so no tax is dropped
  // from the level subtotals.
  // If the per-worker rounds owe no income tax, there are no proportions, so
  // all rounds are reported on the BEA-ratio line instead.
  const fallback = EFFECTS.some(e => income[e].total - income[e].federal - income[e].stateLocal > 1e-12);
  const pw = EFFECTS.filter((e) => income[e].method === 'per_worker');
  const fed = pw.reduce((t, e) => t + income[e].federal, 0);
  const st = pw.reduce((t, e) => t + income[e].state, 0);
  const loc = pw.reduce((t, e) => t + income[e].local, 0);
  const all = fed + st + loc;
  const method: IncomeTax['method'] = pw.length && (!fallback || all > 0) ? 'per_worker'
    : fallback ? 'bea_ratio' : 'none';
  if (method === 'per_worker') {
    for (const e of EFFECTS) {
      const x = income[e];
      const missing = x.total - x.federal - x.stateLocal;
      if (missing <= 1e-12 || !all) continue;
      const state = x.state + missing * (st / all);
      const local = x.local + missing * (loc / all);
      const federal = x.federal + missing * (fed / all);
      const n = input.jobs[e];
      const perWorker = n > 0
        ? { federal: federal * 1e6 / n, state: state * 1e6 / n, local: local * 1e6 / n }
        : x.perWorker;
      income[e] = { ...x, federal, state, local, stateLocal: state + local, perWorker };
    }
  }
  const pick = <T, K extends keyof T>(o: Record<Effect, T>, k: K) =>
    Object.fromEntries(EFFECTS.map((e) => [e, o[e][k] as number])) as Record<Effect, number>;
  lines.push(line('payroll_federal', 'Federal payroll taxes (employer and employee FICA, FUTA)', 'federal', pick(payroll, 'federal')));
  lines.push(line('payroll_state', 'State payroll taxes (UI, SDI, PFML)', 'state_local', pick(payroll, 'state')));
  if (method === 'bea_ratio') {
    lines.push(line('income_combined', 'Household income taxes (BEA ratio)', 'all', pick(income, 'total'),
      'Federal, state and local taxes together: the BEA ratio of personal current taxes to wages'));
  } else {
    lines.push(line('income_federal', 'Federal income tax (households)', 'federal', pick(income, 'federal')));
    lines.push(line('income_state_local', 'State and local income tax (households)', 'state_local', pick(income, 'stateLocal')));
  }

  const kept = lines.filter((l) => l.key === 'gaming' || l.key === 'topi' || Math.abs(l.total) > 1e-12);
  return {
    lines: kept,
    totals: {
      all: sumLines(kept),
      federal: sumLines(kept.filter((l) => l.level === 'federal')),
      stateLocal: sumLines(kept.filter((l) => l.level === 'state_local')),
    },
    incomeTaxMethod: method,
    basis: {
      effects: Object.fromEntries(EFFECTS.map((e) => [e, {
        cashWages: input.cashWages[e], jobs: input.jobs[e], payroll: payroll[e], income: income[e],
      }])) as Fiscal['basis']['effects'],
      topi: {
        modeledDirect: input.topi.direct, gamingStreamTopi, removed: input.topi.direct - topiDirect,
        retainedShare: tribal ? 0 : data.nonGamingShare, tribal, replaced: tribal || !!gamingTax,
      },
      statePayroll: data.statePayroll,
      federalPayroll: data.federalPayroll,
    },
  };
}
