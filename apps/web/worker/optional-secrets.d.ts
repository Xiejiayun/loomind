interface Env {
  PRO_LLM_BASE_URL?: string;
  PRO_LLM_API_KEY?: string;
  PRO_LLM_API_MODE?: string;
  /** Optional fast model for Stage 1 Intent Routing & search query planning (e.g. `gemini-4-neon`). */
  PRO_ROUTER_MODEL?: string;
  /** Optional dedicated OpenAI-compatible base URL for `PRO_ROUTER_MODEL`; defaults to `PRO_LLM_BASE_URL`. */
  PRO_ROUTER_BASE_URL?: string;
  /** Optional dedicated API key for `PRO_ROUTER_MODEL`; defaults to `PRO_LLM_API_KEY`. */
  PRO_ROUTER_API_KEY?: string;
  /** Optional specialist contrarian/challenger model (e.g. `grok-4.7`) for `critique`, `diverge`, and Multi-Model Council passes. */
  PRO_CRITIC_MODEL?: string;
  /** Optional dedicated OpenAI-compatible base URL for `PRO_CRITIC_MODEL`; defaults to `PRO_LLM_BASE_URL`. */
  PRO_CRITIC_BASE_URL?: string;
  /** Optional dedicated API key for `PRO_CRITIC_MODEL`; defaults to `PRO_LLM_API_KEY`. */
  PRO_CRITIC_API_KEY?: string;
  /** Optional dedicated Grok media/social search model (defaults to `PRO_CRITIC_MODEL` when it looks like a Grok model). */
  PRO_MEDIA_SEARCH_MODEL?: string;
  /** Optional dedicated OpenAI-compatible base URL for Grok media/social search (`web_search` + `enable_image_search` + `x_search`); defaults to `PRO_CRITIC_BASE_URL` or `PRO_LLM_BASE_URL`. */
  PRO_MEDIA_SEARCH_BASE_URL?: string;
  /** Optional dedicated API key for Grok media/social search; defaults to `PRO_CRITIC_API_KEY` or `PRO_LLM_API_KEY`. */
  PRO_MEDIA_SEARCH_API_KEY?: string;
  /** Optional flag (`"true"` | `"false"`, defaults to `"true"` when Grok media search is configured) enforcing fresh image search on every Pro turn. */
  PRO_IMAGE_SEARCH_REQUIRED?: string;
  /** Optional dedicated web search endpoint override (`PRO_SEARCH_MODEL` / `PRO_SEARCH_BASE_URL` / `PRO_SEARCH_API_KEY` / `PRO_SEARCH_TOOL`: `"web_search_preview"` | `"web_search"`). */
  PRO_SEARCH_MODEL?: string;
  PRO_SEARCH_BASE_URL?: string;
  PRO_SEARCH_API_KEY?: string;
  PRO_SEARCH_TOOL?: string;
  /** Optional Cloudflare R2 bucket for compressed content-addressed document, revision, checkpoint, template, and backup storage. */
  CONTENT_BUCKET?: R2Bucket;
  /** Optional Cloudflare KV namespace for zero-D1 public link authorization and instant revocation at the edge. */
  PUBLIC_LINKS_KV?: KVNamespace;
}
