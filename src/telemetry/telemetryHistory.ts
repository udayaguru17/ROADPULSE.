import type {
  NormalizedTelemetryObservation,
  SimulationProvenance,
  TelemetryQualityFlag,
  TelemetrySourceType,
} from '../types/telemetry.ts'

export const DEFAULT_HISTORICAL_PAGE_SIZE = 100
export const MAX_HISTORICAL_PAGE_SIZE = 500
export const DEFAULT_HISTORICAL_DELAY_THRESHOLD_MS = 5 * 60_000
const MAXIMUM_FUTURE_SKEW_MS = 30_000

const VALID_QUALITY_FLAGS = new Set<TelemetryQualityFlag>([
  'heading-unavailable',
  'gps-accuracy-unavailable',
  'route-enrichment-unavailable',
  'delayed',
  'out-of-order',
  'invalid-enrichment',
  'engine-enrichment-unavailable',
  'imported',
])
const VALID_SOURCE_TYPES = new Set<TelemetrySourceType>(['simulation', 'gps', 'telematics'])

export type HistoricalTelemetryVehicle = {
  id: string
  organizationId: string
  externalId: string
}

export type HistoricalTelemetryStoreQuery = {
  organizationId: string
  from: string
  to: string
  vehicleDatabaseIds?: readonly string[]
  offset: number
  limit: number
}

export type HistoricalTelemetryStore = {
  findVehiclesByExternalIds(
    organizationId: string,
    externalIds: readonly string[],
  ): Promise<readonly HistoricalTelemetryVehicle[]>
  findVehiclesByDatabaseIds(
    organizationId: string,
    databaseIds: readonly string[],
  ): Promise<readonly HistoricalTelemetryVehicle[]>
  fetchObservations(query: HistoricalTelemetryStoreQuery): Promise<{
    records: readonly unknown[]
    totalCount: number
  }>
}

export type HistoricalTelemetryQuery = {
  organizationId: string
  fromTimestampMs: number
  toTimestampMs: number
  vehicleIds?: readonly string[]
  page?: number
  pageSize?: number
  delayThresholdMs?: number
}

export type HistoricalTelemetryIssue = {
  recordId?: number
  code: 'VEHICLE_NOT_FOUND' | 'INVALID_RECORD' | 'DELAYED_OBSERVATION'
  severity: 'warning' | 'error'
  message: string
}

export type HistoricalTelemetryItem = {
  databaseId: number
  observation: NormalizedTelemetryObservation
  delayed: boolean
  delayMs: number
}

export type HistoricalTelemetryPage = {
  organizationId: string
  query: {
    fromTimestampMs: number
    toTimestampMs: number
    vehicleIds?: readonly string[]
  }
  page: number
  pageSize: number
  totalCount: number
  hasNextPage: boolean
  retrievedCount: number
  validCount: number
  invalidCount: number
  delayedCount: number
  items: readonly HistoricalTelemetryItem[]
  issues: readonly HistoricalTelemetryIssue[]
}

export type ParsedStoredTelemetryObservation = {
  databaseId: number
  organizationId: string
  vehicleDatabaseId: string
  fleetId?: string
  sourceId: string
  providerName: string
  sourceType: TelemetrySourceType
  providerEventId: string
  eventTimestampMs: number
  ingestionTimestampMs: number
  latitude: number
  longitude: number
  speedKph: number
  headingDegrees?: number
  gpsAccuracyMeters?: number
  qualityFlags: readonly TelemetryQualityFlag[]
  simulation?: SimulationProvenance
}

export class HistoricalTelemetryRepository {
  private readonly store: HistoricalTelemetryStore

  constructor(store: HistoricalTelemetryStore) {
    this.store = store
  }

