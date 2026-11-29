import { bearingBetween } from './routes.ts'
import { distanceBetweenMeters } from './geofencing.ts'
import { isValidTelemetry } from './telemetry.ts'
import type {
  BehaviorEvent,
  Coordinate,
  HazardAnalysis,
  HazardApproachWarning,
  HazardCluster,
  HazardConfidence,
  HazardEvidence,
  HazardEvidenceType,
  HazardRiskCategory,
  HazardRiskFactors,
  HazardStatus,
  TrafficSegment,
  VehicleTelemetry,
  ZoneSeverity,
} from '../types/mobility.ts'

export type HazardRiskWeights = {
  independentVehicles: number
  evidenceVolume: number
  severity: number
  evidenceDiversity: number
  geographicConcentration: number
  timeConsistency: number
  dataQuality: number
}

export type HazardIntelligenceConfig = {
  correlationRadiusMeters: number
  timeWindowMs: number
  trafficEvidenceIntervalMs: number
  minimumVehiclesForPossible: number
  minimumEvidenceForPossible: number
  minimumVehiclesForSuspected: number
  minimumEvidenceForSuspected: number
  minimumRepeatedObservations: number
  approachDistanceMeters: number
  approachBearingToleranceDegrees: number
  approachCooldownMs: number
  maximumEvidence: number
  maximumWarnings: number
  riskWeights: HazardRiskWeights
}

export const DEFAULT_HAZARD_RISK_WEIGHTS: HazardRiskWeights = {
  independentVehicles: 20,
  evidenceVolume: 18,
  severity: 16,
  evidenceDiversity: 12,
  geographicConcentration: 12,
  timeConsistency: 12,
  dataQuality: 10,
}

export const DEFAULT_HAZARD_INTELLIGENCE_CONFIG: HazardIntelligenceConfig = {
  correlationRadiusMeters: 120,
  timeWindowMs: 5 * 60_000,
  trafficEvidenceIntervalMs: 30_000,
  minimumVehiclesForPossible: 2,
  minimumEvidenceForPossible: 3,
  minimumVehiclesForSuspected: 3,
  minimumEvidenceForSuspected: 4,
  minimumRepeatedObservations: 2,
  approachDistanceMeters: 1_500,
  approachBearingToleranceDegrees: 80,
  approachCooldownMs: 120_000,
  maximumEvidence: 1_000,
  maximumWarnings: 300,
  riskWeights: DEFAULT_HAZARD_RISK_WEIGHTS,
}

type EvidenceGroup = {
  items: HazardEvidence[]
  center: Coordinate
}

const CORRELATED_EVENT_TYPES = new Set<HazardEvidenceType>([
  'harsh-braking',
  'sharp-turn',
  'speeding',
  'sudden-acceleration',
  'traffic-slowdown',
])
const VALID_BEHAVIOR_TYPES = new Set<BehaviorEvent['type']>([
  'speeding',
  'harsh-braking',
  'sudden-acceleration',
  'sharp-turn',
  'excessive-idling',
])

export class HazardIntelligenceEngine {
  private readonly config: HazardIntelligenceConfig
  private readonly evidence = new Map<string, HazardEvidence>()
  private readonly rejectedEvidenceIds = new Set<string>()
  private readonly trafficObservationAt = new Map<string, number>()
  private readonly approachAlertAt = new Map<string, number>()
  private readonly approachWarnings: HazardApproachWarning[] = []
  private latestAnalysis: HazardAnalysis = {
    analyzedAt: 0,
    clusters: [],
    approachWarnings: [],
    evidenceCount: 0,
    rejectedEvidenceCount: 0,
  }

  constructor(config: Partial<HazardIntelligenceConfig> = {}) {
    this.config = {
      ...DEFAULT_HAZARD_INTELLIGENCE_CONFIG,
      ...config,
      riskWeights: { ...DEFAULT_HAZARD_RISK_WEIGHTS, ...config.riskWeights },
    }
    validateConfig(this.config)
  }

