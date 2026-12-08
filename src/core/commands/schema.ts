import { requireEdit } from '../session/origin';

export interface JsonSchema {
  description?: string;
  type?: 'object' | 'array' | 'number' | 'integer' | 'string' | 'boolean';
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: JsonSchema;
  maxItems?: number;
  minItems?: number;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  minLength?: number;
  anyOf?: readonly JsonSchema[];
  enum?: readonly (string | number)[];
  pattern?: string;
}
type Spec<T> = JsonSchema & { readonly _type?: T };
type Value<T> = T extends Spec<infer V> ? V : never;
type Fields = Record<string, Spec<unknown>>;
type Args<R extends Fields, O extends Fields> = { [K in keyof R]: Value<R[K]> } & { [K in keyof O]?: Value<O[K]> };
export const str = (maxLength = 1024, minLength = 1): Spec<string> => ({ type: 'string', minLength, maxLength });
export const id = str(256);
export const num = (minimum: number, maximum: number, integer = false): Spec<number> => ({
  type: integer ? 'integer' : 'number',
  minimum,
  maximum,
});
export const bool: Spec<boolean> = { type: 'boolean' };
export const one = <const T extends readonly (string | number)[]>(...values: T): Spec<T[number]> => ({ enum: values });
export const list = <T>(items: Spec<T>, maxItems = 5000, minItems = 1): Spec<T[]> => ({
  type: 'array',
  items,
  minItems,
  maxItems,
});
export function obj<R extends Fields, O extends Fields = Record<never, never>>(required: R, optional?: O): Spec<Args<R, O>> {
  return {
    type: 'object',
    properties: { ...required, ...optional },
    required: Object.keys(required),
    additionalProperties: false,
  };
}
export const union = <A extends readonly Spec<unknown>[]>(...anyOf: A): Spec<Value<A[number]>> => ({ anyOf });
export function validateArgs(schema: JsonSchema, value: unknown, key = 'args'): void {
  const check = (ok: unknown) => requireEdit(ok, 'VALIDATION_FAILED', '无效参数 ' + key + (schema.anyOf && schema.description ? '。' + schema.description : ''));
  if (schema.anyOf) {
    for (const option of schema.anyOf) {
      try {
        validateArgs(option, value, key);
        return;
      } catch {}
    }
    check(false);
    return;
  }
  if (schema.enum) {
    check(schema.enum.some((item) => item === value));
    return;
  }
  switch (schema.type) {
    case 'object': {
      check(value && typeof value === 'object' && !Array.isArray(value));
      const fields = value as Record<string, unknown>;
      for (const name of schema.required ?? []) check(Object.hasOwn(fields, name));
      for (const [name, item] of Object.entries(fields)) {
        check(Object.hasOwn(schema.properties!, name));
        validateArgs(schema.properties![name], item, key + '.' + name);
      }
      break;
    }
    case 'array': {
      requireEdit(Array.isArray(value), 'VALIDATION_FAILED', key + ' 必须是数组');
      requireEdit(value.length <= schema.maxItems!, 'LIMIT_EXCEEDED', key + ' 超过单次上限');
      check(value.length >= (schema.minItems ?? 0));
      value.forEach((item, i) => validateArgs(schema.items!, item, key + '[' + i + ']'));
      break;
    }
    case 'number':
    case 'integer':
      check(
        typeof value === 'number' &&
          Number.isFinite(value) &&
          value >= schema.minimum! &&
          value <= schema.maximum! &&
          (schema.type !== 'integer' || Number.isSafeInteger(value)),
      );
      break;
    case 'string':
      check(
        typeof value === 'string' &&
          value.length >= (schema.minLength ?? 0) &&
          value.length <= schema.maxLength! &&
          (!schema.pattern || new RegExp(schema.pattern).test(value)),
      );
      break;
    case 'boolean':
      check(typeof value === 'boolean');
      break;
  }
}
export type { Spec };