  async retrieve(query: HistoricalTelemetryQuery): Promise<HistoricalTelemetryPage> {
    const normalized = validateQuery(query)
    const issues: HistoricalTelemetryIssue[] = []
    let vehicleDatabaseIds: readonly string[] | undefined
    const vehicleByDatabaseId = new Map<string, HistoricalTelemetryVehicle>()

    if (normalized.vehicleIds !== undefined) {
      if (normalized.vehicleIds.length === 0) {
        return emptyPage(normalized, issues)
      }

      const vehicles = await this.store.findVehiclesByExternalIds(
        normalized.organizationId,
        normalized.vehicleIds,
      )
      for (const vehicle of vehicles) {
        if (
          vehicle.organizationId === normalized.organizationId &&
          normalized.vehicleIds.includes(vehicle.externalId)
        ) {
          vehicleByDatabaseId.set(vehicle.id, vehicle)
        }
      }

      const knownExternalIds = new Set(
        [...vehicleByDatabaseId.values()].map((vehicle) => vehicle.externalId),
      )
      for (const externalId of normalized.vehicleIds) {
        if (!knownExternalIds.has(externalId)) {
          issues.push({
            code: 'VEHICLE_NOT_FOUND',
            severity: 'warning',
            message: `Vehicle "${externalId}" is not registered and visible in this organization.`,
          })
        }
      }
      vehicleDatabaseIds = [...vehicleByDatabaseId.keys()]
      if (vehicleDatabaseIds.length === 0) return emptyPage(normalized, issues)
    }

    const result = await this.store.fetchObservations({
      organizationId: normalized.organizationId,
      from: new Date(normalized.fromTimestampMs).toISOString(),
      to: new Date(normalized.toTimestampMs).toISOString(),
      vehicleDatabaseIds,
      offset: (normalized.page - 1) * normalized.pageSize,
      limit: normalized.pageSize,
    })
    if (!Number.isSafeInteger(result.totalCount) || result.totalCount < 0) {
      throw new Error('Historical telemetry storage returned an invalid total count.')
    }

    const rows = result.records.map((record) => ({ record, id: readDatabaseId(record) }))
    const missingVehicleIds = [...new Set(rows
      .map(({ record }) => readStringField(record, 'vehicle_id'))
      .filter((id): id is string => id !== undefined && !vehicleByDatabaseId.has(id)))]
    if (missingVehicleIds.length > 0) {
      const vehicles = await this.store.findVehiclesByDatabaseIds(
        normalized.organizationId,
        missingVehicleIds,
      )
      for (const vehicle of vehicles) {
        if (
          vehicle.organizationId === normalized.organizationId &&
          missingVehicleIds.includes(vehicle.id)
        ) {
          vehicleByDatabaseId.set(vehicle.id, vehicle)
        }
      }
    }

    const items: HistoricalTelemetryItem[] = []
    for (const { record, id } of rows) {
      const vehicleId = readStringField(record, 'vehicle_id')
      const vehicle = vehicleId ? vehicleByDatabaseId.get(vehicleId) : undefined
      const parsed = parseStoredTelemetryObservation(record, vehicle)
      if (!parsed.value) {
        issues.push({
          recordId: id,
          code: 'INVALID_RECORD',
          severity: 'error',
          message: parsed.error,
        })
        continue
      }
      if (parsed.value.organizationId !== normalized.organizationId) {
        issues.push({
          recordId: parsed.value.databaseId,
          code: 'INVALID_RECORD',
          severity: 'error',
          message: 'Stored telemetry organization does not match the requested organization.',
        })
        continue
      }

      const { value } = parsed
      const delayMs = value.ingestionTimestampMs - value.eventTimestampMs
      const delayed = value.qualityFlags.includes('delayed') ||
        value.qualityFlags.includes('out-of-order') ||
        (value.sourceType !== 'simulation' && delayMs > normalized.delayThresholdMs)
      const observation: NormalizedTelemetryObservation = {
        tenantId: value.organizationId,
        ...(value.fleetId ? { fleetId: value.fleetId } : {}),
        vehicleId: vehicle?.externalId ?? '',
        eventTimestampMs: value.eventTimestampMs,
        latitude: value.latitude,
        longitude: value.longitude,
        speedKph: value.speedKph,
        ...(value.headingDegrees === undefined ? {} : { headingDegrees: value.headingDegrees }),
        provenance: {
          sourceId: value.sourceId,
          providerName: value.providerName,
          sourceType: value.sourceType,
          providerEventId: value.providerEventId,
          ingestionTimestampMs: value.ingestionTimestampMs,
          ...(value.gpsAccuracyMeters === undefined ? {} : { gpsAccuracyMeters: value.gpsAccuracyMeters }),
          qualityFlags: value.qualityFlags,
          ...(value.simulation ? { simulation: value.simulation } : {}),
        },
      }
      items.push({
        databaseId: value.databaseId,
        observation,
        delayed,
        delayMs,
      })
      if (delayed) {
        issues.push({
          recordId: value.databaseId,
          code: 'DELAYED_OBSERVATION',
          severity: 'warning',
          message: 'Observation was delayed or out of order; it is retained for historical analysis only.',
        })
      }
    }

    return {
      organizationId: normalized.organizationId,
      query: {
        fromTimestampMs: normalized.fromTimestampMs,
        toTimestampMs: normalized.toTimestampMs,
        vehicleIds: normalized.vehicleIds,
      },
      page: normalized.page,
      pageSize: normalized.pageSize,
      totalCount: result.totalCount,
      hasNextPage: normalized.page * normalized.pageSize < result.totalCount,
      retrievedCount: result.records.length,
      validCount: items.length,
      invalidCount: issues.filter((issue) => issue.code === 'INVALID_RECORD').length,
      delayedCount: items.filter((item) => item.delayed).length,
      items,
      issues,
    }
  }
}

