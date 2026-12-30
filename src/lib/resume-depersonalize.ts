/**
 * A resume, turned into what a client may read on a candidate card.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-30)
 *
 * The deck used to offer the client the resume file itself. That file
 * carries a phone number, an email, a LinkedIn address, often a home
 * address, and a last name, behind a link anyone can forward. It is
 * everything needed to hire the person around the cooperative.
 *
 * Jamar asked to "pull out contact info from their resumes and
 * depersonalize them, or simply convert the info from their resume
 * into what the client sees." This is both: the words go on the card,
 * the contact details do not, and the file stays with us.
 *
 * Employers and results stay. They are what makes someone worth
 * meeting, and they were never the exposure. See DepersonalizeNotice.
 *
 * This is a first pass, not a verdict. An admin reads the result and
 * edits it before it goes on the card.
 * ─────────────────────────────────────────────────────────────
 *
 * Pure functions, no imports that reach the database, so they can be
 * tested directly.
 */
import type { ResumeLine } from "@/lib/resume-text";

export interface PersonName {
  firstName?: string | null;
  lastName?: string | null;
}

export interface Depersonalized {
  text: string;
  /** What came out, in words an admin can read: "2 phone numbers". */
  removed: string[];
}

const EMAIL = /[\w.%+-]+\s?@\s?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi;
const PHONE = /(?<![\d$])(?:\+?\d{1,3}[\s.-]*)?(?:\(\d{3}\)|\d{3})[\s.–-]*\d{3}[\s.–-]*\d{4}(?!\d)/g;
const URL = /\b(?:https?:\/\/|www\.)[^\s|,;)]+/gi;
/**
 * "linkedin.com/in/someone", the way people type it. Lower case only,
 * and no country endings, so "Salesforce.com" as an employer or a
 * sentence missing a space is left alone unless a path follows.
 */
const BARE_LINK =
  /\b(?:[a-z0-9-]+\.)*(?:linkedin|github|gitlab|calendly|cal|instagram|facebook|behance|dribbble|medium|linktr|twitter|x)\.(?:com|io|net|ee|me)\b(?:\/[^\s|,;)]*)?|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|co|me|dev|app|info|site|link)\/[^\s|,;)]+|\b[a-z0-9-]+\.(?:me|dev|site|link|info)\b/gi;
