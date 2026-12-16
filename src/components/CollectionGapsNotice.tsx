import Link from "next/link";
import { Card, CardEyebrow } from "@/components/Card";

/**
 * Contracts whose payment was recorded but whose collected revenue or
 * reserve credit was not (collected-revenue, review of #364). Shown
 * where payments are recorded, because the error a failed step throws
 * is not shown in production. Takes its list as props; the page counts
 * it with contractsNeedingCollection.
 */
export function CollectionGapsNotice({
  contracts,
}: {
  contracts: { id: string; title: string }[];
}) {
  if (contracts.length === 0) return null;
  return (
    <Card className="mt-6">
      <CardEyebrow>
        Collection not up to date ({contracts.length})
      </CardEyebrow>
      <p className="mt-2 text-sm text-ink-muted">
        A payment on {contracts.length === 1 ? "this contract" : "these contracts"} was
        recorded, but its collected revenue or reserve credit was not. Open
        the ledger and use Bring collection up to date.
      </p>
      <ul className="mt-3 space-y-1 text-sm">
        {contracts.map((c) => (
          <li key={c.id}>
            <Link
              href={`/admin/contracts/${c.id}/ledger`}
              className="text-brand-magentaText hover:underline"
            >
              {c.title}
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
