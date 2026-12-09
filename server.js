import express from 'express';
import { createServer } from 'node:http';
import authRoutes from './routes/auth.js';
import profileRoutes from './routes/profile.js';
import { all, initializeDatabase } from './database.js';
import { attachMatchmaking } from './websocket/matchmaking.js';
import { syncAccountFiles } from './account_files.js';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));
app.use(authRoutes);
app.use(profileRoutes);
// EthioDeploy's default HTTP health check requests `/`.
app.get('/', (_req, res) => res.json({ status: 'ok' }));
app.get('/health', (_req, res) => res.json({ status: 'ok' }));
app.use((req, res) => res.status(404).json({ error: 'Endpoint niet gevonden.' }));
app.use((error, _req, res, _next) => {
  console.error('Requestfout:', error);
  if (error instanceof SyntaxError && 'body' in error) return res.status(400).json({ error: 'Ongeldige JSON.' });
  return res.status(500).json({ error: 'Interne serverfout.' });
});

const port = Number(process.env.PORT) || 3000;
await initializeDatabase();
await syncAccountFiles(await all('SELECT id, username, license_key, created_at, last_seen FROM Players'));
const server = createServer(app);
attachMatchmaking(server);
server.listen(port, '0.0.0.0', () => console.log(`emojigame backend luistert op poort ${port}`));

// Voeg later wachtwoorden toe? Hash ze uitsluitend met bcrypt (nooit plaintext opslaan).
