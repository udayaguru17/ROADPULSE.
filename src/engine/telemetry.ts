import type { VehicleTelemetry } from '../types/mobility.ts'
import type { TelemetryProvenance, TelemetryQualityFlag } from '../types/telemetry.ts'

const VALID_QUALITY_FLAGS = new Set<TelemetryQualityFlag>([
  'heading-unavailable',
  'gps-accuracy-unavailable',
  'route-enrichment-unavailable',
  'delayed',
  'out-of-order',
  'invalid-enrichment',
  'engine-enrichment-unavailable',
  'imported',
])

export function isValidTelemetry(value: unknown): value is VehicleTelemetry {
  if (!value || typeof value !== 'object') return false
  const telemetry = value as Partial<VehicleTelemetry>
  return typeof telemetry.id === 'string' &&
    telemetry.id.length > 0 &&
    isFiniteInRange(telemetry.latitude, -90, 90) &&
    isFiniteInRange(telemetry.longitude, -180, 180) &&
    isFiniteInRange(telemetry.speedKph, 0, 300) &&
    isFiniteInRange(telemetry.headingDegrees, 0, 360) &&
    isFiniteInRange(telemetry.timestamp, 0, Number.MAX_SAFE_INTEGER) &&
    isFiniteInRange(telemetry.segmentLengthKm, Number.MIN_VALUE, 100) &&
    isFiniteInRange(telemetry.baselineSpeedKph, 0, 300) &&
    isFiniteInRange(telemetry.speedLimitKph, 1, 300) &&
    isFiniteInRange(telemetry.idleDurationMs, 0, Number.MAX_SAFE_INTEGER) &&
    isValidCoordinate(telemetry.segmentCenter) &&
    (telemetry.tenantId === undefined || nonEmptyString(telemetry.tenantId)) &&
    (telemetry.fleetId === undefined || nonEmptyString(telemetry.fleetId)) &&
    (telemetry.provenance === undefined || isValidProvenance(telemetry.provenance)) &&
    typeof telemetry.routeId === 'string' &&
    typeof telemetry.segmentId === 'string' &&
    ['moving', 'idle', 'stopped'].includes(telemetry.status ?? '') &&
    ['sedan', 'van', 'bus', 'emergency'].includes(telemetry.type ?? '')
}

function isValidProvenance(value: TelemetryProvenance): boolean {
  const sourceTypeIsValid = ['simulation', 'gps', 'telematics'].includes(value.sourceType)
  const simulationIsValid = value.sourceType === 'simulation'
    ? Boolean(
        value.simulation &&
        typeof value.simulation.scenarioId === 'string' &&
        value.simulation.scenarioId.trim() &&
        Number.isInteger(value.simulation.seed) &&
        Number.isInteger(value.simulation.tick) &&
        value.simulation.tick >= 0,
      )
    : value.simulation === undefined
  return nonEmptyString(value.sourceId) &&
    nonEmptyString(value.providerName) &&
    sourceTypeIsValid &&
    nonEmptyString(value.providerEventId) &&
    isFiniteInRange(value.ingestionTimestampMs, 0, Number.MAX_SAFE_INTEGER) &&
    (value.gpsAccuracyMeters === undefined || isFiniteInRange(value.gpsAccuracyMeters, 0, 100_000)) &&
    Array.isArray(value.qualityFlags) &&
    value.qualityFlags.every((flag) => VALID_QUALITY_FLAGS.has(flag)) &&
    simulationIsValid
}

function isValidCoordinate(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const coordinate = value as { latitude?: unknown; longitude?: unknown }
  return isFiniteInRange(coordinate.latitude, -90, 90) &&
    isFiniteInRange(coordinate.longitude, -180, 180)
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isFiniteInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}
