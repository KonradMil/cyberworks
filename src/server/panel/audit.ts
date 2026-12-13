/**
 * Operator changes made in the panel are recorded as `panel.setting.changed` events of CyberWorks' own source
 * (spec §11), with the operator's `sub` as the actor. Attributes hold only the action name and ids – never keys,
 * phone numbers, e-mail addresses, notes or reasons.
 */
import { randomUUID } from "node:crypto";
import { storeEvents } from "@/server/ingest/store";
import { ensureInternalSource } from "@/server/sources/service";

export type PanelChange = { action: string } & Record<string, string>;

/** Stores the change event. Recording never undoes the change itself; a failure is logged. */
export async function recordPanelChange(actorSub: string, attributes: PanelChange, now: Date = new Date()): Promise<void> {
  try {
    const source = await ensureInternalSource();
    await storeEvents(
      source.id,
      [
        {
          id: randomUUID(),
          occurredAt: now,
          kind: "panel.setting.changed",
          severity: "info",
          ip: null,
          userAgent: null,
          actorSub,
          actorKey: null,
          actorRole: null,
          actorName: null,
          target: "panel",
          attributes,
        },
      ],
      now,
    );
  } catch (err) {
    console.error(`[panel] could not record ${attributes.action}: ${(err as Error).message}`);
  }
}
