import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_BEHAVIOR_THRESHOLDS, detectBehaviorEvents } from '../src/engine/behaviorDetection.ts'
import { GeofencingEngine, isPointInsidePolygon, isPointInsideZone } from '../src/engine/geofencing.ts'
import { HistoricalMobilityEngine } from '../src/engine/historicalMobility.ts'
import { HazardIntelligenceEngine } from '../src/engine/hazardIntelligence.ts'
import { PredictiveAlertEngine } from '../src/engine/predictiveAlerts.ts'
import { evaluateTrafficPredictions } from '../src/engine/predictionEvaluation.ts'
import { RoadRiskForecastEngine } from '../src/engine/roadRiskForecast.ts'
import { RouteComparisonEngine, type RouteCandidate } from '../src/engine/routeComparison.ts'
import { ROAD_ROUTES, routeCoordinates, routeLengthKm, sampleRoute } from '../src/engine/routes.ts'
import { MobilitySimulation } from '../src/engine/simulation.ts'
import { TemporalIntelligenceEngine } from '../src/engine/temporalIntelligence.ts'
import { analyzeTraffic } from '../src/engine/trafficAnalysis.ts'
import { exponentialSmooth, movingAverage, TrafficForecastEngine } from '../src/engine/trafficForecast.ts'
import type {
  BehaviorEvent,
  GeofenceZoneDraft,
  SimulationSnapshot,
  TrafficAnalysis,
  TrafficSegment,
  VehicleTelemetry,
} from '../src/types/mobility.ts'
import type {
  HistoricalSegmentSummary,
  HistoricalSegmentObservation,
  RoadRiskForecast,
  TrafficForecast,
} from '../src/types/predictive.ts'

function vehicle(overrides: Partial<VehicleTelemetry> = {}): VehicleTelemetry {
  return {
    id: 'RP-TEST',
    latitude: 37.78,
    longitude: -122.42,
    speedKph: 35,
    headingDegrees: 0,
    timestamp: 1_000,
    status: 'moving',
    type: 'sedan',
    routeId: 'test-road',
    segmentId: 'test-road:0',
    segmentLengthKm: 0.5,
    segmentCenter: { latitude: 37.78, longitude: -122.42 },
    baselineSpeedKph: 40,
    speedLimitKph: 50,
    idleDurationMs: 0,
    ...overrides,
  }
}

test('simulation creates unique vehicles and moves them deterministically along routes', () => {
  const first = new MobilitySimulation({ seed: 42, vehicleCount: 50 })
  const second = new MobilitySimulation({ seed: 42, vehicleCount: 50 })
  const initial = first.getSnapshot()

  assert.equal(initial.vehicles.length, 50)
  assert.ok(initial.vehicles.every((item) => item.status === 'moving'))
  assert.equal(new Set(initial.vehicles.map((item) => item.id)).size, 50)
  first.advanceTicks(10)
  second.advanceTicks(10)

  const moved = first.getSnapshot()
  assert.ok(moved.vehicles.some((item, index) =>
    item.latitude !== initial.vehicles[index].latitude ||
    item.longitude !== initial.vehicles[index].longitude,
  ))
  assert.deepEqual(moved.vehicles, second.getSnapshot().vehicles)
  first.reset()
  assert.deepEqual(first.getSnapshot().vehicles, initial.vehicles)
  first.dispose()
  second.dispose()
})

test('cached OSRM routes provide detailed looping geometry and stable traffic segments', () => {
  for (const route of ROAD_ROUTES) {
    assert.equal(route.geometrySource, 'OSRM public routing demo')
    assert.ok(route.waypoints.length >= 25)
    const coordinates = routeCoordinates(route.id)
    assert.deepEqual(coordinates[0], coordinates.at(-1))
    const sample = sampleRoute(route, routeLengthKm(route) / 2)
    assert.ok(sample.segmentId.startsWith(`${route.id}:`))
    assert.ok(sample.segmentLengthKm > 0 && sample.segmentLengthKm <= 1)
    assert.ok(Number.isFinite(sample.coordinate.latitude))
    assert.ok(Number.isFinite(sample.coordinate.longitude))
  }
})

