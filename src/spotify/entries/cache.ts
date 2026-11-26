import fs from "fs";
import type { ResultAsync } from "neverthrow";
import type { ApiFetchError } from "../api/core.js";
import { CacheEntry } from "./CacheEntry.js";
import type { PlaylistCache, TrackLight } from "../api/types/index.js";
import { fetchPlaylistTracksFull as fetchPlaylistItemsFull } from "../api/endpoints.js";
import { logError, logInfo, logWarning } from "../../logger.js";

export class Cache {
    protected cache: Map<string, CacheEntry>;

    constructor() {
        this.cache = new Map();
    }

    /**
     * Loads the cache file of a playlist. Returns null when there is none.
     * A corrupt file is renamed to `.corrupt` and treated as missing, so the entry gets rebuilt.
     */
    async load(channelId: string, playlistId: string): Promise<CacheEntry | null> {
        const entry = await CacheEntry.loadFromFile(channelId, playlistId);
        if (entry.isOk()) {
            if (entry.value !== null) {
                this.cache.set(playlistId, entry.value);
            }
            return entry.value;
        }

        if (entry.error.kind === "READ") {
            logError(`\nError loading cache for playlist ${playlistId}: ${entry.error.message}`);
            process.exit(1);
        }

        const filePath = CacheEntry.getFilePath(playlistId);
        logWarning(`\nCorrupt cache for playlist ${playlistId}: ${entry.error.message}`);
        await fs.promises
            .rename(filePath, `${filePath}.corrupt`)
            .then(() => logWarning(`Moved it to ${filePath}.corrupt, rebuilding the cache entry`))
            .catch((e) => logError(`Failed to move the corrupt cache file aside: ${e}`));
        return null;
    }

    get(playlistId: string): CacheEntry | undefined {
        return this.cache.get(playlistId);
    }

    /** Fetches all the tracks of a playlist and adds a new entry for it */
    set(channelId: string, playlist: PlaylistCache): ResultAsync<CacheEntry, ApiFetchError> {
        return this.fetchTracks(playlist).map((items) => {
            const entry = new CacheEntry(channelId, playlist, items);
            this.cache.set(playlist.id, entry);
            return entry;
        });
    }

    /** Fetches all the tracks of a playlist, without touching its entry */
    fetchTracks(playlist: PlaylistCache): ResultAsync<TrackLight[], ApiFetchError> {
        return fetchPlaylistItemsFull(playlist, (progress) => {
            logInfo(
                `${"Fetching tracks:".cyan} ${progress.current.toString().padStart(progress.total.toString().length, "0").green}/${
                    progress.total.toString().yellow
                }`,
            );
        });
    }

    // async updateLazy(playlistId: string, playlist: PlaylistLight): Promise<CacheEntry | undefined> {
    //     let tracks: TrackLight[] = [];
    //     const entry = this.cache.get(playlistId);

    //     if (entry) {
    //         const cacheTracks = entry.getTracks();
    //         let i = 0;
    //         let index = playlist.tracks.total;

    //         while (index > 0) {
    //             const limit = Math.min(50, index);
    //             index -= limit;
    //             const r = await fetchPlaylistTracks(playlistId, index, limit);
    //             const tr = r.items.map(trackToTrackLight);

    //             let stop = false;
    //             for (i = tr.length - 1; i >= 0; i--) {
    //                 // Check if track already exists in cache at the same position from the end
    //                 const existingTrack = cacheTracks[index + i];
    //                 if (existingTrack && existingTrack.track.id === tr[i].track.id) {
    //                     console.log(`No more new tracks found at index ${index + i}. Stopping update.`);
    //                     stop = true;
    //                     break;
    //                 }
    //             }

    //             if (stop) {
    //                 tracks = r.items
    //                     .slice(i + 1) // Only take new tracks
    //                     .map(trackToTrackLight)
    //                     .concat(tracks); // Prepend new tracks
    //                 break;
    //             } else {
    //                 tracks = r.items.map(trackToTrackLight).concat(tracks);
    //             }
    //         }

    //         // console.log("cache found:", !!entry);
    //         const newTracks = cacheTracks.slice(0, index + i + 1).concat(tracks);
    //         console.log(`Updating cache entry for playlist ${playlistId} with ${newTracks.length} total tracks.`);
    //         entry.update(playlist, newTracks);
    //     }
    //     return entry;
    // }

    // async saveAll(): Promise<void> {
    //     const entries = Array.from(this.cache.values());
    //     console.log(`Saving ${entries.length} cache entries...`);
    //     await Promise.all(entries.map(async (entry) => entry.save()));
    //     console.log("All cache entries saved.");
    // }
}
