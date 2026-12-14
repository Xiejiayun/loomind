export function deleteIndexedKeys(store: IDBObjectStore, keys: string[], match: "exact" | "prefix" = "exact") {
  if (!keys.length) return;
  if (keys.length === 1 && match === "exact") {
    store.delete(keys[0]);
    return;
  }
  const targets = [...new Set(keys)].sort();
  const suffix = match === "prefix" ? "\uffff" : "";
  const range = IDBKeyRange.bound(targets[0], targets[targets.length - 1] + suffix);
  const request = store.openKeyCursor(range);
  let index = 0;
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) return;
    const key = String(cursor.key);
    while (index < targets.length && targets[index] + suffix < key) index++;
    if (index === targets.length) return;
    if (key < targets[index]) {
      cursor.continue(targets[index]);
      return;
    }
    store.delete(cursor.primaryKey);
    if (match === "prefix") cursor.continue();
    else if (++index < targets.length) cursor.continue(targets[index]);
  };
}
