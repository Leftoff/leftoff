// Short tracking links: count each click in Netlify Blobs, then send the same 302 the
// redirect rules in netlify.toml and site/public/_redirects send. Those rules stay as a
// fallback; an edge function on the path answers first.
//
// Store "leftoff-shortlinks" (site-wide):
//   click/<YYYY-MM-DD>/<link>/<h|b>-<ms>-<rand>  one blob per GET, h = human, b = bot-like UA (exact, no races)
//   count/total/<link>                      { count, bots, updatedAt } running counter
//   count/day/<YYYY-MM-DD>/<link>           { count, bots, updatedAt } running counter (UTC day)
// Running counters are read-then-write, so two clicks in the same instant can undercount by one.
// The click/ blobs are exact. Read both with scripts/shortlink-counts.mjs.
// No IP, cookie or user agent is stored; only whether the user agent looks like a bot.
import { getStore } from "@netlify/blobs";

export const TARGETS: Record<string, string> = {
  r: "/?utm_source=reddit&utm_medium=social&utm_campaign=post",
  hn: "/?utm_source=hackernews&utm_medium=social&utm_campaign=show_hn",
  x: "/?utm_source=x&utm_medium=social&utm_campaign=profile",
  x2: "/?utm_source=x&utm_medium=video&utm_campaign=clip2",
  x3: "/?utm_source=x&utm_medium=video&utm_campaign=clip3",
  tt: "/?utm_source=tiktok&utm_medium=video&utm_campaign=profile",
  tt2: "/?utm_source=tiktok&utm_medium=video&utm_campaign=clip2",
  tt3: "/?utm_source=tiktok&utm_medium=video&utm_campaign=clip3",
  "star-home": "https://github.com/Leftoff/leftoff",
  "star-memory-guide": "https://github.com/Leftoff/leftoff",
};

const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|whatsapp|telegram|discord|slack|curl|wget|python|go-http|headless|lighthouse|monitor/i;

async function bump(store: any, key: string, bot: boolean, now: string) {
  const prev = (await store.get(key, { type: "json", consistency: "strong" })) as
    | { count?: number; bots?: number }
    | null;
  await store.setJSON(key, {
    count: (Number(prev?.count) || 0) + 1,
    bots: (Number(prev?.bots) || 0) + (bot ? 1 : 0),
    updatedAt: now,
  });
}

async function record(link: string, userAgent: string) {
  try {
    const store = getStore({ name: "leftoff-shortlinks", consistency: "strong" });
    const now = new Date();
    const iso = now.toISOString();
    const day = iso.slice(0, 10);
    const bot = BOT.test(userAgent);
    const id = `${now.getTime()}-${crypto.randomUUID().slice(0, 8)}`;
    await Promise.all([
      store.set(`click/${day}/${link}/${bot ? "b" : "h"}-${id}`, "1"),
      bump(store, `count/total/${link}`, bot, iso),
      bump(store, `count/day/${day}/${link}`, bot, iso),
    ]);
  } catch (error) {
    console.log("shortlink count failed", String(error));
  }
}

export default async (req: Request, context: any) => {
  const link = new URL(req.url).pathname.replace(/^\/+|\/+$/g, "");
  const target = TARGETS[link];
  if (!target) return context.next();
  if (req.method === "GET") {
    const work = record(link, req.headers.get("user-agent") || "");
    if (typeof context?.waitUntil === "function") context.waitUntil(work);
    else await work;
  }
  return new Response(null, {
    status: 302,
    headers: { location: target, "cache-control": "no-store", "x-leftoff-shortlink": link },
  });
};

export const config = {
  path: ["/r", "/r/", "/hn", "/hn/", "/x", "/x/", "/x2", "/x2/", "/x3", "/x3/", "/tt", "/tt/", "/tt2", "/tt2/", "/tt3", "/tt3/", "/star-home", "/star-home/", "/star-memory-guide", "/star-memory-guide/"],
};
