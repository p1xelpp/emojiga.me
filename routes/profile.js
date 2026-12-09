import { Router } from 'express';
import { get, run } from '../database.js';
import { saveAccountFiles } from '../account_files.js';

const router = Router();

async function authenticate(req, res, next) {
  const header = req.get('authorization') || '';
  const key = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!key) return res.status(401).json({ error: 'Gebruik Authorization: Bearer <license_key>.' });
  try {
    const player = await get('SELECT id, username, license_key, created_at, last_seen FROM Players WHERE license_key = ?', [key]);
    if (!player) return res.status(401).json({ error: 'Ongeldige licentie.' });
    await run("UPDATE Players SET last_seen = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?", [player.id]);
    req.player = await get('SELECT id, username, license_key, created_at, last_seen FROM Players WHERE id = ?', [player.id]);
    await saveAccountFiles(req.player);
    next();
  } catch (error) { next(error); }
}

router.get('/profile', authenticate, (req, res) => res.json({ player: req.player }));

router.post('/change-username', authenticate, async (req, res) => {
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  if (!username || username.length > 24) return res.status(400).json({ error: 'Username moet 1 tot 24 tekens bevatten.' });
  try {
    await run('UPDATE Players SET username = ? WHERE id = ?', [username, req.player.id]);
    const player = await get('SELECT id, username, license_key, created_at, last_seen FROM Players WHERE id = ?', [req.player.id]);
    await saveAccountFiles(player);
    return res.json({ player });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE' || /UNIQUE constraint failed/i.test(error.message || '')) return res.status(409).json({ error: 'Deze username is al in gebruik.' });
    console.error('Username wijzigen mislukt:', error);
    return res.status(500).json({ error: 'Interne serverfout.' });
  }
});

export default router;
