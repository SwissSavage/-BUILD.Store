/**
 * What may go in a proposal packet, and what it is really.
 *
 * Pure, so the picker, the action and the tests share one rule. The
 * type is decided by the file name and the first bytes together. The
 * browser's own claim about a file is not used: it is empty for .docx
 * on some machines, and it is the uploader's word either way.
 */

/** A document as the pages list it. The bytes are never in here. */
export interface DeckDocument {
  id: string;
  label: string;
  fileName: string;
  sizeBytes: number;
  /** Whether there is a picture of the first page to show. */
  hasCover: boolean;
}

/** One upload is one request, and a request is capped at 8 MB. */
export const MAX_PACKET_FILE_BYTES = 7 * 1024 * 1024;
export const MAX_PACKET_DOCUMENTS = 10;
export const PACKET_ACCEPT = ".pdf,.docx,.xlsx,.pptx";

const TYPES: Record<string, { mime: string; magic: number[] }> = {
  pdf: { mime: "application/pdf", magic: [0x25, 0x50, 0x44, 0x46, 0x2d] },
  docx: {
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    magic: [0x50, 0x4b, 0x03, 0x04],
  },
  xlsx: {
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    magic: [0x50, 0x4b, 0x03, 0x04],
  },
  pptx: {
    mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    magic: [0x50, 0x4b, 0x03, 0x04],
  },
};

const extension = (name: string) => name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";

/** The MIME type to store, or null when this is not a file we take. */
export function packetFileType(name: string, bytes: Uint8Array): string | null {
  const type = Object.hasOwn(TYPES, extension(name)) ? TYPES[extension(name)] : null;
  if (!type) return null;
  return type.magic.every((b, i) => bytes[i] === b) ? type.mime : null;
}

/** "FM_Rep_Side_by_Side (2).xlsx" reads as "FM Rep Side by Side". */
export function packetLabel(name: string): string {
  const label = name
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[_]+/g, " ")
    .replace(/\s*\(\d+\)\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  return (label || "Document").slice(0, 120);
}

/** "PDF, 373 KB", for the line under a document's name. */
export function packetFileDetail(name: string, bytes: number): string {
  const size =
    bytes >= 1024 * 1024
      ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
      : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const kind =
    ({ pdf: "PDF", docx: "Word", xlsx: "Excel", pptx: "PowerPoint" } as Record<string, string>)[
      extension(name)
    ] ?? "File";
  return `${kind}, ${size}`;
}
