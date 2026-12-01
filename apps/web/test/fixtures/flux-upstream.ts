/** Native protocol fixture, deliberately isolated from all external providers. */
export default {
  fetch(request: Request) {
    const url = new URL(request.url);
    if (url.origin !== "https://api.deepgram.com" || url.pathname !== "/v2/listen" ||
        url.searchParams.get("model") !== "flux-general-multi" ||
        request.headers.get("Authorization") !== "Token runtime-fixture-key" ||
        request.headers.get("Upgrade") !== "websocket") return new Response("Bad fixture request", { status: 400 });
    const pair = new WebSocketPair();
    const server = pair[1];
    server.binaryType = "arraybuffer";
    server.accept();
    let bytes = 0;
    server.addEventListener("message", event => {
      if (event.data instanceof ArrayBuffer) {
        const pcm = new Uint8Array(event.data);
        if (pcm.some(value => value !== 17)) { server.close(1008, "Unexpected PCM"); return; }
        bytes += pcm.byteLength;
        server.send(JSON.stringify({ type: "TurnInfo", event: "Update", turn_index: 0, transcript: "Interim" }));
      } else if (event.data === JSON.stringify({ type: "CloseStream" })) {
        server.send(JSON.stringify({ type: "TurnInfo", event: "Update", turn_index: 0, transcript: `Read ${bytes} bytes.` }));
        // Deepgram's CloseStream response omits a status code and emits no EndOfTurn.
        server.close();
      } else server.close(1008, "Unexpected control frame");
    });
    server.send(JSON.stringify({ type: "Connected", request_id: "runtime-fixture", sequence_id: 0 }));
    return new Response(null, { status: 101, webSocket: pair[0] });
  },
};
