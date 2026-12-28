/** The website and the backend are on different hosts. Their settings must not drift apart. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CSP } from "../src/server/app";

const vercel = JSON.parse(readFileSync("vercel.json", "utf8"));
const headers = Object.fromEntries(vercel.headers.find((h: { source: string }) => h.source === "/(.*)").headers.map((h: { key: string; value: string }) => [h.key, h.value]));

describe("hosting settings", () => {
  it("protects the website with the same policy as the backend", () => {
    expect(headers["Content-Security-Policy"]).toBe(CSP);
    expect(headers["Strict-Transport-Security"]).toBeTruthy();
    expect(headers["X-Frame-Options"]).toBe("DENY");
  });
  it("sends requests and live warnings to one backend over HTTPS", () => {
    const { protocol, host } = new URL(vercel.rewrites[0].destination.replace(":path*", ""));
    expect(protocol).toBe("https:");
    expect(vercel.buildCommand).toContain(`wss://${host}/api/v1/realtime`);
  });
  it("publishes the website's own folder, not the server's files", () => {
    expect(vercel.outputDirectory).toBe("dist/web");
  });
  it("uses free plans only", () => {
    const plans = [...readFileSync("render.yaml", "utf8").matchAll(/^\s+plan: (\S+)/gm)].map((m) => m[1]);
    expect(plans).toEqual(["free", "free", "free", "free"]);
  });
});
