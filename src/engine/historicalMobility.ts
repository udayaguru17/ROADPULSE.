import { distanceBetweenMeters } from './geofencing.ts'
import { isValidTelemetry } from './telemetry.ts'
import type {
  BehaviorEvent,
  HazardAnalysis,
  SimulationSnapshot,
  TrafficEvent,
  TrafficSegment,
  VehicleTelemetry,
} from '../types/mobility.ts'
import type {
  HistoricalBehaviorRecord,
  HistoricalCongestionRecord,
  HistoricalDataQuality,
  HistoricalHazardRecord,
  HistoricalMobilityConfig,
  HistoricalMobilitySnapshot,
  HistoricalSegmentObservation,
  HistoricalSegmentSummary,
} from '../types/predictive.ts'

export const DEFAULT_HISTORICAL_CONFIG: HistoricalMobilityConfig = {
  retentionMs: 7 * 24 * 60 * 60 * 1000,
  maximumObservations: 50_000,
  minimumObservations: 6,
  bucketDurationMs: 60_000,
  eventSnapDistanceMeters: 350,
}

const VALID_BEHAVIOR_TYPES = new Set<BehaviorEvent['type']>([
  'speeding',
  'harsh-braking',
  'sudden-acceleration',
  'sharp-turn',
  'excessive-idling',
])

export class HistoricalMobilityEngine {
  private readonly config: HistoricalMobilityConfig
  private readonly observations = new Map<string, HistoricalSegmentObservation>()
  private readonly behaviorRecords = new Map<string, HistoricalBehaviorRecord>()
  private readonly hazardRecords = new Map<string, HistoricalHazardRecord>()
  private readonly congestionRecords = new Map<string, HistoricalCongestionRecord>()
  private readonly seenBehaviorIds = new Map<string, number>()
  private readonly seenHazardIds = new Map<string, number>()
  private readonly seenCongestionIds = new Map<string, number>()
  private rejectedObservations = 0
  private missingSegments = 0

  constructor(config: Partial<HistoricalMobilityConfig> = {}) {
    this.config = { ...DEFAULT_HISTORICAL_CONFIG, ...config }
    validateConfig(this.config)
  }

