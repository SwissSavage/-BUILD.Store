"use client";

/**
 * Write the optional proposal packet on a candidate deck.
 *
 * Leave it empty and the client's page has no packet section. See
 * drizzle/0074 for the why.
 */
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/Button";
import {
  MAX_PACKET_FILE_BYTES,
  PACKET_ACCEPT,
  packetFileDetail,
  type DeckDocument,
} from "@/lib/deck-document-files";
import {
  addDeckDocument,
  removeDeckDocument,
  saveDeckPacket,
  setDeckDocumentCover,
} from "@/lib/deck-packet-actions";

const input =
  "w-full rounded-md border border-[var(--surface-border)] bg-[var(--surface-inset)] px-3 py-2 text-sm text-ink focus:border-brand-magenta focus:outline-none";

export function DeckPacketEditor({
  presentationId,
  clientToken,
  note,
  documents,
}: {
  presentationId: string;
  clientToken: string;
  note: string | null;
  documents: DeckDocument[];
}) {
  const router = useRouter();
  const picker = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState<{ bad: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  function run(work: () => Promise<{ ok: true } | { ok: false; reason: string }>, done: string) {
    setMessage(null);
    startTransition(async () => {
      try {
        const result = await work();
        setMessage(result.ok ? { bad: false, text: done } : { bad: true, text: result.reason });
      } catch {
        setMessage({ bad: true, text: "That did not go through. Try again." });
      }
      // Either way: with several files, some may be up already.
      router.refresh();
    });
  }

  function upload(files: File[]) {
    if (files.length === 0) return;
    run(async () => {
      for (const file of files) {
        // Checked here as well, because an oversized request is cut off
        // before the action can explain itself.
        if (file.size > MAX_PACKET_FILE_BYTES) {
          return { ok: false, reason: `${file.name} is over 7 MB.` };
        }
        const formData = new FormData();
        formData.set("presentationId", presentationId);
        formData.set("file", file);
        const result = await addDeckDocument(formData);
        if (!result.ok) return result;
      }
      return { ok: true };
    }, files.length === 1 ? "Uploaded. The client can open it now." : "Uploaded. The client can open them now.");
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        run(() => saveDeckPacket(formData), "Saved. The client's link shows it now.");
      }}
      className="space-y-4"
    >
      <input type="hidden" name="presentationId" value={presentationId} />
      <label className="block text-[11px] uppercase tracking-wider text-ink-muted">
        Message to the client
        <textarea name="packetNote" rows={6} defaultValue={note ?? ""} className={`mt-1 ${input}`} />
      </label>
      <p className="text-[11px] text-ink-faint">
        Optional. With no message and no documents, the client sees no
        proposal section. Start a line with ## for a heading or - for a
        bullet.
      </p>

      {documents.length > 0 && (
        <ul className="space-y-2">
          {documents.map((doc) => (
            <li key={doc.id} className="flex flex-wrap items-center gap-3">
              <input
                name={`label__${doc.id}`}
                defaultValue={doc.label}
                aria-label={`Name the client sees for ${doc.fileName}`}
                className={`min-w-0 flex-1 basis-56 ${input}`}
              />
              <a
                href={`/api/candidates/${encodeURIComponent(clientToken)}/documents/${encodeURIComponent(doc.id)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-ink-muted underline hover:text-brand-magentaText"
              >
                {packetFileDetail(doc.fileName, doc.sizeBytes)}
              </a>
              <label
                className={`cursor-pointer text-xs text-ink-muted underline focus-within:text-brand-magentaText hover:text-brand-magentaText ${pending ? "pointer-events-none opacity-60" : ""}`}
              >
                {doc.hasCover ? "Change cover" : "Add cover picture"}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="sr-only"
                  disabled={pending}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (!file) return;
                    run(async () => {
                      if (file.size > MAX_PACKET_FILE_BYTES) {
                        return { ok: false, reason: `${file.name} is over 7 MB.` };
                      }
                      const formData = new FormData();
                      formData.set("presentationId", presentationId);
                      formData.set("documentId", doc.id);
                      formData.set("file", file);
                      return setDeckDocumentCover(formData);
                    }, "Cover set. The client sees it now.");
                  }}
                />
              </label>
              <Button
                type="button"
                variant="ghost"
                size="compact"
                disabled={pending}
                onClick={() => {
                  if (window.confirm(`Take "${doc.label}" off the packet?`)) {
                    run(() => removeDeckDocument(presentationId, doc.id), "Removed.");
                  }
                }}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}

      <input
        ref={picker}
        type="file"
        multiple
        accept={PACKET_ACCEPT}
        className="hidden"
        aria-label="Choose documents to add"
        onChange={(event) => {
          upload([...(event.target.files ?? [])]);
          event.target.value = "";
        }}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" size="compact" disabled={pending}>
          {pending ? "Working…" : "Save packet"}
        </Button>
        <Button type="button" variant="secondary" size="compact" disabled={pending} onClick={() => picker.current?.click()}>
          Add documents
        </Button>
        <span className="text-[11px] text-ink-faint">
          PDF, Word, Excel or PowerPoint, up to 7 MB each. Live as soon as
          they upload.
        </span>
      </div>
      {message && (
        <p
          role={message.bad ? "alert" : "status"}
          className="text-sm"
          style={{ color: message.bad ? "var(--fm-red-text)" : "var(--fm-green-text)" }}
        >
          {message.bad ? "Not done: " : ""}
          {message.text}
        </p>
      )}
    </form>
  );
}
