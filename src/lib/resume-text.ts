/**
 * The words in a resume PDF, as lines, in reading order.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-30)
 *
 * Jamar, on the candidate deck: "simply convert the info from their
 * resume into what the client sees when they click on their card."
 * That needs the text out of the file, and pdf-lib, which is already
 * here, reads a PDF's structure but not its text.
 *
 * So this walks the page's drawing instructions, keeps track of where
 * the pen is, and maps glyph codes back to characters through the
 * font's own ToUnicode table. It covers what Word, Google Docs,
 * LibreOffice and browsers export.
 *
 * What it cannot read is a scan or a design exported as a picture.
 * Those come back with no lines, and the caller says so and leaves
 * the box open for typing. It never guesses at words: a glyph with no
 * mapping is dropped rather than printed as a wrong letter.
 *
 * The file came from an applicant, so everything is bounded: pages,
 * nesting, and total text.
 * ─────────────────────────────────────────────────────────────
 */
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  decodePDFRawStream,
  type PDFContext,
  type PDFObject,
} from "pdf-lib";

export interface ResumeLine {
  text: string;
  /** Left edge, in page units. Tells a wrapped bullet from a new line. */
  x: number;
  size: number;
}

const MAX_PAGES = 12;
const MAX_CHARS = 60_000;
const MAX_STREAM = 8 * 1024 * 1024;
const MAX_DEPTH = 5;

type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

// ── Tokens ──

type Token =
  | { t: "num"; v: number }
  | { t: "str"; v: number[] }
  | { t: "name"; v: string }
  | { t: "arr"; v: Token[] }
  | { t: "op"; v: string }
  | { t: "end" };

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37]);

class Lexer {
  private i = 0;
  constructor(private readonly b: Uint8Array) {}

  private skip() {
    for (;;) {
      while (this.i < this.b.length && WS.has(this.b[this.i])) this.i += 1;
      if (this.b[this.i] !== 37) return;
      while (this.i < this.b.length && this.b[this.i] !== 10 && this.b[this.i] !== 13) this.i += 1;
    }
  }

  private word(): string {
    const start = this.i;
    while (this.i < this.b.length && !WS.has(this.b[this.i]) && !DELIM.has(this.b[this.i])) this.i += 1;
    return Buffer.from(this.b.subarray(start, this.i)).toString("latin1");
  }

  private literal(): number[] {
    const out: number[] = [];
    let depth = 1;
    this.i += 1;
    while (this.i < this.b.length) {
      const c = this.b[this.i++];
      if (c === 92) {
        const n = this.b[this.i++];
        const map: Record<number, number> = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 };
        if (n >= 48 && n <= 55) {
          let v = n - 48;
          for (let k = 0; k < 2 && this.b[this.i] >= 48 && this.b[this.i] <= 55; k += 1) {
            v = v * 8 + (this.b[this.i++] - 48);
          }
          out.push(v & 255);
        } else if (n === 13) {
          if (this.b[this.i] === 10) this.i += 1;
        } else if (n !== 10 && n !== undefined) {
          out.push(map[n] ?? n);
        }
        continue;
      }
      if (c === 40) depth += 1;
      if (c === 41 && (depth -= 1) === 0) break;
      out.push(c);
    }
    return out;
  }

  private hex(): number[] {
    let digits = "";
    this.i += 1;
    while (this.i < this.b.length && this.b[this.i] !== 62) {
      const ch = String.fromCharCode(this.b[this.i++]);
      if (/[0-9A-Fa-f]/.test(ch)) digits += ch;
    }
    this.i += 1;
    if (digits.length % 2) digits += "0";
    return [...Buffer.from(digits, "hex")];
  }

  /** Inline image bytes are not instructions. Step over them. */
  skipInlineImage() {
    while (this.i < this.b.length - 2) {
      if (
        WS.has(this.b[this.i]) &&
        this.b[this.i + 1] === 69 &&
        this.b[this.i + 2] === 73 &&
        (this.i + 3 >= this.b.length || WS.has(this.b[this.i + 3]))
      ) {
        this.i += 3;
        return;
      }
      this.i += 1;
    }
    this.i = this.b.length;
  }

  next(depth = 0): Token {
    this.skip();
    if (this.i >= this.b.length) return { t: "end" };
    const c = this.b[this.i];
    if (c === 40) return { t: "str", v: this.literal() };
    if (c === 60) {
      if (this.b[this.i + 1] === 60) {
        this.i += 2;
        return { t: "op", v: "<<" };
      }
      return { t: "str", v: this.hex() };
    }
    if (c === 62) {
      this.i += this.b[this.i + 1] === 62 ? 2 : 1;
      return { t: "op", v: ">>" };
    }
    if (c === 47) {
      this.i += 1;
      const raw = this.word();
      return {
        t: "name",
        v: raw.replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))),
      };
    }
    if (c === 91) {
      this.i += 1;
      const v: Token[] = [];
      while (depth < 20) {
        const tok = this.next(depth + 1);
        if (tok.t === "end" || (tok.t === "op" && tok.v === "]")) break;
        v.push(tok);
      }
      return { t: "arr", v };
    }
    if (DELIM.has(c)) {
      this.i += 1;
      return { t: "op", v: String.fromCharCode(c) };
    }
    const w = this.word();
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) return { t: "num", v: parseFloat(w) };
    return { t: "op", v: w };
  }
}

