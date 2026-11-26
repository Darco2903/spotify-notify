import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { isPlayable, PlaylistCacheSchema, TrackLightSchema } from "../../src/spotify/api/types/index.js";
import { latestDate } from "../../src/utils.js";

const track = {
    added_at: "2026-01-01T00:00:00Z",
    added_by: { id: "user1" },
    item: {
        id: "track1",
        album: { images: [{ url: "https://i.scdn.co/image/1", height: 640, width: 640 }] },
        external_urls: { spotify: "https://open.spotify.com/track/track1" },
        duration_ms: 1000,
        name: "Track",
        artists: [{ external_urls: { spotify: "https://open.spotify.com/artist/a" }, name: "Artist" }],
    },
};

// Shape Spotify returns for a local file: no ids, no Spotify URLs, no album art
const localFile = {
    added_at: "2026-01-01T00:00:00Z",
    added_by: { id: "user1" },
    item: {
        id: null,
        album: { images: [] },
        external_urls: {},
        duration_ms: 1000,
        name: "Local",
        artists: [{ external_urls: {}, name: "Someone" }],
    },
};

describe("TrackLightSchema", () => {
    let stderr: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
        stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    });
    afterEach(() => {
        stderr.mockRestore();
    });

    it("parses a regular track as playable", () => {
        const parsed = TrackLightSchema.parse(track);
        expect(isPlayable(parsed)).toBe(true);
    });

    it("accepts a local file, which is not playable", () => {
        const parsed = TrackLightSchema.parse(localFile);
        expect(parsed.item?.name).toBe("Local");
        expect(isPlayable(parsed)).toBe(false);
    });

    it("accepts an unavailable item", () => {
        const parsed = TrackLightSchema.parse({ ...track, item: null });
        expect(parsed.item).toBeNull();
        expect(isPlayable(parsed)).toBe(false);
    });

    it("turns an item of unknown shape into null with a warning instead of failing", () => {
        const episode = { id: "ep1", name: "Episode", duration_ms: 1000, show: {} };
        const parsed = TrackLightSchema.parse({ ...track, item: episode });
        expect(parsed.item).toBeNull();
        expect(stderr).toHaveBeenCalledWith(expect.stringContaining("Episode"));
    });

    it("accepts null added_at and added_by from very old playlists", () => {
        const parsed = TrackLightSchema.parse({ ...track, added_at: null, added_by: null });
        expect(isPlayable(parsed)).toBe(true);
    });
});

describe("PlaylistCacheSchema", () => {
    it("accepts a null description", () => {
        const playlist = {
            name: "Playlist",
            description: null,
            external_urls: { spotify: "https://open.spotify.com/playlist/p" },
            id: "p",
            images: [],
            snapshot_id: "s1",
            items: { total: 0 },
        };
        expect(PlaylistCacheSchema.parse(playlist).description).toBeNull();
    });
});

describe("latestDate", () => {
    it("returns the latest date, ignoring null and invalid ones", () => {
        expect(latestDate(["2026-01-02T00:00:00Z", null, "2026-03-01T00:00:00Z", "not a date", "2026-02-01T00:00:00Z"])).toBe(
            "2026-03-01T00:00:00Z",
        );
    });

    it("returns null when there is no valid date", () => {
        expect(latestDate([])).toBeNull();
        expect(latestDate([null, "nope"])).toBeNull();
    });
});