export type HistoricalReplayOptions = {
  fromTimestampMs?: number
  toTimestampMs?: number
  vehicleIds?: readonly string[]
}

export type HistoricalReplayFrame = {
  sequence: number
  total: number
  databaseId: number
  delayed: boolean
  observation: NormalizedTelemetryObservation
}

export class HistoricalTelemetryReplay {
  private readonly items: readonly HistoricalTelemetryItem[]
  private cursor = 0

  constructor(items: readonly HistoricalTelemetryItem[], options: HistoricalReplayOptions = {}) {
    const from = options.fromTimestampMs ?? 0
    const to = options.toTimestampMs ?? Number.MAX_SAFE_INTEGER
    if (!Number.isFinite(from) || from < 0 || !Number.isFinite(to) || to < from) {
      throw new RangeError('Historical replay requires a valid non-negative time range.')
    }
    if (options.vehicleIds?.some((vehicleId) => !vehicleId.trim())) {
      throw new RangeError('Historical replay vehicle IDs must not be empty.')
    }
    const vehicleIds = options.vehicleIds === undefined ? undefined : new Set(options.vehicleIds)
    this.items = items
      .filter(({ observation }) =>
        observation.eventTimestampMs >= from &&
        observation.eventTimestampMs <= to &&
        (vehicleIds === undefined || vehicleIds.has(observation.vehicleId)),
      )
      .map(cloneHistoricalItem)
      .sort((left, right) =>
        left.observation.eventTimestampMs - right.observation.eventTimestampMs ||
        left.observation.vehicleId.localeCompare(right.observation.vehicleId) ||
        left.databaseId - right.databaseId,
      )
  }

  get total(): number {
    return this.items.length
  }

  get position(): number {
    return this.cursor
  }

  next(): HistoricalReplayFrame | undefined {
    const item = this.items[this.cursor]
    if (!item) return undefined
    const sequence = ++this.cursor
    return {
      sequence,
      total: this.items.length,
      databaseId: item.databaseId,
      delayed: item.delayed,
      observation: cloneObservation(item.observation),
    }
  }

  seek(timestampMs: number): number {
    if (!Number.isFinite(timestampMs) || timestampMs < 0) {
      throw new RangeError('Historical replay seek time must be finite and non-negative.')
    }
    let index = 0
    while (
      index < this.items.length &&
      this.items[index].observation.eventTimestampMs < timestampMs
    ) {
      index += 1
    }
    this.cursor = index
    return this.cursor
  }

  reset(): void {
    this.cursor = 0
  }
}

