# Emoji-ga.me Web Player

This is the browser player. It loads the shared cube, floor, sky, avatar, item, and soft-shadow textures from `assets/`. The page starts with a server picker; after joining, the game fills the screen with no HUD.

## Start a server

Run the project host from the repository root:

```sh
python3 HostServer.py
```

The host serves native clients on TCP port `27016` and browser clients on WebSocket port `27017`. Both ports must be reachable by players. The Web Player's **Local server** entry connects to `127.0.0.1`; select **Custom server…** and enter `ws://HOST:27017` to connect to another host.

For a web page served over HTTPS, browsers require a secure WebSocket (`wss://`). Put the host behind a TLS-enabled WebSocket proxy and enter its `wss://` address.

## Controls

- `WASD` or arrow keys: move
- Mouse: look; moving right looks right, moving up looks up
- `Space`: jump
- `E`: open a nearby crate for emoji ammunition
- `1`–`7`: choose an emoji; left-click throws it; right-click selects the next one
- Click the game to capture the mouse; press `Escape` to release it
