/**
 * One analysis, end to end: revenue streams -> regional impacts -> gaming tax
 * -> fiscal lines, plus the net-impact and construction modules. The results
 * view, scenario comparison and sensitivity analysis all call computeScenario,
 * so their numbers cannot diverge.
 */
import gamingTaxRates from '../data/gamingTaxRates.json';
import employmentTaxRates from '../data/employmentTaxRates.json';
import incomeTaxRates from '../data/incomeTaxRates.json';
import jobsRangeData from '../data/jobsRange.json';
import directJobsRateData from '../data/directJobsRate.json';
import fiscalAssumptions from '../data/fiscalAssumptions.json';
import wageBasisData from '../data/wageBasis.json';
import payrollAdjustmentData from '../data/payrollAdjustment.json';
import type { RegionalModel } from './io';
import type { InducedRule } from './profiles';
import { ACTIVITIES, activityResponse, directFtePerJob, type ActivityKey } from './activities';
import { addImpacts, scaleImpact, streamImpact, type Effects, type Impact, type ImpactMetric, type JobsRange } from './impact';
import { buildFiscal, type Fiscal, type FiscalData } from './fiscal';
import {
  gamingTaxSteps, hasGamingTax, taxRule, verticalSchedule,
  type FederalPayroll, type GamingVertical, type IncomeTaxTables, type StateGamingTax,
  type StatePayroll, type TaxRule, type TaxStep,
} from './tax';
import { CPI, deflator as deflatorFor, LATEST_CPI_YEAR } from './prices';

// ------------------------------------------------------------ inputs

export type PropertyType = '721120' | '713210' | '713290' | '722410' | 'ONLINE_CASINO' | 'ONLINE_SPORTSBOOK';

export const PROPERTY_TYPES: Record<PropertyType, { label: string; online: boolean; description: string }> = {
  '721120': { label: 'Resort with hotel and casino', online: false, description: 'Casino hotel (NAICS 721120)' },
  '713210': { label: 'Stand-alone casino', online: false, description: 'Casino without a hotel (NAICS 713210)' },
  '713290': { label: 'Slot parlor or bingo hall', online: false, description: 'Racino, slot parlor or bingo hall (NAICS 713290)' },
  '722410': { label: 'Bar or restaurant with slots', online: false, description: 'Video gaming terminals in bars and restaurants' },
  ONLINE_CASINO: { label: 'Online casino (iGaming)', online: true, description: 'Online casino gaming operator' },
  ONLINE_SPORTSBOOK: { label: 'Online sportsbook', online: true, description: 'Online sports betting operator' },
};

export const isOnline = (pt: PropertyType): boolean => PROPERTY_TYPES[pt].online;

export const DEPARTMENTS = ['gaming', 'food', 'lodging', 'other'] as const;
export type Department = (typeof DEPARTMENTS)[number];

export const DEPARTMENT_LABELS: Record<Department, string> = {
  gaming: 'Gaming (GGR)', food: 'Food and beverage', lodging: 'Lodging', other: 'Entertainment and other',
};

const DEPARTMENT_ACTIVITY: Record<Department, ActivityKey> = {
  gaming: 'gambling', food: 'food', lodging: 'lodging', other: 'other',
};

/** Observed values; null = not entered. Zero is an observation (e.g. no in-state staff). */
export interface KnownData { jobs: number | null; wages: number | null }

/** Departments that receive complimentaries (comped rooms, meals, drinks, shows). */
export const COMP_DEPARTMENTS = ['food', 'lodging', 'other'] as const;
export type CompDepartment = (typeof COMP_DEPARTMENTS)[number];

