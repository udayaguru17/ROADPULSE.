import { distanceBetweenMeters } from './geofencing.ts'
import { HistoricalMobilityEngine } from './historicalMobility.ts'
import type { HazardCluster } from '../types/mobility.ts'
import type {
  ForecastConfidence,
  HistoricalSegmentSummary,
  RoadRiskForecast,
  TrafficForecast,
} from '../types/predictive.ts'

export type RoadRiskForecastConfig = {
  historyWindowMs: number
  minimumObservations: number
  behaviorRateAtMaximumRisk: number
  hazardCountAtMaximumRisk: number
  activeHazardDistanceMeters: number
}

export const DEFAULT_ROAD_RISK_CONFIG: RoadRiskForecastConfig = {
  historyWindowMs: 24 * 60 * 60 * 1000,
  minimumObservations: 6,
  behaviorRateAtMaximumRisk: 0.03,
  hazardCountAtMaximumRisk: 5,
  activeHazardDistanceMeters: 200,
}

const ABNORMAL_EVENT_TYPES = new Set(['harsh-braking', 'sudden-acceleration', 'sharp-turn'])

export class RoadRiskForecastEngine {
  private readonly config: RoadRiskForecastConfig

  constructor(config: Partial<RoadRiskForecastConfig> = {}) {
    this.config = { ...DEFAULT_ROAD_RISK_CONFIG, ...config }
    validateConfig(this.config)
  }

  forecast(
    history: HistoricalMobilityEngine,
    trafficForecasts: readonly TrafficForecast[],
    activeHazards: readonly HazardCluster[],
    analyzedAt: number,
    horizonMinutes = 15,
  ): RoadRiskForecast[] {
    if (!Number.isFinite(analyzedAt) || analyzedAt < 0 ||
      !Number.isFinite(horizonMinutes) || horizonMinutes <= 0) {
      throw new RangeError('Road-risk forecasts require a valid timestamp and positive horizon.')
    }
    const summaries = history.getSegmentSummaries(analyzedAt, this.config.historyWindowMs)
    const forecastBySegment = new Map(trafficForecasts.map((forecast) => [forecast.segmentId, forecast]))
    return summaries.map((summary): RoadRiskForecast => {
      const trafficForecast = forecastBySegment.get(summary.segmentId)
      const nearbyHazards = activeHazards.filter((cluster) =>
        distanceBetweenMeters(summary.center, cluster.center) <=
          Math.max(this.config.activeHazardDistanceMeters, cluster.radiusMeters),
      )
      const abnormalEventCount = Object.entries(summary.behaviorEventsByType)
        .filter(([type]) => ABNORMAL_EVENT_TYPES.has(type))
        .reduce((total, [, count]) => total + (count ?? 0), 0)
      const evidence = [
        `${abnormalEventCount} historical harsh-braking, acceleration, or sharp-turn observations`,
        `${summary.congestionFrequency === null ? 'No congestion baseline' : `${Math.round(summary.congestionFrequency * 100)}% historical congestion frequency`}`,
        `${summary.hazardObservationCount} repeated hazard observations mapped to this road segment`,
        ...(nearbyHazards.length ? [`${nearbyHazards.length} active possible/suspected hazard cluster(s) nearby`] : []),
        ...(trafficForecast?.status === 'available' && trafficForecast.congestionLikelihood !== 'unlikely'
          ? [`Traffic forecast indicates ${trafficForecast.congestionLikelihood} congestion`]
          : []),
      ]

      if (!summary.sufficient || summary.sampleCount < this.config.minimumObservations) {
        return {
          segmentId: summary.segmentId,
          routeId: summary.routeId,
          location: { ...summary.center },
          generatedAt: analyzedAt,
          horizonMinutes,
          status: 'insufficient-data',
          historicalRiskScore: null,
          predictedRiskScore: null,
          riskCategory: 'insufficient-data',
          confidence: 'low',
          supportingObservations: summary.sampleCount,
          behaviorEventCount: abnormalEventCount,
          congestionFrequency: summary.congestionFrequency,
          repeatedHazardObservations: summary.hazardObservationCount,
          activeHazardCount: nearbyHazards.length,
          evidence,
          explanation: `INSUFFICIENT DATA: ${summary.sampleCount} segment observations; at least ${this.config.minimumObservations} observations including congestion-quality data are required. No historical risk is inferred.`,
        }
      }

      const behaviorRisk = normalized(abnormalEventCount / Math.max(1, summary.vehicleObservationCount), this.config.behaviorRateAtMaximumRisk)
      const congestionRisk = summary.congestionFrequency
      const historicalHazardRisk = normalized(summary.hazardObservationCount, this.config.hazardCountAtMaximumRisk)
      const activeHazardRisk = normalized(nearbyHazards.length, 3)
      const forecastRisk = trafficForecast?.status === 'available' &&
        trafficForecast.baselineSpeedKph !== null && trafficForecast.expectedSpeedKph !== null
        ? normalized(
            Math.max(0, trafficForecast.baselineSpeedKph - trafficForecast.expectedSpeedKph) /
              Math.max(1, trafficForecast.baselineSpeedKph),
            0.4,
          )
        : 0

      const historicalRiskScore = scoreWeighted([
        [behaviorRisk, 0.4],
        ...(congestionRisk === null ? [] : [[congestionRisk, 0.35] as const]),
        [historicalHazardRisk, 0.25],
      ])
      const predictedRiskScore = scoreWeighted([
        [behaviorRisk, 0.3],
        ...(congestionRisk === null ? [] : [[congestionRisk, 0.2] as const]),
        [historicalHazardRisk, 0.2],
        ...(nearbyHazards.length ? [[activeHazardRisk, 0.2] as const] : []),
        ...(trafficForecast?.status === 'available' ? [[forecastRisk, 0.1] as const] : []),
      ])
      const confidence = riskConfidence(summary, trafficForecast)
      const delta = predictedRiskScore - historicalRiskScore
      const explanation =
        `Historical risk ${historicalRiskScore}/100 is based on abnormal-behaviour frequency, congestion frequency, and repeated hazard observations. ` +
        `The +${horizonMinutes} min heuristic projection is ${predictedRiskScore}/100 (${delta >= 0 ? '+' : ''}${delta} points), incorporating nearby unverified clusters and forecast slowdown. This is not an accident classification or validated probability.`
      return {
        segmentId: summary.segmentId,
        routeId: summary.routeId,
        location: { ...summary.center },
        generatedAt: analyzedAt,
        horizonMinutes,
        status: 'available',
        historicalRiskScore,
        predictedRiskScore,
        riskCategory: categoryForScore(predictedRiskScore),
        confidence,
        supportingObservations: summary.sampleCount,
        behaviorEventCount: abnormalEventCount,
        congestionFrequency: summary.congestionFrequency,
        repeatedHazardObservations: summary.hazardObservationCount,
        activeHazardCount: nearbyHazards.length,
        evidence,
        explanation,
      }
    }).sort((left, right) =>
      (right.predictedRiskScore ?? -1) - (left.predictedRiskScore ?? -1) ||
      left.segmentId.localeCompare(right.segmentId),
    )
  }
}

