import type { Coordinate, VehicleTelemetry } from '../types/mobility.ts'

export type RoadRoute = {
  id: string
  name: string
  typicalSpeedKph: number
  speedLimitKph: number
  geometrySource: 'OSRM public routing demo'
  waypoints: readonly Coordinate[]
}

export type RouteSample = {
  coordinate: Coordinate
  headingDegrees: number
  segmentId: string
  segmentLengthKm: number
  segmentCenter: Coordinate
  baselineSpeedKph: number
  speedLimitKph: number
}

type LongitudeLatitude = readonly [longitude: number, latitude: number]

const routePoints = (coordinates: readonly LongitudeLatitude[]): Coordinate[] =>
  coordinates.map(([longitude, latitude]) => ({ latitude, longitude }))

export const ROAD_ROUTES: readonly RoadRoute[] = [
  {
    id: 'market-loop',
    name: 'Market Street Loop',
    typicalSpeedKph: 34,
    speedLimitKph: 40,
    geometrySource: 'OSRM public routing demo',
    waypoints: routePoints([
      [-122.421304, 37.781807], [-122.421319, 37.781879], [-122.423936, 37.781552],
      [-122.423749, 37.780618], [-122.415527, 37.78166], [-122.414956, 37.778891],
      [-122.418254, 37.778493], [-122.417925, 37.776804], [-122.416527, 37.775764],
      [-122.415686, 37.776429], [-122.416015, 37.776685], [-122.415686, 37.776429],
      [-122.415326, 37.776714], [-122.416611, 37.77765], [-122.41979, 37.777294],
      [-122.419605, 37.776367], [-122.421165, 37.776167], [-122.421725, 37.778959],
      [-122.423371, 37.778748], [-122.423185, 37.777819], [-122.421538, 37.778029],
      [-122.42248, 37.782688], [-122.420942, 37.782883], [-122.420744, 37.781949],
      [-122.421319, 37.781879],
    ]),
  },
  {
    id: 'waterfront-corridor',
    name: 'Waterfront Corridor',
    typicalSpeedKph: 46,
    speedLimitKph: 55,
    geometrySource: 'OSRM public routing demo',
    waypoints: routePoints([
      [-122.405797, 37.789087], [-122.405336, 37.789146], [-122.405057, 37.787769],
      [-122.406592, 37.787578], [-122.40641, 37.78664], [-122.405452, 37.786761],
      [-122.404855, 37.786836], [-122.405057, 37.787769], [-122.406592, 37.787578],
      [-122.406246, 37.785774], [-122.405749, 37.785685], [-122.404257, 37.784484],
      [-122.406041, 37.783086], [-122.4066, 37.783529], [-122.407048, 37.783178],
      [-122.405958, 37.782307], [-122.408207, 37.780548], [-122.407163, 37.779736],
      [-122.409923, 37.777553], [-122.409113, 37.776902], [-122.408925, 37.777052],
      [-122.409113, 37.776902], [-122.408429, 37.77634], [-122.407876, 37.776768],
      [-122.409388, 37.777976], [-122.411616, 37.776213], [-122.409543, 37.774562],
      [-122.411097, 37.773337], [-122.411654, 37.773771], [-122.410106, 37.77501],
      [-122.405446, 37.771303], [-122.406998, 37.77007], [-122.411654, 37.773771],
      [-122.398994, 37.783829], [-122.403358, 37.787324], [-122.403872, 37.789833],
      [-122.406982, 37.789436], [-122.406887, 37.788971],
    ]),
  },
  {
    id: 'central-connector',
    name: 'Central Connector',
    typicalSpeedKph: 63,
    speedLimitKph: 70,
    geometrySource: 'OSRM public routing demo',
    waypoints: routePoints([
      [-122.428228, 37.786096], [-122.427984, 37.784885], [-122.424589, 37.785279],
      [-122.424048, 37.785133], [-122.423414, 37.784649], [-122.422856, 37.784551],
      [-122.423233, 37.786414], [-122.419945, 37.786833], [-122.419664, 37.785438],
      [-122.418103, 37.785635], [-122.418292, 37.787041], [-122.416657, 37.78725],
      [-122.416092, 37.784455], [-122.412803, 37.784873], [-122.412615, 37.783943],
      [-122.409327, 37.784361], [-122.40914, 37.783429], [-122.410784, 37.78322],
      [-122.410972, 37.784152], [-122.408532, 37.784462], [-122.405044, 37.781599],
      [-122.404935, 37.781497], [-122.405129, 37.781342], [-122.404736, 37.78104],
      [-122.404552, 37.78119], [-122.405958, 37.782307], [-122.403734, 37.784074],
      [-122.402708, 37.783251], [-122.404999, 37.781556], [-122.408486, 37.784339],
      [-122.408696, 37.785394], [-122.411159, 37.785082], [-122.411536, 37.786947],
      [-122.423681, 37.785405], [-122.425048, 37.785415], [-122.428018, 37.785044],
    ]),
  },
]

