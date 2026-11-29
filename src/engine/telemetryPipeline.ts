import type { VehicleTelemetry } from '../types/mobility.ts'
import type {
  NormalizedTelemetryObservation,
  RoadSegmentEnrichment,
  TelemetryDecisionStatus,
  TelemetryEnrichment,
  TelemetryIngestionDecision,
  TelemetryIngestionIssue,
  TelemetryIngestionReport,
  TelemetryProvenance,
  TelemetryQualityFlag,
  TelemetrySourceType,
  VehicleStatus,
  VehicleType,
} from '../types/telemetry.ts'
import { isValidTelemetry } from './telemetry.ts'

export type ProviderAdapterContext = {
  ingestionTimestampMs: number
  simulationTick?: number
}

export interface ProviderAdapter<TProviderRecord, TNormalizedRecord> {
  readonly sourceId: string
  readonly providerName: string
  normalize(record: TProviderRecord, context: ProviderAdapterContext): TNormalizedRecord
}

export interface TelemetryProviderAdapter<TProviderRecord>
  extends ProviderAdapter<TProviderRecord, NormalizedTelemetryObservation> {
  readonly sourceType: TelemetrySourceType
}

export type TelemetryPipelineConfig = {
  maximumObservationAgeMs: number
  maximumFutureSkewMs: number
  maximumOutOfOrderMs: number
  deduplicationRetentionMs: number
  maximumDeduplicationEntries: number
}

export const DEFAULT_TELEMETRY_PIPELINE_CONFIG: TelemetryPipelineConfig = {
  maximumObservationAgeMs: 5 * 60_000,
  maximumFutureSkewMs: 30_000,
  maximumOutOfOrderMs: 2 * 60_000,
  deduplicationRetentionMs: 24 * 60 * 60_000,
  maximumDeduplicationEntries: 50_000,
}

type ValidationResult = {
  observation?: NormalizedTelemetryObservation
  issues: TelemetryIngestionIssue[]
}

type SeenProviderEvent = {
  sourceId: string
  ingestionTimestampMs: number
}

type LatestVehicleEvent = {
  sourceId: string
  eventTimestampMs: number
  ingestionTimestampMs: number
}

const VALID_SOURCE_TYPES = new Set<TelemetrySourceType>(['simulation', 'gps', 'telematics'])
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
const VALID_STATUSES = new Set<VehicleStatus>(['moving', 'idle', 'stopped'])
const VALID_VEHICLE_TYPES = new Set<VehicleType>(['sedan', 'van', 'bus', 'emergency'])

export class TelemetryPipeline {
  private readonly config: TelemetryPipelineConfig
  private readonly seenProviderEvents = new Map<string, SeenProviderEvent>()
  private readonly latestVehicleEvents = new Map<string, LatestVehicleEvent>()

  constructor(config: Partial<TelemetryPipelineConfig> = {}) {
    this.config = { ...DEFAULT_TELEMETRY_PIPELINE_CONFIG, ...config }
    validateConfig(this.config)
  }

  seedLatestVehicleEvent(event: {
    tenantId: string
    fleetId: string
    sourceId: string
    vehicleId: string
    eventTimestampMs: number
    ingestionTimestampMs: number
  }): void {
    if (
      !nonEmptyString(event.tenantId) ||
      !nonEmptyString(event.fleetId) ||
      !nonEmptyString(event.sourceId) ||
      !nonEmptyString(event.vehicleId) ||
      !isTimestamp(event.eventTimestampMs) ||
      !isTimestamp(event.ingestionTimestampMs)
    ) {
      throw new RangeError('Latest telemetry state requires valid organization, fleet, source, vehicle, and timestamp values.')
    }

    const key = JSON.stringify([
      event.tenantId,
      event.fleetId,
      event.sourceId,
      event.vehicleId,
    ])
    const current = this.latestVehicleEvents.get(key)
    if (!current || event.eventTimestampMs > current.eventTimestampMs) {
      this.latestVehicleEvents.set(key, {
        sourceId: event.sourceId,
        eventTimestampMs: event.eventTimestampMs,
        ingestionTimestampMs: event.ingestionTimestampMs,
      })
    }
  }

