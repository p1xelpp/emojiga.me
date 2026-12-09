import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { get, run } from '../database.js';
import { saveAccountFiles } from '../account_files.js';

const router = Router();
const cleanUsername = value => typeof value === 'string' ? value.trim() : '';

async function createPlayer(username) {
  const result = await run('INSERT INTO Players (username, license_key) VALUES (?, ?)', [username, randomUUID()]);
  const player = await get('SELECT id, username, license_key, created_at, last_seen FROM Players WHERE id = ?', [result.lastID]);
  await saveAccountFiles(player);
  return player;
}

function sendDbError(res, error) {
  if (error.code === 'SQLITE_CONSTRAINT_UNIQUE' || /UNIQUE constraint failed/i.test(error.message || '')) {
    return res.status(409).json({ error: 'Deze username is al in gebruik.' });
  }
  console.error('Databasefout:', error);
  return res.status(500).json({ error: 'Interne serverfout.' });
}

router.post('/register', async (req, res) => {
  const username = cleanUsername(req.body?.username);
  if (username.length < 1 || username.length > 24) {
    return res.status(400).json({ error: 'Username moet 1 tot 24 tekens bevatten.' });
  }
  try {
    const player = await createPlayer(username);
    console.log(`Account aangemaakt: ${player.username} (id ${player.id})`);
    return res.status(201).json({ player });
  } catch (error) { return sendDbError(res, error); }
});

// Login validates an existing license. An unknown license starts a new account,
// as requested; a username is required to name that newly-created account.
router.post('/login', async (req, res) => {
  const licenseKey = typeof req.body?.license_key === 'string' ? req.body.license_key.trim() : '';
  if (!licenseKey || licenseKey.length > 100) return res.status(400).json({ error: 'license_key is verplicht.' });
  try {
    let player = await get('SELECT id, username, license_key, created_at, last_seen FROM Players WHERE license_key = ?', [licenseKey]);
    if (!player) {
      const username = cleanUsername(req.body?.username);
      if (username.length < 1 || username.length > 24) {
        return res.status(404).json({ error: 'Licentie niet gevonden. Geef een username mee om een account aan te maken.' });
      }
      player = await createPlayer(username);
      console.log(`Nieuw account via login: ${player.username} (id ${player.id})`);
      return res.status(201).json({ player, created: true });
    }
    await run("UPDATE Players SET last_seen = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?", [player.id]);
    player = await get('SELECT id, username, license_key, created_at, last_seen FROM Players WHERE id = ?', [player.id]);
    await saveAccountFiles(player);
    console.log(`Ingelogd: ${player.username} (id ${player.id})`);
    return res.json({ player, created: false });
  } catch (error) { return sendDbError(res, error); }
});

export default router;
