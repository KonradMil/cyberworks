"use client";

import { CircleCheckIcon, InfoIcon, Loader2Icon, OctagonXIcon, TriangleAlertIcon } from "lucide-react";
import { Toaster as Sonner, type ToasterProps } from "sonner";

/**
 * Noc toast (docs/design/noc.html `.toast`): a raised graphite capsule with a strong hairline, bottom centre;
 * the icon carries the status colour (success: the signal colour, like the mockup's glowing dot).
 */
const Toaster = ({ ...props }: ToasterProps) => {
  return (
    <Sonner
      theme="dark"
      position="bottom-center"
      className="toaster group"
      icons={{
        success: <CircleCheckIcon className="text-signal size-4" />,
        info: <InfoIcon className="text-info-text size-4" />,
        warning: <TriangleAlertIcon className="text-warn size-4" />,
        error: <OctagonXIcon className="text-err size-4" />,
        loading: <Loader2Icon className="text-fg-2 size-4 animate-spin" />,
      }}
      toastOptions={{
        classNames: {
          toast: "font-sans! font-semibold! text-base! shadow-pop! gap-2.5!",
          description: "text-fg-2! font-medium!",
        },
      }}
      style={
        {
          "--normal-bg": "var(--surface-2)",
          "--normal-text": "var(--text)",
          "--normal-border": "var(--line-2)",
          "--border-radius": "var(--r-m)",
        } as React.CSSProperties
      }
      {...props}
    />
  );
};

export { Toaster };
