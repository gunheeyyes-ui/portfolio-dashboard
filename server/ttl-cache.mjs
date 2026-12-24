// Owner of the in-memory TTL cache shared by all market-data fetchers.
const cache = new Map();

export function cacheGet(key, ttlMs) {
  const item = cache.get(key);
  if (!item || Date.now() - item.createdAt > ttlMs) return null;
  return item.value;
}

export function cacheSet(key, value) {
  cache.set(key, { value, createdAt: Date.now() });
  return value;
}

export function clearLiveSnapshotCache() {
  for (const key of cache.keys()) {
    if (
      key === "account-holdings"
      || key === "snapshot-live"
      || key.startsWith("quote:")
      || key.startsWith("investor:")
      || key.startsWith("investor-streak:")
      || key.startsWith("program:")
      || key.startsWith("history:")
      || key.startsWith("execution:")
    ) {
      cache.delete(key);
    }
  }
}