  getSnapshot(): HazardAnalysis {
    return {
      ...this.latestAnalysis,
      clusters: this.latestAnalysis.clusters.map(cloneCluster),
      approachWarnings: this.latestAnalysis.approachWarnings.map(cloneWarning),
    }
  }

  analyze(
    behaviorEvents: readonly BehaviorEvent[],
    vehicles: readonly VehicleTelemetry[],
    trafficSegments: readonly TrafficSegment[],
    analyzedAt: number,
  ): HazardAnalysis {
    if (!Number.isFinite(analyzedAt) || analyzedAt < 0) {
      throw new RangeError('Hazard analysis time must be a non-negative finite timestamp.')
    }
    const submittedInputCount = behaviorEvents.length + vehicles.length + trafficSegments.length
    const validInputCount = behaviorEvents.filter(isValidBehaviorEvent).length +
      vehicles.filter(isValidTelemetry).length +
      trafficSegments.filter(isValidTrafficSegment).length
    const dataQuality = submittedInputCount === 0 ? 1 : validInputCount / submittedInputCount
    for (const event of behaviorEvents) this.addBehaviorEvidence(event, analyzedAt)
    this.addTrafficEvidence(vehicles, trafficSegments, analyzedAt)
    this.prune(analyzedAt)

    const currentEvidence = [...this.evidence.values()]
      .filter((item) => item.timestamp <= analyzedAt && analyzedAt - item.timestamp <= this.config.timeWindowMs)
      .sort((left, right) => left.timestamp - right.timestamp || left.id.localeCompare(right.id))
    const clusters = this.correlate(currentEvidence, dataQuality)
    const newWarnings = this.detectApproachingVehicles(clusters, vehicles, analyzedAt)
    this.approachWarnings.push(...newWarnings)
    if (this.approachWarnings.length > this.config.maximumWarnings) {
      this.approachWarnings.splice(0, this.approachWarnings.length - this.config.maximumWarnings)
    }
    this.latestAnalysis = {
      analyzedAt,
      clusters,
      approachWarnings: this.approachWarnings.map(cloneWarning),
      evidenceCount: currentEvidence.length,
      rejectedEvidenceCount: this.rejectedEvidenceIds.size,
    }
    return this.getSnapshot()
  }

  reset(): void {
    this.evidence.clear()
    this.rejectedEvidenceIds.clear()
    this.trafficObservationAt.clear()
    this.approachAlertAt.clear()
    this.approachWarnings.length = 0
    this.latestAnalysis = {
      analyzedAt: 0,
      clusters: [],
      approachWarnings: [],
      evidenceCount: 0,
      rejectedEvidenceCount: 0,
    }
  }

  private addBehaviorEvidence(event: BehaviorEvent, analyzedAt: number): void {
    if (!isValidBehaviorEvent(event)) {
      this.recordRejectedEvidence(typeof event?.id === 'string' ? event.id : `invalid-${this.rejectedEvidenceIds.size}`)
      return
    }
    if (!CORRELATED_EVENT_TYPES.has(event.type) || analyzedAt - event.timestamp > this.config.timeWindowMs) return
    this.evidence.set(event.id, {
      id: event.id,
      vehicleId: event.vehicleId,
      type: event.type,
      timestamp: event.timestamp,
      location: { ...event.location },
      severity: event.severity,
      explanation: event.explanation,
      source: 'behavior-rule',
      measuredValue: event.measuredValue,
      unit: event.unit,
    })
  }

