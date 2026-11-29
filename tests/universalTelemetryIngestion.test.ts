import assert from 'node:assert/strict'
import test from 'node:test'
import {
  TelemetryIngestionAuthorizationError,
  TelemetryIngestionRequestError,
  TEST_REPLAY_PROVIDER_NAME,
  TEST_REPLAY_SCENARIO_ID,
  TEST_REPLAY_SOURCE_ID,
  UniversalTelemetryIngestionService,
  type ManagedTelemetryIntegration,
  type MappedTelemetryDevice,
  type LatestStoredTelemetryEvent,
  type TelemetryOrderingFeed,
  type UniversalTelemetryStore,
} from '../src/telemetry/universalTelemetryIngestion.ts'
import type {
  RegisteredTelemetryVehicle,
  TelemetryObservationInsert,
} from '../src/telemetry/telemetryPersistence.ts'

const organizationId = 'organization-a'
const integrationId = '4a3c0b21-7d43-47f0-9e83-0b26f7c195a2'
const vehicle: RegisteredTelemetryVehicle = {
  id: 'database-vehicle-a',
  fleetId: 'database-fleet-a',
  externalId: 'V-1',
}
const now = 1_795_860_000_000

function record(overrides: Record<string, unknown> = {}) {
  return {
    vehicleId: 'V-1',
    eventTimestamp: now - 10_000,
    latitude: 37.7,
    longitude: -122.4,
    speedKph: 35,
    headingDegrees: 90,
    sourceId: 'source-a',
    providerName: 'Generic GPS',
    sourceType: 'gps',
    providerEventId: 'event-1',
    ...overrides,
  }
}

class FakeStore implements UniversalTelemetryStore {
  role: string | null = 'owner'
  vehicles: readonly RegisteredTelemetryVehicle[] = [vehicle]
  latestEvents: readonly LatestStoredTelemetryEvent[] = []
  latestFeed: TelemetryOrderingFeed | undefined
  roleQueries = 0
  vehicleQueries = 0
  insertions: TelemetryObservationInsert[] = []
  readonly eventKeys = new Set<string>()
  integration: ManagedTelemetryIntegration | null = {
    id: integrationId,
    adapterKey: 'development-test',
    status: 'active',
  }
  deviceMappings: readonly MappedTelemetryDevice[] = [{
    deviceId: 'device-1',
    vehicle,
  }]
  integrationReceipts: number[] = []

  async getOrganizationRole(): Promise<string | null> {
    this.roleQueries += 1
    return this.role
  }

  async findIntegration(
    requestedOrganizationId: string,
    requestedIntegrationId: string,
  ): Promise<ManagedTelemetryIntegration | null> {
    assert.equal(requestedOrganizationId, organizationId)
    return requestedIntegrationId === this.integration?.id ? this.integration : null
  }

  async findDeviceMappings(
    requestedOrganizationId: string,
    requestedIntegrationId: string,
    deviceIds: readonly string[],
  ): Promise<readonly MappedTelemetryDevice[]> {
    assert.equal(requestedOrganizationId, organizationId)
    assert.equal(requestedIntegrationId, integrationId)
    return this.deviceMappings.filter((mapping) => deviceIds.includes(mapping.deviceId))
  }

  async recordIntegrationReceipt(
    requestedIntegrationId: string,
    observationCount: number,
  ): Promise<void> {
    assert.equal(requestedIntegrationId, integrationId)
    this.integrationReceipts.push(observationCount)
  }

  async findRegisteredVehicles(
    requestedOrganizationId: string,
    externalIds: readonly string[],
  ): Promise<readonly RegisteredTelemetryVehicle[]> {
    this.vehicleQueries += 1
    assert.equal(requestedOrganizationId, organizationId)
    return this.vehicles.filter((item) => externalIds.includes(item.externalId))
  }

  async findLatestEvents(
    requestedOrganizationId: string,
    vehicleDatabaseIds: readonly string[],
    feed: TelemetryOrderingFeed,
  ): Promise<readonly LatestStoredTelemetryEvent[]> {
    assert.equal(requestedOrganizationId, organizationId)
    this.latestFeed = feed
    return this.latestEvents.filter((item) => vehicleDatabaseIds.includes(item.vehicleDatabaseId))
  }

