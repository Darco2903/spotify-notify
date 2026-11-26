import fs from "fs";
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";

const { tokenPath, tmpDir } = vi.hoisted(() => {
    const os = require("os") as typeof import("os");
    const fs = require("fs") as typeof import("fs");
    const path = require("path") as typeof import("path");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spotify-notify-api-"));
    const tokenPath = path.join(tmpDir, "refresh_token.txt");
    // core.ts reads it on import
    fs.writeFileSync(tokenPath, "refresh1");
    return { tokenPath, tmpDir };
});

vi.mock("../../src/config.js", () => ({
    config: {
        spotify: { clientId: "client1", refreshTokenPath: tokenPath },
    },
}));

const { apiFetchRaw } = await import("../../src/spotify/api/core.js");

const TOKEN_URL = "https://accounts.spotify.com/api/token";

/** Mocks fetch: the token endpoint answers `tokenResponse()`, API calls take the next response of `apiResponses` */
function mockFetch(apiResponses: (() => Response)[], tokenResponse = () => Response.json({ access_token: "access", token_type: "Bearer", expires_in: 3600 })) {
    const calls = { token: 0, api: 0 };
    vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
            if (String(input) === TOKEN_URL) {
                calls.token++;
                return tokenResponse();
            }
            calls.api++;
            const next = apiResponses.shift();
            if (!next) {
                throw new Error("unexpected API call");
            }
            return next();
        }),
    );
    return calls;
}

beforeEach(() => {
    vi.unstubAllGlobals();
    vi.spyOn(console, "error").mockImplementation(() => {});
});

afterAll(() => {
    vi.unstubAllGlobals();
    fs.rmSync(tmpDir, { recursive: true, force: true });
});

// The token cache is module level: the first test refreshes it, the next ones reuse it until a 401 expires it
describe("apiFetchRaw", () => {
    it("fails with TOKEN_REFRESH_FAILED when the token endpoint returns an error status", async () => {
        const calls = mockFetch([], () => Response.json({ error: "invalid_grant" }, { status: 400 }));
        const res = await apiFetchRaw("/playlists/p");
        expect(res.isErr() && res.error).toBe("TOKEN_REFRESH_FAILED");
        expect(calls.api).toBe(0);
        expect(console.error).toHaveBeenCalledWith(expect.stringContaining("status 400"), expect.stringContaining("invalid_grant"));
    });

    it("waits out a short 429 and retries", async () => {
        const calls = mockFetch([() => new Response(null, { status: 429, headers: { "Retry-After": "0" } }), () => Response.json({ ok: 1 })]);
        const res = await apiFetchRaw("/playlists/p");
        expect(res.isOk() && res.value).toEqual({ ok: 1 });
        expect(calls.api).toBe(2);
    });

    it("gives up with RATE_LIMITED when Retry-After is too long", async () => {
        const calls = mockFetch([() => new Response(null, { status: 429, headers: { "Retry-After": "3600" } })]);
        const res = await apiFetchRaw("/playlists/p");
        expect(res.isErr() && res.error).toBe("RATE_LIMITED");
        expect(calls.api).toBe(1);
    });

    it("gives up with RATE_LIMITED after the maximum attempts", async () => {
        const limited = () => new Response(null, { status: 429, headers: { "Retry-After": "0" } });
        const calls = mockFetch([limited, limited, limited]);
        const res = await apiFetchRaw("/playlists/p");
        expect(res.isErr() && res.error).toBe("RATE_LIMITED");
        expect(calls.api).toBe(3);
    });

    it("refreshes the token once on 401 and retries", async () => {
        const calls = mockFetch([() => new Response(null, { status: 401 }), () => Response.json({ ok: 2 })]);
        const res = await apiFetchRaw("/playlists/p");
        expect(res.isOk() && res.value).toEqual({ ok: 2 });
        expect(calls.token).toBe(1);
        expect(calls.api).toBe(2);
    });

    it("fails on a second 401 instead of looping", async () => {
        const unauthorized = () => new Response(null, { status: 401 });
        const calls = mockFetch([unauthorized, unauthorized]);
        const res = await apiFetchRaw("/playlists/p");
        expect(res.isErr() && res.error).toBe("FAILED_TO_FETCH");
        expect(calls.token).toBe(1);
        expect(calls.api).toBe(2);
    });
});