test('simulation controls start, pause, resume, reset, and adjust speed', async () => {
  const simulation = new MobilitySimulation({ intervalMs: 100 })
  try {
    simulation.setSpeedMultiplier(2)
    assert.equal(simulation.getSnapshot().speedMultiplier, 2)
    const initialTime = simulation.getSnapshot().simulatedAt
    simulation.advanceTicks(1)
    assert.equal(simulation.getSnapshot().simulatedAt - initialTime, 200)
    simulation.reset()
    simulation.start()
    await delay(130)
    assert.equal(simulation.getSnapshot().status, 'running')
    assert.ok(simulation.getSnapshot().tick > 0)
    simulation.pause()
    const pausedAt = simulation.getSnapshot().tick
    await delay(130)
    assert.equal(simulation.getSnapshot().tick, pausedAt)
    simulation.resume()
    await delay(130)
    assert.ok(simulation.getSnapshot().tick > pausedAt)
    simulation.reset()
    assert.equal(simulation.getSnapshot().status, 'paused')
    assert.equal(simulation.getSnapshot().tick, 0)
    assert.equal(simulation.getSnapshot().speedMultiplier, 2)
  } finally {
    simulation.dispose()
  }
})

test('seeded scenario emits repeatable driving-event detections', () => {
  const first = new MobilitySimulation({ seed: 87123 })
  const second = new MobilitySimulation({ seed: 87123 })
  first.advanceTicks(30)
  second.advanceTicks(30)
  const eventTypes = new Set(first.getSnapshot().events.map((event) => event.type))
  assert.ok(eventTypes.has('speeding'))
  assert.ok(eventTypes.has('harsh-braking'))
  assert.ok(eventTypes.has('sudden-acceleration'))
  assert.ok(eventTypes.has('sharp-turn'))
  assert.deepEqual(first.getSnapshot().events, second.getSnapshot().events)
  first.dispose()
  second.dispose()
})

test('behavior detector reports speeding, harsh braking, sudden acceleration, sharp turns, and idling', () => {
  const previous = vehicle({ timestamp: 1_000, speedKph: 50, headingDegrees: 350 })
  const current = vehicle({
    timestamp: 2_000,
    speedKph: 75,
    headingDegrees: 40,
    speedLimitKph: 60,
  })
  const events = detectBehaviorEvents(previous, current)
  const types = new Set(events.map((event) => event.type))
  assert.ok(types.has('speeding'))
  assert.ok(types.has('sudden-acceleration'))
  assert.ok(types.has('sharp-turn'))

  const braking = detectBehaviorEvents(
    vehicle({ timestamp: 1_000, speedKph: 55 }),
    vehicle({ timestamp: 2_000, speedKph: 30 }),
  )
  assert.ok(braking.some((event) => event.type === 'harsh-braking'))

  const idle = detectBehaviorEvents(undefined, vehicle({
    status: 'idle',
    speedKph: 0,
    idleDurationMs: DEFAULT_BEHAVIOR_THRESHOLDS.excessiveIdleMs,
  }))
  assert.ok(idle.some((event) => event.type === 'excessive-idling'))
})

test('traffic analysis detects evidence-backed slowdowns and congestion recovery', () => {
  const slowTraffic = Array.from({ length: 5 }, (_, index) => vehicle({
    id: `RP-${index}`,
    speedKph: 8,
  }))
  const developing = analyzeTraffic(slowTraffic, undefined, 2_000)
  assert.equal(developing.congestedSegmentCount, 1)
  assert.equal(developing.status, 'heavy')
  assert.equal(developing.events[0]?.type, 'congestion-developing')

  const recovered = analyzeTraffic(
    slowTraffic.map((item) => ({ ...item, speedKph: 38 })),
    developing,
    3_000,
  )
  assert.equal(recovered.congestedSegmentCount, 0)
  assert.equal(recovered.events[0]?.type, 'congestion-dissipating')

  const sparse = analyzeTraffic([vehicle({ speedKph: 0 })], undefined, 4_000)
  assert.equal(sparse.status, 'insufficient-data')
  assert.equal(sparse.segments[0]?.isCongested, false)
  assert.equal(sparse.segments[0]?.severity, 'insufficient-data')

  const underObserved = analyzeTraffic([vehicle({ speedKph: 0 })], developing, 5_000)
  assert.equal(underObserved.events.length, 0)
})

