/** Simulator report 1, F10: a comment waiting for a decision is counted in the Sync centre (it said 0 everywhere). */
import { syncTabCounts } from '../ui/syncGroups';

const none = { queue: [], conflicts: [], failed: [], hold: [] };
const noFiles = { pending: 0, failed: 0, missing: 0, held: 0 };

it('waiting comments count in the queue, refused and unconfirmed ones as issues, sent ones not at all', () => {
  const comments = [{ state: 'WAITING' }, { state: 'UNCONFIRMED' }, { state: 'FAILED' }, { state: 'SENT' }, { state: 'UNCONFIRMED' }];
  expect(syncTabCounts(none, noFiles, comments)).toEqual({ queue: 1, conflicts: 0, failed: 3, hold: 0 });
});
it('without comments the counts are as before', () => {
  expect(syncTabCounts({ ...none, queue: [1, 2] }, { pending: 3, failed: 1, missing: 1, held: 1 })).toEqual({ queue: 4, conflicts: 0, failed: 2, hold: 1 });
});
