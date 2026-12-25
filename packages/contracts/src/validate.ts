/** Runtime validation against the published JSON Schemas in /schemas. Server-side and tests only. */
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import agentRun from '../../../schemas/agent-run.schema.json' with { type: 'json' };
import entity from '../../../schemas/entity.schema.json' with { type: 'json' };
import investigation from '../../../schemas/investigation-result.schema.json' with { type: 'json' };
import relationship from '../../../schemas/relationship.schema.json' with { type: 'json' };

import type { ActionDefinition } from './catalog.ts';

const ajv = new Ajv2020({ allErrors: true, strict: false });
(addFormats as unknown as (a: Ajv2020) => void)(ajv);

const validators = {
  agentRun: ajv.compile(agentRun),
  entity: ajv.compile(entity),
  relationship: ajv.compile(relationship),
  investigation: ajv.compile(investigation),
};
export type ContractName = keyof typeof validators;

export function contractErrors(name: ContractName, value: unknown): string[] {
  const validate = validators[name];
  if (validate(value)) return [];
  return (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message}`);
}

/** Checks action parameters against the catalog's typed input schema. */
export function inputErrors(action: ActionDefinition, params: unknown): string[] {
  const validate = ajv.compile(action.input_schema);
  if (validate(params)) return [];
  return (validate.errors ?? []).map((e) => `${e.instancePath.slice(1) || 'params'} ${e.message}`);
}
