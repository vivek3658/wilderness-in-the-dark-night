import { startGameServer } from '../server.js';

startGameServer().catch((err) => {
  console.error(err);
  process.exit(1);
});
