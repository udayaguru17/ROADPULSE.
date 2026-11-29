import { bearingBetween } from './routes.ts'
import { distanceBetweenMeters } from './geofencing.ts'
import { isValidTelemetry } from './telemetry.ts'
import type { VehicleTelemetry, ZoneSeverity } from '../types/mobility.ts'
import type {
  PredictiveAlert,
  RoadRiskForecast,
  TrafficForecast,
} from '../types/predictive.ts'

export type PredictiveAlertConfig = {
  cooldownMs: number
  maximumHistory: number
  congestionAlertRiskThreshold: number
  increasingRiskThreshold: number
  increasingRiskDelta: number
  approachingRiskThreshold: number
  approachDistanceMeters: number
  approachBearingToleranceDegrees: number
  behaviorPatternMinimumEvents: number
}

export const DEFAULT_PREDICTIVE_ALERT_CONFIG: PredictiveAlertConfig = {
  cooldownMs: 5 * 60_000,
  maximumHistory: 500,
  congestionAlertRiskThreshold: 65,
  increasingRiskThreshold: 65,
  increasingRiskDelta: 15,
  approachingRiskThreshold: 50,
  approachDistanceMeters: 1_500,
  approachBearingToleranceDegrees: 80,
  behaviorPatternMinimumEvents: 3,
}

export class PredictiveAlertEngine {
  private readonly config: PredictiveAlertConfig
  private readonly lastAlertAt = new Map<string, number>()
  private readonly history: PredictiveAlert[] = []
  private sequence = 0

  constructor(config: Partial<PredictiveAlertConfig> = {}) {
    this.config = { ...DEFAULT_PREDICTIVE_ALERT_CONFIG, ...config }
    validateConfig(this.config)
  }

  generate(
    trafficForecasts: readonly TrafficForecast[],
    roadRisks: readonly RoadRiskForecast[],
    vehicles: readonly VehicleTelemetry[],
    timestamp: number,
  ): PredictiveAlert[] {
    if (!Number.isFinite(timestamp) || timestamp < 0) {
      throw new RangeError('Predictive alert time must be a non-negative finite timestamp.')
    }
    const generated: PredictiveAlert[] = []
    const riskBySegment = new Map(roadRisks.map((risk) => [risk.segmentId, risk]))
    for (const forecast of trafficForecasts) {
      if (forecast.status !== 'available' || forecast.congestionLikelihood !== 'likely') continue
      const risk = riskBySegment.get(forecast.segmentId)
      const baseline = forecast.baselineSpeedKph ?? 0
      const expected = forecast.expectedSpeedKph ?? baseline
      const speedDrop = baseline > 0 ? Math.max(0, (baseline - expected) / baseline) : 0
      const score = risk?.predictedRiskScore ??
        Math.min(100, Math.round(speedDrop * 100 + Math.min(25, (forecast.expectedDensityVehiclesPerKm ?? 0) * 1.25)))
      if (score < this.config.congestionAlertRiskThreshold) continue
      generated.push(...this.emit({
        type: 'congestion-likely',
        timestamp,
        targetAt: forecast.targetAt,
        horizonMinutes: forecast.horizonMinutes,
        segmentId: forecast.segmentId,
        routeId: forecast.routeId,
        location: forecast.location,
        riskScore: score,
        confidence: forecast.confidence,
        severity: severityForScore(score),
        evidence: [
          `Expected speed ${expected.toFixed(1)} km/h vs ${baseline.toFixed(1)} km/h baseline`,
          `Expected density ${forecast.expectedDensityVehiclesPerKm?.toFixed(1) ?? 'unavailable'} vehicles/km`,
          `${forecast.supportingObservations} observations across ${forecast.supportingBuckets} buckets`,
        ],
        explanation: forecast.explanation,
      }))
    }

    for (const risk of roadRisks) {
      if (risk.status !== 'available' || risk.predictedRiskScore === null || risk.historicalRiskScore === null) continue
      const riskIncrease = risk.predictedRiskScore - risk.historicalRiskScore
      if (risk.predictedRiskScore >= this.config.increasingRiskThreshold &&
        riskIncrease >= this.config.increasingRiskDelta) {
        generated.push(...this.emit({
          type: 'segment-risk-increasing',
          timestamp,
          targetAt: timestamp + risk.horizonMinutes * 60_000,
          horizonMinutes: risk.horizonMinutes,
          segmentId: risk.segmentId,
          routeId: risk.routeId,
          location: risk.location,
          riskScore: risk.predictedRiskScore,
          confidence: risk.confidence,
          severity: severityForScore(risk.predictedRiskScore),
          evidence: risk.evidence,
          explanation: risk.explanation,
        }))
      }
      if (risk.behaviorEventCount >= this.config.behaviorPatternMinimumEvents &&
        risk.predictedRiskScore >= this.config.approachingRiskThreshold) {
        generated.push(...this.emit({
          type: 'behavior-pattern-developing',
          timestamp,
          targetAt: timestamp + risk.horizonMinutes * 60_000,
          horizonMinutes: risk.horizonMinutes,
          segmentId: risk.segmentId,
          routeId: risk.routeId,
          location: risk.location,
          riskScore: risk.predictedRiskScore,
          confidence: risk.confidence,
          severity: severityForScore(risk.predictedRiskScore),
          evidence: risk.evidence,
          explanation: `${risk.behaviorEventCount} historical abnormal behaviour observations are associated with this segment. This indicates a repeated pattern, not an accident.`,
        }))
      }
    }

    for (const vehicle of vehicles) {
      if (!isValidTelemetry(vehicle) || vehicle.status !== 'moving' || vehicle.speedKph <= 0) continue
      const approachingRisk = roadRisks
        .filter((risk) => risk.status === 'available' && risk.predictedRiskScore !== null &&
          risk.predictedRiskScore >= this.config.approachingRiskThreshold)
        .map((risk) => ({
          risk,
          distance: distanceBetweenMeters(vehicle, risk.location),
          direction: bearingBetween(vehicle, risk.location),
        }))
        .filter((item) => item.distance <= this.config.approachDistanceMeters &&
          item.distance > 0 &&
          angleDifference(vehicle.headingDegrees, item.direction) <= this.config.approachBearingToleranceDegrees)
        .sort((left, right) => left.distance - right.distance)[0]
      if (!approachingRisk) continue
      const risk = approachingRisk.risk
      generated.push(...this.emit({
        type: 'vehicle-approaching-risk',
        timestamp,
        targetAt: timestamp + risk.horizonMinutes * 60_000,
        horizonMinutes: risk.horizonMinutes,
        segmentId: risk.segmentId,
        routeId: risk.routeId,
        vehicleId: vehicle.id,
        location: risk.location,
        riskScore: risk.predictedRiskScore ?? 0,
        confidence: risk.confidence,
        severity: severityForScore(risk.predictedRiskScore ?? 0),
        evidence: [
          `${vehicle.id} is approximately ${Math.round(approachingRisk.distance)} m from the segment`,
          `Predicted risk score ${risk.predictedRiskScore}/100`,
          `Heading difference ${Math.round(angleDifference(vehicle.headingDegrees, approachingRisk.direction))} degrees`,
        ],
        explanation: `${vehicle.id} is moving toward an elevated predicted-risk road segment. This warning is based on simulated position, heading, and heuristic segment risk.`,
      }))
    }

    this.history.push(...generated)
    if (this.history.length > this.config.maximumHistory) {
      this.history.splice(0, this.history.length - this.config.maximumHistory)
    }
    for (const [key, lastAt] of this.lastAlertAt) {
      if (timestamp - lastAt > this.config.cooldownMs * 4) this.lastAlertAt.delete(key)
    }
    return generated.map(cloneAlert)
  }

