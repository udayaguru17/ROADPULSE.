import assert from 'node:assert/strict'
import test from 'node:test'
import { TelemetryPipeline } from '../src/engine/telemetryPipeline.ts'
import type {
  NormalizedTelemetryObservation,
  TelemetryIngestionReport,
  TelemetryProvenance,
} from '../src/types/telemetry.ts'
import {
  MAX_TELEMETRY_PERSISTENCE_BATCH_SIZE,
  TelemetryPersistenceAdapter,
  type RegisteredTelemetryVehicle,
  type TelemetryObservationInsert,
  type TelemetryPersistenceStore,
} from '../src/telemetry/telemetryPersistence.ts'

const eventTime = 1_700_000_000_000

class FakeStore implements TelemetryPersistenceStore {
  readonly inserted: TelemetryObservationInsert[] = []
  readonly vehicles: readonly RegisteredTelemetryVehicle[]
  findCalls = 0
  lastOrganizationId: string | undefined
  findError: Error | undefined
  failEventId: string | undefined
  duplicateEventId: string | undefined

  constructor(vehicles: readonly RegisteredTelemetryVehicle[] = [{
      id: 'database-vehicle-1',
      fleetId: 'database-fleet-1',
      externalId: 'RP-001',
    }]) {
    this.vehicles = vehicles
  }

  async findRegisteredVehicles(
    organizationId: string,
    externalIds: readonly string[],
  ): Promise<readonly RegisteredTelemetryVehicle[]> {
    this.findCalls += 1
    this.lastOrganizationId = organizationId
    if (this.findError) throw this.findError
    return this.vehicles.filter((vehicle) => externalIds.includes(vehicle.externalId))
  }

  async insertObservation(record: TelemetryObservationInsert): Promise<number> {
    if (record.provider_event_id === this.duplicateEventId) {
      throw { code: '23505', message: 'unique constraint violation' }
    }
    if (record.provider_event_id === this.failEventId) {
      throw new Error('simulated network failure')
    }
    this.inserted.push(record)
    return this.inserted.length
  }
}

function observation(options: {
  vehicleId?: string
  providerEventId?: string
  sourceType?: 'simulation' | 'gps' | 'telematics'
  tenantId?: string
  fleetId?: string
  latitude?: number
  headingDegrees?: number
} = {}): NormalizedTelemetryObservation {
  const sourceType = options.sourceType ?? 'gps'
  const provenance: TelemetryProvenance = {
    sourceId: sourceType === 'simulation' ? 'roadpulse-simulation' : 'gps-provider-a',
    providerName: sourceType === 'simulation' ? 'ROADPULSE deterministic simulator' : 'Provider A',
    sourceType,
    providerEventId: options.providerEventId ?? 'event-1',
    ingestionTimestampMs: eventTime + 1_000,
    gpsAccuracyMeters: 8,
    qualityFlags: [],
    ...(sourceType === 'simulation'
      ? { simulation: { scenarioId: 'weekday-commute', seed: 87123, tick: 12 } }
      : {}),
  }

  return {
    tenantId: options.tenantId,
    fleetId: options.fleetId,
    vehicleId: options.vehicleId ?? 'RP-001',
    eventTimestampMs: eventTime,
    latitude: options.latitude ?? 37.7749,
    longitude: -122.4194,
    speedKph: 42,
    headingDegrees: options.headingDegrees ?? 180,
    provenance,
  }
}

function ingest(observations: readonly NormalizedTelemetryObservation[]): TelemetryIngestionReport {
  return new TelemetryPipeline({ maximumObservationAgeMs: 24 * 60 * 60_000 }).ingestBatch(observations)
}

test('persists accepted observations using registered vehicle and current fleet IDs', async () => {
  const store = new FakeStore()
  const adapter = new TelemetryPersistenceAdapter(store)
  const report = await adapter.persistAccepted('organization-1', ingest([observation()]))

  assert.equal(report.persistedCount, 1)
  assert.equal(store.findCalls, 1)
  assert.deepEqual(store.inserted[0], {
    organization_id: 'organization-1',
    fleet_id: 'database-fleet-1',
    vehicle_id: 'database-vehicle-1',
    source_id: 'gps-provider-a',
    provider_name: 'Provider A',
    source_type: 'gps',
    provider_event_id: 'event-1',
    event_at: new Date(eventTime).toISOString(),
    ingested_at: new Date(eventTime + 1_000).toISOString(),
    location: 'SRID=4326;POINT(-122.4194 37.7749)',
    speed_kph: 42,
    heading_degrees: 180,
    gps_accuracy_meters: 8,
    quality_flags: ['route-enrichment-unavailable', 'engine-enrichment-unavailable'],
    simulation_scenario_id: null,
    simulation_seed: null,
    simulation_tick: null,
  })
})

test('does not persist observations for unregistered vehicles', async () => {
  const store = new FakeStore()
  const adapter = new TelemetryPersistenceAdapter(store)
  const report = await adapter.persistAccepted(
    'organization-1',
    ingest([observation({ vehicleId: 'UNREGISTERED-9' })]),
  )

  assert.equal(report.unregisteredCount, 1)
  assert.equal(store.inserted.length, 0)
})

