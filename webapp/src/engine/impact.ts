/**
 * Impact of one revenue stream: a response of the regional model scaled by
 * revenue, with the optional replacement of modeled labor by observed data and
 * the gaming-tax adjustment of direct compensation.
 */
import { EFFECTS, METRICS, type Effect, type Metric, type Response } from './io';

export interface Effects { direct: number; indirect: number; induced: number; total: number }

export const zeroEffects = (): Effects => ({ direct: 0, indirect: 0, induced: 0, total: 0 });

const effects = (direct: number, indirect: number, induced: number): Effects =>
  ({ direct, indirect, induced, total: direct + indirect + induced });

export const IMPACT_METRICS = ['output', 'gdp', 'compensation', 'cashWages', 'jobs', 'fte', 'topi'] as const;
export type ImpactMetric = (typeof IMPACT_METRICS)[number];

export interface JobsRange { direct: [number, number]; total: [number, number] }

/** What a stream impact was computed from, for display of the computation. */
export interface ImpactBasis {
  revenue: number;
  deflator: number;
  /** Response totals per $1M of revenue, before labor-data replacement and rescaling. */
  perMillion: Record<Metric, Record<Effect, number>>;
  cashShare: { direct: number; ripple: number };
  compensationFactor: number;
  jobsRangeRatios: { p05: number; p95: number } | null;
  directFtePerJob: number;
  knownJobs: number | null;
  knownWages: number | null;
  /** Direct jobs per $1M of 2023 revenue that replaced the coefficient, or null. */
  directJobsPerMillion: number | null;
  /** Revenue ($M) that the direct-jobs rate multiplies; the stream's revenue unless a different base was given. */
  directJobsRevenue: number;
}

export interface Impact extends Record<ImpactMetric, Effects> {
  sources: { jobs: 'model' | 'user' | 'rate'; compensation: 'model' | 'user' | 'adjusted' };
  /** Direct compensation before the gaming-tax adjustment, where one applies. */
  compensationAdjustment: { factor: number; modelDirect: number } | null;
  /** 90% predictive interval for direct and total jobs (model jobs only). */
  jobsRange: JobsRange | null;
  /** Factor applied to induced effects when direct compensation changes. */
  inducedScale: number;
  /** Supplier plus induced jobs by industry where they occur. */
  rippleJobsByIndustry: Float64Array;
  /** Supplier plus induced output ($M) by industry. */
  rippleOutputByIndustry: Float64Array;
  basis: ImpactBasis;
}

export interface StreamOptions {
  /** Converts analysis-year dollars to the 2023 dollars of the jobs satellite. */
  deflator: number;
  /** Observed direct jobs (filled jobs). */
  knownJobs?: number | null;
  /** Observed direct cash wages, $M. */
  knownWages?: number | null;
  /** QCEW-comparable wage share of compensation: own sector (direct) and all private (ripple). */
  cashShare: { direct: number; ripple: number };
  /** Multiplier on modeled direct compensation (gaming-tax adjustment); 1 = none. */
  compensationFactor?: number;
  /** 5th and 95th percentile ratios of true to modeled direct jobs, or null. */
  jobsRange?: { p05: number; p95: number } | null;
  /** FTEs per job of the direct workforce, for observed jobs. */
  directFtePerJob: number;
  /**
   * Direct jobs per $1M of 2023 revenue that replace the coefficient of the
   * response (the national casino gaming rate), or null.
   */
  directJobsPerMillion?: number | null;
  /**
   * Revenue ($M) that directJobsPerMillion applies to, when it is not the
   * stream's revenue. Used for a stand-alone casino with complimentaries: the
   * stream's output is GGR less the comps, but the rate was estimated on total
   * receipts, which behave like gross win.
   */
  directJobsRevenue?: number | null;
  /**
   * Keep the stream when revenue is zero if it still carries direct jobs of
   * the national rate (on a separate revenue base) or observed values: a
   * gaming stream whose GGR is all complimentaries.
   */
  keepWithoutOutput?: boolean;
}

