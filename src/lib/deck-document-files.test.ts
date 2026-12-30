import assert from "node:assert/strict";
import test from "node:test";
import { packetFileDetail, packetFileType, packetLabel } from "@/lib/deck-document-files";

const pdf = Buffer.from("%PDF-1.7\n");
const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0]);

test("the types a proposal goes out as", () => {
  assert.equal(packetFileType("Proposal.PDF", pdf), "application/pdf");
  assert.match(packetFileType("costs.xlsx", zip) ?? "", /spreadsheetml/);
  assert.match(packetFileType("proposal.docx", zip) ?? "", /wordprocessingml/);
});

test("a name that lies about its contents is refused", () => {
  assert.equal(packetFileType("proposal.pdf", zip), null);
  assert.equal(packetFileType("costs.xlsx", pdf), null);
  assert.equal(packetFileType("page.html", Buffer.from("<html>")), null);
  assert.equal(packetFileType("macro.xlsm", zip), null);
  assert.equal(packetFileType("x.constructor", pdf), null);
  assert.equal(packetFileType("proposal.pdf", Buffer.alloc(0)), null);
});

test("file names read as titles", () => {
  assert.equal(packetLabel("FM_Rep_Side_by_Side (2).xlsx"), "FM Rep Side by Side");
  assert.equal(packetLabel(".pdf"), "Document");
  assert.equal(packetFileDetail("a.pdf", 382000), "PDF, 373 KB");
});
