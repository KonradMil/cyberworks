"use client";

import { Pencil, Plus } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { createRecipientAction, updateRecipientAction } from "@/app/(app)/actions";
import { describedBy, Field } from "@/components/panel/field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { t } from "@/i18n";

const text = t.settings.recipients;

export interface RecipientFormValues {
  id?: string;
  name: string;
  email: string | null;
  phone: string | null;
  smsCritical: boolean;
  emailAll: boolean;
  digest: boolean;
}

const EMPTY: RecipientFormValues = { name: "", email: null, phone: null, smsCritical: false, emailAll: true, digest: true };
const CHANNELS = ["emailAll", "smsCritical", "digest"] as const;

/** Add / edit a notification recipient. */
export function RecipientDialog({ recipient }: { recipient?: RecipientFormValues }) {
  const initial = recipient ?? EMPTY;
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [flags, setFlags] = useState({ smsCritical: initial.smsCritical, emailAll: initial.emailAll, digest: initial.digest });
  const [error, setError] = useState<{ message: string; fields: string[] } | null>(null);
  const prefix = `rcp-${initial.id ?? "new"}`;
  const invalid = (f: string) => error?.fields.includes(f) ?? false;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setError(null);
        if (o) setFlags({ smsCritical: initial.smsCritical, emailAll: initial.emailAll, digest: initial.digest });
      }}
    >
      <DialogTrigger asChild>
        {recipient ? (
          <Button variant="ghost" size="sm">
            <Pencil aria-hidden />
            {text.edit}
            <span className="sr-only">{recipient.name}</span>
          </Button>
        ) : (
          <Button>
            <Plus aria-hidden />
            {text.add}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const values = { name: data.get("name"), email: data.get("email"), phone: data.get("phone"), ...flags };
            start(async () => {
              const r = recipient?.id ? await updateRecipientAction(recipient.id, values) : await createRecipientAction(values);
              if (r.ok) {
                setOpen(false);
                toast.success(t.panel.saved);
              } else {
                setError({ message: r.error, fields: r.fields ?? [] });
                toast.error(r.error);
              }
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>{recipient ? text.formTitleEdit : text.formTitleNew}</DialogTitle>
          </DialogHeader>
          <DialogBody className="grid gap-4">
            {(["name", "email", "phone"] as const).map((f) => {
              const id = `${prefix}-${f}`;
              return (
                <Field key={f} id={id} label={text[f]} error={invalid(f) ? error?.message : null}>
                  <Input
                    id={id}
                    name={f}
                    type={f === "email" ? "email" : f === "phone" ? "tel" : "text"}
                    required={f === "name"}
                    maxLength={f === "email" ? 254 : f === "phone" ? 32 : 100}
                    defaultValue={initial[f] ?? ""}
                    placeholder={f === "phone" ? text.phonePlaceholder : undefined}
                    autoComplete="off"
                    aria-invalid={invalid(f) || undefined}
                    aria-describedby={describedBy(id, false, invalid(f))}
                  />
                </Field>
              );
            })}
            <fieldset className="m-0 grid gap-2.5 border-0 p-0">
              <legend className="text-fg-2 mb-1 text-sm font-semibold">{text.columns.channels}</legend>
              {CHANNELS.map((c) => (
                <div key={c} className="flex items-center gap-2.5">
                  <Checkbox id={`${prefix}-${c}`} checked={flags[c]} onCheckedChange={(v) => setFlags((s) => ({ ...s, [c]: v === true }))} />
                  <Label htmlFor={`${prefix}-${c}`} className="text-fg text-base font-medium">
                    {text[c]}
                  </Label>
                </div>
              ))}
            </fieldset>
            {error && error.fields.length === 0 ? <p className="text-err-text m-0 text-sm font-semibold">{error.message}</p> : null}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {t.common.cancel}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? t.shellUi.working : t.common.save}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