test('invalid telemetry is ignored safely by behavior and traffic analysis', () => {
  const invalid = vehicle({ latitude: Number.NaN, speedKph: -2 })
  assert.deepEqual(detectBehaviorEvents(undefined, invalid), [])
  const priorCongestion = analyzeTraffic(
    Array.from({ length: 5 }, (_, index) => vehicle({ id: `RP-${index}`, speedKph: 5 })),
    undefined,
    4_000,
  )
  const result: TrafficAnalysis = analyzeTraffic([invalid], priorCongestion, 5_000)
  assert.equal(result.status, 'insufficient-data')
  assert.equal(result.segments.length, 0)
  assert.equal(result.events.length, 0)
})

test('geofencing checks circle and polygon boundaries geographically', () => {
  const center = { latitude: 37.78, longitude: -122.42 }
  assert.equal(isPointInsideZone(
    { latitude: 37.7804, longitude: -122.42 },
    { type: 'circle', center, radiusMeters: 50 },
  ), true)
  assert.equal(isPointInsideZone(
    { latitude: 37.782, longitude: -122.42 },
    { type: 'circle', center, radiusMeters: 50 },
  ), false)
  const polygon = [
    { latitude: 37.779, longitude: -122.421 },
    { latitude: 37.779, longitude: -122.419 },
    { latitude: 37.781, longitude: -122.419 },
    { latitude: 37.781, longitude: -122.421 },
  ]
  assert.equal(isPointInsidePolygon({ latitude: 37.78, longitude: -122.42 }, polygon), true)
  assert.equal(isPointInsidePolygon({ latitude: 37.782, longitude: -122.42 }, polygon), false)
  assert.equal(isPointInsidePolygon(polygon[0], polygon), true)
})

test('geofence entry, exit, dwell, restricted entry, and speed alerts are transition-based', () => {
  const schoolZone = zone({
    id: 'school-1',
    category: 'school-zone',
    speedLimitKph: 20,
    dwellThresholdMs: 1_000,
  })
  const engine = new GeofencingEngine([schoolZone], { cooldownMs: 500 })
  const outside = vehicle({ timestamp: 1_000, latitude: 37.782 })
  const inside = vehicle({ timestamp: 2_000, latitude: 37.78, speedKph: 35 })

  assert.deepEqual(engine.processTelemetry([outside]), [])
  const entered = engine.processTelemetry([inside])
  assert.deepEqual(entered.map((event) => event.type), ['entered', 'speed-limit-violation'])
  assert.equal(entered[1].speedKph, 35)
  assert.equal(entered[1].speedLimitKph, 20)
  assert.equal(engine.processTelemetry([{ ...inside, timestamp: 2_100 }]).length, 0)
  const remained = engine.processTelemetry([{ ...inside, timestamp: 3_000 }])
  assert.deepEqual(remained.map((event) => event.type), ['dwell', 'speed-limit-violation'])
  const exited = engine.processTelemetry([{ ...outside, timestamp: 4_000 }])
  assert.deepEqual(exited.map((event) => event.type), ['exited'])

  const restricted = new GeofencingEngine([zone({ id: 'restricted-1', category: 'restricted-area' })])
  assert.deepEqual(restricted.processTelemetry([inside]), [])
  assert.deepEqual(
    restricted.processTelemetry([{ ...outside, timestamp: 3_000 }]).map((event) => event.type),
    ['exited'],
  )
})

test('geofence CRUD, enable state, and invalid telemetry are safe', () => {
  const engine = new GeofencingEngine()
  const created = engine.createZone(zone({ id: undefined }))
  assert.equal(engine.getZones().length, 1)
  assert.equal(created.id, 'zone-001')
  assert.equal(engine.updateZone(created.id, { name: 'Updated zone' }).name, 'Updated zone')
  engine.setZoneEnabled(created.id, false)
  assert.equal(engine.getZones()[0].enabled, false)
  assert.deepEqual(engine.processTelemetry([vehicle({ latitude: 37.78, timestamp: 2_000 })]), [])
  assert.equal(engine.deleteZone(created.id), true)
  assert.equal(engine.getZones().length, 0)
  assert.deepEqual(engine.processTelemetry([vehicle({ latitude: Number.NaN })]), [])
  assert.throws(() => engine.createZone(zone({
    id: 'invalid-zone',
    geometry: { type: 'circle', center: { latitude: 91, longitude: 0 }, radiusMeters: 20 },
  })))
})

