import { ActivityType, MessagePayload } from "discord.js";
import type { APIEmbed, APIEmbedField, SendableChannels } from "discord.js";
import ClientWrapper from "../wrapper.js";
import { log, logError, logInfo, logNewLine, logStart } from "../logger.js";
import { fetchPlaylist, fetchUser } from "./api/endpoints.js";
import { Cache } from "./entries/cache.js";
import type { CacheEntry } from "./entries/CacheEntry.js";
import { createLink, discordRelativeTime, formatTime, latestDate, wait } from "../utils.js";
import type { PlayableTrack, PlaylistCache, User } from "./api/types/index.js";
import { config } from "../config.js";

const cache = new Cache();
const INTERVAL = config.spotify.checkInterval * 1000; // Convert seconds to milliseconds

function getPlaylistConfig(playlistId: string) {
    return config.spotify.playlists.find((p) => p.playlistId === playlistId) || null;
}

function createEmbed(track: PlayableTrack, position: number, user: User | null): APIEmbed {
    const fields: APIEmbedField[] = [
        {
            name: "Index",
            value: `#${position + 1}`,
            inline: true,
        },
        {
            name: "Duration",
            value: formatTime(track.item.duration_ms / 1000),
            inline: true,
        },
    ];
    // null on some very old playlists
    if (track.added_at !== null) {
        fields.push({
            name: "Added At",
            value: discordRelativeTime(track.added_at),
            inline: true,
        });
    }

    return {
        title: track.item.name,
        description: track.item.artists
            .map((artist) => (artist.external_urls.spotify ? createLink(artist.name, artist.external_urls.spotify) : artist.name))
            .join(" - "),
        author: {
            name: user?.display_name || "Unknown",
            // icon_url: user?.images[0]?.url,
            url: user?.external_urls.spotify,
        },
        fields,
        url: track.item.external_urls.spotify,
        color: 0x1db954, // Spotify green
        // some albums have no cover
        image: track.item.album.images[0] ? { url: track.item.album.images[0].url } : undefined,
        provider: {
            name: "Spotify",
            url: "https://spotify.com",
        },
        timestamp: track.added_at !== null ? new Date(track.added_at).toISOString() : undefined,
    };
}

function createTrackMessage(channel: SendableChannels, tracks_chunk: [PlayableTrack, number][], user: (User | null)[]): MessagePayload {
    return MessagePayload.create(channel, {
        embeds: tracks_chunk.map(([track, position], i) => createEmbed(track, position, user[i])),
    });
}

async function getUserWithCache(userId: string, cache: Map<string, User>): Promise<User | null> {
    let user = cache.get(userId);
    if (user === undefined) {
        return fetchUser(userId)
            .andTee((user) => {
                cache.set(userId, user);
            })
            .unwrapOr(null);
    }
    return user;
}

async function createUserList(track_chunk: [PlayableTrack, number][], userCache: Map<string, User>): Promise<(User | null)[]> {
    const users = [];
    for (const [track] of track_chunk) {
        // added_by is null on some very old playlists, shown as Unknown
        const user = track.added_by === null ? null : await getUserWithCache(track.added_by.id, userCache);
        users.push(user);
    }
    return users;
}

async function notifyTracks(channel: SendableChannels, track_chunk: [PlayableTrack, number][], userCache: Map<string, User>) {
    const users = await createUserList(track_chunk, userCache);
    // if (users.some((user) => user === null)) {
    //     logWarning("One or more users not found.");
    //     // return;
    // }

    const message = createTrackMessage(channel, track_chunk, users);
    await channel.send(message);
    // logInfo(`Notification sent for playlist ${cached.getName()} (${playlistId})`);
}

/** `lastUpdated` is the latest added_at of the new tracks, null if none has one */
function createNotificationMessage(playlist: PlaylistCache, lastUpdated: string | null): APIEmbed {
    const fields: APIEmbedField[] = [
        {
            name: "Total",
            value: playlist.items.total.toString(),
            inline: true,
        },
    ];
    if (lastUpdated !== null) {
        fields.push({
            name: "Last Updated",
            value: discordRelativeTime(lastUpdated),
            inline: true,
        });
    }

    return {
        title: `**${playlist.name}**`,
        description: playlist.description || "*No description*",
        url: playlist.external_urls.spotify,
        image: {
            url: playlist.images[0]?.url || "https://dummyimage.com/400x400/000/fff.png",
        },
        color: 0x1db954, // Spotify green
        fields,
    };
}

/**
 * Sends the notification for the new tracks of a playlist.
 * Throws if nothing could be sent or a send failed.
 */
async function notify(client: ClientWrapper<true>, playlist: PlaylistCache, tracks: [PlayableTrack, number][]) {
    const playlistConfig = getPlaylistConfig(playlist.id);
    if (!playlistConfig) {
        throw new Error(`Playlist configuration not found for Id: ${playlist.id}`);
    }

    const channel = client.channels.cache.get(playlistConfig.channelId);
    if (!channel?.isSendable()) {
        throw new Error(`Channel ${playlistConfig.channelId} is not sendable or does not exist.`);
    }

    // logInfo(`Notifying about ${tracks.length} new tracks in playlist ${playlistId} (${playlistConfig.name})`);
    await channel.sendTyping();

    let mention = "";
    if (!channel.isDMBased()) {
        const role = channel.guild.roles.cache.get(playlistConfig.roleId);
        if (role) {
            mention = ` <@&${role.id}>`;
        }
    }

    const lastUpdated = latestDate(tracks.map(([track]) => track.added_at));
    const notifMessage = createNotificationMessage(playlist, lastUpdated);
    await channel.send({
        content: `Content just dropped!${mention}`,
        embeds: [notifMessage],
    });

    const userCache = new Map<string, User>();
    const SPLIT = 10;
    for (let i = 0; i < tracks.length; i += SPLIT) {
        const chunk = tracks.slice(i, i + SPLIT);
        await notifyTracks(channel, chunk, userCache);
    }
}

