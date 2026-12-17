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
  /**
   * Optional flag (`"true"` | `"false"`, defaults to `"false"` — progressive non-blocking mode).
   * When `"false"` (default), Grok media/image search runs in parallel with primary web search and
   * streams imagery onto the generated map incrementally as soon as it arrives (gracefully skipping
   * imagery on timeout/failure). Set `"true"` to require Grok image search to finish before generation.
   */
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
  /** Optional daily AI request limit override for signed-in Free tier accounts without a paid entitlement row (defaults to `AI_PRO_DAILY_LIMIT`). */
  AI_FREE_DAILY_LIMIT?: string;
  /** Optional Resend API key (`re_...`) for transactional share invite emails. */
  RESEND_API_KEY?: string;
  /** Optional verified sender address for transactional emails (e.g. `Loomind <noreply@loomind.jeremyxie.com>`). */
  EMAIL_FROM?: string;
  /** Optional Stripe secret key (`sk_live_...` / `sk_test_...`) for self-serve Checkout & Billing Portal. */
  STRIPE_SECRET_KEY?: string;
  /** Optional Stripe webhook signing secret (`whsec_...`) for Web Crypto HMAC-SHA256 verification. */
  STRIPE_WEBHOOK_SECRET?: string;
  /** Optional Stripe recurring price ID (`price_...`) for Pro subscription checkout. */
  STRIPE_PRO_PRICE_ID?: string;
  /** Optional Stripe recurring price ID (`price_...`) for Team subscription checkout. */
  STRIPE_TEAM_PRICE_ID?: string;
  /** Optional daily AI request limit for Pro subscribers (default 500). */
  AI_PRO_SUBSCRIBER_DAILY_LIMIT?: string;
  /** Optional daily AI request limit for Team subscribers (default 2000). */
  AI_TEAM_DAILY_LIMIT?: string;
}
