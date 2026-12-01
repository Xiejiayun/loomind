import { transcribeFlux } from "../../worker/deepgram-flux.js";

export default {
  async fetch(_request: Request, env: { UPSTREAM: Fetcher }) {
    const nativeFetch = globalThis.fetch;
    // Test-only routing: the response and both WebSocket endpoints still belong to workerd.
    globalThis.fetch = (input, init) => env.UPSTREAM.fetch(input, init);
    try {
      const text = await transcribeFlux(new Uint8Array(5120).fill(17), "runtime-fixture-key", AbortSignal.timeout(2000));
      return Response.json({ text });
    } finally { globalThis.fetch = nativeFetch; }
  },
};
