import type { PaletteId, SkeletonId } from "./model/document.js";

export const SUPPORTED_LOCALES = [
  "zh",
  "zh-TW",
  "en",
  "ja",
  "ko",
  "es",
  "fr",
  "de",
  "pt",
  "ru",
] as const;

export type Locale = (typeof SUPPORTED_LOCALES)[number];

export interface LocaleMeta {
  code: Locale;
  /** Native display name shown in language pickers (e.g. "日本語", "Español"). */
  nativeName: string;
  /** English display name for search / accessibility fallback. */
  englishName: string;
  /** Compact button label (e.g. "中文", "EN", "日本語"). */
  shortLabel: string;
  /** BCP-47 tag used for Intl formatting & <html lang>. */
  intlLocale: string;
  /** HTML lang attribute value. */
  htmlLang: string;
  /** Cloudflare Turnstile widget language code. */
  turnstileLang: string;
  /** Google Sign-In locale code. */
  googleLocale: string;
  /** True for scripts that join headline segments without an ASCII space (e.g. zh, zh-TW, ja). */
  cjkScript: boolean;
}

export const LOCALE_METADATA: Readonly<Record<Locale, LocaleMeta>> = {
  zh: {
    code: "zh",
    nativeName: "简体中文",
    englishName: "Chinese (Simplified)",
    shortLabel: "简中",
    intlLocale: "zh-CN",
    htmlLang: "zh-CN",
    turnstileLang: "zh-cn",
    googleLocale: "zh_CN",
    cjkScript: true,
  },
  "zh-TW": {
    code: "zh-TW",
    nativeName: "繁體中文",
    englishName: "Chinese (Traditional)",
    shortLabel: "繁中",
    intlLocale: "zh-TW",
    htmlLang: "zh-TW",
    turnstileLang: "zh-tw",
    googleLocale: "zh_TW",
    cjkScript: true,
  },
  en: {
    code: "en",
    nativeName: "English",
    englishName: "English",
    shortLabel: "EN",
    intlLocale: "en-US",
    htmlLang: "en",
    turnstileLang: "en",
    googleLocale: "en",
    cjkScript: false,
  },
  ja: {
    code: "ja",
    nativeName: "日本語",
    englishName: "Japanese",
    shortLabel: "日本語",
    intlLocale: "ja-JP",
    htmlLang: "ja",
    turnstileLang: "ja",
    googleLocale: "ja",
    cjkScript: true,
  },
  ko: {
    code: "ko",
    nativeName: "한국어",
    englishName: "Korean",
    shortLabel: "한국어",
    intlLocale: "ko-KR",
    htmlLang: "ko",
    turnstileLang: "ko",
    googleLocale: "ko",
    cjkScript: false,
  },
  es: {
    code: "es",
    nativeName: "Español",
    englishName: "Spanish",
    shortLabel: "ES",
    intlLocale: "es-ES",
    htmlLang: "es",
    turnstileLang: "es",
    googleLocale: "es",
    cjkScript: false,
  },
  fr: {
    code: "fr",
    nativeName: "Français",
    englishName: "French",
    shortLabel: "FR",
    intlLocale: "fr-FR",
    htmlLang: "fr",
    turnstileLang: "fr",
    googleLocale: "fr",
    cjkScript: false,
  },
  de: {
    code: "de",
    nativeName: "Deutsch",
    englishName: "German",
    shortLabel: "DE",
    intlLocale: "de-DE",
    htmlLang: "de",
    turnstileLang: "de",
    googleLocale: "de",
    cjkScript: false,
  },
  pt: {
    code: "pt",
    nativeName: "Português",
    englishName: "Portuguese",
    shortLabel: "PT",
    intlLocale: "pt-BR",
    htmlLang: "pt-BR",
    turnstileLang: "pt-br",
    googleLocale: "pt_BR",
    cjkScript: false,
  },
  ru: {
    code: "ru",
    nativeName: "Русский",
    englishName: "Russian",
    shortLabel: "RU",
    intlLocale: "ru-RU",
    htmlLang: "ru",
    turnstileLang: "ru",
    googleLocale: "ru",
    cjkScript: false,
  },
};

export const LOCALE_LIST: readonly LocaleMeta[] = SUPPORTED_LOCALES.map(
  (code) => LOCALE_METADATA[code],
);

export const LOCALE_STORAGE_KEY = "loomind-locale";

const SUPPORTED_SET = new Set<string>(SUPPORTED_LOCALES);

export function isSupportedLocale(value: unknown): value is Locale {
  return typeof value === "string" && SUPPORTED_SET.has(value);
}

/**
 * Normalizes any BCP-47 language tag or saved preference string (e.g. "zh-Hant-TW",
 * "ja-JP", "pt_BR", "es-MX") into one of Loomind's supported `Locale` codes.
 */
export function normalizeLocale(
  raw: string | null | undefined,
  fallback: Locale = "en",
): Locale {
  if (!raw || typeof raw !== "string") return fallback;
  const cleaned = raw.trim().replace(/_/g, "-");
  if (!cleaned) return fallback;
  if (isSupportedLocale(cleaned)) return cleaned;

  const lower = cleaned.toLowerCase();
  if (lower === "zh-tw" || lower === "zh-hk" || lower === "zh-mo" || lower.startsWith("zh-hant")) {
    return "zh-TW";
  }
  if (lower === "zh" || lower.startsWith("zh-")) return "zh";
  if (lower === "en" || lower.startsWith("en-")) return "en";
  if (lower === "ja" || lower.startsWith("ja-") || lower === "jp") return "ja";
  if (lower === "ko" || lower.startsWith("ko-") || lower === "kr") return "ko";
  if (lower === "es" || lower.startsWith("es-")) return "es";
  if (lower === "fr" || lower.startsWith("fr-")) return "fr";
  if (lower === "de" || lower.startsWith("de-")) return "de";
  if (lower === "pt" || lower.startsWith("pt-")) return "pt";
  if (lower === "ru" || lower.startsWith("ru-")) return "ru";
  return fallback;
}

export function isChineseLocale(locale: Locale): boolean {
  return locale === "zh" || locale === "zh-TW";
}

export function getLocaleMeta(locale: Locale = currentLocale): LocaleMeta {
  return LOCALE_METADATA[locale] ?? LOCALE_METADATA.en;
}

interface BrowserGlobals {
  window?: {
    localStorage?: {
      getItem(key: string): string | null;
      setItem(key: string, value: string): void;
    };
  };
  navigator?: { language?: string; languages?: readonly string[] };
  document?: { documentElement?: { lang: string } };
}

function browserGlobals(): BrowserGlobals {
  return globalThis as unknown as BrowserGlobals;
}

