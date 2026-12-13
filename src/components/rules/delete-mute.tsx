"use client";

import { toast } from "sonner";
import { deleteMuteAction } from "@/app/(app)/actions";
import { ConfirmDialog } from "@/components/shell/confirm-dialog";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";

const text = t.rules.panel;

export function DeleteMute({ muteId }: { muteId: string }) {
  return (
    <ConfirmDialog
      trigger={
        <Button variant="destructive" size="sm">
          {text.muteDelete}
        </Button>
      }
      title={text.muteDeleteTitle}
      description={text.muteDeleteDescription}
      confirmLabel={text.muteDelete}
      destructive
      onConfirm={async () => {
        const r = await deleteMuteAction(muteId);
        if (!r.ok) {
          toast.error(r.error);
          return false;
        }
        toast.success(text.muteDeleted);
      }}
    />
  );
}