  private addTrafficEvidence(
    vehicles: readonly VehicleTelemetry[],
    segments: readonly TrafficSegment[],
    analyzedAt: number,
  ): void {
    const congested = new Map(
      segments
        .filter(isValidTrafficSegment)
        .filter((segment) => segment.isCongested && segment.slowdownKph >= 10)
        .map((segment) => [segment.id, segment]),
    )
    for (const vehicle of vehicles) {
      if (!isValidTelemetry(vehicle)) continue
      const segment = congested.get(vehicle.segmentId)
      if (!segment || vehicle.speedKph > segment.baselineSpeedKph - 10) continue
      const key = `${segment.id}\u0000${vehicle.id}`
      const previousAt = this.trafficObservationAt.get(key)
      if (previousAt !== undefined && analyzedAt - previousAt < this.config.trafficEvidenceIntervalMs) continue
      this.trafficObservationAt.set(key, analyzedAt)
      const id = `slowdown-${segment.id}-${vehicle.id}-${analyzedAt}`
      this.evidence.set(id, {
        id,
        vehicleId: vehicle.id,
        type: 'traffic-slowdown',
        timestamp: analyzedAt,
        location: { latitude: vehicle.latitude, longitude: vehicle.longitude },
        severity: segment.severity === 'heavy' ? 'high' : 'medium',
        explanation: `${vehicle.id} observed at ${vehicle.speedKph.toFixed(1)} km/h on ${segment.id}; segment average is ${segment.averageSpeedKph} km/h against a ${segment.baselineSpeedKph} km/h baseline.`,
        source: 'traffic-analysis',
        measuredValue: vehicle.speedKph,
        unit: 'km/h',
      })
    }
  }

  private correlate(evidence: readonly HazardEvidence[], dataQuality: number): HazardCluster[] {
    const groups: EvidenceGroup[] = []
    for (const item of evidence) {
      let group = groups.find((candidate) =>
        item.timestamp - candidate.items[candidate.items.length - 1].timestamp <= this.config.timeWindowMs &&
        distanceBetweenMeters(item.location, candidate.center) <= this.config.correlationRadiusMeters,
      )
      if (!group) {
        group = { items: [], center: { ...item.location } }
        groups.push(group)
      }
      group.items.push(item)
      group.center = averageCoordinate(group.items)
    }
    return groups
      .map((group) => buildCluster(group, this.config, dataQuality))
      .filter((cluster): cluster is HazardCluster => cluster !== undefined)
      .sort((left, right) => right.riskScore - left.riskScore || left.id.localeCompare(right.id))
  }

  private detectApproachingVehicles(
    clusters: readonly HazardCluster[],
    vehicles: readonly VehicleTelemetry[],
    analyzedAt: number,
  ): HazardApproachWarning[] {
    const warnings: HazardApproachWarning[] = []
    for (const cluster of clusters) {
      const contributors = new Set(cluster.vehicleIds)
      for (const vehicle of vehicles) {
        if (!isValidTelemetry(vehicle) || vehicle.status !== 'moving' || vehicle.speedKph <= 0 ||
          contributors.has(vehicle.id)) continue
        const distanceMeters = distanceBetweenMeters(vehicle, cluster.center)
        if (distanceMeters > this.config.approachDistanceMeters || distanceMeters <= cluster.radiusMeters) continue
        const directionToHazard = bearingBetween(vehicle, cluster.center)
        if (angleDifference(vehicle.headingDegrees, directionToHazard) > this.config.approachBearingToleranceDegrees) continue

        const key = `${cluster.id}\u0000${vehicle.id}`
        const previousAt = this.approachAlertAt.get(key)
        if (previousAt !== undefined && analyzedAt - previousAt < this.config.approachCooldownMs) continue
        this.approachAlertAt.set(key, analyzedAt)
        warnings.push({
          id: `approach-${cluster.id}-${vehicle.id}-${analyzedAt}`,
          hazardId: cluster.id,
          vehicleId: vehicle.id,
          timestamp: analyzedAt,
          location: { latitude: vehicle.latitude, longitude: vehicle.longitude },
          hazardLocation: { ...cluster.center },
          distanceMeters: Math.round(distanceMeters),
          riskCategory: cluster.riskCategory,
          severity: severityForRisk(cluster.riskCategory),
          reason: `${vehicle.id} is moving toward a ${cluster.status} hazard area (${cluster.riskCategory} heuristic risk) from ${Math.round(distanceMeters)} m away.`,
        })
      }
    }
    return warnings
  }

