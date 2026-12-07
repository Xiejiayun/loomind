/**
 * Loomind Standalone Zero-Dependency Read-Only IndexedDB Recovery Script (v2)
 *
 * Usage (Browser DevTools Console on the Loomind origin):
 *   Paste and run this entire script, or invoke `window.__loomindReadOnlyRecover()`.
 *
 * Guarantees:
 * - Strictly opens IndexedDB `loomind-db` / `docs` with a `"readonly"` transaction.
 * - NEVER calls put(), add(), delete(), clear(), or opens any `"readwrite"` transaction.
 * - Exports all `v2:draft:*`, `v2:synced:*`, `v2:corrupt:*`, `v2:migrated:*`, and legacy records.
 */
(function (globalScope) {
  "use strict";

  function bytesToBase64(bytes) {
    var chunks = [];
    var step = 0x8000;
    for (var i = 0; i < bytes.length; i += step) {
      var slice = bytes.subarray(i, Math.min(i + step, bytes.length));
      chunks.push(String.fromCharCode.apply(null, slice));
    }
    var binary = chunks.join("");
    if (typeof btoa === "function") {
      return btoa(binary);
    }
    var NodeBuffer = globalScope && globalScope.Buffer;
    if (NodeBuffer && typeof NodeBuffer.from === "function") {
      return NodeBuffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
    }
    throw new Error("Base64 encoding is unavailable in this environment.");
  }

  function serializeDump(dump, pretty) {
    return JSON.stringify(
      dump,
      function (_key, value) {
        if (value instanceof Uint8Array) {
          return { __type: "Uint8Array", byteLength: value.byteLength, base64: bytesToBase64(value) };
        }
        if (typeof ArrayBuffer !== "undefined") {
          if (value instanceof ArrayBuffer) {
            return { __type: "ArrayBuffer", byteLength: value.byteLength, base64: bytesToBase64(new Uint8Array(value)) };
          }
          if (ArrayBuffer.isView(value)) {
            return {
              __type: value.constructor ? value.constructor.name : "TypedArray",
              byteLength: value.byteLength,
              base64: bytesToBase64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)),
            };
          }
        }
        return value;
      },
      pretty ? 2 : 0,
    );
  }

  function emptyDump(dbName, storeName) {
    return {
      schema: "loomind-readonly-recovery-v1",
      exportedAt: new Date().toISOString(),
      dbName: dbName,
      storeName: storeName,
      counts: { draft: 0, synced: 0, corrupt: 0, migrated: 0, legacy: 0, other: 0 },
      records: { draft: [], synced: [], corrupt: [], migrated: [], legacy: [], other: [] },
    };
  }

  async function loomindReadOnlyRecover(options) {
    var opts = options || {};
    var dbName = opts.dbName || "loomind-db";
    var storeName = opts.storeName || "docs";
    var idb = opts.indexedDB || (globalScope && globalScope.indexedDB);
    if (!idb) {
      throw new Error("IndexedDB is not available in this environment.");
    }

    if (typeof idb.databases === "function") {
      try {
        var existingDbs = await idb.databases();
        if (Array.isArray(existingDbs)) {
          var exists = existingDbs.some(function (info) {
            return info && info.name === dbName;
          });
          if (!exists) {
            return emptyDump(dbName, storeName);
          }
        }
      } catch (_err) {
        // Fall back to open-with-abort guard when databases() is restricted.
      }
    }

    var missingDb = false;
    var db = await new Promise(function (resolve, reject) {
      var req = idb.open(dbName);
      req.onupgradeneeded = function () {
        // Never create a brand-new empty DB or mutate schema in read-only recovery.
        missingDb = true;
        if (req.transaction) {
          try {
            req.transaction.abort();
          } catch (_err) {
            // Ignore abort failure; onerror will handle cleanup.
          }
        }
      };
      req.onblocked = function () {
        reject(new Error("Opening IndexedDB was blocked by another tab or active upgrade."));
      };
      req.onsuccess = function () {
        resolve(req.result);
      };
      req.onerror = function () {
        if (missingDb) {
          resolve(null);
          return;
        }
        reject(req.error || new Error("Failed to open IndexedDB."));
      };
    });

    if (!db) {
      return emptyDump(dbName, storeName);
    }

    try {
      if (!db.objectStoreNames.contains(storeName)) {
        return emptyDump(dbName, storeName);
      }

      var records = { draft: [], synced: [], corrupt: [], migrated: [], legacy: [], other: [] };

      await new Promise(function (resolve, reject) {
        var tx = db.transaction(storeName, "readonly");
        var store = tx.objectStore(storeName);
        var req = store.openCursor();
        tx.onerror = function () {
          reject(tx.error || new Error("Read-only transaction failed."));
        };
        tx.onabort = function () {
          reject(tx.error || new Error("Read-only transaction aborted."));
        };
        req.onsuccess = function () {
          var cursor = req.result;
          if (!cursor) {
            resolve();
            return;
          }
          var key = String(cursor.key);
          var entry = { key: key, value: cursor.value };
          if (key.indexOf("v2:draft:") === 0) records.draft.push(entry);
          else if (key.indexOf("v2:synced:") === 0) records.synced.push(entry);
          else if (key.indexOf("v2:corrupt:") === 0) records.corrupt.push(entry);
          else if (key.indexOf("v2:migrated:") === 0) records.migrated.push(entry);
          else if (key === "active-document" || key.indexOf("google:") === 0) records.legacy.push(entry);
          else records.other.push(entry);
          cursor.continue();
        };
        req.onerror = function () {
          reject(req.error || new Error("Cursor read failed."));
        };
      });

      var dump = {
        schema: "loomind-readonly-recovery-v1",
        exportedAt: new Date().toISOString(),
        dbName: dbName,
        storeName: storeName,
        counts: {
          draft: records.draft.length,
          synced: records.synced.length,
          corrupt: records.corrupt.length,
          migrated: records.migrated.length,
          legacy: records.legacy.length,
          other: records.other.length,
        },
        records: records,
      };

      if (opts.autoDownload !== false && typeof document !== "undefined" && typeof Blob !== "undefined" && typeof URL !== "undefined") {
        var json = serializeDump(dump, opts.pretty !== false);
        var blob = new Blob([json], { type: "application/json;charset=utf-8" });
        var url = URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url;
        a.download = "loomind-idb-recovery-" + Date.now() + ".json";
        a.style.display = "none";
        if (document.body) document.body.appendChild(a);
        a.click();
        if (a.parentNode) a.parentNode.removeChild(a);
        var revokeDelayMs = typeof opts.revokeDelayMs === "number" ? opts.revokeDelayMs : 60000;
        if (typeof setTimeout === "function" && revokeDelayMs > 0) {
          setTimeout(function () {
            URL.revokeObjectURL(url);
          }, revokeDelayMs);
        } else {
          URL.revokeObjectURL(url);
        }
      }

      return dump;
    } finally {
      db.close();
    }
  }

  loomindReadOnlyRecover.serializeDump = serializeDump;

  if (globalScope) {
    globalScope.__loomindReadOnlyRecover = loomindReadOnlyRecover;
  }
  return loomindReadOnlyRecover;
})(typeof globalThis !== "undefined" ? globalThis : window);
