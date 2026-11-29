import { isValidTelemetry } from './telemetry.ts'
import type {
  Coordinate,
  GeofenceEvent,
  GeofenceEventType,
  GeofenceGeometry,
  GeofenceZone,
  GeofenceZoneDraft,
  VehicleTelemetry,
  ZoneCategory,
  ZoneSeverity,
} from '../types/mobility.ts'

export type GeofencingConfig = {
  cooldownMs: number
  dwellThresholdMs: number
  maxHistory: number
}

export const DEFAULT_GEOFENCING_CONFIG: GeofencingConfig = {
  cooldownMs: 60_000,
  dwellThresholdMs: 120_000,
  maxHistory: 500,
}

type VehicleZoneState = {
  inside: boolean
  lastProcessedAt: number
  enteredAt?: number
  lastDwellAlertAt?: number
  speedViolationActive: boolean
  lastSpeedAlertAt?: number
}

const VALID_CATEGORIES = new Set<ZoneCategory>([
  'dangerous-road',
  'restricted-area',
  'school-zone',
  'emergency-zone',
  'depot',
  'customer-location',
  'hazard-zone',
  'speed-restricted',
  'custom',
  'custom-operational-boundary',
])
const VALID_SEVERITIES = new Set<ZoneSeverity>(['low', 'medium', 'high', 'critical'])
const EARTH_RADIUS_METERS = 6_371_000

export class GeofencingEngine {
  private readonly config: GeofencingConfig
  private readonly zones = new Map<string, GeofenceZone>()
  private readonly vehicleStates = new Map<string, VehicleZoneState>()
  private readonly events: GeofenceEvent[] = []
  private eventSequence = 0
  private zoneSequence = 0

  constructor(
    zones: readonly GeofenceZone[] = [],
    config: Partial<GeofencingConfig> = {},
  ) {
    this.config = { ...DEFAULT_GEOFENCING_CONFIG, ...config }
    validateConfig(this.config)
    for (const zone of zones) {
      validateZone(zone)
      if (this.zones.has(zone.id)) throw new Error(`Duplicate geofence zone ID: ${zone.id}`)
      this.zones.set(zone.id, cloneZone(zone))
    }
  }

  getZones(): GeofenceZone[] {
    return [...this.zones.values()].map(cloneZone)
  }

  getEvents(): GeofenceEvent[] {
    return this.events.map((event) => ({ ...event, location: { ...event.location } }))
  }

  createZone(draft: GeofenceZoneDraft): GeofenceZone {
    const id = draft.id?.trim() || this.nextZoneId()
    if (this.zones.has(id)) throw new Error(`A geofence zone with ID "${id}" already exists.`)
    const zone: GeofenceZone = { ...draft, id, geometry: cloneGeometry(draft.geometry) }
    validateZone(zone)
    this.zones.set(id, zone)
    return cloneZone(zone)
  }

  updateZone(zoneId: string, updates: Partial<Omit<GeofenceZone, 'id'>>): GeofenceZone {
    const current = this.zones.get(zoneId)
    if (!current) throw new Error(`Geofence zone "${zoneId}" does not exist.`)
    const zone: GeofenceZone = {
      ...current,
      ...updates,
      id: zoneId,
      geometry: cloneGeometry(updates.geometry ?? current.geometry),
    }
    validateZone(zone)
    this.zones.set(zoneId, zone)
    if (
      (updates.enabled !== undefined && updates.enabled !== current.enabled) ||
      (updates.geometry !== undefined && !sameGeometry(updates.geometry, current.geometry))
    ) {
      this.clearVehicleStates(zoneId)
    }
    return cloneZone(zone)
  }

  setZoneEnabled(zoneId: string, enabled: boolean): GeofenceZone {
    return this.updateZone(zoneId, { enabled })
  }

  deleteZone(zoneId: string): boolean {
    const removed = this.zones.delete(zoneId)
    if (removed) this.clearVehicleStates(zoneId)
    return removed
  }