export function detectInitialLocale(): Locale {
  const g = browserGlobals();
  if (!g.window) return "zh";
  try {
    const saved = g.window.localStorage?.getItem(LOCALE_STORAGE_KEY);
    if (saved) {
      const normalized = normalizeLocale(saved, "en");
      if (isSupportedLocale(saved) || saved.trim().length > 0) {
        return normalized;
      }
    }
  } catch {
    /* Storage may be unavailable. */
  }
  const candidates: string[] = [];
  if (Array.isArray(g.navigator?.languages)) {
    for (const lang of g.navigator.languages) {
      if (typeof lang === "string" && lang.trim()) candidates.push(lang);
    }
  }
  if (typeof g.navigator?.language === "string" && g.navigator.language.trim()) {
    candidates.push(g.navigator.language);
  }
  for (const tag of candidates) {
    const matched = normalizeLocale(tag, "en");
    const lower = tag.trim().toLowerCase();
    if (
      matched !== "en" ||
      lower === "en" ||
      lower.startsWith("en-") ||
      lower.startsWith("en_")
    ) {
      return matched;
    }
  }
  return "en";
}

let currentLocale: Locale = detectInitialLocale();
const listeners = new Set<() => void>();

function syncDocumentLang(locale: Locale) {
  const docEl = browserGlobals().document?.documentElement;
  if (docEl) {
    docEl.lang = getLocaleMeta(locale).htmlLang;
  }
}

export function getLocale(): Locale {
  return currentLocale;
}