  private prune(analyzedAt: number): void {
    const oldestKept = analyzedAt - this.config.timeWindowMs
    for (const [id, evidence] of this.evidence) {
      if (evidence.timestamp < oldestKept) this.evidence.delete(id)
    }
    for (const key of this.trafficObservationAt.keys()) {
      const timestamp = this.trafficObservationAt.get(key)
      if (timestamp !== undefined && analyzedAt - timestamp > this.config.timeWindowMs * 2) {
        this.trafficObservationAt.delete(key)
      }
    }
    for (const [key, timestamp] of this.approachAlertAt) {
      if (analyzedAt - timestamp > this.config.timeWindowMs * 2) this.approachAlertAt.delete(key)
    }
    while (this.evidence.size > this.config.maximumEvidence) {
      const oldestId = this.evidence.keys().next().value
      if (oldestId === undefined) break
      this.evidence.delete(oldestId)
    }
  }

  private recordRejectedEvidence(id: string): void {
    this.rejectedEvidenceIds.add(id)
    while (this.rejectedEvidenceIds.size > this.config.maximumEvidence) {
      const oldestId = this.rejectedEvidenceIds.values().next().value
      if (oldestId === undefined) break
      this.rejectedEvidenceIds.delete(oldestId)
    }
  }
}

function buildCluster(
  group: EvidenceGroup,
  config: HazardIntelligenceConfig,
  dataQuality: number,
): HazardCluster | undefined {
  const evidence = group.items
  const vehicleIds = [...new Set(evidence.map((item) => item.vehicleId))].sort()
  const eventCounts = new Map<HazardEvidenceType, number>()
  for (const item of evidence) eventCounts.set(item.type, (eventCounts.get(item.type) ?? 0) + 1)
  const repeatedObservations = [...eventCounts.values()].some((count) => count >= config.minimumRepeatedObservations)
  const eventTypes = [...eventCounts.keys()].sort()
  const status: HazardStatus | undefined =
    vehicleIds.length >= config.minimumVehiclesForSuspected &&
    evidence.length >= config.minimumEvidenceForSuspected &&
    eventTypes.length >= 2 &&
    repeatedObservations
      ? 'suspected'
      : vehicleIds.length >= config.minimumVehiclesForPossible &&
          evidence.length >= config.minimumEvidenceForPossible &&
          repeatedObservations
        ? 'possible'
        : undefined
  if (!status) return undefined

  const center = averageCoordinate(evidence)
  const radiusMeters = Math.max(...evidence.map((item) => distanceBetweenMeters(center, item.location)))
  const riskFactors = calculateRiskFactors(evidence, vehicleIds.length, radiusMeters, dataQuality, config)
  const riskScore = Math.min(100, Math.max(0, Math.round(
    Object.values(riskFactors).reduce((total, factor) => total + factor, 0),
  )))
  const riskCategory = categorizeRisk(riskScore)
  const confidence = categorizeConfidence(vehicleIds.length, evidence.length, eventTypes.length)
  const firstSeen = evidence[0].timestamp
  const lastSeen = evidence[evidence.length - 1].timestamp
  const severitySummary = [...new Set(evidence.map((item) => item.severity))].join(', ')
  const statusExplanation = status === 'suspected'
    ? 'Multiple vehicles and event types converge in this area; independent verification is still required.'
    : 'Repeated observations from multiple vehicles form a possible pattern; more evidence is needed.'
  const explanation =
    `${vehicleIds.length} independent vehicles produced ${evidence.length} observations across ${eventTypes.length} event types within ${Math.round(config.correlationRadiusMeters)} m. ` +
    `Observed severity: ${severitySummary}. Input validity ${Math.round(dataQuality * 100)}%. Weighted risk score ${riskScore}/100 is an operational heuristic, not a probability. ${statusExplanation}`
  const firstEvidenceId = evidence[0].id.replace(/[^a-zA-Z0-9-]/g, '-').slice(0, 60)
  return {
    id: `hazard-${firstEvidenceId}`,
    center,
    radiusMeters: Math.round(radiusMeters),
    status,
    riskScore,
    riskCategory,
    confidence,
    evidenceCount: evidence.length,
    independentVehicleCount: vehicleIds.length,
    vehicleIds,
    eventTypes,
    firstSeen,
    lastSeen,
    evidence: evidence.map((item) => ({ ...item, location: { ...item.location } })),
    riskFactors,
    explanation,
  }
}

