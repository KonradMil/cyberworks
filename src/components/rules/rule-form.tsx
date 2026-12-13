"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { updateRuleAction } from "@/app/(app)/actions";
import { describedBy, Field } from "@/components/panel/field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Alert } from "@/components/ui/alert";
import { t } from "@/i18n";
import type { RuleView } from "@/server/queries/rules";

const text = t.rules.panel;
const labels = t.rules.params as Record<string, string>;

/** One rule: enable switch and its params form (generated from the rule's schema description). */
export function RuleForm({ rule, name }: { rule: RuleView; name: string }) {
  const [enabled, setEnabled] = useState(rule.enabled);
  const [pending, start] = useTransition();
  const [error, setError] = useState<{ message: string; fields: string[] } | null>(null);
  const prefix = `rule-${rule.id}`;

  return (
    <form
      aria-labelledby={`${prefix}-title`}
      className="bg-surface border-line grid gap-4 rounded-xl border p-[18px]"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const params: Record<string, unknown> = {};
        for (const f of rule.fields) {
          const raw = String(data.get(f.name) ?? "");
          params[f.name] =
            f.type === "strings"
              ? raw
                  .split("\n")
                  .map((s) => s.trim())
                  .filter((s) => s !== "")
              : raw.trim() === ""
                ? undefined
                : Number(raw.replace(",", "."));
        }
        start(async () => {
          const r = await updateRuleAction({ ruleId: rule.id, enabled, params });
          if (r.ok) {
            setError(null);
            toast.success(text.saved);
          } else {
            setError({ message: r.error, fields: r.fields ?? [] });
            toast.error(r.error);
          }
        });
      }}
    >
      <div className="flex flex-wrap items-center gap-3">
        <h2 id={`${prefix}-title`} className="m-0 min-w-0 flex-1 text-base font-semibold">
          {name}
        </h2>
        {!enabled ? <Badge variant="outline">{text.disabledBadge}</Badge> : null}
        <label htmlFor={`${prefix}-enabled`} className="text-fg-2 flex items-center gap-2 text-sm font-semibold">
          {text.enabled}
          <Switch id={`${prefix}-enabled`} checked={enabled} onCheckedChange={setEnabled} />
        </label>
      </div>
      {rule.storedInvalid ? <Alert variant="warn">{text.storedInvalid}</Alert> : null}
      {rule.fields.length > 0 ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {rule.fields.map((f) => {
            const id = `${prefix}-${f.name}`;
            const invalid = error?.fields.includes(f.name) ?? false;
            const hint = f.type === "strings" ? `${text.stringsHint} ${text.defaultValue(f.defaultValue.join(", "))}` : text.defaultValue(String(f.defaultValue).replace(".", ","));
            return (
              <Field key={f.name} id={id} label={labels[f.name] ?? f.name} hint={hint} error={invalid ? error?.message : null}>
                {f.type === "strings" ? (
                  <Textarea
                    id={id}
                    name={f.name}
                    defaultValue={f.value.join("\n")}
                    className="min-h-20"
                    aria-invalid={invalid || undefined}
                    aria-describedby={describedBy(id, true, invalid)}
                  />
                ) : (
                  <Input
                    id={id}
                    name={f.name}
                    type="number"
                    inputMode={f.type === "integer" ? "numeric" : "decimal"}
                    step={f.type === "integer" ? 1 : "any"}
                    min={f.exclusiveMin ? undefined : f.min}
                    max={f.max}
                    defaultValue={f.value}
                    required
                    aria-invalid={invalid || undefined}
                    aria-describedby={describedBy(id, true, invalid)}
                  />
                )}
              </Field>
            );
          })}
        </div>
      ) : null}
      {error && error.fields.length === 0 ? <p className="text-err-text m-0 text-sm font-semibold">{error.message}</p> : null}
      <div className="flex justify-end">
        <Button type="submit" variant="outline" disabled={pending}>
          {pending ? t.shellUi.working : text.save}
        </Button>
      </div>
    </form>
  );
}