  ingestBatch(records: readonly unknown[]): TelemetryIngestionReport {
    const pruneTimeBySource = new Map<string, number>()
    const validations = records.map(validateObservation)
    for (const validation of validations) {
      const observation = validation.observation
      if (!observation) continue
      const { sourceId, ingestionTimestampMs } = observation.provenance
      const previousTime = pruneTimeBySource.get(sourceId) ?? 0
      pruneTimeBySource.set(
        sourceId,
        Math.max(previousTime, ingestionTimestampMs),
      )
    }
    for (const [sourceId, timestamp] of pruneTimeBySource) this.prune(sourceId, timestamp)

    const decisions = records.map((record, index) => this.ingestOne(record, validations[index]))
    const count = (status: TelemetryDecisionStatus) =>
      decisions.filter((decision) => decision.status === status).length
    const acceptedCount = count('accepted') + count('accepted-delayed')
    return {
      receivedCount: records.length,
      acceptedCount,
      rejectedCount: count('invalid') + count('future') + count('stale') + count('out-of-order'),
      duplicateCount: count('duplicate'),
      staleCount: count('stale'),
      futureCount: count('future'),
      outOfOrderCount: count('out-of-order'),
      invalidCount: count('invalid'),
      delayedCount: count('accepted-delayed'),
      decisions,
    }
  }

  resetSource(sourceId: string): void {
    for (const [key, event] of this.seenProviderEvents) {
      if (event.sourceId === sourceId) this.seenProviderEvents.delete(key)
    }
    for (const [key, event] of this.latestVehicleEvents) {
      if (event.sourceId === sourceId) this.latestVehicleEvents.delete(key)
    }
  }

  private ingestOne(record: unknown, validation: ValidationResult): TelemetryIngestionDecision {
    const identity = getRecordIdentity(record)
    if (!validation.observation) {
      return decision('invalid', identity, undefined, false, false, validation.issues)
    }

    const observation = validation.observation
    const provenance = observation.provenance

    const eventKey = providerEventKey(observation)
    if (this.seenProviderEvents.has(eventKey)) {
      return decision('duplicate', identity, undefined, false, false, [
        ...validation.issues,
        issue('DUPLICATE_PROVIDER_EVENT', 'warning', 'Provider event ID was already accepted for this source.'),
      ])
    }

    const ingestionTimestampMs = provenance.ingestionTimestampMs
    if (observation.eventTimestampMs - ingestionTimestampMs > this.config.maximumFutureSkewMs) {
      return decision('future', identity, undefined, false, false, [
        ...validation.issues,
        issue('FUTURE_TIMESTAMP', 'error', 'Event time exceeds the configured future-skew allowance.'),
      ])
    }
    if (ingestionTimestampMs - observation.eventTimestampMs > this.config.maximumObservationAgeMs) {
      return decision('stale', identity, undefined, false, false, [
        ...validation.issues,
        issue('STALE_OBSERVATION', 'warning', 'Observation is older than the configured maximum age.'),
      ])
    }

    const vehicleKey = vehicleStreamKey(observation)
    const latest = this.latestVehicleEvents.get(vehicleKey)
    let status: TelemetryDecisionStatus = 'accepted'
    let realtimeEligible = true
    let acceptedObservation = observation
    if (latest && observation.eventTimestampMs < latest.eventTimestampMs) {
      const delayMs = latest.eventTimestampMs - observation.eventTimestampMs
      if (delayMs > this.config.maximumOutOfOrderMs) {
        return decision('out-of-order', identity, undefined, false, false, [
          ...validation.issues,
          issue('OUT_OF_ORDER', 'warning', 'Observation is older than the accepted vehicle state by more than the configured ordering window.'),
        ])
      }
      status = 'accepted-delayed'
      realtimeEligible = false
      acceptedObservation = withQualityFlags(observation, ['delayed', 'out-of-order'])
      validation.issues.push(
        issue('OUT_OF_ORDER', 'warning', 'Delayed observation was accepted for caller-side historical processing and excluded from real-time engine updates.'),
      )
    } else {
      this.latestVehicleEvents.set(vehicleKey, {
        sourceId: provenance.sourceId,
        eventTimestampMs: observation.eventTimestampMs,
        ingestionTimestampMs,
      })
      while (this.latestVehicleEvents.size > this.config.maximumDeduplicationEntries) {
        const oldestKey = this.latestVehicleEvents.keys().next().value
        if (oldestKey === undefined) break
        this.latestVehicleEvents.delete(oldestKey)
      }
    }

    this.seenProviderEvents.set(eventKey, {
      sourceId: provenance.sourceId,
      ingestionTimestampMs,
    })
    while (this.seenProviderEvents.size > this.config.maximumDeduplicationEntries) {
      const oldestKey = this.seenProviderEvents.keys().next().value
      if (oldestKey === undefined) break
      this.seenProviderEvents.delete(oldestKey)
    }

    const engineEligible = toEngineVehicleTelemetry(acceptedObservation) !== undefined
    return decision(
      status,
      identity,
      acceptedObservation,
      realtimeEligible,
      engineEligible,
      validation.issues,
    )
  }

