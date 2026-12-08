const hiddenKeys = /^(?:token|password|secret|authorization|wav|bytes|base64|buffer|binary|assetData)$/i;

export const activityText = (value: string, limit = 240) => (value.length > limit ? value.slice(0, limit) + '…' : value);

/** Bounds display copies independently of request or project size. */
export function activityPayload(value: unknown, maxNodes = 180, maxItems = 12): unknown {
  let nodes = 0;
  const copy = (value: unknown, depth: number): unknown => {
    if (++nodes > maxNodes || depth > 5) return '…';
    if (typeof value === 'string') {
      if (value.startsWith('data:') || (value.length > 512 && /^[\w+/=-]+$/.test(value.slice(0, 512))))
        return '编码数据已省略';
      return activityText(value);
    }
    if (value == null || typeof value === 'number' || typeof value === 'boolean') return value;
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value instanceof Blob) return '二进制数据已省略';
    if (Array.isArray(value)) {
      const items = value.slice(0, maxItems).map((item) => copy(item, depth + 1));
      if (value.length > maxItems) items.push('… 另有 ' + (value.length - maxItems) + ' 项');
      return items;
    }
    if (typeof value === 'object') {
      const object = value as Record<string, unknown>;
      const entries: [string, unknown][] = [];
      for (const key in object) {
        if (!Object.hasOwn(object, key)) continue;
        if (entries.length >= maxItems || nodes >= maxNodes) {
          entries.push(['…', '其余字段已省略']);
          break;
        }
        const field = object[key];
        entries.push([
          activityText(key, 100),
          hiddenKeys.test(key) || (key === 'data' && typeof field === 'string') ? '已省略' : copy(field, depth + 1),
        ]);
      }
      return Object.fromEntries(entries);
    }
    return undefined;
  };
  return copy(value, 0);
}
