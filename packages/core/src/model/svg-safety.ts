const FORBIDDEN_SVG_TAGS = /<\s*(?:script|foreignobject|iframe|object|embed|applet|meta|base|link|audio|video)\b/i;
const FORBIDDEN_SVG_DECL = /<!\s*(?:entity|doctype)\b/i;
const FORBIDDEN_EVENT_ATTR = /\son[a-z]+\s*=/i;
const FORBIDDEN_DANGEROUS_URI = /\b(?:(?:xlink:)?href|src|action|formaction|from|to|values)\s*=\s*(?:["']\s*(?:javascript:|vbscript:|data:(?!image\/(?:png|jpeg|webp);base64,)|https?:|\/\/)|\s*(?:javascript:|vbscript:))/i;
const FORBIDDEN_CSS_URL = /url\s*\(\s*["']?\s*(?:javascript:|vbscript:|data:|https?:|\/\/)/i;
const FORBIDDEN_ANIMATE_ATTR = /<\s*(?:set|animate(?:Transform|Motion)?)\b[^>]*\battributeName\s*=\s*["']?\s*(?:href|xlink:href|on[a-z]+)/i;

/**
 * Validates that an SVG asset contains static vector markup without active scripts,
 * event handlers, foreignObject, XML entity declarations, or external/dangerous URIs.
 */
export function isSafeSvgContent(svgText: string): boolean {
  if (!svgText || !/<\s*svg\b/i.test(svgText)) return false;
  if (FORBIDDEN_SVG_DECL.test(svgText)) return false;
  if (FORBIDDEN_SVG_TAGS.test(svgText)) return false;
  if (FORBIDDEN_EVENT_ATTR.test(svgText)) return false;
  if (FORBIDDEN_DANGEROUS_URI.test(svgText)) return false;
  if (FORBIDDEN_CSS_URL.test(svgText)) return false;
  if (FORBIDDEN_ANIMATE_ATTR.test(svgText)) return false;
  return true;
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
