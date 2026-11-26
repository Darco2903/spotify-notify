import fs from "fs";
import type { ZodType } from "zod";
import { err, ok, type Result, ResultAsync } from "neverthrow";
import { Second } from "@darco2903/secondthought";
import { ExpiryCacheSafeAsync, ReturnOptions } from "@darco2903/expiry-cache";
import { RawTokenSchema, type Token } from "./types/index.js";
import { config } from "../../config.js";
import { safeFetch, safeParse, wait } from "../../utils.js";

export const API_ORIGIN = "https://api.spotify.com/v1";

/** Seconds before the access token's expiry at which it gets refreshed */
const TOKEN_EXPIRY_MARGIN = 60;

/** Attempts per request when Spotify rate limits it */
const MAX_ATTEMPTS = 3;
/** Longest Retry-After (seconds) waited for, beyond that the request fails and the next check retries */
const MAX_RETRY_AFTER = 60;

const initToken: Token = {
    accessToken: "",
    expiresIn: new Second(0),
    refreshToken: fs.readFileSync(config.spotify.refreshTokenPath, "utf-8").trim(),
};

const tokenCache = new ExpiryCacheSafeAsync(initToken, fetchToken);
tokenCache.expire(); // Expire immediately to force refresh on first use

export type ApiFetchError = "TOKEN_REFRESH_FAILED" | "FAILED_TO_FETCH" | "FAILED_TO_PARSE_JSON" | "SCHEMA_MISMATCH" | "RATE_LIMITED";

function fetchToken(): ResultAsync<ReturnOptions<Token>, void> {
    return safeFetch("https://accounts.spotify.com/api/token", {
        method: "POST",
        headers: {
            "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: tokenCache.getRawData().refreshToken,
            client_id: config.spotify.clientId,
        }),
    })
        .andThen((res) => {
            if (!res.ok) {
                // e.g. 400 invalid_grant when the refresh token was revoked
                return ResultAsync.fromSafePromise(
                    //
                    res.text().catch((e) => `<failed to read body: ${e}>`),
                ).andThen((text) => {
                    console.error(`\nToken refresh failed with status ${res.status} ${res.statusText}:`, text);
                    return err(undefined);
                });
            }
            return ResultAsync.fromPromise(
                //
                res.json(),
                (error) => {
                    console.error("Failed to parse token response as JSON:", error);
                },
            );
        })
        .andThen((json) =>
            safeParse(RawTokenSchema, json)
                .map(
                    (rawToken) =>
                        ({
                            accessToken: rawToken.access_token,
                            expiresIn: new Second(rawToken.expires_in),
                            refreshToken: rawToken.refresh_token || tokenCache.getRawData().refreshToken, // Use existing refresh token if not provided
                        }) satisfies Token,
                )
                .mapErr((e) => {
                    console.error("Failed to parse token with schema:", e);
                }),
        )
        .andTee((token) => {
            // the cache still holds the previous token here
            if (token.refreshToken === tokenCache.getRawData().refreshToken) {
                return;
            }
            // Written in place: compose bind-mounts this single file, which a rename over it would fail on (EBUSY)
            return ResultAsync.fromPromise(
                //
                fs.promises.writeFile(config.spotify.refreshTokenPath, token.refreshToken, "utf-8"),
                (error) => {
                    console.error("Failed to write refresh token to file:", error);
                },
            );
        })
        .map((token) =>
            // Keep the token until shortly before Spotify expires it, instead of the cache's 1 minute default.
            // At least 1s, as 0 would mean never expire
            ReturnOptions.ExpiresIn(token, new Second(Math.max(token.expiresIn.time - TOKEN_EXPIRY_MARGIN, 1))),
        );
}

function fetchWithToken(endpoint: string): ResultAsync<Response, ApiFetchError> {
    return tokenCache
        .getDataOrRefresh()
        .orElse(() => err("TOKEN_REFRESH_FAILED" as const))
        .andThen((token) =>
            safeFetch(API_ORIGIN + endpoint, {
                headers: {
                    Authorization: `Bearer ${token.accessToken}`,
                },
            }).orElse(() => err("FAILED_TO_FETCH" as const)),
        );
}

/**
 * Fetches an endpoint, refreshing the token once on 401 and waiting out short rate limits (429).
 * Other error statuses are returned as is.
 */
async function fetchResponse(endpoint: string): Promise<Result<Response, ApiFetchError>> {
    let refreshed = false;
    for (let attempt = 1; ; attempt++) {
        const res = await fetchWithToken(endpoint);
        if (res.isErr()) {
            return res;
        }
        const response = res.value;

        if (response.status === 401 && !refreshed) {
            // token revoked or expired early
            refreshed = true;
            await response.body?.cancel().catch(() => {});
            tokenCache.expire();
            continue;
        }

        if (response.status === 429) {
            await response.body?.cancel().catch(() => {});
            const retryAfter = Number(response.headers.get("Retry-After") ?? 1);
            // NaN (unparsable header) fails the comparison too
            if (attempt >= MAX_ATTEMPTS || !(retryAfter <= MAX_RETRY_AFTER)) {
                console.error(`\nRate limited on ${endpoint} (Retry-After: ${response.headers.get("Retry-After")}), retrying on next check`);
                return err("RATE_LIMITED");
            }
            console.error(`\nRate limited on ${endpoint}, retrying in ${retryAfter}s`);
            await wait(retryAfter * 1000);
            continue;
        }

        return ok(response);
    }
}

export function apiFetchRaw(endpoint: string): ResultAsync<any, ApiFetchError> {
    return new ResultAsync(fetchResponse(endpoint))
        .andThen((res) => {
            if (res.ok) {
                return ResultAsync.fromPromise(
                    //
                    res.json(),
                    (e) => {
                        console.error("Failed to parse API response as JSON:", e);
                    },
                ).orElse(() => err("FAILED_TO_PARSE_JSON"));
            } else {
                return ResultAsync.fromSafePromise(
                    //
                    res.text().catch((e) => "<failed to read body: " + e + ">"),
                ).andThen((text) => {
                    console.error(`\nAPI request to ${endpoint} failed with status ${res.status}: ${res.statusText}`);
                    console.error("Response body:", text);
                    console.error("Response headers:", res.headers ? res.headers : "<no headers>");
                    return err("FAILED_TO_FETCH");
                });
            }
        });
}

export function apiFetch<T>(endpoint: string, schema: ZodType<T>): ResultAsync<T, ApiFetchError> {
    return apiFetchRaw(endpoint).andThen((json) =>
        safeParse(schema, json).orElse((e) => {
            console.error("API response did not match expected schema:", e);
            return err("SCHEMA_MISMATCH");
        }),
    );
}
