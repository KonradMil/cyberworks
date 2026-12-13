/**
 * Panel sign-ins as events of CyberWorks' own source (spec §11: sign-ins to the panel are visible in the panel).
 * `panel.login` for a granted sign-in, `auth.login.failure` with `attributes.reason` for a denied one. Never an e-mail
 * or a token – only the portal `sub`, the client IP and user agent. Recording never fails the sign-in.
 */
import { randomUUID } from "node:crypto";
import { normaliseIp } from "@/server/ingest/ip";
import { storeEvents } from "@/server/ingest/store";
import { ensureInternalSource } from "@/server/sources/service";
import type { DenialReason } from "./operators";

export const PANEL_ROLE = "operator";

export interface SignInEventInput {
  sub: string;
  ip?: string | null;
  userAgent?: string | null;
  now?: Date;
}

export async function recordPanelLogin(input: SignInEventInput): Promise<void> {
  await record(input, { kind: "panel.login", severity: "info", actorRole: PANEL_ROLE, attributes: {} });
}

export async function recordDeniedSignIn(input: SignInEventInput & { reason: DenialReason }): Promise<void> {
  await record(input, { kind: "auth.login.failure", severity: "warning", actorRole: null, attributes: { reason: input.reason } });
}

async function record(
  input: SignInEventInput,
  e: { kind: string; severity: "info" | "warning"; actorRole: string | null; attributes: Record<string, unknown> },
): Promise<void> {
  const now = input.now ?? new Date();
  try {
    const source = await ensureInternalSource();
    await storeEvents(
      source.id,
      [
        {
          id: randomUUID(),
          occurredAt: now,
          kind: e.kind,
          severity: e.severity,
          ip: input.ip ? normaliseIp(input.ip) : null,
          userAgent: input.userAgent?.slice(0, 500) ?? null,
          actorSub: input.sub,
          actorKey: null,
          actorRole: e.actorRole,
          actorName: null,
          target: "panel",
          attributes: e.attributes,
        },
      ],
      now,
    );
  } catch (err) {
    console.error(`[auth] could not record ${e.kind}: ${(err as Error).message}`);
  }
}