  private prune(sourceId: string, now: number): void {
    const oldestKept = now - this.config.deduplicationRetentionMs
    for (const [key, event] of this.seenProviderEvents) {
      if (event.sourceId === sourceId && event.ingestionTimestampMs < oldestKept) {
        this.seenProviderEvents.delete(key)
      }
    }
    for (const [key, event] of this.latestVehicleEvents) {
      if (event.sourceId === sourceId && event.ingestionTimestampMs < oldestKept) {
        this.latestVehicleEvents.delete(key)
      }
    }
  }
}

export function toEngineVehicleTelemetry(
  observation: NormalizedTelemetryObservation,
): VehicleTelemetry | undefined {
  const enrichment = observation.enrichment
  const roadSegment = enrichment?.roadSegment
  if (
    observation.headingDegrees === undefined ||
    !enrichment?.status ||
    !enrichment.type ||
    enrichment.idleDurationMs === undefined ||
    !roadSegment
  ) return undefined

  const vehicle: VehicleTelemetry = {
    id: observation.vehicleId,
    tenantId: observation.tenantId,
    fleetId: observation.fleetId,
    latitude: observation.latitude,
    longitude: observation.longitude,
    speedKph: observation.speedKph,
    headingDegrees: observation.headingDegrees,
    timestamp: observation.eventTimestampMs,
    status: enrichment.status,
    type: enrichment.type,
    routeId: roadSegment.routeId,
    segmentId: roadSegment.segmentId,
    segmentLengthKm: roadSegment.segmentLengthKm,
    segmentCenter: { ...roadSegment.segmentCenter },
    baselineSpeedKph: roadSegment.baselineSpeedKph,
    speedLimitKph: roadSegment.speedLimitKph,
    idleDurationMs: enrichment.idleDurationMs,
    provenance: cloneProvenance(observation.provenance),
  }
  return isValidTelemetry(vehicle) ? vehicle : undefined
}

