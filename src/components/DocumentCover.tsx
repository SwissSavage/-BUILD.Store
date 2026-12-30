/**
 * A document, dealt like a card.
 *
 * Same frame, field and proportions as the trading cards it sits
 * beside. With a picture of the first page, the page leans on the art
 * and straightens when you reach for it. Without one, the turtle holds
 * the space, so no document is ever a bare file name.
 */
import { FractalHex } from "@/components/FractalHex";
import { packetFileDetail, type DeckDocument } from "@/lib/deck-document-files";

/** Neighbouring covers differ, so two documents never read as one. */
const LOOKS = [
  { bg: "fm-card-bg-future-modernist", line: "rgba(230, 100, 190, 0.5)", edge: "rgba(216, 40, 160, 0.6)", lean: "-rotate-3" },
  { bg: "fm-card-bg-promotion", line: "rgba(120, 150, 250, 0.46)", edge: "rgba(80, 112, 240, 0.6)", lean: "rotate-3" },
  { bg: "fm-card-bg-good-standing", line: "rgba(60, 190, 130, 0.42)", edge: "rgba(0, 112, 72, 0.7)", lean: "-rotate-2" },
];

export function DocumentCover({
  doc,
  index,
  clientToken,
}: {
  doc: DeckDocument;
  index: number;
  clientToken: string;
}) {
  const look = LOOKS[index % LOOKS.length];
  const href = `/api/candidates/${encodeURIComponent(clientToken)}/documents/${encodeURIComponent(doc.id)}`;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="group relative isolate block aspect-[3/4] overflow-hidden rounded-2xl border bg-[var(--surface-elevated)] transition-transform duration-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white motion-safe:hover:-translate-y-1.5"
      style={{ borderColor: look.edge }}
    >
      <span className={`absolute inset-0 ${look.bg}`} aria-hidden />
      <FractalHex color={look.line} />
      {doc.hasCover ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={`${href}/cover`}
          alt=""
          className={`absolute left-[13%] top-[13%] aspect-[3/4] w-[74%] rounded-md bg-white object-cover object-top shadow-[0_18px_40px_rgba(0,0,0,0.55)] transition-transform duration-300 ${look.lean} motion-safe:group-hover:rotate-0 motion-safe:group-hover:scale-[1.04]`}
        />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src="/brand/turtle.png"
          alt=""
          className="absolute left-1/2 top-[40%] h-[42%] w-auto -translate-x-1/2 -translate-y-1/2 object-contain opacity-85 drop-shadow-[0_4px_12px_rgba(0,0,0,0.4)]"
        />
      )}
      <span
        className="absolute inset-x-0 bottom-0 h-1/2"
        style={{ background: "linear-gradient(to top, rgba(13,13,13,0.97) 48%, rgba(13,13,13,0.7) 68%, rgba(13,13,13,0) 100%)" }}
        aria-hidden
      />
      <span
        className="absolute right-3 top-3 text-[8px] font-bold uppercase tracking-[0.22em] text-white/70"
        aria-hidden
      >
        Future Modern
      </span>
      <span className="absolute inset-x-0 bottom-0 p-4">
        <span className="line-clamp-3 break-words font-display text-lg font-semibold leading-tight text-white">
          {doc.label}
        </span>
        <span className="mt-1 block text-[10px] font-medium uppercase tracking-wider text-white/75">
          {packetFileDetail(doc.fileName, doc.sizeBytes)}
        </span>
      </span>
    </a>
  );
}