  ingestSnapshot(snapshot: SimulationSnapshot, hazards?: HazardAnalysis): void {
    const timestamp = snapshot.simulatedAt
    if (!Number.isFinite(timestamp) || timestamp < 0) {
      this.rejectedObservations += snapshot.vehicles.length
      return
    }

    const validVehicles: VehicleTelemetry[] = []
    for (const vehicle of snapshot.vehicles) {
      if (isValidTelemetry(vehicle)) validVehicles.push(vehicle)
      else this.rejectedObservations += 1
    }
    const trafficById = new Map<string, TrafficSegment>()
    for (const segment of snapshot.traffic.segments) {
      if (isValidTrafficSegment(segment)) trafficById.set(segment.id, segment)
      else this.rejectedObservations += 1
    }

    const vehiclesBySegment = new Map<string, VehicleTelemetry[]>()
    for (const vehicle of validVehicles) {
      const group = vehiclesBySegment.get(vehicle.segmentId) ?? []
      group.push(vehicle)
      vehiclesBySegment.set(vehicle.segmentId, group)
    }

    const currentRows: HistoricalSegmentObservation[] = []
    for (const [segmentId, vehicles] of vehiclesBySegment) {
      const traffic = trafficById.get(segmentId)
      const first = vehicles[0]
      const row: HistoricalSegmentObservation = traffic
        ? {
            timestamp,
            segmentId,
            routeId: traffic.routeId,
            center: { ...traffic.center },
            vehicleCount: traffic.vehicleCount,
            averageSpeedKph: traffic.averageSpeedKph,
            baselineSpeedKph: traffic.baselineSpeedKph,
            densityVehiclesPerKm: traffic.densityVehiclesPerKm,
            isCongested: traffic.isCongested,
            trafficDataAvailable: true,
            congestionDataAvailable: traffic.severity !== 'insufficient-data',
          }
        : {
            timestamp,
            segmentId,
            routeId: first.routeId,
            center: { ...first.segmentCenter },
            vehicleCount: vehicles.length,
            averageSpeedKph: average(vehicles.map((vehicle) => vehicle.speedKph)),
            baselineSpeedKph: average(vehicles.map((vehicle) => vehicle.baselineSpeedKph)),
            densityVehiclesPerKm: vehicles.length / first.segmentLengthKm,
            isCongested: false,
            trafficDataAvailable: false,
            congestionDataAvailable: false,
          }
      if (!traffic) this.missingSegments += 1
      this.observations.set(observationKey(segmentId, timestamp), row)
      currentRows.push(row)
    }

    for (const event of snapshot.events) {
      if (!isValidBehaviorEvent(event)) {
        this.rejectedObservations += 1
        continue
      }
      if (this.seenBehaviorIds.has(event.id) || !isWithinRetention(event.timestamp, timestamp, this.config.retentionMs)) continue
      this.seenBehaviorIds.set(event.id, event.timestamp)
      const nearest = findNearestSegment(event.location, currentRows, this.config.eventSnapDistanceMeters)
      if (!nearest) continue
      this.behaviorRecords.set(event.id, {
        id: event.id,
        timestamp: event.timestamp,
        segmentId: nearest.segmentId,
        routeId: nearest.routeId,
        vehicleId: event.vehicleId,
        type: event.type,
        measuredValue: event.measuredValue,
      })
    }

    for (const cluster of hazards?.clusters ?? []) {
      for (const item of cluster.evidence) {
        if (!isValidHazardEvidence(item)) {
          this.rejectedObservations += 1
          continue
        }
        if (this.seenHazardIds.has(item.id) || !isWithinRetention(item.timestamp, timestamp, this.config.retentionMs)) continue
        this.seenHazardIds.set(item.id, item.timestamp)
        const nearest = findNearestSegment(item.location, currentRows, this.config.eventSnapDistanceMeters)
        if (!nearest) continue
        this.hazardRecords.set(item.id, {
          id: item.id,
          timestamp: item.timestamp,
          segmentId: nearest.segmentId,
          routeId: nearest.routeId,
          vehicleId: item.vehicleId,
          type: item.type,
          severity: item.severity,
        })
      }
    }

    for (const event of snapshot.trafficEvents) {
      if (!isValidTrafficEvent(event)) {
        this.rejectedObservations += 1
        continue
      }
      if (this.seenCongestionIds.has(event.id) || !isWithinRetention(event.timestamp, timestamp, this.config.retentionMs)) continue
      this.seenCongestionIds.set(event.id, event.timestamp)
      const row = currentRows.find((item) => item.segmentId === event.segmentId)
      if (!row) continue
      this.congestionRecords.set(event.id, {
        id: event.id,
        timestamp: event.timestamp,
        segmentId: event.segmentId,
        routeId: row.routeId,
        severity: event.severity,
      })
    }

    this.prune(timestamp)
  }

  getObservations(endAt: number, windowMs = this.config.retentionMs): HistoricalSegmentObservation[] {
    validateWindow(endAt, windowMs)
    const startAt = endAt - windowMs
    return [...this.observations.values()]
      .filter((item) => item.timestamp >= startAt && item.timestamp <= endAt)
      .sort((left, right) => left.timestamp - right.timestamp || left.segmentId.localeCompare(right.segmentId))
      .map((item) => ({ ...item, center: { ...item.center } }))
  }

  getBehaviorRecords(endAt: number, windowMs = this.config.retentionMs): HistoricalBehaviorRecord[] {
    return filterRecords(this.behaviorRecords, endAt, windowMs)
  }

  getHazardRecords(endAt: number, windowMs = this.config.retentionMs): HistoricalHazardRecord[] {
    return filterRecords(this.hazardRecords, endAt, windowMs)
  }

  getCongestionRecords(endAt: number, windowMs = this.config.retentionMs): HistoricalCongestionRecord[] {
    return filterRecords(this.congestionRecords, endAt, windowMs)
  }

