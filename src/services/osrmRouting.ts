export type RoutingCoordinate = {
  latitude: number
  longitude: number
}

export type RoutingAlternative = {
  name: string
  distanceMeters: number
  durationSeconds: number
  geometry: readonly RoutingCoordinate[]
}

export type RoutingResult = {
  provider: 'OSRM public routing API'
  distanceMeters: number
  durationSeconds: number
  geometry: readonly RoutingCoordinate[]
  alternatives: readonly RoutingAlternative[]
}

export class RoutingUnavailableError extends Error {
  constructor(message = 'A genuine route could not be calculated. Check network access or configure an approved routing provider.') {
    super(message)
    this.name = 'RoutingUnavailableError'
  }
}

export async function calculateOSRMRoutes(
  waypoints: readonly RoutingCoordinate[],
  signal?: AbortSignal,
): Promise<RoutingResult> {
  if (waypoints.length < 2) throw new RangeError('A route requires at least an origin and destination.')
  if (waypoints.length > 25) throw new RangeError('A route supports at most 25 stops.')
  for (const point of waypoints) {
    if (!Number.isFinite(point.latitude) || point.latitude < -90 || point.latitude > 90 ||
        !Number.isFinite(point.longitude) || point.longitude < -180 || point.longitude > 180) {
      throw new RangeError('Every route stop must contain a valid latitude and longitude.')
    }
  }

  const coordinates = waypoints
    .map((point) => `${point.longitude.toFixed(7)},${point.latitude.toFixed(7)}`)
    .join(';')
  const url = `https://router.project-osrm.org/route/v1/driving/${coordinates}?alternatives=true&overview=full&geometries=geojson&steps=false`

  let response: Response
  try {
    response = await fetch(url, { signal, headers: { Accept: 'application/json' } })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new RoutingUnavailableError()
  }
  if (!response.ok) throw new RoutingUnavailableError(`The routing provider returned HTTP ${response.status}.`)

  const body: unknown = await response.json()
  if (!isRecord(body) || body.code !== 'Ok' || !Array.isArray(body.routes) || body.routes.length === 0) {
    throw new RoutingUnavailableError('The routing provider returned no usable route.')
  }

  const routes = body.routes.flatMap((route) => parseRoute(route))
  if (routes.length === 0) throw new RoutingUnavailableError('The routing provider returned no valid geometry.')

  const [primary, ...alternatives] = routes
  return {
    provider: 'OSRM public routing API',
    distanceMeters: primary.distanceMeters,
    durationSeconds: primary.durationSeconds,
    geometry: primary.geometry,
    alternatives: alternatives.map((route, index) => ({
      name: `Alternative ${index + 1}`,
      distanceMeters: route.distanceMeters,
      durationSeconds: route.durationSeconds,
      geometry: route.geometry,
    })),
  }
}

function parseRoute(value: unknown): RoutingAlternative[] {
  if (!isRecord(value) ||
      typeof value.distance !== 'number' ||
      typeof value.duration !== 'number' ||
      !isRecord(value.geometry)) return []
  const geometry = value.geometry
  if (geometry.type !== 'LineString' || !Array.isArray(geometry.coordinates)) return []

  const points: RoutingCoordinate[] = []
  for (const coordinate of geometry.coordinates) {
    if (!Array.isArray(coordinate) || coordinate.length < 2) return []
    const longitude = coordinate[0]
    const latitude = coordinate[1]
    if (typeof longitude !== 'number' || typeof latitude !== 'number') return []
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
        !Number.isFinite(latitude) || latitude < -90 || latitude > 90) return []
    points.push({ latitude, longitude })
  }
  if (points.length < 2) return []
  return [{
    name: 'Primary route',
    distanceMeters: value.distance,
    durationSeconds: value.duration,
    geometry: points,
  }]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
