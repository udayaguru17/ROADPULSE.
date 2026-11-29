import assert from 'node:assert/strict'
import test from 'node:test'
import {
  LatestVehicleTelemetryService,
  type LatestVehicleTelemetryStore,
} from '../src/telemetry/latestVehicleTelemetry.ts'
import {
  CONTROLLED_TEST_REPLAY_SCENARIO_ID,
  CONTROLLED_TEST_REPLAY_SOURCE_ID,
  CONTROLLED_TEST_REPLAY_PROVIDER_NAME,
} from '../src/types/telemetry.ts'

const organizationId = 'organization-a'
const vehicleOne = {
  id: 'database-vehicle-1',
  organization_id: organizationId,
  fleet_id: 'database-fleet-1',
  external_id: 'RP-001',
  registration_number: 'ABC-001',
  display_name: 'North van',
  vehicle_type: 'van',
  make: null,
  model: null,
  operational_status: 'active',
}
const vehicleTwo = {
  ...vehicleOne,
  id: 'database-vehicle-2',
  external_id: 'RP-002',
  registration_number: 'ABC-002',
  display_name: null,
}

class FakeStore implements LatestVehicleTelemetryStore {
  readonly vehicles: readonly unknown[]
  readonly observations: readonly unknown[]
  vehicleOrganizations: string[] = []
  observationOrganizations: string[] = []
  vehicleError: Error | undefined
  observationError: Error | undefined

  constructor(vehicles: readonly unknown[] = [vehicleOne, vehicleTwo], observations: readonly unknown[] = []) {
    this.vehicles = vehicles
    this.observations = observations
  }

  async fetchRegisteredVehicles(requestedOrganizationId: string): Promise<readonly unknown[]> {
    this.vehicleOrganizations.push(requestedOrganizationId)
    if (this.vehicleError) throw this.vehicleError
    return this.vehicles
  }

  async fetchLatestObservations(requestedOrganizationId: string): Promise<readonly unknown[]> {
    this.observationOrganizations.push(requestedOrganizationId)
    if (this.observationError) throw this.observationError
    return this.observations
  }
}

function storedObservation(options: {
  id?: number
  organization?: string
  vehicleId?: string
  eventAt?: number
  ingestedAt?: number
  sourceType?: 'gps' | 'telematics' | 'simulation'
  location?: unknown
  speed?: number
  heading?: number | null
  qualityFlags?: unknown
} = {}): Record<string, unknown> {
  const eventAt = options.eventAt ?? 1_800_000_000_000
  const sourceType = options.sourceType ?? 'gps'
  return {
    id: options.id ?? 1,
    organization_id: options.organization ?? organizationId,
    fleet_id: 'database-fleet-1',
    vehicle_id: options.vehicleId ?? vehicleOne.id,
    source_id: 'provider-1',
    provider_name: 'GPS Provider',
    source_type: sourceType,
    provider_event_id: `event-${options.id ?? 1}`,
    event_at: new Date(eventAt).toISOString(),
    ingested_at: new Date(options.ingestedAt ?? eventAt + 1_000).toISOString(),
    location: options.location ?? { type: 'Point', coordinates: [-122.42, 37.78] },
    speed_kph: options.speed ?? 35,
    heading_degrees: options.heading === undefined ? 90 : options.heading,
    gps_accuracy_meters: 8,
    quality_flags: options.qualityFlags ?? [],
    simulation_scenario_id: sourceType === 'simulation' ? 'demo' : null,
    simulation_seed: sourceType === 'simulation' ? 42 : null,
    simulation_tick: sourceType === 'simulation' ? 7 : null,
  }
}

test('loads only the latest valid real observation for each registered vehicle', async () => {
  const now = 1_800_000_010_000
  const store = new FakeStore([vehicleOne, vehicleTwo], [
    storedObservation({ id: 2, eventAt: now - 60_000, speed: 20 }),
    storedObservation({ id: 3, eventAt: now - 10_000, speed: 42, heading: null, sourceType: 'telematics' }),
    storedObservation({ id: 4, eventAt: now - 30_000, speed: 25 }),
  ])
  const result = await new LatestVehicleTelemetryService(store).loadLatest(organizationId, now)

  assert.deepEqual(store.vehicleOrganizations, [organizationId])
  assert.deepEqual(store.observationOrganizations, [organizationId])
  assert.equal(result.vehicles.length, 2)
  assert.equal(result.vehicles[0].observation?.speedKph, 42)
  assert.equal(result.vehicles[0].observation?.provenance.sourceType, 'telematics')
  assert.equal(result.vehicles[0].observation?.headingDegrees, undefined)
  assert.equal(result.vehicles[0].vehicle.externalId, 'RP-001')
  assert.equal(result.vehicles[0].freshness, 'fresh')
  assert.equal(result.vehicles[1].observation, null)
  assert.equal(result.vehicles[1].freshness, 'unavailable')
})

test('uses event timestamp before database ID so delayed older records cannot replace newer positions', async () => {
  const now = 1_800_000_010_000
  const store = new FakeStore([vehicleOne], [
    storedObservation({ id: 90, eventAt: now - 50_000, speed: 18 }),
    storedObservation({ id: 4, eventAt: now - 20_000, speed: 31 }),
    storedObservation({ id: 5, eventAt: now - 20_000, speed: 32 }),
  ])
  const result = await new LatestVehicleTelemetryService(store).loadLatest(organizationId, now)
  assert.equal(result.vehicles[0].observation?.speedKph, 32)
})