  async insertObservation(recordToInsert: TelemetryObservationInsert): Promise<number> {
    const key = [
      recordToInsert.organization_id,
      recordToInsert.source_id,
      recordToInsert.vehicle_id,
      recordToInsert.provider_event_id,
    ].join(':')
    if (this.eventKeys.has(key)) {
      throw { code: '23505', message: 'duplicate' }
    }
    this.eventKeys.add(key)
    this.insertions.push(recordToInsert)
    return this.insertions.length
  }
}

const request = (mode: 'provider' | 'file-import' | 'test-replay', records: readonly unknown[], replayId?: string) => ({
  organizationId,
  mode,
  records,
  ...(replayId ? { replayId } : {}),
})

const integrationRequest = (records: readonly unknown[]) => ({
  organizationId,
  integrationId,
  mode: 'integration-test',
  records,
})

test('accepts a normalized provider observation and persists it under the registered organization vehicle', async () => {
  const store = new FakeStore()
  const result = await new UniversalTelemetryIngestionService(store)
    .ingest('user-a', request('provider', [record()]), now)

  assert.equal(result.ingestion.acceptedCount, 1)
  assert.equal(result.persistence.persistedCount, 1)
  assert.equal(store.insertions[0].organization_id, organizationId)
  assert.equal(store.insertions[0].vehicle_id, vehicle.id)
  assert.equal(store.insertions[0].fleet_id, vehicle.fleetId)
  assert.equal(store.insertions[0].source_type, 'gps')
  assert.equal(store.insertions[0].provider_name, 'Generic GPS')
})

test('rejects unauthorized roles and cross-organization requests before vehicle lookup or write', async () => {
  const store = new FakeStore()
  store.role = 'viewer'
  const service = new UniversalTelemetryIngestionService(store)
  await assert.rejects(
    () => service.ingest('viewer-a', request('provider', [record()]), now),
    TelemetryIngestionAuthorizationError,
  )
  store.role = null
  await assert.rejects(
    () => service.ingest('user-b', { ...request('provider', [record()]), organizationId: 'organization-b' }, now),
    TelemetryIngestionAuthorizationError,
  )
  assert.equal(store.vehicleQueries, 0)
  assert.equal(store.insertions.length, 0)
})

test('runs core validation and persists duplicate outcomes without overwriting prior observations', async () => {
  const store = new FakeStore()
  const service = new UniversalTelemetryIngestionService(store)
  const result = await service.ingest('user-a', request('provider', [
    record(),
    record({ latitude: 95, providerEventId: 'invalid-event' }),
    record(),
  ]), now)

  assert.equal(result.ingestion.acceptedCount, 1)
  assert.equal(result.ingestion.duplicateCount, 1)
  assert.equal(result.ingestion.invalidCount, 1)
  assert.equal(result.persistence.persistedCount, 1)
  assert.equal(result.persistence.duplicateCount, 1)
  assert.equal(store.insertions.length, 1)
})

test('seeds stored event ordering so late arrivals are reported and stored history is not overwritten', async () => {
  const store = new FakeStore()
  store.latestEvents = [{ vehicleDatabaseId: vehicle.id, eventTimestampMs: now - 10_000 }]
  const service = new UniversalTelemetryIngestionService(store)

  const delayed = await service.ingest('user-a', request('provider', [
    record({ eventTimestamp: now - 30_000, providerEventId: 'delayed-event' }),
  ]), now)
  assert.equal(delayed.ingestion.delayedCount, 1)
  assert.equal(delayed.persistence.persistedCount, 1)
  assert.ok(store.insertions[0].quality_flags.includes('delayed'))

  const rejected = await service.ingest('user-a', request('provider', [
    record({ eventTimestamp: now - 200_000, providerEventId: 'too-old-event' }),
  ]), now)
  assert.equal(rejected.ingestion.outOfOrderCount, 1)
  assert.equal(rejected.persistence.persistedCount, 0)
})

