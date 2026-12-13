import { PageContainer } from "@/components/shell/app-shell";
import { Panel } from "@/components/world/panel";
import { t } from "@/i18n";

/** `/` – „Przegląd”. Placeholder until the panel screens land (plan Task 10). */
export default function OverviewPage() {
  return (
    <PageContainer title={t.overview.title} description={t.overview.lead}>
      <Panel title={t.overview.title}>
        <p className="text-fg-2 m-0">{t.overview.placeholder}</p>
      </Panel>
    </PageContainer>
  );
}