function normalized(value: number, maximum: number): number {
  return Math.min(1, Math.max(0, value / maximum))
}

function scoreWeighted(factors: readonly (readonly [number, number])[]): number {
  const availableWeight = factors.reduce((total, [, weight]) => total + weight, 0)
  return availableWeight
    ? Math.round(100 * factors.reduce((total, [value, weight]) => total + value * weight, 0) / availableWeight)
    : 0
}

function categoryForScore(value: number): RoadRiskForecast['riskCategory'] {
  if (value >= 75) return 'high'
  if (value >= 50) return 'elevated'
  if (value >= 25) return 'guarded'
  return 'low'
}

function riskConfidence(
  summary: HistoricalSegmentSummary,
  forecast: TrafficForecast | undefined,
): ForecastConfidence {
  if (summary.distinctDayCount >= 3 && summary.sampleCount >= 100 && forecast?.confidence === 'high') return 'high'
  if (summary.distinctDayCount >= 2 && summary.sampleCount >= 30 && forecast?.confidence !== 'low') return 'medium'
  return 'low'
}

function validateConfig(config: RoadRiskForecastConfig): void {
  if (
    !Number.isFinite(config.historyWindowMs) || config.historyWindowMs <= 0 ||
    !Number.isInteger(config.minimumObservations) || config.minimumObservations < 1 ||
    !Number.isFinite(config.behaviorRateAtMaximumRisk) || config.behaviorRateAtMaximumRisk <= 0 ||
    !Number.isFinite(config.hazardCountAtMaximumRisk) || config.hazardCountAtMaximumRisk <= 0 ||
    !Number.isFinite(config.activeHazardDistanceMeters) || config.activeHazardDistanceMeters <= 0
  ) {
    throw new RangeError('Road-risk forecast configuration contains an invalid window or normalization threshold.')
  }
}
