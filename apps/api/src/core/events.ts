import { schema, type DB } from '../db';
import { uid } from '../domain/logic';

/** Record a change to a person (shown in their history on the People page). */
export async function memberEvent(db: Pick<DB, 'insert'>, workspaceId: string, memberId: string, actorId: string, text: string) {
  await db.insert(schema.memberEvents).values({ id: uid('ev-'), workspaceId, memberId, actorId, text });
}

export const roleName = (r: string) => r[0].toUpperCase() + r.slice(1);
