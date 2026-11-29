import assert from 'node:assert/strict'
import test from 'node:test'
import { MobilitySimulation } from '../src/engine/simulation.ts'
import { SimulationTelemetryAdapter } from '../src/engine/simulationTelemetryAdapter.ts'
import { TelemetryPipeline } from '../src/engine/telemetryPipeline.ts'
import type { NormalizedTelemetryObservation } from '../src/types/telemetry.ts'

function observation(
  overrides: Partial<NormalizedTelemetryObservation> = {},
): NormalizedTelemetryObservation {
  const base: NormalizedTelemetryObservation = {
    tenantId: 'tenant-test',
    fleetId: 'fleet-test',
    vehicleId: 'vehicle-test',
    eventTimestampMs: 10_000,
    latitude: 37.78,
    longitude: -122.42,
    speedKph: 35,
    headingDegrees: 90,
    provenance: {
      sourceId: 'provider-connection-test',
      providerName: 'Test GPS provider',
      sourceType: 'gps',
      providerEventId: 'event-1',
      ingestionTimestampMs: 10_000,
      gpsAccuracyMeters: 8,
      qualityFlags: [],
    },
    enrichment: {
      status: 'moving',
      type: 'van',
      idleDurationMs: 0,
      roadSegment: {
        routeId: 'route-test',
        segmentId: 'segment-test',
        segmentLengthKm: 0.5,
        segmentCenter: { latitude: 37.78, longitude: -122.42 },
        baselineSpeedKph: 40,
        speedLimitKph: 50,
      },
    },
  }
  return {
    ...base,
    ...overrides,
    provenance: { ...base.provenance, ...overrides.provenance },
    enrichment: Object.prototype.hasOwnProperty.call(overrides, 'enrichment')
      ? overrides.enrichment
      : base.enrichment,
  }
}

test('pipeline accepts valid normalized telemetry and preserves provider provenance', () => {
  const report = new TelemetryPipeline().ingestBatch([observation()])
  const result = report.decisions[0]

  assert.equal(report.acceptedCount, 1)
  assert.equal(report.rejectedCount, 0)
  assert.equal(result?.status, 'accepted')
  assert.equal(result?.engineEligible, true)
  assert.equal(result?.observation?.provenance.providerEventId, 'event-1')
  assert.equal(result?.observation?.tenantId, 'tenant-test')
})

test('pipeline reports invalid coordinates, speed, and missing identities', () => {
  const pipeline = new TelemetryPipeline()
  const report = pipeline.ingestBatch([
    observation({ latitude: 91, provenance: { ...observation().provenance, providerEventId: 'bad-lat' } }),
    observation({ longitude: -181, provenance: { ...observation().provenance, providerEventId: 'bad-lon' } }),
    observation({ speedKph: 301, provenance: { ...observation().provenance, providerEventId: 'bad-speed' } }),
    observation({ vehicleId: '', provenance: { ...observation().provenance, providerEventId: 'missing-id' } }),
  ])

  assert.equal(report.invalidCount, 4)
  assert.ok(report.decisions[0]?.issues.some((item) => item.code === 'INVALID_LATITUDE'))
  assert.ok(report.decisions[1]?.issues.some((item) => item.code === 'INVALID_LONGITUDE'))
  assert.ok(report.decisions[2]?.issues.some((item) => item.code === 'INVALID_SPEED'))
  assert.ok(report.decisions[3]?.issues.some((item) => item.code === 'MISSING_VEHICLE_ID'))
})

test('pipeline rejects invalid, future, and stale timestamps with observable reasons', () => {
  const pipeline = new TelemetryPipeline({
    maximumObservationAgeMs: 1_000,
    maximumFutureSkewMs: 100,
  })
  const report = pipeline.ingestBatch([
    observation({ eventTimestampMs: Number.NaN, provenance: { ...observation().provenance, providerEventId: 'invalid-time' } }),
    observation({ eventTimestampMs: 10_500, provenance: { ...observation().provenance, providerEventId: 'future-time' } }),
    observation({
      eventTimestampMs: 8_000,
      provenance: { ...observation().provenance, providerEventId: 'stale-time', ingestionTimestampMs: 10_000 },
    }),
  ])

  assert.equal(report.invalidCount, 1)
  assert.equal(report.futureCount, 1)
  assert.equal(report.staleCount, 1)
  assert.ok(report.decisions[0]?.issues.some((item) => item.code === 'INVALID_TIMESTAMP'))
  assert.ok(report.decisions[1]?.issues.some((item) => item.code === 'FUTURE_TIMESTAMP'))
  assert.ok(report.decisions[2]?.issues.some((item) => item.code === 'STALE_OBSERVATION'))
})