  getSegmentSummaries(endAt: number, windowMs = this.config.retentionMs): HistoricalSegmentSummary[] {
    const observations = this.getObservations(endAt, windowMs)
    const behaviors = this.getBehaviorRecords(endAt, windowMs)
    const hazards = this.getHazardRecords(endAt, windowMs)
    const congestionEvents = this.getCongestionRecords(endAt, windowMs)
    const groups = new Map<string, HistoricalSegmentObservation[]>()
    for (const observation of observations) {
      const group = groups.get(observation.segmentId) ?? []
      group.push(observation)
      groups.set(observation.segmentId, group)
    }

    return [...groups.entries()].map(([segmentId, rows]) => {
      const behaviorRows = behaviors.filter((record) => record.segmentId === segmentId)
      const hazardRows = hazards.filter((record) => record.segmentId === segmentId)
      const congestionRows = congestionEvents.filter((record) => record.segmentId === segmentId)
      const trafficRows = rows.filter((row) => row.congestionDataAvailable)
      const days = new Set(rows.map((row) => utcDay(row.timestamp)))
      const behaviorEventsByType: Partial<Record<BehaviorEvent['type'], number>> = {}
      for (const record of behaviorRows) {
        behaviorEventsByType[record.type] = (behaviorEventsByType[record.type] ?? 0) + 1
      }
      return {
        segmentId,
        routeId: rows[0].routeId,
        center: { ...rows[rows.length - 1].center },
        sampleCount: rows.length,
        distinctDayCount: days.size,
        vehicleObservationCount: rows.reduce((total, row) => total + row.vehicleCount, 0),
        trafficSampleCount: trafficRows.length,
        averageSpeedKph: average(rows.map((row) => row.averageSpeedKph)),
        averageBaselineSpeedKph: average(rows.map((row) => row.baselineSpeedKph)),
        averageDensityVehiclesPerKm: average(rows.map((row) => row.densityVehiclesPerKm)),
        congestionFrequency: trafficRows.length
          ? trafficRows.filter((row) => row.isCongested).length / trafficRows.length
          : null,
        congestionEventCount: congestionRows.length,
        behaviorEventCount: behaviorRows.length,
        behaviorEventsByType,
        hazardObservationCount: hazardRows.length,
        firstObservedAt: rows[0].timestamp,
        lastObservedAt: rows[rows.length - 1].timestamp,
        sufficient: rows.length >= this.config.minimumObservations,
      }
    }).sort((left, right) => left.segmentId.localeCompare(right.segmentId))
  }

  getSnapshot(endAt: number, windowMs = this.config.retentionMs): HistoricalMobilitySnapshot {
    validateWindow(endAt, windowMs)
    const observations = this.getObservations(endAt, windowMs)
    return {
      analyzedAt: endAt,
      windowStart: endAt - windowMs,
      windowEnd: endAt,
      summaries: this.getSegmentSummaries(endAt, windowMs),
      quality: this.getDataQuality(observations.length),
    }
  }

  getDataQuality(acceptedObservations = this.observations.size): HistoricalDataQuality {
    return {
      acceptedObservations,
      rejectedObservations: this.rejectedObservations,
      missingSegments: this.missingSegments,
      retentionMs: this.config.retentionMs,
    }
  }

  getConfig(): HistoricalMobilityConfig {
    return { ...this.config }
  }

  reset(): void {
    this.observations.clear()
    this.behaviorRecords.clear()
    this.hazardRecords.clear()
    this.congestionRecords.clear()
    this.seenBehaviorIds.clear()
    this.seenHazardIds.clear()
    this.seenCongestionIds.clear()
    this.rejectedObservations = 0
    this.missingSegments = 0
  }

  private prune(now: number): void {
    const oldestKept = now - this.config.retentionMs
    pruneMap(this.observations, (item) => item.timestamp, oldestKept)
    pruneMap(this.behaviorRecords, (item) => item.timestamp, oldestKept)
    pruneMap(this.hazardRecords, (item) => item.timestamp, oldestKept)
    pruneMap(this.congestionRecords, (item) => item.timestamp, oldestKept)
    pruneMap(this.seenBehaviorIds, (timestamp) => timestamp, oldestKept)
    pruneMap(this.seenHazardIds, (timestamp) => timestamp, oldestKept)
    pruneMap(this.seenCongestionIds, (timestamp) => timestamp, oldestKept)
    while (this.observations.size > this.config.maximumObservations) {
      const oldestKey = this.observations.keys().next().value
      if (oldestKey === undefined) break
      this.observations.delete(oldestKey)
    }
  }
}

function validateConfig(config: HistoricalMobilityConfig): void {
  if (
    !Number.isFinite(config.retentionMs) || config.retentionMs <= 0 ||
    !Number.isInteger(config.maximumObservations) || config.maximumObservations < 1 ||
    !Number.isInteger(config.minimumObservations) || config.minimumObservations < 1 ||
    !Number.isFinite(config.bucketDurationMs) || config.bucketDurationMs <= 0 ||
    !Number.isFinite(config.eventSnapDistanceMeters) || config.eventSnapDistanceMeters <= 0
  ) {
    throw new RangeError('Historical mobility configuration contains an invalid retention, capacity, or sufficiency threshold.')
  }
}

