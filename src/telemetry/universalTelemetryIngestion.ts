import { TelemetryPipeline } from '../engine/telemetryPipeline.ts'
import type {
  NormalizedTelemetryObservation,
  TelemetryIngestionReport,
  TelemetrySourceType,
} from '../types/telemetry.ts'
import {
  CONTROLLED_TEST_REPLAY_PROVIDER_NAME,
  CONTROLLED_TEST_REPLAY_SCENARIO_ID,
  CONTROLLED_TEST_REPLAY_SOURCE_ID,
} from '../types/telemetry.ts'
import {
  TelemetryPersistenceAdapter,
  type RegisteredTelemetryVehicle,
  type TelemetryPersistenceReport,
  type TelemetryPersistenceStore,
} from './telemetryPersistence.ts'

export type TelemetryIngestionMode = 'provider' | 'file-import' | 'test-replay' | 'integration-test'
export type TelemetryOrderingFeed = 'real' | 'test-replay'

export type LatestStoredTelemetryEvent = {
  vehicleDatabaseId: string
  eventTimestampMs: number
}

export type ManagedTelemetryIntegration = {
  id: string
  adapterKey: 'development-test'
  status: 'inactive' | 'active' | 'needs_attention'
}

export type MappedTelemetryDevice = {
  deviceId: string
  vehicle: RegisteredTelemetryVehicle
}

export type UniversalTelemetryStore = TelemetryPersistenceStore & {
  getOrganizationRole(userId: string, organizationId: string): Promise<string | null>
  findIntegration(
    organizationId: string,
    integrationId: string,
  ): Promise<ManagedTelemetryIntegration | null>
  findDeviceMappings(
    organizationId: string,
    integrationId: string,
    deviceIds: readonly string[],
  ): Promise<readonly MappedTelemetryDevice[]>
  recordIntegrationReceipt(
    integrationId: string,
    observationCount: number,
  ): Promise<void>
  findLatestEvents(
    organizationId: string,
    vehicleDatabaseIds: readonly string[],
    feed: TelemetryOrderingFeed,
  ): Promise<readonly LatestStoredTelemetryEvent[]>
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

export type UniversalTelemetryRequest = {
  organizationId: string
  mode: TelemetryIngestionMode
  records: readonly unknown[]
  replayId?: string
  integrationId?: string
}

export type UniversalTelemetryIngestionResult = {
  mode: TelemetryIngestionMode
  ingestion: TelemetryIngestionReport
  persistence: TelemetryPersistenceReport
}

export class TelemetryIngestionAuthorizationError extends Error {
  constructor(message = 'An authorized organization operator is required to ingest telemetry.') {
    super(message)
    this.name = 'TelemetryIngestionAuthorizationError'
  }
}

export class TelemetryIngestionRequestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TelemetryIngestionRequestError'
  }
}

export const MAX_UNIVERSAL_TELEMETRY_RECORDS = 20
export const TEST_REPLAY_SOURCE_ID = CONTROLLED_TEST_REPLAY_SOURCE_ID
export const TEST_REPLAY_PROVIDER_NAME = CONTROLLED_TEST_REPLAY_PROVIDER_NAME
export const TEST_REPLAY_SCENARIO_ID = CONTROLLED_TEST_REPLAY_SCENARIO_ID

const INGESTION_ROLES = new Set(['owner', 'admin', 'dispatcher'])

export class UniversalTelemetryIngestionService {
  private readonly store: UniversalTelemetryStore

  constructor(store: UniversalTelemetryStore) {
    this.store = store
  }

