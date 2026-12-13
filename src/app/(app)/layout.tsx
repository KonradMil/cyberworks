import { AppShell } from "@/components/shell/app-shell";

/** Every panel page. Plan Task 5 adds `requireOperator()` here and hands the session's operator to the shell. */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