export function setLocale(next: Locale): void {
  const resolved = isSupportedLocale(next) ? next : normalizeLocale(String(next));
  if (resolved === currentLocale) return;
  currentLocale = resolved;
  syncDocumentLang(resolved);
  const g = browserGlobals();
  if (g.window) {
    try {
      g.window.localStorage?.setItem(LOCALE_STORAGE_KEY, resolved);
    } catch {
      /* Storage may be unavailable. */
    }
  }
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Quick 2-state toggle between Simplified Chinese and English (kept for
 * backward compatibility with keyboard shortcuts and existing SDK callers).
 * Use `setLocale(next)` to switch to any of the `SUPPORTED_LOCALES`.
 */
export function toggleLocale(): Locale {
  const next: Locale = currentLocale === "zh" ? "en" : "zh";
  setLocale(next);
  return next;
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getIntlLocale(locale: Locale = currentLocale): string {
  return getLocaleMeta(locale).intlLocale;
}

const PALETTE_LABELS: Record<Locale, Record<PaletteId, string>> = {
  zh: {
    workspace: "工作区",
    "xmind-rainbow": "彩虹",
    aurora: "极光蓝紫",
    "warm-paper": "暖纸手札",
    "midnight-neon": "午夜霓虹",
    "obsidian-gold": "黑曜鎏金",
    "minimal-ink": "水墨极简",
    "prism-vibrant": "棱镜活力",
    "forest-calm": "静谧森系",
    "sunset-coral": "日落珊瑚",
    blueprint: "蓝图工程",
    "apricot-paper": "杏色暖纸",
    "alpine-mist": "山岚青",
    "deep-space": "深空蓝",
    "cobalt-pop": "钴蓝撞色",
  },
  "zh-TW": {
    workspace: "工作區",
    "xmind-rainbow": "彩虹",
    aurora: "極光藍紫",
    "warm-paper": "暖紙手札",
    "midnight-neon": "午夜霓虹",
    "obsidian-gold": "黑曜鎏金",
    "minimal-ink": "水墨極簡",
    "prism-vibrant": "稜鏡活力",
    "forest-calm": "靜謐森系",
    "sunset-coral": "日落珊瑚",
    blueprint: "藍圖工程",
    "apricot-paper": "杏色暖紙",
    "alpine-mist": "山嵐青",
    "deep-space": "深空藍",
    "cobalt-pop": "鈷藍撞色",
  },
  en: {
    workspace: "Workspace",
    "xmind-rainbow": "Rainbow",
    aurora: "Aurora",
    "warm-paper": "Warm Paper",
    "midnight-neon": "Midnight Neon",
    "obsidian-gold": "Obsidian Gold",
    "minimal-ink": "Minimal Ink",
    "prism-vibrant": "Prism Vibrant",
    "forest-calm": "Forest Calm",
    "sunset-coral": "Sunset Coral",
    blueprint: "Blueprint",
    "apricot-paper": "Apricot Paper",
    "alpine-mist": "Alpine Mist",
    "deep-space": "Deep Space",
    "cobalt-pop": "Cobalt Pop",
  },
  ja: {
    workspace: "ワークスペース",
    "xmind-rainbow": "レインボー",
    aurora: "オーロラ",
    "warm-paper": "ウォームペーパー",
    "midnight-neon": "ミッドナイトネオン",
    "obsidian-gold": "オブシディアンゴールド",
    "minimal-ink": "ミニマルインク",
    "prism-vibrant": "プリズムビビッド",
    "forest-calm": "フォレストカーム",
    "sunset-coral": "サンセットコーラル",
    blueprint: "ブループリント",
    "apricot-paper": "アプリコット紙",
    "alpine-mist": "山の霞",
    "deep-space": "深宇宙",
    "cobalt-pop": "コバルトポップ",
  },
  ko: {
    workspace: "워크스페이스",
    "xmind-rainbow": "레인보우",
    aurora: "오로라",
    "warm-paper": "웜 페이퍼",
    "midnight-neon": "미드나이트 네온",
    "obsidian-gold": "옵시디언 골드",
    "minimal-ink": "미니멀 잉크",
    "prism-vibrant": "프리즘 바이브런트",
    "forest-calm": "포레스트 캄",
    "sunset-coral": "선셋 코랄",
    blueprint: "블루프린트",
    "apricot-paper": "살구색 종이",
    "alpine-mist": "산안개",
    "deep-space": "깊은 우주",
    "cobalt-pop": "코발트 팝",
  },
  es: {
    workspace: "Espacio de trabajo",
    "xmind-rainbow": "Arcoíris",
    aurora: "Aurora",
    "warm-paper": "Papel cálido",
    "midnight-neon": "Neón nocturno",
    "obsidian-gold": "Obsidiana dorada",
    "minimal-ink": "Tinta minimalista",
    "prism-vibrant": "Prisma vibrante",
    "forest-calm": "Bosque sereno",
    "sunset-coral": "Coral atardecer",
    blueprint: "Plano técnico",
    "apricot-paper": "Papel albaricoque",
    "alpine-mist": "Niebla alpina",
    "deep-space": "Espacio profundo",
    "cobalt-pop": "Cobalto pop",
  },
  fr: {
    workspace: "Espace de travail",
    "xmind-rainbow": "Arc-en-ciel",
    aurora: "Aurore",
    "warm-paper": "Papier chaud",
    "midnight-neon": "Néon de minuit",
    "obsidian-gold": "Obsidienne dorée",
    "minimal-ink": "Encre minimale",
    "prism-vibrant": "Prisme vif",
    "forest-calm": "Forêt sereine",
    "sunset-coral": "Corail crépuscule",
    blueprint: "Plan bleu",
    "apricot-paper": "Papier abricot",
    "alpine-mist": "Brume alpine",
    "deep-space": "Espace profond",
    "cobalt-pop": "Cobalt pop",
  },
  de: {
    workspace: "Arbeitsbereich",
    "xmind-rainbow": "Regenbogen",
    aurora: "Aurora",
    "warm-paper": "Warmes Papier",
    "midnight-neon": "Mitternachtsneon",
    "obsidian-gold": "Obsidiangold",
    "minimal-ink": "Minimale Tinte",
    "prism-vibrant": "Prisma Lebendig",
    "forest-calm": "Waldruhe",
    "sunset-coral": "Abendrot-Koralle",
    blueprint: "Blaupause",
    "apricot-paper": "Aprikosenpapier",
    "alpine-mist": "Alpennebel",
    "deep-space": "Tiefes All",
    "cobalt-pop": "Kobaltblau",
  },
  pt: {
    workspace: "Espaço de trabalho",
    "xmind-rainbow": "Arco-íris",
    aurora: "Aurora",
    "warm-paper": "Papel quente",
    "midnight-neon": "Neon meia-noite",
    "obsidian-gold": "Obsidiana dourada",
    "minimal-ink": "Tinta minimalista",
    "prism-vibrant": "Prisma vibrante",
    "forest-calm": "Floresta serena",
    "sunset-coral": "Coral entardecer",
    blueprint: "Projeto técnico",
    "apricot-paper": "Papel damasco",
    "alpine-mist": "Névoa alpina",
    "deep-space": "Espaço profundo",
    "cobalt-pop": "Cobalto pop",
  },
  ru: {
    workspace: "Рабочее пространство",
    "xmind-rainbow": "Радуга",
    aurora: "Северное сияние",
    "warm-paper": "Тёплая бумага",
    "midnight-neon": "Полуночный неон",
    "obsidian-gold": "Обсидиан и золото",
    "minimal-ink": "Минимализм тушью",
    "prism-vibrant": "Яркая призма",
    "forest-calm": "Спокойный лес",
    "sunset-coral": "Закатный коралл",
    blueprint: "Чертёж",
    "apricot-paper": "Абрикосовая бумага",
    "alpine-mist": "Горный туман",
    "deep-space": "Глубокий космос",
    "cobalt-pop": "Яркий кобальт",
  },
};

export function getPaletteLabel(id: PaletteId, locale: Locale = currentLocale): string {
  return PALETTE_LABELS[locale]?.[id] ?? PALETTE_LABELS.en[id] ?? id;
}

interface SkeletonInfo {
  name: string;
  description: string;
  keywords?: string[];
}

const SKELETON_INFO: Record<Locale, Record<SkeletonId, SkeletonInfo>> = {
  zh: {
    "block-print": { name: "版画海报", description: "大字标题、实色标块与硬朗直角连线" },
    "illustrated-journal": {
      name: "轻彩插画",
      keywords: ["插画手账"],
      description: "按节点标题自动配图，也可以在插画库里手动挑选",
    },
    "xmind-organic": {
      name: "有机导图",
      description: "柔和胶囊主分支 + 无框下划线子主题 + 渐细丝带",
    },
    "classic-cards": {
      name: "经典卡片",
      description: "清晰描边圆角卡片与贝塞尔曲线",
    },
    "minimal-pill": {
      name: "极简胶囊",
      description: "全圆角无边框胶囊 + 极细下划线",
    },
    "editorial-underline": {
      name: "编辑排版",
      description: "杂志粗框主题 + 极简双层下划线",
    },
    "technical-elbow": {
      name: "工程折线",
      description: "利落工程方框与正交直角连线",
    },
  },
  "zh-TW": {
    "block-print": { name: "版畫海報", description: "大字標題、實色色塊與俐落直角連線" },
    "illustrated-journal": {
      name: "輕彩插畫",
      keywords: ["插畫手帳"],
      description: "依節點標題自動配圖，也可以在插畫庫裡自行挑選",
    },
    "xmind-organic": {
      name: "有機導圖",
      description: "柔和膠囊主分支 + 無框底線子主題 + 漸細絲帶",
    },
    "classic-cards": {
      name: "經典卡片",
      description: "清晰描邊圓角卡片與貝茲曲線",
    },
    "minimal-pill": {
      name: "極簡膠囊",
      description: "全圓角無邊框膠囊 + 極細底線",
    },
    "editorial-underline": {
      name: "編輯排版",
      description: "雜誌粗框主題 + 極簡雙層底線",
    },
    "technical-elbow": {
      name: "工程折線",
      description: "俐落工程方框與正交直角連線",
    },
  },
  en: {
    "block-print": { name: "Block Print", description: "Bold headlines, solid color blocks and angular lines" },
    "illustrated-journal": {
      name: "Soft Illustration",
      keywords: ["Illustrated Journal"],
      description: "Art matches each topic title. Pick a different illustration anytime.",
    },
    "xmind-organic": {
      name: "Organic Map",
      description: "Soft capsule branches, frameless underline subtopics & tapered ribbons",
    },
    "classic-cards": {
      name: "Classic Cards",
      description: "Crisp bordered rounded cards with Bezier curves",
    },
    "minimal-pill": {
      name: "Minimal Pill",
      description: "Borderless full-rounded pills with ultra-fine underlines",
    },
    "editorial-underline": {
      name: "Editorial",
      description: "Bold framed root topic with minimalist double underlines",
    },
    "technical-elbow": {
      name: "Technical Elbow",
      description: "Sharp engineering boxes with orthogonal right-angle connectors",
    },
  },
  ja: {
    "block-print": { name: "版画ポスター", description: "太い見出し、鮮やかな色面と直角の線" },
    "illustrated-journal": {
      name: "淡彩イラスト",
      keywords: ["イラスト手帳"],
      description: "トピック名に合わせて自動で選択。好きなイラストにも変更できます。",
    },
    "xmind-organic": {
      name: "オーガニックマップ",
      description: "柔らかなカプセル主枝、枠なし下線サブトピック、テーパー曲線",
    },
    "classic-cards": {
      name: "クラシックカード",
      description: "輪郭のはっきりした角丸カードとベジェ曲線",
    },
    "minimal-pill": {
      name: "ミニマルピル",
      description: "枠線なしの丸カプセルと極細アンダーライン",
    },
    "editorial-underline": {
      name: "エディトリアル",
      description: "太枠の中心トピックとミニマルな二重下線",
    },
    "technical-elbow": {
      name: "テクニカルエルボー",
      description: "シャープな矩形ボックスと直角折れ線コネクタ",
    },
  },
  ko: {
    "block-print": { name: "판화 포스터", description: "굵은 제목, 선명한 색상 블록과 직각 연결선" },
    "illustrated-journal": {
      name: "소프트 일러스트",
      keywords: ["그림 일기"],
      description: "주제 제목에 맞는 그림을 자동으로 고르거나 직접 선택하세요.",
    },
    "xmind-organic": {
      name: "오가닉 맵",
      description: "부드러운 캡슐 주 가지, 밑줄형 하위 토픽과 테이퍼 리본",
    },
    "classic-cards": {
      name: "클래식 카드",
      description: "선명한 테두리의 둥근 카드와 베지어 곡선",
    },
    "minimal-pill": {
      name: "미니멀 필",
      description: "테두리 없는 둥근 캡슐과 극세 밑줄",
    },
    "editorial-underline": {
      name: "에디토리얼",
      description: "굵은 프레임 중심 토픽과 미니멀 이중 밑줄",
    },
    "technical-elbow": {
      name: "테크니컬 엘보",
      description: "명확한 사각 박스와 직교 직각 연결선",
    },
  },
  es: {
    "block-print": { name: "Grabado", description: "Titulares en negrita, bloques de color y líneas en ángulo" },
    "illustrated-journal": {
      name: "Ilustración suave",
      keywords: ["Diario ilustrado"],
      description: "Ilustraciones según el título de cada tema. También puedes elegirlas.",
    },
    "xmind-organic": {
      name: "Mapa orgánico",
      description: "Ramas en cápsula suave, subtemas subrayados sin borde y cintas ahusadas",
    },
    "classic-cards": {
      name: "Tarjetas clásicas",
      description: "Tarjetas redondeadas con borde nítido y curvas Bézier",
    },
    "minimal-pill": {
      name: "Cápsula minimalista",
      description: "Cápsulas sin borde completamente redondeadas y subrayados finos",
    },
    "editorial-underline": {
      name: "Editorial",
      description: "Tema raíz con marco marcado y doble subrayado minimalista",
    },
    "technical-elbow": {
      name: "Codo técnico",
      description: "Cajas de ingeniería precisas con conectores ortogonales",
    },
  },
  fr: {
    "block-print": { name: "Gravure", description: "Titres gras, aplats de couleur et lignes angulaires" },
    "illustrated-journal": {
      name: "Illustration douce",
      keywords: ["Carnet illustré"],
      description: "Les illustrations suivent les titres. Vous pouvez aussi les choisir.",
    },
    "xmind-organic": {
      name: "Carte organique",
      description: "Branches capsules douces, sous-thèmes soulignés sans cadre et rubans effilés",
    },
    "classic-cards": {
      name: "Cartes classiques",
      description: "Cartes arrondies bordées nettes avec courbes de Bézier",
    },
    "minimal-pill": {
      name: "Pilule minimale",
      description: "Pilules sans bordure arrondies et soulignements ultra-fins",
    },
    "editorial-underline": {
      name: "Éditorial",
      description: "Thème central encadré et double soulignement minimaliste",
    },
    "technical-elbow": {
      name: "Coude technique",
      description: "Boîtes techniques nettes avec connecteurs orthogonaux",
    },
  },
  de: {
    "block-print": { name: "Blockdruck", description: "Fette Titel, kräftige Farbflächen und eckige Linien" },
    "illustrated-journal": {
      name: "Zarte Illustration",
      keywords: ["Illustratives Journal"],
      description: "Bilder passend zum Thema oder selbst aus der Galerie gewählt.",
    },
    "xmind-organic": {
      name: "Organische Map",
      description: "Weiche Kapsel-Hauptzweige, rahmenlos unterstrichene Unterthemen & zulaufende Bänder",
    },
    "classic-cards": {
      name: "Klassische Karten",
      description: "Klare abgerundete Karten mit Rahmen und Bézierkurven",
    },
    "minimal-pill": {
      name: "Minimale Kapsel",
      description: "Rahmenlose abgerundete Kapseln mit ultrafeinen Unterstreichungen",
    },
    "editorial-underline": {
      name: "Editorial",
      description: "Markant gerahmtes Hauptthema mit minimalistischer Doppelunterstreichung",
    },
    "technical-elbow": {
      name: "Technischer Winkel",
      description: "Präzise Technik-Boxen mit rechtwinkligen Verbindungslinien",
    },
  },
  pt: {
    "block-print": { name: "Gravura", description: "Títulos em negrito, blocos de cor e linhas angulares" },
    "illustrated-journal": {
      name: "Ilustração suave",
      keywords: ["Diário ilustrado"],
      description: "As ilustrações seguem os títulos. Você também pode escolhê-las.",
    },
    "xmind-organic": {
      name: "Mapa orgânico",
      description: "Ramos em cápsula suave, subtópicos sublinhados sem borda e fitas afuniladas",
    },
    "classic-cards": {
      name: "Cartões clássicos",
      description: "Cartões arredondados com borda nítida e curvas Bézier",
    },
    "minimal-pill": {
      name: "Cápsula minimalista",
      description: "Cápsulas sem borda totalmente arredondadas e sublinhados finos",
    },
    "editorial-underline": {
      name: "Editorial",
      description: "Tópico central emoldurado com duplo sublinhado minimalista",
    },
    "technical-elbow": {
      name: "Cotovelo técnico",
      description: "Caixas técnicas precisas com conectores ortogonais",
    },
  },
  ru: {
    "block-print": { name: "Гравюра", description: "Жирные заголовки, цветные блоки и ломаные линии" },
    "illustrated-journal": {
      name: "Лёгкий рисунок",
      keywords: ["Дневник с рисунками"],
      description: "Подбор иллюстраций по названию темы или вручную.",
    },
    "xmind-organic": {
      name: "Органическая карта",
      description: "Мягкие капсулы ветвей, подчёркнутые подтемы без рамок и плавные ленты",
    },
    "classic-cards": {
      name: "Классические карточки",
      description: "Чёткие скруглённые карточки с обводкой и кривыми Безье",
    },
    "minimal-pill": {
      name: "Минималистичная капсула",
      description: "Скруглённые капсулы без рамки и тончайшие подчёркивания",
    },
    "editorial-underline": {
      name: "Журнальный стиль",
      description: "Выразительная рамка корня и минималистичное двойное подчёркивание",
    },
    "technical-elbow": {
      name: "Техническая схема",
      description: "Чёткие инженерные блоки и ортогональные прямоугольные связи",
    },
  },
};

export function getSkeletonInfo(
  id: SkeletonId,
  locale: Locale = currentLocale,
): SkeletonInfo {
  return SKELETON_INFO[locale]?.[id] ?? SKELETON_INFO.en[id] ?? { name: id, description: "" };
}

const TEMPLATE_INFO: Record<Locale, Record<string, { name: string; description: string }>> = {
  zh: {
    "trail-notes": { name: "周末山野手记", description: "从湖边营地到林间小径，记下路线、鸟鸣和植物速写。" },
    "night-sky": { name: "一夜观星笔记", description: "画下月相、追踪移动的光点，留一张自己的星图。" },
    "poster-workshop": { name: "街区海报工作坊", description: "为露天电影设计海报，从标题草图到张贴后的反馈。" },
    "year-journal": {
      name: "我的年度手账",
      description: "用六幅小插画，记录这一年的日常和愿望",
    },
    "blank-organic": {
      name: "空白有机导图",
      description: "经典 XMind 有机丝带风格，适合自由发散思考",
    },
    "quarterly-okr": {
      name: "季度 OKR 拆解",
      description: "逻辑树结构 + 任务进度自动汇总",
    },
    "swot-matrix": {
      name: "SWOT 战略矩阵",
      description: "二维矩阵视图，清晰对比优势、劣势、机会与威胁",
    },
    "annual-roadmap": {
      name: "产品年度路线图",
      description: "水平时间轴展示季度关键里程碑",
    },
    "system-arch-brace": {
      name: "系统架构拆解",
      description: "括号图 + 蓝图深色工程配色",
    },
    "reading-notes": {
      name: "深度读书笔记",
      description: "暖纸手札风格，内置批注、概要与长备注示例",
    },
    "root-cause-fishbone": {
      name: "问题根因分析",
      description: "经典鱼骨因果图，适合复盘与质量排查",
    },
    "team-org": {
      name: "团队组织架构",
      description: "居中组织结构图 + 午夜霓虹暗色主题",
    },
    "product-launch": {
      name: "产品发布计划",
      description: "树型表格清晰管理上线前、中、后的跨部门检查项",
    },
    "meeting-notes": {
      name: "高效会议纪要",
      description: "缩进目录视图，快速记录议题、结论与待办行动项",
    },
    "project-wbs": {
      name: "项目任务分解 (WBS)",
      description: "黑曜鎏金逻辑树，逐层拆解阶段交付物与责任人",
    },
    "decision-tree": {
      name: "方案决策评估",
      description: "括号结构横向对比多个候选方案的收益、成本与风险",
    },
    "sprint-retro": {
      name: "敏捷迭代复盘",
      description: "四象限矩阵复盘做得好的、待改进的与下阶段行动",
    },
    "study-cornell": {
      name: "课程知识体系",
      description: "森系有机导图，串联核心概念、公式推导与习题要点",
    },
  },
  "zh-TW": {
    "trail-notes": { name: "週末山野手記", description: "從湖邊營地到林間小徑，記下路線、鳥鳴和植物速寫。" },
    "night-sky": { name: "一夜觀星筆記", description: "畫下月相、追蹤移動的光點，留一張自己的星圖。" },
    "poster-workshop": { name: "街區海報工作坊", description: "為露天電影設計海報，從標題草圖到張貼後的回饋。" },
    "year-journal": {
      name: "我的年度手帳",
      description: "用六幅小插畫，記錄這一年的日常和願望",
    },
    "blank-organic": {
      name: "空白有機導圖",
      description: "經典 XMind 有機絲帶風格，適合自由發散思考",
    },
    "quarterly-okr": {
      name: "季度 OKR 拆解",
      description: "邏輯樹結構 + 任務進度自動彙總",
    },
    "swot-matrix": {
      name: "SWOT 策略矩陣",
      description: "二維矩陣視圖，清晰對比優勢、劣勢、機會與威脅",
    },
    "annual-roadmap": {
      name: "產品年度路線圖",
      description: "水平時間軸展示季度關鍵里程碑",
    },
    "system-arch-brace": {
      name: "系統架構拆解",
      description: "括號圖 + 藍圖深色工程配色",
    },
    "reading-notes": {
      name: "深度讀書筆記",
      description: "暖紙手札風格，內建批註、概要與長備註範例",
    },
    "root-cause-fishbone": {
      name: "問題根因分析",
      description: "經典魚骨因果圖，適合復盤與品質排查",
    },
    "team-org": {
      name: "團隊組織架構",
      description: "置中組織結構圖 + 午夜霓虹暗色主題",
    },
    "product-launch": {
      name: "產品發佈計畫",
      description: "樹型表格清晰管理上線前、中、後的跨部門檢查項",
    },
    "meeting-notes": {
      name: "高效會議紀錄",
      description: "縮排目錄視圖，快速記錄議題、結論與待辦行動項",
    },
    "project-wbs": {
      name: "專案任務分解 (WBS)",
      description: "黑曜鎏金邏輯樹，逐層拆解階段交付物與負責人",
    },
    "decision-tree": {
      name: "方案決策評估",
      description: "括號結構橫向對比多個候選方案的收益、成本與風險",
    },
    "sprint-retro": {
      name: "敏捷迭代回顧",
      description: "四象限矩陣回顧做得好的、待改進的與下階段行動",
    },
    "study-cornell": {
      name: "課程知識體系",
      description: "森系有機導圖，串聯核心概念、公式推導與習題要點",
    },
  },
  en: {
    "trail-notes": { name: "Weekend Field Notes", description: "Trace a lakeside walk, sketch a leaf and note the birds you heard." },
    "night-sky": { name: "A Night of Stargazing", description: "Sketch the Moon, track moving lights and draw your own star chart." },
    "poster-workshop": { name: "Neighborhood Poster Workshop", description: "Plan a poster for an outdoor film, from first headline to street feedback." },
    "year-journal": {
      name: "My Year in Moments",
      description: "Capture everyday memories and wishes in six illustrated branches",
    },
    "blank-organic": {
      name: "Blank Organic Map",
      description: "Classic organic ribbon style for freeform brainstorming",
    },
    "quarterly-okr": {
      name: "Quarterly OKRs",
      description: "Logic tree with automatic task progress rollup",
    },
    "swot-matrix": {
      name: "SWOT Matrix",
      description: "2D matrix comparing strengths, weaknesses, opportunities & threats",
    },
    "annual-roadmap": {
      name: "Annual Roadmap",
      description: "Horizontal timeline highlighting quarterly milestones",
    },
    "system-arch-brace": {
      name: "System Architecture",
      description: "Brace map with dark blueprint engineering theme",
    },
    "reading-notes": {
      name: "Reading Notes",
      description: "Warm paper journal with callouts, summaries & markdown notes",
    },
    "root-cause-fishbone": {
      name: "Root Cause Analysis",
      description: "Classic Ishikawa fishbone diagram for retrospectives & QA",
    },
    "team-org": {
      name: "Team Org Chart",
      description: "Centered org chart with Midnight Neon dark palette",
    },
    "product-launch": {
      name: "Product Launch Plan",
      description: "Tree table tracking pre-, during-, and post-launch checklists",
    },
    "meeting-notes": {
      name: "Meeting Minutes",
      description: "Indented outline capturing decisions, action items & blockers",
    },
    "project-wbs": {
      name: "Project WBS",
      description: "Obsidian Gold logic tree breaking down phases & deliverables",
    },
    "decision-tree": {
      name: "Decision Evaluation",
      description: "Brace map comparing trade-offs, benefits & risks side by side",
    },
    "sprint-retro": {
      name: "Sprint Retrospective",
      description: "4-quadrant matrix for Keep, Problem, Try & Kudos",
    },
    "study-cornell": {
      name: "Course Study Guide",
      description: "Forest Calm organic map organizing core concepts & review points",
    },
  },
  ja: {
    "trail-notes": { name: "週末の自然手帳", description: "湖畔から森へ。歩いた道や鳥の声、葉のスケッチを残そう。" },
    "night-sky": { name: "星空の観察ノート", description: "月の形や動く光を記録して、自分だけの星図を描こう。" },
    "poster-workshop": { name: "街のポスター工房", description: "野外上映会のポスターを、見出しの案から掲示後の反応まで計画。" },
    "year-journal": {
      name: "一年の手帳",
      description: "6つのイラストとともに、日々の思い出と願いを記録",
    },
    "blank-organic": {
      name: "空白のオーガニックマップ",
      description: "自由な発想に適したクラシックな有機リボンスタイル",
    },
    "quarterly-okr": {
      name: "四半期 OKR",
      description: "タスク進捗を自動集計するロジックツリー",
    },
    "swot-matrix": {
      name: "SWOT 戦略マトリクス",
      description: "強み・弱み・機会・脅威を整理する 2D マトリクス",
    },
    "annual-roadmap": {
      name: "年間ロードマップ",
      description: "四半期ごとのマイルストーンを示す水平タイムライン",
    },
    "system-arch-brace": {
      name: "システム構成図",
      description: "ダークブループリント配色のブレースマップ",
    },
    "reading-notes": {
      name: "読書ノート",
      description: "吹き出し・サマリー・Markdown メモ付きウォーム紙スタイル",
    },
    "root-cause-fishbone": {
      name: "根本原因分析",
      description: "振り返りや品質調査に最適な特性要因図（フィッシュボーン）",
    },
    "team-org": {
      name: "チーム組織図",
      description: "ミッドナイトネオン配色の中央揃え組織図",
    },
    "product-launch": {
      name: "製品リリース計画",
      description: "リリース前・中・後の部門横断チェックリストを管理するツリー表",
    },
    "meeting-notes": {
      name: "議事録",
      description: "決定事項・アクション・課題を素早く整理するインデント一覧",
    },
    "project-wbs": {
      name: "プロジェクト WBS",
      description: "フェーズ別の成果物と担当者を分解するロジックツリー",
    },
    "decision-tree": {
      name: "意思決定評価",
      description: "候補案のメリット・コスト・リスクを横並び比較するブレース図",
    },
    "sprint-retro": {
      name: "スプリント振り返り",
      description: "Keep・Problem・Try・Kudos を整理する 4 象限マトリクス",
    },
    "study-cornell": {
      name: "学習ガイド",
      description: "重要概念・公式・復習ポイントをまとめる森系マップ",
    },
  },
  ko: {
    "trail-notes": { name: "주말 자연 수첩", description: "호숫가 산책로와 새소리를 기록하고 나뭇잎을 그려 보세요." },
    "night-sky": { name: "밤하늘 관찰 일지", description: "달과 움직이는 빛을 살펴보고 나만의 별 지도를 그려 보세요." },
    "poster-workshop": { name: "동네 포스터 공방", description: "야외 영화 포스터의 제목부터 게시 후 반응까지 계획해 보세요." },
    "year-journal": {
      name: "나의 한 해",
      description: "여섯 가지 그림으로 일상의 추억과 소망을 기록하세요",
    },
    "blank-organic": {
      name: "빈 오가닉 맵",
      description: "자유로운 브레인스토밍에 어울리는 클래식 오가닉 리본 스타일",
    },
    "quarterly-okr": {
      name: "분기 OKR",
      description: "작업 진행률을 자동 집계하는 로직 트리",
    },
    "swot-matrix": {
      name: "SWOT 전략 매트릭스",
      description: "강점·약점·기회·위협을 비교하는 2D 매트릭스",
    },
    "annual-roadmap": {
      name: "연간 로드맵",
      description: "분기별 핵심 마일스톤을 보여주는 가로 타임라인",
    },
    "system-arch-brace": {
      name: "시스템 아키텍처",
      description: "다크 블루프린트 테마의 브레이스 맵",
    },
    "reading-notes": {
      name: "독서 노트",
      description: "콜아웃, 요약, Markdown 메모가 포함된 웜 페이퍼 스타일",
    },
    "root-cause-fishbone": {
      name: "근본 원인 분석",
      description: "회고 및 품질 점검에 적합한 피시본 다이어그램",
    },
    "team-org": {
      name: "팀 조직도",
      description: "미드나이트 네온 다크 팔레트의 중앙 정렬 조직도",
    },
    "product-launch": {
      name: "제품 출시 계획",
      description: "출시 전·중·후 체크리스트를 추적하는 트리 테이블",
    },
    "meeting-notes": {
      name: "회의록",
      description: "결정 사항, 실행 과제, 블로커를 정리하는 들여쓰기 개요",
    },
    "project-wbs": {
      name: "프로젝트 WBS",
      description: "단계별 산출물과 담당자를 분해하는 옵시디언 골드 로직 트리",
    },
    "decision-tree": {
      name: "의사결정 평가",
      description: "대안별 이점·비용·리스크를 나란히 비교하는 브레이스 맵",
    },
    "sprint-retro": {
      name: "스프린트 회고",
      description: "Keep, Problem, Try, Kudos를 정리하는 4사분면 매트릭스",
    },
    "study-cornell": {
      name: "학습 가이드",
      description: "핵심 개념과 복습 포인트를 연결하는 포레스트 캄 오가닉 맵",
    },
  },
  es: {
    "trail-notes": { name: "Diario de campo", description: "Traza el paseo junto al lago, dibuja una hoja y anota los cantos de aves." },
    "night-sky": { name: "Una noche de estrellas", description: "Dibuja la Luna, sigue las luces en movimiento y crea tu propio mapa estelar." },
    "poster-workshop": { name: "Taller de carteles del barrio", description: "Crea un cartel para el cine al aire libre, del primer título a las reacciones del público." },
    "year-journal": {
      name: "Mi año en recuerdos",
      description: "Recoge recuerdos cotidianos y deseos en seis ramas ilustradas",
    },
    "blank-organic": {
      name: "Mapa orgánico en blanco",
      description: "Estilo clásico de cinta orgánica para lluvia de ideas libre",
    },
    "quarterly-okr": {
      name: "OKR trimestrales",
      description: "Árbol lógico con cálculo automático del progreso de tareas",
    },
    "swot-matrix": {
      name: "Matriz FODA",
      description: "Matriz 2D para comparar fortalezas, debilidades, oportunidades y amenazas",
    },
    "annual-roadmap": {
      name: "Hoja de ruta anual",
      description: "Línea de tiempo horizontal con los hitos trimestrales",
    },
    "system-arch-brace": {
      name: "Arquitectura de sistemas",
      description: "Mapa de llaves con tema oscuro de plano técnico",
    },
    "reading-notes": {
      name: "Notas de lectura",
      description: "Estilo papel cálido con anotaciones, resúmenes y notas Markdown",
    },
    "root-cause-fishbone": {
      name: "Análisis de causa raíz",
      description: "Diagrama clásico de Ishikawa para retrospectivas y control de calidad",
    },
    "team-org": {
      name: "Organigrama del equipo",
      description: "Organigrama centrado con paleta oscura Neón nocturno",
    },
    "product-launch": {
      name: "Plan de lanzamiento",
      description: "Tabla jerárquica con listas previas, durante y posteriores al lanzamiento",
    },
    "meeting-notes": {
      name: "Acta de reunión",
      description: "Esquema sangrado para decisiones, acciones y bloqueos",
    },
    "project-wbs": {
      name: "EDT del proyecto (WBS)",
      description: "Árbol lógico Obsidiana dorada que desglosa fases y entregables",
    },
    "decision-tree": {
      name: "Evaluación de decisiones",
      description: "Mapa de llaves para comparar beneficios, costes y riesgos",
    },
    "sprint-retro": {
      name: "Retrospectiva de sprint",
      description: "Matriz de 4 cuadrantes para Keep, Problem, Try y Kudos",
    },
    "study-cornell": {
      name: "Guía de estudio",
      description: "Mapa orgánico Bosque sereno con conceptos clave y repaso",
    },
  },
  fr: {
    "trail-notes": { name: "Carnet de randonnée", description: "Tracez le sentier du lac, dessinez une feuille et notez les chants d’oiseaux." },
    "night-sky": { name: "Une nuit à la belle étoile", description: "Dessinez la Lune, suivez les points lumineux et créez votre carte du ciel." },
    "poster-workshop": { name: "Atelier d’affiches du quartier", description: "Créez une affiche de cinéma en plein air, du titre aux réactions du public." },
    "year-journal": {
      name: "Mon année en souvenirs",
      description: "Gardez une trace de vos souvenirs et de vos souhaits sur six branches illustrées",
    },
    "blank-organic": {
      name: "Carte organique vierge",
      description: "Style ruban organique classique pour le brainstorming libre",
    },
    "quarterly-okr": {
      name: "OKR trimestriels",
      description: "Arbre logique avec suivi automatique de l'avancement des tâches",
    },
    "swot-matrix": {
      name: "Matrice SWOT",
      description: "Matrice 2D comparant forces, faiblesses, opportunités et menaces",
    },
    "annual-roadmap": {
      name: "Feuille de route annuelle",
      description: "Frise chronologique horizontale présentant les jalons trimestriels",
    },
    "system-arch-brace": {
      name: "Architecture système",
      description: "Carte à accolades avec thème d'ingénierie Plan bleu sombre",
    },
    "reading-notes": {
      name: "Notes de lecture",
      description: "Carnet papier chaud avec annotations, résumés et notes Markdown",
    },
    "root-cause-fishbone": {
      name: "Analyse des causes racines",
      description: "Diagramme d'Ishikawa classique pour rétrospectives et qualité",
    },
    "team-org": {
      name: "Organigramme d'équipe",
      description: "Organigramme centré avec palette sombre Néon de minuit",
    },
    "product-launch": {
      name: "Plan de lancement produit",
      description: "Tableau arborescent des vérifications avant, pendant et après lancement",
    },
    "meeting-notes": {
      name: "Compte rendu de réunion",
      description: "Plan indenté regroupant décisions, actions et blocages",
    },
    "project-wbs": {
      name: "Découpage projet (WBS)",
      description: "Arbre logique Obsidienne dorée détaillant phases et livrables",
    },
    "decision-tree": {
      name: "Évaluation des options",
      description: "Carte à accolades comparant bénéfices, coûts et risques",
    },
    "sprint-retro": {
      name: "Rétrospective de sprint",
      description: "Matrice à 4 quadrants pour Keep, Problem, Try et Kudos",
    },
    "study-cornell": {
      name: "Guide d'étude",
      description: "Carte organique Forêt sereine structurant concepts et révisions",
    },
  },
  de: {
    "trail-notes": { name: "Mein Naturtagebuch", description: "Halte den Weg am See, eine Blattskizze und die Vogelstimmen fest." },
    "night-sky": { name: "Eine Nacht unter Sternen", description: "Skizziere den Mond, verfolge Lichtpunkte und zeichne deine eigene Sternkarte." },
    "poster-workshop": { name: "Plakatwerkstatt im Viertel", description: "Gestalte ein Plakat fürs Freiluftkino, vom ersten Titel bis zum Feedback vor Ort." },
    "year-journal": {
      name: "Mein Jahresjournal",
      description: "Sechs illustrierte Zweige für Erinnerungen und Wünsche",
    },
    "blank-organic": {
      name: "Leere organische Map",
      description: "Klassischer organischer Bandstil für freies Brainstorming",
    },
    "quarterly-okr": {
      name: "Quartals-OKRs",
      description: "Logikbaum mit automatischer Aufgabenfortschritts-Berechnung",
    },
    "swot-matrix": {
      name: "SWOT-Matrix",
      description: "2D-Matrix zum Vergleich von Stärken, Schwächen, Chancen und Risiken",
    },
    "annual-roadmap": {
      name: "Jahres-Roadmap",
      description: "Horizontale Zeitleiste für zentrale Quartalsmeilensteine",
    },
    "system-arch-brace": {
      name: "Systemarchitektur",
      description: "Klammerdiagramm im dunklen Blaupause-Technikdesign",
    },
    "reading-notes": {
      name: "Lesenotizen",
      description: "Warmes Papier-Journal mit Hinweisen, Zusammenfassungen & Markdown-Notizen",
    },
    "root-cause-fishbone": {
      name: "Ursachenanalyse",
      description: "Klassisches Ishikawa-Fischgrätendiagramm für Retrospektiven & QA",
    },
    "team-org": {
      name: "Team-Organigramm",
      description: "Zentriertes Organigramm in dunkler Mitternachtsneon-Palette",
    },
    "product-launch": {
      name: "Produktlaunch-Plan",
      description: "Baumtabelle für Checklisten vor, während und nach dem Launch",
    },
    "meeting-notes": {
      name: "Besprechungsprotokoll",
      description: "Eingerückte Gliederung für Beschlüsse, Aufgaben & Blocker",
    },
    "project-wbs": {
      name: "Projektstrukturplan (PSP)",
      description: "Obsidiangold-Logikbaum für Phasen, Lieferobjekte & Verantwortliche",
    },
    "decision-tree": {
      name: "Entscheidungsbewertung",
      description: "Klammerdiagramm zum direkten Vergleich von Nutzen, Kosten & Risiken",
    },
    "sprint-retro": {
      name: "Sprint-Retrospektive",
      description: "4-Quadranten-Matrix für Keep, Problem, Try & Kudos",
    },
    "study-cornell": {
      name: "Lernleitfaden",
      description: "Organische Waldruhe-Map für Kernkonzepte und Wiederholungspunkte",
    },
  },
  pt: {
    "trail-notes": { name: "Caderno de campo", description: "Trace a trilha do lago, desenhe uma folha e anote o canto dos pássaros." },
    "night-sky": { name: "Uma noite de estrelas", description: "Desenhe a Lua, siga as luzes em movimento e crie sua carta celeste." },
    "poster-workshop": { name: "Oficina de cartazes do bairro", description: "Planeje um cartaz de cinema ao ar livre, do título à reação do público." },
    "year-journal": {
      name: "Meu ano em momentos",
      description: "Registre lembranças do cotidiano e desejos em seis ramos ilustrados",
    },
    "blank-organic": {
      name: "Mapa orgânico em branco",
      description: "Estilo clássico de fita orgânica para brainstorming livre",
    },
    "quarterly-okr": {
      name: "OKRs trimestrais",
      description: "Árvore lógica com cálculo automático de progresso de tarefas",
    },
    "swot-matrix": {
      name: "Matriz SWOT",
      description: "Matriz 2D comparando forças, fraquezas, oportunidades e ameaças",
    },
    "annual-roadmap": {
      name: "Roteiro anual",
      description: "Linha do tempo horizontal destacando marcos trimestrais",
    },
    "system-arch-brace": {
      name: "Arquitetura de sistemas",
      description: "Mapa de chaves com tema escuro Projeto técnico",
    },
    "reading-notes": {
      name: "Notas de leitura",
      description: "Estilo papel quente com comentários, resumos e notas em Markdown",
    },
    "root-cause-fishbone": {
      name: "Análise de causa raiz",
      description: "Diagrama clássico de Ishikawa para retrospectivas e QA",
    },
    "team-org": {
      name: "Organograma da equipe",
      description: "Organograma centralizado com paleta escura Neon meia-noite",
    },
    "product-launch": {
      name: "Plano de lançamento",
      description: "Tabela em árvore para listas pré, durante e pós-lançamento",
    },
    "meeting-notes": {
      name: "Ata de reunião",
      description: "Esboço recuado para decisões, ações e impedimentos",
    },
    "project-wbs": {
      name: "EAP do projeto (WBS)",
      description: "Árvore lógica Obsidiana dourada detalhando fases e entregas",
    },
    "decision-tree": {
      name: "Avaliação de decisões",
      description: "Mapa de chaves comparando benefícios, custos e riscos lado a lado",
    },
    "sprint-retro": {
      name: "Retrospectiva de sprint",
      description: "Matriz de 4 quadrantes para Keep, Problem, Try e Kudos",
    },
    "study-cornell": {
      name: "Guia de estudos",
      description: "Mapa orgânico Floresta serena organizando conceitos e revisão",
    },
  },
  ru: {
    "trail-notes": { name: "Полевой дневник", description: "Наметьте маршрут у озера, зарисуйте лист и запишите пение птиц." },
    "night-sky": { name: "Ночь под звёздами", description: "Зарисуйте Луну, проследите за огнями и составьте свою карту неба." },
    "poster-workshop": { name: "Мастерская афиш", description: "Создайте афишу для уличного кино: от первого заголовка до откликов зрителей." },
    "year-journal": {
      name: "Мой год в дневнике",
      description: "Сохраните воспоминания и мечты на шести ветвях с иллюстрациями",
    },
    "blank-organic": {
      name: "Пустая органическая карта",
      description: "Классический органический стиль лент для свободного мозгового штурма",
    },
    "quarterly-okr": {
      name: "Квартальные OKR",
      description: "Логическое дерево с автоматическим подсчётом прогресса задач",
    },
    "swot-matrix": {
      name: "SWOT-матрица",
      description: "2D-матрица сильных и слабых сторон, возможностей и угроз",
    },
    "annual-roadmap": {
      name: "Годовая дорожная карта",
      description: "Горизонтальная шкала времени с квартальными вехами",
    },
    "system-arch-brace": {
      name: "Системная архитектура",
      description: "Диаграмма со скобками в тёмной инженерной теме «Чертёж»",
    },
    "reading-notes": {
      name: "Конспект книги",
      description: "Стиль тёплой бумаги с выносками, итогами и заметками Markdown",
    },
    "root-cause-fishbone": {
      name: "Анализ первопричин",
      description: "Классическая диаграмма Исикавы для ретроспектив и контроля качества",
    },
    "team-org": {
      name: "Оргструктура команды",
      description: "Центрированная оргсхема в тёмной палитре «Полуночный неон»",
    },
    "product-launch": {
      name: "План запуска продукта",
      description: "Древовидная таблица чек-листов до, во время и после релиза",
    },
    "meeting-notes": {
      name: "Протокол встречи",
      description: "Структурированный план для решений, задач и блокеров",
    },
    "project-wbs": {
      name: "ИСР проекта (WBS)",
      description: "Логическое дерево «Обсидиан и золото» по этапам и результатам",
    },
    "decision-tree": {
      name: "Оценка решений",
      description: "Диаграмма со скобками для сравнения выгод, затрат и рисков",
    },
    "sprint-retro": {
      name: "Ретроспектива спринта",
      description: "Матрица из 4 квадрантов: Keep, Problem, Try и Kudos",
    },
    "study-cornell": {
      name: "Учебный конспект",
      description: "Органическая карта «Спокойный лес» для ключевых понятий и повторения",
    },
  },
};

export function getTemplateInfo(
  id: string,
  locale: Locale = currentLocale,
  fallback?: { name: string; description: string },
): { name: string; description: string } {
  return TEMPLATE_INFO[locale]?.[id] ?? TEMPLATE_INFO.en[id] ?? fallback ?? { name: id, description: "" };
}
