"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { t } from "@/i18n";

/**
 * Confirmation for destructive / consequential actions. `typed` = the user must type this text first (permanent
 * deletes). `onConfirm` returns `true` (or nothing) to close, `false` to keep the dialog open (e.g. on error).
 */
export function ConfirmDialog({
  trigger,
  title,
  description,
  confirmLabel,
  destructive = false,
  typed,
  onConfirm,
  children,
  open: controlledOpen,
  onOpenChange,
}: {
  trigger?: React.ReactNode;
  title: string;
  description?: React.ReactNode;
  confirmLabel?: string;
  destructive?: boolean;
  typed?: string;
  onConfirm: () => Promise<boolean | void> | boolean | void;
  children?: React.ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [innerOpen, setInnerOpen] = useState(false);
  const open = controlledOpen ?? innerOpen;
  const setOpen = (v: boolean) => {
    if (!v) setText("");
    setInnerOpen(v);
    onOpenChange?.(v);
  };
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const typedOk = !typed || text.trim() === typed.trim();
  const confirm = async () => {
    if (!typedOk || busy) return;
    setBusy(true);
    try {
      const r = await onConfirm();
      if (r !== false) setOpen(false);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {trigger ? <DialogTrigger asChild>{trigger}</DialogTrigger> : null}
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription asChild={typeof description !== "string"}>{typeof description === "string" ? description : <div>{description}</div>}</DialogDescription> : null}
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          {children}
          {typed ? (
            <form
              className="grid gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void confirm();
              }}
            >
              <Label htmlFor="confirm-typed">{t.shellUi.typeToConfirm(typed)}</Label>
              <Input id="confirm-typed" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" aria-invalid={text !== "" && !typedOk} />
            </form>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>
            {t.common.cancel}
          </Button>
          <Button variant={destructive ? "destructive" : "default"} onClick={() => void confirm()} disabled={!typedOk || busy}>
            {busy ? t.shellUi.working : (confirmLabel ?? t.shellUi.confirm)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
