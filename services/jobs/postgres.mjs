import pg from 'pg';

/** Caller provides an explicitly configured database URL. No automatic connection or migration. */
export function createPostgresDatabase(connectionString) {
  if (!connectionString) throw new Error('A database connection string is required.');
  const pool = new pg.Pool({ connectionString, max: 5, connectionTimeoutMillis: 5000 });
  return {
    query: (sql, values) => pool.query(sql, values),
    async transaction(callback) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await callback(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    },
    close: () => pool.end(),
  };
}