  processTelemetry(vehicles: readonly VehicleTelemetry[]): GeofenceEvent[] {
    const generated: GeofenceEvent[] = []
    for (const zone of this.zones.values()) {
      if (!zone.enabled) continue
      for (const vehicle of vehicles) {
        if (!isValidTelemetry(vehicle)) continue
        const key = stateKey(zone.id, vehicle.id)
        const previous = this.vehicleStates.get(key)
        if (previous && vehicle.timestamp <= previous.lastProcessedAt) continue

        const isInside = isPointInsideZone(vehicle, zone.geometry)
        const state: VehicleZoneState = previous ?? {
          inside: isInside,
          lastProcessedAt: -1,
          speedViolationActive: false,
        }

        if (isInside && !state.inside) {
          const type = zone.category === 'restricted-area' ? 'restricted-entry' : 'entered'
          generated.push(this.createEvent(vehicle, zone, type, `${vehicle.id} entered ${zone.name}.`))
          state.enteredAt = vehicle.timestamp
          state.lastDwellAlertAt = undefined
          state.speedViolationActive = false
          state.lastSpeedAlertAt = undefined
        } else if (!isInside && state.inside) {
          generated.push(this.createEvent(vehicle, zone, 'exited', `${vehicle.id} exited ${zone.name}.`))
          state.enteredAt = undefined
          state.lastDwellAlertAt = undefined
          state.speedViolationActive = false
          state.lastSpeedAlertAt = undefined
        }

        state.inside = isInside
        state.lastProcessedAt = vehicle.timestamp
        if (isInside) {
          const dwellThreshold = zone.dwellThresholdMs ?? this.config.dwellThresholdMs
          if (
            state.enteredAt !== undefined &&
            vehicle.timestamp - state.enteredAt >= dwellThreshold &&
            (state.lastDwellAlertAt === undefined ||
              vehicle.timestamp - state.lastDwellAlertAt >= this.config.cooldownMs)
          ) {
            generated.push(this.createEvent(
              vehicle,
              zone,
              'dwell',
              `${vehicle.id} has remained inside ${zone.name} for ${Math.round((vehicle.timestamp - state.enteredAt) / 1000)} seconds.`,
            ))
            state.lastDwellAlertAt = vehicle.timestamp
          }

          if (zone.speedLimitKph !== undefined && vehicle.speedKph > zone.speedLimitKph) {
            if (
              !state.speedViolationActive ||
              state.lastSpeedAlertAt === undefined ||
              vehicle.timestamp - state.lastSpeedAlertAt >= this.config.cooldownMs
            ) {
              generated.push(this.createEvent(
                vehicle,
                zone,
                'speed-limit-violation',
                `${vehicle.id} is travelling at ${vehicle.speedKph.toFixed(1)} km/h in ${zone.name}, above its ${zone.speedLimitKph} km/h zone limit.`,
                vehicle.speedKph,
                zone.speedLimitKph,
              ))
              state.lastSpeedAlertAt = vehicle.timestamp
            }
            state.speedViolationActive = true
          } else {
            state.speedViolationActive = false
            state.lastSpeedAlertAt = undefined
          }
        }
        this.vehicleStates.set(key, state)
      }
    }
    this.events.push(...generated)
    if (this.events.length > this.config.maxHistory) {
      this.events.splice(0, this.events.length - this.config.maxHistory)
    }
    return generated.map((event) => ({ ...event, location: { ...event.location } }))
  }

  resetTracking(clearHistory = true): void {
    this.vehicleStates.clear()
    if (clearHistory) this.events.length = 0
  }

