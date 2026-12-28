/**
 * WeatherGPT — CAP feed providers: NDMA SACHET (India) and any other official CAP feed.
 *
 * A feed is an index (RSS, Atom or, for SACHET, sometimes HTML) that links to one CAP
 * document per alert. Every failure is thrown, never turned into an empty list:
 * "could not check" must not look like "no warnings".
 */
import type { AlertIngestionRecord, AlertIngestionSource, FetchLike } from "./types";
import { providerError } from "./types";
import { getResponse, resilientFetch } from "../utils/http";
import { parseCap, parsePolygonFile, parseXml, type CapDocument } from "./cap";
import { logger } from "../logger";

/** Reading a hundred documents at once would leave a small server no time to answer visitors. */
const CONCURRENCY = 2;
const BREATHER_MS = 50;
const MAX_ITEMS = 150;
const KEEP_SECONDS = 3 * 86_400;

/** Keeps documents across restarts, so that a server that just started knows the warnings within seconds. */
interface DocumentCache {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T, ttlSeconds: number): Promise<void>;
}

export class CapFeedProvider implements AlertIngestionSource {
  readonly isDemo = false;
  readonly sourceUrl: string;
  /** CAP documents never change once issued, so each is downloaded once. */
  private documents = new Map<string, CapDocument | null>();
  private fetchImpl: FetchLike;
  private cache?: DocumentCache;

  constructor(readonly id: string, readonly label: string, private feedUrl: string, opts: { fetchImpl?: FetchLike; cache?: DocumentCache } = {}) {
    this.cache = opts.cache;
    this.fetchImpl = opts.fetchImpl ?? resilientFetch;
    this.sourceUrl = feedUrl;
  }

  private async text(url: string, timeoutMs: number): Promise<string> {
    const res = await getResponse(this.id, url, { timeoutMs, fetchImpl: this.fetchImpl, headers: { Accept: "application/xml, text/xml, */*" } });
    return res.text();
  }

  /** SACHET names areas like "8 districts of Rajasthan"; only its polygon file says which. */
  private async withOutline(doc: CapDocument | null): Promise<CapDocument | null> {
    if (!doc?.polygonUrl || doc.records.length === 0 || doc.records.every((r) => r.geometry)) return doc;
    try {
      const url = new URL(doc.polygonUrl);
      if (url.host !== new URL(this.feedUrl).host || url.protocol !== "https:") return doc;
      const rings = parsePolygonFile(await this.text(url.href, 10_000));
      if (rings.length > 0) for (const r of doc.records) r.geometry ??= { type: "MultiPolygon", coordinates: rings.map((ring) => [ring]) };
    } catch (err) {
      // The alert still counts; its place names are used instead.
      logger.debug("CAP outline failed", { source: this.id, error: (err as Error).message });
    }
    return doc;
  }

  private async document(url: string): Promise<CapDocument | null> {
    const key = `cap:${url}`;
    const kept = await this.cache?.get<{ doc: CapDocument | null }>(key);
    if (kept) return kept.doc;
    const doc = await this.withOutline(parseCap(await this.text(url, 10_000), url));
    // One whose outline could not be loaded is tried again after a restart.
    if (!doc?.polygonUrl || doc.records.every((r) => r.geometry)) await this.cache?.set(key, { doc }, KEEP_SECONDS);
    await new Promise((r) => setTimeout(r, BREATHER_MS));
    return doc;
  }

  /** Links to CAP documents, restricted to the feed's own host so a feed cannot point us elsewhere. */
  private links(body: string): string[] {
    const found: string[] = [];
    if (/<(rss|feed|rdf)/i.test(body)) {
      const doc = parseXml(body) as Record<string, any>;
      const channel = doc.rss?.channel ?? doc.RDF ?? {};
      for (const item of channel.item ?? []) found.push(String((Array.isArray(item.link) ? item.link[0]?.["#text"] ?? item.link[0] : item.link) ?? ""));
      for (const entry of doc.feed?.entry ?? []) {
        const links = (entry.link ?? []) as Record<string, string>[];
        const cap = links.find((l) => /cap\+xml/.test(l["@_type"] ?? "")) ?? links[0];
        if (cap) found.push(cap["@_href"] ?? "");
      }
    } else {
      for (const m of body.matchAll(/href=["']([^"']*FetchXMLFile[^"']*)["']/gi)) found.push(m[1].replace(/&amp;/g, "&"));
      if (found.length === 0 && !/<d[ltd]|<html/i.test(body)) {
        throw providerError(this.id, "The feed is in a format we do not recognise", { retryable: true });
      }
    }
    const base = new URL(this.feedUrl);
    const urls = found.flatMap((l) => {
      try {
        const u = new URL(l, base);
        return u.host === base.host && u.protocol === "https:" ? [u.href] : [];
      } catch {
        return [];
      }
    });
    return [...new Set(urls)].slice(0, MAX_ITEMS);
  }

  async fetchAlerts(): Promise<AlertIngestionRecord[]> {
    const body = await this.text(this.feedUrl, 15_000);
    if (/<alert[\s>]/i.test(body)) {
      const doc = parseCap(body, this.feedUrl);
      return doc?.records ?? [];
    }
    const urls = this.links(body);
    const queue = urls.filter((u) => !this.documents.has(u));
    let failures = 0;
    await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
      for (let url = queue.shift(); url; url = queue.shift()) {
        try {
          this.documents.set(url, await this.document(url));
        } catch (err) {
          failures += 1;
          logger.debug("CAP document failed", { source: this.id, error: (err as Error).message });
        }
      }
    }));
    for (const known of this.documents.keys()) if (!urls.includes(known)) this.documents.delete(known);
    // Losing more than a tenth of the alerts is not a complete check.
    if (failures > urls.length / 10) {
      throw providerError(this.id, `${failures} of ${urls.length} alerts could not be read`, { retryable: true });
    }
    const docs = [...this.documents.values()].filter((d): d is CapDocument => d !== null);
    const replaced = new Set(docs.flatMap((d) => (/^(update|cancel)$/i.test(d.msgType) ? d.references : [])));
    return docs.filter((d) => !replaced.has(d.identifier)).flatMap((d) => d.records);
  }
}

export class NdmASachetProvider extends CapFeedProvider {
  readonly countryCodes = ["IN"];

  constructor(opts: { baseUrl?: string; fetchImpl?: FetchLike; cache?: DocumentCache } = {}) {
    super("ndma-sachet", "NDMA SACHET (India, official CAP feed)",
      opts.baseUrl ?? "https://sachet.ndma.gov.in/cap_public_website/rss/rss_india.xml", opts);
  }
}
