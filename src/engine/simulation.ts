import { DEFAULT_BEHAVIOR_THRESHOLDS, detectBehaviorEvents } from './behaviorDetection.ts'
import { ROAD_ROUTES, routeLengthKm, sampleRoute } from './routes.ts'
import { analyzeTraffic } from './trafficAnalysis.ts'
import { isValidTelemetry } from './telemetry.ts'
import { SimulationTelemetryAdapter } from './simulationTelemetryAdapter.ts'
import { TelemetryPipeline, toEngineVehicleTelemetry } from './telemetryPipeline.ts'
import type {
  BehaviorEvent,
  BehaviorThresholds,
  SimulationConfig,
  SimulationSnapshot,
  TrafficHistoryPoint,
  TrafficEvent,
  VehicleTelemetry,
  VehicleType,
} from '../types/mobility.ts'
import type { TelemetryIngestionReport } from '../types/telemetry.ts'

const DEFAULT_SIMULATION_TELEMETRY_SOURCE_ID = 'roadpulse-simulation'

export const DEFAULT_SIMULATION_CONFIG: SimulationConfig = {
  telemetrySourceId: DEFAULT_SIMULATION_TELEMETRY_SOURCE_ID,
  seed: 87123,
  vehicleCount: 64,
  intervalMs: 1000,
  speedMultiplier: 1,
  startTimestampMs: Date.UTC(2026, 10, 28, 4, 0, 0),
  scenarioId: 'weekday-commute',
  thresholds: DEFAULT_BEHAVIOR_THRESHOLDS,
}

type DriverProfile = {
  id: string
  routeIndex: number
  progressKm: number
  cruiseSpeedKph: number
  variationKph: number
  phase: number
  vehicleType: VehicleType
  pulseAtTick: number
  pulseTargetKph: number | undefined
  pulseUntilTick: number
  idleFromTick: number
  idleUntilTick: number
  idleSince: number | undefined
}

export class MobilitySimulation {
  readonly config: SimulationConfig
  private readonly telemetryPipeline = new TelemetryPipeline()
  private readonly telemetryAdapter: SimulationTelemetryAdapter
  private lastTelemetryIngestion: TelemetryIngestionReport = emptyIngestionReport()
  private profiles: DriverProfile[] = []
  private events: BehaviorEvent[] = []
  private trafficEvents: TrafficEvent[] = []
  private trafficHistory: TrafficHistoryPoint[] = []
  private lastEventAt = new Map<string, number>()
  private timer: ReturnType<typeof setInterval> | undefined
  private listeners = new Set<(snapshot: SimulationSnapshot) => void>()
  private snapshot: SimulationSnapshot
  private tick = 0
  private simulatedAt: number
  private speedMultiplier: number

  constructor(config: Partial<SimulationConfig> = {}) {
    this.config = normalizeConfig(config)
    this.telemetryAdapter = new SimulationTelemetryAdapter({
      sourceId: this.config.telemetrySourceId ?? DEFAULT_SIMULATION_TELEMETRY_SOURCE_ID,
      scenarioId: this.config.scenarioId,
      seed: this.config.seed,
    })
    this.speedMultiplier = this.config.speedMultiplier
    this.simulatedAt = this.config.startTimestampMs
    this.profiles = createProfiles(this.config)
    const generatedVehicles = this.profiles.map((profile) => createVehicle(profile, this.simulatedAt, profile.cruiseSpeedKph, 0))
    const vehicles = this.ingestGeneratedVehicles(generatedVehicles)
    this.events = this.detectEvents(vehicles, [])
    const traffic = analyzeTraffic(vehicles, undefined, this.simulatedAt)
    this.trafficEvents = [...traffic.events]
    this.trafficHistory = [historyPoint(vehicles, traffic, this.simulatedAt)]
    this.snapshot = this.createSnapshot('paused', vehicles, traffic)
  }

  getSnapshot(): SimulationSnapshot {
    return this.snapshot
  }