export interface Analysis {
  v: 3;
  state: string;
  name: string;
  propertyType: PropertyType;
  ownership: 'commercial' | 'tribal';
  inputMode: 'department' | 'total';
  /** Revenue in $M of the dollar year. */
  revenue: Record<Department | 'total', number | null>;
  /**
   * Observed direct jobs and cash wages ($M): by department in department
   * mode, and for the whole property ('total') in total mode.
   */
  known: Record<Department | 'total', KnownData>;
  onlineLocalPct?: number | null;
  sportsHandle?: number | null;
  mobileWagersM?: number | null;
  gamingTax: { customRate: number | null; slotSharePct: number };
  /**
   * Optional: retail value ($M) of complimentaries by receiving department,
   * included in gaming revenue (GGR). Empty = no reallocation.
   */
  comps: Record<CompDepartment, number | null>;
  /** Dollar year of the revenue inputs; null = latest complete CPI year. */
  dollarYear: number | null;
  netImpact: { enabled: boolean; nonResidentShare: number | null; recaptureShare: number };
  construction: { enabled: boolean; cost: number | null; localShare: number; years: number };
}

export const emptyComps = (): Record<CompDepartment, number | null> => ({ food: null, lodging: null, other: null });

export const emptyKnown = (): Record<Department | 'total', KnownData> => ({
  gaming: { jobs: null, wages: null }, food: { jobs: null, wages: null },
  lodging: { jobs: null, wages: null }, other: { jobs: null, wages: null },
  total: { jobs: null, wages: null },
});

export function defaultAnalysis(): Analysis {
  return {
    v: 3,
    state: 'Nevada',
    name: '',
    propertyType: '721120',
    ownership: 'commercial',
    inputMode: 'department',
    revenue: { gaming: 250, food: 40, lodging: 60, other: 10, total: null },
    known: emptyKnown(),
    gamingTax: { customRate: null, slotSharePct: 70 },
    comps: emptyComps(),
    dollarYear: null,
    netImpact: { enabled: false, nonResidentShare: null, recaptureShare: 0 },
    construction: { enabled: false, cost: null, localShare: 60, years: 2 },
  };
}

// ------------------------------------------------------------ reference data

export const GAMING_TAX = gamingTaxRates as unknown as { metadata: Record<string, unknown>; rates: Record<string, StateGamingTax> };
const EMPLOYMENT_TAX = employmentTaxRates as unknown as { federal: FederalPayroll; states: Record<string, StatePayroll> };
const INCOME_TAX = incomeTaxRates as unknown as IncomeTaxTables;

interface RangeEntry { label: string; n: number; biasFactor: number; pValueNoBias?: number; p05: number; p95: number }
export const JOBS_RANGES = jobsRangeData as unknown as { gamingDepartmentProxy: string; propertyTypes: Record<string, RangeEntry> };
export const WAGE_BASIS = wageBasisData as unknown as { sectors: Record<string, number>; private: number };
export const PAYROLL_ADJUSTMENT = payrollAdjustmentData as unknown as {
  slope: number; slopeSE: number; slopeCI95: [number, number]; n: number;
  leaveOneOutMAE: { before: number; after: number };
};
export const DIRECT_JOBS_RATE = directJobsRateData as unknown as {
  level: number; hotelTotalLevel: number; slope: number; slopeSE: number; n: number; states: number;
  leaveOneStateOutMAE: { stateCoefficient: number; nationalRate: number };
  propertyTypes: string[];
  ranges: Record<string, RangeEntry>;
};
export const NON_GAMING_TOPI_SHARE: number = fiscalAssumptions.gamingTopi.nonGamingShare;

export function fiscalDataFor(state: string): FiscalData {
  return {
    stateName: state,
    statePayroll: EMPLOYMENT_TAX.states[state],
    federalPayroll: EMPLOYMENT_TAX.federal,
    incomeTax: INCOME_TAX,
    nonGamingShare: NON_GAMING_TOPI_SHARE,
  };
}

// ------------------------------------------------------------ rules

type StreamKey = Department | 'total';

