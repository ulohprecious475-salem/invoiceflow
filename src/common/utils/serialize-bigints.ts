export function serializeBigInts(value: any): any {
  if (typeof value === 'bigint') {
    return value.toString();
  }

  // Preserve dates so JSON can format them as ISO strings.
  if (value instanceof Date) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map(serializeBigInts);
  }

  if (value !== null && typeof value === 'object') {
    // Preserve objects such as Prisma Decimal that provide their own JSON format.
    if (typeof value.toJSON === 'function') {
      return value.toJSON();
    }

    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        serializeBigInts(item),
      ]),
    );
  }

  return value;
}