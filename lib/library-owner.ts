import { localSingleUser } from './accounts-config';
import { accountDatabase } from './account-database';
import { createSessions, SessionError } from '../services/http/session.mjs';

/** Require a current owner and an independent session/CSRF check for every library mutation. */
export async function libraryOwner(request: Request, mutation: boolean): Promise<string> {
  if (!localSingleUser) throw new SessionError(404, 'Disabled');
  const db = accountDatabase();
  const sessions = createSessions({ secret: process.env.OLD_MODELS_SESSION_SECRET!, origin: process.env.OLD_MODELS_ORIGIN!,
    localSingleUser });
  const owner = sessions.authenticate(request, mutation);
  if (owner.kind !== 'verified') throw new SessionError(401, 'Account required');
  const current = await db.query(`SELECT p.id FROM principals p LEFT JOIN account_identities i ON i.principal_id=p.id
    WHERE p.id=$1 AND p.kind='verified' AND p.account_deleted_at IS NULL
      AND i.deletion_requested_at IS NULL AND i.provider_deleted_at IS NULL AND i.local_purged_at IS NULL
      AND i.principal_id IS NULL`,
    [owner.principalId]);
  if (!current.rows.length) throw new SessionError(401, 'Inactive account');
  return owner.principalId;
}
