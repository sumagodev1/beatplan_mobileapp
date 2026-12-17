import { availableActions, canTransition, label, nextStateFor, stateOf } from '../core/workflow/workflow';
import { demoBootstrap } from '../core/api/mockData';

const wf = demoBootstrap.workflows.visit;
describe('workflow helpers (statuses are tenant data, not code)', () => {
  it('resolves transitions by action', () => {
    expect(nextStateFor(wf, 'PLANNED', 'check_in')).toBe('IN_PROGRESS');
    expect(nextStateFor(wf, 'PLANNED', 'complete')).toBeNull();
    expect(availableActions(wf, 'PLANNED').sort()).toEqual(['cancel', 'check_in', 'mark_missed', 'request_reschedule']);
    expect(availableActions(wf, 'COMPLETED')).toEqual([]);
  });
  it('validates transitions', () => {
    expect(canTransition(wf, 'IN_PROGRESS', 'COMPLETED', 'complete')).toBe(true);
    expect(canTransition(wf, 'IN_PROGRESS', 'COMPLETED', 'check_in')).toBe(false);
    expect(canTransition(wf, 'PLANNED', 'COMPLETED')).toBe(false);
  });
  it('labels in the user language with English fallback', () => {
    expect(label(stateOf(wf, 'MISSED')?.labels, 'mr')).toBe('चुकलेली');
    expect(label({ en: 'X' }, 'hi')).toBe('X');
    expect(label(undefined, 'en', 'fallback')).toBe('fallback');
  });
});
