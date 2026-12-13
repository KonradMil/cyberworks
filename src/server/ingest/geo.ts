/**
 * Country and ASN lookup from DB-IP Lite mmdb files (MaxMind format) in `GEOIP_DIR`: the first `*.mmdb` whose name
 * contains `country` and the first containing `asn`. Files are read once; when absent, lookups return nulls and the
 * absence is logged once.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Reader, type AsnResponse, type CountryResponse } from "maxmind";

export type Geo = { country: string | null; asn: number | null };

type Readers = { country: Reader<CountryResponse> | null; asn: Reader<AsnResponse> | null };
let readers: Readers | null = null;

function openReader<T extends CountryResponse | AsnResponse>(dir: string, files: string[], word: string): Reader<T> | null {
  const file = files.find((f) => f.toLowerCase().endsWith(".mmdb") && f.toLowerCase().includes(word));
  if (!file) return null;
  try {
    return new Reader<T>(readFileSync(join(dir, file)));
  } catch (error) {
    console.warn(`[geo] cannot read ${file}:`, error);
    return null;
  }
}

function loadReaders(): Readers {
  if (readers) return readers;
  const dir = process.env.GEOIP_DIR;
  let files: string[] = [];
  if (dir) {
    try {
      files = readdirSync(dir);
    } catch {
      files = [];
    }
  }
  readers = {
    country: dir ? openReader<CountryResponse>(dir, files, "country") : null,
    asn: dir ? openReader<AsnResponse>(dir, files, "asn") : null,
  };
  const missing = [!readers.country && "country", !readers.asn && "asn"].filter(Boolean);
  if (missing.length > 0) {
    console.warn(`[geo] no ${missing.join("/")} mmdb in GEOIP_DIR (${dir ?? "unset"}); storing nulls`);
  }
  return readers;
}

/** Test hook: forget opened readers (e.g. after changing GEOIP_DIR). */
export function resetGeo(): void {
  readers = null;
}

export function lookupGeo(ip: string | null): Geo {
  if (!ip) return { country: null, asn: null };
  const r = loadReaders();
  let country: string | null = null;
  let asn: number | null = null;
  try {
    const iso = r.country?.get(ip)?.country?.iso_code;
    country = typeof iso === "string" && /^[A-Z]{2}$/.test(iso) ? iso : null;
  } catch {
    country = null;
  }
  try {
    const n = r.asn?.get(ip)?.autonomous_system_number;
    asn = typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 2_147_483_647 ? n : null;
  } catch {
    asn = null;
  }
  return { country, asn };
}