  subscribe(listener: (snapshot: SimulationSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  start(): void {
    if (this.timer) return
    this.setStatus('running')
    this.timer = setInterval(() => this.advanceTicks(1), this.config.intervalMs)
  }

  pause(): void {
    this.clearTimer()
    this.setStatus('paused')
  }

  resume(): void {
    this.start()
  }

  reset(): void {
    this.clearTimer()
    this.tick = 0
    this.simulatedAt = this.config.startTimestampMs
    this.events = []
    this.trafficEvents = []
    this.lastEventAt.clear()
    this.telemetryPipeline.resetSource(this.telemetryAdapter.sourceId)
    this.profiles = createProfiles(this.config)
    const generatedVehicles = this.profiles.map((profile) => createVehicle(profile, this.simulatedAt, profile.cruiseSpeedKph, 0))
    const vehicles = this.ingestGeneratedVehicles(generatedVehicles)
    this.events = this.detectEvents(vehicles, [])
    const traffic = analyzeTraffic(vehicles, undefined, this.simulatedAt)
    this.trafficEvents = [...traffic.events]
    this.trafficHistory = [historyPoint(vehicles, traffic, this.simulatedAt)]
    this.snapshot = this.createSnapshot('paused', vehicles, traffic)
    this.publish()
  }

  setSpeedMultiplier(speedMultiplier: number): void {
    if (!Number.isFinite(speedMultiplier) || speedMultiplier <= 0 || speedMultiplier > 8) {
      throw new RangeError('Simulation speed must be greater than 0 and no more than 8.')
    }
    this.speedMultiplier = speedMultiplier
    this.snapshot = { ...this.snapshot, speedMultiplier }
    this.publish()
  }

  advanceTicks(count = 1): void {
    if (!Number.isInteger(count) || count < 1 || count > 10_000) {
      throw new RangeError('Tick count must be an integer between 1 and 10000.')
    }

    for (let index = 0; index < count; index += 1) this.advanceOneTick()
  }

  dispose(): void {
    this.clearTimer()
    this.listeners.clear()
  }

  private advanceOneTick(): void {
    const previous = this.snapshot.vehicles
    const previousById = new Map(previous.map((vehicle) => [vehicle.id, vehicle]))
    const elapsedMs = this.config.intervalMs * this.speedMultiplier
    this.tick += 1
    this.simulatedAt += elapsedMs
    const generatedVehicles = this.profiles.map((profile) => {
      const oldVehicle = previousById.get(profile.id)
      const speedKph = calculateNextSpeed(
        profile,
        oldVehicle?.speedKph ?? profile.cruiseSpeedKph,
        this.tick,
        this.config,
      )
      const stopped = this.tick >= profile.idleFromTick && this.tick <= profile.idleUntilTick
      const effectiveSpeed = stopped ? 0 : speedKph
      const idleSince = stopped
        ? profile.idleSince ?? (profile.idleSince = this.simulatedAt)
        : (profile.idleSince = undefined)
      profile.progressKm = (profile.progressKm + effectiveSpeed * elapsedMs / 3_600_000) %
        routeLengthKm(ROAD_ROUTES[profile.routeIndex])
      return createVehicle(
        profile,
        this.simulatedAt,
        effectiveSpeed,
        idleSince === undefined ? 0 : this.simulatedAt - idleSince,
      )
    })

    const vehicles = this.ingestGeneratedVehicles(generatedVehicles)
    const newEvents = this.detectEvents(vehicles, [...previous])
    this.events = [...this.events, ...newEvents].slice(-150)
    const traffic = analyzeTraffic(vehicles, this.snapshot.traffic, this.simulatedAt)
    this.trafficEvents = [...this.trafficEvents, ...traffic.events].slice(-100)
    this.trafficHistory = [...this.trafficHistory, historyPoint(vehicles, traffic, this.simulatedAt)].slice(-60)
    this.snapshot = this.createSnapshot(this.snapshot.status, vehicles, traffic)
    this.publish()
  }

  private detectEvents(
    vehicles: readonly VehicleTelemetry[],
    previous: readonly VehicleTelemetry[],
  ): BehaviorEvent[] {
    const previousById = new Map(previous.map((vehicle) => [vehicle.id, vehicle]))
    const detected: BehaviorEvent[] = []
    for (const vehicle of vehicles) {
      if (!isValidTelemetry(vehicle)) continue
      const prior = previousById.get(vehicle.id)
      for (const event of detectBehaviorEvents(prior, vehicle, this.config.thresholds)) {
        const cooldownKey = `${event.vehicleId}:${event.type}`
        const lastAt = this.lastEventAt.get(cooldownKey)
        if (lastAt !== undefined && event.timestamp - lastAt < this.config.thresholds.cooldownMs) continue
        this.lastEventAt.set(cooldownKey, event.timestamp)
        detected.push(event)
      }
    }
    return detected
  }

  private ingestGeneratedVehicles(generated: readonly VehicleTelemetry[]): VehicleTelemetry[] {
    const normalized = generated.map((vehicle) => this.telemetryAdapter.normalize(vehicle, {
      ingestionTimestampMs: this.simulatedAt,
      simulationTick: this.tick,
    }))
    this.lastTelemetryIngestion = this.telemetryPipeline.ingestBatch(normalized)
    const accepted: VehicleTelemetry[] = []
    for (const decision of this.lastTelemetryIngestion.decisions) {
      if (
        decision.status !== 'accepted' ||
        !decision.realtimeEligible ||
        !decision.engineEligible ||
        !decision.observation
      ) continue
      const vehicle = toEngineVehicleTelemetry(decision.observation)
      if (vehicle) accepted.push(vehicle)
    }
    return accepted
  }

  private createSnapshot(
    status: SimulationSnapshot['status'],
    vehicles: VehicleTelemetry[],
    traffic: SimulationSnapshot['traffic'],
  ): SimulationSnapshot {
    return {
      status,
      speedMultiplier: this.speedMultiplier,
      tick: this.tick,
      simulatedAt: this.simulatedAt,
      vehicles,
      events: [...this.events],
      traffic,
      trafficEvents: [...this.trafficEvents],
      trafficHistory: [...this.trafficHistory],
      telemetryIngestion: this.lastTelemetryIngestion,
    }
  }

  private setStatus(status: SimulationSnapshot['status']): void {
    if (this.snapshot.status === status) return
    this.snapshot = { ...this.snapshot, status }
    this.publish()
  }

  private publish(): void {
    for (const listener of this.listeners) listener(this.snapshot)
  }

  private clearTimer(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }
}

function normalizeConfig(partial: Partial<SimulationConfig>): SimulationConfig {
  const config: SimulationConfig = {
    ...DEFAULT_SIMULATION_CONFIG,
    ...partial,
    thresholds: { ...DEFAULT_BEHAVIOR_THRESHOLDS, ...partial.thresholds },
  }
  if (!Number.isInteger(config.seed)) throw new RangeError('Simulation seed must be an integer.')
  if (typeof config.telemetrySourceId !== 'string' || !config.telemetrySourceId.trim()) {
    throw new RangeError('Telemetry source ID must be a non-empty string.')
  }
  if (!Number.isInteger(config.vehicleCount) || config.vehicleCount < 50 || config.vehicleCount > 500) {
    throw new RangeError('Vehicle count must be between 50 and 500.')
  }
  if (!Number.isInteger(config.intervalMs) || config.intervalMs < 100 || config.intervalMs > 60_000) {
    throw new RangeError('Telemetry interval must be between 100 and 60000 milliseconds.')
  }
  if (!Number.isFinite(config.speedMultiplier) || config.speedMultiplier <= 0 || config.speedMultiplier > 8) {
    throw new RangeError('Simulation speed must be greater than 0 and no more than 8.')
  }
  if (!Number.isFinite(config.startTimestampMs) || config.startTimestampMs < 0) {
    throw new RangeError('Start timestamp must be a non-negative number.')
  }
  if (!['weekday-commute', 'weekend-light'].includes(config.scenarioId)) {
    throw new RangeError('Unsupported simulation scenario.')
  }
  validateThresholds(config.thresholds)
  return config
}

function emptyIngestionReport(): TelemetryIngestionReport {
  return {
    receivedCount: 0,
    acceptedCount: 0,
    rejectedCount: 0,
    duplicateCount: 0,
    staleCount: 0,
    futureCount: 0,
    outOfOrderCount: 0,
    invalidCount: 0,
    delayedCount: 0,
    decisions: [],
  }
}

function validateThresholds(thresholds: BehaviorThresholds): void {
  if (
    thresholds.speedingKph <= 0 ||
    thresholds.harshBrakingMps2 >= 0 ||
    thresholds.suddenAccelerationMps2 <= 0 ||
    thresholds.sharpTurnDegreesPerSecond <= 0 ||
    thresholds.sharpTurnMinimumSpeedKph < 0 ||
    thresholds.excessiveIdleMs <= 0 ||
    thresholds.cooldownMs < 0 ||
    Object.values(thresholds).some((value) => !Number.isFinite(value))
  ) {
    throw new RangeError('Behavior thresholds contain an invalid value.')
  }
}

function createProfiles(config: SimulationConfig): DriverProfile[] {
  const random = createRandom(config.seed)
  const typeSequence: readonly VehicleType[] = ['sedan', 'sedan', 'van', 'sedan', 'bus', 'sedan', 'emergency']
  return Array.from({ length: config.vehicleCount }, (_, index) => {
    const routeIndex = index % ROAD_ROUTES.length
    const route = ROAD_ROUTES[routeIndex]
    const weekendAdjustment = config.scenarioId === 'weekend-light' ? -7 : 0
    const cruiseSpeedKph = Math.max(
      18,
      route.typicalSpeedKph + weekendAdjustment + (random() - 0.5) * 22,
    )
    const routeLength = routeLengthKm(route)
    return {
      id: `RP-${String(index + 1).padStart(4, '0')}`,
      routeIndex,
      progressKm: routeLength * random(),
      cruiseSpeedKph,
      variationKph: 2 + random() * 5,
      phase: random() * Math.PI * 2,
      vehicleType: typeSequence[Math.floor(random() * typeSequence.length)],
      pulseAtTick: 10 + Math.floor(random() * 70),
      pulseTargetKph: undefined,
      pulseUntilTick: -1,
      idleFromTick: index === 6 ? 40 : Number.MAX_SAFE_INTEGER,
      idleUntilTick: index === 6 ? 260 : -1,
      idleSince: undefined,
    }
  })
}

function createVehicle(
  profile: DriverProfile,
  timestamp: number,
  speedKph: number,
  idleDurationMs: number,
): VehicleTelemetry {
  const route = ROAD_ROUTES[profile.routeIndex]
  const sample = sampleRoute(route, profile.progressKm)
  return {
    id: profile.id,
    latitude: sample.coordinate.latitude,
    longitude: sample.coordinate.longitude,
    speedKph: round(speedKph, 1),
    headingDegrees: round(sample.headingDegrees, 1),
    timestamp,
    status: speedKph < 1 ? idleDurationMs > 0 ? 'idle' : 'stopped' : 'moving',
    type: profile.vehicleType,
    routeId: route.id,
    segmentId: sample.segmentId,
    segmentLengthKm: sample.segmentLengthKm,
    segmentCenter: sample.segmentCenter,
    baselineSpeedKph: sample.baselineSpeedKph,
    speedLimitKph: sample.speedLimitKph,
    idleDurationMs,
  }
}

function calculateNextSpeed(
  profile: DriverProfile,
  currentSpeedKph: number,
  tick: number,
  config: SimulationConfig,
): number {
  if (tick >= profile.idleFromTick && tick <= profile.idleUntilTick) return 0
  if (tick === profile.pulseAtTick) {
    const change = Number(profile.id.slice(-4)) % 2 === 0 ? -24 : 18
    profile.pulseTargetKph = Math.max(0, currentSpeedKph + change)
    profile.pulseUntilTick = tick + 5
    return profile.pulseTargetKph
  }
  if (tick <= profile.pulseUntilTick && profile.pulseTargetKph !== undefined) {
    return profile.pulseTargetKph
  }

  const scenarioAdjustment = config.scenarioId === 'weekend-light' ? -6 : 0
  const simulatedSeconds = tick * config.intervalMs / 1000
  const target = Math.max(
    8,
    profile.cruiseSpeedKph + scenarioAdjustment +
      Math.sin(simulatedSeconds / 38 + profile.phase) * profile.variationKph,
  )
  const maxStep = 5 * config.speedMultiplier
  return round(currentSpeedKph + clamp(target - currentSpeedKph, -maxStep, maxStep), 1)
}

function createRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state += 0x6D2B79F5
    let value = state
    value = Math.imul(value ^ value >>> 15, value | 1)
    value ^= value + Math.imul(value ^ value >>> 7, value | 61)
    return ((value ^ value >>> 14) >>> 0) / 4_294_967_296
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function round(value: number, digits: number): number {
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}

function historyPoint(
  vehicles: readonly VehicleTelemetry[],
  traffic: SimulationSnapshot['traffic'],
  timestamp: number,
): TrafficHistoryPoint {
  const averageValue = (values: number[]) =>
    values.length ? values.reduce((total, value) => total + value, 0) / values.length : 0
  return {
    timestamp,
    averageSpeedKph: round(averageValue(vehicles.map((vehicle) => vehicle.speedKph)), 1),
    baselineSpeedKph: round(averageValue(vehicles.map((vehicle) => vehicle.baselineSpeedKph)), 1),
    vehicleCount: vehicles.length,
    congestedSegmentCount: traffic.congestedSegmentCount,
  }
}
