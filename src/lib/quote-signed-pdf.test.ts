/**
 * Regression tests for the signed quote PDF (PR 1, 2026-12-11).
 *
 * The signed copy is the client's record of what they accepted. Two
 * defects made it a worse record than it looked:
 *   - the lead was matched by name, the row shows "Jane D." and the
 *     caller passed "Jane Doe", so no row was ever marked lead;
 *   - the statement the client signed against was stored on the quote
 *     but never printed, so the document said who signed, not what.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buildSignedQuotePdf, type SignedQuotePdfInput } from "./quote-signed-pdf";
import { quoteSignatureStatement } from "./quote-signature";
import { flat, pdfText } from "../../tests/helpers/pdf-text";

const statement = quoteSignatureStatement("Northwind Labs");

function input(overrides: Partial<SignedQuotePdfInput> = {}): SignedQuotePdfInput {
  return {
    clientDisplayName: "Northwind Labs",
    projectTitle: "Brand refresh",
    quoteId: "cq_test",
    preparedOn: "December 11, 2026",
    total: "$9,500",
    totalBasis: "fixed",
    lineItems: [
      { name: "Jane D.", role: "Strategy", deliverables: ["Brief"], rate: "$9,500", timeline: "4 weeks", isLead: true },
      { name: "Marco R.", role: "Design", deliverables: [], rate: "$7,200", timeline: "5 weeks", isLead: false },
    ],
    // What approveCooperativeQuote passes: the full name, not the row name.
    leadName: "Jane Doe",
    signature: {
      signerName: "Priya Shah",
      signerEmail: "priya@northwind.example",
      signedAt: "2026-12-11T15:04:00Z",
      signerIp: "203.0.113.7",
      statement,
    },
    ...overrides,
  };
}

test("the lead is marked by the isLead flag, not by comparing names", async () => {
  const text = await pdfText(await buildSignedQuotePdf(input()));
  assert.match(text, /^Jane D\.\s+\(lead\)$/m);
  assert.doesNotMatch(text, /Marco R\.\s+\(lead\)/);
});

test("the signed copy prints the statement the client signed against", async () => {
  const text = flat(await pdfText(await buildSignedQuotePdf(input())));
  assert.ok(text.includes(flat(statement)), "statement missing from the signed PDF");
  assert.ok(text.includes("Priya Shah"));
});

test("an unsigned copy still renders the signature box and no statement", async () => {
  const text = flat(await pdfText(await buildSignedQuotePdf(input({ signature: undefined }))));
  assert.ok(text.includes("Name, title, date"));
  assert.ok(!text.includes(flat(statement)));
});
