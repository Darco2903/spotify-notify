import fs from "fs";
import path from "path";
import { exists, safeJSONParse, safeParse } from "../../utils.js";
import { CacheDataSchema, type CacheData } from "./types/cache.js";
import { isPlayable, type PlayableTrack, type PlaylistCache, type TrackLight } from "../api/types/index.js";
import { config } from "../../config.js";
import { err, ok, ResultAsync } from "neverthrow";

/** READ: the file could not be read. CORRUPT: it was read but is not valid cache data. */
export type CacheLoadError = { kind: "READ" | "CORRUPT"; message: string };

export class CacheEntry {
    protected channelId: string;
    /** Last committed state, the one saved to disk */
    protected playlist: PlaylistCache;
    protected tracks: TrackLight[];
    /** Latest snapshot seen while polling, not committed yet */
    protected pendingSnapshotId: string;
    protected snapshotIdle: number;

    static getFilePath(playlistId: string): string {
        return path.join(config.cache.path, `${playlistId}.json`);
    }

    static loadFromFile(channelId: string, playlistId: string): ResultAsync<CacheEntry | null, CacheLoadError> {
        const filePath = CacheEntry.getFilePath(playlistId);
        return ResultAsync.fromSafePromise(
            //
            exists(filePath),
        ).andThen((exists) => {
            if (!exists) {
                return ok(null);
            }
            return ResultAsync.fromPromise(
                //
                fs.promises.readFile(filePath, "utf-8"),
                (e): CacheLoadError => ({ kind: "READ", message: `Failed to read cache file: ${e}` }),
            ).andThen((data) =>
                safeJSONParse(data)
                    .mapErr((): CacheLoadError => ({ kind: "CORRUPT", message: "Cache file is not valid JSON" }))
                    .andThen((json) =>
                        safeParse(CacheDataSchema, json)
                            .map((parsed) => new CacheEntry(channelId, parsed.playlist, parsed.items))
                            .mapErr((error): CacheLoadError => ({ kind: "CORRUPT", message: `Cache data does not match the schema: ${error.message}` })),
                    ),
            );
        });
    }

    constructor(channelId: string, playlist: PlaylistCache, tracks: TrackLight[]) {
        this.channelId = channelId;
        this.playlist = playlist;
        this.tracks = tracks;
        this.pendingSnapshotId = playlist.snapshot_id;
        this.snapshotIdle = -1;
    }

    /** Commits a new state, to be called once its new tracks have been notified */
    update(playlist: PlaylistCache, tracks: TrackLight[]): void {
        this.playlist = playlist;
        this.tracks = tracks;
        this.pendingSnapshotId = playlist.snapshot_id;
        this.snapshotIdle = -1;
    }

    getId(): string {
        return this.playlist.id;
    }

    getPlaylist(): PlaylistCache {
        return this.playlist;
    }

    getTracks(): TrackLight[] {
        return this.tracks;
    }

    getName(): string {
        return this.playlist.name;
    }

    getTrackCount(): number {
        return this.playlist.items.total;
    }

    getSnapshotId(): string {
        return this.playlist.snapshot_id;
    }

    async save(): Promise<void> {
        const data = JSON.stringify({
            playlist: this.playlist,
            items: this.tracks,
        } satisfies CacheData);
        const filePath = CacheEntry.getFilePath(this.getId());
        const tmpPath = `${filePath}.tmp`;
        await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
        // Write then rename, so an interrupted write never leaves a truncated cache file
        await fs.promises.writeFile(tmpPath, data);
        await fs.promises.rename(tmpPath, filePath);
    }

    /**
     * Tracks of `tracks` not in the committed state, with their position in `tracks`.
     * Local files and unavailable items have no id to compare, so they are never returned.
     */
    diff(tracks: TrackLight[]): [PlayableTrack, number][] {
        const knownIds = new Set(this.tracks.filter(isPlayable).map((track) => track.item.id));
        const diff: [PlayableTrack, number][] = [];
        for (let i = 0; i < tracks.length; i++) {
            const track = tracks[i];
            if (isPlayable(track) && !knownIds.has(track.item.id)) {
                diff.push([track, i]);
            }
        }
        return diff;
    }

    /**
     * Debounces snapshot changes.
     * Returns -1 when the snapshot matches the committed one, 0 when the pending snapshot has been
     * stable for `idleTimes` checks and should be fetched, or the number of checks left otherwise.
     * Stays at 0 until `update` commits the snapshot, so a failed fetch or notification is retried on the next check.
     */
    checkSnapshotIdle(snapshotId: string): number {
        if (snapshotId === this.playlist.snapshot_id) {
            this.pendingSnapshotId = snapshotId;
            this.snapshotIdle = -1;
        } else if (snapshotId !== this.pendingSnapshotId) {
            this.pendingSnapshotId = snapshotId;
            this.snapshotIdle = config.spotify.idleTimes;
        } else if (this.snapshotIdle > 0) {
            this.snapshotIdle--;
        }
        return this.snapshotIdle;
    }
}