test('pipeline detects duplicate provider events within and across batches', () => {
  const pipeline = new TelemetryPipeline()
  const first = observation()
  const sameBatch = pipeline.ingestBatch([first, first])
  const laterBatch = pipeline.ingestBatch([first])
  const providerScopedId = pipeline.ingestBatch([
    observation({ vehicleId: 'other-vehicle' }),
  ])

  assert.equal(sameBatch.acceptedCount, 1)
  assert.equal(sameBatch.duplicateCount, 1)
  assert.equal(laterBatch.duplicateCount, 1)
  assert.ok(laterBatch.decisions[0]?.issues.some((item) => item.code === 'DUPLICATE_PROVIDER_EVENT'))
  assert.equal(providerScopedId.acceptedCount, 1)
})

test('pipeline accepts bounded delayed observations for history but excludes them from realtime engines', () => {
  const pipeline = new TelemetryPipeline({ maximumOutOfOrderMs: 1_000 })
  pipeline.ingestBatch([observation()])
  const delayed = pipeline.ingestBatch([
    observation({
      eventTimestampMs: 9_500,
      provenance: { ...observation().provenance, providerEventId: 'delayed-event' },
    }),
  ])
  const tooOld = pipeline.ingestBatch([
    observation({
      eventTimestampMs: 8_500,
      provenance: { ...observation().provenance, providerEventId: 'out-of-order-event' },
    }),
  ])

  assert.equal(delayed.acceptedCount, 1)
  assert.equal(delayed.delayedCount, 1)
  assert.equal(delayed.decisions[0]?.status, 'accepted-delayed')
  assert.equal(delayed.decisions[0]?.realtimeEligible, false)
  assert.ok(delayed.decisions[0]?.observation?.provenance.qualityFlags.includes('out-of-order'))
  assert.equal(tooOld.outOfOrderCount, 1)
  assert.equal(tooOld.decisions[0]?.status, 'out-of-order')
})

test('pipeline accepts base telemetry without optional enrichment and reports engine limitations', () => {
  const baseOnly = observation({
    headingDegrees: undefined,
    enrichment: undefined,
    provenance: {
      ...observation().provenance,
      gpsAccuracyMeters: undefined,
    },
  })
  const result = new TelemetryPipeline().ingestBatch([baseOnly]).decisions[0]

  assert.equal(result?.status, 'accepted')
  assert.equal(result?.engineEligible, false)
  assert.ok(result?.issues.some((item) => item.code === 'HEADING_UNAVAILABLE'))
  assert.ok(result?.issues.some((item) => item.code === 'GPS_ACCURACY_UNAVAILABLE'))
  assert.ok(result?.issues.some((item) => item.code === 'ROUTE_ENRICHMENT_UNAVAILABLE'))
  assert.ok(result?.issues.some((item) => item.code === 'ENGINE_ENRICHMENT_UNAVAILABLE'))
})

test('simulation adapter normalizes telemetry with explicit simulated provenance', () => {
  const simulation = new MobilitySimulation({ seed: 42, vehicleCount: 50 })
  try {
    const adapter = new SimulationTelemetryAdapter({
      sourceId: 'simulation-test',
      scenarioId: 'weekday-commute',
      seed: 42,
    })
    const raw = simulation.getSnapshot().vehicles[0]
    assert.ok(raw)
    const normalized = adapter.normalize(raw, {
      ingestionTimestampMs: raw.timestamp,
      simulationTick: 0,
    })
    const result = new TelemetryPipeline().ingestBatch([normalized]).decisions[0]

    assert.equal(normalized.provenance.sourceType, 'simulation')
    assert.deepEqual(normalized.provenance.simulation, {
      scenarioId: 'weekday-commute',
      seed: 42,
      tick: 0,
    })
    assert.equal(result?.status, 'accepted')
    assert.equal(result?.engineEligible, true)
  } finally {
    simulation.dispose()
  }
})

test('existing simulation sends accepted pipeline telemetry to its engine snapshot', () => {
  const simulation = new MobilitySimulation({ seed: 42, vehicleCount: 50 })
  try {
    const initial = simulation.getSnapshot()
    assert.equal(initial.telemetryIngestion?.receivedCount, 50)
    assert.equal(initial.telemetryIngestion?.acceptedCount, 50)
    assert.equal(initial.telemetryIngestion?.rejectedCount, 0)
    assert.ok(initial.vehicles.every((vehicle) =>
      vehicle.provenance?.sourceType === 'simulation' &&
      vehicle.provenance.simulation?.seed === 42,
    ))

    simulation.advanceTicks(2)
    const advanced = simulation.getSnapshot()
    assert.equal(advanced.telemetryIngestion?.acceptedCount, 50)
    assert.ok(advanced.vehicles.every((vehicle) => vehicle.provenance?.sourceId === 'roadpulse-simulation'))

    simulation.reset()
    assert.equal(simulation.getSnapshot().telemetryIngestion?.acceptedCount, 50)
    assert.equal(simulation.getSnapshot().tick, 0)
  } finally {
    simulation.dispose()
  }
})
