import type { EntityKind, EntityStatus, MetricPoint, RelationshipType, ResolutionMethod } from './types.ts';

/** Every adapter ships one of these; the Integrations screen shows it unedited. */
export interface AdapterManifest {
  type: string;
  title: string;
  version: string;
  mode: 'push' | 'poll' | 'query';
  read_only: true;
  supported: string;
  required_permissions: string[];
  data_collected: string[];
  default_interval_seconds: number | null;
  retry: string;
  limitations: string[];
}

/** An entity as an adapter saw it. The registry resolves it to a stable Toagis XV id by (kind, natural_key). */
export interface EntityObservation {
  kind: EntityKind;
  natural_key: string;
  name: string;
  status: EntityStatus;
  source_status?: string;
  external_ids?: Record<string, string>;
  labels?: Record<string, string | number | boolean>;
  attributes?: Record<string, unknown>;
  first_seen_at?: Date;
  project_id?: string | null;
}

/**
 * Refers to an entity either by its key or by source-native ids. A `match` that finds no entity, or
 * more than one live entity, is left unresolved and counted; it is never guessed.
 */
export type EntityKey =
  | { kind: EntityKind; natural_key: string }
  | { kind: EntityKind; match: Record<string, string> };

/** Network names under which a workload can be reached, used to tie observed endpoints to workloads. */
export interface ServiceTarget {
  addresses: string[];
  workload: EntityKey;
  /** When the service came into existence at the source. */
  since: Date;
  evidence_ref: string;
}

export interface EdgeObservation {
  from: EntityKey;
  to: EntityKey;
  type: RelationshipType;
  valid_from: Date;
  valid_to?: Date | null;
  confidence: number;
  resolution_method: ResolutionMethod;
  evidence_refs: string[];
  attributes?: Record<string, unknown>;
}

export interface ChangeObservation {
  key: string;
  at: Date;
  type: 'deployment' | 'restart' | 'node_condition' | 'lifecycle';
  entity: EntityKey;
  message: string;
}

export interface InventorySnapshot {
  observed_at: Date;
  entities: EntityObservation[];
  edges: EdgeObservation[];
  changes: ChangeObservation[];
  services?: ServiceTarget[];
  /**
   * Kinds for which this snapshot is a complete listing within `scope`. Previously seen entities
   * that are absent are marked terminated and their active edges from this source are closed.
   */
  complete_kinds: EntityKind[];
  scope: string;
}

export interface InventoryAdapter {
  manifest: AdapterManifest;
  collect(now: Date): Promise<InventorySnapshot>;
  /** Seconds between collections. */
  intervalSeconds: number;
}

export interface MetricsBackend {
  readonly source: string;
  readonly simulated: boolean;
  queryRange(query: string, from: Date, to: Date, stepSeconds: number): Promise<{ labels: Record<string, string>; points: MetricPoint[] }[]>;
  queryInstant(query: string, at: Date): Promise<{ labels: Record<string, string>; value: number; at: number }[]>;
}

/** Turns a failed connection into words an operator can act on. */
export function networkReason(e: unknown): string {
  const err = e as { name?: string; code?: string; cause?: { code?: string; message?: string } };
  const code = err.code ?? err.cause?.code ?? '';
  if (err.name === 'TimeoutError' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return 'it did not answer in time';
  if (code === 'ECONNREFUSED') return 'the connection was refused';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'its name could not be resolved';
  if (code === 'ECONNRESET' || code === 'EPIPE') return 'it closed the connection';
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ISSUER/.test(code)) return 'its certificate is not trusted';
  return code || err.name || 'unknown error';
}
