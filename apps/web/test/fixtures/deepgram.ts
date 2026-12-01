/** Explicit protocol fixture; no speech recognition or external connection is performed. */
export class FluxSocketFixture extends EventTarget {
  readyState = 0;
  binaryType = "arraybuffer";
  accepted = false;
  closeCalls = 0;
  sent: { data: string | Uint8Array; at: number }[] = [];
  autoConnect = true;
  autoClose = true;
  transcript = " Plan a reading schedule. ";

  accept() {
    this.accepted = true;
    this.readyState = 1;
    if (this.autoConnect) queueMicrotask(() => this.message({ type: "Connected", request_id: "fixture", sequence_id: 0 }));
  }

  send(data: string | ArrayBuffer | ArrayBufferView) {
    if (this.readyState !== 1) throw new Error("Fixture socket is not open");
    const bytes = typeof data === "string" ? data : data instanceof ArrayBuffer
      ? new Uint8Array(data.slice(0)) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
    this.sent.push({ data: bytes, at: Date.now() });
    if (data === JSON.stringify({ type: "CloseStream" }) && this.autoClose) {
      queueMicrotask(() => {
        // Flux flushes the trailing transcript as Update, without an EndOfTurn.
        this.message({ type: "TurnInfo", event: "Update", turn_index: 0, transcript: this.transcript });
        this.serverClose();
      });
    }
  }

  close() {
    this.closeCalls++;
    this.readyState = 3;
  }

  message(data: unknown) { this.rawMessage(JSON.stringify(data)); }
  rawMessage(data: string) { this.dispatchEvent(new MessageEvent("message", { data })); }
  serverClose(code = 1005, wasClean = true) {
    this.readyState = 3;
    this.dispatchEvent(Object.assign(new Event("close"), { code, wasClean, reason: "" }));
  }
  error() { this.dispatchEvent(new Event("error")); }
}

export function fluxUpgrade(socket: FluxSocketFixture) {
  // Node's Response rejects status 101; the Worker runtime returns this shape for upgrades.
  return { status: 101, webSocket: socket };
}