function isValidTrafficSegment(segment: TrafficSegment): boolean {
  return Boolean(segment && typeof segment === 'object') &&
    typeof segment.id === 'string' && segment.id.length > 0 &&
    typeof segment.routeId === 'string' &&
    isValidCoordinate(segment.center) &&
    Number.isFinite(segment.lengthKm) && segment.lengthKm > 0 &&
    Number.isInteger(segment.vehicleCount) && segment.vehicleCount >= 0 &&
    Number.isFinite(segment.densityVehiclesPerKm) && segment.densityVehiclesPerKm >= 0 &&
    isValidSpeed(segment.averageSpeedKph) &&
    isValidSpeed(segment.baselineSpeedKph) &&
    Number.isFinite(segment.slowdownKph) &&
    ['clear', 'moderate', 'heavy', 'insufficient-data'].includes(segment.severity) &&
    typeof segment.isCongested === 'boolean'
}

function isValidBehaviorEvent(event: BehaviorEvent): boolean {
  return Boolean(event && typeof event === 'object') &&
    typeof event.id === 'string' && event.id.length > 0 &&
    typeof event.vehicleId === 'string' && event.vehicleId.length > 0 &&
    VALID_BEHAVIOR_TYPES.has(event.type) &&
    Number.isFinite(event.timestamp) && event.timestamp >= 0 &&
    isValidCoordinate(event.location) &&
    Number.isFinite(event.measuredValue) &&
    Number.isFinite(event.threshold) &&
    ['low', 'medium', 'high'].includes(event.severity) &&
    typeof event.explanation === 'string'
}

function isValidHazardEvidence(item: HazardAnalysis['clusters'][number]['evidence'][number]): boolean {
  return Boolean(item && typeof item === 'object') &&
    typeof item.id === 'string' && item.id.length > 0 &&
    typeof item.vehicleId === 'string' && item.vehicleId.length > 0 &&
    Number.isFinite(item.timestamp) && item.timestamp >= 0 &&
    isValidCoordinate(item.location) &&
    ['low', 'medium', 'high', 'critical'].includes(item.severity) &&
    typeof item.explanation === 'string'
}

function isValidTrafficEvent(event: TrafficEvent): boolean {
  return Boolean(event && typeof event === 'object') &&
    typeof event.id === 'string' && event.id.length > 0 &&
    typeof event.segmentId === 'string' &&
    Number.isFinite(event.timestamp) && event.timestamp >= 0 &&
    Number.isInteger(event.vehicleCount) && event.vehicleCount >= 0 &&
    isValidSpeed(event.averageSpeedKph) &&
    isValidSpeed(event.baselineSpeedKph) &&
    typeof event.explanation === 'string'
}

function isValidCoordinate(point: { latitude: number; longitude: number }): boolean {
  return Boolean(point && typeof point === 'object') &&
    Number.isFinite(point.latitude) && Math.abs(point.latitude) <= 90 &&
    Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180
}

function isValidSpeed(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 300
}

function findNearestSegment(
  location: { latitude: number; longitude: number },
  rows: readonly HistoricalSegmentObservation[],
  maximumDistanceMeters: number,
): HistoricalSegmentObservation | undefined {
  let nearest: HistoricalSegmentObservation | undefined
  let nearestDistance = maximumDistanceMeters
  for (const row of rows) {
    const distance = distanceBetweenMeters(location, row.center)
    if (distance <= nearestDistance) {
      nearest = row
      nearestDistance = distance
    }
  }
  return nearest
}

function filterRecords<T extends { timestamp: number }>(
  records: Map<string, T>,
  endAt: number,
  windowMs: number,
): T[] {
  validateWindow(endAt, windowMs)
  return [...records.values()]
    .filter((record) => record.timestamp >= endAt - windowMs && record.timestamp <= endAt)
    .sort((left, right) => left.timestamp - right.timestamp)
    .map((record) => ({ ...record }))
}

function pruneMap<T>(
  map: Map<string, T>,
  getTimestamp: (item: T) => number,
  oldestKept: number,
): void {
  for (const [key, item] of map) {
    if (getTimestamp(item) < oldestKept) map.delete(key)
  }
}

function observationKey(segmentId: string, timestamp: number): string {
  return `${segmentId}\u0000${timestamp}`
}

function isWithinRetention(timestamp: number, now: number, retentionMs: number): boolean {
  return timestamp <= now && now - timestamp <= retentionMs
}

function validateWindow(endAt: number, windowMs: number): void {
  if (!Number.isFinite(endAt) || endAt < 0 || !Number.isFinite(windowMs) || windowMs <= 0) {
    throw new RangeError('Historical queries require a finite non-negative end time and positive window.')
  }
}

function utcDay(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10)
}

function average(values: readonly number[]): number {
  return values.length ? values.reduce((total, value) => total + value, 0) / values.length : 0
}
