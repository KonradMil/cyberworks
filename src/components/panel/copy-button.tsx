"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";

/** Copies `value` to the clipboard; the label stays „Kopiuj”, the icon confirms. */
export function CopyButton({ value, label = t.panel.copy }: { value: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setDone(true);
          toast.success(t.panel.copied);
          setTimeout(() => setDone(false), 2000);
        } catch {
          toast.error(t.panel.copyFailed);
        }
      }}
    >
      {done ? <Check aria-hidden /> : <Copy aria-hidden />}
      {label}
    </Button>
  );
}
