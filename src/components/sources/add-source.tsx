"use client";

import { Plus } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { createSourceAction } from "@/app/(app)/actions";
import { describedBy, Field, NATIVE_SELECT } from "@/components/panel/field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { KeyDialog } from "./key-dialog";

const text = t.sources.form;

/** „Dodaj źródło”: the form, then the one-time key dialog. */
export function AddSource({ baseUrl }: { baseUrl: string }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<{ message: string; fields: string[] } | null>(null);
  const [shown, setShown] = useState<{ name: string; key: string } | null>(null);
  const invalid = (f: string) => error?.fields.includes(f) ?? false;

  return (
    <>
      <Dialog open={open} onOpenChange={(o) => (setOpen(o), setError(null))}>
        <DialogTrigger asChild>
          <Button>
            <Plus aria-hidden />
            {t.sources.add}
          </Button>
        </DialogTrigger>
        <DialogContent>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              start(async () => {
                const r = await createSourceAction({
                  name: data.get("name"),
                  kind: data.get("kind"),
                  environment: data.get("environment"),
                  expectedIntervalSeconds: data.get("interval"),
                });
                if (r.ok) {
                  setOpen(false);
                  setError(null);
                  setShown({ name: r.data.name, key: r.data.key });
                } else {
                  setError({ message: r.error, fields: r.fields ?? [] });
                  toast.error(r.error);
                }
              });
            }}
          >
            <DialogHeader>
              <DialogTitle>{text.title}</DialogTitle>
              <DialogDescription>{text.description}</DialogDescription>
            </DialogHeader>
            <DialogBody className="grid gap-4">
              <Field id="s-name" label={text.name} error={invalid("name") ? error?.message : null}>
                <Input
                  id="s-name"
                  name="name"
                  required
                  maxLength={60}
                  placeholder={text.namePlaceholder}
                  autoComplete="off"
                  aria-invalid={invalid("name") || undefined}
                  aria-describedby={describedBy("s-name", false, invalid("name"))}
                />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field id="s-kind" label={text.kind}>
                  <select id="s-kind" name="kind" defaultValue="app" className={NATIVE_SELECT}>
                    <option value="app">{t.panel.sourceKind.app}</option>
                    <option value="server">{t.panel.sourceKind.server}</option>
                  </select>
                </Field>
                <Field id="s-env" label={text.environment}>
                  <Input id="s-env" name="environment" required maxLength={40} defaultValue="production" placeholder={text.environmentPlaceholder} />
                </Field>
              </div>
              <Field id="s-interval" label={text.interval} hint={text.intervalHint} error={invalid("expectedIntervalSeconds") ? error?.message : null}>
                <Input
                  id="s-interval"
                  name="interval"
                  type="number"
                  required
                  min={10}
                  max={86400}
                  defaultValue={60}
                  aria-invalid={invalid("expectedIntervalSeconds") || undefined}
                  aria-describedby={describedBy("s-interval", true, invalid("expectedIntervalSeconds"))}
                />
              </Field>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                {t.common.cancel}
              </Button>
              <Button type="submit" disabled={pending}>
                {pending ? t.shellUi.working : text.submit}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <KeyDialog shown={shown} baseUrl={baseUrl} onClose={() => setShown(null)} />
    </>
  );
}