// ── Fonts ──

interface Font {
  bytesPerCode: 1 | 2;
  map: Map<number, string>;
  /** Codes with no entry in `map` fall back to this. Null means drop. */
  fallback: ((code: number) => string) | null;
  width: (code: number) => number;
}

/** The printable half of WinAnsi that differs from Latin-1. */
const WIN_ANSI: Record<number, string> = {
  0x80: "€", 0x82: "‚", 0x83: "ƒ", 0x84: "„", 0x85: "…", 0x86: "†", 0x87: "‡", 0x88: "ˆ",
  0x89: "‰", 0x8a: "Š", 0x8b: "‹", 0x8c: "Œ", 0x8e: "Ž", 0x91: "‘", 0x92: "’", 0x93: "“",
  0x94: "”", 0x95: "•", 0x96: "–", 0x97: "—", 0x98: "˜", 0x99: "™", 0x9a: "š", 0x9b: "›",
  0x9c: "œ", 0x9e: "ž", 0x9f: "Ÿ",
};

const GLYPHS: Record<string, string> = {
  space: " ", bullet: "•", endash: "–", emdash: "—", hyphen: "-", minus: "-", period: ".",
  comma: ",", colon: ":", semicolon: ";", slash: "/", bar: "|", at: "@", ampersand: "&",
  parenleft: "(", parenright: ")", quoteright: "’", quoteleft: "‘", quotedblleft: "“",
  quotedblright: "”", quotesingle: "'", quotedbl: '"', percent: "%", dollar: "$", plus: "+",
  numbersign: "#", underscore: "_", exclam: "!", question: "?", asterisk: "*", equal: "=",
  bracketleft: "[", bracketright: "]", periodcentered: "·", ellipsis: "…",
  fi: "fi", fl: "fl", ff: "ff", ffi: "ffi", ffl: "ffl", f_i: "fi", f_l: "fl", t_i: "ti", t_t: "tt",
  zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7",
  eight: "8", nine: "9", eacute: "é", egrave: "è", ntilde: "ñ", uacute: "ú", oacute: "ó",
  aacute: "á", iacute: "í", ccedilla: "ç", udieresis: "ü", odieresis: "ö", adieresis: "ä",
};

function glyphText(name: string): string | null {
  if (GLYPHS[name] !== undefined) return GLYPHS[name];
  if (/^[A-Za-z]$/.test(name)) return name;
  const uni = name.match(/^uni([0-9A-Fa-f]{4})/) ?? name.match(/^u([0-9A-Fa-f]{4,6})$/);
  if (uni) return safeCodePoint(parseInt(uni[1], 16));
  return null;
}

function safeCodePoint(n: number): string {
  return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "";
}

const codeOf = (bytes: number[]) => bytes.reduce((n, b) => n * 256 + b, 0);

function utf16(bytes: number[]): string {
  let out = "";
  for (let i = 0; i + 1 < bytes.length; i += 2) out += String.fromCharCode(bytes[i] * 256 + bytes[i + 1]);
  return out;
}

