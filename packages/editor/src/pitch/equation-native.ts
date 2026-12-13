import { MAX_EQUATION_LATEX_LENGTH } from "@loomind/core";

/**
 * Converts common LaTeX math expressions into clean typographic Unicode
 * mathematical text for native PowerPoint shapes (`Cambria Math`) while
 * preserving the original LaTeX verbatim in speaker notes for editing and
 * provenance. Handles fractions, superscripts/subscripts, Greek symbols,
 * roots, operators, and multiline aligned environments cleanly in both Node
 * and browser runtimes with zero DOM dependency.
 */

const LATEX_SYMBOLS: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε",
  zeta: "ζ", eta: "η", theta: "θ", vartheta: "ϑ", iota: "ι", kappa: "κ",
  lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", rho: "ρ", sigma: "σ",
  tau: "τ", upsilon: "υ", phi: "φ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π",
  Sigma: "Σ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
  pm: "±", mp: "∓", times: "×", div: "÷", cdot: "·", ast: "∗", star: "⋆",
  leq: "≤", le: "≤", geq: "≥", ge: "≥", neq: "≠", ne: "≠", approx: "≈",
  equiv: "≡", sim: "∼", simeq: "≃", propto: "∝", infty: "∞",
  sum: "∑", prod: "∏", int: "∫", iint: "∬", oint: "∮", partial: "∂", nabla: "∇",
  forall: "∀", exists: "∃", in: "∈", notin: "∉", subset: "⊂", subseteq: "⊆",
  supset: "⊃", supseteq: "⊇", cup: "∪", cap: "∩", emptyset: "∅",
  to: "→", rightarrow: "→", leftarrow: "←", Rightarrow: "⇒", Leftarrow: "⇐",
  leftrightarrow: "↔", Leftrightarrow: "⇔", mapsto: "↦",
  ldots: "…", cdots: "⋯", vdots: "⋮", ddots: "⋱",
  degree: "°", circ: "∘", bullet: "•", langle: "⟨", rangle: "⟩",
  quad: "  ", qquad: "    ", ",": " ", ";": " ", "!": "", " ": " ",
  "%": "%", "&": "&", "_": "_", "{": "{", "}": "}", "$": "$", "#": "#",
};

const SUPERSCRIPTS: Record<string, string> = {
  "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹",
  "+": "⁺", "-": "⁻", "=": "⁼", "(": "⁽", ")": "⁾",
  n: "ⁿ", i: "ⁱ", a: "ᵃ", b: "ᵇ", c: "ᶜ", d: "ᵈ", e: "ᵉ", f: "ᶠ", g: "ᵍ", h: "ʰ",
  j: "ʲ", k: "ᵏ", l: "ˡ", m: "ᵐ", o: "ᵒ", p: "ᵖ", r: "ʳ", s: "ˢ", t: "ᵗ", u: "ᵘ",
  v: "ᵛ", w: "ʷ", x: "ˣ", y: "ʸ", z: "ᶻ",
  A: "ᴬ", B: "ᴮ", D: "ᴰ", E: "ᴱ", G: "ᴳ", H: "ᴴ", I: "ᴵ", J: "ᴶ", K: "ᴷ", L: "ᴸ",
  M: "ᴹ", N: "ᴺ", O: "ᴼ", P: "ᴾ", R: "ᴿ", T: "ᵀ", U: "ᵁ", V: "ⱽ", W: "ᵂ",
};

const SUBSCRIPTS: Record<string, string> = {
  "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄", "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉",
  "+": "₊", "-": "₋", "=": "₌", "(": "₍", ")": "₎",
  a: "ₐ", e: "ₑ", h: "ₕ", i: "ᵢ", j: "ⱼ", k: "ₖ", l: "ₗ", m: "ₘ", n: "ₙ",
  o: "ₒ", p: "ₚ", r: "ᵣ", s: "ₛ", t: "ₜ", u: "ᵤ", v: "ᵥ", x: "ₓ",
};

export interface NativeEquationRun {
  text: string;
  superscript?: boolean;
  subscript?: boolean;
  italic?: boolean;
}

