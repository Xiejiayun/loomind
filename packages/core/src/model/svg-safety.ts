const SAFE_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const SAFE_ASSET_PROTOCOLS = new Set(["http:", "https:"]);
const SAFE_MINDMAP_ASSET_PATH_RE = /^\/api\/mindmaps\/[A-Za-z0-9._:/-]+$/;

export function sanitizeSafeHref(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return SAFE_LINK_PROTOCOLS.has(parsed.protocol.toLowerCase()) ? parsed.href : null;
  } catch {
    return null;
  }
}

export function isSafeExternalAssetUrl(raw?: string | null): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return false;
  if (trimmed.startsWith("/api/mindmaps/")) {
    if (trimmed.includes("\\") || trimmed.includes("?") || trimmed.includes("#")) return false;
    const segments = trimmed.split("/");
    if (segments.some((seg) => seg === "." || seg === "..")) return false;
    return SAFE_MINDMAP_ASSET_PATH_RE.test(trimmed);
  }
  try {
    const parsed = new URL(trimmed);
    return SAFE_ASSET_PROTOCOLS.has(parsed.protocol.toLowerCase());
  } catch {
    return false;
  }
}

const FORBIDDEN_SVG_TAGS = new Set([
  "script",
  "foreignobject",
  "iframe",
  "object",
  "embed",
  "applet",
  "meta",
  "base",
  "link",
  "audio",
  "video",
  "handler",
  "listener",
  "form",
]);

const URI_ATTR_NAMES = new Set([
  "href",
  "src",
  "action",
  "formaction",
  "from",
  "to",
  "values",
  "data",
]);

const ANIMATION_TAGS = new Set([
  "set",
  "animate",
  "animatetransform",
  "animatemotion",
]);

const FORBIDDEN_SVG_DECL = /<!\s*(?:entity|doctype)\b/i;
const FORBIDDEN_PI = /<\?(?!xml(?:\s|\?>))/i;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|webp);base64,/i;
const DANGEROUS_URI_SCHEME_RE = /^(?:javascript:|vbscript:|data:|https?:|\/\/|file:|ftp:)/i;
const FORBIDDEN_CSS_IMPORT_RE = /@import\b/i;
const FORBIDDEN_CSS_EXPR_RE = /(?:expression\s*\(|-moz-binding\b|behavior\s*:|\bimage-set\s*\()/i;
const CSS_URL_RE = /url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/gi;
const RESOURCE_REF_TAGS = new Set(["image", "feimage", "use", "script", "a", "pattern", "filter", "mask", "clippath", "lineargradient", "radialgradient", "tref"]);

function decodeXmlEntities(input: string): string {
  return input.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));?/gi, (match, hex?: string, dec?: string, named?: string) => {
    if (hex) {
      const cp = parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    }
    if (dec) {
      const cp = parseInt(dec, 10);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    }
    switch (named?.toLowerCase()) {
      case "amp": return "&";
      case "lt": return "<";
      case "gt": return ">";
      case "quot": return '"';
      case "apos": return "'";
      case "colon": return ":";
      case "tab": return "\t";
      case "newline": return "\n";
      default: return match;
    }
  });
}

function decodeCssEscapes(input: string): string {
  return input.replace(/\\([0-9a-f]{1,6})\s?|\\([^\n\r\f0-9a-f])/gi, (_match, hex?: string, ch?: string) => {
    if (hex) {
      const cp = parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    }
    return ch ?? "";
  });
}

function normalizeForUriCheck(value: string): string {
  // eslint-disable-next-line no-control-regex
  return decodeXmlEntities(value).replace(/[\u0000-\u0020]+/g, "");
}

