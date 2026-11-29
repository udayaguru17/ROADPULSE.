import type { SupabaseClient } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'
import {
  type HealthConfidence,
  type HealthIssue,
  type HealthRecommendation,
  type HealthSourceType,
  type HealthStatus,
  type TyreAssessment,
  type TyrePosition,
  type VehicleHealthAssessment,
  type VehicleHealthReadings,
  type VehicleHealthThresholds,
} from './vehicleHealthEngine.ts'
import {
  VehicleHealthService,
  type VehicleHealthAssessmentRecord,
  type VehicleHealthAssessmentWrite,
  type VehicleHealthStore,
  type VehicleHealthVehicle,
} from './vehicleHealthService.ts'

const THRESHOLD_COLUMNS = [
  'engine_temperature_warning_c',
  'engine_temperature_critical_c',
  'engine_rpm_min',
  'engine_rpm_max',
  'tyre_pressure_min_kpa',
  'tyre_pressure_max_kpa',
  'tyre_uneven_delta_kpa',
  'fuel_low_percent',
  'fuel_drop_percent_per_hour',
  'max_speed_kph',
  'max_speed_delta_kph_per_minute',
  'stale_after_seconds',
].join(',')

const ASSESSMENT_COLUMNS = [
  'id',
  'organization_id',
  'vehicle_id',
  'source_observation_id',
  'assessed_at',
  'observed_at',
  'health_score',
  'health_status',
  'confidence',
  'source_type',
  'sensor_readings',
  'measurement_summary',
  'detected_issues',
  'sensor_data_quality',
  'recommendations',
  'created_by',
].join(',')

export class SupabaseVehicleHealthStore implements VehicleHealthStore {
  private readonly client: SupabaseClient | null

  constructor(client: SupabaseClient | null = supabase) {
    this.client = client
  }

  async loadVehicles(organizationId: string): Promise<readonly VehicleHealthVehicle[]> {
    const client = this.requireClient()
    const [fleets, vehicles] = await Promise.all([
      client
        .from('fleets')
        .select('id, organization_id, name')
        .eq('organization_id', organizationId),
      client
        .from('vehicles')
        .select('id, organization_id, fleet_id, external_id, registration_number, display_name, vehicle_type, operational_status')
        .eq('organization_id', organizationId)
        .order('registration_number', { ascending: true }),
    ])
    if (fleets.error) throw fleets.error
    if (vehicles.error) throw vehicles.error

    const fleetNames = new Map(
      parseRows(fleets.data, 'Fleet lookup').map((row) => [
        requiredString(row, 'id', 'Fleet lookup'),
        requiredString(row, 'name', 'Fleet lookup'),
      ]),
    )
    return parseRows(vehicles.data, 'Vehicle lookup').map((row) => {
      const vehicleOrganizationId = requiredString(row, 'organization_id', 'Vehicle lookup')
      if (vehicleOrganizationId !== organizationId) {
        throw new Error('Vehicle lookup returned a record from another organization.')
      }
      const fleetId = requiredString(row, 'fleet_id', 'Vehicle lookup')
      const fleetName = fleetNames.get(fleetId)
      if (!fleetName) throw new Error('Vehicle lookup returned a fleet outside the active organization.')
      return {
        id: requiredString(row, 'id', 'Vehicle lookup'),
        organizationId: vehicleOrganizationId,
        fleetId,
        externalId: requiredString(row, 'external_id', 'Vehicle lookup'),
        registrationNumber: requiredString(row, 'registration_number', 'Vehicle lookup'),
        displayName: optionalString(row.display_name),
        vehicleType: optionalString(row.vehicle_type),
        operationalStatus: requiredString(row, 'operational_status', 'Vehicle lookup'),
        fleetName,
      }
    })
  }

  async loadThresholds(organizationId: string): Promise<VehicleHealthThresholds | null> {
    const { data, error } = await this.requireClient()
      .from('vehicle_health_thresholds')
      .select(THRESHOLD_COLUMNS)
      .eq('organization_id', organizationId)
      .maybeSingle()
    if (error) throw error
    if (data === null) return null
    const row = asRecord(data, 'Health thresholds')
    return {
      engineTemperatureWarningC: optionalNumber(row.engine_temperature_warning_c),
      engineTemperatureCriticalC: optionalNumber(row.engine_temperature_critical_c),
      engineRpmMin: optionalNumber(row.engine_rpm_min),
      engineRpmMax: optionalNumber(row.engine_rpm_max),
      tyrePressureMinKpa: optionalNumber(row.tyre_pressure_min_kpa),
      tyrePressureMaxKpa: optionalNumber(row.tyre_pressure_max_kpa),
      tyreUnevenDeltaKpa: optionalNumber(row.tyre_uneven_delta_kpa),
      fuelLowPercent: optionalNumber(row.fuel_low_percent),
      fuelDropPercentPerHour: optionalNumber(row.fuel_drop_percent_per_hour),
      maxSpeedKph: optionalNumber(row.max_speed_kph),
      maxSpeedDeltaKphPerMinute: optionalNumber(row.max_speed_delta_kph_per_minute),
      staleAfterSeconds: requiredNumber(row.stale_after_seconds, 'Health thresholds'),
    }
  }