export const CITY_BOUNDS = {
  west: -122.432,
  east: -122.399,
  south: 37.769,
  north: 37.792,
} as const

const EARTH_RADIUS_KM = 6371
const TRAFFIC_SEGMENT_LENGTH_KM = 1

export function distanceBetweenKm(from: Coordinate, to: Coordinate): number {
  const radians = (degrees: number) => degrees * Math.PI / 180
  const latitudeDelta = radians(to.latitude - from.latitude)
  const longitudeDelta = radians(to.longitude - from.longitude)
  const haversine =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(radians(from.latitude)) *
    Math.cos(radians(to.latitude)) *
    Math.sin(longitudeDelta / 2) ** 2
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(haversine))
}

export function bearingBetween(from: Coordinate, to: Coordinate): number {
  const radians = (degrees: number) => degrees * Math.PI / 180
  const degrees = (value: number) => value * 180 / Math.PI
  const latitude1 = radians(from.latitude)
  const latitude2 = radians(to.latitude)
  const longitudeDelta = radians(to.longitude - from.longitude)
  const y = Math.sin(longitudeDelta) * Math.cos(latitude2)
  const x = Math.cos(latitude1) * Math.sin(latitude2) -
    Math.sin(latitude1) * Math.cos(latitude2) * Math.cos(longitudeDelta)
  return (degrees(Math.atan2(y, x)) + 360) % 360
}

export function routeLengthKm(route: RoadRoute): number {
  return route.waypoints.reduce((length, waypoint, index) => {
    const next = route.waypoints[(index + 1) % route.waypoints.length]
    return length + distanceBetweenKm(waypoint, next)
  }, 0)
}

export function sampleRoute(route: RoadRoute, progressKm: number): RouteSample {
  const segmentLengths = route.waypoints.map((waypoint, index) =>
    distanceBetweenKm(waypoint, route.waypoints[(index + 1) % route.waypoints.length]),
  )
  const totalLength = segmentLengths.reduce((total, length) => total + length, 0)
  const distanceAlongRoute = ((progressKm % totalLength) + totalLength) % totalLength
  const trafficSegmentIndex = Math.floor(distanceAlongRoute / TRAFFIC_SEGMENT_LENGTH_KM)
  const trafficSegmentStart = trafficSegmentIndex * TRAFFIC_SEGMENT_LENGTH_KM
  const trafficSegmentEnd = Math.min(trafficSegmentStart + TRAFFIC_SEGMENT_LENGTH_KM, totalLength)
  const position = sampleCoordinateAtDistance(route, segmentLengths, distanceAlongRoute)
  const segmentCenter = sampleCoordinateAtDistance(
    route,
    segmentLengths,
    (trafficSegmentStart + trafficSegmentEnd) / 2,
  ).coordinate

  return {
    coordinate: position.coordinate,
    headingDegrees: position.headingDegrees,
    segmentId: `${route.id}:${trafficSegmentIndex}`,
    segmentLengthKm: trafficSegmentEnd - trafficSegmentStart,
    segmentCenter,
    baselineSpeedKph: route.typicalSpeedKph,
    speedLimitKph: route.speedLimitKph,
  }
}

function sampleCoordinateAtDistance(
  route: RoadRoute,
  segmentLengths: readonly number[],
  distanceKm: number,
): Pick<RouteSample, 'coordinate' | 'headingDegrees'> {
  let distanceRemaining = distanceKm
  for (let index = 0; index < route.waypoints.length; index += 1) {
    const from = route.waypoints[index]
    const to = route.waypoints[(index + 1) % route.waypoints.length]
    const segmentLengthKm = segmentLengths[index]
    if (distanceRemaining <= segmentLengthKm || index === route.waypoints.length - 1) {
      const progress = segmentLengthKm === 0 ? 0 : Math.min(1, distanceRemaining / segmentLengthKm)
      return {
        coordinate: {
          latitude: from.latitude + (to.latitude - from.latitude) * progress,
          longitude: from.longitude + (to.longitude - from.longitude) * progress,
        },
        headingDegrees: bearingBetween(from, to),
      }
    }
    distanceRemaining -= segmentLengthKm
  }
  throw new Error(`Unable to sample route ${route.id}`)
}

export function routeForVehicle(vehicle: VehicleTelemetry): RoadRoute | undefined {
  return ROAD_ROUTES.find((route) => route.id === vehicle.routeId)
}

export function routeCoordinates(routeId: string): Coordinate[] {
  const route = ROAD_ROUTES.find((item) => item.id === routeId)
  return route ? [...route.waypoints, route.waypoints[0]] : []
}
