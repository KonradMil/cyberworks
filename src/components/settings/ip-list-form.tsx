"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { saveIpListAction } from "@/app/(app)/actions";
import { describedBy, Field } from "@/components/panel/field";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Panel } from "@/components/world/panel";
import { t } from "@/i18n";

const text = t.settings.ipLists;

/** `tunnelIps` / `allowedIps`: one IP or CIDR per line; saved in normalised form. */
export function IpListForm({ setting, entries }: { setting: "tunnelIps" | "allowedIps"; entries: string[] }) {
  const [value, setValue] = useState(entries.join("\n"));
  const [count, setCount] = useState(entries.length);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const id = `ip-${setting}`;
  return (
    <Panel title={text[setting].title} description={text[setting].description} count={count}>
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await saveIpListAction({ key: setting, entries: value });
            if (r.ok) {
              setError(null);
              setValue(r.data.entries.join("\n"));
              setCount(r.data.entries.length);
              toast.success(t.panel.saved);
            } else {
              setError(r.error);
              toast.error(r.error);
            }
          });
        }}
      >
        <Field id={id} label={text.label} error={error}>
          <Textarea
            id={id}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={text.placeholder}
            spellCheck={false}
            className="min-h-32 font-mono text-sm"
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy(id, false, !!error)}
          />
        </Field>
        <div className="flex justify-end">
          <Button type="submit" variant="outline" disabled={pending}>
            {pending ? t.shellUi.working : t.common.save}
          </Button>
        </div>
      </form>
    </Panel>
  );
}