test('editing geofence metadata does not fabricate a new vehicle entry', () => {
  const engine = new GeofencingEngine([zone()])
  const inside = vehicle({ latitude: 37.78, timestamp: 2_000 })
  assert.deepEqual(engine.processTelemetry([inside]), [])
  engine.updateZone('test-zone', { name: 'Renamed zone' })
  assert.deepEqual(engine.processTelemetry([{ ...inside, timestamp: 3_000 }]), [])
})

test('hazard correlation rejects isolated evidence and scores repeated independent observations', () => {
  const isolatedEngine = new HazardIntelligenceEngine()
  const isolated = behaviorEvent({ id: 'isolated', vehicleId: 'RP-1' })
  assert.equal(isolatedEngine.analyze([isolated], [], [], 2_000).clusters.length, 0)
  const engine = new HazardIntelligenceEngine()

  const events = [
    behaviorEvent({ id: 'brake-1', vehicleId: 'RP-1', timestamp: 3_000 }),
    behaviorEvent({ id: 'brake-2', vehicleId: 'RP-2', timestamp: 4_000, location: { latitude: 37.78001, longitude: -122.42 } }),
    behaviorEvent({ id: 'turn-1', vehicleId: 'RP-3', type: 'sharp-turn', timestamp: 5_000, location: { latitude: 37.78002, longitude: -122.42 } }),
    behaviorEvent({ id: 'turn-2', vehicleId: 'RP-1', type: 'sharp-turn', timestamp: 6_000, location: { latitude: 37.78001, longitude: -122.42001 } }),
  ]
  const approaching = vehicle({
    id: 'RP-APPROACH',
    latitude: 37.777,
    longitude: -122.42,
    headingDegrees: 0,
    timestamp: 6_000,
  })
  const analysis = engine.analyze(events, [approaching], [], 6_000)
  const cluster = analysis.clusters[0]
  assert.ok(cluster)
  assert.equal(cluster.status, 'suspected')
  assert.equal(cluster.independentVehicleCount, 3)
  assert.equal(cluster.evidenceCount, 4)
  assert.ok(cluster.riskScore >= 0 && cluster.riskScore <= 100)
  assert.ok(Object.values(cluster.riskFactors).every((factor) => factor >= 0))
  assert.match(cluster.explanation, /not a probability/i)
  assert.equal(analysis.approachWarnings[0]?.vehicleId, approaching.id)
  assert.ok(analysis.approachWarnings[0]!.distanceMeters > 0)
  const repeated = engine.analyze(events, [approaching], [], 7_000)
  assert.equal(repeated.approachWarnings.length, 1)

  const validQualityCluster = new HazardIntelligenceEngine().analyze(events, [approaching], [], 6_000).clusters[0]
  const degradedQualityCluster = new HazardIntelligenceEngine()
    .analyze([...events, behaviorEvent({ id: 'invalid-quality', location: { latitude: Number.NaN, longitude: 0 } })], [approaching], [], 6_000)
    .clusters[0]
  assert.ok(validQualityCluster && degradedQualityCluster)
  assert.ok(degradedQualityCluster.riskFactors.dataQuality < validQualityCluster.riskFactors.dataQuality)
})