/**
 * Multiplier on direct compensation of a land-based gaming stream for the
 * gaming tax carried in its revenue: exp(-slope x rate). The slope comes from
 * the model's payroll share of casino revenue against the 2022 Economic
 * Census (payrollAdjustment.json); the operational intercept is set to zero.
 */
export function payrollFactor(rate: number, online: boolean, inputMode: Analysis['inputMode'], stream: StreamKey): number {
  if (!(rate > 0) || online) return 1;
  const gamingStream = stream === 'gaming' || (inputMode === 'total' && stream === 'total');
  return gamingStream ? Math.exp(-PAYROLL_ADJUSTMENT.slope * rate) : 1;
}

const isGamingStream = (inputMode: Analysis['inputMode'], stream: StreamKey): boolean =>
  stream === 'gaming' || (inputMode === 'total' && stream === 'total');

/**
 * Direct jobs per $1M of 2023 revenue for the gaming stream of a commercial
 * stand-alone casino or casino hotel: level x exp(-slope x rate), estimated on
 * 2022 Economic Census cells (directJobsRate.json). It replaces the state
 * gambling coefficient, which has no relation to observed jobs per revenue
 * dollar across states. Null for other streams and property types, which keep
 * the coefficient.
 */
export function directJobsRate(rate: number, pt: PropertyType, ownership: Analysis['ownership'], inputMode: Analysis['inputMode'], stream: StreamKey): number | null {
  if (ownership === 'tribal' || !DIRECT_JOBS_RATE.propertyTypes.includes(pt) || (pt !== '713210' && !isGamingStream(inputMode, stream))) return null;
  const level = pt === '721120' && inputMode === 'total' ? DIRECT_JOBS_RATE.hotelTotalLevel : DIRECT_JOBS_RATE.level;
  return level * Math.exp(-DIRECT_JOBS_RATE.slope * Math.max(0, rate || 0));
}

/**
 * Direct-jobs predictive range for a stream. Streams on the national gaming
 * rate use its ranges (directJobsRate.json): the property type's range in
 * total mode, the gaming-department range in department mode. Slot parlors
 * keep the range of the state coefficient (jobsRange.json). None for bars
 * with slots in total mode, tribal properties, online operators or other
 * departments.
 */
export function jobsRangeFor(pt: PropertyType, ownership: Analysis['ownership'], inputMode: Analysis['inputMode'], stream: StreamKey): { p05: number; p95: number } | null {
  if (ownership === 'tribal' || isOnline(pt) || pt === '722410') return null;
  if (DIRECT_JOBS_RATE.propertyTypes.includes(pt)) {
    if (pt === '713210' || (inputMode === 'total' && stream === 'total')) return DIRECT_JOBS_RATE.ranges[pt] ?? null;
    return stream === 'gaming' ? DIRECT_JOBS_RATE.ranges.gamingDepartment : null;
  }
  return coefficientRangeFor(pt, ownership, inputMode, stream);
}

/** Predictive range of direct jobs from the state gambling coefficient (jobsRange.json). */
export function coefficientRangeFor(pt: PropertyType, ownership: Analysis['ownership'], inputMode: Analysis['inputMode'], stream: StreamKey): { p05: number; p95: number } | null {
  if (ownership === 'tribal' || isOnline(pt) || pt === '722410') return null;
  const types = JOBS_RANGES.propertyTypes;
  if (inputMode === 'total' && stream === 'total') return types[pt] ?? null;
  if (stream === 'gaming') return types[pt === '713290' ? '713290' : JOBS_RANGES.gamingDepartmentProxy] ?? null;
  return null;
}

/** Share of revenue that is new to the state: visitors plus recaptured resident play. */
export function netShare(n: Analysis['netImpact']): number | null {
  if (!n.enabled) return null;
  const clamp = (v: number | null) => Math.min(100, Math.max(0, Number(v) || 0)) / 100;
  const nonRes = clamp(n.nonResidentShare);
  return nonRes + (1 - nonRes) * clamp(n.recaptureShare);
}