function validateObservation(value: unknown): ValidationResult {
  if (!isRecord(value)) {
    return { issues: [issue('INVALID_RECORD', 'error', 'Observation must be an object.')] }
  }

  const candidate = value as Partial<NormalizedTelemetryObservation>
  const issues: TelemetryIngestionIssue[] = []
  const provenance = isRecord(candidate.provenance)
    ? candidate.provenance as Partial<TelemetryProvenance>
    : undefined

  if (!nonEmptyString(candidate.vehicleId)) issues.push(issue('MISSING_VEHICLE_ID', 'error', 'Vehicle identity is required.'))
  if (!provenance || !nonEmptyString(provenance.sourceId)) issues.push(issue('MISSING_SOURCE_ID', 'error', 'Source identity is required.'))
  if (!provenance || !nonEmptyString(provenance.providerName)) issues.push(issue('MISSING_PROVIDER_NAME', 'error', 'Provider name is required.'))
  if (!provenance || !nonEmptyString(provenance.providerEventId)) issues.push(issue('MISSING_PROVIDER_EVENT_ID', 'error', 'Provider event identity is required.'))
  if (!provenance || !VALID_SOURCE_TYPES.has(provenance.sourceType as TelemetrySourceType)) {
    issues.push(issue('INVALID_SOURCE_TYPE', 'error', 'Source type must be simulation, gps, or telematics.'))
  }
  if (
    !isTimestamp(candidate.eventTimestampMs) ||
    !provenance ||
    !isTimestamp(provenance.ingestionTimestampMs)
  ) {
    issues.push(issue('INVALID_TIMESTAMP', 'error', 'Event and ingestion timestamps must be finite non-negative epoch milliseconds.'))
  }
  if (!isFiniteInRange(candidate.latitude, -90, 90)) issues.push(issue('INVALID_LATITUDE', 'error', 'Latitude must be between -90 and 90 degrees.'))
  if (!isFiniteInRange(candidate.longitude, -180, 180)) issues.push(issue('INVALID_LONGITUDE', 'error', 'Longitude must be between -180 and 180 degrees.'))
  if (!isFiniteInRange(candidate.speedKph, 0, 300)) issues.push(issue('INVALID_SPEED', 'error', 'Speed must be between 0 and 300 km/h.'))
  if (
    candidate.headingDegrees !== undefined &&
    !isFiniteInRange(candidate.headingDegrees, 0, 360)
  ) issues.push(issue('INVALID_HEADING', 'error', 'Heading must be between 0 and 360 degrees when supplied.'))
  if (
    provenance?.gpsAccuracyMeters !== undefined &&
    !isFiniteInRange(provenance.gpsAccuracyMeters, 0, 100_000)
  ) issues.push(issue('INVALID_GPS_ACCURACY', 'error', 'GPS accuracy must be between 0 and 100000 meters when supplied.'))
  if (
    !provenance ||
    !Array.isArray(provenance.qualityFlags) ||
    provenance.qualityFlags.some((flag) => typeof flag !== 'string' || !VALID_QUALITY_FLAGS.has(flag as TelemetryQualityFlag))
  ) issues.push(issue('INVALID_QUALITY_FLAGS', 'error', 'Quality flags must be an array of supported flags.'))
  if (candidate.tenantId !== undefined && !nonEmptyString(candidate.tenantId)) {
    issues.push(issue('INVALID_RECORD', 'error', 'Tenant identity must be a non-empty string when supplied.'))
  }
  if (candidate.fleetId !== undefined && !nonEmptyString(candidate.fleetId)) {
    issues.push(issue('INVALID_RECORD', 'error', 'Fleet identity must be a non-empty string when supplied.'))
  }

  const sourceType = provenance?.sourceType
  if (sourceType === 'simulation' && !isValidSimulationProvenance(provenance?.simulation)) {
    issues.push(issue('INVALID_SIMULATION_PROVENANCE', 'error', 'Simulation records require scenario, integer seed, and non-negative tick provenance.'))
  } else if (sourceType !== 'simulation' && provenance?.simulation !== undefined) {
    issues.push(issue('INVALID_SIMULATION_PROVENANCE', 'error', 'Real-provider records cannot carry simulation provenance.'))
  }

  if (issues.some((item) => item.severity === 'error')) return { issues }

  const qualityFlags = [...provenance!.qualityFlags!]
  const addFlag = (flag: TelemetryQualityFlag) => {
    if (!qualityFlags.includes(flag)) qualityFlags.push(flag)
  }
  if (candidate.headingDegrees === undefined) {
    addFlag('heading-unavailable')
    issues.push(issue('HEADING_UNAVAILABLE', 'warning', 'Heading was not supplied by the provider.'))
  }
  if (provenance!.gpsAccuracyMeters === undefined) {
    addFlag('gps-accuracy-unavailable')
    issues.push(issue('GPS_ACCURACY_UNAVAILABLE', 'warning', 'GPS accuracy was not supplied by the provider.'))
  }

  const enrichment = normalizeEnrichment(candidate.enrichment)
  if (candidate.enrichment !== undefined && !enrichment) {
    addFlag('invalid-enrichment')
    issues.push(issue('INVALID_ENRICHMENT', 'warning', 'Invalid optional enrichment was excluded; the base telemetry observation remains usable.'))
  } else if (!enrichment?.roadSegment) {
    addFlag('route-enrichment-unavailable')
    issues.push(issue('ROUTE_ENRICHMENT_UNAVAILABLE', 'info', 'Road-segment enrichment is unavailable; the existing engine contract cannot consume this observation yet.'))
  }
  if (
    candidate.headingDegrees === undefined ||
    !enrichment?.status ||
    !enrichment.type ||
    enrichment.idleDurationMs === undefined ||
    !enrichment.roadSegment
  ) {
    addFlag('engine-enrichment-unavailable')
    issues.push(issue(
      'ENGINE_ENRICHMENT_UNAVAILABLE',
      'info',
      'The existing engine contract requires heading, vehicle state/type, idle duration, and complete road-segment enrichment.',
    ))
  }

  const normalized: NormalizedTelemetryObservation = {
    tenantId: candidate.tenantId,
    fleetId: candidate.fleetId,
    vehicleId: candidate.vehicleId!,
    eventTimestampMs: candidate.eventTimestampMs!,
    latitude: candidate.latitude!,
    longitude: candidate.longitude!,
    speedKph: candidate.speedKph!,
    headingDegrees: candidate.headingDegrees,
    provenance: {
      sourceId: provenance!.sourceId!,
      providerName: provenance!.providerName!,
      sourceType: provenance!.sourceType as TelemetrySourceType,
      providerEventId: provenance!.providerEventId!,
      ingestionTimestampMs: provenance!.ingestionTimestampMs!,
      gpsAccuracyMeters: provenance!.gpsAccuracyMeters,
      qualityFlags,
      simulation: provenance!.simulation,
    },
    enrichment,
  }
  return { observation: normalized, issues }
}

