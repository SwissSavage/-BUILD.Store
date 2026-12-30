import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { depersonalize, layOutResume, resumeToCard } from "@/lib/resume-depersonalize";
import { readResumeLines } from "@/lib/resume-text";

const person = { firstName: "Dana", lastName: "Whitlock" };

test("contact details and the last name come out, the work stays", () => {
  const { text, removed } = depersonalize(
    "Dana Q. Whitlock\n12 Oak Hill Road, Raleigh, NC 27601 | (919) 555-0142 | dana.whitlock@example.com | linkedin.com/in/danaw\nClosed $1,500,000 at Acme Software, 2019 to 2024",
    person,
  );
  for (const gone of ["Whitlock", "whitlock", "555", "@", "linkedin", "Oak Hill", "27601"]) {
    assert.ok(!text.includes(gone), `${gone} survived in: ${text}`);
  }
  assert.match(text, /Dana W\./);
  assert.match(text, /Raleigh, NC/);
  assert.match(text, /Closed \$1,500,000 at Acme Software, 2019 to 2024/);
  assert.equal(removed.length, 5);
});

test("phone numbers in the formats people type", () => {
  for (const n of ["9195550142", "919.555.0142", "919-555-0142", "+1 919 555 0142", "(919)555-0142", "1-919-555-0142", "919 – 555 – 0142"]) {
    assert.ok(!/\d{3}/.test(depersonalize(`Call ${n} today`, person).text), n);
  }
});

test("numbers that are the achievement are left alone", () => {
  for (const s of ["$2.1M quota, 132% of plan", "2015 to 2019", "Grew ARR from $1,200,000 to $3,400,000", "Managed 1,200 accounts", "Quota of $1200000000"]) {
    const r = depersonalize(s, person);
    assert.equal(r.text, s);
    assert.deepEqual(r.removed, []);
  }
});

test("an employer whose name is a domain stays", () => {
  assert.equal(depersonalize("Account Executive, Salesforce.com", person).text, "Account Executive, Salesforce.com");
});

test("a last name that is a word survives a save but not a first pass", () => {
  const west = { firstName: "Isaac", lastName: "West" };
  assert.equal(depersonalize("Ran the West Coast territory", west).text, "Ran the West Coast territory");
  assert.equal(depersonalize("Ran the West Coast territory", west, { loneLastName: true }).text, "Ran the W. Coast territory");
  assert.equal(depersonalize("Isaac West led it", west).text, "Isaac W. led it");
  assert.equal(depersonalize("Western region, midwest", west, { loneLastName: true }).text, "Western region, midwest");
});

test("scrubbing twice changes nothing the second time", () => {
  const once = depersonalize("Dana Whitlock | dana@x.io | sales", person).text;
  assert.deepEqual(depersonalize(once, person), { text: once, removed: [] });
});

const at = (text: string, x = 50, size = 11) => ({ text, x, size });

test("sections, bullets and wrapped lines", () => {
  const text = layOutResume([
    at("WORK EXPERIENCE"),
    at("Account Executive, Acme"),
    at("• Closed the largest district in the state by building", 60),
    at("a pipeline from nothing", 72),
    at("• President's Club", 60),
    at("Education"),
    at("BA, Communications"),
  ]);
  assert.equal(
    text,
    "## Work experience\n\nAccount Executive, Acme\n\n- Closed the largest district in the state by building a pipeline from nothing\n- President's Club\n\n## Education\n\nBA, Communications",
  );
});

test("references are other people's contact details, so the section goes", () => {
  const text = layOutResume([at("References"), at("Jane Doe, VP Sales"), at("Skills"), at("HubSpot")]);
  assert.equal(text, "## Skills\n\nHubSpot");
});

test("a real PDF, end to end", async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage();
  ["Dana Whitlock", "dana@example.com | 919-555-0142", "Experience", "Closed 40 new accounts in a year"].forEach((t, i) =>
    page.drawText(t, { x: 50, y: 700 - i * 20, size: 12, font }),
  );
  const lines = await readResumeLines(await doc.save());
  assert.equal(lines.length, 4);
  const card = resumeToCard(lines, person);
  assert.equal(card.text, "## Experience\n\nClosed 40 new accounts in a year");
});

test("a PDF with no text reads as empty rather than as noise", async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  assert.deepEqual(await readResumeLines(await doc.save()), []);
});