/** An entered observation: zero counts (no in-state staff), null or a negative value does not. */
const observed = (v: number | null | undefined): v is number => v != null && Number.isFinite(v) && v >= 0;

export function streamImpact(response: Response, revenue: number, o: StreamOptions): Impact | null {
  const userJobs = observed(o.knownJobs);
  const jobsRate = !userJobs && o.directJobsPerMillion != null && o.directJobsPerMillion > 0 ? o.directJobsPerMillion : null;
  const rateRevenue = jobsRate != null && o.directJobsRevenue != null && o.directJobsRevenue > 0 ? o.directJobsRevenue : revenue;
  // A stream with no output of its own is kept only if it carries something:
  // the national rate's direct jobs on a separate revenue base (all of a
  // stand-alone casino's GGR), or observed jobs or wages.
  const carries = (jobsRate != null && rateRevenue > 0) || userJobs || observed(o.knownWages);
  if (!(revenue > 0) && !(revenue === 0 && o.keepWithoutOutput && carries)) return null;
  const t = Object.fromEntries(METRICS.map((m) => [m, Object.fromEntries(
    EFFECTS.map((e) => [e, response[m][e].reduce((s, v) => s + v, 0)]),
  ) as Record<Effect, number>])) as Record<Metric, Record<Effect, number>>;
  const per = (m: Metric, e: Effect) => revenue * t[m][e];
  const jobsDollars = revenue * o.deflator;

  // Direct compensation: observed cash wages grossed up to compensation, or
  // the modeled value with the gaming-tax adjustment, or the modeled value.
  const modelCompDirect = per('compensation', 'direct');
  const factor = o.compensationFactor ?? 1;
  let compDirect: number;
  let compSource: Impact['sources']['compensation'];
  if (observed(o.knownWages)) {
    compDirect = o.knownWages / o.cashShare.direct;
    compSource = 'user';
  } else if (factor !== 1 && modelCompDirect > 0) {
    compDirect = modelCompDirect * factor;
    compSource = 'adjusted';
  } else {
    compDirect = modelCompDirect;
    compSource = 'model';
  }
  const compIndirect = per('compensation', 'indirect');

  // Induced effects are proportional to the household income of the direct
  // and supplier rounds (Type I compensation). They are those of the revenue
  // that would produce this income with the response's labor shares, so a
  // change in direct compensation rescales them, also for a stream with no
  // output of its own.
  const typeIPerRevenue = t.compensation.direct + t.compensation.indirect;
  const inducedRevenue = compSource === 'model' || !(typeIPerRevenue > 0)
    ? revenue : (compDirect + compIndirect) / typeIPerRevenue;
  const inducedScale = compSource !== 'model' && revenue > 0 ? inducedRevenue / revenue : 1;
  const ind = (m: Metric) => inducedRevenue * t[m].induced;
  const compInduced = ind('compensation');

  const jobsDirect = userJobs ? o.knownJobs!
    : jobsRate != null ? rateRevenue * o.deflator * jobsRate
      : jobsDollars * t.jobs.direct;
  const jobsIndirect = jobsDollars * t.jobs.indirect;
  const jobsInduced = inducedRevenue * o.deflator * t.jobs.induced;
  const ripple = jobsIndirect + jobsInduced;
  const jobsRange: JobsRange | null = o.jobsRange && !userJobs && jobsDirect > 0 ? {
    direct: [jobsDirect * o.jobsRange.p05, jobsDirect * o.jobsRange.p95],
    total: [jobsDirect * o.jobsRange.p05 + ripple, jobsDirect * o.jobsRange.p95 + ripple],
  } : null;

  const rippleJobsByIndustry = response.jobs.indirect.map(
    (v, i) => jobsDollars * v + inducedRevenue * o.deflator * response.jobs.induced[i],
  );
  const rippleOutputByIndustry = response.output.indirect.map(
    (v, i) => revenue * v + inducedRevenue * response.output.induced[i],
  );

  return {
    output: effects(revenue, per('output', 'indirect'), ind('output')),
    gdp: effects(per('va', 'direct'), per('va', 'indirect'), ind('va')),
    compensation: effects(compDirect, compIndirect, compInduced),
    cashWages: effects(
      compSource === 'user' ? o.knownWages! : compDirect * o.cashShare.direct,
      compIndirect * o.cashShare.ripple,
      compInduced * o.cashShare.ripple,
    ),
    jobs: effects(jobsDirect, jobsIndirect, jobsInduced),
    fte: effects(
      userJobs || jobsRate != null ? jobsDirect * o.directFtePerJob : jobsDollars * t.fte.direct,
      jobsDollars * t.fte.indirect,
      inducedRevenue * o.deflator * t.fte.induced,
    ),
    topi: effects(per('topi', 'direct'), per('topi', 'indirect'), ind('topi')),
    sources: { jobs: userJobs ? 'user' : jobsRate != null ? 'rate' : 'model', compensation: compSource },
    compensationAdjustment: compSource === 'adjusted' ? { factor, modelDirect: modelCompDirect } : null,
    jobsRange,
    inducedScale,
    rippleJobsByIndustry,
    rippleOutputByIndustry,
    basis: {
      revenue, deflator: o.deflator, perMillion: t, cashShare: o.cashShare, compensationFactor: factor,
      jobsRangeRatios: o.jobsRange ?? null, directFtePerJob: o.directFtePerJob,
      knownJobs: userJobs ? o.knownJobs! : null, knownWages: compSource === 'user' ? o.knownWages! : null,
      directJobsPerMillion: jobsRate,
      directJobsRevenue: rateRevenue,
    },
  };
}

