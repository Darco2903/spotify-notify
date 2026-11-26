import z from "zod";
import { logWarning } from "../../../logger.js";

const ExternalUrlsSchema = z.object({
    /** Missing on local files */
    spotify: z.url().optional(),
});

export const TrackItemSchema = z.object({
    /** null on local files */
    id: z.string().nullable(),
    album: z.object({
        images: z.array(
            z.object({
                url: z.url(),
                height: z.number().nullable(),
                width: z.number().nullable(),
            }),
        ),
    }),
    external_urls: ExternalUrlsSchema,
    duration_ms: z.number(),
    name: z.string(),
    artists: z.array(
        z.object({
            external_urls: ExternalUrlsSchema,
            name: z.string(),
        }),
    ),
});

export type TrackItem = z.infer<typeof TrackItemSchema>;

export const TrackLightSchema = z.object({
    /** null on some very old playlists */
    added_at: z.string().nullable(),
    /** null on some very old playlists */
    added_by: z
        .object({
            id: z.string(),
        })
        .nullable(),
    /**
     * null for unavailable items, and for items of an unknown shape (e.g. episodes),
     * so a single one does not fail the whole page
     */
    item: TrackItemSchema.nullable().catch((ctx) => {
        const name = (ctx.input as { name?: unknown } | null | undefined)?.name;
        logWarning(`Skipping a playlist item of unknown shape${typeof name === "string" ? ` (${name})` : ""}: ${ctx.error.issues[0]?.message}`);
        return null;
    }),
});

export type TrackLight = z.infer<typeof TrackLightSchema>;

/** A track that can be notified: available and not a local file */
export type PlayableTrack = TrackLight & { item: TrackItem & { id: string } };

export function isPlayable(track: TrackLight): track is PlayableTrack {
    return track.item !== null && track.item.id !== null;
}
