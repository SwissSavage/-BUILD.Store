/**
 * The text a pdf-lib document draws, in order, for assertions.
 *
 * pdf-lib writes standard-font text as hex strings inside compressed
 * content streams, so a byte search over the file finds nothing. This
 * inflates each page's contents and decodes the Tj operands. Good
 * enough for documents this codebase renders; not a general extractor.
 */
import {
  PDFArray,
  PDFDocument,
  PDFRawStream,
  decodePDFRawStream,
} from "pdf-lib";

export async function pdfText(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const lines: string[] = [];
  for (const page of doc.getPages()) {
    const contents = page.node.Contents();
    const streams =
      contents instanceof PDFArray
        ? contents.asArray().map((r) => doc.context.lookup(r))
        : [contents];
    for (const stream of streams) {
      if (!(stream instanceof PDFRawStream)) continue;
      const ops = Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
      for (const m of ops.matchAll(/<([0-9A-Fa-f]*)>\s*Tj/g)) {
        lines.push(Buffer.from(m[1], "hex").toString("latin1"));
      }
    }
  }
  return lines.join("\n");
}

/** Lines joined with single spaces, for phrases that wrap. */
export function flat(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
