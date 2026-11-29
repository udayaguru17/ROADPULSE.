import { HistoricalMobilityEngine } from './historicalMobility.ts'
import type {
  CongestionLikelihood,
  HistoricalSegmentObservation,
  TrafficForecast,
} from '../types/predictive.ts'

export type TrafficForecastConfig = {
  historyWindowMs: number
  bucketDurationMs: number
  minimumBuckets: number
  minimumObservations: number
  smoothingAlpha: number
  minimumDensityVehiclesPerKm: number
  congestionSlowdownKph: number
  timeOfDayMinimumDays: number
  timeOfDayMinimumSamples: number
}

export const DEFAULT_TRAFFIC_FORECAST_CONFIG: TrafficForecastConfig = {
  historyWindowMs: 24 * 60 * 60 * 1000,
  bucketDurationMs: 60_000,
  minimumBuckets: 3,
  minimumObservations: 8,
  smoothingAlpha: 0.35,
  minimumDensityVehiclesPerKm: 5,
  congestionSlowdownKph: 10,
  timeOfDayMinimumDays: 2,
  timeOfDayMinimumSamples: 6,
}

type ForecastBucket = {
  startAt: number
  count: number
  averageSpeedKph: number
  averageBaselineSpeedKph: number
  averageDensity: number
  congestionSamples: number
  congestionCount: number
}

export class TrafficForecastEngine {
  private readonly config: TrafficForecastConfig

  constructor(config: Partial<TrafficForecastConfig> = {}) {
    this.config = { ...DEFAULT_TRAFFIC_FORECAST_CONFIG, ...config }
    validateConfig(this.config)
  }

  forecast(
    history: HistoricalMobilityEngine,
    analyzedAt: number,
    horizonMinutes = 15,
  ): TrafficForecast[] {
    if (!Number.isFinite(analyzedAt) || analyzedAt < 0 ||
      !Number.isFinite(horizonMinutes) || horizonMinutes <= 0 || horizonMinutes > 240) {
      throw new RangeError('Traffic forecasts require a valid timestamp and horizon from 0 to 240 minutes.')
    }
    const observations = history.getObservations(analyzedAt, this.config.historyWindowMs)
    const summaries = history.getSegmentSummaries(analyzedAt, this.config.historyWindowMs)
    const bySegment = groupBySegment(observations)
    return summaries.map((summary): TrafficForecast => {
      const rows = bySegment.get(summary.segmentId) ?? []
      const buckets = buildBuckets(rows, this.config.bucketDurationMs)
      const supportCount = rows.length
      const sufficient = summary.sufficient &&
        supportCount >= this.config.minimumObservations &&
        buckets.length >= this.config.minimumBuckets
      const timeOfDay = findTimeOfDayBaseline(
        observations,
        summary.routeId,
        analyzedAt,
        this.config.timeOfDayMinimumDays,
        this.config.timeOfDayMinimumSamples,
      )
      const routeBaseline = rows.length
        ? average(rows.map((item) => item.baselineSpeedKph))
        : summary.averageBaselineSpeedKph
      const baselineSpeedKph = timeOfDay?.speed ?? routeBaseline
      const baselineSource = timeOfDay ? 'time-of-day' as const : rows.length ? 'route-profile' as const : 'insufficient-data' as const

      if (!sufficient) {
        return {
          segmentId: summary.segmentId,
          routeId: summary.routeId,
          location: { ...summary.center },
          generatedAt: analyzedAt,
          horizonMinutes,
          targetAt: analyzedAt + horizonMinutes * 60_000,
          status: 'insufficient-data',
          expectedSpeedKph: null,
          baselineSpeedKph: baselineSource === 'insufficient-data' ? null : round(baselineSpeedKph, 1),
          expectedDensityVehiclesPerKm: null,
          baselineSource: baselineSource === 'insufficient-data' ? 'insufficient-data' : baselineSource,
          congestionLikelihood: 'insufficient-data',
          estimatedCongestionDurationMinutes: null,
          confidence: 'low',
          supportingObservations: supportCount,
          supportingBuckets: buckets.length,
          explanation: `INSUFFICIENT DATA: ${supportCount} observations across ${buckets.length} time buckets; at least ${this.config.minimumObservations} observations and ${this.config.minimumBuckets} buckets are required.`,
          limitations: 'Short simulation histories do not establish validated predictive accuracy. No external traffic feed or verified labels are connected.',
        }
      }

      const speedSeries = buckets.map((bucket) => bucket.averageSpeedKph)
      const densitySeries = buckets.map((bucket) => bucket.averageDensity)
      const movingSpeed = movingAverage(speedSeries, Math.min(5, speedSeries.length))
      const smoothedSpeed = exponentialSmooth(speedSeries, this.config.smoothingAlpha)
      const movingDensity = movingAverage(densitySeries, Math.min(5, densitySeries.length))
      const smoothedDensity = exponentialSmooth(densitySeries, this.config.smoothingAlpha)
      const expectedSpeedKph = Math.max(0, 0.65 * smoothedSpeed + 0.35 * movingSpeed)
      const expectedDensityVehiclesPerKm = Math.max(0, 0.65 * smoothedDensity + 0.35 * movingDensity)
      const likelihood = classifyCongestion(
        expectedSpeedKph,
        baselineSpeedKph,
        expectedDensityVehiclesPerKm,
        buckets,
        this.config,
      )
      const duration = estimateCongestionDuration(buckets, this.config.bucketDurationMs)
      const distinctDays = new Set(rows.map((row) => new Date(row.timestamp).toISOString().slice(0, 10))).size
      const confidence = forecastConfidence(buckets.length, distinctDays)
      const explanation =
        `Moving average and exponential smoothing (alpha ${this.config.smoothingAlpha}) estimate ${expectedSpeedKph.toFixed(1)} km/h at +${horizonMinutes} min versus a ${baselineSpeedKph.toFixed(1)} km/h ${baselineSource} baseline. ` +
        `Expected density is ${expectedDensityVehiclesPerKm.toFixed(1)} vehicles/km; congestion signal: ${likelihood}.`
      return {
        segmentId: summary.segmentId,
        routeId: summary.routeId,
        location: { ...summary.center },
        generatedAt: analyzedAt,
        horizonMinutes,
        targetAt: analyzedAt + horizonMinutes * 60_000,
        status: 'available',
        expectedSpeedKph: round(expectedSpeedKph, 1),
        baselineSpeedKph: round(baselineSpeedKph, 1),
        expectedDensityVehiclesPerKm: round(expectedDensityVehiclesPerKm, 1),
        baselineSource,
        congestionLikelihood: likelihood,
        estimatedCongestionDurationMinutes: duration,
        confidence,
        supportingObservations: supportCount,
        supportingBuckets: buckets.length,
        explanation,
        limitations: 'Statistical projection from a short simulated history, not a validated traffic model or live navigation estimate.',
      }
    }).sort((left, right) => {
      const likelihoodOrder: Record<CongestionLikelihood, number> = {
        likely: 0,
        watch: 1,
        unlikely: 2,
        'insufficient-data': 3,
      }
      return likelihoodOrder[left.congestionLikelihood] - likelihoodOrder[right.congestionLikelihood] ||
        left.segmentId.localeCompare(right.segmentId)
    })
  }
}

