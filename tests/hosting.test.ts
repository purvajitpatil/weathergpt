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
  it("can start each sleeping service from outside the host, and reaches nothing but its health check", () => {
    const wake = vercel.rewrites.filter((r: { source: string }) => r.source.startsWith("/wake/"));
    expect(wake.map((r: { source: string }) => r.source)).toEqual(["/wake/ai", "/wake/models"]);
    for (const r of wake) expect(r.destination).toMatch(/^https:\/\/weathergpt-[a-z-]+\.onrender\.com\/health$/);
  });
  it("publishes the website's own folder, not the server's files", () => {
    expect(vercel.outputDirectory).toBe("dist/web");
  });
  it("keeps the assistant's stream open to the browser and secrets out of the files", () => {
    const render = readFileSync("render.yaml", "utf8");
    for (const secret of ["AI_SERVICE_KEY", "ML_API_KEY", "SESSION_SECRET", "GROQ_API_KEY", "DURABLE_DATABASE_URL"]) expect(render).not.toMatch(new RegExp(`key: ${secret},\\s*value:`));
    expect(readFileSync("vercel.json", "utf8")).not.toMatch(/_KEY|SECRET|TOKEN/);
    expect(readFileSync(".github/workflows/schedule.yml", "utf8")).not.toMatch(/secrets\./);
  });
  it("uses free plans only", () => {
    const plans = [...readFileSync("render.yaml", "utf8").matchAll(/^\s+plan: (\S+)/gm)].map((m) => m[1]);
    expect(plans).toEqual(["free", "free", "free", "free", "free"]);
  });
});
