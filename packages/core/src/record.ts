import { createHash } from 'node:crypto';
import { CorruptionError, SchemaError } from './errors.js';

/** 키 이름(UTF-16 코드 유닛 오름차순)으로 정렬하고 공백 없이 직렬화한다. 배열의 순서는 유지한다. */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new SchemaError(`Non-finite number is not allowed in canonical JSON: ${String(value)}`);
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items = Array.from(value, (item, index) => {
      if (item === undefined) {
        throw new SchemaError(`Undefined or sparse array element at index ${index} is not allowed in canonical JSON`);
      }
      return canonicalJson(item);
    });
    return `[${items.join(',')}]`;
  }
  if (typeof value === 'object') {
    const fields = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${fields.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  throw new SchemaError(`Unsupported value type in canonical JSON: ${typeof value}`);
}

/** 레코드의 식별자다. `id`를 뺀 나머지 필드의 정규 JSON에 대한 SHA-256(`ev_<64-hex>`)이다. */
export function recordId(record: Readonly<Record<string, unknown>>): string {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) {
    throw new SchemaError('Record must be a non-null plain object');
  }
  const { id: _id, ...rest } = record;
  return `ev_${createHash('sha256').update(canonicalJson(rest), 'utf8').digest('hex')}`;
}

/** 레코드의 저장된 `id`가 `recordId(record)` 재계산 결과와 일치하는지 검증한다 (`UL-DATA-015`). */
export function verifyRecordId(record: Readonly<Record<string, unknown>>, path?: string): string {
  const expectedId = recordId(record);
  const actualId = typeof record.id === 'string' ? record.id : undefined;
  if (actualId !== expectedId) {
    throw new CorruptionError(
      `Record id mismatch: expected ${expectedId}, got ${actualId ?? '(missing)'}`,
      { expectedId, actualId, path },
    );
  }
  return expectedId;
}