function normalizeEnrichment(value: unknown): TelemetryEnrichment | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) return undefined
  const candidate = value as Partial<TelemetryEnrichment>
  if (
    candidate.status !== undefined &&
    !VALID_STATUSES.has(candidate.status as VehicleStatus)
  ) return undefined
  if (candidate.type !== undefined && !VALID_VEHICLE_TYPES.has(candidate.type as VehicleType)) return undefined
  if (
    candidate.idleDurationMs !== undefined &&
    !isFiniteInRange(candidate.idleDurationMs, 0, Number.MAX_SAFE_INTEGER)
  ) return undefined
  let roadSegment: RoadSegmentEnrichment | undefined
  if (candidate.roadSegment !== undefined) {
    if (!isValidRoadSegment(candidate.roadSegment)) return undefined
    roadSegment = {
      ...candidate.roadSegment,
      segmentCenter: { ...candidate.roadSegment.segmentCenter },
    }
  }
  return {
    status: candidate.status,
    type: candidate.type,
    idleDurationMs: candidate.idleDurationMs,
    roadSegment,
  }
}

function isValidRoadSegment(value: unknown): value is RoadSegmentEnrichment {
  if (!isRecord(value)) return false
  const segment = value as Partial<RoadSegmentEnrichment>
  return nonEmptyString(segment.routeId) &&
    nonEmptyString(segment.segmentId) &&
    isFiniteInRange(segment.segmentLengthKm, Number.MIN_VALUE, 100) &&
    isValidCoordinate(segment.segmentCenter) &&
    isFiniteInRange(segment.baselineSpeedKph, 0, 300) &&
    isFiniteInRange(segment.speedLimitKph, 1, 300)
}

function isValidSimulationProvenance(value: unknown): boolean {
  if (!isRecord(value)) return false
  const provenance = value as { scenarioId?: unknown; seed?: unknown; tick?: unknown }
  return nonEmptyString(provenance.scenarioId) &&
    typeof provenance.seed === 'number' &&
    Number.isInteger(provenance.seed) &&
    typeof provenance.tick === 'number' &&
    Number.isInteger(provenance.tick) &&
    provenance.tick >= 0
}

