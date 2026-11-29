import {
  DEFAULT_VEHICLE_HEALTH_THRESHOLDS,
  evaluateVehicleHealth,
  validateVehicleHealthThresholds,
  type HealthSourceType,
  type VehicleHealthAssessment,
  type VehicleHealthReadings,
  type VehicleHealthThresholds,
} from './vehicleHealthEngine.ts'

export const VEHICLE_HEALTH_HISTORY_PAGE_SIZE = 20

export type VehicleHealthVehicle = {
  id: string
  organizationId: string
  fleetId: string
  externalId: string
  registrationNumber: string
  displayName: string | null
  vehicleType: string | null
  operationalStatus: string
  fleetName: string
}

export type VehicleHealthAssessmentRecord = {
  id: string
  organizationId: string
  vehicleId: string
  assessedAt: string
  observedAt: string
  sourceObservationId: number | null
  readings: VehicleHealthReadings
  assessment: VehicleHealthAssessment
  createdBy: string
}

export type VehicleHealthAssessmentWrite = {
  organizationId: string
  vehicleId: string
  sourceObservationId: number | null
  assessedAt: string
  observedAt: string
  readings: VehicleHealthReadings
  assessment: VehicleHealthAssessment
  createdBy: string
}

export type VehicleHealthStore = {
  loadVehicles(organizationId: string): Promise<readonly VehicleHealthVehicle[]>
  loadThresholds(organizationId: string): Promise<VehicleHealthThresholds | null>
  saveThresholds(
    organizationId: string,
    updatedBy: string,
    thresholds: VehicleHealthThresholds,
  ): Promise<void>
  loadLatestAssessments(
    organizationId: string,
    vehicleIds: readonly string[],
  ): Promise<readonly VehicleHealthAssessmentRecord[]>
  loadHistory(
    organizationId: string,
    vehicleId: string,
    offset: number,
    limit: number,
  ): Promise<{ records: readonly VehicleHealthAssessmentRecord[]; totalCount: number }>
  insertAssessment(record: VehicleHealthAssessmentWrite): Promise<{ id: string } | 'duplicate'>
}

export type RecordAssessmentResult =
  | { status: 'persisted'; record: VehicleHealthAssessmentWrite; id: string }
  | { status: 'duplicate'; record: VehicleHealthAssessmentWrite }

export class VehicleHealthService {
  private readonly store: VehicleHealthStore

  constructor(store: VehicleHealthStore) {
    this.store = store
  }

  async loadWorkspace(organizationId: string) {
    requireIdentifier(organizationId, 'organizationId')
    const [vehicles, storedThresholds] = await Promise.all([
      this.store.loadVehicles(organizationId),
      this.store.loadThresholds(organizationId),
    ])
    if (vehicles.some((vehicle) => vehicle.organizationId !== organizationId)) {
      throw new Error('Vehicle health lookup returned vehicles from another organization.')
    }
    const thresholds = storedThresholds ?? { ...DEFAULT_VEHICLE_HEALTH_THRESHOLDS }
    return { vehicles, thresholds }
  }

  async saveThresholds(
    organizationId: string,
    updatedBy: string,
    thresholds: VehicleHealthThresholds,
  ): Promise<void> {
    requireIdentifier(organizationId, 'organizationId')
    requireIdentifier(updatedBy, 'updatedBy')
    const validationError = validateVehicleHealthThresholds(thresholds)
    if (validationError) throw new Error(validationError)
    await this.store.saveThresholds(organizationId, updatedBy, thresholds)
  }

  async loadLatestAssessments(
    organizationId: string,
    vehicleIds: readonly string[],
  ): Promise<readonly VehicleHealthAssessmentRecord[]> {
    requireIdentifier(organizationId, 'organizationId')
    if (vehicleIds.length === 0) return []
    for (const vehicleId of vehicleIds) requireIdentifier(vehicleId, 'vehicleId')
    const requestedIds = new Set(vehicleIds)
    const records = await this.store.loadLatestAssessments(organizationId, [...requestedIds])
    if (records.some((record) =>
      record.organizationId !== organizationId || !requestedIds.has(record.vehicleId))) {
      throw new Error('Health assessment lookup returned a record outside the active organization or vehicle selection.')
    }
    return records
  }

  async loadHistory(
    organizationId: string,
    vehicleId: string,
    page: number,
  ): Promise<{ records: readonly VehicleHealthAssessmentRecord[]; totalCount: number; page: number }> {
    requireIdentifier(organizationId, 'organizationId')
    requireIdentifier(vehicleId, 'vehicleId')
    if (!Number.isInteger(page) || page < 1) throw new Error('History page must be a positive integer.')
    const offset = (page - 1) * VEHICLE_HEALTH_HISTORY_PAGE_SIZE
    const result = await this.store.loadHistory(
      organizationId,
      vehicleId,
      offset,
      VEHICLE_HEALTH_HISTORY_PAGE_SIZE,
    )
    if (result.records.some((record) =>
      record.organizationId !== organizationId || record.vehicleId !== vehicleId)) {
      throw new Error('Health history lookup returned a record outside the active organization or vehicle.')
    }
    return { ...result, page }
  }

