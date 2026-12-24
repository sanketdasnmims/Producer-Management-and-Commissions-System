import type { Config } from '../config.js';
import { type Database, openDatabase } from './database.js';
import { startLocalServer } from './local-server.js';

/** Your server when DATABASE_URL is set, otherwise the one that comes with the project. */
export const connectFrom = async (config: Config): Promise<Database> => {
  if (config.DATABASE_URL) return openDatabase(config.DATABASE_URL);
  const server = await startLocalServer({
    directory: config.DATA_DIR,
    port: config.LOCAL_DB_PORT,
    keep: true,
  });
  console.log(`PostgreSQL is running. Connect with ${server.url}`);
  const db = await openDatabase(server.url);
  return {
    ...db,
    close: async () => {
      await db.close();
      await server.stop();
    },
  };
};