  async ingest(
    userId: string,
    request: unknown,
    now = Date.now(),
  ): Promise<UniversalTelemetryIngestionResult> {
    const validatedRequest = validateRequest(request, now)
    if (!readText(userId)) {
      throw new TelemetryIngestionAuthorizationError('An authenticated user is required.')
    }
    const role = await this.store.getOrganizationRole(userId, validatedRequest.organizationId)
    if (!role || !INGESTION_ROLES.has(role)) {
      throw new TelemetryIngestionAuthorizationError()
    }

    const integration = validatedRequest.mode === 'integration-test'
      ? await getActiveTestIntegration(this.store, validatedRequest)
      : null
    const deviceMappings = integration
      ? await this.store.findDeviceMappings(
          validatedRequest.organizationId,
          integration.id,
          [...new Set(validatedRequest.records.map(readDeviceId).filter(Boolean))],
        )
      : []
    const mappingByDeviceId = new Map(deviceMappings.map((mapping) => [mapping.deviceId, mapping]))
    const records = integration
      ? validatedRequest.records.map((record) => {
          const deviceId = readDeviceId(record)
          const mapping = mappingByDeviceId.get(deviceId)
          if (!mapping) {
            throw new TelemetryIngestionRequestError(
              `Device "${deviceId || '(missing)'}" is not mapped to a registered vehicle in this organization.`,
            )
          }
          return {
            ...(isRecord(record) ? record : {}),
            vehicleId: mapping.vehicle.externalId,
          }
        })
      : validatedRequest.records

    const ingestionTimestampMs = now
    const externalIds = [...new Set(records.map(readVehicleId).filter(Boolean))]
    const registeredVehicles = externalIds.length
      ? await this.store.findRegisteredVehicles(validatedRequest.organizationId, externalIds)
      : []
    const vehicleByExternalId = new Map(
      registeredVehicles.map((vehicle) => [vehicle.externalId, vehicle]),
    )
    const latestEvents = registeredVehicles.length
      ? await this.store.findLatestEvents(
          validatedRequest.organizationId,
          registeredVehicles.map((vehicle) => vehicle.id),
          validatedRequest.mode === 'test-replay' || validatedRequest.mode === 'integration-test'
            ? 'test-replay'
            : 'real',
        )
      : []
    const latestByDatabaseId = new Map(
      latestEvents.map((event) => [event.vehicleDatabaseId, event]),
    )

    const observations = records.map((record, index) =>
      adaptUniversalTelemetry(record, {
        organizationId: validatedRequest.organizationId,
        fleetId: vehicleByExternalId.get(readVehicleId(record))?.fleetId,
        ingestionTimestampMs,
        mode: validatedRequest.mode,
        replayId: validatedRequest.replayId,
        integrationId: validatedRequest.integrationId,
        recordIndex: index,
      }),
    )
    const pipeline = new TelemetryPipeline()
    for (const observation of observations) {
      const vehicle = vehicleByExternalId.get(observation.vehicleId)
      if (!vehicle || !observation.provenance.sourceId) continue
      const latest = latestByDatabaseId.get(vehicle.id)
      if (!latest) continue
      pipeline.seedLatestVehicleEvent({
        tenantId: validatedRequest.organizationId,
        fleetId: vehicle.fleetId,
        sourceId: observation.provenance.sourceId,
        vehicleId: observation.vehicleId,
        eventTimestampMs: latest.eventTimestampMs,
        ingestionTimestampMs,
      })
    }

    const ingestion = pipeline.ingestBatch(observations)
    const persistence = await new TelemetryPersistenceAdapter(this.store).persistAccepted(
      validatedRequest.organizationId,
      ingestion,
      {
        allowSimulation: validatedRequest.mode === 'test-replay' ||
          validatedRequest.mode === 'integration-test',
      },
    )
    if (integration && persistence.persistedCount > 0) {
      await this.store.recordIntegrationReceipt(integration.id, persistence.persistedCount)
    }
    return { mode: validatedRequest.mode, ingestion, persistence }
  }
}

export function adaptUniversalTelemetry(
  input: unknown,
  context: {
    organizationId: string
    fleetId?: string
    ingestionTimestampMs: number
    mode: TelemetryIngestionMode
    replayId?: string
    integrationId?: string
    recordIndex: number
  },
): NormalizedTelemetryObservation {
  const record = isRecord(input) ? input : {}
  const isTestData = context.mode === 'test-replay' || context.mode === 'integration-test'
  const sourceType = isTestData
    ? 'simulation'
    : isRealSourceType(record.sourceType)
      ? record.sourceType
      : 'simulation'
  const providerEventId = readText(record.providerEventId)
  const simulation = isTestData
    ? {
        scenarioId: TEST_REPLAY_SCENARIO_ID,
        seed: 1,
        tick: context.recordIndex,
      }
    : undefined

  return {
    tenantId: context.organizationId,
    ...(context.fleetId ? { fleetId: context.fleetId } : {}),
    vehicleId: readText(record.vehicleId),
    eventTimestampMs: readEventTimestamp(record.eventTimestamp),
    latitude: readNumber(record.latitude),
    longitude: readNumber(record.longitude),
    speedKph: readNumber(record.speedKph),
    ...(record.headingDegrees === undefined
      ? {}
      : { headingDegrees: readNumber(record.headingDegrees) }),
    provenance: {
      sourceId: isTestData
        ? TEST_REPLAY_SOURCE_ID
        : readText(record.sourceId),
      providerName: isTestData
        ? TEST_REPLAY_PROVIDER_NAME
        : readText(record.providerName),
      sourceType,
      providerEventId: context.mode === 'integration-test' && providerEventId
        ? `${context.integrationId ?? ''}:${providerEventId}`
        : context.mode === 'test-replay' && providerEventId
          ? `${context.replayId ?? ''}:${providerEventId}`
          : providerEventId,
      ingestionTimestampMs: context.ingestionTimestampMs,
      ...(record.gpsAccuracyMeters === undefined
        ? {}
        : { gpsAccuracyMeters: readNumber(record.gpsAccuracyMeters) }),
      qualityFlags: context.mode === 'file-import' ? ['imported'] : [],
      ...(simulation ? { simulation } : {}),
    },
  }
}

