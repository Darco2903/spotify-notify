import z from "zod";
import fs from "fs";
import path from "path";
import { rootPath } from "./utils.js";

const configPath = path.join(rootPath, "config.json");
const rawConfig = fs.readFileSync(configPath, "utf-8");

/** Relative paths are resolved from the project root, like config.json, not from the working directory */
const pathSchema = z.string().transform((p) => path.resolve(rootPath, p));

const configSchema = z.object({
    cache: z.object({
        path: pathSchema,
    }),
    discord: z.object({
        clientId: z.string(),
        token: z.string(),
    }),
    spotify: z.object({
        clientId: z.string(),
        refreshTokenPath: pathSchema,
        playlists: z.array(
            z.object({
                name: z.string(),
                enabled: z.boolean().default(true),
                playlistId: z.string(),
                channelId: z.string(),
                roleId: z.string(),
            }),
        ),
        checkInterval: z.number(),
        idleTimes: z.number(),
    }),
});

const parsedConfig = configSchema.safeParse(JSON.parse(rawConfig));

if (!parsedConfig.success) {
    console.error("Invalid configuration:", parsedConfig.error.message);
    process.exit(1);
}

export const config = parsedConfig.data;