test('labels file-import provenance and routes controlled replay to simulation-only storage', async () => {
  const store = new FakeStore()
  const service = new UniversalTelemetryIngestionService(store)
  const imported = await service.ingest('user-a', request('file-import', [record()]), now)
  assert.equal(imported.persistence.persistedCount, 1)
  assert.equal(store.insertions[0].quality_flags.includes('imported'), true)
  assert.equal(store.insertions[0].source_type, 'gps')

  const replayed = await service.ingest(
    'user-a',
    request('test-replay', [record({ providerEventId: 'test-event' })], 'run-42'),
    now,
  )
  assert.equal(replayed.persistence.persistedCount, 1)
  assert.equal(store.latestFeed, 'test-replay')
  assert.equal(store.insertions[1].source_type, 'simulation')
  assert.equal(store.insertions[1].source_id, TEST_REPLAY_SOURCE_ID)
  assert.equal(store.insertions[1].provider_name, TEST_REPLAY_PROVIDER_NAME)
  assert.equal(store.insertions[1].simulation_scenario_id, TEST_REPLAY_SCENARIO_ID)
  assert.equal(store.insertions[1].provider_event_id, 'run-42:test-event')
})

test('maps an active development adapter device to its organization vehicle and records receipt', async () => {
  const store = new FakeStore()
  const result = await new UniversalTelemetryIngestionService(store).ingest(
    'user-a',
    integrationRequest([{
      deviceId: 'device-1',
      eventTimestamp: now - 10_000,
      latitude: 37.7,
      longitude: -122.4,
      speedKph: 35,
      headingDegrees: 90,
      providerEventId: 'observed-event-1',
    }]),
    now,
  )

  assert.equal(result.mode, 'integration-test')
  assert.equal(result.persistence.persistedCount, 1)
  assert.equal(store.latestFeed, 'test-replay')
  assert.equal(store.insertions[0].vehicle_id, vehicle.id)
  assert.equal(store.insertions[0].source_type, 'simulation')
  assert.equal(store.insertions[0].provider_event_id, `${integrationId}:observed-event-1`)
  assert.deepEqual(store.integrationReceipts, [1])
})

test('rejects inactive integrations and unmapped devices without storing data', async () => {
  const store = new FakeStore()
  const service = new UniversalTelemetryIngestionService(store)
  store.integration = { ...store.integration!, status: 'inactive' }
  await assert.rejects(
    () => service.ingest('user-a', integrationRequest([{ deviceId: 'device-1' }]), now),
    TelemetryIngestionRequestError,
  )

  store.integration = { ...store.integration!, status: 'active' }
  await assert.rejects(
    () => service.ingest('user-a', integrationRequest([{ deviceId: 'unknown-device' }]), now),
    /not mapped to a registered vehicle/,
  )
  assert.equal(store.insertions.length, 0)
  assert.equal(store.integrationReceipts.length, 0)
})

test('keeps test-adapter event IDs stable across retries for database duplicate protection', async () => {
  const store = new FakeStore()
  const service = new UniversalTelemetryIngestionService(store)
  const payload = integrationRequest([{
    deviceId: 'device-1',
    eventTimestamp: now - 10_000,
    latitude: 37.7,
    longitude: -122.4,
    speedKph: 35,
    providerEventId: 'retry-event',
  }])

  const first = await service.ingest('user-a', payload, now)
  const retry = await service.ingest('user-a', payload, now + 1_000)

  assert.equal(first.persistence.persistedCount, 1)
  assert.equal(retry.persistence.duplicateCount, 1)
  assert.equal(store.insertions.length, 1)
  assert.deepEqual(store.integrationReceipts, [1])
})

test('rejects invalid request sizes, replay IDs, and missing authenticated identity', async () => {
  const service = new UniversalTelemetryIngestionService(new FakeStore())
  await assert.rejects(
    () => service.ingest('', request('provider', [record()]), now),
    TelemetryIngestionAuthorizationError,
  )
  await assert.rejects(
    () => service.ingest('user-a', request('test-replay', [record()]), now),
    TelemetryIngestionRequestError,
  )
  await assert.rejects(
    () => service.ingest('user-a', request('provider', Array.from({ length: 21 }, () => record())), now),
    TelemetryIngestionRequestError,
  )
})
