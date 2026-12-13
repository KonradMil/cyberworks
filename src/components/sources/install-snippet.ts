/** The curl example in the key dialog: one `custom.test` event to the ingest endpoint, the key as Bearer. */
export function curlSnippet(baseUrl: string, key: string): string {
  return [
    `curl -sS -X POST "${baseUrl}/api/ingest/events" \\`,
    `  -H "Authorization: Bearer ${key}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d "{\\"events\\":[{\\"id\\":\\"$(uuidgen | tr A-Z a-z)\\",\\"occurredAt\\":\\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\\",\\"kind\\":\\"custom.test\\"}]}"`,
  ].join("\n");
}