  async saveThresholds(
    organizationId: string,
    updatedBy: string,
    thresholds: VehicleHealthThresholds,
  ): Promise<void> {
    const { error } = await this.requireClient()
      .from('vehicle_health_thresholds')
      .upsert(
        {
          organization_id: organizationId,
          engine_temperature_warning_c: thresholds.engineTemperatureWarningC,
          engine_temperature_critical_c: thresholds.engineTemperatureCriticalC,
          engine_rpm_min: thresholds.engineRpmMin,
          engine_rpm_max: thresholds.engineRpmMax,
          tyre_pressure_min_kpa: thresholds.tyrePressureMinKpa,
          tyre_pressure_max_kpa: thresholds.tyrePressureMaxKpa,
          tyre_uneven_delta_kpa: thresholds.tyreUnevenDeltaKpa,
          fuel_low_percent: thresholds.fuelLowPercent,
          fuel_drop_percent_per_hour: thresholds.fuelDropPercentPerHour,
          max_speed_kph: thresholds.maxSpeedKph,
          max_speed_delta_kph_per_minute: thresholds.maxSpeedDeltaKphPerMinute,
          stale_after_seconds: thresholds.staleAfterSeconds,
          updated_by: updatedBy,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'organization_id' },
      )
    if (error) throw error
  }

  async loadLatestAssessments(
    organizationId: string,
    vehicleIds: readonly string[],
  ): Promise<readonly VehicleHealthAssessmentRecord[]> {
    if (vehicleIds.length === 0) return []
    const { data, error } = await this.requireClient()
      .from('latest_vehicle_health_assessments')
      .select(ASSESSMENT_COLUMNS)
      .eq('organization_id', organizationId)
      .in('vehicle_id', [...vehicleIds])
    if (error) throw error
    return parseAssessmentRows(data, organizationId)
  }

  async loadHistory(
    organizationId: string,
    vehicleId: string,
    offset: number,
    limit: number,
  ) {
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new Error('Invalid vehicle health history pagination.')
    }
    const { data, count, error } = await this.requireClient()
      .from('vehicle_health_assessments')
      .select(ASSESSMENT_COLUMNS, { count: 'exact' })
      .eq('organization_id', organizationId)
      .eq('vehicle_id', vehicleId)
      .order('assessed_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + limit - 1)
    if (error) throw error
    if (count === null) throw new Error('Health history query did not return a total count.')
    return { records: parseAssessmentRows(data, organizationId), totalCount: count }
  }

  async insertAssessment(record: VehicleHealthAssessmentWrite): Promise<{ id: string } | 'duplicate'> {
    const { data, error } = await this.requireClient()
      .from('vehicle_health_assessments')
      .insert({
        organization_id: record.organizationId,
        vehicle_id: record.vehicleId,
        source_observation_id: record.sourceObservationId,
        assessed_at: record.assessedAt,
        observed_at: record.observedAt,
        health_score: record.assessment.score,
        health_status: record.assessment.status,
        confidence: record.assessment.confidence,
        source_type: record.assessment.sourceType,
        sensor_readings: record.readings,
        measurement_summary: {
          ...record.assessment.measurements,
          coverageGroups: record.assessment.coverageGroups,
        },
        detected_issues: record.assessment.issues,
        sensor_data_quality: record.assessment.dataQuality,
        recommendations: record.assessment.recommendations,
        created_by: record.createdBy,
      })
      .select('id')
      .single()
    if (error?.code === '23505') return 'duplicate'
    if (error) throw error
    return { id: String(data.id) }
  }

  private requireClient(): SupabaseClient {
    if (!this.client) throw new Error('Supabase is not configured.')
    return this.client
  }
}

export function createSupabaseVehicleHealthService(
  client: SupabaseClient | null = supabase,
): VehicleHealthService {
  return new VehicleHealthService(new SupabaseVehicleHealthStore(client))
}