export function movingAverage(values: readonly number[], windowSize: number): number {
  if (!values.length || !Number.isInteger(windowSize) || windowSize < 1) {
    throw new RangeError('Moving average requires samples and a positive integer window.')
  }
  const selected = values.slice(-windowSize)
  return average(selected)
}

export function exponentialSmooth(values: readonly number[], alpha: number): number {
  if (!values.length || !Number.isFinite(alpha) || alpha <= 0 || alpha > 1 ||
    values.some((value) => !Number.isFinite(value))) {
    throw new RangeError('Exponential smoothing requires finite samples and alpha in (0, 1].')
  }
  return values.slice(1).reduce(
    (previous, current) => alpha * current + (1 - alpha) * previous,
    values[0],
  )
}

function classifyCongestion(
  expectedSpeed: number,
  baselineSpeed: number,
  expectedDensity: number,
  buckets: readonly ForecastBucket[],
  config: TrafficForecastConfig,
): TrafficForecast['congestionLikelihood'] {
  if (expectedDensity < config.minimumDensityVehiclesPerKm) return 'unlikely'
  const slowdown = baselineSpeed - expectedSpeed
  const recentCongestionRate = buckets.slice(-3).reduce(
    (total, bucket) => total + (bucket.congestionSamples ? bucket.congestionCount / bucket.congestionSamples : 0),
    0,
  ) / Math.min(3, buckets.length)
  if (slowdown >= config.congestionSlowdownKph && recentCongestionRate >= 1 / 3) return 'likely'
  if (slowdown >= config.congestionSlowdownKph / 2 || recentCongestionRate > 0) return 'watch'
  return 'unlikely'
}