test('traffic slowdown evidence correlates across vehicles and invalid behavior evidence is rejected', () => {
  const engine = new HazardIntelligenceEngine()
  const slowSegment: TrafficSegment = {
    id: 'route:4',
    routeId: 'route',
    center: { latitude: 37.78, longitude: -122.42 },
    lengthKm: 1,
    vehicleCount: 3,
    densityVehiclesPerKm: 6,
    averageSpeedKph: 10,
    baselineSpeedKph: 40,
    slowdownKph: 30,
    severity: 'heavy',
    isCongested: true,
  }
  const vehicles = Array.from({ length: 3 }, (_, index) => vehicle({
    id: `RP-SLOW-${index}`,
    segmentId: slowSegment.id,
    latitude: 37.78 + index * 0.00001,
    speedKph: 10,
  }))
  const analysis = engine.analyze([], vehicles, [slowSegment], 5_000)
  assert.equal(analysis.evidenceCount, 3)
  assert.equal(analysis.clusters[0]?.status, 'possible')
  const invalid = behaviorEvent({ id: 'invalid-event', location: { latitude: Number.NaN, longitude: 0 } })
  const invalidAnalysis = new HazardIntelligenceEngine().analyze([invalid], [vehicle({ speedKph: -5 })], [], 6_000)
  assert.ok(invalidAnalysis.rejectedEvidenceCount > 0)
  assert.equal(invalidAnalysis.clusters.length, 0)
})

test('historical mobility aggregation validates telemetry and deduplicates event evidence', () => {
  const history = new HistoricalMobilityEngine({ minimumObservations: 3 })
  for (let tick = 0; tick < 5; tick += 1) {
    const event = behaviorEvent({
      id: tick < 2 ? 'deduplicated-event' : `history-event-${tick}`,
      timestamp: 10_000 + tick * 1_000,
    })
    history.ingestSnapshot(historySnapshot(10_000 + tick * 1_000, 30 + tick, true, [event]))
  }
  const analyzedAt = 14_000
  const summary = history.getSegmentSummaries(analyzedAt)[0]
  assert.ok(summary)
  assert.equal(summary.sampleCount, 5)
  assert.equal(summary.averageSpeedKph, 32)
  assert.equal(summary.congestionFrequency, 1)
  assert.equal(summary.behaviorEventCount, 4)
  assert.equal(summary.sufficient, true)

  const invalid = historySnapshot(15_000)
  history.ingestSnapshot({
    ...invalid,
    vehicles: [...invalid.vehicles, vehicle({ id: 'invalid-history', latitude: Number.NaN, timestamp: 15_000 })],
  })
  assert.equal(history.getDataQuality().rejectedObservations, 1)
  assert.equal(history.getSegmentSummaries(15_000)[0]?.sampleCount, 6)
})

test('traffic forecasts use smoothed history and preserve insufficient-data states', () => {
  assert.equal(movingAverage([10, 20, 30, 40], 2), 35)
  assert.equal(exponentialSmooth([10, 20, 30], 0.5), 22.5)
  assert.throws(() => movingAverage([], 2), RangeError)
  assert.throws(() => exponentialSmooth([10], 0), RangeError)

  const history = new HistoricalMobilityEngine({ minimumObservations: 3 })
  for (let tick = 0; tick < 10; tick += 1) {
    history.ingestSnapshot(historySnapshot(20_000 + tick * 1_000, 10, true))
  }
  const forecaster = new TrafficForecastEngine({
    historyWindowMs: 60_000,
    bucketDurationMs: 1_000,
    minimumBuckets: 3,
    minimumObservations: 6,
  })
  const forecast = forecaster.forecast(history, 29_000)[0]
  assert.ok(forecast)
  assert.equal(forecast.status, 'available')
  assert.equal(forecast.congestionLikelihood, 'likely')
  assert.ok((forecast.expectedSpeedKph ?? 100) < (forecast.baselineSpeedKph ?? 0))
  assert.ok(forecast.explanation.includes('exponential smoothing'))

  const sparse = new HistoricalMobilityEngine()
  sparse.ingestSnapshot(historySnapshot(30_000))
  const insufficient = forecaster.forecast(sparse, 30_000)[0]
  assert.equal(insufficient?.status, 'insufficient-data')
  assert.equal(insufficient?.expectedSpeedKph, null)
})

