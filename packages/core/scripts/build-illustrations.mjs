import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { URL } from "node:url";
import { deflateRawSync } from "node:zlib";

const require = createRequire(import.meta.url);
const { icons } = require("@iconify-json/fluent-emoji-flat/icons.json");
const chars = require("@iconify-json/fluent-emoji-flat/chars.json");
const locales = ["zh", "zh-TW", "en", "ja", "ko", "es", "fr", "de", "pt", "ru"];
const languages = locales.map(locale => {
  const folder = locale === "zh-TW" ? "zh-hant" : locale;
  const items = require(`emojibase-data/${folder}/data.json`);
  const { groups } = require(`emojibase-data/${folder}/messages.json`);
  return { locale, items: new Map(items.map(item => [item.hexcode, item])), groups };
});
const translated = get => Object.fromEntries(languages.map(language => [language.locale, get(language)]));
const categories = {};
const byEmoji = {};
const catalog = {};
const drawings = [];
const equivalents = {
  calendar: "calendar", "spiral-calendar": "calendar", "hot-beverage": "coffee", briefcase: "satchel",
  camera: "camera", seedling: "sprout", bullseye: "target", "light-bulb": "bulb", clipboard: "checklist",
  "bar-chart": "chart", coin: "coins", laptop: "laptop", "open-book": "book", "artist-palette": "palette",
  "musical-notes": "music", "red-heart": "heart", "hammer-and-wrench": "tools", "sports-medal": "medal",
  "magnifying-glass-tilted-left": "search", "magnifying-glass-tilted-right": "search",
  "snow-capped-mountain": "summit", compass: "compass", tent: "tent", canoe: "canoe", "ringed-planet": "saturn",
  rocket: "rocket", "crescent-moon": "moon", satellite: "satellite", comet: "comet", telescope: "telescope",
  teacher: "fluent-school", student: "fluent-graduation-cap", "grinning-cat": "fluent-cat-face",
};
const symbols = new Set([
  "warning", "recycling-symbol", "medical-symbol", "atom-symbol", "wheelchair-symbol", "yin-yang", "peace-symbol",
  "infinity", "information", "red-question-mark", "check-mark-button", "cross-mark", "currency-exchange", "heavy-dollar-sign",
  "prohibited", "radioactive", "biohazard", "passport-control", "customs", "wireless", "sos-button",
]);
const vector = /^(?:<\/g>|<(?:g|path|circle|ellipse|rect)(?: (?:d|fill|fill-rule|clip-rule|opacity|cx|cy|r|rx|ry|transform|stroke|stroke-linecap|stroke-width|stroke-miterlimit|width|height|x|y)="[-.a-zA-Z0-9#(), +]+")*\s*\/?>)+$/;
const entries = require("emojibase-data/en/data.json");
for (const item of entries) {
  const { group, hexcode } = item;
  const name = chars[hexcode.toLowerCase().replaceAll("-fe0f", "")];
  const icon = icons[name];
  if (!icon || group > 8 || group === 2 || (group === 8 && !symbols.has(name))) continue;
  const emoji = item.emoji.replaceAll("\uFE0F", "");
  if (Object.hasOwn(equivalents, name)) {
    byEmoji[emoji] = equivalents[name];
    continue;
  }
  if (/^(man|woman)-|oclock|thirty|facing-right|middle-finger|^pile-of-poo$/.test(name)) continue;
  if (group === 0 && /-heart$|^kissing-|cat-|^face-with-|^grinning-face-with-/.test(name)) continue;
  if (/<defs|<use|<filter|id=|url\(/.test(icon.body)) continue;
  if (!vector.test(icon.body) || !/^[a-z0-9-]+$/.test(name)) throw new Error(`Unexpected vector markup: ${name}`);
  const id = `fluent-${name}`;
  byEmoji[emoji] = id;
  const labels = translated(({ items }) => {
    const { label } = items.get(hexcode);
    return /^(dna|dvd|cd|tv|sos|atm)$/i.test(label) ? label.toUpperCase() : label[0].toUpperCase() + label.slice(1);
  });
  const tags = new Set(languages.flatMap(({ items }) => items.get(hexcode).tags ?? [])
    .map(tag => tag.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()).filter(Boolean));
  const category = languages[0].groups.find(entry => entry.order === group).key;
  categories[category] ??= translated(({ groups }) => groups.find(entry => entry.key === category).message);
  if (Object.hasOwn(catalog, id)) throw new Error(`Duplicate Fluent artwork: ${id}`);
  catalog[id] = { category, labels, tags: `|${[...tags].join("|")}|` };
  const size = Math.max(icon.height ?? 32, icon.width ?? 32);
  drawings.push(size === 32 ? icon.body : `<g transform="scale(${32 / size})">${icon.body}</g>`);
}

for (const item of entries) {
  if (item.group !== 1) continue;
  const variant = item.emoji.replaceAll("\uFE0F", "");
  const neutral = variant.replace(/^(?:👩|👨)(?=\u200D)/u, "🧑").replace(/\u200D➡$/u, "").replace(/\u200D[♀♂]$/u, "");
  if (byEmoji[neutral] && !byEmoji[variant]) byEmoji[variant] = byEmoji[neutral];
}

const ids = Object.keys(catalog);
if (ids.length < 1000) throw new Error("Incomplete Fluent artwork");
if (new Set(drawings).size !== drawings.length) throw new Error("Duplicate Fluent vectors; map aliases to one illustration");
const compress = value => deflateRawSync(JSON.stringify(value), { level: 9 }).toString("base64");
const blockSize = 48;
const blocks = [];
for (let offset = 0; offset < drawings.length; offset += blockSize) {
  blocks.push(compress(drawings.slice(offset, offset + blockSize)));
}

const output = new URL("../src/generated/illustrations/", import.meta.url);
mkdirSync(output, { recursive: true });
function write(name, source) {
  const path = new URL(name, output);
  if (!existsSync(path) || readFileSync(path, "utf8") !== source) writeFileSync(path, source);
}
function emit(name, ...lines) {
  write(`${name}.ts`, lines.join("\n") + "\n");
}
const notices = readFileSync(new URL("../ARTWORK-NOTICES.txt", import.meta.url), "utf8").replaceAll("\r\n", "\n");
emit("ids", `export const fluentIds = ${JSON.stringify(ids)} as const;`);
emit("emoji", 'import type { ThemeIllustrationId } from "../../model/document.js";',
  `export const emojiIds: Readonly<Record<string, ThemeIllustrationId>> = ${JSON.stringify(byEmoji)};`);
emit("catalog", `export const catalogJson: string = ${JSON.stringify(JSON.stringify(catalog))};`);
emit("art", `export const blocks: readonly string[] = ${JSON.stringify(blocks)};`);
const payload = JSON.stringify({ catalog, blocks });
write("artwork-library.json", payload);
emit("metadata", 'import type { Locale } from "../../i18n.js";',
  `export const artworkIntegrity = "sha384-${createHash("sha384").update(payload).digest("base64")}";`,
  `export const categories: Record<string, Record<Locale, string>> = ${JSON.stringify(categories)};`,
  `export const blockSize = ${blockSize};`,
  `export const artworkNotices: string = ${JSON.stringify(notices)};`);
