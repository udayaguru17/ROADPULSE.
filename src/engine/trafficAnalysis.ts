import type {
  TrafficAnalysis,
  TrafficEvent,
  TrafficSegment,
  VehicleTelemetry,
} from '../types/mobility.ts'
import { isValidTelemetry } from './telemetry.ts'

export type TrafficAnalysisConfig = {
  minimumVehiclesPerSegment: number
  minimumDensityVehiclesPerKm: number
  minimumSlowdownKph: number
  heavySlowdownKph: number
}

export const DEFAULT_TRAFFIC_CONFIG: TrafficAnalysisConfig = {
  minimumVehiclesPerSegment: 4,
  minimumDensityVehiclesPerKm: 5,
  minimumSlowdownKph: 10,
  heavySlowdownKph: 22,
}

export function analyzeTraffic(
  observations: readonly VehicleTelemetry[],
  previous: TrafficAnalysis | undefined,
  timestamp: number,
  config: TrafficAnalysisConfig = DEFAULT_TRAFFIC_CONFIG,
): TrafficAnalysis {
  const groups = new Map<string, VehicleTelemetry[]>()
  for (const vehicle of observations) {
    if (!isValidTelemetry(vehicle) || vehicle.segmentLengthKm <= 0) continue
    const group = groups.get(vehicle.segmentId) ?? []
    group.push(vehicle)
    groups.set(vehicle.segmentId, group)
  }
  if (groups.size === 0) {
    return {
      analyzedAt: timestamp,
      status: 'insufficient-data',
      congestedSegmentCount: 0,
      segments: [],
      events: [],
    }
  }

  const segments: TrafficSegment[] = [...groups.entries()].map(([id, vehicles]) => {
    const first = vehicles[0]
    const averageSpeedKph = average(vehicles.map((vehicle) => vehicle.speedKph))
    const baselineSpeedKph = average(vehicles.map((vehicle) => vehicle.baselineSpeedKph))
    const densityVehiclesPerKm = vehicles.length / first.segmentLengthKm
    const slowdownKph = Math.max(0, baselineSpeedKph - averageSpeedKph)
    const enoughObservations =
      vehicles.length >= config.minimumVehiclesPerSegment &&
      densityVehiclesPerKm >= config.minimumDensityVehiclesPerKm
    const isCongested = enoughObservations && slowdownKph >= config.minimumSlowdownKph

    const severity: TrafficSegment['severity'] = !enoughObservations
      ? 'insufficient-data'
      : !isCongested
        ? 'clear'
        : slowdownKph >= config.heavySlowdownKph ? 'heavy' : 'moderate'

    return {
      id,
      routeId: first.routeId,
      center: first.segmentCenter,
      lengthKm: first.segmentLengthKm,
      vehicleCount: vehicles.length,
      densityVehiclesPerKm: round(densityVehiclesPerKm, 1),
      averageSpeedKph: round(averageSpeedKph, 1),
      baselineSpeedKph: round(baselineSpeedKph, 1),
      slowdownKph: round(slowdownKph, 1),
      severity,
      isCongested,
    }
  }).sort((left, right) => left.id.localeCompare(right.id))

  const events: TrafficEvent[] = []
  const previousIds = new Set(previous?.segments.filter((segment) => segment.isCongested).map((segment) => segment.id) ?? [])

  for (const segment of segments) {
    const wasCongested = previousIds.has(segment.id)
    if (segment.isCongested && !wasCongested) {
      events.push(makeTrafficEvent(segment, 'congestion-developing', timestamp))
    } else if (segment.severity !== 'insufficient-data' && !segment.isCongested && wasCongested) {
      events.push(makeTrafficEvent(segment, 'congestion-dissipating', timestamp))
    }
  }
  const congested = segments.filter((segment) => segment.isCongested)
  const observedSegments = segments.filter((segment) => segment.severity !== 'insufficient-data')
  const status = observedSegments.length === 0
    ? 'insufficient-data'
    : congested.length === 0
      ? 'clear'
      : congested.some((segment) => segment.severity === 'heavy') ? 'heavy' : 'moderate'

  return {
    analyzedAt: timestamp,
    status,
    congestedSegmentCount: congested.length,
    segments,
    events,
  }
}

function makeTrafficEvent(
  segment: TrafficSegment,
  type: TrafficEvent['type'],
  timestamp: number,
): TrafficEvent {
  const developing = type === 'congestion-developing'
  return {
    id: `${segment.id}:${type}:${timestamp}`,
    segmentId: segment.id,
    type,
    timestamp,
    severity: developing ? segment.severity : 'clear',
    vehicleCount: segment.vehicleCount,
    averageSpeedKph: segment.averageSpeedKph,
    baselineSpeedKph: segment.baselineSpeedKph,
    explanation: developing
      ? `${segment.vehicleCount} vehicles average ${segment.averageSpeedKph} km/h, ${segment.slowdownKph} km/h below the ${segment.baselineSpeedKph} km/h baseline.`
      : `Observed speed recovered to ${segment.averageSpeedKph} km/h; the segment no longer meets congestion criteria.`,
  }
}

function average(values: number[]): number {
  return values.reduce((total, value) => total + value, 0) / values.length
}

function round(value: number, digits: number): number {
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}
