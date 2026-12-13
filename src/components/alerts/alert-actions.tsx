"use client";

import { BellOff, Check, X } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { acknowledgeAlertAction, closeAlertAction, muteAlertAction } from "@/app/(app)/actions";
import { Field } from "@/components/panel/field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import type { AlertState } from "@/db/schema";
import { t } from "@/i18n";
import { cn, SEGMENT, SEGMENTED, SELECTED_CONTROL } from "@/lib/utils";
import { MUTE_DURATIONS, type MuteDuration } from "@/server/panel/mute-durations";

const text = t.alerts.detail;

/** Potwierdź / Zamknij (z notatką) / Wycisz (czas + powód) for one alert. */
export function AlertActions({ alertId, state }: { alertId: string; state: AlertState }) {
  const [pending, start] = useTransition();
  const [closeOpen, setCloseOpen] = useState(false);
  const [muteOpen, setMuteOpen] = useState(false);
  const [note, setNote] = useState("");
  const [duration, setDuration] = useState<MuteDuration>("24h");
  const [reason, setReason] = useState("");
  const [muteError, setMuteError] = useState<string | null>(null);

  const run = (
    call: () => Promise<{ ok: boolean; error?: string }>,
    success: string,
    done?: () => void,
    onError?: (error: string) => void,
  ) =>
    start(async () => {
      try {
        const r = await call();
        if (r.ok) {
          toast.success(success);
          done?.();
        } else {
          toast.error(r.error ?? t.panel.errors.generic);
          onError?.(r.error ?? t.panel.errors.generic);
        }
      } catch {
        toast.error(t.panel.errors.generic);
      }
    });

  return (
    <>
      {state === "open" ? (
        <Button variant="outline" disabled={pending} onClick={() => run(() => acknowledgeAlertAction(alertId), text.acknowledged)}>
          <Check aria-hidden />
          {text.acknowledge}
        </Button>
      ) : null}

      <Dialog open={muteOpen} onOpenChange={(o) => (setMuteOpen(o), setMuteError(null))}>
        <DialogTrigger asChild>
          <Button variant="outline">
            <BellOff aria-hidden />
            {text.mute}
          </Button>
        </DialogTrigger>
        <DialogContent>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run(
                () => muteAlertAction({ alertId, duration, reason }),
                text.muted,
                () => (setMuteOpen(false), setReason("")),
                setMuteError,
              );
            }}
          >
            <DialogHeader>
              <DialogTitle>{text.muteTitle}</DialogTitle>
              <DialogDescription>{text.muteDescription}</DialogDescription>
            </DialogHeader>
            <DialogBody className="grid gap-4">
              <fieldset className="m-0 grid gap-1.5 border-0 p-0">
                <legend className="text-fg-2 mb-1.5 text-sm font-semibold">{text.muteDuration}</legend>
                <div className={cn(SEGMENTED, "flex-wrap")}>
                  {MUTE_DURATIONS.map((d) => (
                    <label key={d} className={cn(SEGMENT, "has-[:focus-visible]:outline-signal has-[:focus-visible]:outline-2", duration === d && SELECTED_CONTROL)}>
                      <input type="radio" name="duration" value={d} checked={duration === d} onChange={() => setDuration(d)} className="sr-only" />
                      {text.muteDurations[d]}
                    </label>
                  ))}
                </div>
              </fieldset>
              <Field id="mute-reason" label={text.muteReason} error={muteError}>
                <Textarea
                  id="mute-reason"
                  required
                  maxLength={500}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={text.muteReasonPlaceholder}
                  aria-invalid={muteError ? true : undefined}
                  aria-describedby={muteError ? "mute-reason-error" : undefined}
                />
              </Field>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setMuteOpen(false)}>
                {t.common.cancel}
              </Button>
              <Button type="submit" disabled={pending || reason.trim() === ""}>
                {pending ? t.shellUi.working : text.mute}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {state !== "closed" ? (
        <Dialog open={closeOpen} onOpenChange={setCloseOpen}>
          <DialogTrigger asChild>
            <Button>
              <X aria-hidden />
              {text.close}
            </Button>
          </DialogTrigger>
          <DialogContent>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                run(() => closeAlertAction({ alertId, note }), text.closed, () => (setCloseOpen(false), setNote("")));
              }}
            >
              <DialogHeader>
                <DialogTitle>{text.closeTitle}</DialogTitle>
                <DialogDescription>{text.closeDescription}</DialogDescription>
              </DialogHeader>
              <DialogBody>
                <Field id="close-note" label={text.closeNote}>
                  <Textarea id="close-note" maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} placeholder={text.closeNotePlaceholder} />
                </Field>
              </DialogBody>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setCloseOpen(false)}>
                  {t.common.cancel}
                </Button>
                <Button type="submit" disabled={pending}>
                  {pending ? t.shellUi.working : text.close}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