export function parseAssessmentRows(
  value: unknown,
  expectedOrganizationId: string,
): VehicleHealthAssessmentRecord[] {
  return parseRows(value, 'Health assessment lookup').map((row) => {
    const organizationId = requiredString(row, 'organization_id', 'Health assessment lookup')
    if (organizationId !== expectedOrganizationId) {
      throw new Error('Health assessment lookup returned a record from another organization.')
    }
    const assessedAt = requiredString(row, 'assessed_at', 'Health assessment lookup')
    const observedAt = requiredString(row, 'observed_at', 'Health assessment lookup')
    const assessedAtMs = Date.parse(assessedAt)
    const observedAtMs = Date.parse(observedAt)
    if (!Number.isFinite(assessedAtMs) || !Number.isFinite(observedAtMs)) {
      throw new Error('Health assessment lookup returned an invalid timestamp.')
    }
    const sourceType = requiredEnum(row.source_type, ['manual', 'simulation', 'gps', 'telematics'], 'source type')
    const healthStatus = requiredEnum(row.health_status, ['excellent', 'good', 'warning', 'critical', 'severe', 'unknown'], 'health status')
    const confidence = requiredEnum(row.confidence, ['high', 'medium', 'low', 'unknown'], 'confidence')
    const quality = asRecord(row.sensor_data_quality, 'Health data quality')
    const summary = asRecord(row.measurement_summary, 'Health measurements')
    const issues = parseIssues(row.detected_issues)
    const recommendations = parseRecommendations(row.recommendations)
    const measurementSummary = parseMeasurements(summary)

    return {
      id: stringIdentifier(row.id, 'Health assessment lookup'),
      organizationId,
      vehicleId: requiredString(row, 'vehicle_id', 'Health assessment lookup'),
      assessedAt,
      observedAt,
      sourceObservationId: row.source_observation_id === null
        ? null
        : requiredNumber(row.source_observation_id, 'Health assessment lookup'),
      readings: parseReadings(row.sensor_readings),
      assessment: {
        score: optionalNumber(row.health_score),
        status: healthStatus as HealthStatus,
        confidence: confidence as HealthConfidence,
        sourceType: sourceType as HealthSourceType,
        assessedAtMs,
        observedAtMs,
        coverageGroups: parseStringArray(summary.coverageGroups, 'Health coverage groups'),
        dataQuality: {
          status: requiredEnum(quality.status, ['good', 'partial', 'stale', 'suspicious', 'simulated'], 'quality status'),
          stale: requiredBoolean(quality.stale, 'Health data quality'),
          validMetricCount: requiredNumber(quality.validMetricCount, 'Health data quality'),
          missingMetrics: parseStringArray(quality.missingMetrics, 'Missing health metrics'),
          qualityFlags: parseStringArray(quality.qualityFlags, 'Health quality flags'),
        },
        measurements: measurementSummary,
        issues,
        recommendations,
      },
      createdBy: requiredString(row, 'created_by', 'Health assessment lookup'),
    }
  })
}

function parseMeasurements(value: Record<string, unknown>): VehicleHealthAssessment['measurements'] {
  const ignition = value.ignition
  if (ignition !== null && ignition !== 'on' && ignition !== 'off') {
    throw new Error('Health assessment returned an invalid ignition state.')
  }
  if (!Array.isArray(value.tyres)) throw new Error('Health assessment returned an invalid tyre collection.')
  const tyres = value.tyres.map((item): TyreAssessment => {
    const row = asRecord(item, 'Tyre assessment')
    const position = requiredEnum(row.position, ['frontLeft', 'frontRight', 'rearLeft', 'rearRight'], 'tyre position') as TyrePosition
    return {
      position,
      value: optionalNumber(row.value),
      unit: optionalString(row.unit),
      pressureKpa: optionalNumber(row.pressureKpa),
      status: requiredEnum(row.status, ['normal', 'low', 'high', 'unknown', 'suspicious'], 'tyre status'),
    }
  })
  return {
    engineTemperatureC: optionalNumber(value.engineTemperatureC),
    engineRpm: optionalNumber(value.engineRpm),
    fuelPercent: optionalNumber(value.fuelPercent),
    speedKph: optionalNumber(value.speedKph),
    ignition,
    tyres,
  }
}

