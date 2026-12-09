import { randomUUID } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { all, get, run } from '../database.js';
import { saveAccountFiles } from '../account_files.js';

export function attachMatchmaking(server) {
  const wss = new WebSocketServer({ server, path: '/ws' });
  const clients = new Map(); // player id -> active socket
  let queueLock = Promise.resolve();

  // Serialize queue changes so simultaneous join messages cannot form duplicate matches.
  function serialized(action) {
    const current = queueLock.then(action);
    queueLock = current.catch(error => console.error('Matchmakingfout:', error));
    return current;
  }

  async function leaveQueue(playerId) {
    await run('DELETE FROM MatchmakingQueue WHERE player_id = ?', [playerId]);
  }

  async function matchWaitingPlayers() {
    const waiting = await get('SELECT COUNT(*) AS count FROM MatchmakingQueue');
    while (waiting.count >= 2) {
      const players = await all(
        `SELECT p.id, p.username FROM MatchmakingQueue q JOIN Players p ON p.id = q.player_id
         ORDER BY q.queued_at ASC LIMIT 2`
      );
      if (players.length < 2) break;
      await run('DELETE FROM MatchmakingQueue WHERE player_id IN (?, ?)', [players[0].id, players[1].id]);
      const matchId = randomUUID();
      const configuredGameHost = process.env.GAME_SERVER_HOST?.trim();
      const hostSocket = clients.get(players[0].id);
      const gameHost = configuredGameHost || hostSocket?.matchmakingAddress || '';
      const gamePort = Number(process.env.GAME_SERVER_PORT) || 27016;
      console.log(`Match gevonden: ${players[0].username} vs ${players[1].username} (${matchId})`);
      for (let index = 0; index < players.length; index++) {
        const player = players[index];
        const socket = clients.get(player.id);
        if (socket?.readyState === WebSocket.OPEN) {
          const role = configuredGameHost ? 'join' : (index === 0 ? 'host' : 'join');
          // Two launcher instances on the same installation can use loopback
          // for the local host instead of hairpinning through the public IP.
          const sameDevice = !configuredGameHost && index === 1 && socket.deviceId && socket.deviceId === hostSocket?.deviceId;
          const host = role === 'host' || sameDevice ? '127.0.0.1' : gameHost;
          socket.send(JSON.stringify({ type: 'match_found', matchId, role, host, port: gamePort }));
        }
      }
      waiting.count -= 2;
    }
  }

  function handleMessage(player, socket, raw) {
    let message;
    try { message = JSON.parse(raw.toString()); }
    catch {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'error', error: 'Ongeldige JSON.' }));
      return;
    }
    if (!['joinQueue', 'leaveQueue'].includes(message?.type)) {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'error', error: 'Onbekend berichttype.' }));
      return;
    }
    serialized(async () => {
      if (message.type === 'joinQueue') {
        await run('INSERT OR IGNORE INTO MatchmakingQueue (player_id) VALUES (?)', [player.id]);
        const queue = await get('SELECT COUNT(*) AS count FROM MatchmakingQueue');
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'queue_joined', playersWaiting: queue.count }));
        }
        await matchWaitingPlayers();
      } else {
        await leaveQueue(player.id);
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'leftQueue' }));
      }
    }).catch(error => {
      console.error('Queueactie mislukt:', error);
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'error', error: 'Queueactie mislukt.' }));
    });
  }

  wss.on('connection', (socket, request) => {
    // The client may send joinQueue immediately after the WS upgrade. Buffer it
    // while SQLite validates the license so that the first message is not lost.
    let player = null;
    const pendingMessages = [];
    socket.on('message', raw => {
      if (player) handleMessage(player, socket, raw);
      else pendingMessages.push(raw);
    });
    socket.on('close', () => {
      if (!player) return;
      if (clients.get(player.id) === socket) clients.delete(player.id);
      serialized(() => leaveQueue(player.id)).catch(error => console.error('Disconnect opruimen mislukt:', error));
    });
    socket.on('error', error => console.error(`WebSocketfout${player ? ` (${player.username})` : ''}:`, error.message));

    const url = new URL(request.url, 'http://localhost');
    const licenseKey = url.searchParams.get('license_key') || '';
    const deviceId = (url.searchParams.get('device_id') || '').slice(0, 64);
    void (async () => {
      try {
        const foundPlayer = await get('SELECT id, username FROM Players WHERE license_key = ?', [licenseKey]);
        if (!foundPlayer) {
          socket.close(1008, 'Ongeldige licentie');
          return;
        }
        if (socket.readyState !== WebSocket.OPEN) return;
        socket.deviceId = deviceId;
        const currentSocket = clients.get(foundPlayer.id);
        if (currentSocket?.readyState === WebSocket.OPEN) {
          socket.close(1008, 'Account al verbonden; gebruik een eigen account per speler.');
          return;
        }
        // Assign the authenticated player before any further await so close
        // and message handlers always know which account owns this connection.
        player = foundPlayer;
        const forwardedFor = request.headers['x-forwarded-for'];
        socket.matchmakingAddress = (typeof forwardedFor === 'string' ? forwardedFor.split(',')[0].trim() : '') || request.socket.remoteAddress || '';
        if (socket.matchmakingAddress.startsWith('::ffff:')) socket.matchmakingAddress = socket.matchmakingAddress.slice(7);
        clients.set(player.id, socket);
        await run("UPDATE Players SET last_seen = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?", [player.id]);
        player = await get('SELECT id, username, license_key, created_at, last_seen FROM Players WHERE id = ?', [player.id]);
        await saveAccountFiles(player);
        console.log(`WebSocket verbonden: ${player.username} (id ${player.id})`);
        if (socket.readyState === WebSocket.OPEN) {
          for (const raw of pendingMessages.splice(0)) handleMessage(player, socket, raw);
        }
      } catch (error) {
        console.error('WebSocket authenticatie mislukt:', error);
        socket.close(1011, 'Serverfout');
      }
    })();
  });

  return wss;
}
