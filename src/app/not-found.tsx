import { Button } from "@/components/ui/button";
import { Panel } from "@/components/world/panel";
import { t } from "@/i18n";

export default function NotFound() {
  return (
    <main className="flex min-h-[60svh] flex-1 items-center justify-center p-4">
      <Panel level={1} title={t.notFound.title} className="w-full max-w-md">
        <p className="text-fg-2 mt-0 mb-4">{t.notFound.description}</p>
        <Button asChild>
          <a href="/">{t.common.backHome}</a>
        </Button>
      </Panel>
    </main>
  );
}
