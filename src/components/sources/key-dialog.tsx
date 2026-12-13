"use client";

import { CopyButton } from "@/components/panel/copy-button";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { t } from "@/i18n";
import { curlSnippet } from "./install-snippet";

const text = t.sources.key;

/**
 * Shows a freshly issued key – the only time it is ever readable – with a copy button and the curl check. Closing
 * drops it from memory (`onClose` clears the parent's state).
 */
export function KeyDialog({ shown, baseUrl, onClose }: { shown: { name: string; key: string } | null; baseUrl: string; onClose: () => void }) {
  const snippet = shown ? curlSnippet(baseUrl, shown.key) : "";
  return (
    <Dialog open={shown !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="w-[min(720px,calc(100%-2rem))]" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{text.title}</DialogTitle>
          <DialogDescription>{shown ? text.description(shown.name) : null}</DialogDescription>
        </DialogHeader>
        <DialogBody className="grid gap-5">
          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-2">
              <span id="key-label" className="text-fg-2 text-sm font-semibold">
                {text.label}
              </span>
              <CopyButton value={shown?.key ?? ""} />
            </div>
            <code aria-labelledby="key-label" className="bg-canvas border-line-2 block rounded-lg border px-3.5 py-3 font-mono text-sm break-all select-all">
              {shown?.key}
            </code>
          </div>
          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-2">
              <span id="snippet-label" className="text-fg-2 text-sm font-semibold">
                {text.snippet}
              </span>
              <CopyButton value={snippet} />
            </div>
            <pre aria-labelledby="snippet-label" className="bg-canvas border-line-2 m-0 overflow-x-auto rounded-lg border px-3.5 py-3 font-mono text-xs leading-5">
              {snippet}
            </pre>
            <p className="text-fg-3 m-0 text-sm">{text.snippetHint}</p>
          </div>
        </DialogBody>
        <DialogFooter>
          <Button onClick={onClose}>{text.done}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
