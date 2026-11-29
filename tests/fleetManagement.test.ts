import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeRegistrationNumber, toVehicleInsert } from '../src/fleets/vehicleValues.ts'

test('normalizes registration numbers without changing internal formatting', () => {
  assert.equal(normalizeRegistrationNumber('  ab 123-cd  '), 'AB 123-CD')
})

test('maps a vehicle draft to the existing vehicle record fields', () => {
  assert.deepEqual(toVehicleInsert('org-1', {
    fleetId: 'fleet-1',
    registrationNumber: ' ab-123 ',
    make: ' Northstar ',
    model: ' Van ',
    vehicleType: 'Van',
    operationalStatus: 'maintenance',
  }), {
    organization_id: 'org-1',
    fleet_id: 'fleet-1',
    external_id: 'AB-123',
    registration_number: 'AB-123',
    display_name: 'Northstar Van',
    vehicle_type: 'Van',
    make: 'Northstar',
    model: 'Van',
    operational_status: 'maintenance',
  })
})