function validateQuery(query: HistoricalTelemetryQuery) {
  const organizationId = query.organizationId.trim()
  if (!organizationId) throw new RangeError('Historical telemetry requires an organization ID.')
  if (
    !Number.isFinite(query.fromTimestampMs) ||
    query.fromTimestampMs < 0 ||
    !Number.isFinite(query.toTimestampMs) ||
    query.toTimestampMs < query.fromTimestampMs ||
    !Number.isFinite(new Date(query.fromTimestampMs).getTime()) ||
    !Number.isFinite(new Date(query.toTimestampMs).getTime())
  ) {
    throw new RangeError('Historical telemetry requires a valid non-negative date range.')
  }
  const page = query.page ?? 1
  const pageSize = query.pageSize ?? DEFAULT_HISTORICAL_PAGE_SIZE
  const delayThresholdMs = query.delayThresholdMs ?? DEFAULT_HISTORICAL_DELAY_THRESHOLD_MS
  if (!Number.isSafeInteger(page) || page < 1) {
    throw new RangeError('Historical telemetry page must be a positive integer.')
  }
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > MAX_HISTORICAL_PAGE_SIZE) {
    throw new RangeError(`Historical telemetry page size must be between 1 and ${MAX_HISTORICAL_PAGE_SIZE}.`)
  }
  if (
    !Number.isSafeInteger((page - 1) * pageSize) ||
    !Number.isSafeInteger(page * pageSize)
  ) {
    throw new RangeError('Historical telemetry page offset exceeds the supported range.')
  }
  if (!Number.isFinite(delayThresholdMs) || delayThresholdMs < 0) {
    throw new RangeError('Historical telemetry delay threshold must be finite and non-negative.')
  }
  const vehicleIds = query.vehicleIds?.map((vehicleId) => vehicleId.trim())
  if (vehicleIds?.some((vehicleId) => !vehicleId)) {
    throw new RangeError('Historical telemetry vehicle IDs must not be empty.')
  }
  return {
    organizationId,
    fromTimestampMs: query.fromTimestampMs,
    toTimestampMs: query.toTimestampMs,
    vehicleIds: vehicleIds === undefined ? undefined : [...new Set(vehicleIds)],
    page,
    pageSize,
    delayThresholdMs,
  }
}

function emptyPage(
  query: ReturnType<typeof validateQuery>,
  issues: readonly HistoricalTelemetryIssue[],
): HistoricalTelemetryPage {
  return {
    organizationId: query.organizationId,
    query: {
      fromTimestampMs: query.fromTimestampMs,
      toTimestampMs: query.toTimestampMs,
      vehicleIds: query.vehicleIds,
    },
    page: query.page,
    pageSize: query.pageSize,
    totalCount: 0,
    hasNextPage: false,
    retrievedCount: 0,
    validCount: 0,
    invalidCount: 0,
    delayedCount: 0,
    items: [],
    issues,
  }
}

