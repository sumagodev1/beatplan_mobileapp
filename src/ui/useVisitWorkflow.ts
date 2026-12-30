import { repos, useApp } from '../core/app';
import type { WorkflowDef } from '../core/api/contracts';
import { visitServerFacts, visitWorkflowOf } from '../core/workflow/visitWorkflow';
import { useLocalQuery } from './hooks';

/** P11-M103: the workflow of one visit (null = no visit asked for: the newest). Until the record is read: the newest. */
export function useVisitWorkflow(visitId: string | null): WorkflowDef | null {
  const boot = useApp((s) => s.bootstrap);
  const { data } = useLocalQuery(async () => (visitId ? visitServerFacts(await repos.visits.extras(visitId)) : null), [visitId]);
  return visitWorkflowOf(boot, data);
}
