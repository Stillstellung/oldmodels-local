import { createPostgresDatabase } from '../services/jobs/postgres.mjs';
let database: ReturnType<typeof createPostgresDatabase> | undefined;
export function accountDatabase() {
  return database ??= createPostgresDatabase(process.env.OLD_MODELS_DATABASE_URL);
}
