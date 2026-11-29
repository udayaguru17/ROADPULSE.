import assert from 'node:assert/strict'
import test from 'node:test'
import { MobilitySimulation } from '../src/engine/simulation.ts'
import {
  DEFAULT_HISTORICAL_PAGE_SIZE,
  HistoricalTelemetryReplay,
  HistoricalTelemetryRepository,
  MAX_HISTORICAL_PAGE_SIZE,
  type HistoricalTelemetryStore,
  type HistoricalTelemetryStoreQuery,
  type HistoricalTelemetryVehicle,
} from '../src/telemetry/telemetryHistory.ts'

const organizationId = 'organization-1'
const vehicleOne: HistoricalTelemetryVehicle = {
  id: 'database-vehicle-1',
  organizationId,
  externalId: 'RP-0001',
}
const vehicleTwo: HistoricalTelemetryVehicle = {
  id: 'database-vehicle-2',
  organizationId,
  externalId: 'RP-0002',
}

class FakeStore implements HistoricalTelemetryStore {
  readonly records: readonly unknown[]
  readonly vehicles: readonly HistoricalTelemetryVehicle[]
  fetchCalls: HistoricalTelemetryStoreQuery[] = []
  vehicleLookupOrganizations: string[] = []

  constructor(
    records: readonly unknown[],
    vehicles: readonly HistoricalTelemetryVehicle[] = [vehicleOne, vehicleTwo],
  ) {
    this.records = records
    this.vehicles = vehicles
  }

  async findVehiclesByExternalIds(
    requestedOrganizationId: string,
    externalIds: readonly string[],
  ): Promise<readonly HistoricalTelemetryVehicle[]> {
    this.vehicleLookupOrganizations.push(requestedOrganizationId)
    return this.vehicles.filter((vehicle) =>
      vehicle.organizationId === requestedOrganizationId && externalIds.includes(vehicle.externalId),
    )
  }

  async findVehiclesByDatabaseIds(
    requestedOrganizationId: string,
    databaseIds: readonly string[],
  ): Promise<readonly HistoricalTelemetryVehicle[]> {
    this.vehicleLookupOrganizations.push(requestedOrganizationId)
    return this.vehicles.filter((vehicle) =>
      vehicle.organizationId === requestedOrganizationId && databaseIds.includes(vehicle.id),
    )
  }

  async fetchObservations(query: HistoricalTelemetryStoreQuery) {
    this.fetchCalls.push(query)
    const filtered = this.records
      .filter((record) => {
        if (!isRecord(record)) return false
        const eventAt = Date.parse(String(record.event_at))
        return record.organization_id === query.organizationId &&
          eventAt >= Date.parse(query.from) &&
          eventAt <= Date.parse(query.to) &&
          (query.vehicleDatabaseIds === undefined ||
            query.vehicleDatabaseIds.includes(String(record.vehicle_id)))
      })
      .slice()
      .sort((left, right) => {
        if (!isRecord(left) || !isRecord(right)) return 0
        return String(left.event_at).localeCompare(String(right.event_at)) ||
          Number(left.id) - Number(right.id)
      })
    return {
      records: filtered.slice(query.offset, query.offset + query.limit),
      totalCount: filtered.length,
    }
  }
}