function parseToUnicode(bytes: Uint8Array): { map: Map<number, string>; codeBytes: number } {
  const lex = new Lexer(bytes);
  const map = new Map<number, string>();
  let codeBytes = 0;
  let stack: Token[] = [];
  for (let guard = 0; guard < 400_000; guard += 1) {
    const tok = lex.next();
    if (tok.t === "end") break;
    if (tok.t !== "op") {
      stack.push(tok);
      continue;
    }
    if (tok.v === "endcodespacerange") {
      for (const s of stack) if (s.t === "str") codeBytes = Math.max(codeBytes, s.v.length);
    } else if (tok.v === "endbfchar") {
      for (let i = 0; i + 1 < stack.length; i += 2) {
        const [a, b] = [stack[i], stack[i + 1]];
        if (a.t === "str" && b.t === "str") map.set(codeOf(a.v), utf16(b.v));
      }
    } else if (tok.v === "endbfrange") {
      for (let i = 0; i + 2 < stack.length; i += 3) {
        const [a, b, c] = [stack[i], stack[i + 1], stack[i + 2]];
        if (a.t !== "str" || b.t !== "str") continue;
        const lo = codeOf(a.v);
        const hi = Math.min(codeOf(b.v), lo + 65535);
        for (let code = lo; code <= hi; code += 1) {
          if (c.t === "arr") {
            const item = c.v[code - lo];
            if (item?.t === "str") map.set(code, utf16(item.v));
          } else if (c.t === "str") {
            const base = utf16(c.v);
            const last = base.length - 1;
            if (last >= 0) {
              map.set(code, base.slice(0, last) + String.fromCharCode(base.charCodeAt(last) + code - lo));
            }
          }
        }
      }
    }
    stack = [];
  }
  return { map, codeBytes };
}

function streamBytes(obj: PDFObject | undefined): Uint8Array | null {
  if (!(obj instanceof PDFRawStream)) return null;
  const out = decodePDFRawStream(obj).decode();
  return out.length > MAX_STREAM ? null : out;
}

function numberOf(obj: PDFObject | undefined): number | null {
  return obj instanceof PDFNumber ? obj.asNumber() : null;
}

function loadFont(ctx: PDFContext, dict: PDFDict): Font {
  const get = (d: PDFDict, key: string) => ctx.lookup(d.get(PDFName.of(key)));
  const composite = get(dict, "Subtype") === PDFName.of("Type0");
  const cmapBytes = streamBytes(get(dict, "ToUnicode"));
  const cmap = cmapBytes ? parseToUnicode(cmapBytes) : null;
  const map = cmap?.map ?? new Map<number, string>();
  const widths = new Map<number, number>();
  let fallbackWidth = 500;

  if (composite) {
    const kids = get(dict, "DescendantFonts");
    const child = kids instanceof PDFArray ? ctx.lookup(kids.get(0)) : undefined;
    if (child instanceof PDFDict) {
      fallbackWidth = numberOf(get(child, "DW")) ?? 1000;
      const w = get(child, "W");
      if (w instanceof PDFArray) {
        const items = w.asArray().map((o) => ctx.lookup(o));
        for (let i = 0; i < items.length; ) {
          const first = numberOf(items[i]);
          const second = items[i + 1];
          if (first === null) break;
          if (second instanceof PDFArray) {
            second.asArray().forEach((o, k) => {
              const n = numberOf(ctx.lookup(o));
              if (n !== null) widths.set(first + k, n);
            });
            i += 2;
          } else {
            const last = numberOf(second);
            const n = numberOf(items[i + 2]);
            if (last === null || n === null) break;
            for (let c = first; c <= Math.min(last, first + 65535); c += 1) widths.set(c, n);
            i += 3;
          }
        }
      }
    }
    return {
      bytesPerCode: cmap?.codeBytes === 1 ? 1 : 2,
      map,
      // Without a table, a composite font's codes are glyph numbers.
      // Printing them as letters would be inventing text.
      fallback: null,
      width: (c) => widths.get(c) ?? fallbackWidth,
    };
  }

  const first = numberOf(get(dict, "FirstChar")) ?? 0;
  const w = get(dict, "Widths");
  if (w instanceof PDFArray) {
    w.asArray().forEach((o, k) => {
      const n = numberOf(ctx.lookup(o));
      if (n !== null) widths.set(first + k, n);
    });
  }
  const enc = get(dict, "Encoding");
  if (enc instanceof PDFDict) {
    const diffs = get(enc, "Differences");
    if (diffs instanceof PDFArray) {
      let code = 0;
      for (const o of diffs.asArray()) {
        const item = ctx.lookup(o);
        if (item instanceof PDFNumber) code = item.asNumber();
        else if (item instanceof PDFName) {
          const text = glyphText(item.decodeText());
          if (text !== null && !map.has(code)) map.set(code, text);
          code += 1;
        }
      }
    }
  }
  return {
    bytesPerCode: 1,
    map,
    fallback: (c) => WIN_ANSI[c] ?? (c >= 32 ? String.fromCharCode(c) : ""),
    width: (c) => widths.get(c) ?? fallbackWidth,
  };
}

