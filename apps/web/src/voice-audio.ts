export const VOICE_SAMPLE_RATE = 16_000;
export const VOICE_MAX_SECONDS = 60;
export const VOICE_TRANSCRIBE_TIMEOUT_MS = (VOICE_MAX_SECONDS + 30) * 1000;
export const VOICE_HEADER_BYTES = 44;
const HEADER_BYTES = VOICE_HEADER_BYTES;
export const VOICE_MAX_BYTES = HEADER_BYTES + VOICE_SAMPLE_RATE * VOICE_MAX_SECONDS * 2;

function wavHeader(dataBytes: number) {
  const header = new Uint8Array(HEADER_BYTES);
  const view = new DataView(header.buffer);
  const tag = (offset: number, name: string) => {
    for (let index = 0; index < name.length; index++) header[offset + index] = name.charCodeAt(index);
  };
  tag(0, "RIFF"); view.setUint32(4, dataBytes + 36, true); tag(8, "WAVE"); tag(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, VOICE_SAMPLE_RATE, true); view.setUint32(28, VOICE_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); tag(36, "data"); view.setUint32(40, dataBytes, true);
  return header;
}

export function encodeVoiceWav(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const size = samples.length * 2;
  if (!size || HEADER_BYTES + size > VOICE_MAX_BYTES) throw new RangeError("Invalid recording length");
  const bytes = new Uint8Array(HEADER_BYTES + size);
  bytes.set(wavHeader(size));
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < samples.length; index++) {
    const sample = Math.max(-1, Math.min(1, samples[index]));
    view.setInt16(HEADER_BYTES + index * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return bytes;
}

export function isVoiceWav(bytes: Uint8Array): boolean {
  const dataBytes = bytes.length - HEADER_BYTES;
  return dataBytes > 0 && dataBytes % 2 === 0 && bytes.length <= VOICE_MAX_BYTES &&
    wavHeader(dataBytes).every((value, index) => bytes[index] === value);
}