function calculateRiskFactors(
  evidence: readonly HazardEvidence[],
  vehicleCount: number,
  radiusMeters: number,
  dataQuality: number,
  config: HazardIntelligenceConfig,
): HazardRiskFactors {
  const eventTypes = new Set(evidence.map((item) => item.type))
  const timeBuckets = new Set(evidence.map((item) => Math.floor(item.timestamp / 30_000)))
  const severityValue: Record<ZoneSeverity, number> = { low: 1, medium: 2, high: 3, critical: 4 }
  const averageSeverity = evidence.reduce((total, item) => total + severityValue[item.severity], 0) /
    Math.max(1, evidence.length) / 4
  const weights = config.riskWeights
  const totalWeight = Object.values(weights).reduce((total, weight) => total + weight, 0)
  const points = (ratio: number, weight: number) => Math.round((Math.min(1, Math.max(0, ratio)) * weight / totalWeight) * 100)
  return {
    independentVehicles: points(vehicleCount / 5, weights.independentVehicles),
    evidenceVolume: points(evidence.length / 8, weights.evidenceVolume),
    severity: points(averageSeverity, weights.severity),
    evidenceDiversity: points(eventTypes.size / 4, weights.evidenceDiversity),
    geographicConcentration: points(1 - radiusMeters / config.correlationRadiusMeters, weights.geographicConcentration),
    timeConsistency: points(timeBuckets.size / 3, weights.timeConsistency),
    dataQuality: points(dataQuality, weights.dataQuality),
  }
}

function validateConfig(config: HazardIntelligenceConfig): void {
  const positiveValues = [
    config.correlationRadiusMeters,
    config.timeWindowMs,
    config.trafficEvidenceIntervalMs,
    config.minimumVehiclesForPossible,
    config.minimumEvidenceForPossible,
    config.minimumVehiclesForSuspected,
    config.minimumEvidenceForSuspected,
    config.minimumRepeatedObservations,
    config.approachDistanceMeters,
    config.approachCooldownMs,
    config.maximumEvidence,
    config.maximumWarnings,
  ]
  if (positiveValues.some((value) => !Number.isFinite(value) || value <= 0) ||
    !Number.isFinite(config.approachBearingToleranceDegrees) ||
    config.approachBearingToleranceDegrees < 0 || config.approachBearingToleranceDegrees > 180) {
    throw new RangeError('Hazard intelligence thresholds must be positive finite values with a valid bearing tolerance.')
  }
  if (config.minimumVehiclesForSuspected < config.minimumVehiclesForPossible ||
    config.minimumEvidenceForSuspected < config.minimumEvidenceForPossible) {
    throw new RangeError('Suspected hazard thresholds cannot be lower than possible hazard thresholds.')
  }
  const integerThresholds = [
    config.minimumVehiclesForPossible,
    config.minimumEvidenceForPossible,
    config.minimumVehiclesForSuspected,
    config.minimumEvidenceForSuspected,
    config.minimumRepeatedObservations,
    config.maximumEvidence,
    config.maximumWarnings,
  ]
  if (integerThresholds.some((value) => !Number.isInteger(value))) {
    throw new RangeError('Hazard evidence and history thresholds must be integers.')
  }
  const weights = Object.values(config.riskWeights)
  if (weights.some((weight) => !Number.isFinite(weight) || weight < 0) ||
    weights.reduce((sum, weight) => sum + weight, 0) === 0) {
    throw new RangeError('At least one non-negative finite risk weight must be configured.')
  }
}