test('road-risk forecasting separates history from heuristic projection', () => {
  const history = new HistoricalMobilityEngine({ minimumObservations: 3 })
  for (let tick = 0; tick < 8; tick += 1) {
    const event = behaviorEvent({
      id: `risk-event-${tick}`,
      timestamp: 40_000 + tick * 1_000,
      type: 'harsh-braking',
    })
    history.ingestSnapshot(historySnapshot(40_000 + tick * 1_000, 24, true, [event]))
  }
  const riskEngine = new RoadRiskForecastEngine({ minimumObservations: 3 })
  const risk = riskEngine.forecast(history, [], [], 47_000)[0]
  assert.ok(risk)
  assert.equal(risk.status, 'available')
  assert.ok((risk.historicalRiskScore ?? 0) > 0)
  assert.ok((risk.predictedRiskScore ?? 0) > 0)
  assert.ok((risk.predictedRiskScore ?? 101) <= 100)
  assert.match(risk.explanation, /not an accident classification/i)
  assert.equal(risk.behaviorEventCount, 8)

  const sparseHistory = new HistoricalMobilityEngine({ minimumObservations: 3 })
  sparseHistory.ingestSnapshot(historySnapshot(47_000))
  const insufficient = riskEngine.forecast(sparseHistory, [], [], 47_000)[0]
  assert.equal(insufficient?.status, 'insufficient-data')
  assert.equal(insufficient?.predictedRiskScore, null)
})

test('temporal analytics reports observed UTC hourly patterns and insufficient comparisons', () => {
  const history = new HistoricalMobilityEngine({ minimumObservations: 2 })
  const start = Date.UTC(2026, 10, 30, 8)
  for (let tick = 0; tick < 4; tick += 1) {
    history.ingestSnapshot(historySnapshot(start + tick * 60_000, 25 + tick, false))
  }
  const temporal = new TemporalIntelligenceEngine({
    historyWindowMs: 24 * 60 * 60 * 1000,
    minimumBucketSamples: 2,
    minimumDaysForWeekdayComparison: 1,
  }).analyze(history, start + 3 * 60_000)
  assert.equal(temporal.status, 'available')
  assert.equal(temporal.hourlyPatterns[8].sampleCount, 4)
  assert.equal(temporal.hourlyPatterns[8].sufficient, true)
  assert.equal(temporal.weekdayVsWeekend.status, 'insufficient-data')
  assert.deepEqual(temporal.peakHours, [8])
})

test('route risk comparison scores only matching, history-supported route alternatives', () => {
  const summaryForRoute = (routeId: string, averageSpeedKph: number): HistoricalSegmentSummary => ({
    segmentId: `${routeId}:segment-1`,
    routeId,
    center: { latitude: 37.78, longitude: -122.42 },
    sampleCount: 12,
    distinctDayCount: 2,
    vehicleObservationCount: 60,
    trafficSampleCount: 12,
    averageSpeedKph,
    averageBaselineSpeedKph: 40,
    averageDensityVehiclesPerKm: 8,
    congestionFrequency: 0.2,
    congestionEventCount: 1,
    behaviorEventCount: 1,
    behaviorEventsByType: { 'harsh-braking': 1 },
    hazardObservationCount: 1,
    firstObservedAt: 1_000,
    lastObservedAt: 12_000,
    sufficient: true,
  })
  const candidates: RouteCandidate[] = [
    { id: 'alternative-a', name: 'Alternative A', routeId: 'route-a', originKey: 'origin', destinationKey: 'destination', geometry: [{ latitude: 37.78, longitude: -122.42 }, { latitude: 37.781, longitude: -122.42 }], typicalSpeedKph: 30 },
    { id: 'alternative-b', name: 'Alternative B', routeId: 'route-b', originKey: 'origin', destinationKey: 'destination', geometry: [{ latitude: 37.78, longitude: -122.42 }, { latitude: 37.781, longitude: -122.4199 }], typicalSpeedKph: 45 },
  ]
  const riskForRoute = (routeId: string, score: number): RoadRiskForecast => ({
    segmentId: `${routeId}:segment-1`,
    routeId,
    location: { latitude: 37.78, longitude: -122.42 },
    generatedAt: 12_000,
    horizonMinutes: 15,
    status: 'available',
    historicalRiskScore: score,
    predictedRiskScore: score,
    riskCategory: 'guarded',
    confidence: 'medium',
    supportingObservations: 12,
    behaviorEventCount: 1,
    congestionFrequency: 0.2,
    repeatedHazardObservations: 0,
    activeHazardCount: 0,
    evidence: ['History-supported test evidence'],
    explanation: 'Test score.',
  })
  const comparison = new RouteComparisonEngine().compare({
    summaries: [summaryForRoute('route-a', 30), summaryForRoute('route-b', 45)],
    trafficForecasts: [],
    roadRisks: [riskForRoute('route-a', 60), riskForRoute('route-b', 20)],
    currentSegments: [],
    hazards: [],
    zones: [],
    vehicles: [],
    analyzedAt: 12_000,
  }, candidates)
  assert.equal(comparison.status, 'available')
  assert.equal(comparison.recommendedRouteId, 'alternative-b')
  assert.ok(comparison.routes.every((route) => route.routeScore !== null))

  const unrelated = candidates.map((candidate, index) => ({ ...candidate, originKey: `origin-${index}` }))
  const noAlternatives = new RouteComparisonEngine().compare({
    summaries: [],
    trafficForecasts: [],
    roadRisks: [],
    currentSegments: [],
    hazards: [],
    zones: [],
    vehicles: [],
    analyzedAt: 12_000,
  }, unrelated)
  assert.equal(noAlternatives.status, 'insufficient-data')
  assert.match(noAlternatives.explanation, /INSUFFICIENT DATA/)
})

