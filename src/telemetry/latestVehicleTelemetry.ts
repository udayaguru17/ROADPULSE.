import {
  CONTROLLED_TEST_REPLAY_SCENARIO_ID,
  CONTROLLED_TEST_REPLAY_SOURCE_ID,
  type NormalizedTelemetryObservation,
  type TelemetrySourceType,
} from '../types/telemetry.ts'
import {
  parseStoredTelemetryObservation,
  type HistoricalTelemetryVehicle,
} from './telemetryHistory.ts'

export const DEFAULT_LIVE_TELEMETRY_STALE_THRESHOLD_MS = 5 * 60_000

export type LatestTelemetryVehicleRecord = HistoricalTelemetryVehicle & {
  fleetId: string
  registrationNumber: string
  displayName?: string
  vehicleType?: string
  make?: string
  model?: string
  operationalStatus: 'active' | 'maintenance' | 'inactive'
}

export type LatestVehicleTelemetryStore = {
  fetchRegisteredVehicles(organizationId: string): Promise<readonly unknown[]>
  fetchLatestObservations(
    organizationId: string,
    feed?: LatestVehicleTelemetryFeed,
  ): Promise<readonly unknown[]>
}

export type LatestVehicleTelemetryFeed = 'real' | 'test-replay'

export type LatestVehicleTelemetryIssue = {
  code: 'INVALID_VEHICLE' | 'FOREIGN_ORGANIZATION' | 'UNREGISTERED_VEHICLE' | 'INVALID_OBSERVATION' | 'SIMULATION_IN_REAL_FEED' | 'NON_REPLAY_IN_TEST_FEED'
  severity: 'warning' | 'error'
  message: string
}

export type LiveMapVehicleTelemetry = {
  vehicle: LatestTelemetryVehicleRecord
  observation: NormalizedTelemetryObservation | null
  freshness: 'fresh' | 'stale' | 'unavailable'
  delayMs: number | null
}

export type LatestVehicleTelemetryResult = {
  organizationId: string
  vehicles: readonly LiveMapVehicleTelemetry[]
  invalidObservationCount: number
  issues: readonly LatestVehicleTelemetryIssue[]
}

export class LatestVehicleTelemetryService {
  private readonly store: LatestVehicleTelemetryStore
  private readonly staleThresholdMs: number
  private readonly feed: LatestVehicleTelemetryFeed

  constructor(
    store: LatestVehicleTelemetryStore,
    staleThresholdMs = DEFAULT_LIVE_TELEMETRY_STALE_THRESHOLD_MS,
    feed: LatestVehicleTelemetryFeed = 'real',
  ) {
    if (!Number.isFinite(staleThresholdMs) || staleThresholdMs < 0) {
      throw new RangeError('Live telemetry stale threshold must be finite and non-negative.')
    }
    this.store = store
    this.staleThresholdMs = staleThresholdMs
    this.feed = feed
  }