function isDangerousUriValue(rawValue: string, splitSemicolons = false, requireFragmentOrSafeData = false): boolean {
  if (!splitSemicolons) {
    const normalized = normalizeForUriCheck(rawValue);
    if (!normalized || SAFE_DATA_IMAGE_RE.test(normalized)) return false;
    if (DANGEROUS_URI_SCHEME_RE.test(normalized)) return true;
    if (requireFragmentOrSafeData && !normalized.startsWith("#")) return true;
    return false;
  }
  // Decode XML entities BEFORE splitting on semicolons so `&#x6a;avascript:` cannot split across an entity semicolon.
  const decoded = decodeXmlEntities(rawValue);
  const strippedSafe = decoded.replace(/data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=\s]*/gi, "");
  for (const part of strippedSafe.split(";")) {
    // eslint-disable-next-line no-control-regex
    const normalized = part.replace(/[\u0000-\u0020]+/g, "");
    if (!normalized || SAFE_DATA_IMAGE_RE.test(normalized)) continue;
    if (DANGEROUS_URI_SCHEME_RE.test(normalized)) return true;
    if (requireFragmentOrSafeData && !normalized.startsWith("#")) return true;
  }
  return false;
}

function isDangerousCss(rawCss: string): boolean {
  const unwrapped = rawCss.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  const decoded = decodeCssEscapes(decodeXmlEntities(unwrapped))
    .replace(/\/\*[\s\S]*?\*\//g, "");
  if (FORBIDDEN_CSS_IMPORT_RE.test(decoded)) return true;
  if (FORBIDDEN_CSS_EXPR_RE.test(decoded)) return true;
  CSS_URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CSS_URL_RE.exec(decoded)) !== null) {
    const rawTarget = match[1] ?? match[2] ?? match[3] ?? "";
    // eslint-disable-next-line no-control-regex
    const target = rawTarget.replace(/[\u0000-\u0020]+/g, "");
    if (!target || target.startsWith("#")) continue;
    return true;
  }
  // Reject malformed / unclosed `url(` invocations that do not match CSS_URL_RE
  if (/url\s*\(/i.test(decoded.replace(CSS_URL_RE, ""))) return true;
  return false;
}

function stripNamespace(name: string): string {
  const idx = name.lastIndexOf(":");
  return idx >= 0 ? name.slice(idx + 1) : name;
}

/**
 * Validates that an SVG asset contains static vector markup without active scripts,
 * event handlers, foreignObject, XML entity declarations, or external/dangerous URIs.
 */
