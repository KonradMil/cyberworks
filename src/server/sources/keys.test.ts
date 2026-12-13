import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db/client";
import { sourceKeys, sources } from "@/db/schema";
import { uniq } from "@/test/db";
import { KEY_PATTERN, generateKey, hashKey, parseBearer } from "./keys";
import { authenticateKey, createSource, revokeKey, rotateKey } from "./service";

afterAll(() => closeDb());

const HOUR = 60 * 60 * 1000;

describe("source keys (pure)", () => {
  it("generates cw_ + 43 base64url chars from 32 random bytes", () => {
    const a = generateKey();
    const b = generateKey();
    expect(a).toMatch(/^cw_[A-Za-z0-9_-]{43}$/);
    expect(KEY_PATTERN.test(a)).toBe(true);
    expect(a).not.toBe(b);
  });

  it("hashes to sha256 hex", () => {
    expect(hashKey("cw_x")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("parses only well-formed Bearer headers", () => {
    const key = generateKey();
    expect(parseBearer(`Bearer ${key}`)).toBe(key);
    expect(parseBearer(`bearer ${key}`)).toBe(key);
    expect(parseBearer(null)).toBeNull();
    expect(parseBearer(key)).toBeNull();
    expect(parseBearer(`Bearer ${key}x`)).toBeNull();
    expect(parseBearer(`Bearer ${key.slice(0, -1)}`)).toBeNull();
    expect(parseBearer(`Bearer cw_${"a".repeat(42)}=`)).toBeNull();
  });
});

describe("source keys (database)", () => {
  it("round-trips: created key authenticates its source; only hash + prefix are stored", async () => {
    const { source, key } = await createSource({ name: uniq("src"), kind: "app", environment: "prod" });
    const found = await authenticateKey(`Bearer ${key}`, new Date());
    expect(found?.id).toBe(source.id);

    const rows = await db.select().from(sourceKeys).where(eq(sourceKeys.sourceId, source.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.keyHash).toBe(hashKey(key));
    expect(rows[0]!.prefix).toBe(key.slice(0, 8));
    expect(JSON.stringify(rows)).not.toContain(key);
  });

  it("rejects unknown, malformed and missing keys", async () => {
    const now = new Date();
    expect(await authenticateKey(`Bearer ${generateKey()}`, now)).toBeNull();
    expect(await authenticateKey("Bearer nope", now)).toBeNull();
    expect(await authenticateKey(null, now)).toBeNull();
  });

  it("rotated key keeps working for 24 h, then fails; the new key works", async () => {
    const { source, key: oldKey } = await createSource({ name: uniq("src"), kind: "server", environment: "prod" });
    const rotatedAt = new Date();
    const { key: newKey } = await rotateKey(source.id, rotatedAt);
    expect(newKey).not.toBe(oldKey);

    const at = (ms: number) => new Date(rotatedAt.getTime() + ms);
    expect((await authenticateKey(`Bearer ${oldKey}`, at(23 * HOUR)))?.id).toBe(source.id);
    expect(await authenticateKey(`Bearer ${oldKey}`, at(24 * HOUR + 1000))).toBeNull();
    expect((await authenticateKey(`Bearer ${newKey}`, at(48 * HOUR)))?.id).toBe(source.id);
  });

  it("revoked key fails at once", async () => {
    const { source, key } = await createSource({ name: uniq("src"), kind: "app", environment: "prod" });
    const [row] = await db.select().from(sourceKeys).where(eq(sourceKeys.sourceId, source.id));
    await revokeKey(row!.id);
    expect(await authenticateKey(`Bearer ${key}`, new Date())).toBeNull();
  });

  it("disabled source's key fails", async () => {
    const { source, key } = await createSource({ name: uniq("src"), kind: "app", environment: "prod" });
    await db.update(sources).set({ disabledAt: new Date() }).where(eq(sources.id, source.id));
    expect(await authenticateKey(`Bearer ${key}`, new Date())).toBeNull();
  });
});