export function parseStoredTelemetryObservation(
  record: unknown,
  vehicle: HistoricalTelemetryVehicle | undefined,
): { value: ParsedStoredTelemetryObservation; error?: never } | { value?: never; error: string } {
  if (!isRecord(record)) return { error: 'Database row is not an object.' }
  const databaseId = readSafeInteger(record.id)
  const organizationId = readStringField(record, 'organization_id')
  const vehicleDatabaseId = readStringField(record, 'vehicle_id')
  if (databaseId === undefined) return { error: 'Database record ID is missing or invalid.' }
  if (!organizationId) return { error: 'Organization identity is missing.' }
  if (!vehicleDatabaseId) return { error: 'Vehicle identity is missing.' }
  if (!vehicle || vehicle.id !== vehicleDatabaseId || vehicle.organizationId !== organizationId) {
    return { error: 'Registered vehicle mapping is missing or belongs to a different organization.' }
  }

  const sourceId = readStringField(record, 'source_id')
  const providerName = readStringField(record, 'provider_name')
  const providerEventId = readStringField(record, 'provider_event_id')
  const sourceTypeValue = record.source_type
  if (!sourceId || !providerName || !providerEventId) {
    return { error: 'Source, provider, or provider event identity is missing.' }
  }
  if (typeof sourceTypeValue !== 'string' || !VALID_SOURCE_TYPES.has(sourceTypeValue as TelemetrySourceType)) {
    return { error: 'Telemetry source type is invalid.' }
  }
  const sourceType = sourceTypeValue as TelemetrySourceType
  const eventTimestampMs = parseTimestamp(record.event_at)
  const ingestionTimestampMs = parseTimestamp(record.ingested_at)
  if (eventTimestampMs === undefined || ingestionTimestampMs === undefined) {
    return { error: 'Event or ingestion timestamp is missing or invalid.' }
  }
  if (eventTimestampMs - ingestionTimestampMs > MAXIMUM_FUTURE_SKEW_MS) {
    return { error: 'Event timestamp exceeds the accepted future-skew allowance.' }
  }
  const coordinate = parseCoordinate(record.location)
  if (!coordinate) return { error: 'Stored location is missing or not a valid WGS84 point.' }
  const speedKph = readNumber(record.speed_kph)
  if (speedKph === undefined || speedKph < 0 || speedKph > 300) {
    return { error: 'Stored speed is missing or outside the normalized telemetry range.' }
  }
  const headingDegrees = readNullableNumber(record.heading_degrees)
  if (headingDegrees === INVALID_NUMBER || (
    headingDegrees !== undefined && (headingDegrees < 0 || headingDegrees >= 360)
  )) {
    return { error: 'Stored heading is outside the [0, 360) degree range.' }
  }
  const gpsAccuracyMeters = readNullableNumber(record.gps_accuracy_meters)
  if (gpsAccuracyMeters === INVALID_NUMBER || (
    gpsAccuracyMeters !== undefined && gpsAccuracyMeters < 0
  )) {
    return { error: 'Stored GPS accuracy is missing or invalid.' }
  }
  const qualityFlags = parseQualityFlags(record.quality_flags)
  if (!qualityFlags) return { error: 'Stored quality flags contain an invalid value.' }

  const scenarioId = readNullableString(record.simulation_scenario_id)
  const seed = readNullableInteger(record.simulation_seed)
  const tick = readNullableInteger(record.simulation_tick)
  let simulation: SimulationProvenance | undefined
  if (sourceType === 'simulation') {
    if (typeof scenarioId !== 'string' || seed === INVALID_NUMBER || seed === undefined ||
      tick === INVALID_NUMBER || tick === undefined || tick < 0
    ) {
      return { error: 'Simulation provenance is missing or invalid.' }
    }
    simulation = { scenarioId, seed, tick }
  } else if (scenarioId !== undefined || seed !== undefined || tick !== undefined) {
    return { error: 'Real telemetry contains unexpected simulation provenance.' }
  }

  const fleetId = readNullableString(record.fleet_id)
  if (fleetId === INVALID_STRING) return { error: 'Stored fleet identity is invalid.' }
  const normalizedFleetId = typeof fleetId === 'string' ? fleetId : undefined
  return {
    value: {
      databaseId,
      organizationId,
      vehicleDatabaseId,
      ...(normalizedFleetId ? { fleetId: normalizedFleetId } : {}),
      sourceId,
      providerName,
      sourceType,
      providerEventId,
      eventTimestampMs,
      ingestionTimestampMs,
      latitude: coordinate.latitude,
      longitude: coordinate.longitude,
      speedKph,
      ...(headingDegrees === undefined ? {} : { headingDegrees }),
      ...(gpsAccuracyMeters === undefined ? {} : { gpsAccuracyMeters }),
      qualityFlags,
      ...(simulation ? { simulation } : {}),
    },
  }
}

function parseCoordinate(value: unknown): { latitude: number; longitude: number } | undefined {
  if (isRecord(value) && value.type === 'Point' && Array.isArray(value.coordinates)) {
    const longitude = readNumber(value.coordinates[0])
    const latitude = readNumber(value.coordinates[1])
    if (latitude === undefined || longitude === undefined || !validCoordinate(latitude, longitude)) {
      return undefined
    }
    return { latitude, longitude }
  }
  if (typeof value !== 'string') return undefined
  const match = value.trim().match(/^(?:SRID=4326;)?POINT\s*\(\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*\)$/i)
  if (match) {
    const longitude = Number(match[1])
    const latitude = Number(match[2])
    return validCoordinate(latitude, longitude) ? { latitude, longitude } : undefined
  }
  return parseEwkbPoint(value)
}

