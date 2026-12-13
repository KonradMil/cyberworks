"use client";

import { toast } from "sonner";
import { deleteRecipientAction } from "@/app/(app)/actions";
import { ConfirmDialog } from "@/components/shell/confirm-dialog";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";

const text = t.settings.recipients;

export function DeleteRecipient({ id, name }: { id: string; name: string }) {
  return (
    <ConfirmDialog
      trigger={
        <Button variant="destructive" size="sm">
          {text.delete}
          <span className="sr-only">{name}</span>
        </Button>
      }
      title={text.deleteTitle(name)}
      description={text.deleteDescription}
      confirmLabel={text.delete}
      destructive
      onConfirm={async () => {
        const r = await deleteRecipientAction(id);
        if (!r.ok) {
          toast.error(r.error);
          return false;
        }
        toast.success(text.deleted);
      }}
    />
  );
}