test('predictive alerts include evidence and enforce per-segment cooldowns', () => {
  const risk: RoadRiskForecast = {
    segmentId: 'test-road:0',
    routeId: 'test-road',
    location: { latitude: 37.781, longitude: -122.42 },
    generatedAt: 1_000,
    horizonMinutes: 15,
    status: 'available',
    historicalRiskScore: 30,
    predictedRiskScore: 80,
    riskCategory: 'high',
    confidence: 'medium',
    supportingObservations: 10,
    behaviorEventCount: 4,
    congestionFrequency: 0.4,
    repeatedHazardObservations: 2,
    activeHazardCount: 0,
    evidence: ['Repeated simulated braking observations'],
    explanation: 'Projection uses historical simulation records.',
  }
  const forecast: TrafficForecast = {
    segmentId: 'test-road:0',
    routeId: 'test-road',
    location: risk.location,
    generatedAt: 1_000,
    horizonMinutes: 15,
    targetAt: 901_000,
    status: 'available',
    expectedSpeedKph: 10,
    baselineSpeedKph: 40,
    expectedDensityVehiclesPerKm: 10,
    baselineSource: 'route-profile',
    congestionLikelihood: 'likely',
    estimatedCongestionDurationMinutes: null,
    confidence: 'medium',
    supportingObservations: 10,
    supportingBuckets: 4,
    explanation: 'Simulated traffic projection.',
    limitations: 'Not validated.',
  }
  const approaching = vehicle({
    id: 'RP-APPROACH',
    latitude: 37.78,
    longitude: -122.42,
    headingDegrees: 0,
    timestamp: 1_000,
  })
  const engine = new PredictiveAlertEngine({
    cooldownMs: 60_000,
    approachDistanceMeters: 500,
    approachBearingToleranceDegrees: 20,
  })
  const first = engine.generate([forecast], [risk], [approaching], 1_000)
  assert.ok(first.some((alert) => alert.type === 'vehicle-approaching-risk'))
  assert.ok(first.some((alert) => alert.type === 'congestion-likely'))
  assert.ok(first.some((alert) => alert.type === 'segment-risk-increasing'))
  assert.ok(first.some((alert) => alert.type === 'behavior-pattern-developing'))
  assert.ok(first.every((alert) => alert.evidence.length > 0 && alert.explanation.length > 0))
  assert.deepEqual(engine.generate([forecast], [risk], [approaching], 2_000), [])
  assert.deepEqual(engine.generate([], [{
    ...risk,
    segmentId: 'test-road:1',
    historicalRiskScore: 80,
    behaviorEventCount: 0,
    location: { latitude: 37.7811, longitude: -122.42 },
  }], [approaching], 2_500), [])
  assert.ok(engine.generate([forecast], [risk], [approaching], 62_000).length > 0)
  assert.deepEqual(engine.generate([], [], [vehicle({ latitude: Number.NaN })], 123_000), [])
  assert.equal(engine.getAlerts().length, first.length + 4)
  engine.reset()
  assert.deepEqual(engine.getAlerts(), [])
})