function parseEwkbPoint(value: string): { latitude: number; longitude: number } | undefined {
  const hex = value.trim()
  if (!/^(?:[0-9a-f]{42}|[0-9a-f]{50})$/i.test(hex)) return undefined

  const bytes = new Uint8Array(hex.length / 2)
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  }

  const byteOrder = bytes[0]
  if (byteOrder !== 0 && byteOrder !== 1) return undefined
  const littleEndian = byteOrder === 1
  const view = new DataView(bytes.buffer)
  const geometryType = view.getUint32(1, littleEndian)
  const hasSrid = (geometryType & 0x20000000) !== 0
  const hasDimensions = (geometryType & 0xc0000000) !== 0
  if ((geometryType & 0x1fffffff) !== 1 || hasDimensions) return undefined

  let coordinateOffset = 5
  if (hasSrid) {
    if (bytes.length !== 25 || view.getUint32(5, littleEndian) !== 4326) return undefined
    coordinateOffset = 9
  } else if (bytes.length !== 21) {
    return undefined
  }

  const longitude = view.getFloat64(coordinateOffset, littleEndian)
  const latitude = view.getFloat64(coordinateOffset + 8, littleEndian)
  return validCoordinate(latitude, longitude) ? { latitude, longitude } : undefined
}

function validCoordinate(latitude: number, longitude: number): boolean {
  return Number.isFinite(latitude) && latitude >= -90 && latitude <= 90 &&
    Number.isFinite(longitude) && longitude >= -180 && longitude <= 180
}

function parseQualityFlags(value: unknown): readonly TelemetryQualityFlag[] | undefined {
  if (!Array.isArray(value)) return undefined
  if (value.some((flag) => typeof flag !== 'string' || !VALID_QUALITY_FLAGS.has(flag as TelemetryQualityFlag))) {
    return undefined
  }
  return [...new Set(value as TelemetryQualityFlag[])]
}

function parseTimestamp(value: unknown): number | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : undefined
}

const INVALID_NUMBER = Symbol('invalid number')
const INVALID_STRING = Symbol('invalid string')

function readNullableNumber(value: unknown): number | undefined | typeof INVALID_NUMBER {
  if (value === null || value === undefined) return undefined
  const number = readNumber(value)
  return number === undefined ? INVALID_NUMBER : number
}

function readNullableInteger(value: unknown): number | undefined | typeof INVALID_NUMBER {
  if (value === null || value === undefined) return undefined
  const number = readSafeInteger(value)
  return number === undefined ? INVALID_NUMBER : number
}

function readNullableString(value: unknown): string | undefined | typeof INVALID_STRING {
  if (value === null || value === undefined) return undefined
  return typeof value === 'string' && value.trim() ? value : INVALID_STRING
}

function readDatabaseId(value: unknown): number | undefined {
  return isRecord(value) ? readSafeInteger(value.id) : undefined
}

function readStringField(value: unknown, key: string): string | undefined {
  if (!isRecord(value)) return undefined
  const field = value[key]
  return typeof field === 'string' && field.trim() ? field : undefined
}

function readNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function readSafeInteger(value: unknown): number | undefined {
  const number = typeof value === 'string' && /^-?\d+$/.test(value) ? Number(value) : value
  return typeof number === 'number' && Number.isSafeInteger(number) ? number : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cloneHistoricalItem(item: HistoricalTelemetryItem): HistoricalTelemetryItem {
  return {
    ...item,
    observation: cloneObservation(item.observation),
  }
}

function cloneObservation(
  observation: NormalizedTelemetryObservation,
): NormalizedTelemetryObservation {
  return {
    ...observation,
    provenance: {
      ...observation.provenance,
      qualityFlags: [...observation.provenance.qualityFlags],
      ...(observation.provenance.simulation
        ? { simulation: { ...observation.provenance.simulation } }
        : {}),
    },
    ...(observation.enrichment
      ? {
          enrichment: {
            ...observation.enrichment,
            ...(observation.enrichment.roadSegment
              ? {
                  roadSegment: {
                    ...observation.enrichment.roadSegment,
                    segmentCenter: { ...observation.enrichment.roadSegment.segmentCenter },
                  },
                }
              : {}),
          },
        }
      : {}),
  }
}