export interface NativeEquationPresentation {
  /** Readable formatted lines for native PowerPoint text shapes. */
  displayLines: string[];
  /** Styled PPTX text runs supporting true superscript/subscript fallback. */
  runs: NativeEquationRun[];
  /** Plain single-string representation for accessibility & fallback. */
  plainText: string;
  /** Original LaTeX preserved verbatim for notes and provenance. */
  sourceLatex: string;
}

function readBracedGroup(src: string, startIndex: number): { content: string; nextIndex: number } {
  let i = startIndex;
  while (i < src.length && src[i] === " ") i++;
  if (i >= src.length) return { content: "", nextIndex: i };
  if (src[i] !== "{") {
    if (src[i] === "\\") {
      const m = /^\\([A-Za-z]+|.)/.exec(src.slice(i));
      if (m) return { content: m[0], nextIndex: i + m[0].length };
    }
    return { content: src[i], nextIndex: i + 1 };
  }
  let depth = 0;
  const start = i + 1;
  for (; i < src.length; i++) {
    if (src[i] === "\\" && i + 1 < src.length) {
      i++;
      continue;
    }
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return { content: src.slice(start, i), nextIndex: i + 1 };
    }
  }
  return { content: src.slice(start), nextIndex: src.length };
}

function toScriptUnicode(text: string, table: Record<string, string>): string | null {
  let out = "";
  for (const ch of text) {
    if (ch === " ") continue;
    const mapped = table[ch];
    if (!mapped) return null;
    out += mapped;
  }
  return out;
}

function formatLineToRuns(line: string, depth = 0): NativeEquationRun[] {
  if (depth > 8) return [{ text: line }];
  const runs: NativeEquationRun[] = [];
  const push = (run: NativeEquationRun) => {
    if (!run.text) return;
    const prev = runs[runs.length - 1];
    if (prev && prev.superscript === run.superscript && prev.subscript === run.subscript && prev.italic === run.italic) {
      prev.text += run.text;
    } else {
      runs.push(run);
    }
  };

  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === "&") {
      push({ text: " " });
      i++;
      continue;
    }
    if (ch === "{" || ch === "}") {
      i++;
      continue;
    }
    if (ch === "^" || ch === "_") {
      const isSup = ch === "^";
      const group = readBracedGroup(line, i + 1);
      i = group.nextIndex;
      const innerText = formatLineToRuns(group.content, depth + 1).map((r) => r.text).join("").trim();
      const unicode = toScriptUnicode(innerText, isSup ? SUPERSCRIPTS : SUBSCRIPTS);
      if (unicode) {
        push({ text: unicode });
      } else if (innerText) {
        push({ text: innerText, ...(isSup ? { superscript: true } : { subscript: true }) });
      }
      continue;
    }
    if (ch === "\\") {
      if (line[i + 1] === "\\") {
        push({ text: "\n" });
        i += 2;
        continue;
      }
      const cmdMatch = /^\\([A-Za-z]+|[^A-Za-z])/.exec(line.slice(i));
      if (!cmdMatch) {
        i++;
        continue;
      }
      const cmd = cmdMatch[1];
      i += cmdMatch[0].length;

      if (cmd === "frac" || cmd === "dfrac" || cmd === "tfrac") {
        const num = readBracedGroup(line, i);
        const den = readBracedGroup(line, num.nextIndex);
        i = den.nextIndex;
        const numStr = formatLineToRuns(num.content, depth + 1).map((r) => r.text).join("").trim();
        const denStr = formatLineToRuns(den.content, depth + 1).map((r) => r.text).join("").trim();
        const wrapNum = /[+\-\s]/.test(numStr) && !(numStr.startsWith("(") && numStr.endsWith(")")) ? `(${numStr})` : numStr;
        const wrapDen = /[+\-\s]/.test(denStr) && !(denStr.startsWith("(") && denStr.endsWith(")")) ? `(${denStr})` : denStr;
        push({ text: `${wrapNum} / ${wrapDen}` });
        continue;
      }
      if (cmd === "sqrt") {
        // Optional root degree: \sqrt[3]{x}
        let degree = "";
        while (i < line.length && line[i] === " ") i++;
        if (line[i] === "[") {
          const endBracket = line.indexOf("]", i + 1);
          if (endBracket > i) {
            degree = line.slice(i + 1, endBracket).trim();
            i = endBracket + 1;
          }
        }
        const radicand = readBracedGroup(line, i);
        i = radicand.nextIndex;
        const inner = formatLineToRuns(radicand.content, depth + 1).map((r) => r.text).join("").trim();
        const prefix = degree === "3" ? "∛" : degree === "4" ? "∜" : degree ? `${toScriptUnicode(degree, SUPERSCRIPTS) ?? degree}√` : "√";
        push({ text: inner.length > 1 ? `${prefix}(${inner})` : `${prefix}${inner}` });
        continue;
      }
      if (cmd === "text" || cmd === "mathrm" || cmd === "mathbf" || cmd === "operatorname" || cmd === "mathit") {
        const group = readBracedGroup(line, i);
        i = group.nextIndex;
        const inner = formatLineToRuns(group.content, depth + 1).map((r) => r.text).join("");
        push({ text: inner });
        continue;
      }
      if (cmd === "left" || cmd === "right" || cmd === "big" || cmd === "Big" || cmd === "displaystyle" || cmd === "textstyle") {
        // Consume optional "." delimiter after \left/\right
        if ((cmd === "left" || cmd === "right") && line[i] === ".") i++;
        continue;
      }
      if (cmd === "begin" || cmd === "end") {
        const env = readBracedGroup(line, i);
        i = env.nextIndex;
        continue;
      }
      if (cmd in LATEX_SYMBOLS) {
        push({ text: LATEX_SYMBOLS[cmd] });
        continue;
      }
      // Common function names like \sin, \log, \lim, \max, \min
      if (/^(?:sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|sinh|cosh|tanh|log|ln|exp|lim|max|min|sup|inf|det|dim|ker|arg|deg|gcd|Pr)$/.test(cmd)) {
        push({ text: cmd });
        continue;
      }
      push({ text: cmd });
      continue;
    }
    push({ text: ch });
    i++;
  }
  return runs;
}