// ------------------------------------------------------------ result

export interface Stream {
  key: StreamKey;
  label: string;
  activity: ActivityKey;
  revenue: number;
  impact: Impact;
}

export type Totals = Record<ImpactMetric, Effects> & { jobsRange: JobsRange | null; rippleJobsByIndustry: Float64Array; rippleOutputByIndustry: Float64Array };

export interface GamingTaxResult {
  amount: number;
  effectiveRate: number;
  ggr: number;
  rule: TaxRule;
  /** The computation, band by band; amount is their sum. */
  steps: TaxStep[];
  tribal: boolean;
}

/**
 * Direct accounts of the gaming stream ($M). Direct value added has the
 * national composition in every state, while the gaming tax is the state's
 * own. Implied surplus = value added - compensation - gaming tax (or revenue
 * share) - retained other taxes on production. A negative value means the
 * state's tax is too high for the national cost structure: direct GDP is too
 * low or supplier purchases are too high for this property.
 */
export interface GamingAccounts {
  revenue: number;
  valueAdded: number;
  compensation: number;
  gamingTax: number;
  otherTopi: number;
  impliedSurplus: number;
}

export interface ConstructionResult {
  cost: number;
  localSpend: number;
  years: number;
  impact: Impact;
  fiscal: Fiscal;
  annualJobs: number;
}

export interface ScenarioResult {
  analysis: Analysis;
  dollarYear: number;
  deflator: number;
  streams: Stream[];
  totals: Totals;
  gamingTax: GamingTaxResult | null;
  /** Rate used by the payroll adjustment, where it comes from, and the change in direct compensation. */
  payrollAdjustment: { rate: number; rateSource: 'computed' | 'custom' | 'blended'; factor: number; directChange: number } | null;
  /** The national gaming rate that replaced the state jobs coefficient, where it applies. */
  directJobsRate: { rate: number; rateSource: 'computed' | 'custom' | 'blended'; perMillion: number; stateCoefficient: number } | null;
  fiscal: Fiscal;
  /** Accounts of the taxed gaming stream; implied surplus is negative where they exceed its value added. */
  gamingAccounts: GamingAccounts | null;
  net: { share: number; totals: Record<ImpactMetric, Effects> } | null;
  construction: ConstructionResult | null;
  stateTax: StateGamingTax | undefined;
}

function vertical(pt: PropertyType): GamingVertical {
  if (pt === 'ONLINE_CASINO') return 'igaming';
  if (pt === 'ONLINE_SPORTSBOOK') return 'sports';
  return 'land';
}

const positive = (v: number | null | undefined): number => (v != null && v > 0 ? v : 0);

export interface CompsApplied {
  /** Comped value moved out of the gaming stream into each department, $M. */
  byDepartment: Record<CompDepartment, number>;
  total: number;
  /** Factor applied to the entered values; below 1 only when they exceed GGR. */
  scale: number;
}

/**
 * Complimentaries that move from the gaming stream to the departments that
 * provide them. GGR includes the retail value of comped rooms, food, beverage
 * and other items; when the user enters that value, the gaming stream's output
 * is GGR less the comps and each department's output is its cash revenue plus
 * its comps. The gaming tax stays on GGR. Applies only to land-based revenue
 * entered by department; the entered values are scaled down if they exceed GGR.
 * Null when nothing moves, so results are the same as without the input.
 */
export function compsApplied(a: Analysis): CompsApplied | null {
  if (a.inputMode !== 'department' || isOnline(a.propertyType)) return null;
  const entered = COMP_DEPARTMENTS.reduce((s, d) => s + positive(a.comps?.[d]), 0);
  const ggr = positive(a.revenue.gaming);
  if (!(entered > 0) || !(ggr > 0)) return null;
  const scale = Math.min(1, ggr / entered);
  const byDepartment = Object.fromEntries(COMP_DEPARTMENTS.map((d) => [d, positive(a.comps[d]) * scale])) as Record<CompDepartment, number>;
  return { byDepartment, total: entered * scale, scale };
}

