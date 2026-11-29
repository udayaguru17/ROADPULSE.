import assert from 'node:assert/strict'
import test from 'node:test'
import { createOrganizationSlug } from '../src/organizations/organizationSlug.ts'

test('creates a normalized slug from an organization name', () => {
  assert.equal(createOrganizationSlug('  São Paulo Logistics, Inc.  '), 'sao-paulo-logistics-inc')
})

test('returns an empty slug when a name has no ASCII letters or numbers', () => {
  assert.equal(createOrganizationSlug('東京'), '')
})
