import { HistoricalMobilityEngine } from './historicalMobility.ts'
import type { TemporalAnalytics, TemporalBucket } from '../types/predictive.ts'

export type TemporalAnalyticsConfig = {
  historyWindowMs: number
  minimumBucketSamples: number
  minimumDaysForWeekdayComparison: number
  minimumRepeatedHazardObservations: number
}

export const DEFAULT_TEMPORAL_ANALYTICS_CONFIG: TemporalAnalyticsConfig = {
  historyWindowMs: 7 * 24 * 60 * 60 * 1000,
  minimumBucketSamples: 6,
  minimumDaysForWeekdayComparison: 2,
  minimumRepeatedHazardObservations: 2,
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export class TemporalIntelligenceEngine {
  private readonly config: TemporalAnalyticsConfig

  constructor(config: Partial<TemporalAnalyticsConfig> = {}) {
    this.config = { ...DEFAULT_TEMPORAL_ANALYTICS_CONFIG, ...config }
    validateConfig(this.config)
  }

  analyze(history: HistoricalMobilityEngine, analyzedAt: number): TemporalAnalytics {
    if (!Number.isFinite(analyzedAt) || analyzedAt < 0) {
      throw new RangeError('Temporal analysis time must be a non-negative finite timestamp.')
    }
    const observations = history.getObservations(analyzedAt, this.config.historyWindowMs)
    const hazards = history.getHazardRecords(analyzedAt, this.config.historyWindowMs)
    const hourlyGroups = groupBy(observations, (item) => new Date(item.timestamp).getUTCHours())
    const dailyGroups = groupBy(observations, (item) => new Date(item.timestamp).getUTCDay())
    const hazardsByHour = groupBy(hazards, (item) => new Date(item.timestamp).getUTCHours())
    const hazardsByDay = groupBy(hazards, (item) => new Date(item.timestamp).getUTCDay())
    const hourlyPatterns = Array.from({ length: 24 }, (_, hour) =>
      buildBucket(
        hour,
        `${String(hour).padStart(2, '0')}:00 UTC`,
        hourlyGroups.get(hour) ?? [],
        this.config.minimumBucketSamples,
        hazardsByHour.get(hour)?.length ?? 0,
      ),
    )
    const dailyPatterns = DAY_NAMES.map((day, index) =>
      buildBucket(
        index,
        day,
        dailyGroups.get(index) ?? [],
        this.config.minimumBucketSamples,
        hazardsByDay.get(index)?.length ?? 0,
      ),
    )
    const weekdayRows = observations.filter((item) => {
      const day = new Date(item.timestamp).getUTCDay()
      return day !== 0 && day !== 6
    })
    const weekendRows = observations.filter((item) => {
      const day = new Date(item.timestamp).getUTCDay()
      return day === 0 || day === 6
    })
    const weekdayDays = new Set(weekdayRows.map((item) => utcDay(item.timestamp)))
    const weekendDays = new Set(weekendRows.map((item) => utcDay(item.timestamp)))
    const comparisonAvailable =
      weekdayDays.size >= this.config.minimumDaysForWeekdayComparison &&
      weekendDays.size >= this.config.minimumDaysForWeekdayComparison
    const weekdayTraffic = weekdayRows.filter((item) => item.congestionDataAvailable)
    const weekendTraffic = weekendRows.filter((item) => item.congestionDataAvailable)
    const peakHours = hourlyPatterns
      .filter((bucket) => bucket.sufficient && bucket.averageDensityVehiclesPerKm !== null)
      .sort((left, right) =>
        (right.averageDensityVehiclesPerKm ?? 0) - (left.averageDensityVehiclesPerKm ?? 0),
      )
      .slice(0, 3)
      .map((bucket) => bucket.key)
    const repeatedHazardHours = [...hazardsByHour.entries()]
      .filter(([, records]) => new Set(records.map((record) => record.id)).size >= this.config.minimumRepeatedHazardObservations)
      .map(([hour]) => hour)
      .sort((left, right) => left - right)
    const observedDays = new Set(observations.map((item) => utcDay(item.timestamp))).size
    const status = observations.length >= this.config.minimumBucketSamples ? 'available' : 'insufficient-data'
    const explanation = comparisonAvailable
      ? 'Hourly and weekday/weekend summaries use retained historical observations, grouped in UTC.'
      : `Weekday/weekend comparison is INSUFFICIENT DATA: it requires at least ${this.config.minimumDaysForWeekdayComparison} distinct observed weekdays and weekend days. Hourly bins are descriptive, not a seasonal model.`

    return {
      analyzedAt,
      status,
      hourlyPatterns,
      dailyPatterns,
      weekdayVsWeekend: {
        status: comparisonAvailable ? 'available' : 'insufficient-data',
        weekdayAverageSpeedKph: comparisonAvailable ? average(weekdayRows.map((item) => item.averageSpeedKph)) : null,
        weekendAverageSpeedKph: comparisonAvailable ? average(weekendRows.map((item) => item.averageSpeedKph)) : null,
        weekdayCongestionFrequency: comparisonAvailable && weekdayTraffic.length
          ? weekdayTraffic.filter((item) => item.isCongested).length / weekdayTraffic.length
          : null,
        weekendCongestionFrequency: comparisonAvailable && weekendTraffic.length
          ? weekendTraffic.filter((item) => item.isCongested).length / weekendTraffic.length
          : null,
        weekdayDistinctDays: weekdayDays.size,
        weekendDistinctDays: weekendDays.size,
      },
      peakHours,
      repeatedHazardHours,
      observedDays,
      explanation,
    }
  }
}

function buildBucket(
  key: number,
  label: string,
  rows: readonly { timestamp: number; averageSpeedKph: number; densityVehiclesPerKm: number; isCongested: boolean; congestionDataAvailable: boolean }[],
  minimumSamples: number,
  hazardObservations: number,
): TemporalBucket {
  const trafficRows = rows.filter((item) => item.congestionDataAvailable)
  return {
    key,
    label,
    sampleCount: rows.length,
    distinctDays: new Set(rows.map((item) => utcDay(item.timestamp))).size,
    averageSpeedKph: rows.length ? average(rows.map((item) => item.averageSpeedKph)) : null,
    averageDensityVehiclesPerKm: rows.length ? average(rows.map((item) => item.densityVehiclesPerKm)) : null,
    congestionFrequency: trafficRows.length
      ? trafficRows.filter((item) => item.isCongested).length / trafficRows.length
      : null,
    hazardObservations,
    sufficient: rows.length >= minimumSamples,
  }
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => number): Map<number, T[]> {
  const groups = new Map<number, T[]>()
  for (const item of items) {
    const key = keyOf(item)
    const group = groups.get(key) ?? []
    group.push(item)
    groups.set(key, group)
  }
  return groups
}

function validateConfig(config: TemporalAnalyticsConfig): void {
  if (
    !Number.isFinite(config.historyWindowMs) || config.historyWindowMs <= 0 ||
    !Number.isInteger(config.minimumBucketSamples) || config.minimumBucketSamples < 1 ||
    !Number.isInteger(config.minimumDaysForWeekdayComparison) || config.minimumDaysForWeekdayComparison < 1 ||
    !Number.isInteger(config.minimumRepeatedHazardObservations) || config.minimumRepeatedHazardObservations < 2
  ) {
    throw new RangeError('Temporal analytics configuration contains an invalid history window or sufficiency threshold.')
  }
}

function average(values: readonly number[]): number {
  return values.length ? values.reduce((total, value) => total + value, 0) / values.length : 0
}

function utcDay(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10)
}