  async recordManualAssessment(input: {
    organizationId: string
    vehicleId: string
    userId: string
    readings: VehicleHealthReadings
    thresholds: VehicleHealthThresholds
    observedAtMs: number
    assessedAtMs: number
    speedHistory?: readonly VehicleHealthAssessmentRecord[]
    fuelHistory?: readonly VehicleHealthAssessmentRecord[]
  }): Promise<RecordAssessmentResult> {
    return this.recordAssessment({
      ...input,
      sourceType: 'manual',
      sourceObservationId: null,
    })
  }

  async recordAssessment(input: {
    organizationId: string
    vehicleId: string
    userId: string
    readings: VehicleHealthReadings
    thresholds: VehicleHealthThresholds
    observedAtMs: number
    assessedAtMs: number
    sourceType: HealthSourceType
    sourceObservationId: number | null
    speedHistory?: readonly VehicleHealthAssessmentRecord[]
    fuelHistory?: readonly VehicleHealthAssessmentRecord[]
  }): Promise<RecordAssessmentResult> {
    requireIdentifier(input.organizationId, 'organizationId')
    requireIdentifier(input.vehicleId, 'vehicleId')
    requireIdentifier(input.userId, 'userId')
    validateTimestamp(input.observedAtMs, 'observedAtMs')
    validateTimestamp(input.assessedAtMs, 'assessedAtMs')
    if (input.sourceType === 'manual' && input.sourceObservationId !== null) {
      throw new Error('Manual assessments cannot reference provider telemetry as their source.')
    }
    if (
      input.sourceType !== 'manual' &&
      (!Number.isSafeInteger(input.sourceObservationId) || (input.sourceObservationId ?? 0) <= 0)
    ) {
      throw new Error('Telemetry-based assessments require a valid source observation reference.')
    }
    const validationError = validateVehicleHealthThresholds(input.thresholds)
    if (validationError) throw new Error(validationError)
    validateReadings(input.readings)

    const assessment = evaluateVehicleHealth({
      readings: input.readings,
      thresholds: input.thresholds,
      assessedAtMs: input.assessedAtMs,
      observedAtMs: input.observedAtMs,
      sourceType: input.sourceType,
      speedHistory: toSpeedHistory(input.speedHistory),
      fuelHistory: toFuelHistory(input.fuelHistory),
    })
    const record: VehicleHealthAssessmentWrite = {
      organizationId: input.organizationId,
      vehicleId: input.vehicleId,
      sourceObservationId: input.sourceObservationId,
      assessedAt: new Date(input.assessedAtMs).toISOString(),
      observedAt: new Date(input.observedAtMs).toISOString(),
      readings: input.readings,
      assessment,
      createdBy: input.userId,
    }

    const inserted = await this.store.insertAssessment(record)
    if (inserted === 'duplicate') return { status: 'duplicate', record }
    return { status: 'persisted', record, id: inserted.id }
  }
}

function validateReadings(readings: VehicleHealthReadings) {
  const count = [
    readings.engineTemperature,
    readings.engineRpm,
    readings.fuelLevel,
    readings.speed,
    readings.ignition,
    ...Object.values(readings.tyrePressures ?? {}),
  ].filter((value) => value !== undefined).length
  if (count === 0) throw new Error('Enter at least one observed reading before saving an assessment.')
  const measurements = [
    readings.engineTemperature,
    readings.engineRpm,
    readings.fuelLevel,
    readings.speed,
    ...Object.values(readings.tyrePressures ?? {}),
  ].filter((value) => value !== undefined)
  if (measurements.some((measurement) => !Number.isFinite(measurement.value))) {
    throw new Error('Sensor readings must be finite numbers.')
  }
  if (measurements.some((measurement) => !measurement.unit.trim())) {
    throw new Error('Each sensor reading must include its reported unit.')
  }
}

function toSpeedHistory(records: readonly VehicleHealthAssessmentRecord[] | undefined) {
  return records?.flatMap((record) => {
    const speedKph = record.assessment.measurements.speedKph
    const timestampMs = Date.parse(record.observedAt)
    return speedKph === null || !Number.isFinite(timestampMs)
      ? []
      : [{ timestampMs, speedKph }]
  })
}

function toFuelHistory(records: readonly VehicleHealthAssessmentRecord[] | undefined) {
  return records?.flatMap((record) => {
    const fuelPercent = record.assessment.measurements.fuelPercent
    const timestampMs = Date.parse(record.observedAt)
    return fuelPercent === null || !Number.isFinite(timestampMs)
      ? []
      : [{ timestampMs, fuelPercent }]
  })
}

function requireIdentifier(value: string, label: string) {
  if (!value.trim()) throw new Error(`${label} is required.`)
}

function validateTimestamp(value: number, label: string) {
  if (!Number.isFinite(value) || Number.isNaN(new Date(value).getTime())) {
    throw new Error(`${label} must be a valid timestamp.`)
  }
}