function estimateCongestionDuration(
  buckets: readonly ForecastBucket[],
  bucketDurationMs: number,
): number | null {
  const durations: number[] = []
  let currentDuration = 0
  for (const bucket of buckets) {
    const congested = bucket.congestionSamples > 0 &&
      bucket.congestionCount / bucket.congestionSamples >= 0.5
    if (congested) currentDuration += bucketDurationMs
    else if (currentDuration > 0) {
      durations.push(currentDuration / 60_000)
      currentDuration = 0
    }
  }
  if (currentDuration > 0) durations.push(currentDuration / 60_000)
  if (durations.length < 3) return null
  return round(median(durations), 1)
}

function findTimeOfDayBaseline(
  observations: readonly HistoricalSegmentObservation[],
  routeId: string,
  analyzedAt: number,
  minimumDays: number,
  minimumSamples: number,
): { speed: number } | undefined {
  const targetHour = new Date(analyzedAt).getUTCHours()
  const candidates = observations.filter((item) =>
    item.routeId === routeId &&
    new Date(item.timestamp).getUTCHours() === targetHour &&
    utcDay(item.timestamp) !== utcDay(analyzedAt),
  )
  const distinctDays = new Set(candidates.map((item) => utcDay(item.timestamp)))
  if (distinctDays.size < minimumDays || candidates.length < minimumSamples) return undefined
  return { speed: average(candidates.map((item) => item.averageSpeedKph)) }
}

function buildBuckets(rows: readonly HistoricalSegmentObservation[], bucketDurationMs: number): ForecastBucket[] {
  const groups = new Map<number, HistoricalSegmentObservation[]>()
  for (const row of rows) {
    const bucket = Math.floor(row.timestamp / bucketDurationMs) * bucketDurationMs
    const group = groups.get(bucket) ?? []
    group.push(row)
    groups.set(bucket, group)
  }
  return [...groups.entries()].sort(([left], [right]) => left - right).map(([startAt, samples]) => {
    const trafficSamples = samples.filter((item) => item.congestionDataAvailable)
    return {
      startAt,
      count: samples.length,
      averageSpeedKph: average(samples.map((item) => item.averageSpeedKph)),
      averageBaselineSpeedKph: average(samples.map((item) => item.baselineSpeedKph)),
      averageDensity: average(samples.map((item) => item.densityVehiclesPerKm)),
      congestionSamples: trafficSamples.length,
      congestionCount: trafficSamples.filter((item) => item.isCongested).length,
    }
  })
}

function groupBySegment(rows: readonly HistoricalSegmentObservation[]): Map<string, HistoricalSegmentObservation[]> {
  const groups = new Map<string, HistoricalSegmentObservation[]>()
  for (const row of rows) {
    const group = groups.get(row.segmentId) ?? []
    group.push(row)
    groups.set(row.segmentId, group)
  }
  return groups
}

function forecastConfidence(bucketCount: number, distinctDays: number): TrafficForecast['confidence'] {
  if (bucketCount >= 20 && distinctDays >= 3) return 'high'
  if (bucketCount >= 8 && distinctDays >= 2) return 'medium'
  return 'low'
}

function validateConfig(config: TrafficForecastConfig): void {
  if (
    !Number.isFinite(config.historyWindowMs) || config.historyWindowMs <= 0 ||
    !Number.isFinite(config.bucketDurationMs) || config.bucketDurationMs <= 0 ||
    !Number.isInteger(config.minimumBuckets) || config.minimumBuckets < 1 ||
    !Number.isInteger(config.minimumObservations) || config.minimumObservations < 1 ||
    !Number.isFinite(config.smoothingAlpha) || config.smoothingAlpha <= 0 || config.smoothingAlpha > 1 ||
    !Number.isFinite(config.minimumDensityVehiclesPerKm) || config.minimumDensityVehiclesPerKm < 0 ||
    !Number.isFinite(config.congestionSlowdownKph) || config.congestionSlowdownKph <= 0 ||
    !Number.isInteger(config.timeOfDayMinimumDays) || config.timeOfDayMinimumDays < 2 ||
    !Number.isInteger(config.timeOfDayMinimumSamples) || config.timeOfDayMinimumSamples < 1
  ) {
    throw new RangeError('Traffic forecast configuration contains an invalid window, smoothing, or sufficiency threshold.')
  }
}

function average(values: readonly number[]): number {
  return values.length ? values.reduce((total, value) => total + value, 0) / values.length : 0
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function round(value: number, digits: number): number {
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}

function utcDay(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10)
}
