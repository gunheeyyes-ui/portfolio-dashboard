// Small LRU of finished responses, keyed by the pack they were made from.
// Stores promises, so identical concurrent requests share one computation.
export function createResponseCache({ maxBytes = 8 * 1024 * 1024, maxEntries = 64 } = {}) {
  const entries = new Map();
  const owners = new WeakMap();
  let nextOwner = 0;
  let bytes = 0;

  function prefixOf(owner) {
    if (!owners.has(owner)) owners.set(owner, ++nextOwner);
    return `${owners.get(owner)}|`;
  }

  function remove(id) {
    const entry = entries.get(id);
    if (!entry) return;
    entries.delete(id);
    bytes -= entry.bytes;
  }

  return {
    remember(owner, key, build) {
      const id = prefixOf(owner) + key;
      const known = entries.get(id);
      if (known) {
        entries.delete(id);
        entries.set(id, known);
        return known.promise;
      }
      const entry = { bytes: 0, promise: null };
      entry.promise = Promise.resolve().then(build).then((response) => {
        if (entries.get(id) === entry) {
          entry.bytes = response.json.length + response.gzip.length;
          bytes += entry.bytes;
          for (const [oldest] of entries) {
            if (bytes <= maxBytes && entries.size <= maxEntries) break;
            remove(oldest);
          }
        }
        return response;
      }, (error) => {
        if (entries.get(id) === entry) remove(id);
        throw error;
      });
      entries.set(id, entry);
      return entry.promise;
    },
    drop(owner) {
      const prefix = prefixOf(owner);
      for (const id of [...entries.keys()]) if (id.startsWith(prefix)) remove(id);
    },
    get size() { return entries.size; }
  };
}
