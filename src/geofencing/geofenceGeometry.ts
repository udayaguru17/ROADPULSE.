import type { Coordinate, GeofenceGeometry } from '../types/mobility'

export type GeoJSONGeometry = {
  type: 'Point' | 'Polygon' | 'LineString' | 'MultiLineString'
  coordinates: unknown
}

export type GeofenceFeature = {
  type: 'Feature'
  properties: Record<string, string | number | boolean | null>
  geometry: {
    type: 'Polygon'
    coordinates: number[][][]
  }
}

export function parseGeofenceGeometry(shape: unknown, radiusMeters: number | null): GeofenceGeometry {
  if (!isRecord(shape) || !Array.isArray(shape.coordinates)) {
    throw new Error('This geofence has unsupported or invalid GeoJSON geometry.')
  }
  if (shape.type === 'Point') {
    const center = coordinateFromPair(shape.coordinates)
    if (radiusMeters === null || !Number.isFinite(radiusMeters) || radiusMeters <= 0) {
      throw new Error('This circular geofence is missing a valid radius.')
    }
    return { type: 'circle', center, radiusMeters }
  }
  if (shape.type === 'Polygon') {
    const rings = shape.coordinates
    if (rings.length !== 1 || !Array.isArray(rings[0])) {
      throw new Error('This polygon contains unsupported interior rings.')
    }
    const ring = rings[0].map(coordinateFromPair)
    if (ring.length > 1 && sameCoordinate(ring[0], ring[ring.length - 1])) ring.pop()
    if (ring.length < 3) throw new Error('This polygon has fewer than three unique vertices.')
    return { type: 'polygon', coordinates: ring }
  }
  throw new Error('Only circular and single-ring polygon geofences are supported.')
}

export function geometryToGeoJSON(geometry: GeofenceGeometry): GeoJSONGeometry {
  if (geometry.type === 'circle') {
    return {
      type: 'Point',
      coordinates: [geometry.center.longitude, geometry.center.latitude],
    }
  }
  const ring = geometry.coordinates.map((point) => [point.longitude, point.latitude])
  const first = ring[0]
  const last = ring[ring.length - 1]
  if (first && last && (first[0] !== last[0] || first[1] !== last[1])) {
    ring.push([first[0], first[1]])
  }
  return { type: 'Polygon', coordinates: [ring] }
}

export function geofenceToFeature(
  id: string,
  geometry: GeofenceGeometry,
  properties: Record<string, string | number | boolean | null>,
): GeofenceFeature {
  const ring = geometry.type === 'circle'
    ? circleRing(geometry.center, geometry.radiusMeters)
    : geometry.coordinates.map((point) => [point.longitude, point.latitude])
  if (ring.length > 0) {
    const first = ring[0]
    const last = ring[ring.length - 1]
    if (first && last && (first[0] !== last[0] || first[1] !== last[1])) {
      ring.push([first[0], first[1]])
    }
  }
  return {
    type: 'Feature',
    properties: { ...properties, id },
    geometry: { type: 'Polygon', coordinates: [ring] },
  }
}

export function validateGeofenceGeometry(geometry: GeofenceGeometry): void {
  if (geometry.type === 'circle') {
    if (!isValidCoordinate(geometry.center) ||
        !Number.isFinite(geometry.radiusMeters) ||
        geometry.radiusMeters < 1 ||
        geometry.radiusMeters > 100_000) {
      throw new RangeError('Circle boundaries require valid coordinates and a radius from 1 to 100,000 meters.')
    }
    return
  }
  if (geometry.coordinates.length < 3 || geometry.coordinates.length > 500) {
    throw new RangeError('Polygon boundaries require 3 to 500 vertices.')
  }
  if (geometry.coordinates.some((point) => !isValidCoordinate(point))) {
    throw new RangeError('Every polygon vertex must have valid latitude and longitude coordinates.')
  }
}

function circleRing(center: Coordinate, radiusMeters: number): number[][] {
  const radius = 6_371_000
  const angularDistance = radiusMeters / radius
  const latitude = degreesToRadians(center.latitude)
  const longitude = degreesToRadians(center.longitude)
  const points: number[][] = []
  for (let index = 0; index < 64; index += 1) {
    const bearing = 2 * Math.PI * index / 64
    const pointLatitude = Math.asin(
      Math.sin(latitude) * Math.cos(angularDistance) +
      Math.cos(latitude) * Math.sin(angularDistance) * Math.cos(bearing),
    )
    const pointLongitude = longitude + Math.atan2(
      Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(latitude),
      Math.cos(angularDistance) - Math.sin(latitude) * Math.sin(pointLatitude),
    )
    points.push([
      ((radiansToDegrees(pointLongitude) + 540) % 360) - 180,
      radiansToDegrees(pointLatitude),
    ])
  }
  const first = points[0]
  if (first) points.push([first[0], first[1]])
  return points
}

function coordinateFromPair(value: unknown): Coordinate {
  if (!Array.isArray(value) || value.length < 2 ||
      typeof value[0] !== 'number' || typeof value[1] !== 'number') {
    throw new Error('This geofence contains an invalid coordinate pair.')
  }
  const coordinate = { latitude: value[1], longitude: value[0] }
  if (!isValidCoordinate(coordinate)) {
    throw new Error('This geofence has coordinates outside valid latitude or longitude bounds.')
  }
  return coordinate
}

function isValidCoordinate(point: Coordinate): boolean {
  return Number.isFinite(point.latitude) && point.latitude >= -90 && point.latitude <= 90 &&
    Number.isFinite(point.longitude) && point.longitude >= -180 && point.longitude <= 180
}

function sameCoordinate(left: Coordinate, right: Coordinate): boolean {
  return left.latitude === right.latitude && left.longitude === right.longitude
}

function degreesToRadians(value: number): number {
  return value * Math.PI / 180
}

function radiansToDegrees(value: number): number {
  return value * 180 / Math.PI
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
