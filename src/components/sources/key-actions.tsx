"use client";

import { RotateCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { revokeKeyAction, rotateKeyAction } from "@/app/(app)/actions";
import { ConfirmDialog } from "@/components/shell/confirm-dialog";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { KeyDialog } from "./key-dialog";

const text = t.sources.detail;

/** „Obróć klucz”: confirm, then the new key once. */
export function RotateKey({ sourceId, sourceName, baseUrl }: { sourceId: string; sourceName: string; baseUrl: string }) {
  const [shown, setShown] = useState<{ name: string; key: string } | null>(null);
  return (
    <>
      <ConfirmDialog
        trigger={
          <Button variant="outline">
            <RotateCw aria-hidden />
            {text.rotate}
          </Button>
        }
        title={text.rotateTitle}
        description={text.rotateDescription}
        confirmLabel={text.rotate}
        onConfirm={async () => {
          const r = await rotateKeyAction(sourceId);
          if (!r.ok) {
            toast.error(r.error);
            return false;
          }
          setShown({ name: sourceName, key: r.data.key });
        }}
      />
      <KeyDialog shown={shown} baseUrl={baseUrl} onClose={() => setShown(null)} />
    </>
  );
}

export function RevokeKey({ keyId, prefix }: { keyId: string; prefix: string }) {
  return (
    <ConfirmDialog
      trigger={
        <Button variant="destructive" size="sm">
          {text.revoke}
        </Button>
      }
      title={text.revokeTitle(prefix)}
      description={text.revokeDescription}
      confirmLabel={text.revoke}
      destructive
      onConfirm={async () => {
        const r = await revokeKeyAction(keyId);
        if (!r.ok) {
          toast.error(r.error);
          return false;
        }
        toast.success(text.revoked);
      }}
    />
  );
}
