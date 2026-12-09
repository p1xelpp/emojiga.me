import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDirectory = path.dirname(fileURLToPath(import.meta.url));
export const accountsDirectory = path.join(serverDirectory, 'accounts');

function safeLicenseFilename(licenseKey, extension) {
  if (typeof licenseKey !== 'string' || !/^[0-9a-f-]{36}$/i.test(licenseKey)) {
    throw new Error('Ongeldige accountlicentie voor accountbestand.');
  }
  return path.join(accountsDirectory, `${licenseKey}.${extension}`);
}

// Every account gets a private plain license file for backups and a JSON
// snapshot with the account metadata. SQLite remains the source of truth.
export async function saveAccountFiles(player) {
  await fs.mkdir(accountsDirectory, { recursive: true, mode: 0o700 });
  const licenseFile = safeLicenseFilename(player.license_key, 'license');
  const accountFile = safeLicenseFilename(player.license_key, 'json');
  const snapshot = {
    id: player.id,
    username: player.username,
    license_key: player.license_key,
    created_at: player.created_at,
    last_seen: player.last_seen,
  };
  await fs.writeFile(licenseFile, `${player.license_key}\n`, { mode: 0o600 });
  await fs.writeFile(accountFile, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 });
  await Promise.all([fs.chmod(licenseFile, 0o600), fs.chmod(accountFile, 0o600)]);
}

export async function syncAccountFiles(players) {
  await fs.mkdir(accountsDirectory, { recursive: true, mode: 0o700 });
  for (const player of players) await saveAccountFiles(player);
}
