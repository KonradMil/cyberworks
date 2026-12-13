/** `POST /api/ingest/events` – the frozen ingest contract (see `src/server/ingest/contract.ts`). */
import { parseBatch, type RejectReason } from "@/server/ingest/contract";
import { admit, errorResponse, readJsonBody } from "@/server/ingest/http";
import { storeEvents, type StoreStatus } from "@/server/ingest/store";
import { touchSource } from "@/server/sources/service";

export const dynamic = "force-dynamic";

type EventResult = { id?: string; status: StoreStatus | "rejected"; reason?: RejectReason };

export async function POST(request: Request): Promise<Response> {
  const now = new Date();
  const admitted = await admit(request, now);
  if ("response" in admitted) return admitted.response;
  const { source } = admitted;

  const body = await readJsonBody(request);
  if (!body.ok) return errorResponse(body.error);
  const parsed = parseBatch(body.body, now, source.name);
  if ("error" in parsed) return errorResponse("invalid_batch");

  const stored = await storeEvents(source.id, parsed.events, now);
  await touchSource(source.id, now);

  // Rejected entries carry their index; stored results follow the valid events in order. Merge back to request order.
  const total = parsed.events.length + parsed.rejected.length;
  const rejectedByIndex = new Map(parsed.rejected.map((r) => [r.index, r]));
  const results: EventResult[] = [];
  let next = 0;
  for (let index = 0; index < total; index++) {
    const rejected = rejectedByIndex.get(index);
    if (rejected) {
      results.push(rejected.id === undefined ? { status: "rejected", reason: rejected.reason } : { id: rejected.id, status: "rejected", reason: rejected.reason });
    } else {
      results.push(stored[next++]!);
    }
  }
  return Response.json({ results }, { headers: { "cache-control": "no-store" } });
}