/**
 * Formats LaTeX into a clean multi-line / superscripted native PowerPoint
 * presentation while retaining the exact original LaTeX for speaker notes.
 */
export function formatLatexForNativePptx(rawLatex: string): NativeEquationPresentation {
  const sourceLatex = rawLatex.trim();
  const bounded = sourceLatex.length > MAX_EQUATION_LATEX_LENGTH
    ? `${sourceLatex.slice(0, MAX_EQUATION_LATEX_LENGTH)}…`
    : sourceLatex;

  // Strip surrounding align/gathered/cases environment markers while splitting on `\\`.
  const cleaned = bounded
    .replace(/\\begin\{(?:aligned|align\*?|gathered|gather\*?|cases|matrix|pmatrix|bmatrix|split)\}/g, "")
    .replace(/\\end\{(?:aligned|align\*?|gathered|gather\*?|cases|matrix|pmatrix|bmatrix|split)\}/g, "")
    .trim();

  const rawLines = cleaned.split(/\\\\|\r?\n/).map((part) => part.trim()).filter(Boolean);
  const effectiveLines = rawLines.length > 0 ? rawLines : [cleaned];

  const allRuns: NativeEquationRun[] = [];
  const displayLines: string[] = [];

  effectiveLines.forEach((part, idx) => {
    const lineRuns = formatLineToRuns(part);
    const lineText = lineRuns.map((r) => r.text).join("").replace(/\s{2,}/g, " ").trim();
    if (!lineText) return;
    if (displayLines.length > 0 && idx > 0) {
      allRuns.push({ text: "\n" });
    }
    displayLines.push(lineText);
    for (const r of lineRuns) {
      const normalized = r.text.replace(/\s{2,}/g, " ");
      if (normalized) allRuns.push({ ...r, text: normalized });
    }
  });

  const plainText = displayLines.join("\n") || bounded;
  return {
    displayLines: displayLines.length > 0 ? displayLines : [bounded],
    runs: allRuns.length > 0 ? allRuns : [{ text: bounded }],
    plainText,
    sourceLatex,
  };
}
