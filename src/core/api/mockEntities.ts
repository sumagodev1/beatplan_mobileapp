/**
 * PHASE10 §3.4 / §11.2 — demo custom records for the mock server: the "Asset" entity of the Phase 6 exit test (same
 * schema / workflow as beatplan_back test/e2e/asset-entity-mobile.e2e-spec.ts, `mobileOffline: true`, approval rule
 * `purchaseValue > 50 000` on submit) and one standalone custom form. Configuration data only: the app has no code
 * for "asset" — it renders whatever entity / form the server publishes.
 */
const L = (en: string, hi?: string, mr?: string) => ({ en, hi: hi ?? en, mr: mr ?? en });

export const ASSET_MOBILE_WORKFLOW = {
  key: 'asset_mobile',
  version: 1,
  states: [
    { code: 'DRAFT', category: 'OPEN', labels: L('Draft', 'ड्राफ़्ट', 'मसुदा'), initial: true },
    { code: 'SUBMITTED', category: 'IN_PROGRESS', labels: L('Submitted', 'जमा किया', 'सादर केले') },
    { code: 'APPROVED', category: 'DONE', labels: L('Approved', 'स्वीकृत', 'मंजूर'), terminal: true },
  ],
  transitions: [
    { from: 'DRAFT', to: 'SUBMITTED', action: 'submit', labels: L('Submit', 'जमा करें', 'सादर करा') },
    { from: 'SUBMITTED', to: 'APPROVED', action: 'approve', labels: L('Approve', 'स्वीकृत करें', 'मंजूर करा') },
  ],
};

export const ASSET_MOBILE_SCHEMA = {
  schemaVersion: 1,
  fields: [
    { key: 'name', type: 'text', labels: L('Name', 'नाम', 'नाव'), required: true, maxLength: 120 },
    { key: 'quantity', type: 'number', labels: L('Quantity', 'मात्रा', 'प्रमाण'), required: true, min: 1 },
    { key: 'purchaseValue', type: 'currency', labels: L('Purchase value', 'ख़रीद मूल्य', 'खरेदी किंमत'), required: true, min: 0, step: 0.01 },
    { key: 'purchasedOn', type: 'date', labels: L('Purchased on', 'ख़रीद तिथि', 'खरेदी दिनांक') },
    { key: 'category', type: 'dropdown', labels: L('Category', 'श्रेणी', 'वर्ग'), options: 'master:customer_category' },
    { key: 'photo', type: 'photo', labels: L('Photo', 'फ़ोटो', 'फोटो'), maxFiles: 2 },
    { key: 'signature', type: 'signature', labels: L('Signature', 'हस्ताक्षर', 'स्वाक्षरी') },
    { key: 'location', type: 'geo', labels: L('Location', 'स्थान', 'ठिकाण') },
    { key: 'serial', type: 'qr', labels: L('Serial', 'सीरियल', 'सिरियल'), required: true },
    {
      key: 'parts', type: 'repeat', labels: L('Parts', 'पुर्ज़े', 'भाग'), maxRows: 10,
      fields: [
        { key: 'sku', type: 'text', labels: L('SKU'), required: true },
        { key: 'cost', type: 'currency', labels: L('Cost', 'लागत', 'खर्च'), min: 0 },
      ],
    },
    { key: 'total', type: 'calculated', labels: L('Total', 'कुल', 'एकूण'), expression: { '*': [{ var: 'quantity' }, { var: 'purchaseValue' }] }, step: 0.01 },
  ],
};

/** `GET /entities` row of the Asset entity (PublishedEntity). */
export const MOCK_ASSET_ENTITY = {
  key: 'asset',
  labels: L('Asset', 'संपत्ति', 'मालमत्ता'),
  pluralLabels: L('Assets', 'संपत्तियाँ', 'मालमत्ता'),
  icon: null,
  version: 1,
  definition: { schema: ASSET_MOBILE_SCHEMA, titleTemplate: '{serial} – {name}', searchFields: ['name', 'serial'], listColumns: ['name', 'serial', 'purchaseValue'], workflowKey: 'asset_mobile', ownerMode: 'CREATOR', mobileOffline: true },
  can: { view: true, create: true, update: true, delete: false, export: false, import: false },
  workflow: ASSET_MOBILE_WORKFLOW,
};
/** Approval rule of the demo (data): submit above this purchase value waits for the manager. */
export const MOCK_ASSET_APPROVAL = { action: 'submit', field: 'purchaseValue', above: 50_000 };

/** A standalone custom form (purpose `custom`): every newer phone field type in one place. */
export const MOCK_SURVEY_FORM = {
  key: 'site_survey',
  version: 1,
  labels: L('Site survey', 'साइट सर्वे', 'साइट सर्वेक्षण'),
  description: L('Shelf and display check', 'शेल्फ़ और डिस्प्ले जाँच', 'शेल्फ व डिस्प्ले तपासणी'),
  purpose: 'custom',
  entityKey: null,
  publishedAt: '2026-12-01T00:00:00.000Z',
  schema: {
    schemaVersion: 1,
    fields: [
      { key: 'visitedAt', type: 'datetime', labels: L('Visited at', 'विज़िट समय', 'भेट वेळ'), required: true },
      { key: 'shelf', type: 'photo', labels: L('Shelf photos', 'शेल्फ़ फ़ोटो', 'शेल्फ फोटो'), required: true, maxFiles: 3 },
      { key: 'invoice', type: 'file', labels: L('Invoice', 'चालान', 'बीजक') },
      { key: 'where', type: 'geo', labels: L('Location', 'स्थान', 'ठिकाण') },
      { key: 'code', type: 'qr', labels: L('Display code', 'डिस्प्ले कोड', 'डिस्प्ले कोड') },
      { key: 'notes', type: 'longtext', labels: L('Notes', 'टिप्पणी', 'नोंदी') },
    ],
  },
};

/** Value of a published entity's title template (`{field}` placeholders). */
export function fillTitle(template: string | undefined, data: Record<string, unknown>): string {
  if (!template) return '';
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_m, k: string) => (data[k] == null ? '' : String(data[k]))).trim();
}
