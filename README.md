# Spotify Notify

<!-- Simple Discord Bot which send notification when tracks are added to a playlist -->

A Discord bot that watches specified Spotify playlists and sends notifications to designated Discord channels when new tracks are added. The bot can be configured to check for updates at regular intervals and can also manage a cache to optimize performance. It uses the [**Spotify Web API**](https://developer.spotify.com/documentation/web-api/) to fetch playlist data and the [**Discord API**](https://discord.com/developers/docs/intro) to send notifications.

## Installation

```bash
pnpm i
pnpm build
```

## Configuration

Copy `config.example.json` to `config.json` and fill it in:

```json
{
    "cache": {
        "path": "./cache"
    },
    "discord": {
        "clientId": "DISCORD_CLIENT_ID",
        "token": "DISCORD_BOT_TOKEN"
    },
    "spotify": {
        "clientId": "SPOTIFY_CLIENT_ID",
        "refreshTokenPath": "./refresh_token.txt",
        "playlists": [
            {
                "name": "PLAYLIST_NAME",
                "enabled": true,
                "playlistId": "PLAYLIST_ID",
                "channelId": "DISCORD_CHANNEL_ID",
                "roleId": "DISCORD_ROLE_ID"
            }
        ],
        "checkInterval": 300,
        "idleTimes": 3
    }
}
```

> **cache.path** is the directory where the bot keeps one file per playlist, to know which tracks are new after a restart. Relative paths are resolved from the project root.

> **discord.clientId** / **discord.token** are the application ID and bot token from the [Discord developer portal](https://discord.com/developers/applications). The bot needs to view, send messages and embed links in the notification channels, and to mention the role if it is not mentionable by everyone.

> **spotify.clientId** is the client ID of your [Spotify app](https://developer.spotify.com/dashboard). No client secret is needed, see [Spotify authentication](#spotify-authentication).

> **spotify.refreshTokenPath** is the file holding the Spotify refresh token. The bot rewrites it whenever Spotify issues a new one, so it must be writable. Relative paths are resolved from the project root.

> **playlists[x].name** is only a label for you. **playlistId** is the ID in the playlist URL (`https://open.spotify.com/playlist/<playlistId>`), **channelId** the Discord channel to notify, **roleId** the role to mention.

> **playlists[x].enabled** is an optional boolean that determines whether the bot will check this playlist. (defaults to true)

> **checkInterval** is the time in seconds between each check.

> **idleTimes** is the number of consecutive checks without new tracks before the bot notifies that the playlist has been updated (useful when tracks are added regularly to avoid spamming the channel).

Local files and unavailable tracks in a playlist are ignored.

## Spotify authentication

The bot reads playlists as a Spotify user, through the [authorization code flow with PKCE](https://developer.spotify.com/documentation/web-api/tutorials/code-pkce-flow), so it can see private and collaborative playlists that user has access to.

1. In your Spotify app settings, add `http://127.0.0.1:3000` as a redirect URI and check _Web API_.
2. Set `spotify.clientId` in `config.json`, then run:

    ```bash
    pnpm build
    pnpm init:user
    ```

3. Open the printed URL and log in with the Spotify account that can see the playlists.
4. Spotify redirects to `http://127.0.0.1:3000/?code=...`. The page will not load, that is expected: copy the whole URL from the address bar and paste it in the terminal.
5. Save the printed refresh token in the file set as `spotify.refreshTokenPath` (`refresh_token.txt` by default).

If the bot logs `Token refresh failed with status 400` (e.g. after revoking access), run these steps again.

## Running

```bash
pnpm start
```

### Docker

`compose.yml` mounts `config.json` and `refresh_token.txt` from the current directory and keeps the cache in a volume. Both files must exist before starting, otherwise Docker creates directories in their place. Keep the default relative paths in `config.json`, they resolve inside the container.

```bash
docker compose up -d
```
