/** PHASE10 §3.4: the Asset entity of the Phase 6 exit test (same as beatplan_back test/e2e/asset-entity-mobile.e2e-spec.ts). */
export { ASSET_MOBILE_SCHEMA, ASSET_MOBILE_WORKFLOW, MOCK_ASSET_APPROVAL, MOCK_ASSET_ENTITY, MOCK_SURVEY_FORM } from '../core/api/mockEntities';

/** A complete, valid Asset (file ids are what the capture pipeline produces). */
export const VALID_ASSET = {
  name: 'Drill',
  quantity: 2,
  purchaseValue: 1500,
  purchasedOn: '2026-12-01',
  category: 'A',
  photo: ['00000000-0000-4000-8000-000000000001'],
  signature: '00000000-0000-4000-8000-000000000002',
  location: { lat: 19.99, lng: 73.78, accuracy: 12, capturedAt: '2026-12-21T09:00:00.000Z' },
  serial: 'SN-1',
  parts: [{ sku: 'BIT-6', cost: 50 }],
};
