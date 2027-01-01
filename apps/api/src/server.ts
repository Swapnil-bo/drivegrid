import { createApp } from './app.ts';
import { env } from './config/env.ts';
import { pool } from './db/pool.ts';
import { closeBus } from './modules/events/bus.ts';
import { closeStreams } from './modules/events/stream.ts';

const server = createApp().listen(env.PORT, (error) => {
  if (error) throw error;
  console.log(`API listening on http://localhost:${env.PORT}`);
});

function shutdown(): void {
  closeStreams();
  server.close(() => {
    closeBus();
    void pool.end().then(() => process.exit(0));
  });
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
