import Link from "next/link";
import { EventTable } from "@/components/events/event-table";
import { describedBy, Field, NATIVE_SELECT } from "@/components/panel/field";
import { FilterBar } from "@/components/panel/filter-bar";
import { PageContainer } from "@/components/shell/app-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel } from "@/components/world/panel";
import { t } from "@/i18n";
import { fromLocalInput } from "@/lib/format";
import { requireOperator } from "@/server/auth/session";
import { EVENT_KINDS } from "@/server/ingest/contract";
import { listEvents, type EventFilters } from "@/server/queries/events";
import { sourceNames } from "@/server/queries/sources";

export const metadata = { title: t.events.title };

const text = t.events;

function one(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v)?.trim().slice(0, 200) ?? "";
}

/**
 * `/zdarzenia` – the event list. Filters in the URL (`zrodlo`, `rodzaj`, `ip`, `konto`, `od`, `do` – the times as
 * Warsaw wall time), keyset pages of 50 via `kursor`, newest first by `occurredAt`.
 */
export default async function EventsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireOperator();
  const params = await searchParams;
  const form = {
    zrodlo: one(params.zrodlo),
    rodzaj: one(params.rodzaj),
    ip: one(params.ip),
    konto: one(params.konto),
    od: one(params.od),
    do: one(params.do),
  };
  const filters: EventFilters = {
    ...(form.zrodlo ? { sourceId: form.zrodlo } : {}),
    ...(form.rodzaj ? { kind: form.rodzaj } : {}),
    ...(form.ip ? { ip: form.ip } : {}),
    ...(form.konto ? { actor: form.konto } : {}),
  };
  const from = fromLocalInput(form.od);
  const to = fromLocalInput(form.do);
  if (from) filters.from = from;
  if (to) filters.to = to;
  const cursor = one(params.kursor) || null;
  const [page, sources] = await Promise.all([listEvents(filters, cursor), sourceNames()]);
  const ipInvalid = page.invalid.includes("ip");

  const query = new URLSearchParams(Object.entries(form).filter(([, v]) => v !== ""));
  const nextHref = page.next ? `/zdarzenia?${new URLSearchParams([...query, ["kursor", page.next]])}` : null;
  const firstHref = `/zdarzenia${query.size > 0 ? `?${query}` : ""}`;

  return (
    <PageContainer title={form.ip && !ipInvalid ? text.ipFilterActive(form.ip) : text.title} description={text.lead}>
      <FilterBar action="/zdarzenia" label={text.filters.title} applyLabel={text.filters.apply} resetLabel={text.filters.reset}>
        <Field id="f-source" label={text.filters.source} className="w-full sm:w-52">
          <select id="f-source" name="zrodlo" defaultValue={form.zrodlo} className={NATIVE_SELECT}>
            <option value="">{text.filters.sourceAll}</option>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
        <Field id="f-kind" label={text.filters.kind} className="w-full sm:w-56">
          <Input id="f-kind" name="rodzaj" list="event-kinds" defaultValue={form.rodzaj} placeholder={text.filters.kindPlaceholder} autoComplete="off" />
          <datalist id="event-kinds">
            {EVENT_KINDS.map((k) => (
              <option key={k} value={k} />
            ))}
          </datalist>
        </Field>
        <Field id="f-ip" label={text.filters.ip} error={ipInvalid ? text.invalidIp : null} className="w-full sm:w-52">
          <Input
            id="f-ip"
            name="ip"
            defaultValue={form.ip}
            placeholder={text.filters.ipPlaceholder}
            autoComplete="off"
            aria-invalid={ipInvalid || undefined}
            aria-describedby={describedBy("f-ip", false, ipInvalid)}
          />
        </Field>
        <Field id="f-actor" label={text.filters.actor} className="w-full sm:w-52">
          <Input id="f-actor" name="konto" defaultValue={form.konto} autoComplete="off" />
        </Field>
        <Field id="f-from" label={text.filters.from} className="w-full sm:w-56">
          <Input id="f-from" name="od" type="datetime-local" defaultValue={form.od} />
        </Field>
        <Field id="f-to" label={text.filters.to} className="w-full sm:w-56">
          <Input id="f-to" name="do" type="datetime-local" defaultValue={form.do} />
        </Field>
      </FilterBar>
      <Panel
        title={text.title}
        count={page.rows.length}
        flush
        aside={page.invalid.includes("sourceId") ? <span className="text-err-text text-sm font-semibold">{text.invalidSource}</span> : null}
      >
        {page.rows.length === 0 ? <p className="text-fg-2 m-0 px-[18px] py-4">{text.empty}</p> : <EventTable rows={page.rows} />}
      </Panel>
      <nav aria-label={text.title} className="mt-4 flex justify-end gap-2.5">
        {cursor ? (
          <Button asChild variant="outline">
            <Link href={firstHref}>{text.newest}</Link>
          </Button>
        ) : null}
        {nextHref ? (
          <Button asChild variant="outline">
            <Link href={nextHref}>{text.older}</Link>
          </Button>
        ) : null}
      </nav>
    </PageContainer>
  );
}
