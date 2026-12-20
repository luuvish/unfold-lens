import { createHash } from 'node:crypto';

/** 키 이름순으로 정렬하고 공백 없이 적는다. 배열의 순서는 그대로 둔다. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const fields = Object.entries(value).filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : 1));
    return `{${fields.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** 레코드의 식별자다. `id`를 뺀 나머지 필드의 정규 JSON에 대한 SHA-256이다. */
export function recordId(record: Readonly<Record<string, unknown>>): string {
  const { id: _id, ...rest } = record;
  return `ev_${createHash('sha256').update(canonical(rest)).digest('hex')}`;
}
