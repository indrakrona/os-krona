/**
 * Command-line import, for rehearsals on a server:
 *   CLICKUP_TOKEN=pk_... node dist/importer/cli.js --team 25631806 --space 43740158 --space 9001
 * Uses DATABASE_URL like the API. Imports into the first workspace, as its first owner.
 */
import 'reflect-metadata';
import { and, eq } from 'drizzle-orm';
import { createDb, schema } from '../db';
import { ClickUpImporter } from './clickup';

async function main() {
  const args = process.argv.slice(2);
  const val = (flag: string) => args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []));
  const token = process.env.CLICKUP_TOKEN ?? '';
  const team = val('--team')[0];
  const spaceIds = val('--space');
  const { db, close } = await createDb();
  const [ws] = await db.select().from(schema.workspaces).limit(1);
  if (!ws) throw new Error('Set up K-OS first (open it in a browser and create the owner account).');
  const [owner] = await db.select().from(schema.members).where(and(eq(schema.members.workspaceId, ws.id), eq(schema.members.role, 'owner'))).limit(1);
  const imp = new ClickUpImporter(db, ws.id, owner.id, token, (l) => console.log(l), undefined, 650, process.env.APP_TZ ?? 'Asia/Jakarta');
  if (!team || !spaceIds.length) {
    const preview = await imp.preview();
    for (const t of preview) {
      console.log(`Team ${t.id}  ${t.name}`);
      for (const s of t.spaces) console.log(`  --space ${s.id}  ${s.name}${s.private ? ' (private)' : ''}`);
    }
    console.log('\nRun again with --team <id> and one or more --space <id>.');
  } else {
    const counts = await imp.run({ teamId: team, spaceIds });
    console.log('Done', counts);
  }
  await close();
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
