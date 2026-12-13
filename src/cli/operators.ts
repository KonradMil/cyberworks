/**
 * Panel operators (spec §11): `pnpm operators add <sub> <name…>` / `remove <sub>` / `list`.
 * `<sub>` is the person's mikroapps account id (OIDC `sub`), never an e-mail. Removing an operator ends their sessions.
 */
import "dotenv/config";
import { closeDb } from "@/db/client";
import { addOperator, listOperators, removeOperator } from "@/server/auth/operators";

const USAGE = "Usage: pnpm operators add <sub> <name> | remove <sub> | list";

async function main(argv: string[]): Promise<number> {
  const [command, sub, ...nameParts] = argv;
  switch (command) {
    case "add": {
      const name = nameParts.join(" ").trim();
      if (!sub?.trim() || !name) break;
      const op = await addOperator(sub.trim(), name, "cli");
      console.log(`Operator ${op.subject} (${op.name}) saved.`);
      return 0;
    }
    case "remove": {
      if (!sub?.trim() || nameParts.length > 0) break;
      const removed = await removeOperator(sub.trim());
      console.log(removed ? `Operator ${sub} removed (their sessions ended).` : `No operator ${sub}.`);
      return removed ? 0 : 1;
    }
    case "list": {
      if (sub) break;
      const rows = await listOperators();
      if (rows.length === 0) console.log("No operators yet (the first one comes from WATCHWORKS_BOOTSTRAP_SUBJECT).");
      for (const op of rows) console.log(`${op.subject}\t${op.name}\t${op.addedAt.toISOString()}\t${op.addedBy ?? "-"}`);
      return 0;
    }
  }
  console.error(USAGE);
  return 2;
}

main(process.argv.slice(2))
  .then(async (code) => {
    await closeDb();
    process.exit(code);
  })
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await closeDb();
    process.exit(1);
  });