export function isSafeSvgContent(svgText: string): boolean {
  if (!svgText || svgText.includes("\0")) return false;
  if (FORBIDDEN_SVG_DECL.test(svgText)) return false;
  if (FORBIDDEN_PI.test(svgText)) return false;

  // Remove XML comments; reject unclosed comments.
  let cleaned = "";
  let pos = 0;
  while (pos < svgText.length) {
    const commentStart = svgText.indexOf("<!--", pos);
    if (commentStart === -1) {
      cleaned += svgText.slice(pos);
      break;
    }
    cleaned += svgText.slice(pos, commentStart);
    const commentEnd = svgText.indexOf("-->", commentStart + 4);
    if (commentEnd === -1) return false;
    pos = commentEnd + 3;
  }

  let hasSvgRoot = false;
  let i = 0;
  const len = cleaned.length;

  while (i < len) {
    const lt = cleaned.indexOf("<", i);
    if (lt === -1) break;

    if (cleaned.startsWith("<![CDATA[", lt)) {
      const cdataEnd = cleaned.indexOf("]]>", lt + 9);
      if (cdataEnd === -1) return false;
      i = cdataEnd + 3;
      continue;
    }

    if (cleaned.startsWith("<?", lt)) {
      const piEnd = cleaned.indexOf("?>", lt + 2);
      if (piEnd === -1) return false;
      i = piEnd + 2;
      continue;
    }

    let cursor = lt + 1;
    while (cursor < len && /\s/.test(cleaned[cursor])) cursor += 1;
    const isClose = cleaned[cursor] === "/";
    if (isClose) {
      cursor += 1;
      while (cursor < len && /\s/.test(cleaned[cursor])) cursor += 1;
    }

    const nameStart = cursor;
    while (cursor < len && /[A-Za-z0-9:._-]/.test(cleaned[cursor])) cursor += 1;
    const rawTagName = cleaned.slice(nameStart, cursor).toLowerCase();
    const localTagName = stripNamespace(rawTagName);
    if (!localTagName) return false;

    if (isClose) {
      const gt = cleaned.indexOf(">", cursor);
      if (gt === -1) return false;
      i = gt + 1;
      continue;
    }

    if (FORBIDDEN_SVG_TAGS.has(localTagName)) return false;
    if (localTagName === "svg") hasSvgRoot = true;

    const isAnimation = ANIMATION_TAGS.has(localTagName);
    let selfClosing = false;

    // Parse attributes up to closing `>`
    while (cursor < len) {
      while (cursor < len && /[\s/]/.test(cleaned[cursor])) {
        if (cleaned[cursor] === "/" && cleaned[cursor + 1] === ">") {
          selfClosing = true;
          cursor += 1;
          break;
        }
        cursor += 1;
      }
      if (cursor >= len) return false;
      if (cleaned[cursor] === ">") {
        cursor += 1;
        break;
      }

      const attrStart = cursor;
      while (cursor < len && /[^\s=/>"']/.test(cleaned[cursor])) cursor += 1;
      const rawAttr = cleaned.slice(attrStart, cursor).toLowerCase();
      if (!rawAttr) return false;
      const localAttr = stripNamespace(rawAttr);

      while (cursor < len && /\s/.test(cleaned[cursor])) cursor += 1;
      let attrValue = "";
      if (cleaned[cursor] === "=") {
        cursor += 1;
        while (cursor < len && /\s/.test(cleaned[cursor])) cursor += 1;
        const quote = cleaned[cursor];
        if (quote === '"' || quote === "'") {
          cursor += 1;
          const valStart = cursor;
          const closeQuote = cleaned.indexOf(quote, cursor);
          if (closeQuote === -1) return false;
          attrValue = cleaned.slice(valStart, closeQuote);
          cursor = closeQuote + 1;
        } else {
          const valStart = cursor;
          while (cursor < len && !/[\s>]/.test(cleaned[cursor])) cursor += 1;
          attrValue = cleaned.slice(valStart, cursor);
        }
      }

      if (localAttr.startsWith("on")) return false;
      if (rawAttr === "xml:base" || localAttr === "base") return false;
      if (URI_ATTR_NAMES.has(localAttr)) {
        const requireFragment =
          (localAttr === "href" || localAttr === "src" || localAttr === "data") &&
          RESOURCE_REF_TAGS.has(localTagName);
        if (isDangerousUriValue(attrValue, localAttr === "values", requireFragment)) return false;
      }
      if (localAttr === "style" && isDangerousCss(attrValue)) return false;
      if (isAnimation && localAttr === "attributename") {
        const targetAttr = stripNamespace(decodeXmlEntities(attrValue).trim().toLowerCase());
        if (
          targetAttr === "href" ||
          targetAttr === "src" ||
          targetAttr === "style" ||
          targetAttr.startsWith("on")
        ) {
          return false;
        }
      }
    }

    if (localTagName === "style" && !selfClosing) {
      // Scan past CDATA blocks so `</style>` inside `<![CDATA[...]]>` cannot terminate style scanning early.
      let stylePos = cursor;
      let styleCloseStart = -1;
      let styleCloseEnd = -1;
      while (stylePos < len) {
        if (cleaned.startsWith("<![CDATA[", stylePos)) {
          const cdataEnd = cleaned.indexOf("]]>", stylePos + 9);
          if (cdataEnd === -1) return false;
          stylePos = cdataEnd + 3;
          continue;
        }
        if (cleaned[stylePos] === "<") {
          const slice = cleaned.slice(stylePos);
          const closeMatch = /^<\/\s*(?:[A-Za-z0-9_-]+:)?style\s*>/i.exec(slice);
          if (closeMatch) {
            styleCloseStart = stylePos;
            styleCloseEnd = stylePos + closeMatch[0].length;
            break;
          }
        }
        stylePos += 1;
      }
      if (styleCloseStart === -1) return false;
      if (isDangerousCss(cleaned.slice(cursor, styleCloseStart))) return false;
      cursor = styleCloseEnd;
    }

    i = cursor;
  }

  return hasSvgRoot;
}

export function decodeBase64Utf8(base64: string): string | null {
  try {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return null;
  }
}