// ── Drawing ──

interface Run {
  text: string;
  x: number;
  y: number;
  end: number;
  size: number;
}

interface TextState {
  font: Font | null;
  size: number;
  charSpace: number;
  wordSpace: number;
  scale: number;
  leading: number;
}

function readContent(
  ctx: PDFContext,
  bytes: Uint8Array,
  resources: PDFDict | undefined,
  base: Matrix,
  runs: Run[],
  fonts: Map<PDFObject, Font>,
  budget: { chars: number },
  depth: number,
) {
  const lookup = (d: PDFDict | undefined, key: string) => (d ? ctx.lookup(d.get(PDFName.of(key))) : undefined);
  const fontDict = lookup(resources, "Font");
  const xobjects = lookup(resources, "XObject");
  const lex = new Lexer(bytes);

  let ctm = base;
  let ts: TextState = { font: null, size: 12, charSpace: 0, wordSpace: 0, scale: 1, leading: 0 };
  const saved: { ctm: Matrix; ts: TextState }[] = [];
  let tm = IDENTITY;
  let line = IDENTITY;
  let args: Token[] = [];

  const n = (i: number) => {
    const a = args[i];
    return a?.t === "num" ? a.v : 0;
  };

  function show(codes: number[]) {
    const font = ts.font;
    if (!font || budget.chars <= 0) return;
    let text = "";
    const start = multiply(tm, ctm);
    let advance = 0;
    for (let i = 0; i < codes.length; i += font.bytesPerCode) {
      const code = font.bytesPerCode === 2 ? codes[i] * 256 + (codes[i + 1] ?? 0) : codes[i];
      text += font.map.get(code) ?? font.fallback?.(code) ?? "";
      advance +=
        ((font.width(code) / 1000) * ts.size +
          ts.charSpace +
          (font.bytesPerCode === 1 && code === 32 ? ts.wordSpace : 0)) *
        ts.scale;
    }
    tm = multiply([1, 0, 0, 1, advance, 0], tm);
    const end = multiply(tm, ctm);
    budget.chars -= text.length;
    // Vertical and rotated text is decoration on a resume.
    if (text && Math.abs(start[1]) <= Math.abs(start[0])) {
      runs.push({
        text,
        x: start[4],
        y: start[5],
        end: end[4],
        size: Math.max(1, ts.size * Math.hypot(start[2], start[3])),
      });
    }
  }

  function moveLine(x: number, y: number) {
    line = multiply([1, 0, 0, 1, x, y], line);
    tm = line;
  }

  for (;;) {
    const tok = lex.next();
    if (tok.t === "end" || budget.chars <= 0) break;
    if (tok.t !== "op") {
      args.push(tok);
      if (args.length > 64) args.shift();
      continue;
    }
    switch (tok.v) {
      case "q":
        if (saved.length < 256) saved.push({ ctm, ts: { ...ts } });
        break;
      case "Q": {
        const s = saved.pop();
        if (s) ({ ctm, ts } = s);
        break;
      }
      case "cm":
        ctm = multiply([n(0), n(1), n(2), n(3), n(4), n(5)], ctm);
        break;
      case "BT":
        tm = line = IDENTITY;
        break;
      case "Tm":
        tm = line = [n(0), n(1), n(2), n(3), n(4), n(5)];
        break;
      case "Td":
        moveLine(n(0), n(1));
        break;
      case "TD":
        ts.leading = -n(1);
        moveLine(n(0), n(1));
        break;
      case "TL":
        ts.leading = n(0);
        break;
      case "T*":
        moveLine(0, -ts.leading);
        break;
      case "Tc":
        ts.charSpace = n(0);
        break;
      case "Tw":
        ts.wordSpace = n(0);
        break;
      case "Tz":
        ts.scale = n(0) / 100;
        break;
      case "Tf": {
        const name = args[0];
        ts.size = n(1);
        ts.font = null;
        if (name?.t === "name" && fontDict instanceof PDFDict) {
          const obj = ctx.lookup(fontDict.get(PDFName.of(name.v)));
          if (obj instanceof PDFDict) {
            let font = fonts.get(obj);
            if (!font) fonts.set(obj, (font = loadFont(ctx, obj)));
            ts.font = font;
          }
        }
        break;
      }
      case "'":
      case '"': {
        if (tok.v === '"') {
          ts.wordSpace = n(0);
          ts.charSpace = n(1);
        }
        moveLine(0, -ts.leading);
        const s = args[args.length - 1];
        if (s?.t === "str") show(s.v);
        break;
      }
      case "Tj": {
        const s = args[args.length - 1];
        if (s?.t === "str") show(s.v);
        break;
      }
      case "TJ": {
        const a = args[args.length - 1];
        if (a?.t !== "arr") break;
        for (const item of a.v) {
          if (item.t === "str") show(item.v);
          else if (item.t === "num") {
            tm = multiply([1, 0, 0, 1, (-item.v / 1000) * ts.size * ts.scale, 0], tm);
          }
        }
        break;
      }
      case "Do": {
        const name = args[0];
        if (depth >= MAX_DEPTH || name?.t !== "name" || !(xobjects instanceof PDFDict)) break;
        const form = ctx.lookup(xobjects.get(PDFName.of(name.v)));
        if (!(form instanceof PDFRawStream)) break;
        if (ctx.lookup(form.dict.get(PDFName.of("Subtype"))) !== PDFName.of("Form")) break;
        const inner = streamBytes(form);
        if (!inner) break;
        const m = lookup(form.dict, "Matrix");
        const matrix =
          m instanceof PDFArray && m.size() === 6
            ? (m.asArray().map((o) => numberOf(ctx.lookup(o)) ?? 0) as Matrix)
            : IDENTITY;
        const own = lookup(form.dict, "Resources");
        readContent(
          ctx,
          inner,
          own instanceof PDFDict ? own : resources,
          multiply(matrix, ctm),
          runs,
          fonts,
          budget,
          depth + 1,
        );
        break;
      }
      case "ID":
        lex.skipInlineImage();
        break;
    }
    args = [];
  }
}

