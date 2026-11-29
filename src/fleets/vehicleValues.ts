export const operationalStatuses = ['active', 'maintenance', 'inactive'] as const

export type OperationalStatus = typeof operationalStatuses[number]

export type VehicleDraft = {
  fleetId: string
  registrationNumber: string
  make: string
  model: string
  vehicleType: string
  operationalStatus: OperationalStatus
}

export type VehicleInsert = {
  organization_id: string
  fleet_id: string
  external_id: string
  registration_number: string
  display_name: string | null
  vehicle_type: string
  make: string | null
  model: string | null
  operational_status: OperationalStatus
}

export function normalizeRegistrationNumber(value: string): string {
  return value.trim().toUpperCase()
}

export function toVehicleInsert(organizationId: string, draft: VehicleDraft): VehicleInsert {
  const registrationNumber = normalizeRegistrationNumber(draft.registrationNumber)
  const make = draft.make.trim()
  const model = draft.model.trim()

  return {
    organization_id: organizationId,
    fleet_id: draft.fleetId,
    external_id: registrationNumber,
    registration_number: registrationNumber,
    display_name: [make, model].filter(Boolean).join(' ') || null,
    vehicle_type: draft.vehicleType.trim(),
    make: make || null,
    model: model || null,
    operational_status: draft.operationalStatus,
  }
}