const HANDLE = /(?<![\w.])@[a-z0-9_.]{3,}/gi;
const STREET =
  /\b\d{1,6}\s+(?:[NSEW]\.?\s+)?(?:[A-Z][\w'’]*\.?\s+){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Drive|Dr|Lane|Ln|Court|Ct|Boulevard|Blvd|Way|Circle|Cir|Place|Pl|Terrace|Ter|Trail|Trl|Parkway|Pkwy|Highway|Hwy|Loop)\b\.?(?:,?\s*(?:Apt|Apartment|Suite|Ste|Unit|#)\.?\s*[\w-]+)?/g;
/** The ZIP goes, the city stays: "Raleigh, NC 27601" to "Raleigh, NC". */
const ZIP = /(\b[A-Z]{2})[\s,]+\d{5}(?:-\d{4})?\b/g;
const LABEL =
  /\b(?:e-?mail|phone|mobile|cell|tel|telephone|linked-?in|website|portfolio|address|contact)\s*:\s*(?=$|[|,;·•]|\n)/gim;

const escape = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Take contact details and the full name out of a piece of text.
 *
 * `loneLastName` also shortens the last name where it stands alone.
 * It is on for the first pass and off when an admin saves, because a
 * last name can be an ordinary word: someone called West must be able
 * to have worked on the West Coast once a person has said so.
 */
export function depersonalize(
  input: string,
  person: PersonName,
  { loneLastName = false }: { loneLastName?: boolean } = {},
): Depersonalized {
  const counts = { email: 0, phone: 0, link: 0, address: 0, name: 0 };
  let text = input.replace(/\r\n?/g, "\n");
  const cut = (re: RegExp, kind: keyof typeof counts, to: string | ((m: string, a: string) => string) = "") => {
    text = text.replace(re, (m: string, a: string) => {
      counts[kind] += 1;
      return typeof to === "string" ? to : to(m, a);
    });
  };

  cut(EMAIL, "email");
  cut(URL, "link");
  cut(BARE_LINK, "link");
  cut(PHONE, "phone");
  cut(HANDLE, "link");
  cut(STREET, "address");
  cut(ZIP, "address", (_m, state) => state);

  const first = person.firstName?.trim() ?? "";
  const last = person.lastName?.trim() ?? "";
  if (last.length >= 2) {
    const initial = `${last[0].toUpperCase()}.`;
    if (first.length >= 2) {
      // One first name of several is enough: profiles say "Mary Ann",
      // resumes say "Mary". Up to two middle names between.
      const firsts = [...new Set([first, first.split(/\s+/)[0]])].map(escape).join("|");
      const full = new RegExp(
        `(?<![\\p{L}])(?:${firsts})(?:[ \\t]+[\\p{L}.'’"“”()-]+){0,2}[ \\t]+${escape(last)}(?![\\p{L}])`,
        "giu",
      );
      const reversed = new RegExp(`(?<![\\p{L}])${escape(last)},[ \\t]*(?:${firsts})(?![\\p{L}])`, "giu");
      cut(full, "name", `${first} ${initial}`);
      cut(reversed, "name", `${first} ${initial}`);
    }
    if (loneLastName) {
      const title = last[0].toUpperCase() + last.slice(1);
      const lone = new RegExp(
        `(?<![\\p{L}])(?:${[...new Set([last, title, last.toUpperCase()])].map(escape).join("|")})(?![\\p{L}])`,
        "gu",
      );
      cut(lone, "name", initial);
    }
  }

  const found = Object.values(counts).some((n) => n > 0);
  if (found) {
    // Whatever joined the details together is now joining nothing.
    text = text
      .replace(LABEL, "")
      .split("\n")
      .map((line) =>
        line
          .replace(/[ \t]*([|·•])(?:[ \t]*[|·•])+[ \t]*/g, " $1 ")
          .replace(/\([ \t]*\)/g, "")
          .replace(/[ \t]*[|·•,;][ \t]*$/, "")
          .replace(/^[ \t]*[|·,;][ \t]*/, "")
          .replace(/[ \t]{2,}/g, " ")
          .replace(/[ \t]+$/, ""),
      )
      .filter((line) => line === "" || !/^[\s|·•,;:-]+$/.test(line))
      .join("\n")
      .replace(/\n{3,}/g, "\n\n");
  }

  const removed: string[] = [];
  if (counts.email) removed.push(plural(counts.email, "email address", "email addresses"));
  if (counts.phone) removed.push(plural(counts.phone, "phone number", "phone numbers"));
  if (counts.link) removed.push(plural(counts.link, "link or handle", "links or handles"));
  if (counts.address) removed.push(plural(counts.address, "address detail", "address details"));
  if (counts.name) removed.push(plural(counts.name, "last name", "last names"));
  return { text: text.trim(), removed };
}

const SECTION =
  /^(?:professional |work |career |relevant |core |key |technical |selected |sales |executive |additional |volunteer )*(?:summary|profile|objective|about(?: me)?|experience|employment(?: history)?|history|education|skills(?: (?:&|and) .{2,30})?|expertise|competencies|strengths|achievements|accomplishments|awards(?: (?:&|and) .{2,30})?|honors|certifications?|licenses?|training|projects|leadership|volunteering|community(?: involvement)?|interests|languages|tools|highlights|qualifications|background)$/i;
const DROP_SECTION = /^(?:contact(?: (?:info|information|details|me))?|references(?: available.*)?)$/i;
const BULLET = /^(?:[•●▪■◦○‣∙·➢►✓❖\uf0b7\uf0a7*]|[-–—](?=\s))\s*/;

const tidy = (s: string) => s.replace(/\s*:\s*$/, "").trim();

function isSection(text: string): boolean {
  const t = tidy(text);
  return t.length <= 50 && !BULLET.test(text) && SECTION.test(t);
}

/** "WORK EXPERIENCE" to "Work experience". Mixed case is left alone. */
function sentenceCase(text: string): string {
  return text === text.toUpperCase() ? text[0] + text.slice(1).toLowerCase() : text;
}

/**
 * Lines off the page, laid out the way Brief reads them: `##` for a
 * section, a dash for a bullet, a blank line between separate facts.
 */
export function layOutResume(lines: ResumeLine[]): string {
  const out: { kind: "heading" | "bullet" | "text"; text: string; x: number; size: number }[] = [];
  let dropping = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const heading = tidy(line.text);
    if (DROP_SECTION.test(heading)) {
      dropping = true;
      continue;
    }
    if (isSection(line.text)) {
      dropping = false;
      out.push({ kind: "heading", text: sentenceCase(heading), x: line.x, size: line.size });
      continue;
    }
    // A Contact block runs until the next section we recognise. Only a
    // few lines, though: if no heading follows, stop dropping before
    // the work history goes with it.
    if (dropping) {
      const since = lines.slice(0, i).reverse().findIndex((l) => DROP_SECTION.test(tidy(l.text)));
      if (since < 5 && line.text.length < 60) continue;
      dropping = false;
    }
    if (BULLET.test(line.text)) {
      const text = line.text.replace(BULLET, "");
      if (text) out.push({ kind: "bullet", text, x: line.x, size: line.size });
      // The mark on its own: some exporters draw it apart.
      else if (lines[i + 1] && !isSection(lines[i + 1].text)) {
        i += 1;
        out.push({ kind: "bullet", text: lines[i].text, x: line.x, size: line.size });
      }
      continue;
    }
    const prev = out[out.length - 1];
    const wraps =
      prev &&
      prev.kind !== "heading" &&
      Math.abs(prev.size - line.size) < 1 &&
      (/^[a-z(&]/.test(line.text) ||
        /[,&-]$/.test(prev.text) ||
        (prev.kind === "bullet" && line.x > prev.x + 2 && !/[.!?]$/.test(prev.text)) ||
        // A paragraph: a long line with no full stop runs on.
        (prev.kind === "text" && prev.text.length > 75 && Math.abs(prev.x - line.x) < 2 && !prev.text.includes("|")));
    if (wraps) {
      prev.text = `${prev.text} ${line.text}`;
      continue;
    }
    out.push({ kind: "text", text: line.text, x: line.x, size: line.size });
  }

  let text = "";
  out.forEach((b, i) => {
    const prev = out[i - 1];
    const gap = i === 0 ? "" : b.kind === "bullet" && prev.kind === "bullet" ? "\n" : "\n\n";
    text += gap + (b.kind === "heading" ? `## ${b.text}` : b.kind === "bullet" ? `- ${b.text}` : b.text);
  });
  return text;
}

/** The whole trip: lines in, card-ready text and a list of removals out. */
export function resumeToCard(lines: ResumeLine[], person: PersonName): Depersonalized {
  const { text, removed } = depersonalize(layOutResume(lines), person, { loneLastName: true });
  // The name at the top is already on the card.
  const own = `${person.firstName?.trim() ?? ""} ${person.lastName?.trim()[0]?.toUpperCase() ?? ""}.`.toLowerCase();
  const kept = text.split("\n");
  const at = kept.slice(0, 4).findIndex((l) => l.trim().toLowerCase() === own);
  if (at >= 0) kept.splice(at, 1);
  return { text: kept.join("\n").replace(/\n{3,}/g, "\n\n").trim(), removed };
}