/**
 * Runs into lines, in the order the document drew them. Drawing order
 * is what keeps a two-column resume readable: sorting by height would
 * interleave the sidebar with the work history.
 */
function toLines(runs: Run[]): ResumeLine[] {
  const lines: (ResumeLine & { y: number; end: number })[] = [];
  for (const run of runs) {
    const last = lines[lines.length - 1];
    const same = last && Math.abs(last.y - run.y) < last.size * 0.4 && run.x >= last.end - last.size;
    if (!same) {
      if (run.text.trim()) lines.push({ text: run.text, x: run.x, y: run.y, end: run.end, size: run.size });
      continue;
    }
    const gap = run.x - last.end;
    if (gap > last.size * 2.5 && last.text.trim().length > 2) {
      // A date pushed to the right margin is a separate fact.
      last.text = `${last.text.trimEnd()} | ${run.text.trimStart()}`;
    } else {
      const spaced = gap > last.size * 0.18 && !/\s$/.test(last.text) && !/^\s/.test(run.text);
      last.text += (spaced ? " " : "") + run.text;
    }
    if (run.text.trim()) last.end = run.end;
  }
  return lines
    .map(({ text, x, size }) => ({
      text: text.normalize("NFKC").replace(/[\u0000-\u001f\u00ad\u200b-\u200f\ufeff]/g, "").replace(/\s+/g, " ").trim(),
      x,
      size,
    }))
    .filter((l) => l.text.length > 0);
}

/** Every line of text in the PDF. Empty when the file is a picture. */
export async function readResumeLines(bytes: Uint8Array): Promise<ResumeLine[]> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  // Encrypted streams would decode to noise, not words.
  if (doc.isEncrypted) return [];
  const ctx = doc.context;
  const fonts = new Map<PDFObject, Font>();
  const budget = { chars: MAX_CHARS };
  const out: ResumeLine[] = [];

  for (const page of doc.getPages().slice(0, MAX_PAGES)) {
    const contents = page.node.Contents();
    const parts = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
    const chunks: Uint8Array[] = [];
    for (const part of parts) {
      const b = streamBytes(part instanceof PDFRef ? ctx.lookup(part) : part);
      // Two streams can split mid-instruction, so keep them apart.
      if (b) chunks.push(b, new Uint8Array([10]));
    }
    const runs: Run[] = [];
    readContent(ctx, Buffer.concat(chunks), page.node.Resources(), IDENTITY, runs, fonts, budget, 0);
    out.push(...toLines(runs));
  }
  return out;
}
