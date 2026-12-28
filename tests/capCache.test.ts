/** After a restart the server must know the warnings at once, without downloading every document again. */
import { expect, it } from "vitest";
import { CacheService } from "../src/server/cache";
import { CapFeedProvider } from "../src/server/providers/ndmaSachet";

const later = new Date(Date.now() + 3_600_000).toISOString();
const now = new Date().toISOString();
const feed = `<rss><channel><item><link>https://feed.example/a.xml</link></item></channel></rss>`;
const cap = `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>A1</identifier><sender>x</sender><sent>${now}</sent><status>Actual</status><msgType>Alert</msgType><scope>Public</scope>
<info><language>en</language><category>Met</category><event>Heavy Rain</event><urgency>Expected</urgency><severity>Severe</severity><certainty>Likely</certainty><expires>${later}</expires><headline>Heavy rain</headline><description>Rain</description><area><areaDesc>Nashik</areaDesc><polygon>19,73 20,73 20,74 19,73</polygon></area></info></alert>`;

it("reads each warning document once, also across restarts, but asks the feed every time", async () => {
  const asked: string[] = [];
  const fetchImpl = (async (url: string) => { asked.push(url); return new Response(url.endsWith("a.xml") ? cap : feed); }) as unknown as typeof fetch;
  const cache = new CacheService();
  const start = () => new CapFeedProvider("x", "X", "https://feed.example/rss.xml", { fetchImpl, cache }).fetchAlerts();
  const first = await start();
  expect(first).toHaveLength(1);
  expect(await start()).toEqual(first);
  expect(asked.filter((u) => u.endsWith("a.xml"))).toHaveLength(1);
  expect(asked.filter((u) => u.endsWith("rss.xml"))).toHaveLength(2);
});
