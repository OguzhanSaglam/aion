import type { EntityKind, RiskLevel, Role } from './types.ts';

/**
 * Typed action catalog. These are definitions only: this release has no executor, so an approved
 * request records a decision and changes nothing in the target system.
 */
export interface ActionDefinition {
  id: string;
  version: string;
  title: string;
  description: string;
  risk: RiskLevel;
  allowed_target_kinds: EntityKind[];
  input_schema: {
    type: 'object';
    properties: Record<string, { type: 'integer' | 'string' | 'boolean'; description: string; minimum?: number; maximum?: number; maxLength?: number; enum?: string[] }>;
    required: string[];
    additionalProperties: false;
  };
  preconditions: string[];
  dry_run: string;
  timeout_seconds: number;
  rollback: string;
  required_role: Role;
  rate_limit: string;
}

const reason = { type: 'string', description: 'Why this is needed. Stored in the audit trail.', maxLength: 500 } as const;

export const ACTION_CATALOG: readonly ActionDefinition[] = [
  {
    id: 'kubernetes.workload.scale', version: '1', title: 'Scale a workload',
    description: 'Set the replica count of a Deployment or StatefulSet.',
    risk: 'medium', allowed_target_kinds: ['workload', 'inference_server'],
    input_schema: {
      type: 'object',
      properties: { replicas: { type: 'integer', description: 'Desired replica count', minimum: 1, maximum: 50 }, reason },
      required: ['replicas', 'reason'], additionalProperties: false,
    },
    preconditions: ['Target workload was observed in the last 5 minutes', 'Cluster has schedulable capacity for the added replicas'],
    dry_run: 'Compare desired and current replicas; list nodes with free requested resources.',
    timeout_seconds: 300, rollback: 'Set replicas back to the value recorded before the change.',
    required_role: 'approver', rate_limit: '1 per workload per 10 minutes',
  },
  {
    id: 'kubernetes.workload.restart', version: '1', title: 'Rolling restart of a workload',
    description: 'Trigger a rolling restart that respects the workload disruption budget.',
    risk: 'high', allowed_target_kinds: ['workload', 'inference_server'],
    input_schema: { type: 'object', properties: { reason }, required: ['reason'], additionalProperties: false },
    preconditions: ['More than one ready replica, or a maintenance window is confirmed', 'No rollout is already in progress'],
    dry_run: 'List pods that would be replaced and the agent runs currently depending on them.',
    timeout_seconds: 900, rollback: 'A restart cannot be undone. Compensation: roll back to the previous revision.',
    required_role: 'approver', rate_limit: '1 per workload per 30 minutes',
  },
  {
    id: 'kubernetes.node.cordon', version: '1', title: 'Cordon a node',
    description: 'Mark a node unschedulable. Running pods stay where they are.',
    risk: 'medium', allowed_target_kinds: ['node'],
    input_schema: { type: 'object', properties: { reason }, required: ['reason'], additionalProperties: false },
    preconditions: ['Remaining nodes can take new pods'],
    dry_run: 'Show the remaining schedulable nodes.',
    timeout_seconds: 60, rollback: 'Uncordon the node.',
    required_role: 'approver', rate_limit: '1 cordoned node per cluster at a time',
  },
  {
    id: 'incident.annotate', version: '1', title: 'Annotate an incident',
    description: 'Attach an operator note to an incident timeline.',
    risk: 'low', allowed_target_kinds: ['incident'],
    input_schema: { type: 'object', properties: { note: { type: 'string', description: 'Note text', maxLength: 1000 } }, required: ['note'], additionalProperties: false },
    preconditions: [], dry_run: 'Shows the note.', timeout_seconds: 10, rollback: 'Add a correcting note.',
    required_role: 'operator', rate_limit: '30 per hour',
  },
];

export const findAction = (id: string) => ACTION_CATALOG.find((a) => a.id === id);