function validateRequest(request: unknown, now: number): UniversalTelemetryRequest {
  if (!isRecord(request)) {
    throw new TelemetryIngestionRequestError('A telemetry ingestion request is required.')
  }
  const organizationId = readText(request.organizationId)
  if (!organizationId) {
    throw new TelemetryIngestionRequestError('An organization ID is required.')
  }
  const mode = request.mode
  if (
    mode !== 'provider' &&
    mode !== 'file-import' &&
    mode !== 'test-replay' &&
    mode !== 'integration-test'
  ) {
    throw new TelemetryIngestionRequestError('The ingestion mode is not supported.')
  }
  if (!Array.isArray(request.records) || request.records.length === 0) {
    throw new TelemetryIngestionRequestError('At least one telemetry record is required.')
  }
  if (request.records.length > MAX_UNIVERSAL_TELEMETRY_RECORDS) {
    throw new TelemetryIngestionRequestError(
      `Submit no more than ${MAX_UNIVERSAL_TELEMETRY_RECORDS} records per request.`,
    )
  }
  if (!Number.isFinite(now) || now < 0) {
    throw new TelemetryIngestionRequestError('The ingestion timestamp is invalid.')
  }
  const replayId = request.replayId
  if (mode === 'test-replay' && !isReplayId(replayId)) {
    throw new TelemetryIngestionRequestError('A valid replay ID is required for test-data replay.')
  }
  const integrationId = request.integrationId
  if (mode === 'integration-test' && !isUuid(integrationId)) {
    throw new TelemetryIngestionRequestError('A valid integration ID is required for the development adapter.')
  }
  return {
    organizationId,
    mode,
    records: request.records,
    ...(isReplayId(replayId) ? { replayId } : {}),
    ...(isUuid(integrationId) ? { integrationId } : {}),
  }
}

async function getActiveTestIntegration(
  store: UniversalTelemetryStore,
  request: UniversalTelemetryRequest,
): Promise<ManagedTelemetryIntegration> {
  const integrationId = request.integrationId
  if (!integrationId) {
    throw new TelemetryIngestionRequestError('A development test integration is required.')
  }
  const integration = await store.findIntegration(request.organizationId, integrationId)
  if (!integration) {
    throw new TelemetryIngestionAuthorizationError('Integration access is not authorized.')
  }
  if (integration.adapterKey !== 'development-test') {
    throw new TelemetryIngestionRequestError('This integration adapter is not available.')
  }
  if (integration.status !== 'active') {
    throw new TelemetryIngestionRequestError('Activate the integration before submitting test observations.')
  }
  return integration
}

function readVehicleId(value: unknown): string {
  return isRecord(value) ? readText(value.vehicleId) : ''
}

function readDeviceId(value: unknown): string {
  return isRecord(value) ? readText(value.deviceId) : ''
}

function readEventTimestamp(value: unknown): number {
  if (typeof value === 'number') return value
  return typeof value === 'string' && value.trim() ? Date.parse(value) : Number.NaN
}

function readNumber(value: unknown): number {
  return typeof value === 'number' ? value : Number.NaN
}

function readText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function isRealSourceType(value: unknown): value is Exclude<TelemetrySourceType, 'simulation'> {
  return value === 'gps' || value === 'telematics'
}

function isReplayId(value: unknown): value is string {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 80 &&
    /^[a-zA-Z0-9._:-]+$/.test(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