export interface ScenarioOptions {
  /**
   * 'coefficient' keeps the state gambling jobs coefficient for all streams
   * (the model before the national gaming rate of November 2026).
   */
  directJobs?: 'rate' | 'coefficient';
  /**
   * 'supplier' scales the induced effects of the gambling and online profiles
   * by each metric's supplier-side ratio (the model before December 2026);
   * for regression tests only.
   */
  induced?: InducedRule;
}

export function propertySchedule(state: StateGamingTax | undefined, pt: PropertyType) {
  if (state?.abbrev === 'MA' && pt === '713290')
    return { flatRate: 0.49, description: 'Category 2 slots pay 40% plus a 9% assessment. Use a custom rate for another license.' };
  if (state?.abbrev === 'IL' && pt === '722410')
    return { flatRate: 0.35, description: 'Illinois video gaming terminals pay 35% of net terminal income. Enter net terminal income as gaming revenue.' };
  return verticalSchedule(state, vertical(pt));
}

export function computeScenario(a: Analysis, model: RegionalModel, options: ScenarioOptions = {}): ScenarioResult | null {
  const useRate = options.directJobs !== 'coefficient';
  const online = isOnline(a.propertyType);
  const tribal = a.ownership === 'tribal' && !online;
  const dollarYear = a.dollarYear && CPI[a.dollarYear] ? a.dollarYear : LATEST_CPI_YEAR;
  const deflator = deflatorFor(dollarYear);
  const stateTax = GAMING_TAX.rates[a.state];
  const v = vertical(a.propertyType);

  // Gaming tax on GGR. A land-based total-revenue input may include rooms,
  // food and other revenue, so it is never taxed as GGR.
  const ggr = a.inputMode === 'total' ? (online ? positive(a.revenue.total) : 0) : positive(a.revenue.gaming);
  const custom = a.gamingTax.customRate;
  const handle = v === 'sports' ? positive(a.sportsHandle) ||
    (stateTax?.sportsBetting?.assumedHold ? ggr / stateTax.sportsBetting.assumedHold : 0) : 0;
  let gamingTax: GamingTaxResult | null = null;
  if ((tribal ? custom != null : hasGamingTax(stateTax, v) || custom != null) && ggr > 0) {
    const schedule = propertySchedule(stateTax, a.propertyType);
    const rule = taxRule(schedule?.handleRate && handle > 0
      ? { ...schedule, assumedHold: ggr / handle } : schedule, custom, a.gamingTax.slotSharePct);
    const steps = gamingTaxSteps(ggr, rule);
    if (v === 'sports' && stateTax?.abbrev === 'IL' && custom == null && positive(a.mobileWagersM)) {
      const count = positive(a.mobileWagersM);
      for (const [from, base, rate] of [[0, Math.min(20, count), 0.25], [20, Math.max(0, count - 20), 0.50]]) {
        if (base > 0) steps.push({ part: 'wagers', from, to: from ? null : 20, base, rate, tax: base * rate });
      }
    }
    const amount = steps.reduce((s, x) => s + x.tax, 0);
    gamingTax = { amount, effectiveRate: amount / ggr, ggr, rule, steps, tribal };
  }
  // Fit uses one state covariate per year, not the marginal property tax schedule.
  // Explicit overrides remain available for counterfactual tax scenarios.
  const fitted = !tribal && DIRECT_JOBS_RATE.propertyTypes.includes(a.propertyType);
  const rateSource = custom != null ? 'custom' : fitted || !gamingTax ? 'blended' : 'computed';
  const taxRate = custom ?? (!fitted && gamingTax ? gamingTax.effectiveRate
    : !online && !tribal && stateTax?.hasCommercial ? stateTax.effectiveRate ?? 0 : 0);

  const plan: { key: StreamKey; label: string; activity: ActivityKey; revenue: number; known: KnownData }[] = [];
  // Whether complimentaries moved out of the gaming stream; if they took all of
  // GGR, the stream has no output but can still carry direct jobs or observed values.
  let compsMoved = false;
  if (a.inputMode === 'total') {
    // Only a whole-property observation replaces the whole property's direct
    // values; departmental values entered in department mode do not.
    plan.push({
      key: 'total', label: PROPERTY_TYPES[a.propertyType].label, activity: online ? 'online' : 'gambling',
      revenue: positive(a.revenue.total), known: a.known.total ?? { jobs: null, wages: null },
    });
  } else if (online) {
    plan.push({
      key: 'gaming', label: a.propertyType === 'ONLINE_SPORTSBOOK' ? 'Sports betting GGR' : 'Online GGR',
      activity: 'online', revenue: positive(a.revenue.gaming), known: a.known.gaming,
    });
  } else {
    // Optional complimentaries: out of the gaming stream, into the departments that provide them.
    const comps = compsApplied(a);
    compsMoved = comps != null;
    const moved = (d: Department): number =>
      !comps ? 0 : d === 'gaming' ? -comps.total : comps.byDepartment[d as CompDepartment];
    for (const d of DEPARTMENTS) {
      plan.push({ key: d, label: DEPARTMENT_LABELS[d], activity: DEPARTMENT_ACTIVITY[d], revenue: Math.max(0, positive(a.revenue[d]) + moved(d)), known: a.known[d] });
    }
  }

  const local = online ? Math.max(0, Math.min(a.onlineLocalPct ?? 100, 100)) / 100 : 1;
  // When some departments report jobs, keep the remaining estimated jobs
  // on cash receipts so that internal transfers cannot add workers.
  const mixed = useRate && a.propertyType === '713210' && !tribal && DEPARTMENTS.some(d => a.known[d].jobs != null);
  const streams: Stream[] = [];
  for (const p of plan) {
    // Preserve gaming observations even if comps exhaust GGR.
    const keepWithoutOutput = p.key === 'gaming' && compsMoved;
    if (!(p.revenue > 0) && !keepWithoutOutput) continue;
    const impact = streamImpact(activityResponse(model, p.activity, options.induced), p.revenue * local, {
      deflator,
      knownJobs: p.known.jobs,
      knownWages: p.known.wages ?? (p.known.jobs === 0 ? 0 : null),
      // Own-sector wage share for direct effects (all-private for online
      // operators); all-private for supplier and induced effects.
      cashShare: { direct: WAGE_BASIS.sectors[ACTIVITIES[p.activity].sector] ?? WAGE_BASIS.private, ripple: WAGE_BASIS.private },
      compensationFactor: payrollFactor(taxRate, online, a.inputMode, p.key),
      jobsRange: (useRate ? jobsRangeFor : coefficientRangeFor)(a.propertyType, tribal ? 'tribal' : 'commercial', a.inputMode, p.key),
      directFtePerJob: directFtePerJob(model, p.activity),
      directJobsPerMillion: useRate ? directJobsRate(taxRate, a.propertyType, tribal ? 'tribal' : 'commercial', a.inputMode, p.key) : null,
      directJobsRevenue: mixed && p.key !== 'total' ? positive(a.revenue[p.key]) : null,
      keepWithoutOutput,
    });
    if (impact) streams.push({ key: p.key, label: p.label, activity: p.activity, revenue: impact.basis.revenue, impact });
  }
  const c = a.construction;
  const localSpend = positive(c.cost) * Math.min(100, Math.max(0, c.localShare ?? 100)) / 100;
  const hasConstruction = c.enabled && localSpend > 0;
  // Construction alone is a result; only an analysis with neither is empty.
  if (streams.length === 0 && !hasConstruction && !(online && ggr > 0)) return null;

  const totals = addImpacts(streams.map((s) => s.impact), model.n) as Totals;
  const adjusted = streams.filter((s) => s.impact.compensationAdjustment);
  const payrollAdjustment = adjusted.length ? {
    rate: taxRate,
    rateSource: rateSource as 'computed' | 'custom' | 'blended',
    factor: adjusted[0].impact.compensationAdjustment!.factor,
    directChange: adjusted.reduce((s, x) => s + x.impact.compensation.direct - x.impact.compensationAdjustment!.modelDirect, 0),
  } : null;

  const rated = streams.find((s) => s.impact.sources.jobs === 'rate');
  const jobsRateSummary = rated ? {
    rate: Math.max(0, taxRate), rateSource: rateSource as 'computed' | 'custom' | 'blended',
    perMillion: rated.impact.basis.directJobsPerMillion!, stateCoefficient: rated.impact.basis.perMillion.jobs.direct,
  } : null;

  // The gaming tax replaces direct TOPI of the stream it is levied on. For a
  // tribal property entered as total revenue, that is the whole enterprise.
  const gamingStream = streams.find((s) => s.key === 'gaming' || ((online || tribal) && s.key === 'total'));
  const fiscalData = fiscalDataFor(a.state);
  const fiscal = buildFiscal({
    cashWages: totals.cashWages, jobs: totals.jobs, topi: totals.topi,
    directGroups: streams.map(({ impact }) => ({ wages: impact.cashWages.direct, jobs: impact.jobs.direct })),
    sportsHandle: ggr > 0 ? handle : 0,
    gamingTax, tribal,
    gamingStreamTopi: (gamingTax || tribal) && gamingStream ? gamingStream.impact.topi.direct : 0,
  }, fiscalData);

  let gamingAccounts: GamingAccounts | null = null;
  if (gamingTax && gamingStream && gamingStream.revenue > 0) {
    const g = gamingStream.impact;
    const otherTopi = tribal ? 0 : NON_GAMING_TOPI_SHARE * g.topi.direct;
    gamingAccounts = {
      revenue: gamingStream.revenue, valueAdded: g.gdp.direct, compensation: g.compensation.direct,
      gamingTax: gamingTax.amount, otherTopi,
      impliedSurplus: g.gdp.direct - g.compensation.direct - gamingTax.amount - otherTopi,
    };
  }

  const share = netShare(a.netImpact);
  const net = share != null ? { share, totals: scaleImpact(totals, share) } : null;

  let construction: ConstructionResult | null = null;
  if (hasConstruction) {
    const impact = streamImpact(activityResponse(model, 'construction'), localSpend, {
      deflator,
      cashShare: { direct: WAGE_BASIS.sectors['23'] ?? WAGE_BASIS.private, ripple: WAGE_BASIS.private },
      directFtePerJob: directFtePerJob(model, 'construction'),
    })!;
    const years = Math.max(1, Number(c.years) || 1);
    construction = {
      cost: positive(c.cost), localSpend, years, impact,
      fiscal: buildFiscal({ cashWages: impact.cashWages, jobs: impact.jobs, topi: impact.topi }, fiscalData),
      annualJobs: impact.jobs.total / years,
    };
  }

  return {
    analysis: a, dollarYear, deflator, streams, totals, gamingTax, payrollAdjustment, directJobsRate: jobsRateSummary,
    fiscal, gamingAccounts, net, construction, stateTax,
  };
}

export interface Headline {
  output: number;
  gdp: number;
  jobs: number;
  compensation: number;
  gamingTax: number;
  totalTax: number;
}

export function headline(r: ScenarioResult): Headline {
  return {
    output: r.totals.output.total,
    gdp: r.totals.gdp.total,
    jobs: r.totals.jobs.total,
    compensation: r.totals.compensation.total,
    gamingTax: r.gamingTax?.amount ?? 0,
    totalTax: r.fiscal.totals.all.total,
  };
}