test('prediction evaluation waits for subsequent ground-truth observations', () => {
  const forecast: TrafficForecast = {
    segmentId: 'test-road:0',
    routeId: 'test-road',
    location: { latitude: 37.78, longitude: -122.42 },
    generatedAt: 1_000,
    horizonMinutes: 1,
    targetAt: 2_000,
    status: 'available',
    expectedSpeedKph: 20,
    baselineSpeedKph: 40,
    expectedDensityVehiclesPerKm: 10,
    baselineSource: 'route-profile',
    congestionLikelihood: 'likely',
    estimatedCongestionDurationMinutes: null,
    confidence: 'low',
    supportingObservations: 8,
    supportingBuckets: 3,
    explanation: 'Test forecast.',
    limitations: 'Test limitation.',
  }
  const insufficient = evaluateTrafficPredictions([forecast], [], { minimumMatches: 1 })
  assert.equal(insufficient.status, 'insufficient-data')
  const observation: HistoricalSegmentObservation = {
    timestamp: 2_000,
    segmentId: 'test-road:0',
    routeId: 'test-road',
    center: { latitude: 37.78, longitude: -122.42 },
    vehicleCount: 5,
    averageSpeedKph: 25,
    baselineSpeedKph: 40,
    densityVehiclesPerKm: 10,
    isCongested: true,
    trafficDataAvailable: true,
    congestionDataAvailable: true,
  }
  const evaluated = evaluateTrafficPredictions([forecast], [observation], { minimumMatches: 1 })
  assert.equal(evaluated.status, 'available')
  assert.equal(evaluated.matchedPredictionCount, 1)
  assert.equal(evaluated.meanAbsoluteError, 5)
  assert.equal(evaluated.truePositiveCount, 1)
  assert.equal(evaluated.falsePositiveCount, 0)
})

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function historySnapshot(
  simulatedAt: number,
  speedKph = 32,
  congested = false,
  events: readonly BehaviorEvent[] = [],
): SimulationSnapshot {
  const vehicles = Array.from({ length: 5 }, (_, index) => vehicle({
    id: `RP-HISTORY-${index}`,
    timestamp: simulatedAt,
    speedKph,
    routeId: 'test-route',
    segmentId: 'test-route:0',
    segmentLengthKm: 0.5,
    segmentCenter: { latitude: 37.78, longitude: -122.42 },
    baselineSpeedKph: 40,
  }))
  const segment: TrafficSegment = {
    id: 'test-route:0',
    routeId: 'test-route',
    center: { latitude: 37.78, longitude: -122.42 },
    lengthKm: 0.5,
    vehicleCount: vehicles.length,
    densityVehiclesPerKm: vehicles.length / 0.5,
    averageSpeedKph: speedKph,
    baselineSpeedKph: 40,
    slowdownKph: Math.max(0, 40 - speedKph),
    severity: congested ? 'heavy' : 'clear',
    isCongested: congested,
  }
  const traffic: TrafficAnalysis = {
    analyzedAt: simulatedAt,
    status: congested ? 'heavy' : 'clear',
    congestedSegmentCount: congested ? 1 : 0,
    segments: [segment],
    events: [],
  }
  return {
    status: 'running',
    speedMultiplier: 1,
    tick: Math.max(0, Math.floor(simulatedAt / 1_000)),
    simulatedAt,
    vehicles,
    events,
    traffic,
    trafficEvents: [],
    trafficHistory: [],
  }
}

function zone(overrides: Partial<GeofenceZoneDraft> = {}): GeofenceZoneDraft {
  return {
    id: 'test-zone',
    name: 'Test school zone',
    category: 'school-zone',
    geometry: { type: 'circle', center: { latitude: 37.78, longitude: -122.42 }, radiusMeters: 100 },
    severity: 'high',
    enabled: true,
    ...overrides,
  }
}

function behaviorEvent(overrides: Partial<BehaviorEvent> = {}): BehaviorEvent {
  return {
    id: 'event-1',
    vehicleId: 'RP-1',
    type: 'harsh-braking',
    timestamp: 1_000,
    location: { latitude: 37.78, longitude: -122.42 },
    measuredValue: -5,
    unit: 'm/s²',
    threshold: -4.5,
    severity: 'high',
    explanation: 'Test braking event.',
    ...overrides,
  }
}
