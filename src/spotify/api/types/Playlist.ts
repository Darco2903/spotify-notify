import z from "zod";

export const PlaylistBaseSchema = z.object({
    name: z.string(),
    /** null when the playlist has no description */
    description: z.string().nullable(),
    external_urls: z.object({
        spotify: z.url(),
    }),
    id: z.string(),
    images: z.array(
        z.object({
            url: z.url(),
            height: z.number().nullable(),
            width: z.number().nullable(),
        }),
    ),
    snapshot_id: z.string(),
});

/** The playlist without its items, as fetched when polling and as saved in the cache */
export const PlaylistCacheSchema = PlaylistBaseSchema.extend({
    items: z.object({
        total: z.number(),
    }),
});

export type PlaylistCache = z.infer<typeof PlaylistCacheSchema>;
