/** `POST /api/ingest/heartbeat` – `{ version, dropped }`: the source is alive; `dropped` events were lost at the source. */
import { z } from "zod";
import { admit, errorResponse, readJsonBody } from "@/server/ingest/http";
import { recordHeartbeat } from "@/server/sources/service";

export const dynamic = "force-dynamic";

const heartbeatSchema = z.strictObject({
  version: z.string().min(1).max(64).regex(/^[\x20-\x7e]+$/),
  dropped: z.int().min(0).max(1_000_000_000),
});

export async function POST(request: Request): Promise<Response> {
  const now = new Date();
  const admitted = await admit(request, now);
  if ("response" in admitted) return admitted.response;

  const body = await readJsonBody(request);
  if (!body.ok) return errorResponse(body.error);
  const parsed = heartbeatSchema.safeParse(body.body);
  if (!parsed.success) return errorResponse("invalid_batch");

  await recordHeartbeat(admitted.source.id, parsed.data, now);
  return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
}