test('requires explicit opt-in and preserves simulated provenance when enabled', async () => {
  const store = new FakeStore()
  const adapter = new TelemetryPersistenceAdapter(store)
  const simulatedReport = ingest([observation({ sourceType: 'simulation' })])

  const denied = await adapter.persistAccepted('organization-1', simulatedReport)
  assert.equal(denied.outcomes[0]?.status, 'simulation-opt-in-required')
  assert.equal(store.findCalls, 0)

  const allowed = await adapter.persistAccepted(
    'organization-1',
    simulatedReport,
    { allowSimulation: true },
  )
  assert.equal(allowed.persistedCount, 1)
  assert.equal(store.inserted[0]?.source_type, 'simulation')
  assert.equal(store.inserted[0]?.simulation_scenario_id, 'weekday-commute')
  assert.equal(store.inserted[0]?.simulation_seed, 87123)
  assert.equal(store.inserted[0]?.simulation_tick, 12)
})

test('rejects invalid pipeline decisions without querying or writing', async () => {
  const store = new FakeStore()
  const adapter = new TelemetryPersistenceAdapter(store)
  const report = ingest([observation({ latitude: 91 })])
  const result = await adapter.persistAccepted('organization-1', report)

  assert.equal(result.rejectedCount, 1)
  assert.equal(store.findCalls, 0)
  assert.equal(store.inserted.length, 0)
})

test('rejects headings that the telemetry table cannot store', async () => {
  const store = new FakeStore()
  const adapter = new TelemetryPersistenceAdapter(store)
  const result = await adapter.persistAccepted(
    'organization-1',
    ingest([observation({ headingDegrees: 360 })]),
  )

  assert.equal(result.rejectedCount, 1)
  assert.match(result.outcomes[0]?.message ?? '', /less than 360/)
  assert.equal(store.findCalls, 0)
  assert.equal(store.inserted.length, 0)
})

test('reports duplicate events and continues after individual write failures', async () => {
  const store = new FakeStore()
  store.failEventId = 'event-fails'
  const adapter = new TelemetryPersistenceAdapter(store)
  const report = ingest([
    observation({ providerEventId: 'event-succeeds' }),
    observation({ providerEventId: 'event-fails' }),
    observation({ providerEventId: 'event-succeeds' }),
  ])
  const result = await adapter.persistAccepted('organization-1', report)

  assert.equal(result.persistedCount, 1)
  assert.equal(result.failedCount, 1)
  assert.equal(result.duplicateCount, 1)
  assert.match(result.outcomes.find((item) => item.status === 'failed')?.message ?? '', /network failure/)
  assert.equal(store.inserted.length, 1)
})

test('surfaces database duplicate-key conflicts as duplicates', async () => {
  const store = new FakeStore()
  store.duplicateEventId = 'event-1'
  const adapter = new TelemetryPersistenceAdapter(store)
  const result = await adapter.persistAccepted('organization-1', ingest([observation()]))

  assert.equal(result.duplicateCount, 1)
  assert.equal(result.failedCount, 0)
})

test('refuses oversized batches without making database requests', async () => {
  const store = new FakeStore()
  const adapter = new TelemetryPersistenceAdapter(store)
  const records = Array.from({ length: MAX_TELEMETRY_PERSISTENCE_BATCH_SIZE + 1 }, (_, index) =>
    observation({ providerEventId: `event-${index}` }))
  const result = await adapter.persistAccepted('organization-1', ingest(records))

  assert.equal(result.notAttemptedCount, records.length)
  assert.ok(result.outcomes.every((item) => item.message?.includes('nothing was written')))
  assert.equal(store.findCalls, 0)
})

test('rejects tenant and fleet identities that disagree with the current organization mapping', async () => {
  const store = new FakeStore()
  const adapter = new TelemetryPersistenceAdapter(store)
  const result = await adapter.persistAccepted('organization-1', ingest([
    observation({ tenantId: 'organization-2' }),
    observation({ providerEventId: 'fleet-event', fleetId: 'another-fleet' }),
  ]))

  assert.equal(result.rejectedCount, 2)
  assert.equal(result.outcomes[0]?.status, 'organization-mismatch')
  assert.equal(result.outcomes[1]?.status, 'fleet-mismatch')
  assert.equal(store.inserted.length, 0)
})

test('surfaces vehicle lookup failures for every eligible observation', async () => {
  const store = new FakeStore()
  store.findError = new Error('network unreachable')
  const adapter = new TelemetryPersistenceAdapter(store)
  const result = await adapter.persistAccepted('organization-1', ingest([
    observation({ providerEventId: 'event-1' }),
    observation({ providerEventId: 'event-2' }),
  ]))

  assert.equal(result.failedCount, 2)
  assert.ok(result.outcomes.every((item) => item.message?.includes('network unreachable')))
})