/** Sum impacts metric by metric. Ranges add, using point values where a stream has none. */
export function addImpacts(list: Impact[]): Omit<Impact, 'sources' | 'compensationAdjustment' | 'inducedScale' | 'basis'> {
  const out = Object.fromEntries(IMPACT_METRICS.map((m) => [m, zeroEffects()])) as Record<ImpactMetric, Effects>;
  for (const imp of list) {
    for (const m of IMPACT_METRICS) for (const e of [...EFFECTS, 'total'] as const) out[m][e] += imp[m][e];
  }
  const anyRange = list.some((i) => i.jobsRange);
  const jobsRange: JobsRange | null = anyRange ? list.reduce<JobsRange>((acc, i) => {
    const r = i.jobsRange ?? { direct: [i.jobs.direct, i.jobs.direct], total: [i.jobs.total, i.jobs.total] };
    return {
      direct: [acc.direct[0] + r.direct[0], acc.direct[1] + r.direct[1]],
      total: [acc.total[0] + r.total[0], acc.total[1] + r.total[1]],
    };
  }, { direct: [0, 0], total: [0, 0] }) : null;
  const n = list[0]?.rippleJobsByIndustry.length ?? 0;
  const rippleJobsByIndustry = new Float64Array(n);
  const rippleOutputByIndustry = new Float64Array(n);
  for (const imp of list) {
    imp.rippleJobsByIndustry.forEach((v, i) => { rippleJobsByIndustry[i] += v; });
    imp.rippleOutputByIndustry.forEach((v, i) => { rippleOutputByIndustry[i] += v; });
  }
  return { ...out, jobsRange, rippleJobsByIndustry, rippleOutputByIndustry };
}

/** Scale every additive metric by a share (net-impact module). */
export function scaleImpact<T extends Record<ImpactMetric, Effects>>(imp: T, share: number): Record<ImpactMetric, Effects> {
  return Object.fromEntries(IMPACT_METRICS.map((m) => [m, {
    direct: imp[m].direct * share, indirect: imp[m].indirect * share,
    induced: imp[m].induced * share, total: imp[m].total * share,
  }])) as Record<ImpactMetric, Effects>;
}