  getAlerts(): PredictiveAlert[] {
    return this.history.map(cloneAlert)
  }

  reset(): void {
    this.lastAlertAt.clear()
    this.history.length = 0
    this.sequence = 0
  }

  private emit(input: Omit<PredictiveAlert, 'id'>): PredictiveAlert[] {
    const cooldownScope = input.type === 'vehicle-approaching-risk' ? input.routeId : input.segmentId
    const cooldownKey = `${input.type}\u0000${cooldownScope}\u0000${input.vehicleId ?? ''}`
    const lastAt = this.lastAlertAt.get(cooldownKey)
    if (lastAt !== undefined && input.timestamp - lastAt < this.config.cooldownMs) return []
    this.lastAlertAt.set(cooldownKey, input.timestamp)
    this.sequence += 1
    return [{
      ...input,
      id: `predictive-alert-${this.sequence}`,
      location: { ...input.location },
      evidence: [...input.evidence],
    }]
  }
}

function severityForScore(score: number): ZoneSeverity {
  if (score >= 80) return 'critical'
  if (score >= 60) return 'high'
  if (score >= 35) return 'medium'
  return 'low'
}

function angleDifference(first: number, second: number): number {
  return Math.abs(((first - second + 540) % 360) - 180)
}

function validateConfig(config: PredictiveAlertConfig): void {
  const scoreThresholds = [
    config.congestionAlertRiskThreshold,
    config.increasingRiskThreshold,
    config.increasingRiskDelta,
    config.approachingRiskThreshold,
  ]
  if (
    !Number.isFinite(config.cooldownMs) || config.cooldownMs <= 0 ||
    !Number.isInteger(config.maximumHistory) || config.maximumHistory < 1 ||
    scoreThresholds.some((value) => !Number.isFinite(value) || value < 0 || value > 100) ||
    !Number.isFinite(config.approachDistanceMeters) || config.approachDistanceMeters <= 0 ||
    !Number.isFinite(config.approachBearingToleranceDegrees) ||
    config.approachBearingToleranceDegrees < 0 || config.approachBearingToleranceDegrees > 180 ||
    !Number.isInteger(config.behaviorPatternMinimumEvents) || config.behaviorPatternMinimumEvents < 1
  ) {
    throw new RangeError('Predictive alert configuration contains invalid cooldown, score, or approach thresholds.')
  }
}

function cloneAlert(alert: PredictiveAlert): PredictiveAlert {
  return { ...alert, location: { ...alert.location }, evidence: [...alert.evidence] }
}