test('marks old observations stale and retains delayed and quality provenance', async () => {
  const now = 1_800_000_010_000
  const eventAt = now - 600_000
  const result = await new LatestVehicleTelemetryService(new FakeStore([vehicleOne], [
    storedObservation({
      eventAt,
      ingestedAt: eventAt + 20_000,
      qualityFlags: ['delayed', 'heading-unavailable'],
      heading: null,
    }),
  ])).loadLatest(organizationId, now)

  assert.equal(result.vehicles[0].freshness, 'stale')
  assert.deepEqual(result.vehicles[0].observation?.provenance.qualityFlags, ['delayed', 'heading-unavailable'])
  assert.equal(result.vehicles[0].delayMs, 20_000)
})

test('excludes invalid coordinates, invalid quality, and simulated observations from real mode', async () => {
  const store = new FakeStore([vehicleOne], [
    storedObservation({ id: 1, location: { type: 'Point', coordinates: [200, 95] } }),
    storedObservation({ id: 2, qualityFlags: ['made-up-quality-flag'] }),
    storedObservation({ id: 3, sourceType: 'simulation' }),
  ])
  const result = await new LatestVehicleTelemetryService(store).loadLatest(organizationId)

  assert.equal(result.vehicles[0].observation, null)
  assert.equal(result.invalidObservationCount, 3)
  assert.equal(result.issues.filter((issue) => issue.code === 'INVALID_OBSERVATION').length, 2)
  assert.equal(result.issues.filter((issue) => issue.code === 'SIMULATION_IN_REAL_FEED').length, 1)
})

test('excludes foreign and unregistered telemetry without returning it to the caller', async () => {
  const store = new FakeStore([vehicleOne], [
    storedObservation({ id: 1, organization: 'organization-b' }),
    storedObservation({ id: 2, vehicleId: 'foreign-vehicle' }),
  ])
  const result = await new LatestVehicleTelemetryService(store).loadLatest(organizationId)

  assert.equal(result.vehicles[0].observation, null)
  assert.equal(result.issues.filter((issue) => issue.code === 'FOREIGN_ORGANIZATION').length, 1)
  assert.equal(result.issues.filter((issue) => issue.code === 'UNREGISTERED_VEHICLE').length, 1)
})

test('loads controlled test replay only through its separate feed', async () => {
  const replay = {
    ...storedObservation({ id: 8, sourceType: 'simulation' }),
    source_id: CONTROLLED_TEST_REPLAY_SOURCE_ID,
    provider_name: CONTROLLED_TEST_REPLAY_PROVIDER_NAME,
    simulation_scenario_id: CONTROLLED_TEST_REPLAY_SCENARIO_ID,
    simulation_seed: 1,
    simulation_tick: 0,
  }
  const result = await new LatestVehicleTelemetryService(
    new FakeStore([vehicleOne], [replay]),
    undefined,
    'test-replay',
  ).loadLatest(organizationId)

  assert.equal(result.vehicles[0].observation?.provenance.sourceType, 'simulation')
  assert.equal(
    result.vehicles[0].observation?.provenance.simulation?.scenarioId,
    CONTROLLED_TEST_REPLAY_SCENARIO_ID,
  )

  const realResult = await new LatestVehicleTelemetryService(
    new FakeStore([vehicleOne], [replay]),
  ).loadLatest(organizationId)
  assert.equal(realResult.vehicles[0].observation, null)
  assert.equal(realResult.issues[0]?.code, 'SIMULATION_IN_REAL_FEED')
})

test('parses PostGIS EWKB geography from the persisted test-replay feed', async () => {
  const eventAt = 1_800_000_000_000
  const storedReplay = (id: number, vehicleId: string, location: string) => ({
    ...storedObservation({ id, vehicleId, eventAt, sourceType: 'simulation' }),
    location,
    source_id: CONTROLLED_TEST_REPLAY_SOURCE_ID,
    provider_name: CONTROLLED_TEST_REPLAY_PROVIDER_NAME,
    simulation_scenario_id: CONTROLLED_TEST_REPLAY_SCENARIO_ID,
    simulation_seed: 1,
    simulation_tick: 0,
  })
  const result = await new LatestVehicleTelemetryService(
    new FakeStore([vehicleOne, vehicleTwo], [
      storedReplay(11, vehicleOne.id, '0101000020E610000050FC1873D79A5EC0D0D556EC2FE34240'),
      storedReplay(12, vehicleTwo.id, '0101000020110F000050FC1873D79A5EC0D0D556EC2FE34240'),
    ]),
    undefined,
    'test-replay',
  ).loadLatest(organizationId, eventAt + 5_000)

  assert.equal(result.vehicles[0].observation?.latitude, 37.7749)
  assert.equal(result.vehicles[0].observation?.longitude, -122.4194)
  assert.equal(result.vehicles[1].observation, null)
  assert.equal(result.invalidObservationCount, 1)
  assert.equal(result.issues[0]?.code, 'INVALID_OBSERVATION')
})

test('surfaces storage failures and validates organization and stale-threshold inputs', async () => {
  const store = new FakeStore()
  store.observationError = new Error('network failure')
  await assert.rejects(() => new LatestVehicleTelemetryService(store).loadLatest(organizationId), /network failure/)
  await assert.rejects(() => new LatestVehicleTelemetryService(store).loadLatest(' '), /organization ID/)
  assert.throws(() => new LatestVehicleTelemetryService(store, -1), /stale threshold/)
})
