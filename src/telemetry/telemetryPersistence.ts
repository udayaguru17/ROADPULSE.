import type {
  NormalizedTelemetryObservation,
  TelemetryIngestionReport,
  TelemetrySourceType,
} from '../types/telemetry.ts'

export const MAX_TELEMETRY_PERSISTENCE_BATCH_SIZE = 20

export type RegisteredTelemetryVehicle = {
  id: string
  fleetId: string
  externalId: string
}

export type TelemetryObservationInsert = {
  organization_id: string
  fleet_id: string
  vehicle_id: string
  source_id: string
  provider_name: string
  source_type: TelemetrySourceType
  provider_event_id: string
  event_at: string
  ingested_at: string
  location: string
  speed_kph: number
  heading_degrees: number | null
  gps_accuracy_meters: number | null
  quality_flags: string[]
  simulation_scenario_id: string | null
  simulation_seed: number | null
  simulation_tick: number | null
}

export type TelemetryPersistenceStore = {
  findRegisteredVehicles(
    organizationId: string,
    externalIds: readonly string[],
  ): Promise<readonly RegisteredTelemetryVehicle[]>
  insertObservation(record: TelemetryObservationInsert): Promise<number>
}

export type TelemetryPersistenceOutcome = {
  vehicleId?: string
  providerEventId?: string
  sourceType?: TelemetrySourceType
  status:
    | 'persisted'
    | 'duplicate'
    | 'unregistered-vehicle'
    | 'simulation-opt-in-required'
    | 'organization-mismatch'
    | 'fleet-mismatch'
    | 'rejected'
    | 'failed'
    | 'not-attempted'
  message?: string
  databaseId?: number
}

export type TelemetryPersistenceReport = {
  requestedCount: number
  persistedCount: number
  duplicateCount: number
  unregisteredCount: number
  rejectedCount: number
  failedCount: number
  notAttemptedCount: number
  outcomes: readonly TelemetryPersistenceOutcome[]
}

export type TelemetryPersistenceOptions = {
  allowSimulation?: boolean
}

type StoreError = {
  code: string | null
  message: string
}

type EligibleObservation = {
  observation: NormalizedTelemetryObservation
  outcomeIndex: number
}

export class TelemetryPersistenceAdapter {
  private readonly store: TelemetryPersistenceStore

  constructor(store: TelemetryPersistenceStore) {
    this.store = store
  }

  async persistAccepted(
    organizationId: string,
    report: TelemetryIngestionReport,
    options: TelemetryPersistenceOptions = {},
  ): Promise<TelemetryPersistenceReport> {
    const outcomes: TelemetryPersistenceOutcome[] = []
    const eligible: EligibleObservation[] = []
    const batchEventKeys = new Set<string>()

    for (const decision of report.decisions) {
      const observation = decision.observation
      if (decision.status === 'duplicate') {
        outcomes.push({
          vehicleId: decision.vehicleId,
          providerEventId: decision.providerEventId,
          status: 'duplicate',
          message: 'The telemetry pipeline identified a duplicate provider event.',
        })
        continue
      }

      if (!observation || (decision.status !== 'accepted' && decision.status !== 'accepted-delayed')) {
        outcomes.push({
          vehicleId: decision.vehicleId,
          providerEventId: decision.providerEventId,
          sourceType: observation?.provenance.sourceType,
          status: 'rejected',
          message: decision.issues.map((item) => item.message).join(' ') || `Pipeline decision: ${decision.status}.`,
        })
        continue
      }

      if (observation.tenantId !== undefined && observation.tenantId !== organizationId) {
        outcomes.push({
          vehicleId: observation.vehicleId,
          providerEventId: observation.provenance.providerEventId,
          sourceType: observation.provenance.sourceType,
          status: 'organization-mismatch',
          message: 'The observation tenant does not match the signed-in organization context.',
        })
        continue
      }

      if (observation.provenance.sourceType === 'simulation' && options.allowSimulation !== true) {
        outcomes.push({
          vehicleId: observation.vehicleId,
          providerEventId: observation.provenance.providerEventId,
          sourceType: observation.provenance.sourceType,
          status: 'simulation-opt-in-required',
          message: 'Simulated observations require an explicit demo-persistence opt-in.',
        })
        continue
      }

      const storageValidationMessage = validateStorageCompatibility(observation)
      if (storageValidationMessage) {
        outcomes.push({
          vehicleId: observation.vehicleId,
          providerEventId: observation.provenance.providerEventId,
          sourceType: observation.provenance.sourceType,
          status: 'rejected',
          message: storageValidationMessage,
        })
        continue
      }

      const eventKey = JSON.stringify([
        observation.provenance.sourceId,
        observation.vehicleId,
        observation.provenance.providerEventId,
      ])
      if (batchEventKeys.has(eventKey)) {
        outcomes.push({
          vehicleId: observation.vehicleId,
          providerEventId: observation.provenance.providerEventId,
          sourceType: observation.provenance.sourceType,
          status: 'duplicate',
          message: 'This provider event was repeated in the persistence batch.',
        })
        continue
      }
      batchEventKeys.add(eventKey)
      outcomes.push({
        vehicleId: observation.vehicleId,
        providerEventId: observation.provenance.providerEventId,
        sourceType: observation.provenance.sourceType,
        status: 'not-attempted',
      })
      eligible.push({ observation, outcomeIndex: outcomes.length - 1 })
    }

    if (eligible.length > MAX_TELEMETRY_PERSISTENCE_BATCH_SIZE) {
      for (const item of eligible) {
        outcomes[item.outcomeIndex] = {
          ...outcomes[item.outcomeIndex],
          status: 'not-attempted',
          message: `Batch exceeds the ${MAX_TELEMETRY_PERSISTENCE_BATCH_SIZE}-observation persistence limit; nothing was written.`,
        }
      }
      return summarize(report.receivedCount, outcomes)
    }

    if (eligible.length === 0) return summarize(report.receivedCount, outcomes)

    let registeredVehicles: readonly RegisteredTelemetryVehicle[]
    try {
      const externalIds = [...new Set(eligible.map((item) => item.observation.vehicleId))]
      registeredVehicles = await this.store.findRegisteredVehicles(organizationId, externalIds)
    } catch (error) {
      const details = getStoreError(error)
      for (const item of eligible) {
        outcomes[item.outcomeIndex] = {
          ...outcomes[item.outcomeIndex],
          status: 'failed',
          message: `Could not resolve registered vehicles: ${details.message}`,
        }
      }
      return summarize(report.receivedCount, outcomes)
    }

    const registeredByExternalId = new Map(
      registeredVehicles.map((vehicle) => [vehicle.externalId, vehicle]),
    )

    for (const item of eligible) {
      const observation = item.observation
      const vehicle = registeredByExternalId.get(observation.vehicleId)
      if (!vehicle) {
        outcomes[item.outcomeIndex] = {
          ...outcomes[item.outcomeIndex],
          status: 'unregistered-vehicle',
          message: 'No vehicle with this external ID is registered and visible in the current organization.',
        }
        continue
      }
      if (observation.fleetId !== undefined && observation.fleetId !== vehicle.fleetId) {
        outcomes[item.outcomeIndex] = {
          ...outcomes[item.outcomeIndex],
          status: 'fleet-mismatch',
          message: 'The observation fleet does not match the registered vehicle’s current fleet assignment.',
        }
        continue
      }

      try {
        const databaseId = await this.store.insertObservation(toDatabaseRecord(organizationId, vehicle, observation))
        outcomes[item.outcomeIndex] = {
          ...outcomes[item.outcomeIndex],
          status: 'persisted',
          databaseId,
        }
      } catch (error) {
        const details = getStoreError(error)
        outcomes[item.outcomeIndex] = {
          ...outcomes[item.outcomeIndex],
          status: details.code === '23505' ? 'duplicate' : 'failed',
          message: details.code === '23505'
            ? 'The database already contains this provider event.'
            : `Telemetry write failed: ${details.message}`,
        }
      }
    }

    return summarize(report.receivedCount, outcomes)
  }
}

