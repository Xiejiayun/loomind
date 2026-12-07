interface Env {
  TAVILY_API_KEY?: string;
  PRO_LLM_BASE_URL?: string;
  PRO_LLM_API_KEY?: string;
  PRO_LLM_API_MODE?: string;
  /** Optional fast/cheap model for Stage 1 Intent Routing; falls back to PRO_LLM_MODEL when unset. */
  PRO_ROUTER_MODEL?: string;
  /** Optional Cloudflare R2 bucket for compressed content-addressed document, revision, checkpoint, template, and backup storage. */
  CONTENT_BUCKET?: R2Bucket;
  /** Optional Cloudflare KV namespace for zero-D1 public link authorization and instant revocation at the edge. */
  PUBLIC_LINKS_KV?: KVNamespace;
}