  private createEvent(
    vehicle: VehicleTelemetry,
    zone: GeofenceZone,
    type: GeofenceEventType,
    explanation: string,
    speedKph?: number,
    speedLimitKph?: number,
  ): GeofenceEvent {
    this.eventSequence += 1
    const event: GeofenceEvent = {
      id: `geofence-event-${this.eventSequence}`,
      vehicleId: vehicle.id,
      zoneId: zone.id,
      zoneName: zone.name,
      type,
      timestamp: vehicle.timestamp,
      location: { latitude: vehicle.latitude, longitude: vehicle.longitude },
      speedKph,
      speedLimitKph,
      severity: zone.severity,
      explanation,
    }
    return event
  }

  private nextZoneId(): string {
    let id: string
    do {
      this.zoneSequence += 1
      id = `zone-${String(this.zoneSequence).padStart(3, '0')}`
    } while (this.zones.has(id))
    return id
  }

  private clearVehicleStates(zoneId: string): void {
    for (const key of this.vehicleStates.keys()) {
      if (key.startsWith(`${zoneId}\u0000`)) this.vehicleStates.delete(key)
    }
  }
}

export function isPointInsideZone(point: Coordinate, geometry: GeofenceGeometry): boolean {
  if (!isValidCoordinate(point)) return false
  if (geometry.type === 'circle') {
    return isValidCoordinate(geometry.center) &&
      Number.isFinite(geometry.radiusMeters) &&
      geometry.radiusMeters > 0 &&
      distanceBetweenMeters(point, geometry.center) <= geometry.radiusMeters
  }
  return isPointInsidePolygon(point, geometry.coordinates)
}

export function distanceBetweenMeters(from: Coordinate, to: Coordinate): number {
  const radians = (degrees: number) => degrees * Math.PI / 180
  const latitude1 = radians(from.latitude)
  const latitude2 = radians(to.latitude)
  const latitudeDelta = latitude2 - latitude1
  const longitudeDelta = radians(to.longitude - from.longitude)
  const haversine =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(latitude1) * Math.cos(latitude2) * Math.sin(longitudeDelta / 2) ** 2
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(Math.min(1, haversine)))
}

export function isPointInsidePolygon(point: Coordinate, coordinates: readonly Coordinate[]): boolean {
  if (!isValidCoordinate(point) || coordinates.length < 3 || coordinates.some((item) => !isValidCoordinate(item))) {
    return false
  }
  const ring = coordinates.length > 3 && sameCoordinate(coordinates[0], coordinates[coordinates.length - 1])
    ? coordinates.slice(0, -1)
    : coordinates
  let inside = false
  for (let index = 0, previousIndex = ring.length - 1; index < ring.length; previousIndex = index, index += 1) {
    const current = ring[index]
    const previous = ring[previousIndex]
    const currentLongitude = unwrapLongitude(current.longitude, point.longitude)
    const previousLongitude = unwrapLongitude(previous.longitude, point.longitude)
    if (isPointOnSegment(point.longitude, point.latitude, previousLongitude, previous.latitude, currentLongitude, current.latitude)) {
      return true
    }
    const intersects = (current.latitude > point.latitude) !== (previous.latitude > point.latitude) &&
      point.longitude <
        ((previousLongitude - currentLongitude) * (point.latitude - current.latitude)) /
          (previous.latitude - current.latitude) + currentLongitude
    if (intersects) inside = !inside
  }
  return inside
}

function validateConfig(config: GeofencingConfig): void {
  if (
    !Number.isFinite(config.cooldownMs) || config.cooldownMs < 0 ||
    !Number.isFinite(config.dwellThresholdMs) || config.dwellThresholdMs <= 0 ||
    !Number.isInteger(config.maxHistory) || config.maxHistory < 1
  ) {
    throw new RangeError('Geofencing configuration contains an invalid cooldown, dwell period, or history limit.')
  }
}

