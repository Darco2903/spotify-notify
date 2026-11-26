import fs from "fs";
import path from "path";
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";

const { cacheDir } = vi.hoisted(() => {
    const os = require("os") as typeof import("os");
    const fs = require("fs") as typeof import("fs");
    const path = require("path") as typeof import("path");
    return { cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), "spotify-notify-cache-")) };
});

vi.mock("../../src/config.js", () => ({
    config: {
        cache: { path: cacheDir },
        spotify: { idleTimes: 2 },
    },
}));

// endpoints imports core, which reads the refresh token file on load
vi.mock("../../src/spotify/api/endpoints.js", () => ({
    fetchPlaylistTracksFull: vi.fn(),
}));

const { CacheEntry } = await import("../../src/spotify/entries/CacheEntry.js");
const { Cache } = await import("../../src/spotify/entries/cache.js");
import type { PlayableTrack, PlaylistCache } from "../../src/spotify/api/types/index.js";

function makePlaylist(snapshotId: string, total = 0): PlaylistCache {
    return {
        id: "playlist1",
        name: "Playlist",
        description: "",
        external_urls: { spotify: "https://open.spotify.com/playlist/playlist1" },
        images: [],
        snapshot_id: snapshotId,
        items: { total },
    };
}

function makeTrack(id: string): PlayableTrack {
    return {
        added_at: "2026-01-01T00:00:00Z",
        added_by: { id: "user1" },
        item: {
            id,
            album: { images: [] },
            external_urls: { spotify: `https://open.spotify.com/track/${id}` },
            duration_ms: 1000,
            name: id,
            artists: [],
        },
    };
}

afterAll(() => {
    fs.rmSync(cacheDir, { recursive: true, force: true });
});

describe("CacheEntry.checkSnapshotIdle", () => {
    it("returns -1 while the snapshot matches the committed one", () => {
        const entry = new CacheEntry("channel1", makePlaylist("s1"), []);
        expect(entry.checkSnapshotIdle("s1")).toBe(-1);
        expect(entry.checkSnapshotIdle("s1")).toBe(-1);
    });

    it("counts down idleTimes checks after a change, then returns 0", () => {
        const entry = new CacheEntry("channel1", makePlaylist("s1"), []);
        expect(entry.checkSnapshotIdle("s2")).toBe(2);
        expect(entry.checkSnapshotIdle("s2")).toBe(1);
        expect(entry.checkSnapshotIdle("s2")).toBe(0);
    });

    it("restarts the countdown when the snapshot changes again while idling", () => {
        const entry = new CacheEntry("channel1", makePlaylist("s1"), []);
        expect(entry.checkSnapshotIdle("s2")).toBe(2);
        expect(entry.checkSnapshotIdle("s3")).toBe(2);
        expect(entry.checkSnapshotIdle("s3")).toBe(1);
    });

    it("stays at 0 until the snapshot is committed, so a failed sync is retried", () => {
        const entry = new CacheEntry("channel1", makePlaylist("s1"), []);
        entry.checkSnapshotIdle("s2");
        entry.checkSnapshotIdle("s2");
        expect(entry.checkSnapshotIdle("s2")).toBe(0);
        // sync failed, nothing committed
        expect(entry.checkSnapshotIdle("s2")).toBe(0);
        expect(entry.checkSnapshotIdle("s2")).toBe(0);

        entry.update(makePlaylist("s2"), []);
        expect(entry.checkSnapshotIdle("s2")).toBe(-1);
    });

    it("goes back to -1 if the snapshot reverts to the committed one", () => {
        const entry = new CacheEntry("channel1", makePlaylist("s1"), []);
        entry.checkSnapshotIdle("s2");
        expect(entry.checkSnapshotIdle("s1")).toBe(-1);
    });
});

describe("CacheEntry.diff", () => {
    it("returns the tracks not in the committed state, with their position", () => {
        const entry = new CacheEntry("channel1", makePlaylist("s1"), [makeTrack("a"), makeTrack("b")]);
        const diff = entry.diff([makeTrack("a"), makeTrack("c"), makeTrack("b"), makeTrack("d")]);
        expect(diff.map(([track, i]) => [track.item.id, i])).toEqual([
            ["c", 1],
            ["d", 3],
        ]);
    });

    it("skips local files and unavailable items, keeping the positions of the others", () => {
        const entry = new CacheEntry("channel1", makePlaylist("s1"), [makeTrack("a")]);
        const localFile = { ...makeTrack("local"), item: { ...makeTrack("local").item, id: null } };
        const unavailable = { ...makeTrack("gone"), item: null };
        const diff = entry.diff([makeTrack("a"), localFile, unavailable, makeTrack("b")]);
        expect(diff.map(([track, i]) => [track.item.id, i])).toEqual([["b", 3]]);
    });

    it("does not change the committed state", () => {
        const entry = new CacheEntry("channel1", makePlaylist("s1"), [makeTrack("a")]);
        entry.diff([makeTrack("a"), makeTrack("b")]);
        expect(entry.getTracks().map((t) => t.item?.id)).toEqual(["a"]);
        expect(entry.diff([makeTrack("a"), makeTrack("b")])).toHaveLength(1);
    });
});

describe("Cache persistence", () => {
    const filePath = path.join(cacheDir, "playlist1.json");

    beforeEach(() => {
        for (const file of fs.readdirSync(cacheDir)) {
            fs.rmSync(path.join(cacheDir, file));
        }
    });

    it("saves without leaving a temp file and loads it back", async () => {
        await new CacheEntry("channel1", makePlaylist("s1", 1), [makeTrack("a")]).save();
        expect(fs.readdirSync(cacheDir)).toEqual(["playlist1.json"]);

        const entry = await new Cache().load("channel1", "playlist1");
        expect(entry?.getSnapshotId()).toBe("s1");
        expect(entry?.getTracks().map((t) => t.item?.id)).toEqual(["a"]);
    });

    it("returns null when there is no cache file", async () => {
        expect(await new Cache().load("channel1", "playlist1")).toBeNull();
    });

    it("moves a corrupt cache file aside instead of exiting", async () => {
        const exit = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
        const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
        fs.writeFileSync(filePath, '{"playlist": {');

        expect(await new Cache().load("channel1", "playlist1")).toBeNull();
        expect(exit).not.toHaveBeenCalled();
        expect(fs.existsSync(filePath)).toBe(false);
        expect(fs.readFileSync(`${filePath}.corrupt`, "utf-8")).toBe('{"playlist": {');

        exit.mockRestore();
        stderr.mockRestore();
    });
});
