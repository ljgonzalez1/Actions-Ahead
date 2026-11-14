import { STEP_KEY_MAX } from '@plan/config';
import { FORMAT_VERSION, ROOT_SPEC, type Spec } from './spec.ts';

/** JSON Schema (draft-07) generated from the specification: autocompletion and validation in editors */

type Json = { [k: string]: unknown };

const BOOL_LIKE: Json = { anyOf: [{ type: 'boolean' }, { type: 'string', enum: ['yes', 'no', 'true', 'false'] }] };

const REQ_OBJECT: Json = {
  type: 'object',
  properties: {
    step: { type: 'string', description: 'Step (or DECISION=«Option»)' },
    label: { type: 'string', description: 'Text drawn on the edge' },
    style: { type: 'string', enum: ['normal', 'critical'] },
    at_least: { type: 'string', description: 'Partial amount required, without completing the entire step' },
    paid_at_least: { type: 'string', description: 'Confirmed amount paid, not merely reserved' },
    all: { $ref: '#/definitions/req' },
    any: { type: 'array', items: { $ref: '#/definitions/req' } },
  },
  additionalProperties: false,
};

function toSchema(spec: Spec, root = false): Json {
  const d = { description: spec.desc };
  switch (spec.kind) {
    case 'string':
      return { ...d, type: 'string', ...(spec.enum ? { enum: [...spec.enum] } : {}), ...(spec.examples ? { examples: [...spec.examples] } : {}), ...(spec.pattern ? { pattern: spec.pattern } : {}) };
    case 'number':
      return { ...d, type: spec.integer ? 'integer' : 'number', ...(spec.min !== undefined ? { minimum: spec.min } : {}), ...(spec.max !== undefined ? { maximum: spec.max } : {}) };
    case 'boolean':
      return { ...d, ...BOOL_LIKE };
    case 'date':
      return {
        ...d,
        anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, description: 'List: the first date that can be computed is used' }],
        ...(spec.examples ? { examples: [...spec.examples] } : {}),
      };
    case 'duration':
      return { ...d, anyOf: [{ type: 'string' }, { type: 'number', description: 'Days' }], ...(spec.examples ? { examples: [...spec.examples] } : {}) };
    case 'req':
      return { ...d, anyOf: [{ type: 'string' }, { type: 'null' }, { type: 'array', items: { $ref: '#/definitions/req' } }, REQ_OBJECT], ...(spec.examples ? { examples: [...spec.examples] } : {}) };
    case 'uid':
      return { ...d, type: 'string', pattern: '^[A-Za-z0-9]{64}$' };
    case 'id':
      return { ...d, type: 'string', pattern: `^[A-Za-z][A-Za-z0-9_]{0,${STEP_KEY_MAX - 1}}$` };
    case 'idList':
      return { ...d, anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] };
    case 'object':
      return {
        ...d,
        type: 'object',
        properties: Object.fromEntries(Object.entries(spec.fields).map(([k, v]) => [k, toSchema(v)])),
        ...(spec.required?.length ? { required: [...spec.required] } : {}),
        additionalProperties: false,
        ...(root ? { patternProperties: { '^(x-|_)': {} } } : {}),
      };
    case 'list':
      return { ...d, type: 'array', items: toSchema(spec.of) };
    case 'map':
      return { ...d, type: 'object', additionalProperties: toSchema(spec.of) };
    case 'union':
      return { ...d, anyOf: spec.of.map((s) => toSchema(s)) };
    case 'any':
      return { ...d };
  }
}

export function buildJsonSchema(): Json {
  return {
    $schema: 'http://json-schema.org/draft-07/schema#',
    $id: 'https://action-plan.local/tasks.schema.json',
    title: `Action Plan · tasks.yaml (format ${FORMAT_VERSION})`,
    ...toSchema(ROOT_SPEC, true),
    dependencies: { part: ['end_part'], end_part: ['part'] },
    definitions: { req: { description: 'Requirement: text, list (all) or object {all | any | step}', anyOf: [{ type: 'string' }, { type: 'null' }, { type: 'array', items: { $ref: '#/definitions/req' } }, REQ_OBJECT] } },
  };
}
