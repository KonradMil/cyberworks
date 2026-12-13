import "./globals.css";
import type { Metadata, Viewport } from "next";
import { Inter_Tight } from "next/font/google";
import { Toaster } from "@/components/ui/sonner";
import { t } from "@/i18n";

/** The Noc type family, self-hosted by next/font (latin-ext for Polish); globals.css reads the variable. */
const interTight = Inter_Tight({
  subsets: ["latin", "latin-ext"],
  weight: ["400", "500", "600", "700"],
  style: ["normal", "italic"],
  display: "swap",
  variable: "--font-inter-tight",
});

export const metadata: Metadata = {
  title: { default: t.app.name, template: `%s · ${t.app.name}` },
  description: t.app.tagline,
  // An internal operator panel: never indexed.
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#090B10", colorScheme: "dark" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pl" className={`dark ${interTight.variable}`} suppressHydrationWarning>
      <body>
        {children}
        {/* The only toaster: modules call `toast()` from "sonner" and never mount their own. */}
        <Toaster />
      </body>
    </html>
  );
}