function isValidBehaviorEvent(event: BehaviorEvent): boolean {
  return typeof event?.id === 'string' && event.id.length > 0 &&
    typeof event.vehicleId === 'string' && event.vehicleId.length > 0 &&
    VALID_BEHAVIOR_TYPES.has(event.type) &&
    Number.isFinite(event.timestamp) && event.timestamp >= 0 &&
    isValidCoordinate(event.location) &&
    Number.isFinite(event.measuredValue) &&
    Number.isFinite(event.threshold) &&
    ['low', 'medium', 'high'].includes(event.severity) &&
    ['km/h', 'm/s²', 'degrees/s', 'seconds'].includes(event.unit) &&
    typeof event.explanation === 'string'
}

function isValidTrafficSegment(segment: TrafficSegment): boolean {
  return Boolean(segment && typeof segment === 'object') &&
    typeof segment.id === 'string' && segment.id.length > 0 &&
    typeof segment.routeId === 'string' &&
    isValidCoordinate(segment.center) &&
    Number.isFinite(segment.lengthKm) && segment.lengthKm > 0 &&
    Number.isInteger(segment.vehicleCount) && segment.vehicleCount >= 0 &&
    Number.isFinite(segment.densityVehiclesPerKm) && segment.densityVehiclesPerKm >= 0 &&
    Number.isFinite(segment.averageSpeedKph) && segment.averageSpeedKph >= 0 &&
    Number.isFinite(segment.baselineSpeedKph) && segment.baselineSpeedKph >= 0 &&
    Number.isFinite(segment.slowdownKph) &&
    ['clear', 'moderate', 'heavy', 'insufficient-data'].includes(segment.severity) &&
    typeof segment.isCongested === 'boolean'
}

function isValidCoordinate(point: Coordinate): boolean {
  return Boolean(point && typeof point === 'object') &&
    Number.isFinite(point.latitude) && Math.abs(point.latitude) <= 90 &&
    Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180
}

function averageCoordinate(items: readonly HazardEvidence[]): Coordinate {
  const total = items.reduce(
    (sum, item) => ({
      latitude: sum.latitude + item.location.latitude,
      longitude: sum.longitude + item.location.longitude,
    }),
    { latitude: 0, longitude: 0 },
  )
  return { latitude: total.latitude / items.length, longitude: total.longitude / items.length }
}

function angleDifference(first: number, second: number): number {
  return Math.abs(((first - second + 540) % 360) - 180)
}

function categorizeRisk(score: number): HazardRiskCategory {
  if (score >= 75) return 'high'
  if (score >= 50) return 'elevated'
  if (score >= 25) return 'guarded'
  return 'low'
}

function categorizeConfidence(
  vehicleCount: number,
  evidenceCount: number,
  eventTypeCount: number,
): HazardConfidence {
  if (vehicleCount >= 4 && evidenceCount >= 6 && eventTypeCount >= 3) return 'high'
  if (vehicleCount >= 3 && evidenceCount >= 4 && eventTypeCount >= 2) return 'medium'
  return 'low'
}

function severityForRisk(riskCategory: HazardRiskCategory): ZoneSeverity {
  if (riskCategory === 'high') return 'critical'
  if (riskCategory === 'elevated') return 'high'
  if (riskCategory === 'guarded') return 'medium'
  return 'low'
}

function cloneCluster(cluster: HazardCluster): HazardCluster {
  return {
    ...cluster,
    center: { ...cluster.center },
    vehicleIds: [...cluster.vehicleIds],
    eventTypes: [...cluster.eventTypes],
    evidence: cluster.evidence.map((item) => ({ ...item, location: { ...item.location } })),
    riskFactors: { ...cluster.riskFactors },
  }
}

function cloneWarning(warning: HazardApproachWarning): HazardApproachWarning {
  return {
    ...warning,
    location: { ...warning.location },
    hazardLocation: { ...warning.hazardLocation },
  }
}