function parseReadings(value: unknown): VehicleHealthReadings {
  const row = asRecord(value, 'Health sensor readings')
  const readings: VehicleHealthReadings = {}
  if (row.engineTemperature !== undefined) readings.engineTemperature = parseReading(row.engineTemperature)
  if (row.engineRpm !== undefined) readings.engineRpm = parseReading(row.engineRpm)
  if (row.fuelLevel !== undefined) readings.fuelLevel = parseReading(row.fuelLevel)
  if (row.speed !== undefined) readings.speed = parseReading(row.speed)
  if (row.ignition === 'on' || row.ignition === 'off') readings.ignition = row.ignition
  if (row.ignition !== undefined && row.ignition !== 'on' && row.ignition !== 'off') {
    throw new Error('Health sensor readings contain an invalid ignition state.')
  }
  if (row.tyrePressures !== undefined) {
    const tyreRows = asRecord(row.tyrePressures, 'Tyre sensor readings')
    const tyrePressures: Partial<Record<TyrePosition, { value: number; unit: string }>> = {}
    for (const position of ['frontLeft', 'frontRight', 'rearLeft', 'rearRight'] as const) {
      if (tyreRows[position] !== undefined) tyrePressures[position] = parseReading(tyreRows[position])
    }
    readings.tyrePressures = tyrePressures
  }
  return readings
}

function parseReading(value: unknown) {
  const row = asRecord(value, 'Health measurement')
  return {
    value: requiredNumber(row.value, 'Health measurement'),
    unit: requiredString(row, 'unit', 'Health measurement'),
  }
}

function parseIssues(value: unknown): HealthIssue[] {
  return parseRows(value, 'Health issue collection').map((row) => ({
    code: requiredString(row, 'code', 'Health issue'),
    category: requiredEnum(row.category, ['engine', 'tyres', 'fuel', 'motion', 'ignition', 'data-quality'], 'health issue category'),
    severity: requiredEnum(row.severity, ['info', 'warning', 'critical'], 'health issue severity'),
    confirmation: requiredEnum(row.confirmation, ['observed', 'suspected', 'unverified'], 'health issue confirmation'),
    message: requiredString(row, 'message', 'Health issue'),
    ...(optionalNumber(row.observedValue) === null ? {} : { observedValue: optionalNumber(row.observedValue)! }),
    ...(optionalString(row.unit) === null ? {} : { unit: optionalString(row.unit)! }),
    ...(optionalNumber(row.thresholdValue) === null ? {} : { thresholdValue: optionalNumber(row.thresholdValue)! }),
  }))
}

function parseRecommendations(value: unknown): HealthRecommendation[] {
  return parseRows(value, 'Health recommendation collection').map((row) => ({
    issueCode: requiredString(row, 'issueCode', 'Health recommendation'),
    observedProblem: requiredString(row, 'observedProblem', 'Health recommendation'),
    potentialCauses: parseStringArray(row.potentialCauses, 'Potential causes'),
    suggestedAction: requiredString(row, 'suggestedAction', 'Health recommendation'),
    diagnosis: requiredEnum(row.diagnosis, ['not-diagnosed'], 'recommendation diagnosis'),
  }))
}

function parseRows(value: unknown, label: string): Record<string, unknown>[] {
  if (!Array.isArray(value)) {
    if (value === null) return []
    throw new Error(`${label} returned an invalid record collection.`)
  }
  return value.map((row) => asRecord(row, label))
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} returned an invalid record.`)
  }
  return value as Record<string, unknown>
}

function requiredString(
  row: Record<string, unknown>,
  key: string,
  label: string,
): string {
  const value = row[key]
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${label} returned a record with an invalid ${key}.`)
  }
  return value
}

function optionalString(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') throw new Error('Health record returned an invalid text field.')
  return value
}

function requiredNumber(value: unknown, label: string): number {
  const numberValue = typeof value === 'string' ? Number(value) : value
  if (typeof numberValue !== 'number' || !Number.isFinite(numberValue)) {
    throw new Error(`${label} returned an invalid number.`)
  }
  return numberValue
}

function optionalNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null
  return requiredNumber(value, 'Health record')
}

function requiredBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${label} returned an invalid boolean.`)
  return value
}

function parseStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new Error(`${label} returned an invalid list.`)
  }
  return value
}

function requiredEnum<const T extends readonly string[]>(
  value: unknown,
  allowed: T,
  label: string,
): T[number] {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new Error(`Health record returned an invalid ${label}.`)
  }
  return value as T[number]
}

function stringIdentifier(value: unknown, label: string): string {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value)
  if (typeof value === 'string' && /^\d+$/.test(value)) return value
  throw new Error(`${label} returned an invalid identifier.`)
}