function validateZone(zone: GeofenceZone): void {
  if (!zone.id.trim() || !zone.name.trim() || zone.name.length > 100) {
    throw new RangeError('Geofence zones require a non-empty ID and a name of at most 100 characters.')
  }
  if (!VALID_CATEGORIES.has(zone.category) || !VALID_SEVERITIES.has(zone.severity)) {
    throw new RangeError('Geofence category or severity is invalid.')
  }
  if (typeof zone.enabled !== 'boolean') throw new RangeError('Geofence enabled state must be boolean.')
  if (
    zone.speedLimitKph !== undefined &&
    (!Number.isFinite(zone.speedLimitKph) || zone.speedLimitKph < 0 || zone.speedLimitKph > 300)
  ) {
    throw new RangeError('Geofence speed limit must be between 0 and 300 km/h.')
  }
  if (
    zone.dwellThresholdMs !== undefined &&
    (!Number.isFinite(zone.dwellThresholdMs) || zone.dwellThresholdMs <= 0)
  ) {
    throw new RangeError('Geofence dwell threshold must be a positive number of milliseconds.')
  }
  if (zone.geometry.type === 'circle') {
    if (!isValidCoordinate(zone.geometry.center) || !Number.isFinite(zone.geometry.radiusMeters) ||
      zone.geometry.radiusMeters <= 0 || zone.geometry.radiusMeters > 100_000) {
      throw new RangeError('Circular geofences require a valid center and radius between 0 and 100000 meters.')
    }
    return
  }
  if (zone.geometry.coordinates.length < 3 || zone.geometry.coordinates.some((point) => !isValidCoordinate(point))) {
    throw new RangeError('Polygon geofences require at least three valid boundary coordinates.')
  }
  const points = zone.geometry.coordinates
  const area = points.reduce((sum, point, index) => {
    const next = points[(index + 1) % points.length]
    return sum + point.longitude * next.latitude - next.longitude * point.latitude
  }, 0)
  if (Math.abs(area) < 1e-12) throw new RangeError('Polygon geofence boundary must enclose a non-zero area.')
}

function isValidCoordinate(point: Coordinate): boolean {
  return Boolean(point && typeof point === 'object') &&
    Number.isFinite(point.latitude) && Math.abs(point.latitude) <= 90 &&
    Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180
}

function isPointOnSegment(
  pointX: number,
  pointY: number,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
): boolean {
  const cross = (pointY - startY) * (endX - startX) - (pointX - startX) * (endY - startY)
  if (Math.abs(cross) > 1e-10) return false
  return pointX >= Math.min(startX, endX) - 1e-10 &&
    pointX <= Math.max(startX, endX) + 1e-10 &&
    pointY >= Math.min(startY, endY) - 1e-10 &&
    pointY <= Math.max(startY, endY) + 1e-10
}

function unwrapLongitude(longitude: number, reference: number): number {
  let unwrapped = longitude
  while (unwrapped - reference > 180) unwrapped -= 360
  while (unwrapped - reference < -180) unwrapped += 360
  return unwrapped
}

function sameCoordinate(left: Coordinate, right: Coordinate): boolean {
  return left.latitude === right.latitude && left.longitude === right.longitude
}

function sameGeometry(left: GeofenceGeometry, right: GeofenceGeometry): boolean {
  if (left.type !== right.type) return false
  if (left.type === 'circle' && right.type === 'circle') {
    return left.radiusMeters === right.radiusMeters && sameCoordinate(left.center, right.center)
  }
  if (left.type === 'polygon' && right.type === 'polygon') {
    return left.coordinates.length === right.coordinates.length &&
      left.coordinates.every((point, index) => sameCoordinate(point, right.coordinates[index]))
  }
  return false
}

function cloneGeometry(geometry: GeofenceGeometry): GeofenceGeometry {
  return geometry.type === 'circle'
    ? { ...geometry, center: { ...geometry.center } }
    : { ...geometry, coordinates: geometry.coordinates.map((point) => ({ ...point })) }
}

function cloneZone(zone: GeofenceZone): GeofenceZone {
  return { ...zone, geometry: cloneGeometry(zone.geometry) }
}

function stateKey(zoneId: string, vehicleId: string): string {
  return `${zoneId}\u0000${vehicleId}`
}
