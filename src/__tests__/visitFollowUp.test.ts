/** P10-B2: follow-up draft → wire, kinds by module, and what the server made of it (task / plan item, adjusted day). */
import { EMPTY_FOLLOW_UP, followUpKinds, followUpResult, followUpWire, requestedFollowUp, FOLLOW_UP_REQUESTED_KEY } from '../core/fieldwork/followUp';

const TODAY = '2026-12-23';
describe('followUpWire', () => {
  it('no kind = nothing sent; a day before today or missing is refused; empty note / unrelated codes are left out', () => {
    expect(followUpWire(EMPTY_FOLLOW_UP, TODAY)).toEqual({ wire: null, errors: {} });
    expect(followUpWire({ ...EMPTY_FOLLOW_UP, kind: 'VISIT' }, TODAY).errors).toEqual({ date: 'followUp.err.date' });
    expect(followUpWire({ ...EMPTY_FOLLOW_UP, kind: 'VISIT', date: '2026-12-22' }, TODAY).errors).toEqual({ date: 'followUp.err.past' });
    expect(followUpWire({ kind: 'VISIT', date: TODAY, note: '  ', purposeCode: 'ORDER', taskCategoryCode: 'X' }, TODAY).wire).toEqual({ kind: 'VISIT', date: TODAY, purposeCode: 'ORDER' });
    expect(followUpWire({ kind: 'TASK', date: '2026-12-30', note: ' call back ', purposeCode: 'ORDER', taskCategoryCode: 'COLLECTION_FOLLOW_UP' }, TODAY).wire)
      .toEqual({ kind: 'TASK', date: '2026-12-30', note: 'call back', taskCategoryCode: 'COLLECTION_FOLLOW_UP' });
    expect(followUpWire({ ...EMPTY_FOLLOW_UP, kind: 'TASK', date: TODAY, note: 'x'.repeat(1001) }, TODAY).errors).toEqual({ note: 'followUp.err.note' });
  });
  it('kinds follow the modules (TASK needs tasks)', () => {
    expect(followUpKinds({ visits: true, tasks: true })).toEqual(['VISIT', 'TASK']);
    expect(followUpKinds({ visits: true, tasks: false })).toEqual(['VISIT']);
    expect(followUpKinds({ visits: false, tasks: false })).toEqual([]);
  });
});

describe('followUpResult', () => {
  const ask = (kind: 'VISIT' | 'TASK', date = '2026-12-24') => requestedFollowUp({ [FOLLOW_UP_REQUESTED_KEY]: { kind, date, at: 'x' } })!;
  const base = { synced: true, visitId: 'v-1', customerId: 'c-1', planItemIds: ['d-1', 'w-1'], tasks: [], items: [], dayOf: (iso: string) => iso.slice(0, 10) };
  const item = (id: string, date: string, over: Record<string, unknown> = {}) => ({ id, date, customerId: 'c-1', originItemId: null, sourceItemId: null, origin: null, visitId: null, ...over });
  it('waiting until the completion is on the server', () => {
    expect(followUpResult(ask('TASK'), { ...base, synced: false })).toEqual({ state: 'WAITING', kind: 'TASK', date: '2026-12-24' });
  });
  it('TASK: the task for this visit; its due day tells an adjusted date', () => {
    const tasks = [{ id: 't-9', visitId: 'v-2', dueAt: '2026-12-24T18:29:00Z' }, { id: 't-1', visitId: 'v-1', dueAt: '2026-12-25T18:29:00Z' }];
    expect(followUpResult(ask('TASK'), { ...base, tasks })).toEqual({ state: 'CREATED', kind: 'TASK', date: '2026-12-25', requested: '2026-12-24', adjusted: true, recordId: 't-1' });
    expect(followUpResult(ask('TASK', '2026-12-25'), { ...base, tasks })).toMatchObject({ adjusted: false });
    expect(followUpResult(ask('TASK'), { ...base, tasks: [tasks[0]!] })).toEqual({ state: 'NOT_ON_PHONE', kind: 'TASK', date: '2026-12-24' });
  });
  it('VISIT: the item chained to this visit plan item wins; else the next FOLLOW_UP item of the customer on / after the day', () => {
    const items = [item('x-0', '2026-12-20', { originItemId: 'w-1' }), item('x-1', '2026-12-26', { originItemId: 'w-1' }), item('x-2', '2026-12-24', { customerId: 'c-1' })];
    expect(followUpResult(ask('VISIT'), { ...base, items })).toMatchObject({ state: 'CREATED', recordId: 'x-1', date: '2026-12-26', adjusted: true });
    // review 2 #5: an ordinary (recurring) visit of the same customer is never taken for the follow-up
    expect(followUpResult(ask('VISIT'), { ...base, planItemIds: [], items })).toMatchObject({ state: 'NOT_ON_PHONE' });
    const marked = [...items, item('x-3', '2026-12-25', { customerId: 'c-1', source: 'FOLLOW_UP' })];
    expect(followUpResult(ask('VISIT'), { ...base, planItemIds: [], items: marked })).toMatchObject({ recordId: 'x-3', adjusted: true });
    expect(followUpResult(ask('VISIT'), { ...base, planItemIds: [], items: [item('y', '2026-12-24', { customerId: 'c-2' })] })).toMatchObject({ state: 'NOT_ON_PHONE' });
  });
  it('a stored request that is not one reads as none', () => {
    expect(requestedFollowUp({ [FOLLOW_UP_REQUESTED_KEY]: { kind: 'OTHER', date: TODAY } })).toBeNull();
    expect(requestedFollowUp({})).toBeNull();
  });
});