/**
 * Fetches the tracks of a playlist, notifies the new ones, then commits and saves the entry.
 * Nothing is committed if the fetch or the notification fails, so the next check retries.
 */
async function syncPlaylist(client: ClientWrapper<true>, entry: CacheEntry, playlist: PlaylistCache): Promise<void> {
    const tracksRes = await cache.fetchTracks(playlist);
    if (tracksRes.isErr()) {
        logError(`Failed to fetch the tracks of playlist ${playlist.id}: ${tracksRes.error}, retrying on next check`);
        return;
    }

    const tracks = tracksRes.value;
    const diff = entry.diff(tracks);
    logInfo(`Found ${diff.length.toString().yellow} new tracks`);

    if (diff.length > 0) {
        try {
            await notify(client, playlist, diff);
        } catch (error) {
            logError(`Failed to notify about new tracks in playlist ${playlist.id}: ${error}, retrying on next check`);
            return;
        }
    }

    entry.update(playlist, tracks);
    await entry.save().catch((error) => logError(`Failed to save the cache of playlist ${playlist.id}: ${error}`));
}

/** Creates the cache entry of a playlist, logging instead of failing so the next check can retry */
async function createEntry(channelId: string, playlist: PlaylistCache): Promise<void> {
    const entryRes = await cache.set(channelId, playlist);
    if (entryRes.isErr()) {
        logError(`Failed to create the cache entry of playlist ${playlist.id}: ${entryRes.error}, retrying on next check`);
        return;
    }
    await entryRes.value.save().catch((error) => logError(`Failed to save the cache of playlist ${playlist.id}: ${error}`));
}

function idleActivity(client: ClientWrapper<true>) {
    client.user.setPresence({
        status: "online",
        activities: [
            {
                name: "Spotify",
                state: "T'as cru que t'allais voir ce que j'écoute ? 👀",
                type: ActivityType.Listening,
            },
        ],
    });
}

async function checkForUpdates(client: ClientWrapper<true>) {
    // client.setBusy(true);
    logInfo("Starting snapshot check".green);

    client.user.setActivity({
        name: "Spotify",
        state: "À la recherche de nouvelles pépites",
        type: ActivityType.Custom,
    });

    for (const playlistConfig of config.spotify.playlists) {
        if (playlistConfig.enabled === false) {
            continue;
        }

        logStart(playlistConfig.playlistId.magenta);
        const playlistRes = await fetchPlaylist(playlistConfig.playlistId);

        if (playlistRes.isErr()) {
            logNewLine();
            logError(`Failed to fetch playlist ${playlistConfig.playlistId}: ${playlistRes.error}`);
            continue;
        }

        const playlist = playlistRes.value;
        log(` (${playlist.name})`.cyan);

        const entry = cache.get(playlist.id);
        if (!entry) {
            // the entry could not be created at startup or on a previous check
            log(" -> No cache entry found, creating new entry\n".yellow);
            await createEntry(playlistConfig.channelId, playlist);
            continue;
        }

        const check = entry.checkSnapshotIdle(playlist.snapshot_id);

        switch (check) {
            case -1:
                log(" -> No snapshot change\n");
                break;

            case 0:
                log(" -> Snapshot changed, updating cache\n".yellow);
                await syncPlaylist(client, entry, playlist);
                break;

            default:
                log(` -> Snapshot idling for ${check} more checks\n`.magenta);
                break;
        }
    }
    logNewLine();
    // client.setBusy(false);

    idleActivity(client);
}

export async function main(client: ClientWrapper<true>) {
    // initializing the snapshot map with the current snapshot
    logInfo("Initializing Spotify cache".green);
    client.user.setActivity({
        name: "Spotify",
        state: "Initialisation...",
        type: ActivityType.Custom,
    });

    for (const { channelId, playlistId, enabled } of config.spotify.playlists) {
        if (enabled === false) {
            continue;
        }

        logStart(playlistId.magenta);
        const playlistRes = await fetchPlaylist(playlistId);

        if (playlistRes.isErr()) {
            logNewLine();
            logError(`Failed to fetch playlist ${playlistId}: ${playlistRes.error}`);
            continue;
        }

        const playlist = playlistRes.value;
        log(` (${playlist.name})`.cyan);

        const entry = await cache.load(channelId, playlistId);
        if (entry) {
            // CacheEntry found -> if snapshot changed -> update the cache
            if (playlist.snapshot_id !== entry.getSnapshotId()) {
                log(" -> Snapshot changed, updating cache\n".yellow);
                await syncPlaylist(client, entry, playlist);
            } else {
                log(" -> No snapshot change\n");
            }
        } else {
            // CacheEntry not found
            log(" -> No cache entry found, creating new entry\n".yellow);
            await createEntry(channelId, playlist);
        }
    }

    logInfo("Initialized successfully\n".green);

    idleActivity(client);

    while (true) {
        await wait(INTERVAL);
        await checkForUpdates(client); // Start the periodic check for updates
    }
}