function toDatabaseRecord(
  organizationId: string,
  vehicle: RegisteredTelemetryVehicle,
  observation: NormalizedTelemetryObservation,
): TelemetryObservationInsert {
  const { provenance } = observation
  const simulation = provenance.sourceType === 'simulation' ? provenance.simulation : undefined

  return {
    organization_id: organizationId,
    fleet_id: vehicle.fleetId,
    vehicle_id: vehicle.id,
    source_id: provenance.sourceId,
    provider_name: provenance.providerName,
    source_type: provenance.sourceType,
    provider_event_id: provenance.providerEventId,
    event_at: new Date(observation.eventTimestampMs).toISOString(),
    ingested_at: new Date(provenance.ingestionTimestampMs).toISOString(),
    location: `SRID=4326;POINT(${observation.longitude} ${observation.latitude})`,
    speed_kph: observation.speedKph,
    heading_degrees: observation.headingDegrees ?? null,
    gps_accuracy_meters: provenance.gpsAccuracyMeters ?? null,
    quality_flags: [...provenance.qualityFlags],
    simulation_scenario_id: simulation?.scenarioId ?? null,
    simulation_seed: simulation?.seed ?? null,
    simulation_tick: simulation?.tick ?? null,
  }
}

function validateStorageCompatibility(observation: NormalizedTelemetryObservation): string | null {
  if (
    !Number.isFinite(new Date(observation.eventTimestampMs).getTime()) ||
    !Number.isFinite(new Date(observation.provenance.ingestionTimestampMs).getTime())
  ) {
    return 'Event or ingestion timestamp cannot be represented by the database client.'
  }
  if (
    observation.headingDegrees !== undefined &&
    (observation.headingDegrees < 0 || observation.headingDegrees >= 360)
  ) {
    return 'Heading must be less than 360 degrees to satisfy the database constraint.'
  }
  return null
}

function getStoreError(error: unknown): StoreError {
  if (typeof error === 'object' && error !== null) {
    return {
      code: 'code' in error && typeof error.code === 'string' ? error.code : null,
      message: 'message' in error && typeof error.message === 'string'
        ? error.message
        : 'An unexpected persistence error occurred.',
    }
  }
  return { code: null, message: 'An unexpected persistence error occurred.' }
}

function summarize(
  requestedCount: number,
  outcomes: readonly TelemetryPersistenceOutcome[],
): TelemetryPersistenceReport {
  const count = (status: TelemetryPersistenceOutcome['status']) =>
    outcomes.filter((outcome) => outcome.status === status).length

  return {
    requestedCount,
    persistedCount: count('persisted'),
    duplicateCount: count('duplicate'),
    unregisteredCount: count('unregistered-vehicle'),
    rejectedCount:
      count('rejected') +
      count('simulation-opt-in-required') +
      count('organization-mismatch') +
      count('fleet-mismatch'),
    failedCount: count('failed'),
    notAttemptedCount: count('not-attempted'),
    outcomes,
  }
}
