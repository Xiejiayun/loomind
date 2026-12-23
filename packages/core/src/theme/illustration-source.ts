import { blocks } from "../generated/illustrations/art.js";
import { catalogJson } from "../generated/illustrations/catalog.js";
import type { Locale } from "../i18n.js";
import type { FluentIllustrationId } from "../model/document.js";

export type IllustrationCatalog = Record<FluentIllustrationId, { category: string; labels: Record<Locale, string>; tags: string }>;

export function readIllustrationCatalog(): IllustrationCatalog {
  return JSON.parse(catalogJson);
}

export function readIllustrationBlock(index: number): string {
  return blocks[index];
}
