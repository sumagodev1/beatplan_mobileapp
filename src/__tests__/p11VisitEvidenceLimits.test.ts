/**
 * P11-C49 part B (server 71d5333): one visit action names at most 10 photos and 5 documents (VisitActionPayload;
 * contractDrift checks the numbers). A rule asking for more photos is capped, so the phone never asks for what the
 * server would refuse as a whole action.
 */
import { VISIT_ACTION_MAX_DOCUMENTS, VISIT_ACTION_MAX_PHOTOS, visitRequirementsFor, visitRequirementsOf } from '../core/fieldwork/visitRequirements';

describe('visit evidence limits', () => {
  it('are the server numbers', () => {
    expect([VISIT_ACTION_MAX_PHOTOS, VISIT_ACTION_MAX_DOCUMENTS]).toEqual([10, 5]);
  });

  it('a purpose asking for more photos than one action can carry asks for the most it can', () => {
    expect(visitRequirementsOf({}, { photoMin: 15 }).photoMin).toBe(10);
    expect(visitRequirementsOf({}, { photoMin: 10 }).photoMin).toBe(10);
    expect(visitRequirementsOf({}, { photoMin: 3 }).photoMin).toBe(3);
    expect(visitRequirementsOf({ photoRequired: true }, null).photoMin).toBe(1);
    const rules = { purposes: [{ code: 'AUDIT', photoMin: 40, signatureRequired: null, minDurationMin: null }] };
    expect(visitRequirementsFor(rules as never, 'AUDIT', { policy: {} }).photoMin).toBe(10);
  });
});
