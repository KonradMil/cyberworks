// Shared Noc building block – copied from the portal (microapps src/components/world/app-glyphs.tsx); change there first.
/**
 * The shared mikroapps icon set: one mark per app, drawn on a 64 box from 8 px blocks on a 3×3 grid; lines (the
 * SignWorks signature, FlowWorks connectors, the OcrWorks frame) are one continuous 4 px stroke. Shapes use
 * currentColor, so the caller sets the ink; dimmed shapes are structure, full ones content. Keyed by the app key
 * (`apps.key`); `mikroapps` is the portal itself.
 */
import type { ReactNode } from "react";

const GLYPHS: Readonly<Record<string, ReactNode>> = {
  mikroapps: (
    <>
      <rect x="16" y="16" width="14" height="14" rx="2" />
      <rect x="34" y="16" width="14" height="14" rx="2" opacity="0.28" />
      <rect x="16" y="34" width="14" height="14" rx="2" opacity="0.28" />
      <rect x="34" y="34" width="14" height="14" rx="2" opacity="0.28" />
    </>
  ),
  bookworks: (
    <>
      <rect x="16" y="16" width="32" height="4" rx="2" />
      <rect x="16" y="24" width="8" height="10" rx="2" opacity="0.28" />
      <rect x="28" y="24" width="8" height="10" rx="2" opacity="0.28" />
      <rect x="40" y="24" width="8" height="10" rx="2" opacity="0.28" />
      <rect x="16" y="38" width="8" height="10" rx="2" opacity="0.28" />
      <rect x="28" y="38" width="8" height="10" rx="2" />
      <rect x="40" y="38" width="8" height="10" rx="2" opacity="0.28" />
    </>
  ),
  kanbanworks: (
    <>
      <rect x="16" y="16" width="8" height="32" rx="2" />
      <rect x="28" y="16" width="8" height="20" rx="2" />
      <rect x="40" y="16" width="8" height="8" rx="2" />
    </>
  ),
  signworks: (
    <>
      <path d="M17 36 C19 22 27 16 27 26 C27 34 21 38 25 38 C31 38 33 26 37 26 C40 26 38 34 42 34 C44 34 46 32 47 30" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="16" y="44" width="32" height="4" rx="2" opacity="0.28" />
    </>
  ),
  salesworks: (
    <>
      <rect x="16" y="16" width="32" height="8" rx="2" />
      <rect x="22" y="28" width="20" height="8" rx="2" />
      <rect x="28" y="40" width="8" height="8" rx="2" />
    </>
  ),
  formworks: (
    <>
      <rect x="16" y="16" width="8" height="8" rx="4" />
      <rect x="28" y="18" width="20" height="4" rx="2" opacity="0.28" />
      <rect x="16" y="28" width="8" height="8" rx="4" />
      <rect x="28" y="30" width="20" height="4" rx="2" opacity="0.28" />
      <rect x="16" y="40" width="8" height="8" rx="4" opacity="0.28" />
      <rect x="28" y="42" width="20" height="4" rx="2" opacity="0.28" />
    </>
  ),
  tableworks: (
    <>
      <rect x="16" y="16" width="8" height="8" rx="2" />
      <rect x="28" y="16" width="20" height="8" rx="2" />
      <rect x="16" y="28" width="8" height="20" rx="2" />
      <rect x="28" y="28" width="8" height="8" rx="2" opacity="0.28" />
      <rect x="40" y="28" width="8" height="8" rx="2" opacity="0.28" />
      <rect x="28" y="40" width="8" height="8" rx="2" opacity="0.28" />
      <rect x="40" y="40" width="8" height="8" rx="2" opacity="0.28" />
    </>
  ),
  flowworks: (
    <>
      <path d="M44 20 H32 V44 H44 M20 32 H32" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" opacity="0.28" />
      <rect x="16" y="28" width="8" height="8" rx="2" />
      <rect x="40" y="16" width="8" height="8" rx="2" />
      <rect x="40" y="40" width="8" height="8" rx="2" />
    </>
  ),
  chatworks: (
    <>
      <rect x="16" y="16" width="20" height="8" rx="4" opacity="0.28" />
      <rect x="22" y="28" width="26" height="8" rx="4" />
      <rect x="16" y="40" width="14" height="8" rx="4" opacity="0.28" />
    </>
  ),
  ocrworks: (
    <>
      <path d="M18 26 V18 H26 M38 18 H46 V26 M18 38 V46 H26 M38 46 H46 V38" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="24" y="26" width="16" height="4" rx="2" opacity="0.28" />
      <rect x="24" y="34" width="10" height="4" rx="2" opacity="0.28" />
    </>
  ),
  smsworks: (
    <>
      <path d="M18 18 H46 V38 H26 L18 46 Z" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="22" y="25" width="5" height="5" rx="2.5" opacity="0.28" />
      <rect x="29.5" y="25" width="5" height="5" rx="2.5" opacity="0.28" />
      <rect x="37" y="25" width="5" height="5" rx="2.5" opacity="0.28" />
    </>
  ),
  emailworks: (
    <>
      <path d="M16 20 H48 V44 H16 Z" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M16 20 L32 33 L48 20" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" opacity="0.28" />
    </>
  ),
  invoiceworks: (
    <>
      <path d="M20 14 V49 L24 45 L28 49 L32 45 L36 49 L40 45 L44 49 V14 Z" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="26" y="21" width="12" height="4" rx="2" opacity="0.28" />
      <rect x="26" y="28" width="8" height="4" rx="2" opacity="0.28" />
      <rect x="26" y="36" width="12" height="4" rx="2" />
    </>
  ),
  calendarworks: (
    <>
      <rect x="16" y="16" width="32" height="6" rx="2" />
      <rect x="16" y="26" width="32" height="22" rx="2" opacity="0.28" />
      <rect x="20" y="32" width="18" height="8" rx="2" />
    </>
  ),
  payworks: (
    <>
      <rect x="14" y="20" width="36" height="24" rx="4" opacity="0.28" />
      <rect x="14" y="25" width="36" height="5" />
      <rect x="19" y="35" width="9" height="5" rx="1.5" />
    </>
  ),
  offerworks: (
    <>
      <path d="M20 14 H37 L46 23 V50 H20 Z" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" opacity="0.28" />
      <path d="M26 36 L31 41 L40 30" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  cyberworks: (
    <>
      <path d="M32 14 L46 19 V31 C46 40 40 46 32 50 C24 46 18 40 18 31 V19 Z" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="28" y="26" width="8" height="10" rx="2" opacity="0.28" />
    </>
  ),
  serverworks: (
    <>
      <path d="M16 16 H48 V28 H16 Z" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M16 36 H48 V48 H16 Z" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="21" y="20" width="4" height="4" rx="2" />
      <rect x="21" y="40" width="4" height="4" rx="2" />
      <rect x="30" y="20" width="12" height="4" rx="2" opacity="0.28" />
      <rect x="30" y="40" width="12" height="4" rx="2" opacity="0.28" />
    </>
  ),
  importworks: (
    <>
      <path d="M32 15 V35 M24 28 L32 36 L40 28" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M16 38 V48 H48 V38" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" opacity="0.28" />
    </>
  ),
  imageworks: (
    <>
      <path d="M16 18 H48 V46 H16 Z" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" opacity="0.28" />
      <path d="M18 44 L27 34 L33 39 L40 30 L46 37" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="22" y="23" width="6" height="6" rx="3" />
    </>
  ),
};

export function hasAppGlyph(key: string): boolean {
  return Object.hasOwn(GLYPHS, key);
}

/** Fills its box; the box supplies the tile (fill, radius) and the colour. */
export function AppGlyph({ appKey }: { appKey: string }) {
  return (
    <svg viewBox="0 0 64 64" width="100%" height="100%" fill="currentColor" aria-hidden>
      {GLYPHS[appKey]}
    </svg>
  );
}