function withQualityFlags(
  observation: NormalizedTelemetryObservation,
  flags: readonly TelemetryQualityFlag[],
): NormalizedTelemetryObservation {
  const qualityFlags = [...observation.provenance.qualityFlags]
  for (const flag of flags) {
    if (!qualityFlags.includes(flag)) qualityFlags.push(flag)
  }
  return {
    ...observation,
    provenance: { ...observation.provenance, qualityFlags },
  }
}

function cloneProvenance(provenance: TelemetryProvenance): TelemetryProvenance {
  return {
    ...provenance,
    qualityFlags: [...provenance.qualityFlags],
    simulation: provenance.simulation ? { ...provenance.simulation } : undefined,
  }
}

function getRecordIdentity(value: unknown): Pick<TelemetryIngestionDecision, 'vehicleId' | 'sourceId' | 'providerEventId'> {
  if (!isRecord(value)) return {}
  const record = value as Partial<NormalizedTelemetryObservation>
  const provenance = isRecord(record.provenance)
    ? record.provenance as Partial<TelemetryProvenance>
    : undefined
  return {
    vehicleId: typeof record.vehicleId === 'string' ? record.vehicleId : undefined,
    sourceId: typeof provenance?.sourceId === 'string' ? provenance.sourceId : undefined,
    providerEventId: typeof provenance?.providerEventId === 'string' ? provenance.providerEventId : undefined,
  }
}

function decision(
  status: TelemetryDecisionStatus,
  identity: Pick<TelemetryIngestionDecision, 'vehicleId' | 'sourceId' | 'providerEventId'>,
  observation: NormalizedTelemetryObservation | undefined,
  realtimeEligible: boolean,
  engineEligible: boolean,
  issues: readonly TelemetryIngestionIssue[],
): TelemetryIngestionDecision {
  return { status, ...identity, observation, realtimeEligible, engineEligible, issues }
}

function providerEventKey(observation: NormalizedTelemetryObservation): string {
  return JSON.stringify([
    observation.tenantId ?? '',
    observation.fleetId ?? '',
    observation.provenance.sourceId,
    observation.vehicleId,
    observation.provenance.providerEventId,
  ])
}

function vehicleStreamKey(observation: NormalizedTelemetryObservation): string {
  return JSON.stringify([
    observation.tenantId ?? '',
    observation.fleetId ?? '',
    observation.provenance.sourceId,
    observation.vehicleId,
  ])
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) &&
    value >= 0 && value <= Number.MAX_SAFE_INTEGER
}

function isFiniteInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}

function isValidCoordinate(value: unknown): boolean {
  if (!isRecord(value)) return false
  const coordinate = value as { latitude?: unknown; longitude?: unknown }
  return isFiniteInRange(coordinate.latitude, -90, 90) &&
    isFiniteInRange(coordinate.longitude, -180, 180)
}

function issue(
  code: TelemetryIngestionIssue['code'],
  severity: TelemetryIngestionIssue['severity'],
  message: string,
): TelemetryIngestionIssue {
  return { code, severity, message }
}

function validateConfig(config: TelemetryPipelineConfig): void {
  if (
    !Number.isFinite(config.maximumObservationAgeMs) || config.maximumObservationAgeMs <= 0 ||
    !Number.isFinite(config.maximumFutureSkewMs) || config.maximumFutureSkewMs < 0 ||
    !Number.isFinite(config.maximumOutOfOrderMs) || config.maximumOutOfOrderMs < 0 ||
    !Number.isFinite(config.deduplicationRetentionMs) || config.deduplicationRetentionMs <= 0 ||
    !Number.isInteger(config.maximumDeduplicationEntries) || config.maximumDeduplicationEntries < 1
  ) {
    throw new RangeError('Telemetry pipeline thresholds must be finite and within their supported ranges.')
  }
}
