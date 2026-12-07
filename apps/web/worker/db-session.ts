export type DbClient = Pick<D1Database, "prepare" | "batch">;

export const DB_BOOKMARK_HEADER = "X-Loomind-DB-Bookmark";

const BOOKMARK_RE = /^[A-Za-z0-9._:-]{1,128}$/;

export interface RequestDbScope {
  env: Env;
  getSession(): D1DatabaseSession | null;
}

/**
 * Lazily opens a D1 Read Replication session bound to the incoming request's bookmark
 * only when a handler actually accesses `env.DB`. Routes served completely from JWT cookies,
 * Workers KV, R2, or Edge Cache pay zero D1 session initialization overhead.
 *
 * Read requests start at the client's last bookmark (or `"first-unconstrained"`) so
 * they can hit the nearest regional replica while guaranteeing Read-Your-Writes causality.
 * Write requests pin to `"first-primary"` to avoid an unnecessary replica hop.
 */
export function getRawDatabase(env: Env): D1Database | undefined {
  return (env as Env & { __RAW_DB__?: D1Database }).__RAW_DB__ ?? env.DB;
}

export function createRequestDbScope(request: Request, env: Env): RequestDbScope {
  let initialized = false;
  let session: D1DatabaseSession | null = null;
  let resolvedDb: DbClient | undefined;

  const resolve = (): DbClient | undefined => {
    if (initialized) return resolvedDb;
    initialized = true;
    const rawDb = env.DB;
    if (!rawDb) {
      resolvedDb = undefined;
      return undefined;
    }
    if (typeof rawDb.withSession !== "function") {
      resolvedDb = rawDb;
      return resolvedDb;
    }
    const rawBookmark = request.headers.get(DB_BOOKMARK_HEADER)?.trim() ?? "";
    const isReadOnly = request.method === "GET" || request.method === "HEAD";
    const constraint = isReadOnly
      ? (rawBookmark && BOOKMARK_RE.test(rawBookmark) ? rawBookmark : "first-unconstrained")
      : "first-primary";
    session = rawDb.withSession(constraint);
    resolvedDb = session;
    return resolvedDb;
  };

  const scopedEnv = new Proxy(env, {
    get(target, prop, receiver) {
      if (prop === "__RAW_DB__") return target.DB;
      if (prop === "DB") return resolve();
      return Reflect.get(target, prop, receiver);
    },
  });

  return {
    env: scopedEnv,
    getSession: () => session,
  };
}

export function attachSessionBookmark(response: Response, session: D1DatabaseSession | null): Response {
  if (!session) return response;
  try {
    const bookmark = session.getBookmark();
    if (!bookmark) return response;
    const next = new Response(response.body, response);
    next.headers.set(DB_BOOKMARK_HEADER, bookmark);
    return next;
  } catch {
    return response;
  }
}
