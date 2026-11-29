import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_VEHICLE_HEALTH_THRESHOLDS,
  evaluateVehicleHealth,
  type VehicleHealthReadings,
  type VehicleHealthThresholds,
} from '../src/health/vehicleHealthEngine.ts'
import {
  VehicleHealthService,
  VEHICLE_HEALTH_HISTORY_PAGE_SIZE,
  type VehicleHealthAssessmentRecord,
  type VehicleHealthAssessmentWrite,
  type VehicleHealthStore,
  type VehicleHealthVehicle,
} from '../src/health/vehicleHealthService.ts'

const now = Date.parse('2026-11-28T12:00:00.000Z')

const thresholds: VehicleHealthThresholds = {
  ...DEFAULT_VEHICLE_HEALTH_THRESHOLDS,
  engineTemperatureWarningC: 110,
  fuelLowPercent: 15,
}

function makeRecord(
  organizationId = 'org-a',
  vehicleId = 'vehicle-a',
): VehicleHealthAssessmentRecord {
  const readings: VehicleHealthReadings = {
    engineTemperature: { value: 100, unit: 'C' },
    fuelLevel: { value: 55, unit: '%' },
  }
  const assessment = evaluateVehicleHealth({
    readings,
    thresholds,
    assessedAtMs: now,
    observedAtMs: now,
    sourceType: 'manual',
  })
  return {
    id: '1',
    organizationId,
    vehicleId,
    assessedAt: new Date(now).toISOString(),
    observedAt: new Date(now).toISOString(),
    sourceObservationId: null,
    readings,
    assessment,
    createdBy: 'user-a',
  }
}

class FakeStore implements VehicleHealthStore {
  vehicles: readonly VehicleHealthVehicle[] = []
  latest: readonly VehicleHealthAssessmentRecord[] = []
  history: readonly VehicleHealthAssessmentRecord[] = []
  thresholds: VehicleHealthThresholds | null = null
  inserted: VehicleHealthAssessmentWrite[] = []
  duplicate = false
  lastHistoryQuery: { organizationId: string; vehicleId: string; offset: number; limit: number } | null = null

  async loadVehicles() { return this.vehicles }
  async loadThresholds() { return this.thresholds }
  async saveThresholds(_organizationId: string, _updatedBy: string, value: VehicleHealthThresholds) {
    this.thresholds = value
  }
  async loadLatestAssessments() { return this.latest }
  async loadHistory(organizationId: string, vehicleId: string, offset: number, limit: number) {
    this.lastHistoryQuery = { organizationId, vehicleId, offset, limit }
    return { records: this.history, totalCount: 45 }
  }
  async insertAssessment(record: VehicleHealthAssessmentWrite) {
    this.inserted.push(record)
    return this.duplicate ? 'duplicate' as const : { id: 'assessment-1' }
  }
}

function serviceWith(store = new FakeStore()) {
  return { service: new VehicleHealthService(store), store }
}

test('loads organization thresholds with safe unconfigured defaults', async () => {
  const { service } = serviceWith()
  const workspace = await service.loadWorkspace('org-a')
  assert.equal(workspace.thresholds.tyrePressureMinKpa, null)
  assert.equal(workspace.thresholds.staleAfterSeconds, 300)
})

test('rejects vehicles and assessments returned outside the requested organization', async () => {
  const vehicleStore = new FakeStore()
  vehicleStore.vehicles = [{
    id: 'vehicle-b',
    organizationId: 'org-b',
    fleetId: 'fleet-b',
    externalId: 'external-b',
    registrationNumber: 'B-1',
    displayName: null,
    vehicleType: null,
    operationalStatus: 'active',
    fleetName: 'Fleet B',
  }]
  await assert.rejects(() => serviceWith(vehicleStore).service.loadWorkspace('org-a'), /another organization/)

  const assessmentStore = new FakeStore()
  assessmentStore.latest = [makeRecord('org-b', 'vehicle-b')]
  await assert.rejects(
    () => serviceWith(assessmentStore).service.loadLatestAssessments('org-a', ['vehicle-a']),
    /outside the active organization/,
  )
})

test('persists deterministic assessments with explicit manual provenance', async () => {
  const { service, store } = serviceWith()
  const readings: VehicleHealthReadings = {
    engineTemperature: { value: 130, unit: '°C' },
    fuelLevel: { value: 50, unit: '%' },
  }
  const result = await service.recordManualAssessment({
    organizationId: 'org-a',
    vehicleId: 'vehicle-a',
    userId: 'user-a',
    readings,
    thresholds,
    observedAtMs: now,
    assessedAtMs: now,
  })

  assert.equal(result.status, 'persisted')
  assert.equal(store.inserted.length, 1)
  assert.equal(store.inserted[0].organizationId, 'org-a')
  assert.equal(store.inserted[0].vehicleId, 'vehicle-a')
  assert.equal(store.inserted[0].sourceObservationId, null)
  assert.equal(store.inserted[0].assessment.sourceType, 'manual')
  assert.equal(store.inserted[0].assessment.issues[0].confirmation, 'observed')
  assert.equal(store.inserted[0].assessment.recommendations[0].diagnosis, 'not-diagnosed')
})

test('reports source-observation duplicates without replacing prior history', async () => {
  const store = new FakeStore()
  store.duplicate = true
  const { service } = serviceWith(store)
  const result = await service.recordAssessment({
    organizationId: 'org-a',
    vehicleId: 'vehicle-a',
    userId: 'user-a',
    readings: { fuelLevel: { value: 55, unit: '%' } },
    thresholds,
    observedAtMs: now,
    assessedAtMs: now,
    sourceType: 'gps',
    sourceObservationId: 23,
  })
  assert.equal(result.status, 'duplicate')
  assert.equal(store.inserted.length, 1)
  assert.equal(store.inserted[0].sourceObservationId, 23)
})

test('validates required readings and organization threshold ranges before writing', async () => {
  const { service, store } = serviceWith()
  await assert.rejects(() => service.recordManualAssessment({
    organizationId: 'org-a',
    vehicleId: 'vehicle-a',
    userId: 'user-a',
    readings: {},
    thresholds,
    observedAtMs: now,
    assessedAtMs: now,
  }), /at least one/)

  await assert.rejects(() => service.saveThresholds('org-a', 'user-a', {
    ...thresholds,
    engineRpmMin: 4000,
    engineRpmMax: 1000,
  }), /must not exceed/)
  assert.equal(store.inserted.length, 0)
})

test('bounds history pagination and verifies returned organization and vehicle identity', async () => {
  const store = new FakeStore()
  store.history = [makeRecord()]
  const { service } = serviceWith(store)
  const result = await service.loadHistory('org-a', 'vehicle-a', 2)

  assert.equal(result.page, 2)
  assert.equal(result.totalCount, 45)
  assert.deepEqual(store.lastHistoryQuery, {
    organizationId: 'org-a',
    vehicleId: 'vehicle-a',
    offset: VEHICLE_HEALTH_HISTORY_PAGE_SIZE,
    limit: VEHICLE_HEALTH_HISTORY_PAGE_SIZE,
  })

  store.history = [makeRecord('org-b', 'vehicle-b')]
  await assert.rejects(() => service.loadHistory('org-a', 'vehicle-a', 1), /outside the active organization/)
  await assert.rejects(() => service.loadHistory('org-a', 'vehicle-a', 0), /positive integer/)
})