function storedRecord(options: {
  id?: number
  organizationId?: string
  vehicleDatabaseId?: string
  eventTimestampMs?: number
  ingestionTimestampMs?: number
  sourceType?: string
  location?: unknown
  qualityFlags?: unknown
  simulationScenarioId?: string | null
  simulationSeed?: number | null
  simulationTick?: number | null
} = {}): Record<string, unknown> {
  const eventTimestampMs = options.eventTimestampMs ?? 1_000
  const sourceType = options.sourceType ?? 'gps'
  return {
    id: options.id ?? 1,
    organization_id: options.organizationId ?? organizationId,
    fleet_id: 'fleet-1',
    vehicle_id: options.vehicleDatabaseId ?? vehicleOne.id,
    source_id: 'provider-1',
    provider_name: 'Provider One',
    source_type: sourceType,
    provider_event_id: `event-${options.id ?? 1}`,
    event_at: new Date(eventTimestampMs).toISOString(),
    ingested_at: new Date(options.ingestionTimestampMs ?? eventTimestampMs + 1_000).toISOString(),
    location: options.location ?? { type: 'Point', coordinates: [-122.42, 37.78] },
    speed_kph: 35,
    heading_degrees: 90,
    gps_accuracy_meters: 8,
    quality_flags: options.qualityFlags ?? [],
    simulation_scenario_id: sourceType === 'simulation'
      ? options.simulationScenarioId ?? 'weekday-commute'
      : options.simulationScenarioId ?? null,
    simulation_seed: sourceType === 'simulation' ? options.simulationSeed ?? 42 : options.simulationSeed ?? null,
    simulation_tick: sourceType === 'simulation' ? options.simulationTick ?? 7 : options.simulationTick ?? null,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

test('filters by inclusive dates and registered vehicle, with stable pagination', async () => {
  const store = new FakeStore([
    storedRecord({ id: 1, eventTimestampMs: 1_000 }),
    storedRecord({ id: 2, vehicleDatabaseId: vehicleTwo.id, eventTimestampMs: 2_000 }),
    storedRecord({ id: 3, eventTimestampMs: 3_000 }),
    storedRecord({ id: 4, eventTimestampMs: 4_000 }),
  ])
  const repository = new HistoricalTelemetryRepository(store)

  const result = await repository.retrieve({
    organizationId,
    fromTimestampMs: 1_000,
    toTimestampMs: 3_000,
    vehicleIds: ['RP-0001'],
    page: 2,
    pageSize: 1,
  })

  assert.equal(result.totalCount, 2)
  assert.equal(result.validCount, 1)
  assert.equal(result.items[0]?.databaseId, 3)
  assert.equal(result.items[0]?.observation.vehicleId, 'RP-0001')
  assert.equal(result.hasNextPage, false)
  assert.deepEqual(store.fetchCalls[0], {
    organizationId,
    from: new Date(1_000).toISOString(),
    to: new Date(3_000).toISOString(),
    vehicleDatabaseIds: [vehicleOne.id],
    offset: 1,
    limit: 1,
  })
  assert.deepEqual(store.vehicleLookupOrganizations, [organizationId])
})

test('returns a visible warning for requested vehicles absent from the organization', async () => {
  const store = new FakeStore([storedRecord()])
  const result = await new HistoricalTelemetryRepository(store).retrieve({
    organizationId,
    fromTimestampMs: 0,
    toTimestampMs: 2_000,
    vehicleIds: ['RP-UNKNOWN'],
  })

  assert.equal(result.totalCount, 0)
  assert.equal(result.items.length, 0)
  assert.equal(result.issues[0]?.code, 'VEHICLE_NOT_FOUND')
  assert.equal(store.fetchCalls.length, 0)
  assert.deepEqual(store.vehicleLookupOrganizations, [organizationId])
})

test('scopes retrieval to the active organization and rejects any foreign-organization row', async () => {
  class LeakyStore extends FakeStore {
    override async fetchObservations(query: HistoricalTelemetryStoreQuery) {
      this.fetchCalls.push(query)
      return {
        records: [storedRecord({ id: 8, organizationId: 'organization-2' })],
        totalCount: 1,
      }
    }
  }
  const store = new LeakyStore([])
  const result = await new HistoricalTelemetryRepository(store).retrieve({
    organizationId,
    fromTimestampMs: 0,
    toTimestampMs: 2_000,
  })

  assert.equal(store.fetchCalls[0]?.organizationId, organizationId)
  assert.equal(result.validCount, 0)
  assert.equal(result.invalidCount, 1)
  assert.match(result.issues[0]?.message ?? '', /mapping is missing|different organization/)
})

test('restores normalized simulation provenance, timestamps, coordinates, and quality flags', async () => {
  const record = storedRecord({
    sourceType: 'simulation',
    eventTimestampMs: 10_000,
    ingestionTimestampMs: 11_000,
    location: 'SRID=4326;POINT(-122.42 37.78)',
    qualityFlags: ['heading-unavailable', 'route-enrichment-unavailable'],
    simulationScenarioId: 'weekday-commute',
    simulationSeed: 87123,
    simulationTick: 12,
  })
  const result = await new HistoricalTelemetryRepository(new FakeStore([record])).retrieve({
    organizationId,
    fromTimestampMs: 0,
    toTimestampMs: 20_000,
  })
  const observation = result.items[0]?.observation

  assert.ok(observation)
  assert.equal(observation.tenantId, organizationId)
  assert.equal(observation.fleetId, 'fleet-1')
  assert.equal(observation.vehicleId, 'RP-0001')
  assert.equal(observation.eventTimestampMs, 10_000)
  assert.equal(observation.provenance.ingestionTimestampMs, 11_000)
  assert.equal(observation.latitude, 37.78)
  assert.equal(observation.longitude, -122.42)
  assert.equal(observation.provenance.sourceType, 'simulation')
  assert.deepEqual(observation.provenance.qualityFlags, [
    'heading-unavailable',
    'route-enrichment-unavailable',
  ])
  assert.deepEqual(observation.provenance.simulation, {
    scenarioId: 'weekday-commute',
    seed: 87123,
    tick: 12,
  })
  assert.equal(result.items[0]?.delayed, false)
})

test('reports invalid stored records and mapping failures without hiding valid rows', async () => {
  const store = new FakeStore([
    storedRecord({ id: 1 }),
    storedRecord({ id: 2, location: { type: 'Point', coordinates: [200, 95] } }),
    storedRecord({ id: 3, vehicleDatabaseId: 'unmapped-vehicle' }),
    storedRecord({ id: 4, qualityFlags: ['unknown-flag'] }),
  ])
  const result = await new HistoricalTelemetryRepository(store).retrieve({
    organizationId,
    fromTimestampMs: 0,
    toTimestampMs: 5_000,
  })

  assert.equal(result.retrievedCount, 4)
  assert.equal(result.validCount, 1)
  assert.equal(result.invalidCount, 3)
  assert.equal(result.issues.filter((issue) => issue.code === 'INVALID_RECORD').length, 3)
})

test('retains delayed and out-of-order observations with explicit warnings', async () => {
  const result = await new HistoricalTelemetryRepository(new FakeStore([
    storedRecord({
      id: 1,
      eventTimestampMs: 1_000,
      ingestionTimestampMs: 100_000,
      qualityFlags: ['delayed', 'out-of-order'],
    }),
  ])).retrieve({
    organizationId,
    fromTimestampMs: 0,
    toTimestampMs: 2_000,
    delayThresholdMs: 1_000,
  })

  assert.equal(result.validCount, 1)
  assert.equal(result.delayedCount, 1)
  assert.equal(result.items[0]?.delayMs, 99_000)
  assert.ok(result.issues.some((issue) => issue.code === 'DELAYED_OBSERVATION'))
  assert.deepEqual(result.items[0]?.observation.provenance.qualityFlags, ['delayed', 'out-of-order'])
})

test('replays historical observations only by explicit steps and leaves simulation unchanged', async () => {
  const query = await new HistoricalTelemetryRepository(new FakeStore([
    storedRecord({ id: 2, eventTimestampMs: 2_000 }),
    storedRecord({ id: 1, eventTimestampMs: 1_000 }),
  ])).retrieve({
    organizationId,
    fromTimestampMs: 0,
    toTimestampMs: 3_000,
  })
  const simulation = new MobilitySimulation()
  try {
    const before = simulation.getSnapshot()
    const replay = new HistoricalTelemetryReplay(query.items, {
      fromTimestampMs: 1_000,
      toTimestampMs: 2_000,
      vehicleIds: ['RP-0001'],
    })

    assert.equal(replay.total, 2)
    assert.equal(replay.position, 0)
    assert.equal(replay.next()?.observation.eventTimestampMs, 1_000)
    assert.equal(replay.next()?.observation.eventTimestampMs, 2_000)
    assert.equal(replay.next(), undefined)
    assert.equal(replay.seek(2_000), 1)
    assert.equal(replay.next()?.databaseId, 2)
    replay.reset()

    assert.equal(replay.position, 0)
    assert.deepEqual(simulation.getSnapshot(), before)
    assert.equal(simulation.getSnapshot().events.length, before.events.length)
  } finally {
    simulation.dispose()
  }
})

test('validates date ranges and pagination limits', async () => {
  const repository = new HistoricalTelemetryRepository(new FakeStore([]))
  await assert.rejects(repository.retrieve({
    organizationId,
    fromTimestampMs: 5_000,
    toTimestampMs: 1_000,
  }), RangeError)
  await assert.rejects(repository.retrieve({
    organizationId,
    fromTimestampMs: 0,
    toTimestampMs: 1_000,
    page: 0,
  }), RangeError)
  await assert.rejects(repository.retrieve({
    organizationId,
    fromTimestampMs: 0,
    toTimestampMs: 1_000,
    pageSize: MAX_HISTORICAL_PAGE_SIZE + 1,
  }), RangeError)

  const result = await repository.retrieve({
    organizationId,
    fromTimestampMs: 0,
    toTimestampMs: 1_000,
  })
  assert.equal(result.pageSize, DEFAULT_HISTORICAL_PAGE_SIZE)
})
