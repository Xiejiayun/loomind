import { inflateSync, strFromU8 } from "fflate";
import type { FluentIllustrationId, ThemeIllustrationId } from "../model/document.js";

export function decodeIllustrationBlock(encoded: string): string[] {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let offset = 0; offset < binary.length; offset++) bytes[offset] = binary.charCodeAt(offset);
  return JSON.parse(strFromU8(inflateSync(bytes)));
}

export function isFluentIllustration(id: ThemeIllustrationId): id is FluentIllustrationId {
  return id.startsWith("fluent-");
}