  async loadLatest(organizationId: string, now = Date.now()): Promise<LatestVehicleTelemetryResult> {
    const requestedOrganizationId = organizationId.trim()
    if (!requestedOrganizationId) throw new RangeError('Live telemetry requires an organization ID.')
    if (!Number.isFinite(now) || now < 0) {
      throw new RangeError('Live telemetry requires a valid current timestamp.')
    }

    const [vehicleRows, observationRows] = await Promise.all([
      this.store.fetchRegisteredVehicles(requestedOrganizationId),
      this.store.fetchLatestObservations(requestedOrganizationId, this.feed),
    ])
    const issues: LatestVehicleTelemetryIssue[] = []
    const registeredVehicles = new Map<string, LatestTelemetryVehicleRecord>()
    const registeredByDatabaseId = new Map<string, LatestTelemetryVehicleRecord>()

    for (const row of vehicleRows) {
      const parsed = parseVehicleRecord(row)
      if (!parsed.value) {
        issues.push({
          code: 'INVALID_VEHICLE',
          severity: 'error',
          message: parsed.error,
        })
        continue
      }
      if (parsed.value.organizationId !== requestedOrganizationId) {
        issues.push({
          code: 'FOREIGN_ORGANIZATION',
          severity: 'error',
          message: 'A vehicle record outside the requested organization was excluded.',
        })
        continue
      }
      if (registeredByDatabaseId.has(parsed.value.id)) {
        issues.push({
          code: 'INVALID_VEHICLE',
          severity: 'error',
          message: 'A duplicate registered vehicle identity was excluded.',
        })
        continue
      }
      registeredByDatabaseId.set(parsed.value.id, parsed.value)
      registeredVehicles.set(parsed.value.id, parsed.value)
    }

    const latestByVehicleId = new Map<string, {
      databaseId: number
      observation: NormalizedTelemetryObservation
      delayMs: number
    }>()

    for (const row of observationRows) {
      const organization = readStringField(row, 'organization_id')
      if (organization !== requestedOrganizationId) {
        issues.push({
          code: 'FOREIGN_ORGANIZATION',
          severity: 'error',
          message: 'A telemetry record outside the requested organization was excluded.',
        })
        continue
      }

      const vehicleDatabaseId = readStringField(row, 'vehicle_id')
      const vehicle = vehicleDatabaseId ? registeredByDatabaseId.get(vehicleDatabaseId) : undefined
      if (!vehicle) {
        issues.push({
          code: 'UNREGISTERED_VEHICLE',
          severity: 'warning',
          message: 'Telemetry without a registered vehicle in this organization was excluded.',
        })
        continue
      }

      const parsed = parseStoredTelemetryObservation(row, vehicle)
      if (!parsed.value) {
        issues.push({
          code: 'INVALID_OBSERVATION',
          severity: 'warning',
          message: `Telemetry for ${vehicle.externalId} was not displayed because ${parsed.error}`,
        })
        continue
      }
      if (this.feed === 'real' && parsed.value.sourceType === 'simulation') {
        issues.push({
          code: 'SIMULATION_IN_REAL_FEED',
          severity: 'error',
          message: 'Simulated telemetry was excluded from persisted real-vehicle mode.',
        })
        continue
      }
      if (this.feed === 'test-replay' && (
        parsed.value.sourceType !== 'simulation' ||
        parsed.value.simulation?.scenarioId !== CONTROLLED_TEST_REPLAY_SCENARIO_ID ||
        parsed.value.sourceId !== CONTROLLED_TEST_REPLAY_SOURCE_ID
      )) {
        issues.push({
          code: 'NON_REPLAY_IN_TEST_FEED',
          severity: 'error',
          message: 'A record outside the controlled test-replay feed was excluded.',
        })
        continue
      }

      const observation: NormalizedTelemetryObservation = {
        tenantId: parsed.value.organizationId,
        ...(parsed.value.fleetId ? { fleetId: parsed.value.fleetId } : {}),
        vehicleId: vehicle.externalId,
        eventTimestampMs: parsed.value.eventTimestampMs,
        latitude: parsed.value.latitude,
        longitude: parsed.value.longitude,
        speedKph: parsed.value.speedKph,
        ...(parsed.value.headingDegrees === undefined
          ? {}
          : { headingDegrees: parsed.value.headingDegrees }),
        provenance: {
          sourceId: parsed.value.sourceId,
          providerName: parsed.value.providerName,
          sourceType: parsed.value.sourceType as Exclude<TelemetrySourceType, 'simulation'>,
          providerEventId: parsed.value.providerEventId,
          ingestionTimestampMs: parsed.value.ingestionTimestampMs,
          ...(parsed.value.gpsAccuracyMeters === undefined
            ? {}
            : { gpsAccuracyMeters: parsed.value.gpsAccuracyMeters }),
          qualityFlags: parsed.value.qualityFlags,
          ...(parsed.value.simulation ? { simulation: parsed.value.simulation } : {}),
        },
      }
      const existing = latestByVehicleId.get(vehicle.id)
      if (
        !existing ||
        observation.eventTimestampMs > existing.observation.eventTimestampMs ||
        (observation.eventTimestampMs === existing.observation.eventTimestampMs &&
          parsed.value.databaseId > existing.databaseId)
      ) {
        latestByVehicleId.set(vehicle.id, {
          databaseId: parsed.value.databaseId,
          observation,
          delayMs: Math.max(0, parsed.value.ingestionTimestampMs - parsed.value.eventTimestampMs),
        })
      }
    }

    const vehicles = [...registeredVehicles.values()].map((vehicle) => {
      const latest = latestByVehicleId.get(vehicle.id)
      if (!latest) return { vehicle, observation: null, freshness: 'unavailable' as const, delayMs: null }
      const ageMs = Math.max(0, now - latest.observation.eventTimestampMs)
      return {
        vehicle,
        observation: latest.observation,
        freshness: ageMs > this.staleThresholdMs ? 'stale' as const : 'fresh' as const,
        delayMs: latest.delayMs,
      }
    })

    return {
      organizationId: requestedOrganizationId,
      vehicles,
      invalidObservationCount: issues.filter((issue) =>
        issue.code === 'INVALID_OBSERVATION' ||
        issue.code === 'SIMULATION_IN_REAL_FEED' ||
        issue.code === 'NON_REPLAY_IN_TEST_FEED',
      ).length,
      issues,
    }
  }
}

function parseVehicleRecord(
  value: unknown,
): { value: LatestTelemetryVehicleRecord; error?: never } | { value?: never; error: string } {
  if (!isRecord(value)) return { error: 'Registered vehicle record is not an object.' }
  const id = readNonEmptyString(value.id)
  const organizationId = readNonEmptyString(value.organization_id)
  const externalId = readNonEmptyString(value.external_id)
  const fleetId = readNonEmptyString(value.fleet_id)
  const registrationNumber = readNonEmptyString(value.registration_number)
  const operationalStatus = value.operational_status
  if (!id || !organizationId || !externalId || !fleetId || !registrationNumber) {
    return { error: 'Registered vehicle is missing database, organization, fleet, external, or registration identity.' }
  }
  if (
    operationalStatus !== 'active' &&
    operationalStatus !== 'maintenance' &&
    operationalStatus !== 'inactive'
  ) {
    return { error: 'Registered vehicle has an invalid operational status.' }
  }
  const displayName = readNullableString(value.display_name)
  const vehicleType = readNullableString(value.vehicle_type)
  const make = readNullableString(value.make)
  const model = readNullableString(value.model)
  return {
    value: {
      id,
      organizationId,
      externalId,
      fleetId,
      registrationNumber,
      operationalStatus,
      ...(displayName ? { displayName } : {}),
      ...(vehicleType ? { vehicleType } : {}),
      ...(make ? { make } : {}),
      ...(model ? { model } : {}),
    },
  }
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function readNullableString(value: unknown): string | undefined {
  return value === null || value === undefined ? undefined : readNonEmptyString(value)
}

function readStringField(value: unknown, key: string): string | undefined {
  return isRecord(value) ? readNonEmptyString(value[key]) : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
