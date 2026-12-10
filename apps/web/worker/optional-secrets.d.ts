interface Env {
  TAVILY_API_KEY?: string;
  PRO_LLM_BASE_URL?: string;
  PRO_LLM_API_KEY?: string;
  PRO_LLM_API_MODE?: string;
  /** Optional fast/cheap model for Stage 1 Intent Routing & search query planning; falls back to PRO_LLM_MODEL when unset. */
  PRO_ROUTER_MODEL?: string;
  /** Optional specialist contrarian/challenger model (e.g. grok-4.7) for `critique`, `diverge`, and Multi-Model Council passes. */
  PRO_CRITIC_MODEL?: string;
  /** Optional dedicated OpenAI-compatible base URL for `PRO_CRITIC_MODEL`; defaults to `PRO_LLM_BASE_URL`. */
  PRO_CRITIC_BASE_URL?: string;
  /** Optional dedicated API key for `PRO_CRITIC_MODEL`; defaults to `PRO_LLM_API_KEY`. */
  PRO_CRITIC_API_KEY?: string;
  /** Optional Azure AI Foundry / Azure OpenAI Responses endpoint with Grounding with Bing Search. */
  AZURE_BING_GROUNDING_ENDPOINT?: string;
  /** API key for Azure AI Foundry / Bing Grounding endpoint (`api-key` header). */
  AZURE_BING_GROUNDING_API_KEY?: string;
  /** Optional model/deployment name for Azure Bing Grounding Responses calls. */
  AZURE_BING_GROUNDING_MODEL?: string;
  /** Optional Azure Foundry Bing Grounding connection ID (when using Foundry grounding tool format). */
  AZURE_BING_CONNECTION_ID?: string;
  /** Optional Azure OpenAI / Foundry api-version query parameter. */
  AZURE_BING_API_VERSION?: string;
  /** Optional web reader base URL (e.g. https://r.jina.ai) for top-N page content extraction in deep research mode. */
  WEB_READER_BASE_URL?: string;
  /** Optional bearer token for `WEB_READER_BASE_URL`. */
  WEB_READER_API_KEY?: string;
  /** Optional Azure Document Intelligence endpoint (e.g. https://<name>.cognitiveservices.azure.com) for PDF/image layout parsing. */
  AZURE_DOC_INTEL_ENDPOINT?: string;
  /** API key for Azure Document Intelligence (`Ocp-Apim-Subscription-Key`). */
  AZURE_DOC_INTEL_API_KEY?: string;
  /** Optional Azure Document Intelligence model ID (defaults to `prebuilt-layout`). */
  AZURE_DOC_INTEL_MODEL?: string;
  /** Optional Azure OpenAI / OpenAI-compatible embeddings endpoint for hybrid semantic cross-map search. */
  AZURE_EMBEDDING_ENDPOINT?: string;
  /** API key for `AZURE_EMBEDDING_ENDPOINT`. */
  AZURE_EMBEDDING_API_KEY?: string;
  /** Optional embedding model/deployment name (defaults to `text-embedding-3-small`). */
  AZURE_EMBEDDING_MODEL?: string;
  /** Optional Cloudflare R2 bucket for compressed content-addressed document, revision, checkpoint, template, and backup storage. */
  CONTENT_BUCKET?: R2Bucket;
  /** Optional Cloudflare KV namespace for zero-D1 public link authorization and instant revocation at the edge. */
  PUBLIC_LINKS_KV?: KVNamespace;
}
