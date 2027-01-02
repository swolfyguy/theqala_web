/* ---------------------------------------------------------------------------
   The Qala — the small piece of the site that runs on Cloudflare's side.

   Everything else here is plain files. This one file adds:

     POST /api/order      the website records an order after WhatsApp opens
     GET  /api/stock      how many of each piece are spoken for      (public)
     POST /office/login   you sign in                          (public)
     POST /office/logout  you sign out
     GET  /office/api     the order book reads them back       (signed in only)
     POST /office/api     the order book changes a status      (signed in only)
     /office/gh/*         the studio's way to GitHub           (signed in only)
     /studio*             the studio itself                    (signed in only)
     /piece/<code>/ …     real addresses for link previews     (public, see realPage)

   Orders live in a D1 database bound to this project under the name DB.
   If that binding is missing, or the database is asleep, the order still
   goes through on WhatsApp — the site never waits for this file.

   Anything that is not one of those paths is served exactly as before,
   straight from the files in this repository.
--------------------------------------------------------------------------- */

/* Kept the same as the top of index.html. If shipping ever changes, change
   it in both places — the website shows the total, this recomputes it. */
const SHIP_FREE_OVER = 1499;
const SHIP_FLAT      = 79;
const COD_EXTRA      = 200;

/* Delivery outside Maharashtra costs ₹100 more (29 Nov 2026), on top of the
   usual shipping and even when shipping is free. Same list and rule as
   index.html. A pincode outside Maharashtra counts as outside whatever state
   was picked, so choosing "Maharashtra" by mistake does not skip it. The state
   she picks is kept at the end of the address (", Karnataka"), so the order
   book can work the charge out again when an order is edited. */
const OUT_STATE_FEE = 100;
const HOME_STATE    = "Maharashtra";
const STATES = ["Maharashtra", "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chhattisgarh", "Goa",
  "Gujarat", "Haryana", "Himachal Pradesh", "Jharkhand", "Karnataka", "Kerala", "Madhya Pradesh", "Manipur",
  "Meghalaya", "Mizoram", "Nagaland", "Odisha", "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana",
  "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal", "Andaman and Nicobar Islands", "Chandigarh",
  "Dadra and Nagar Haveli and Daman and Diu", "Delhi", "Jammu and Kashmir", "Ladakh", "Lakshadweep", "Puducherry"];
/* Maharashtra pincodes start 40–44, except 403 (Goa). */
const mhPin = pin => /^4[0-4]\d{4}$/.test(String(pin || "")) && !/^403/.test(String(pin));
const stateInAddress = addr => {
  const m = String(addr || "").match(/,\s*([A-Za-z ]+)$/);
  return m && STATES.includes(m[1].trim()) ? m[1].trim() : "";
};
/* Is this order going outside Maharashtra? Collecting at the shop never is. */
const isAway = (pay, pincode, address) => pay !== "shop" && (
  !mhPin(pincode) || (stateInAddress(address) && stateInAddress(address) !== HOME_STATE));
const awayFee = o => isAway(o.pay, o.pincode, o.address) ? OUT_STATE_FEE : 0;

/* The multi-piece offer (since 25 Oct 2026; before that it was 10% off two
   from the same collection). Any pieces, any collection, in one order:
   2 pieces ₹100 off, 3 pieces ₹200 off, and ₹100 more for every piece after
   that — (pieces − 1) × ₹100 — and shipping is free on the whole order. Kept
   the same as OFFER at the top of index.html — the page shows the saving,
   this is what actually decides it. OFFER.on = false switches it off
   everywhere at once.

   The saving is written into the order as one extra line with a negative
   price and the code below, so the line items still add up to `goods`, the
   office and the customer's own order page show it as a line, and nothing
   about the order book's shape had to change. No piece has this code, so it
   takes nothing off any stock count. */
/* skip: collections left out of it — none now (25 Oct he chose to count
   Rajwadi too). The code stays OFFER-BUY2 so older orders still read right.
   Kept the same as OFFER in index.html. */
const OFFER = {on: true, min: 2, per: 100, code: "OFFER-BUY2", skip: []};
/* What n pieces earn: nothing for one, then ₹100 for each piece after the first. */
const offerAmount = n => n >= OFFER.min ? (n - 1) * OFFER.per : 0;

/* A piece's own discount, from offer.json via catalogue.json
   (product.offer = {pct, until}). Same three helpers as index.html and the
   studio: today in India, whether an offer is still running (through its
   last day), and the offer price rounded to ₹10. */
const todayIST  = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const offerLive = o => !!(o && o.pct > 0 && o.pct <= 90 && (!o.until || o.until >= todayIST()));
const offPrice  = (base, pct) => Math.round(base * (100 - pct) / 1000) * 10;

/* Poth lengths the shop offers, in inches. Same list as the order form. */
const POTH = ["18", "20", "22", "24", "26", "28", "30", "32", "34", "36", "38", "40", "42", "44"];

/* A piece is held the moment somebody orders it. But an order is only an
   intent — the real conversation happens on WhatsApp afterwards — so a hold on
   an order still sitting at "new" lets go by itself after this long, and the
   piece comes back. Marking it confirmed makes the hold permanent.

   Without that, anybody could empty the shop by filling in the form a few
   times, and every abandoned order would lock a piece up for ever. */
const HOLD_HOURS = 24;
const HOLDS_FOREVER = ["confirmed", "sent", "done"];   // cancelled frees it at once
/* Left out of Everything, and seen only by asking for them by name. A piece
   sent is still held — this is about which orders want work, not which hold
   stock. */
/* "done" joined them on 1 Nov 2026 — he asked that Everything show only new
   and confirmed, the orders still to be packed. Kept the same as RESTING in
   office/index.html, which counts the tab. */
const RESTING = ["deleted", "sent", "done", "cancelled"];

/* Flood guards. Generous for a real shop, tight enough to stop a script. */
const MAX_PER_PHONE_PER_DAY = 8;
const MAX_PER_MINUTE        = 20;
const MAX_ITEMS             = 20;

/* Where an order came from. "site" is the website itself and is the only one
   that counts against how many of a piece are left — see takenNow below.
   Everything else was typed in by the shop, which set the piece aside by hand
   the moment it answered the chat. */
const SOURCES = ["whatsapp", "instagram", "phone", "shop"];
const SOURCENAME = {whatsapp: "WhatsApp", instagram: "Instagram",
                    phone: "a phone call", shop: "the shop"};

/* A photograph from a chat, already shrunk in the browser before it is sent.
   Base64 characters, so about three quarters of this in real bytes — roughly
   one megabyte, well inside what a single D1 row will hold. */
const MAX_PHOTO_CHARS = 1400000;
/* A minute of speech is about 180 kB, which is 240 thousand characters once it
   is written down as text. This leaves room for two minutes and refuses more —
   a voice note is a sentence or two, not a recording of the wedding. */
const MAX_VOICE_CHARS = 700000;
/* Whatever her phone can record: Android gives webm, an iPhone gives mp4. */
const VOICE_EXT = {"audio/webm": "webm", "audio/mp4": "m4a", "audio/ogg": "ogg",
                   "audio/mpeg": "mp3", "audio/aac": "aac"};

/* The same shape as a picture, and refused the same way. */
/* ---------------------------------------------------------------------------
   The photographs on an order.

   A customer ordering a piece to be made sends more than one: the front, the
   clasp, a screenshot of something she saw. One was never enough.

   They live in order_shots, keyed by the order and a number, so an order can
   carry several and each can be fetched on its own. The older order_photos
   table held exactly one per order; it is still read, so nothing sent before
   this was built is lost.
   --------------------------------------------------------------------- */
const MAX_SHOTS = 8;
const SHOT_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/;

/* A list in, a list out — or an error naming which one was wrong, because
   "that picture is too big" is no help when she sent five. */
function cleanShots(raw) {
  if (raw == null) return null;                       /* not mentioned, leave alone */
  const many = Array.isArray(raw) ? raw : [raw];
  const list = many.map(x => String(x == null ? "" : x).trim()).filter(Boolean);
  if (!list.length) return [];                        /* sent empty: take them away */
  if (list.length > MAX_SHOTS)
    return {error: `That is more than ${MAX_SHOTS} pictures. Send the clearest ones.`};
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const m = SHOT_RE.exec(list[i]);
    if (!m) return {error: `Picture ${i + 1} is not a kind we can keep.`};
    if (m[2].length > MAX_PHOTO_CHARS)
      return {error: `Picture ${i + 1} is too big. A screenshot is usually smaller.`};
    out.push({mime: m[1], data: m[2]});
  }
  return out;
}

/* Written as a set: everything for this order goes, then what she sent now
   goes in. Half a set is worse than none. */
async function keepShots(env, ref, shots) {
  await env.DB.prepare("DELETE FROM order_shots WHERE ref = ?").bind(ref).run();
  for (let i = 0; i < shots.length; i++)
    await env.DB.prepare(
      "INSERT INTO order_shots (ref, n, mime, data) VALUES (?,?,?,?)"
    ).bind(ref, i, shots[i].mime, shots[i].data).run();
}

/* How many an order has. The old single-photo table counts as one, so an
   order from before this still shows its picture. */
async function shotsOn(env, ref) {
  try {
    const r = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM order_shots WHERE ref = ?").bind(ref).first();
    if (r && r.n) return r.n;
  } catch (e) { /* no table yet */ }
  try {
    const r = await env.DB.prepare(
      "SELECT 1 AS n FROM order_photos WHERE ref = ?").bind(ref).first();
    return r ? 1 : 0;
  } catch (e) { return 0; }
}

function cleanVoice(raw) {
  const v = String(raw == null ? "" : raw).trim();
  if (!v) return null;
  const m = /^data:(audio\/[a-z0-9.+-]+)(?:;codecs=[^;,]+)?;base64,([A-Za-z0-9+/]+={0,2})$/.exec(v);
  if (!m) return {error: "That recording is not a kind we can keep."};
  if (!VOICE_EXT[m[1]]) return {error: "That recording is not a kind we can keep."};
  if (m[2].length > MAX_VOICE_CHARS) return {error: "That recording is too long. Keep it under a minute."};
  return {mime: m[1], data: m[2]};
}

/* Kept in a table of its own, so listing the book never drags recordings along
   with it. A recording that will not save never costs the order. */
async function keepVoice(env, ref, voice) {
  if (!voice) return false;
  try {
    await env.DB.prepare(
      "INSERT OR REPLACE INTO order_notes (ref, mime, data) VALUES (?,?,?)"
    ).bind(ref, voice.mime, voice.data).run();
    return true;
  } catch (e) { return false; }
}

/* How long a tab counts as "here" after it last said hello. The shop says
   hello every 45 seconds while it is the tab you are looking at, so two
   minutes leaves room for a slow phone without holding on to people who
   have gone. */
const HERE_MINUTES = 2;
const HERE_SWEEP_AFTER = 10;      // minutes, before a row is thrown away

/* Who may open the order book. The password is NOT here — it lives on the
   project as STUDIO_PASSWORD, so it never reaches anybody's browser. */
const STAFF = ["9011240352", "7558209163", "9579628754"];

/* Two copies of the customer's own order form (3 Nov 2026), so each of us
   can send our own link: /order/1 is Geeth's and the "message us" at the end
   opens WhatsApp to The Qala's 90112 40352; /order/2 goes to 95796 28754, as
   /order/ always has. Same page, same form — only the number and a note on
   the order differ. Keep in step with LINKS in order/index.html. */
const ORDER_LINKS = {
  "1": {who: "Geeth", wa: "9011240352"},
  "2": {who: "",      wa: "9579628754"}
};

const COOKIE       = "qala_session";
const SESSION_DAYS = 30;
const MAX_LOGIN_FAILS = 10;     // per address, per quarter of an hour

export default {
  async fetch(request, env, ctx) {
    try {
      const url = new URL(request.url);
      const path = url.pathname.replace(/\/+$/, "") || "/";

      if (path === "/api/order"     && request.method === "POST") return takeOrder(request, env);
      if (path === "/api/stock"     && request.method === "GET")  return stockNow(request, env);
      if (path === "/api/ref"       && request.method === "GET")  return peekRef(env);
      if (path === "/api/here"      && request.method === "POST") return whoIsHere(request, env);
      if (path.startsWith("/api/pincode/") && request.method === "GET")
                                                                  return pinCheck(request, env, path);
      if (path === "/api/seen"      && request.method === "POST") return countSeen(request, env);
      if (path === "/api/ev"        && request.method === "POST") return metaEvent(request, env);
      if (path === "/api/me" || path.startsWith("/api/me/"))      return meApi(request, env, path);
      if (path === "/api/track"     && request.method === "POST") return trackApi(request, env);
      if (path === "/api/coupon"    && request.method === "GET")  return couponCheck(request, env, url);
      if (path === "/api/feed.csv"  && (request.method === "GET" || request.method === "HEAD")) return productFeed(env);
      /* The coupon book's API. Not /office/coupons: trailing slashes are
         stripped above, so that would be the page of that name. */
      if (path === "/office/coupon-book")                         return couponBook(request, env);
      if (path === "/office/tally"  && request.method === "GET")  return tallyOut(request, env);
      if (path === "/office/login"  && request.method === "POST") return login(request, env);
      if (path === "/office/logout" && request.method === "POST") return logout();
      if (path === "/office/api")                                 return officeApi(request, env, url);
      /* The API is /office/track, not /office/parcels: trailing slashes are
         stripped above, so /office/parcels/ would otherwise reach this
         instead of the page of that name. */
      if (path === "/office/track")                                return parcels(request, env);
      if (path.startsWith("/office/gh/"))                         return toGitHub(request, env, path);
      if (path === "/api/chat-order" && request.method === "POST") return chatOrder(request, env);
      if (path === "/office/order"  && request.method === "POST") return newOrder(request, env);
      if (path.startsWith("/office/img/") && request.method === "GET")
                                                                  return photoOut(request, env, path);
      if (path.startsWith("/office/note/") && request.method === "GET")
                                                                  return voiceOut(request, env, path);

      /* "Track my order" lives at theqalashree.com/track (3 Dec 2026). The page
         is still the my/ folder; /my and /my/ send people on to /track, so old
         links, bookmarks and messages already sent keep working. Anything after
         a ? (a number filled in, say) is carried along. */
      if (path === "/track" && (request.method === "GET" || request.method === "HEAD"))
        return env.ASSETS.fetch(new Request(url.origin + "/my/",
          {method: request.method, headers: request.headers}));
      if (path === "/my" && (request.method === "GET" || request.method === "HEAD"))
        return Response.redirect(url.origin + "/track" + url.search, 301);

      /* /order/1 and /order/2 are the same page as /order/ — the page reads
         the number itself. */
      if ((path === "/order/1" || path === "/order/2")
          && (request.method === "GET" || request.method === "HEAD"))
        return env.ASSETS.fetch(new Request(url.origin + "/order/",
          {method: request.method, headers: request.headers}));

      /* The studio and the office's order form are never handed out
         unsigned-in. Everything they can do is checked again on the way in
         below — this only saves showing a page to somebody who cannot use it. */
      if (path === "/studio" || path.startsWith("/studio/")
          || path === "/office/new" || path === "/office/parcels"
          || path === "/office/visits" || path === "/office/label"
          || path === "/office/coupons") {
        const who = await whoGoes(request, env);
        if (!who.ok) return Response.redirect(
          url.origin + "/office/?next=" + encodeURIComponent(url.pathname + url.search), 302);
      }

      /* A piece, a shelf or a page asked for by a real address rather than a #.
         Only reached when no file of that name exists — see realPage(). */
      if (request.method === "GET" || request.method === "HEAD") {
        const real = await realPage(url, path, env);
        if (real) return real;
      }

      return env.ASSETS.fetch(request);
    } catch (err) {
      /* A bug in here must never take the shop down — a customer looking at a
         necklace should still see the necklace.

         But this net was catching too much. An API call that went wrong was
         being answered with the website: the browser asked to save something,
         got a page of HTML back, and could only report that "<!DOCTYPE" is not
         valid JSON. Worse, the request handed to ASSETS here has usually had
         its body read already, and replaying it is what turns a small mistake
         into a Worker exception and a Cloudflare error page.

         So the net is now split. A page request still falls through to the
         website. Anything that asked for JSON gets JSON back, saying what
         happened, and the order book can show it in words. */
      const said = String((err && err.message) || err);
      /* Worked out again here rather than reached for: the ones above belong
         to the try block and are not in scope once it has fallen over. */
      let here = "/";
      try { here = new URL(request.url).pathname; } catch (e) {}
      const api = here.startsWith("/api/")
              || here.startsWith("/office/")
              || request.method !== "GET";
      if (api) return json({ok: false, why: "The shop hit an error: " + said}, 500);
      try { return await env.ASSETS.fetch(request); }
      catch { return new Response("Temporarily unavailable", {status: 503}); }
    }
  }
};

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: Object.assign(
      {"content-type": "application/json; charset=utf-8", "cache-control": "no-store"}, extra)
  });

/* ===========================================================================
   Writing an order
   ===========================================================================
   This is open to the whole internet, so nothing it is sent is trusted.
   A row here means "somebody filled in the form", not "an order is confirmed".
   The WhatsApp message is still what makes an order real.
*/
/* Is the row already in the book the very same order, sent a second time?
   Same telephone and the same pieces is enough: nobody orders the identical
   basket twice in one minute by hand. */
const sameOrder = (row, o, items) => !!row && row.phone === o.phone && row.items === items;

async function putOrder(env, ref, o, items) {
  return env.DB.prepare(
    `INSERT OR IGNORE INTO orders
     (ref, placed_at, name, phone, pincode, address, pay, poth, items,
      goods, shipping, cod_fee, total, status, note, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'new','',?)`
  ).bind(ref, o.placed_at, o.name, o.phone, o.pincode, o.address, o.pay, o.poth,
         items, o.goods, o.shipping, o.cod_fee, o.total, o.placed_at).run();
}
const rowFor = (env, ref) =>
  env.DB.prepare("SELECT ref, phone, items FROM orders WHERE ref = ?").bind(ref).first();

/* Every order that did NOT go into the book is written down too (29 Nov 2026).
   The page opens WhatsApp in the same tap, before the book has answered, so a
   customer whose order was refused still sends the shop an order number — one
   that then belongs to nobody, or soon to somebody else. Keeping the refusals
   means the office can see who tried, with what, and why it failed. */
async function takeOrder(request, env) {
  const raw = await request.text();
  const res = await takeOrderNow(new Request(request.url, {method: "POST", body: raw, headers: request.headers}), env);
  try {
    const d = await res.clone().json();
    if (!d.stored && env.DB) await noteMiss(env, raw, MISS_SAYS[d.why] || d.why || ("HTTP " + res.status));
  } catch (e) { /* never let the note get in the way of the answer */ }
  return res;
}

const MISS_SAYS = {
  "bad body": "The page sent something unreadable",
  name: "Name missing or too short", phone: "Phone number not valid", pay: "No way of paying chosen",
  poth: "Poth length not one we make", pincode: "Pincode not 6 digits", address: "Address too short",
  items: "No pieces in the order", "item qty": "A quantity was wrong", "item price": "A price was wrong",
  "item size": "A length was wrong", "too many today": "More than 8 orders from this number today",
  busy: "Too many orders in the same minute", "sold out": "A piece had just sold out",
  "write failed": "The order book could not write it (database trouble)", "no database": "No database attached"
};
async function noteMiss(env, raw, why) {
  let b = {};
  try { b = JSON.parse(raw); } catch (e) {}
  const s = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
  const phone = String(b.phone || "").replace(/\D/g, "").slice(-10);
  const ref = s(b.ref, 20);
  const items = Array.isArray(b.items)
    ? JSON.stringify(b.items.slice(0, 12).map(l => ({code: s(l && l.code, 64), qty: Number(l && l.qty) || 1, price: Number(l && l.price) || 0})))
    : "[]";
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS order_misses (
    at TEXT NOT NULL, ref TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
    why TEXT NOT NULL DEFAULT '', items TEXT NOT NULL DEFAULT '[]', pay TEXT NOT NULL DEFAULT '')`).run();
  /* The page sends each order twice on purpose (see saveOrder in index.html),
     so the same refusal arrives twice. One line is enough. */
  const since = new Date(Date.now() - 10 * 60e3).toISOString();
  const twin = await env.DB.prepare(
    "SELECT 1 FROM order_misses WHERE ref = ? AND phone = ? AND why = ? AND at > ? LIMIT 1").bind(ref, phone, String(why), since).first();
  if (twin) return;
  await env.DB.prepare("INSERT INTO order_misses (at, ref, name, phone, why, items, pay) VALUES (?,?,?,?,?,?,?)")
    .bind(new Date().toISOString(), ref, s(b.name, 80), phone, s(why, 200), items, s(b.pay, 10)).run();
  /* Kept for three months, then swept. */
  await env.DB.prepare("DELETE FROM order_misses WHERE at < ?").bind(new Date(Date.now() - 90 * 864e5).toISOString()).run();
}

async function takeOrderNow(request, env) {
  if (!env.DB) return json({ok: false, stored: false, why: "no database"}, 200);

  let body;
  try { body = await request.json(); }
  catch { return json({ok: false, stored: false, why: "bad body"}, 400); }

  const o = clean(body);
  if (o.error) return json({ok: false, stored: false, why: o.error}, 400);

  try {
    /* Two cheap counts before writing, both on indexed columns. */
    const dayAgo    = new Date(Date.now() - 24 * 3600e3).toISOString();
    const minuteAgo = new Date(Date.now() - 60e3).toISOString();

    const mine = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM orders WHERE phone = ? AND placed_at > ?"
    ).bind(o.phone, dayAgo).first();
    if (mine && mine.n >= MAX_PER_PHONE_PER_DAY)
      return json({ok: false, stored: false, why: "too many today"}, 429);

    const all = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM orders WHERE placed_at > ?"
    ).bind(minuteAgo).first();
    if (all && all.n >= MAX_PER_MINUTE)
      return json({ok: false, stored: false, why: "busy"}, 429);

    /* The same order reaches us twice on purpose: the page sends it as she
       taps, and the copy the browser kept is sent again as the page goes away.
       Both carry the same code, so the code is what tells them apart from two
       real orders — and it is asked about here, before the stock check, or her
       own first copy would be the thing that told her it was sold out. */
    /* The buy-2 offer, worked out here from the catalogue's own categories.
       Done before the items are written out, because the saving travels as
       one more line among them. */
    await howManyMade(env);
    repriceItems(o);
    applyOffer(o);
    /* Her coupon, after the multi-piece offer. A code that is no good (ended,
       used up, switched off since she applied it) never stops the order —
       the order goes in without it and the page is told why. */
    let coupon = null;
    if (o.coupon) {
      try { coupon = await applyCoupon(env, o, o.coupon, o.wanted); }
      catch (e) { coupon = {ok: false, code: o.coupon, why: "Coupons could not be checked just now."}; }
    }
    const items = JSON.stringify([...o.items, o.offerLine, o.couponLine].filter(Boolean));
    if (o.wanted && sameOrder(await rowFor(env, o.wanted), o, items))
      return json({ok: true, stored: true, ref: o.wanted});

    /* A page too old to carry a code still gets some protection, though only
       this: the same telephone, the same pieces, the same money, minutes apart. */
    if (!o.wanted) {
      const twin = await env.DB.prepare(
        `SELECT ref FROM orders WHERE phone = ? AND total = ? AND items = ? AND placed_at > ?
         ORDER BY placed_at DESC LIMIT 1`
      ).bind(o.phone, o.total, items, new Date(Date.now() - 5 * 60e3).toISOString()).first();
      if (twin) return json({ok: true, stored: true, ref: twin.ref});
    }

    /* The page only offers cash on delivery on pieces that allow it. This is
       the check that decides, because a page can be worked around and the
       courier's charge is real either way. */
    /* 20 Dec 2026: no cash on delivery from the site any more (the page no
       longer offers it). Staff can still record one by hand in the office. */
    if (o.pay === "cod")
      return json({ok: false, stored: false,
                   why: "Cash on delivery is not offered. Please pay online."}, 400);

    /* The page only offers the colours a piece actually has photographs of.
       Checked here for the same reason as cash on delivery above: a page can
       be worked around, and what gets written in the book must not be. */
    if (!(await colorsAllowed(env, o.items)))
      return json({ok: false, stored: false,
                   why: "That colour is not one of this piece's choices."}, 400);

    /* Two people can reach the last one in the same moment. The shop greys out
       what it knew about; this is the check that actually decides. */
    const gone = await soldOut(env, o.items);
    if (gone.length)
      return json({ok: false, stored: false, why: "sold out", gone}, 409);

    /* The code the page holds is tried first. That one write is the whole
       defence against a repeat: two copies of one order carry the same code,
       the code is the row's key, and a database refuses the second by itself —
       where a check in front of the write can be walked through by both copies
       at once, which is exactly what was happening.

       If the code is taken, it is either her own first copy — answer with it —
       or somebody else got there, and the book hands out the next free one. */
    let ref = "";
    if (o.wanted) {
      if (didWrite(await putOrder(env, o.wanted, o, items))) ref = o.wanted;
      else if (sameOrder(await rowFor(env, o.wanted), o, items))
        return json({ok: true, stored: true, ref: o.wanted});
    }
    for (let i = 0; i < 6 && !ref; i++) {
      const t = await nextRef(env);
      if (didWrite(await putOrder(env, t, o, items))) ref = t;
    }
    if (!ref) return json({ok: false, stored: false, why: "write failed"}, 200);

    const heard = await keepVoice(env, ref, o.voice);

    /* asked = the number her page put in the WhatsApp message. When somebody
       else's order took it a moment earlier, hers is in the book as `ref`. */
    return json({ok: true, stored: true, ref, voice: heard, coupon, asked: o.wanted || ""});
  } catch (err) {
    /* Database trouble is our problem, not the customer's. */
    return json({ok: false, stored: false, why: "write failed"}, 200);
  }
}

/* Everything the form can send, checked and rebuilt from scratch. */
function clean(b) {
  const s = (v, max) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);

  /* Her own voice, if she left one. */
  const voice = cleanVoice(b.voice);
  if (voice && voice.error) return {error: voice.error};

  /* The page still sends the code it guessed, so that an older cached copy of
     the shop keeps working, but nothing is done with it: the number an order
     ends up with is the one the book hands out. */

  const name = s(b.name, 80);
  if (name.length < 2) return {error: "name"};

  const phone = String(b.phone || "").replace(/\D/g, "").slice(-10);
  if (!/^[6-9]\d{9}$/.test(phone)) return {error: "phone"};

  const pay = ["online", "shop", "cod"].includes(b.pay) ? b.pay : null;
  if (!pay) return {error: "pay"};

  /* Optional — most pieces do not need one, and it can be settled in the chat. */
  const poth = s(b.poth, 4);
  if (poth && !POTH.includes(poth)) return {error: "poth"};

  const pickup  = pay === "shop";
  const pincode = pickup ? "" : String(b.pin || "").replace(/\D/g, "").slice(0, 6);
  const state   = STATES.includes(s(b.state, 60)) ? s(b.state, 60) : "";
  let address   = pickup ? "" : s(b.addr, 400);
  if (address && state && stateInAddress(address) !== state) address = (address + ", " + state).slice(0, 460);
  if (!pickup && !/^\d{6}$/.test(pincode)) return {error: "pincode"};
  if (!pickup && address.length < 12)      return {error: "address"};

  if (!Array.isArray(b.items) || !b.items.length || b.items.length > MAX_ITEMS)
    return {error: "items"};

  const items = [];
  for (const l of b.items) {
    /* 64, not 24. A code is the category folder's name in capitals plus a
       number, and "double-wati-rajwadi-handmade" alone is 28 characters — so
       at 24 every one of that category's pieces was stored as the same
       truncated string. The order then matched no piece at all: no photograph,
       no link, and worse, nothing held against that piece's stock and cash on
       delivery refused for it. Long enough that a category name would have to
       be absurd to reach it. */
    const code  = s(l && l.code, 64);
    const title = s(l && l.title, 120);
    const qty   = Math.floor(Number(l && l.qty));
    const price = Math.floor(Number(l && l.price));
    if (!code || !Number.isFinite(qty) || qty < 1 || qty > 50) return {error: "item qty"};
    if (!Number.isFinite(price) || price < 0 || price > 5000000) return {error: "item price"};
    const size = s(l && l.size, 4);
    if (size && !POTH.includes(size)) return {error: "item size"};
    const color = s(l && l.color, 40);
    const line = {code, title, qty, price};
    if (size) line.size = size;
    if (color) line.color = color;
    items.push(line);
  }

  /* Totals are recomputed here. Whatever the browser said is ignored. */
  const goods    = items.reduce((a, l) => a + l.price * l.qty, 0);
  const shipping = pickup ? 0 : (goods >= SHIP_FREE_OVER ? 0 : SHIP_FLAT) + (isAway(pay, pincode, address) ? OUT_STATE_FEE : 0);
  const cod_fee  = pay === "cod" ? COD_EXTRA : 0;

  /* The code the page was given while she filled the form. It is not trusted
     as the order's number — the book still decides that — but it is what makes
     a repeated send harmless, so it is carried through. */
  const wanted = REF_NEW.test(String(b.ref || "")) ? String(b.ref) : "";

  /* A coupon code she typed, if any. Only its shape is checked here — whether
     it is real and what it is worth is applyCoupon()'s business. */
  const coupon = couponCode(b.coupon);

  return {
    wanted, voice, coupon,
    placed_at: new Date().toISOString(), name, phone, pincode, address,
    pay, poth, items, goods, shipping, cod_fee, total: goods + shipping + cod_fee
  };
}

/* ===========================================================================
   How many are left
   ===========================================================================
   There is no second set of books. How many of a piece are spoken for is
   worked out from the orders themselves, every time, so it can never drift
   away from what the order book shows.
*/
async function takenNow(env) {
  const taken = {};                                   // {"NECKLACE-01": 2}
  if (!env.DB) return taken;

  const cutoff = new Date(Date.now() - HOLD_HOURS * 3600e3).toISOString();
  const marks = HOLDS_FOREVER.map(() => "?").join(",");

  /* A website order left on 'new' lets its piece go after a day — somebody
     opened the form and wandered off, and the piece should not be locked away
     for that. An order the shop booked itself is not abandoned: it was agreed
     with a customer, so it holds until it is confirmed, sent, or cancelled. */
  const held = `(status IN (${marks})
                 OR (status = 'new' AND (source != 'site' OR placed_at > ?)))`;
  const heldOld = `(status IN (${marks}) OR (status = 'new' AND placed_at > ?))`;

  /* Every order in the book, wherever it came from. A piece promised to
     somebody on WhatsApp is just as spoken for as one ordered on the site, and
     the shop only has the one. An order taken by hand with no piece code
     against it is written down as OFFLINE, which matches nothing on the shop
     and so takes nothing off it. */
  let results;
  try {
    ({results} = await env.DB.prepare(
      `SELECT items FROM orders WHERE ${held}`
    ).bind(...HOLDS_FOREVER, cutoff).all());
  } catch {
    /* An order book from before the source column: everything in it came from
       the website, so the plainer rule is the right one for it. */
    ({results} = await env.DB.prepare(
      `SELECT items FROM orders WHERE ${heldOld}`
    ).bind(...HOLDS_FOREVER, cutoff).all());
  }

  for (const row of results || []) {
    let items;
    try { items = JSON.parse(row.items) || []; } catch { continue; }
    for (const it of items) {
      if (!it || !it.code) continue;
      taken[it.code] = (taken[it.code] || 0) + (Number(it.qty) || 1);
    }
  }
  return taken;
}

/* How many the shop has of each piece. That lives with the piece, in the
   catalogue the site already publishes, so there is nothing extra to keep in
   step. Held briefly in memory because it only changes on a deploy. */
let MADE = null, MADE_AT = 0;
/* The catalogue's own "generated" stamp, handed to every real page so its
   script asks for exactly that catalogue (17 Dec 2026): Google's renderer keeps
   old copies of catalogue.json for days, so a piece added since showed as
   "That piece has gone" and was marked a soft 404. */
let CAT_GEN = "";

async function howManyMade(env) {
  if (MADE && Date.now() - MADE_AT < 300e3) return MADE;
  const out = {};
  const cod = {};
  const colors = {};
  const cats = {};
  const prices = {};
  const pieces = {};
  try {
    const res = await env.ASSETS.fetch(new Request("https://qala.local/photos/catalogue.json"));
    if (res.ok) {
      const cat = await res.json();
      CAT_GEN = String(cat.generated || "");
      for (const c of cat.categories || [])
        for (const p of c.products || []) {
          const n = p.sizes && p.sizes.qty;
          out[p.code] = Number.isFinite(n) ? n : 1;      // nothing said means one
          cats[p.code] = c.slug;                          // for the buy-2 offer
          prices[p.code] = {base: p.price, offer: p.offer || null};
          /* What a link preview needs — see realPage(). */
          pieces[p.code] = {n: p.n, title: p.title || "", price: p.price, offer: p.offer || null,
                            image: (p.images || [])[0] || "", cat: c.slug, qty: out[p.code],
                            about: (p.about && p.about.en) || "", mr: (p.about && p.about.mr) || "",
                            images: (p.images || []).slice(0, 6)};
          if (p.sizes && p.sizes.cod === true) cod[p.code] = true;
          /* Which colour names this piece actually offers — one photograph
             can be tagged as a colour, several usually are. A piece with
             none is not a colour choice at all, and nothing sent against it
             will ever match. */
          if (p.colors && typeof p.colors === "object") {
            const names = [...new Set(Object.values(p.colors))].filter(Boolean);
            if (names.length) colors[p.code] = names;
          }
        }
    }
  } catch { /* no catalogue is the same as knowing nothing */ }
  MADE = out; COD_OK = cod; COLOR_OK = colors; CAT_OF = cats; PRICE_OF = prices; PIECE_OF = pieces;
  MADE_AT = Date.now();
  return out;
}

/* Every piece by code, for realPage(). Filled beside the counts above. */
let PIECE_OF = {};

/* Which pieces the shop is willing to send cash on delivery. Filled in beside
   the counts above, from the same catalogue, and off for anything not named. */
let COD_OK = {};
async function codAllowed(env, items) {
  await howManyMade(env);
  return (items || []).every(l => COD_OK[l.code] === true);
}

/* The colour names each piece actually offers, same shape as COD_OK above.
   A line with no colour on it always passes — most pieces have none to pick
   from at all. One that names a colour must name one the piece really has;
   a page can be worked around, so this is the check that actually decides. */
let COLOR_OK = {};
async function colorsAllowed(env, items) {
  await howManyMade(env);
  return (items || []).every(l => !l.color || (COLOR_OK[l.code] || []).includes(l.color));
}

/* Which category each piece belongs to, filled in by howManyMade(). */
let CAT_OF = {};
/* Each piece's regular price and its offer, if any — also from howManyMade(). */
let PRICE_OF = {};

/* The price on each line is the shop's, not the browser's. A line may carry
   the regular price or the offer price — either is something the page really
   showed (an offer can end while she is filling in the form, so one that
   ended yesterday is still accepted) — and anything else is replaced by
   today's price. A line at the offer price is marked with
   the regular price it came off (`was`) and the percent (`off`), so the order
   book and the office can say so. Totals are then worked out again, the same
   way clean() first did. Pieces the catalogue does not know keep what was sent. */
function repriceItems(o) {
  for (const l of o.items) {
    const p = PRICE_OF[l.code];
    if (!p || !Number.isFinite(p.base)) continue;
    const live = offerLive(p.offer);
    const now  = live ? offPrice(p.base, p.offer.pct) : p.base;
    /* An offer that ended yesterday is still honoured for a page opened
       before midnight — the price she saw is the price she gets. */
    const yday  = new Date(Date.now() + 5.5 * 3600e3 - 864e5).toISOString().slice(0, 10);
    const grace = !!(p.offer && p.offer.pct > 0 && p.offer.pct <= 90 && (!p.offer.until || p.offer.until >= yday));
    const sale  = grace ? offPrice(p.base, p.offer.pct) : null;
    if (l.price !== p.base && l.price !== now && l.price !== sale) l.price = now;
    if (sale !== null && l.price === sale && sale < p.base) { l.was = p.base; l.off = p.offer.pct; }
    else { delete l.was; delete l.off; }
  }
  o.goods    = o.items.reduce((a, l) => a + l.price * l.qty, 0);
  o.shipping = o.pay === "shop" ? 0 : (o.goods >= SHIP_FREE_OVER ? 0 : SHIP_FLAT) + awayFee(o);
  o.total    = o.goods + o.shipping + o.cod_fee;
  return o;
}

/* How much the multi-piece offer takes off these pieces. Every piece counts,
   whatever its collection, and two of the same piece count as two:
   (pieces − 1) × ₹100 from two pieces up. offerFor() in index.html does
   exactly the same sum, so the total she saw on the page is the total in the
   book. */
function offerOff(items) {
  if (!OFFER.on) return {off: 0, n: 0};
  let n = 0, sum = 0;
  for (const l of items || []) {
    const c = CAT_OF[l.code];
    if (!c || OFFER.skip.includes(c)) continue;
    n += l.qty; sum += l.price * l.qty;
  }
  /* Never more than the pieces cost — not a real risk at ₹750 and up, but a
     total must not go below nothing whatever the catalogue holds. */
  return {off: Math.min(offerAmount(n), sum), n};
}

/* Apply it to a cleaned order: the saving comes off the goods, shipping goes
   to nothing, and the extra line is kept aside to be written with the items.
   Needs howManyMade() to have run, for CAT_OF. */
function applyOffer(o) {
  const {off, n} = offerOff(o.items);
  if (!off) return o;
  o.offerLine = {code: OFFER.code, title: `Buy ${n}, \u20b9${off} off + free shipping`,
                 qty: 1, price: -off};
  o.goods    = o.goods - off;
  o.shipping = awayFee(o);          // shipping is free with the offer; outside Maharashtra still adds ₹100
  o.total    = o.goods + o.shipping + o.cod_fee;
  return o;
}

/* ===========================================================================
   Coupon codes (29 Nov 2026)
   ===========================================================================
   The shop makes codes in the office (/office/coupons/): a percent off or
   rupees off, with an optional smallest order, a cap on a percent, a limit on
   how many orders can use it, and a last day. She types one on the order page.

   Like the buy-2 offer, a coupon travels as one extra line on the order with a
   negative price — code COUPON-<CODE> — so the lines still add up to `goods`
   and the order book's shape did not change. The line also carries the rule it
   was worked out by, so an order changed later keeps what she was promised.

   How many times a code has been used is counted from the orders themselves
   (cancelled and binned ones don't count) — there is no second tally to drift.

   couponFigure() is the same sum as in index.html, so the total she sees is
   the total in the book.

   The table makes itself the first time it is needed — nothing to paste into
   the D1 console. It is in schema.sql too. */
const COUPON_PREFIX = "COUPON-";
const isCouponLine = l => !!l && String(l.code || "").startsWith(COUPON_PREFIX);
/* Letters, digits and dashes, 3 to 20 long, kept in capitals. */
const couponCode = v => {
  const c = String(v == null ? "" : v).trim().toUpperCase().replace(/\s+/g, "");
  return /^[A-Z0-9][A-Z0-9-]{2,19}$/.test(c) ? c : "";
};

let COUPONS_READY = false;
async function couponTable(env) {
  if (COUPONS_READY) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS coupons (
    code       TEXT PRIMARY KEY,
    kind       TEXT NOT NULL,
    value      INTEGER NOT NULL,
    min_order  INTEGER NOT NULL DEFAULT 0,
    max_off    INTEGER NOT NULL DEFAULT 0,
    max_uses   INTEGER NOT NULL DEFAULT 0,
    until      TEXT NOT NULL DEFAULT '',
    with_offer INTEGER NOT NULL DEFAULT 1,
    active     INTEGER NOT NULL DEFAULT 1,
    note       TEXT NOT NULL DEFAULT '',
    made_at    TEXT NOT NULL,
    made_by    TEXT NOT NULL DEFAULT ''
  )`).run();
  COUPONS_READY = true;
}

/* How many orders have used a code. `but` leaves one order out: the same
   order sent twice must not find its own first copy and call the code used up. */
async function couponUses(env, code, but = "") {
  const r = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM orders WHERE items LIKE ? AND ref != ?
       AND status NOT IN ('cancelled', 'deleted')`
  ).bind(`%"code":"${COUPON_PREFIX}${code}"%`, but).first();
  return r ? Number(r.n) || 0 : 0;
}

async function findCoupon(env, code, but = "") {
  code = couponCode(code);
  if (!code || !env.DB) return null;
  await couponTable(env);
  const c = await env.DB.prepare("SELECT * FROM coupons WHERE code = ?").bind(code).first();
  if (!c) return null;
  c.used = await couponUses(env, code, but);
  return c;
}

/* Can this coupon be used today at all — before looking at what is in the bag. */
function couponOpen(c) {
  if (!c) return "That code isn't one of ours. Check the spelling?";
  if (!Number(c.active)) return "That code isn't running right now.";
  if (c.until && c.until < todayIST()) return "That code has ended.";
  if (Number(c.max_uses) && Number(c.used) >= Number(c.max_uses)) return "That code has been used up.";
  return "";
}

/* What it takes off. goods = the pieces at today's prices, before the
   multi-piece offer; multi = what that offer already takes off.
   A coupon that works with the offer comes off what is left after it. One that
   doesn't replaces the offer when it saves more (and then shipping goes back to
   the normal rule); when the offer saves more, the offer stays. */
function couponFigure(c, goods, multi) {
  const shut = couponOpen(c);
  if (shut) return {off: 0, why: shut};
  const min = Number(c.min_order) || 0;
  if (min && goods < min) return {off: 0, why: `That code is for orders of ${inr(min)} or more.`};
  const join = !!Number(c.with_offer);
  const base = join ? goods - multi : goods;
  let off = c.kind === "pct" ? Math.round(base * Number(c.value) / 100) : Number(c.value);
  if (c.kind === "pct" && Number(c.max_off)) off = Math.min(off, Number(c.max_off));
  off = Math.max(0, Math.min(off, base));
  if (!off) return {off: 0, why: "That code takes nothing off this order."};
  if (!join && multi && off <= multi)
    return {off: 0, why: "Your multi-piece offer already saves more — this code can't be added to it."};
  return {off, replaces: !join && multi > 0};
}
const couponSays = c => c.kind === "pct" ? `${Number(c.value)}% off` : `${inr(c.value)} off`;

/* Put a coupon on a cleaned order, after applyOffer(). */
async function applyCoupon(env, o, raw, but = "") {
  const code = couponCode(raw);
  if (!code) return {ok: false, code: String(raw || ""), why: "That isn't a coupon code."};
  const c = await findCoupon(env, code, but);
  const goods = o.items.reduce((a, l) => a + l.price * l.qty, 0);
  const multi = o.offerLine ? -o.offerLine.price : 0;
  const f = couponFigure(c, goods, multi);
  if (!f.off) return {ok: false, code, why: f.why};
  putCoupon(o, code, c, f, goods, multi);
  return {ok: true, code, off: f.off, replaced: !!f.replaces};
}
function putCoupon(o, code, c, f, goods, multi) {
  if (f.replaces) {
    o.offerLine = null;
    o.goods += multi;
    o.shipping = o.pay === "shop" ? 0 : (goods >= SHIP_FREE_OVER ? 0 : SHIP_FLAT) + awayFee(o);
  }
  o.couponLine = {code: COUPON_PREFIX + code, title: `Coupon ${code} · ${couponSays(c)}`, qty: 1, price: -f.off,
    rule: {kind: c.kind, value: Number(c.value), min_order: Number(c.min_order) || 0,
           max_off: Number(c.max_off) || 0, with_offer: Number(c.with_offer) ? 1 : 0}};
  o.goods -= f.off;
  o.total = o.goods + o.shipping + o.cod_fee;
}
/* The office changed the pieces: the same coupon again, by its own rule. */
function reapplyCoupon(o, line) {
  const code = String(line.code).slice(COUPON_PREFIX.length);
  const r = line.rule || {kind: "rs", value: -Number(line.price) || 0, with_offer: 1};
  const c = Object.assign({active: 1, until: "", max_uses: 0, used: 0}, r);
  const goods = o.items.reduce((a, l) => a + l.price * l.qty, 0);
  const multi = o.offerLine ? -o.offerLine.price : 0;
  const f = couponFigure(c, goods, multi);
  if (f.off) putCoupon(o, code, c, f, goods, multi);
}

/* GET /api/coupon?code=DIWALI10 — the order page asks before she places it.
   Gives back the rule; the page works out the rupees with the same sum. */
async function couponCheck(request, env, url) {
  const code = couponCode(url.searchParams.get("code"));
  if (!code) return json({ok: false, why: "Coupon codes are letters and numbers, like DIWALI10."});
  try {
    const c = await findCoupon(env, code);
    const shut = couponOpen(c);
    if (shut) return json({ok: false, code, why: shut});
    return json({ok: true, coupon: {code: c.code, kind: c.kind, value: Number(c.value),
      min_order: Number(c.min_order) || 0, max_off: Number(c.max_off) || 0,
      with_offer: Number(c.with_offer) ? 1 : 0, until: c.until || "",
      active: 1, max_uses: 0, used: 0}});
  } catch (e) {
    return json({ok: false, code, why: "Coupons could not be checked just now. Try again in a minute."});
  }
}

/* The office's coupon book: GET lists every code with how often it has been
   used; POST {do: "save" | "on" | "off" | "delete", ...} changes one. */
async function couponBook(request, env) {
  const who = await whoGoes(request, env);
  if (!who.ok) return json({ok: false, login: true, why: who.why}, 401);
  if (!env.DB)  return json({ok: false, why: "The DB binding is not attached to this project yet."}, 503);
  await couponTable(env);

  if (request.method === "GET") {
    const {results} = await env.DB.prepare("SELECT * FROM coupons ORDER BY made_at DESC").all();
    const list = results || [];
    for (const c of list) c.used = await couponUses(env, c.code);
    return json({ok: true, coupons: list, today: todayIST()});
  }
  if (request.method !== "POST") return json({ok: false, why: "method"}, 405);

  let b;
  try { b = await request.json(); } catch { return json({ok: false, why: "bad body"}, 400); }
  const code = couponCode(b.code);
  if (!code) return json({ok: false, why: "A code is 3 to 20 letters, numbers or dashes — like DIWALI10."}, 400);

  if (b.do === "delete") {
    await env.DB.prepare("DELETE FROM coupons WHERE code = ?").bind(code).run();
    return json({ok: true});
  }
  if (b.do === "on" || b.do === "off") {
    await env.DB.prepare("UPDATE coupons SET active = ? WHERE code = ?").bind(b.do === "on" ? 1 : 0, code).run();
    return json({ok: true});
  }
  if (b.do !== "save") return json({ok: false, why: "Nothing to do."}, 400);

  const kind = b.kind === "pct" ? "pct" : b.kind === "rs" ? "rs" : "";
  if (!kind) return json({ok: false, why: "Choose percent off or rupees off."}, 400);
  const whole = v => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n > 0 ? n : 0; };
  const value = whole(b.value);
  if (!value) return json({ok: false, why: "How much should it take off?"}, 400);
  if (kind === "pct" && value > 90) return json({ok: false, why: "A percent coupon can take off at most 90%."}, 400);
  if (kind === "rs" && value > 100000) return json({ok: false, why: "That is more than any order."}, 400);
  const until = /^\d{4}-\d{2}-\d{2}$/.test(String(b.until || "")) ? String(b.until) : "";
  const note = String(b.note || "").replace(/\s+/g, " ").trim().slice(0, 140);
  await env.DB.prepare(
    `INSERT INTO coupons (code, kind, value, min_order, max_off, max_uses, until, with_offer, active, note, made_at, made_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(code) DO UPDATE SET kind = excluded.kind, value = excluded.value,
       min_order = excluded.min_order, max_off = excluded.max_off, max_uses = excluded.max_uses,
       until = excluded.until, with_offer = excluded.with_offer, active = excluded.active, note = excluded.note`
  ).bind(code, kind, value, whole(b.min_order), kind === "pct" ? whole(b.max_off) : 0, whole(b.max_uses),
         until, b.with_offer === false || b.with_offer === 0 ? 0 : 1, b.active === false || b.active === 0 ? 0 : 1,
         note, new Date().toISOString(), String(who.who || "")).run();
  return json({ok: true, code});
}

/* What the next order code will most likely be. The checkout page asks for
   this while she is still filling the form, so the code is already in hand
   when she taps — the WhatsApp message has to be written there and then.
   It is a look, not a claim: the number an order really gets is settled when
   it is written down. */
async function peekRef(env) {
  try {
    return json({ok: true, ref: await nextRef(env)}, 200, {"cache-control": "no-store"});
  } catch {
    return json({ok: false}, 200, {"cache-control": "no-store"});
  }
}

async function stockNow(request, env) {
  const [made, taken] = await Promise.all([howManyMade(env), takenNow(env)]);
  const left = {};
  for (const code of Object.keys(made)) left[code] = Math.max(0, made[code] - (taken[code] || 0));
  return json({ok: true, left, holdHours: HOLD_HOURS}, 200,
    /* Half a minute: quick enough that a sold-out piece greys out promptly,
       long enough that a busy evening does not hammer the database. */
    {"cache-control": "public, max-age=30"});
}

/* ===========================================================================
   How many people are on the shop right now
   ===========================================================================
   Each open tab makes up a random id for itself and says hello every so often.
   We keep the id and the time, count how many said hello recently, and give
   that number back. That is the whole thing.

   What is deliberately NOT here: no address, no name, no cookie, nothing that
   identifies anybody and nothing that outlives the visit. The id is made by
   the browser, thrown away when the tab closes, and the row is swept up ten
   minutes later. It cannot be joined to an order or to anything else.

   The number is the real one. If two people are on the shop it says two.
*/
async function whoIsHere(request, env) {
  if (!env.DB) return json({ok: true, here: 0}, 200, {"cache-control": "no-store"});

  let id = "";
  try { id = String((await request.json()).id || ""); } catch (e) { /* no id, no count */ }
  if (!/^[a-z0-9]{8,40}$/i.test(id)) return json({ok: false, here: 0}, 400);

  const now = new Date();
  const since = new Date(now.getTime() - HERE_MINUTES * 60e3).toISOString();

  try {
    await env.DB.prepare("INSERT OR REPLACE INTO here (id, at) VALUES (?, ?)")
      .bind(id, now.toISOString()).run();

    /* Sweeping on every hello would double the writes for nothing, so it
       happens now and then instead. Nobody is waiting on it. */
    if (Math.random() < 0.05) {
      const old = new Date(now.getTime() - HERE_SWEEP_AFTER * 60e3).toISOString();
      await env.DB.prepare("DELETE FROM here WHERE at < ?").bind(old).run();
    }

    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM here WHERE at > ?")
      .bind(since).first();
    return json({ok: true, here: (row && row.n) || 1}, 200, {"cache-control": "no-store"});
  } catch (err) {
    /* No table yet, or the database is having a moment. The shop simply does
       not show the badge, and nothing else notices. */
    return json({ok: false, here: 0}, 200, {"cache-control": "no-store"});
  }
}

/* ---------------------------------------------------------------------------
   A tally of the how-to film, of visits to the shop, and of how far a visit
   gets before it stops.

   The shop wants a few plain answers: is anybody watching the film, how many
   people came by each day, how many of them got as far as the order page,
   how many left after only the one page, and how many reached the order page
   and then actually turned away from it? So eight moments are counted — the
   film was there, she turned the sound on and played it, she got past
   halfway, she watched it out, she opened the shop at all, she reached the
   order page, she went on to a second page instead of leaving after the
   first, she opened a category or a piece, and she moved on from the order
   page itself without placing an order — and nothing else. Nine numbers a
   day.

   What is NOT counted is as deliberate as what is. No visitor is identified
   and nothing is stored per person — every row here is a day and a count,
   never a person and a trail. `order_page`, `browsed`, `shop_open` and
   `order_left` are the moments that come closest to "which page", and even
   they say only whether that moment happened for somebody that day, not
   who, not when within the day, and not what she looked at before or after.
   None of the nine can be joined to an order, to each other, or to anything
   else — an address, a name, a page she looked at beyond these yes/no
   moments, nothing that could ever be turned back into "who".

   `shop_open` is narrower than `browsed` on purpose. `browsed` fires on the
   first move to ANY second page — Our Story and Contact count exactly the
   same as the shop. He asked (26 Sep) whether the shop could tell "did she
   actually click a category" apart from "did she move past page one at
   all" — `browsed` alone can't answer that, since someone who only ever
   reads Our Story still trips it. `shop_open` fires only on `#/shop` (Shop
   All or a filtered category) or `#/piece/<code>` (a single product) — see
   `render()` in index.html. Reading `browsed` and `shop_open` together
   answers it: `browsed` minus `shop_open`, same day, is roughly "moved on
   but never actually looked at a piece."

   The browser counts each moment once a day for itself (see `seen()` in
   index.html, which remembers in localStorage) and then stops asking, so a
   person who opens the shop four times in a day is one visit, which is the
   honest number and also the cheap one: a handful of rows a day, not a row a
   tap. A person with storage turned off, or who clears it and comes back the
   same day, is counted again — this is a rough daily count for the shop's
   own sense of things, not an audited analytics figure.

   `order_left` is a direct signal, not an estimate: the shop page fires it
   the moment she moves on from the order route to anything other than the
   "order placed" screen (see `render()` in index.html) — she was on the
   order page and then, within that same visit, was not. It can only see
   movement inside the page, though, so it cannot tell when she closes the
   tab or the browser instead of clicking elsewhere; that looks the same as
   staying put. "Reached the order page but did not buy" is a second, wider
   estimate that catches a closed tab too, but is same-day arithmetic rather
   than a real moment: it is `order_page` for that day minus how many orders
   were actually placed that day (from the `orders` table, which already
   exists), not a list of who they were. A single person who reaches the
   order page twice without ordering is still only counted once by
   `order_page` or `order_left` (same day, same browser), same as every other
   tally here.

   A name not on this list is refused outright. The endpoint is open to the
   world, so the world may only add to nine counters and may not invent a
   tenth. */
/* wa_tap / wa_piece / wa_order (24 Nov 2026): she tapped a WhatsApp number
   anywhere on the shop / on a piece page / the "Order on WhatsApp instead"
   button on the order page — so a visitor who went off to order in the chat
   no longer looks like somebody who simply left. Same once-per-browser-per-day
   rule as everything else here. */
const TALLIES = ["howto_shown", "howto_open", "howto_half", "howto_finished",
                  "visit", "order_page", "browsed", "order_left", "shop_open",
                  "wa_tap", "wa_piece", "wa_order",
                  /* 2 Jan 2027: where she landed, and whether she went on from
                     there — see LANDED in index.html. */
                  "land_home", "land_shop", "land_piece", "land_other",
                  "moved_home", "moved_shop", "moved_piece", "moved_other"];

/* The day in India, not in UTC (29 Nov 2026) — so a visit at 1 a.m. counts
   on the same day the order book shows. Days before this were UTC days. */
const dayStamp = (d = new Date()) => new Date(d.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);

/* ===========================================================================
   Meta Conversions API (4 Nov 2026)
   ===========================================================================
   The browser sends each moment to Meta's pixel and, after Accept all, a copy
   here (relayMeta in index.html) with the same event id, so Meta counts it
   once. This passes the copy on from Cloudflare, which iPhones and ad
   blockers cannot drop.

   Switched off until the token is set:
       npx wrangler secret put META_CAPI_TOKEN
   (Events Manager → the dataset → Settings → Conversions API → Generate
   access token). Optional META_TEST_CODE sends to the Test Events tab.

   What goes: the event, its id, the page address, the visitor's IP and
   browser (Meta needs these to match), Meta's own _fbp/_fbc cookies, and for
   shop events the piece codes and rupees. No name, phone or address. A
   Purchase is only passed on for an order that is really in the book, at the
   book's own total — so nobody can post made-up sales into the ads account. */
const META_PIXEL   = "1429281848565434";
const META_GRAPH   = "https://graph.facebook.com/v26.0";
const META_NAMES = {page_view: "PageView", view_item: "ViewContent", add_to_cart: "AddToCart",
  begin_checkout: "InitiateCheckout", purchase: "Purchase", contact: "Contact",
  find_location: "FindLocation", generate_lead: "Lead"};

async function metaEvent(request, env) {
  const none = new Response(null, {status: 204});
  if (!env.META_CAPI_TOKEN) return none;
  let b;
  try {
    const raw = await request.text();
    if (raw.length > 4000) return none;
    b = JSON.parse(raw);
  } catch { return none; }

  const name = META_NAMES[b && b.name];
  const id = String((b && b.id) || "");
  if (!name || !/^[A-Za-z0-9_-]{4,64}$/.test(id)) return none;
  let page;
  try { page = new URL(String(b.url || "")); } catch { return none; }
  if (page.hostname !== "theqalashree.com" && page.hostname !== "www.theqalashree.com") return none;

  const cookie = v => /^fb\.\d\.\d{10,16}\.[A-Za-z0-9_.-]{1,200}$/.test(String(v || "")) ? String(v) : undefined;
  const user = {
    client_ip_address: request.headers.get("cf-connecting-ip") || undefined,
    client_user_agent: (request.headers.get("user-agent") || "").slice(0, 400) || undefined,
    fbp: cookie(b.fbp), fbc: cookie(b.fbc)
  };
  const ids = Array.isArray(b.ids) ? b.ids.map(x => String(x).slice(0, 80)).filter(x => /^[A-Z0-9-]+$/.test(x)).slice(0, 20) : [];
  let custom = {};
  if (["ViewContent", "AddToCart", "InitiateCheckout"].includes(name)) {
    const value = Math.max(0, Math.min(1000000, Number(b.value) || 0));
    custom = {currency: "INR", value, content_type: "product", content_ids: ids};
    if (name === "InitiateCheckout") custom.num_items = Math.max(0, Math.min(99, Number(b.num) || 0));
  }
  if (name === "Contact" && /^(whatsapp|phone)$/.test(String(b.method || ""))) custom = {method: b.method};
  if (name === "Purchase") {
    if (!env.DB) return none;
    try {
      const o = await env.DB.prepare(
        "SELECT total, placed_at FROM orders WHERE ref = ? AND status != 'deleted'").bind(id).first();
      if (!o || Date.now() - Date.parse(o.placed_at) > 2 * 864e5) return none;
      custom = {currency: "INR", value: Number(o.total) || 0, content_type: "product", content_ids: ids,
                num_items: Math.max(0, Math.min(99, Number(b.num) || 0))};
    } catch { return none; }
  }

  const payload = {data: [{event_name: name, event_time: Math.floor(Date.now() / 1000), event_id: id,
    event_source_url: page.href, action_source: "website", user_data: user, custom_data: custom}]};
  if (env.META_TEST_CODE) payload.test_event_code = String(env.META_TEST_CODE);
  try {
    await fetch(`${META_GRAPH}/${META_PIXEL}/events?access_token=${encodeURIComponent(env.META_CAPI_TOKEN)}`,
      {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(payload)});
  } catch { /* Meta being slow is no reason to bother the shopper */ }
  return none;
}

async function countSeen(request, env) {
  if (!env.DB) return json({ok: true});

  let what = "";
  try { what = String((await request.json()).what || ""); } catch (e) {}
  if (!TALLIES.includes(what)) return json({ok: false, why: "Not counted."}, 400);

  try {
    await env.DB.prepare(
      `INSERT INTO tally (day, what, n) VALUES (?, ?, 1)
       ON CONFLICT(day, what) DO UPDATE SET n = n + 1`)
      .bind(dayStamp(), what).run();
  } catch (err) {
    /* No table yet. Counting is not worth a broken page. */
  }
  return json({ok: true}, 200, {"cache-control": "no-store"});
}

/* The numbers, for the order book. Days newest first, and the shop adds them
   up however it likes at the other end.

   Orders placed each day ride along in the same response — `placed_at` is
   already on every order, so this is one more GROUP BY, not a new table —
   which is what lets the order-page count turn into "reached it but did not
   buy" without a second round trip or a second endpoint. Every status counts
   here, cancelled and deleted included: this answers whether she got as far
   as placing one that day, not whether the shop kept it. */
async function tallyOut(request, env) {
  const who = await whoGoes(request, env);
  if (!who.ok) return json({ok: false, why: "Sign in first."}, 401);
  if (!env.DB)  return json({ok: true, rows: [], orders: []});

  let rows = [];
  try {
    const res = await env.DB.prepare(
      "SELECT day, what, n FROM tally ORDER BY day DESC").all();
    rows = (res && res.results) || [];
  } catch (err) { /* no tally table yet: the visits page just shows nothing */ }

  let orders = [];
  try {
    /* Split by where the order came from (29 Nov 2026): "site" is the
       website's own order form, anything else was added by hand in the office
       (whatsapp, instagram, phone, shop). Binned orders are left out. */
    const res = await env.DB.prepare(
      `SELECT substr(datetime(placed_at, '+330 minutes'), 1, 10) AS day, COALESCE(NULLIF(source, ''), 'site') AS src,
              COUNT(*) AS n
         FROM orders WHERE status != 'deleted' GROUP BY day, src`).all();
    orders = (res && res.results) || [];
  } catch (err) { /* no orders table: shouldn't happen, but the tallies alone still work */ }

  /* Orders that were tried on the website but refused — see noteMiss(). */
  let misses = [];
  try {
    const res = await env.DB.prepare(
      "SELECT at, ref, name, phone, why, items, pay FROM order_misses ORDER BY at DESC LIMIT 60").all();
    misses = (res && res.results) || [];
  } catch (err) { /* nothing refused yet, so no table yet */ }

  return json({ok: true, rows, orders, misses}, 200, {"cache-control": "no-store"});
}

/* ---------------------------------------------------------------------------
   Does the courier reach this address?

   Not this pincode — this address. A pincode is answered with one or more
   centres, and each centre lists the lanes it covers. 412308 holds both
   SASWAD ROAD, which they deliver to, and VADKI GAON, which they do not. So
   the pincode gets us the list and the address decides the answer.

   The endpoint is on their own api-customer subdomain with "public" in the
   path, which is somebody deliberately marking it callable without a key. It
   is still not a published API with a contract behind it, so this is written
   to expect it to change one day:

     1. Every pincode is asked about once, ever, and the whole answer is kept
        in our own book. Matching an address against it afterwards costs
        nothing and never touches the network.
     2. Not knowing is a real answer and a safe one. A timeout, a refusal, a
        shape we do not recognise — all come back as "we do not know", and
        nothing is shown. A customer in Dighi must never read that we cannot
        deliver to her because somebody else's server was down.
     3. It never blocks an order. It is a note for whoever books the parcel.

   Fill in COURIER_API and it switches on. Leave it empty and every part of
   this is inert. */
const COURIER_API  = "https://api-customer.shreeanjani.co.in/public/centers-by-pincode/<PIN>";
const COURIER_NAME = "Shree Anjani";
const COURIER_WAIT = 5000;                 // ms — checkout never waits longer
/* Sent so that if anybody there ever reads their logs they see a named local
   shop with a telephone number, not an anonymous scraper. Being identifiable
   is what turns a silent cut-off into a phone call. */
const COURIER_UA   = "The Qala (theqalashree.com) pincode check - 9011240352";

/* What deliveryType means.

   READ FROM THEIR DATA, not from anything they publish, so it lives on one
   line and can be corrected in one place once the courier confirms it:

     deliveryType 1   DIGHI, DHANORI, NERUL, HANDEWADI, SASWAD ROAD —
                      ordinary lanes they plainly deliver to
     deliveryType 9   VADKI GAON, URULI DEVACHI GAON, CENTRAL MALL SEAWOOD —
                      outlying villages and a shopping centre

   zoneType is deliberately NOT used. DHANORI is zoneType 2 and is a Pune
   suburb they certainly serve, so zoneType is not the signal. It is stored
   anyway, in case that turns out to be wrong. */
/* Updated 31 Oct 2026: Jalna (431203) marks its plain city lanes — JALNA
   CITY, OLD JALNA, KADRABAD — with 2 and 3, and only its outlying villages
   with 9. So 9 is the one that means "not delivered"; everything else,
   including a lane left blank, counts as delivered. */
const DELIVERS = t => String(t) !== "9";

const isPin = p => /^[1-9]\d{5}$/.test(p);

/* Their shape, reduced to what the shop uses. Anything unexpected throws, and
   the caller turns that into "we do not know". */
function readCourier(body) {
  if (!body || body.success !== true || !Array.isArray(body.data)) throw new Error("shape");
  const live = body.data.filter(d => d && d.isActive === true && d.isDeleted !== true);
  return {
    covered: live.length > 0,
    noneZone: live.length > 0 && live.every(d => d.isNoneZone === true),
    centres: live.slice(0, 8).map(c => ({
      name: String(c.centerName || "").slice(0, 80),
      city: String((c.address && c.address.city) || "").slice(0, 60),
      areas: (Array.isArray(c.areas) ? c.areas : []).slice(0, 60).map(a => ({
        name: String((a && a.areaName) || "").trim().slice(0, 120),
        d: String((a && a.deliveryType) != null ? a.deliveryType : ""),
        z: String((a && a.zoneType) != null ? a.zoneType : "")
      })).filter(a => a.name)
    }))
  };
}

/* ---------------------------------------------------------------------------
   Matching an address to one of those lanes.

   On whole words only, never fragments, and the longest match wins — an
   address at "Central Mall Seawood" must be read as that rather than as the
   plain "SEAWOOD" nearby, because only one of the two is a lane they skip.
   --------------------------------------------------------------------- */
const flatAddr = s => String(s || "").toUpperCase()
  .replace(/[^A-Z0-9\s]/g, " ").replace(/\s+/g, " ").trim();

/* An area named only one of these would match every address ever written. */
const TOO_COMMON = new Set(["ROAD","GAON","NAGAR","MARG","MARGA","EAST","WEST",
  "NORTH","SOUTH","CITY","MAIN","NEW","OLD","MALL","SECTOR","PARK","MARKET",
  "PUNE","MUMBAI","NAVI","THANE","AREA","VILLAGE","CHOWK","GALLI","PETH"]);

/* One area name can hold two lanes — "VISHRANTWADI , KALAS" — and either
   matching is a match. */
/* Lanes are separated by commas, and sometimes by "AND", "&" or "/" —
   Jalna lists "OLD JALNA AND OLD MIDC" as one entry (31 Oct 2026). */
const phrasesOf = name => String(name || "").split(/,|&|\/|\s+AND\s+/i)
  .map(flatAddr).filter(p => p.length >= 4)
  .filter(p => !(p.split(" ").length === 1 && TOO_COMMON.has(p)));

/* Spaces are not trusted (2 Dec 2026). The courier writes KESHAVNAGAR and she
   writes "keshav nagar" — or PINGLEVASTI against "pingle vasti", or the other
   way round. So a lane also matches when the same letters appear as whole
   words in the address with the spaces between them taken out. Still whole
   words only, and only for names of six letters or more. */
const squashSp = s => s.replace(/ /g, "");
function laneIn(addr, p){
  if ((" " + addr + " ").includes(" " + p + " ")) return true;
  const want = squashSp(p);
  if (want.length < 6) return false;
  const w = addr.split(" ");
  for (let i = 0; i < w.length; i++){
    let s = "";
    for (let j = i; j < w.length && s.length < want.length; j++){
      s += w[j];
      if (s === want) return true;
    }
  }
  return false;
}
/* Town names (2 Dec 2026).
   A lane written "ISLAMPUR CITY" means the whole town, but nobody writes
   "city" in an address — so "X CITY" also matches the town name X on its own,
   as long as it is not just the taluka, district or post office ("Tal.
   Shahapur", "Post Vasind"), which says where the office is, not where she
   lives. Specific lanes still win: the town counts only as long as its own
   name, so "Hanuman Nagar, Islampur" is read as Hanuman Nagar.
   And towns that were renamed are read under the name the courier still uses. */
const TOWN_RENAMED = [[/\b(ISHWARPUR|ISWARPUR|ISHVARPUR)\b/g, "ISLAMPUR"]];
const NOT_WHERE_SHE_LIVES = new Set(["TA","TAL","TALUKA","TQ","TEL","TEHSIL","DIST","DISTRICT","JILHA","JILLA","ZILLA","PO","POST","VIA"]);
function townIn(addr, p){
  if (!/ CITY$/.test(p)) return "";
  const base = p.slice(0, -5).trim();
  if (base.length < 5 || TOO_COMMON.has(base)) return "";
  if (base.includes(" ")) return laneIn(addr, base) ? base : "";
  const w = addr.split(" ");
  for (let i = 0; i < w.length; i++)
    if (w[i] === base && !NOT_WHERE_SHE_LIVES.has(w[i - 1] || "")) return base;
  return "";
}
function matchArea(address, centres) {
  let addr = flatAddr(address);
  for (const [was, now] of TOWN_RENAMED) addr = addr.replace(was, now);
  if (!addr) return null;
  let best = null;
  for (const c of centres || [])
    for (const a of c.areas || [])
      for (const p of phrasesOf(a.name)) {
        /* A lane she named always beats the bare town name. */
        const lane = laneIn(addr, p), on = lane ? p : townIn(addr, p);
        const score = on ? on.length + (lane ? 1000 : 0) : 0;
        if (on && (!best || score > best.score))
          best = {on, score, area: a.name, d: a.d, z: a.z, centre: c.name};
      }
  return best;
}

/* The one-line verdict the order book shows. */
function courierSays(address, kept) {
  if (!kept || !kept.covered) return {verdict: "no", why: "no centre for this pincode"};
  if (kept.noneZone) return {verdict: "no", why: "marked a none-zone"};
  const m = matchArea(address, kept.centres);
  /* Nothing in the address matches a lane they named. The shop's rule is to
     treat that as no service.

     Worth knowing what it rests on: their lane lists are shorthand for a
     delivery boy who knows the area, not an index of every street. 400706 is
     three entries for a large part of Navi Mumbai. So a no-match often means
     she wrote her lane differently, not that they will not go. It is reported
     with nomatch set so the card can say which kind of no it is, and so this
     rule can be softened later without hunting for where it lives. */
  if (!m) {
    /* 11 Dec 2026: most "No"s were this kind — 411044 lists just "NIGDI" for
       the whole pincode, so an Akurdi or Pradhikaran address never matched,
       though their Nigdi centre sits in Akurdi. When the pincode has a centre
       and none of its lanes is marked no-delivery, say "likely" instead of a
       flat no. It stays a "no" for anything that books automatically. */
    const all = (kept.centres || []).flatMap(c => c.areas || []);
    const likely = all.length > 0 && all.every(a => DELIVERS(a.d));
    return {verdict: "no", nomatch: true, likely,
            why: likely ? "they cover this pincode and mark no lane no-delivery; her lane is not on their short list"
                        : "none of the lanes they list appear in this address",
            centre: (kept.centres[0] || {}).name || "",
            lanes: all.slice(0, 8).map(a => a.name).join(", ")};
  }
  return DELIVERS(m.d)
    ? {verdict: "yes", why: "", area: m.area, centre: m.centre, on: m.on}
    : {verdict: "no", why: "that lane is marked no-delivery", area: m.area, centre: m.centre, on: m.on};
}

const keptOut = row => {
  let kept;
  try { kept = JSON.parse(row.body || "{}"); } catch { kept = {}; }
  return kept;
};

async function pinCheck(request, env, path) {
  const pin = path.slice("/api/pincode/".length).replace(/[^0-9]/g, "");
  const dunno = why => json({ok: true, known: false, pin, why: why || ""},
                            200, {"cache-control": "no-store"});
  if (!isPin(pin)) return json({ok: false, why: "That is not a pincode."}, 400);
  if (!env.DB || !COURIER_API) return dunno("not switched on");

  /* Asked before? Then we never ask again. */
  let row;
  try {
    row = await env.DB.prepare("SELECT * FROM pincodes WHERE pin = ?").bind(pin).first();
  } catch (e) { return dunno("no table yet"); }
  if (row) return json({ok: true, known: true, pin, courier: COURIER_NAME, ...keptOut(row)},
                       200, {"cache-control": "no-store"});

  let kept;
  try {
    const stop = new AbortController();
    const bell = setTimeout(() => stop.abort(), COURIER_WAIT);
    const res = await fetch(COURIER_API.replace("<PIN>", pin),
      {headers: {accept: "application/json", "user-agent": COURIER_UA}, signal: stop.signal});
    clearTimeout(bell);
    if (!res.ok) return dunno("courier said " + res.status);
    kept = readCourier(await res.json());
  } catch (e) { return dunno("could not reach the courier"); }

  try {
    await env.DB.prepare(
      `INSERT INTO pincodes (pin, covered, body, checked_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(pin) DO UPDATE SET covered = excluded.covered,
         body = excluded.body, checked_at = excluded.checked_at`)
      .bind(pin, kept.covered ? 1 : 0, JSON.stringify(kept), new Date().toISOString()).run();
  } catch (e) { /* the answer is still good even if we could not keep it */ }

  return json({ok: true, known: true, pin, courier: COURIER_NAME, ...kept},
              200, {"cache-control": "no-store"});
}

/* ---------------------------------------------------------------------------
   Where the parcels have got to.

   The courier gives every parcel a number — the AWB on the sticker — and will
   say where it is. The shop writes the numbers down as it dispatches, and this
   asks after the ones that have not arrived yet.

   Deliberately kept apart from the order book: parcels go out for things that
   were never orders on this website, and an order can be split across two
   parcels. Tying the two together would make both worse.

   The rule that keeps this cheap and polite: a parcel that has been delivered
   is never asked about again. Its last answer is its answer for good.

   Fill in ANJANI_TRACK and it switches on; empty, none of it does anything. */
const ANJANI_TRACK = "https://api-customer.shreeanjani.co.in/public/awb/<AWB>";

/* What "it has arrived" looks like in their words. Seen so far: IN TRANSIT and
   OUT. The delivered wording is still unconfirmed, so this matches DELIVERED
   and DELIVERY DONE but deliberately NOT "OUT FOR DELIVERY" — a parcel that is
   merely on the van has not arrived, and marking it arrived would freeze it
   there for ever, because an arrived parcel is never asked about again.
   Erring this way costs only a few extra questions. UNDELIVERED and NOT
   DELIVERED are ruled out first, because those are precisely the parcels
   the shop most needs to keep asking about. */
/* A parcel coming back to us. RTO is the courier's word for it — return to
   origin — and it can appear on its own or inside a longer phrase. */
const isReturn = t => /\brto\b|return/i.test(String(t || ""));

const isDelivered = t => {
  const said = String(t || "");
  /* "RTO DELIVERED" means delivered back to US, not to the customer. Reading
     it as arrived would paint a failed delivery green and stop us asking —
     the worst possible pair of mistakes on the same parcel. */
  if (isReturn(said)) return false;
  if (/\b(un|non|not)[-\s]?deliver/i.test(said)) return false;   /* UNDELIVERED is not arrived */
  return /delivered|delivery\s*done/i.test(said);
};

/* India Post (Speed Post, registered parcel): two letters, nine digits, IN —
   EY674794658IN. Shree Anjani numbers are digits only. India Post has no
   tracking API we can call (Oct 2026: only an IP-whitelisted bulk-customer
   feed, no per-parcel lookup), so for these we do not ask anybody: the parcel
   carries a link to a public tracking page instead, on the office list and on
   her own page, and the shop marks it delivered by hand. */
const isIndiaPost = a => /^[A-Z]{2}[0-9]{9}IN$/.test(a);
const isAwb = a => /^[0-9]{6,20}$/.test(a) || isIndiaPost(a);
/* A number as typed or pasted, made into the one form it is kept in. */
const normAwb = x => {
  const t = String(x == null ? "" : x).toUpperCase().replace(/[\s-]+/g, "");
  return /^[A-Z]{2}[0-9]{9}IN$/.test(t) ? t : t.replace(/\D/g, "");
};
/* Where a person can follow the parcel themselves. */
const trackLink = a => isIndiaPost(a)
  ? "https://track91.com/india-post/track?n=" + encodeURIComponent(a)
  : "https://shreeanjani.co.in/tracking?awb=" + encodeURIComponent(a);
const carrierOf = a => isIndiaPost(a) ? "India Post" : "Shree Anjani";

/* What she pasted, turned into parcels.

   A parcel is a number then a name, and a comma or a new line ends it:

       1736804425 Pallavi Jamadade, 1736804426 Ravita Sutar,

   works, and so does one to a line, and so does a mixture. A comma at the
   end changes nothing. Inside one parcel the number, the name and (if
   given) her mobile number are simply separated by spaces, so a name may
   be as long as it likes — everything between the AWB and a trailing
   ten-digit mobile number is read as the name:

       1736804425 Pallavi Jamadade 9876543210, 1736804426 Ravita Sutar,

   The phone is optional. Written down, it lets add() below tie the parcel
   to her order on its own — see there — without anybody having to type the
   order number in by hand. Left off, the parcel is written down exactly as
   before and waits to be tied by hand.

   Anything that is not a number followed by a name is handed back rather
   than quietly dropped: a parcel silently missing from the list is worse
   than being told about a typo. */
function readPaste(text) {
  const rows = [], bad = [];
  const pieces = String(text || "").split(/[,;\r\n]+/).map(p => p.trim()).filter(Boolean);

  /* "1736804425, Pallavi Jamadade" puts the comma between the number and the
     name instead of at the end of the parcel. Rather than refuse it, a piece
     that is nothing but a number takes the piece after it as its name — but
     only if that piece has no number of its own, so a proper list is never
     glued together by mistake. */
  const joined = [];
  for (let i = 0; i < pieces.length; i++) {
    const one = pieces[i], next = pieces[i + 1];
    if (/^([0-9]{6,20}|[A-Za-z]{2}[0-9]{9}[Ii][Nn])$/.test(one) && next && !/[0-9]{6,20}/.test(next)) {
      joined.push(one + " " + next); i++;
    } else joined.push(one);
  }

  for (const line of joined) {
    const m = /^([0-9]{6,20}|[A-Za-z]{2}[0-9]{9}[Ii][Nn])[\s|\t]+(.+)$/.exec(line);
    if (!m) { bad.push(line.slice(0, 60)); continue; }
    let rest = m[2].replace(/\s+/g, " ").trim();

    /* A mobile number sitting on the end of the name, not inside it — real
       names do not end in ten digits starting 6 to 9, so this is safe to
       peel off without a separator of its own. */
    let phone = "";
    const pm = /^(.*\S)\s+([6-9][0-9]{9})$/.exec(rest);
    if (pm) { rest = pm[1]; phone = pm[2]; }

    const who = rest.slice(0, 80);
    if (!who) { bad.push(line.slice(0, 60)); continue; }
    rows.push({awb: normAwb(m[1]), who, phone});
  }
  return {rows, bad};
}

/* Their answer, reduced to what the shop reads. Anything unexpected throws,
   and the caller turns that into "we could not ask just now". */
function readTracking(body) {
  if (!body || body.success !== true || !body.data) throw new Error("shape");
  const bk = body.data.booking || {};
  const moves = Array.isArray(body.data.booking_tracking) ? body.data.booking_tracking : [];
  return {
    status: String(bk.status_name || "").trim().slice(0, 60),
    booked_at: String(bk.booking_date || "").slice(0, 40),
    from_c: String(bk.from_center_name || "").slice(0, 60),
    to_c: String(bk.to_center_name || "").slice(0, 60),
    moves: JSON.stringify(moves.slice(0, 30).map(m => ({
      what:  String((m && m.status_name) || "").slice(0, 40),
      where: String((m && m.scanned_center_name) || "").slice(0, 60),
      to:    String((m && m.to_center_name) || "").slice(0, 60),
      at:    String((m && m.created_at) || "").slice(0, 40)
    })))
  };
}

async function askCourier(awb) {
  const stop = new AbortController();
  const bell = setTimeout(() => stop.abort(), COURIER_WAIT);
  try {
    const res = await fetch(ANJANI_TRACK.replace("<AWB>", encodeURIComponent(awb)),
      {headers: {accept: "application/json", "user-agent": COURIER_UA}, signal: stop.signal});
    clearTimeout(bell);
    if (!res.ok) return {error: "the courier said " + res.status};
    return readTracking(await res.json());
  } catch (e) {
    clearTimeout(bell);
    return {error: "could not reach the courier"};
  }
}

/* Which orders a parcel for this number could be for (1 Nov 2026, his rule):
   only an order still open — new, confirmed or sent — and not already
   carrying a parcel. A cancelled order she replaced with a new one, a done
   order from last month, a deleted one, or an order already tied to its
   parcel is never picked. Newest first. {phone: [{ref, status, ...}]} */
const OPEN_FOR_PARCEL = ["new", "confirmed", "sent"];

/* A delivered parcel finishes its order (1 Nov 2026, his rule): when the
   courier says delivered, or the shop marks it delivered by hand, the order
   it is tied to moves to "done" — only from new, confirmed or sent, never a
   cancelled or deleted one. Taking the mark back ("not delivered after all")
   puts a done order back to "sent". Returns the order code it moved, or "". */
async function orderFollowsParcel(env, awb, delivered) {
  try {
    const p = await env.DB.prepare("SELECT ref FROM parcels WHERE awb = ?").bind(awb).first();
    if (!p || !p.ref) return "";
    const now = new Date().toISOString();
    const res = delivered
      ? await env.DB.prepare(
          `UPDATE orders SET status = 'done', updated_at = ?
            WHERE ref = ? AND status IN ('new', 'confirmed', 'sent')`).bind(now, p.ref).run()
      : await env.DB.prepare(
          `UPDATE orders SET status = 'sent', updated_at = ?
            WHERE ref = ? AND status = 'done'`).bind(now, p.ref).run();
    return (res && res.meta && typeof res.meta.changes === "number" ? res.meta.changes > 0 : true)
      ? p.ref : "";
  } catch (e) { return ""; }
}
/* When her number is on no open order — the parcel was written down with no
   number, or with her husband's — the book can still offer a likely order by
   her name and town (asked for 9 Dec 2026). Only ever a suggestion: a name is
   not proof, so nothing is tied until somebody taps it. Checked against the
   120 parcels already tied: the right order came first in 109 of 111. */
const NAME_SKIP = new Set(["mrs", "smt", "kum", "miss", "shri", "sau", "mr", "ms", "dr", "the", "and"]);
const TOWN_SKIP = new Set(["main", "midc", "hub", "city", "road", "branch"]);
const nameBits = s => String(s || "").toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/)
  .filter(t => t.length >= 3 && !NAME_SKIP.has(t));
function oneOff(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  const d = Array.from({length: a.length + 1}, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i-1][j] + 1, d[i][j-1] + 1, d[i-1][j-1] + (a[i-1] === b[j-1] ? 0 : 1));
  return d[a.length][b.length] <= 1;
}
const sameBit = (a, b) => a === b || (a.length >= 5 && b.length >= 5 && oneOff(a, b));
/* A spelling one letter off (Pratiksha / Pratikshaa) only counts beside a word
   that matches exactly — on its own it turns Sarita into Savita. */
function namesShared(a, b) {
  const A = nameBits(a), B = nameBits(b), used = new Set();
  let exact = 0, near = 0;
  for (const x of A) {
    let j = B.findIndex((y, k) => !used.has(k) && x === y);
    if (j >= 0) { exact++; used.add(j); continue; }
    j = B.findIndex((y, k) => !used.has(k) && sameBit(x, y));
    if (j >= 0) { near++; used.add(j); }
  }
  return exact ? exact + near : 0;
}
function townInAddress(toC, address) {
  const a = " " + String(address || "").toLowerCase().replace(/[^a-z]/g, " ") + " ";
  return nameBits(String(toC || "").replace(/-/g, " ")).filter(t => !TOWN_SKIP.has(t))
    .some(t => a.includes(" " + t + " ") || (t.length >= 5 && a.includes(t)));
}
const dayOf = s => Date.parse(String(s || "").slice(0, 10)) || 0;
/* Could this order be the one this parcel went out for? (2 Jan 2027.) The
   same customer orders again: her 1 Dec order went out and arrived, and on
   10 Dec she orders again with the same number. Her old parcel, if it was
   never tied, must not jump onto the new order just because the number
   matches — and, being delivered, drag the new order to "done" with it. So
   an order placed more than 2 days after the parcel was booked (or written
   down) is never its order, nor one placed more than 45 days before.
   The 2 days allow for an order typed into the book after it was packed. */
const fitsParcel = (p, o) => {
  const when = dayOf(p.booked_at) || dayOf(p.added_at) || Date.now();
  const placed = dayOf(o.placed_at);
  if (!placed) return true;
  const days = (when - placed) / 864e5;
  return days >= -2 && days <= 45;
};
function likelyOrders(p, pool) {
  const when = dayOf(p.booked_at) || dayOf(p.added_at);
  const out = [];
  for (const o of pool) {
    const names = namesShared(p.who, o.name);
    if (!names) continue;
    const town = townInAddress(p.to_c, o.address);
    const placed = dayOf(o.placed_at);
    const days = when && placed ? (when - placed) / 864e5 : 0;
    if (when && placed && (days < -2 || days > 45)) continue;   // sent before it was ordered, or long after
    if (!town && names < 2) continue;                            // one first name alone is too common
    out.push({ref: o.ref, name: o.name || "", status: o.status, town, names,
              score: names * 10 + (town ? 5 : 0) + (days >= 0 && days <= 20 ? 2 : 0), days: Math.round(days)});
  }
  return out.sort((a, b) => b.score - a.score || a.days - b.days).slice(0, 3)
    .map(({score, ...g}) => g);
}

async function openOrdersFor(env, phones) {
  const by = {};
  if (!phones.length) return by;
  const {results} = await env.DB.prepare(
    `SELECT o.ref, o.phone, o.status, o.placed_at, o.name FROM orders o
      WHERE o.phone IN (${phones.map(() => "?").join(",")})
        AND o.status IN (${OPEN_FOR_PARCEL.map(() => "?").join(",")})
        AND NOT EXISTS (SELECT 1 FROM parcels p WHERE p.ref = o.ref)
      ORDER BY o.placed_at DESC`).bind(...phones, ...OPEN_FOR_PARCEL).all();
  for (const o of results || [])
    (by[o.phone] = by[o.phone] || []).push(
      {ref: o.ref, status: o.status, placed_at: o.placed_at, name: o.name || ""});
  return by;
}

async function parcels(request, env) {
  const who = await whoGoes(request, env);
  if (!who.ok) return json({ok: false, login: true, why: who.why}, 401);
  if (!env.DB)  return json({ok: false, why: "No database."}, 503);

  /* ---- the list, newest dispatch first ---- */
  if (request.method === "GET") {
    try {
      const {results} = await env.DB.prepare(
        `SELECT * FROM parcels
         ORDER BY CASE WHEN booked_at = '' THEN added_at ELSE booked_at END DESC`).all();
      const list = (results || []).map(r => ({
        ...r, moves: (() => { try { return JSON.parse(r.moves || "[]"); } catch { return []; } })(),
        link: trackLink(r.awb), carrier: carrierOf(r.awb), asks: !isIndiaPost(r.awb)
      }));

      /* A parcel written down with her number but not tied — usually because
         the order reached the book after the parcel did — is looked at again
         every time this list opens (1 Nov 2026). Same rule as when it was
         added: her number on exactly one order ties it; on several, the
         candidates are handed to the page to pick from; on none, the page
         says so. A parcel untied by hand has its number wiped, so it is
         never tied back behind anybody's back. */
      const loose = list.filter(p => !p.ref && /^[6-9][0-9]{9}$/.test(p.phone || ""));
      if (loose.length) {
        try {
          const by = await openOrdersFor(env, [...new Set(loose.map(p => p.phone))]);
          for (const p of loose) {
            const m = (by[p.phone] || []).filter(o => fitsParcel(p, o));
            if (m.length === 1) {
              const res = await env.DB.prepare(
                "UPDATE parcels SET ref = ? WHERE awb = ? AND (ref IS NULL OR ref = '')")
                .bind(m[0].ref, p.awb).run();
              if (didWrite(res)) {
                p.ref = m[0].ref; p.tied_now = true; by[p.phone] = [];
                if (p.done) await orderFollowsParcel(env, p.awb, true);
              }
            } else p.matches = m.slice(0, 6);
          }
        } catch (e) { /* the list still opens; nothing tied this time */ }
      }
      /* Still untied, and her number gave nothing to pick from: offer the
         orders that look like hers by name and town. Never tied from here. */
      const lost = list.filter(p => !p.ref && !(p.matches || []).length && p.who);
      if (lost.length) {
        try {
          const {results} = await env.DB.prepare(
            `SELECT o.ref, o.name, o.address, o.status, o.placed_at FROM orders o
              WHERE o.status IN (${OPEN_FOR_PARCEL.map(() => "?").join(",")})
                AND NOT EXISTS (SELECT 1 FROM parcels p WHERE p.ref = o.ref)
              ORDER BY o.placed_at DESC LIMIT 1000`).bind(...OPEN_FOR_PARCEL).all();
          const pool = results || [];
          for (const p of lost) {
            const g = likelyOrders(p, pool);
            if (g.length) p.guesses = g;
          }
        } catch (e) { /* the list still opens; no suggestions this time */ }
      }
      /* Parcels that arrived before the "delivered finishes the order" rule
         existed, or whose order was tied afterwards: catch their orders up.
         One statement, and only open orders move. */
      try {
        await env.DB.prepare(
          `UPDATE orders SET status = 'done', updated_at = ?
            WHERE status IN ('new', 'confirmed', 'sent')
              AND ref IN (SELECT ref FROM parcels WHERE done = 1 AND ref IS NOT NULL AND ref != '')`)
          .bind(new Date().toISOString()).run();
      } catch (e) { /* the list still opens */ }
      return json({ok: true, on: !!ANJANI_TRACK, parcels: list}, 200, {"cache-control": "no-store"});
    } catch (e) {
      return json({ok: false, why: "The order book has no parcels table yet. "
        + "Paste schema.sql into the D1 console again."}, 500);
    }
  }
  if (request.method !== "POST") return json({ok: false, why: "method"}, 405);

  let b;
  try { b = await request.json(); } catch { return json({ok: false, why: "bad body"}, 400); }

  /* ---- a day's dispatch, pasted in ---- */
  if (b.add != null) {
    const {rows, bad} = readPaste(b.add);
    if (!rows.length) return json({ok: false, why: "Nothing in that looked like a parcel.", bad}, 400);
    let put = 0, already = 0, tied = 0;
    for (const r of rows) {
      /* Her number was written down alongside the AWB. If it points at
         exactly one order that is not in the deleted bin, tie the parcel to
         it here, the same as typing the order number in by hand would —
         so the same "an exact match or nothing" rule applies: two orders
         on the same number, or none at all, and it is left untied rather
         than guessed at. The person who wrote the parcel down can still tie
         it by hand afterwards. */
      let ref = "";
      if (r.phone) {
        try {
          const m = ((await openOrdersFor(env, [r.phone]))[r.phone] || [])
            .filter(o => fitsParcel({added_at: new Date().toISOString()}, o));
          if (m.length === 1) { ref = m[0].ref; tied++; }
        } catch (e) { /* the parcel is still written down without the tie */ }
      }
      try {
        const res = await env.DB.prepare(
          `INSERT OR IGNORE INTO parcels (awb, who, added_at, ref, phone) VALUES (?,?,?,?,?)`)
          .bind(r.awb, r.who, new Date().toISOString(), ref, r.phone).run();
        if (didWrite(res)) put++; else { already++; if (ref) tied--; }
      } catch (e) {
        return json({ok: false, why: "The order book has no parcels table yet."}, 500);
      }
    }
    return json({ok: true, put, already, tied, bad});
  }

  /* ---- ask after one parcel ---- */
  if (b.track != null) {
    const awb = normAwb(b.track);
    if (!isAwb(awb)) return json({ok: false, why: "That is not a parcel number."}, 400);
    if (isIndiaPost(awb))
      return json({ok: true, asked: false, why: "India Post — follow it on the tracking link",
                   link: trackLink(awb)});
    if (!ANJANI_TRACK) return json({ok: true, asked: false, why: "not switched on"});

    /* What we already hold. Two things hang on it. */
    let had = null;
    try {
      had = await env.DB.prepare("SELECT done, status, by_hand FROM parcels WHERE awb = ?")
        .bind(awb).first();
    } catch (e) { /* no row yet, or no table — the ask below will say so */ }

    /* One: an arrived parcel is not asked about again, and that rule lives
       here rather than in the browser. Two rounds of asking can overlap — one
       from when the page opened, one started by a fresh paste — and both will
       have listed this parcel before either got an answer.

       A person pressing "Ask again" is the exception. That is a deliberate
       single question, not a sweep, so it goes through. */
    const asked_for = b.force === true;
    if (had && had.done && !asked_for)
      return json({ok: true, asked: false, done: true,
                   status: had.status, why: "already arrived"});

    const seen = await askCourier(awb);
    if (seen.error) return json({ok: true, asked: false, why: seen.error});

    /* Two: if the shop settled this one by hand, the courier's answer updates
       what it says but must not undo her. Otherwise pressing "Ask again" on a
       parcel she marked delivered would quietly put it back on the list the
       moment the courier's own record is behind — which is the very reason
       she marked it in the first place. */
    const done = (had && had.by_hand) ? 1 : (isDelivered(seen.status) ? 1 : 0);
    try {
      await env.DB.prepare(
        `UPDATE parcels SET status = ?, booked_at = ?, from_c = ?, to_c = ?, moves = ?,
                            done = ?, asked_at = ? WHERE awb = ?`)
        .bind(seen.status, seen.booked_at, seen.from_c, seen.to_c, seen.moves,
              done, new Date().toISOString(), awb).run();
    } catch (e) { return json({ok: true, asked: false, why: "could not write it down"}); }
    const finished = done ? await orderFollowsParcel(env, awb, true) : "";
    return json({ok: true, asked: true, awb, status: seen.status, done: !!done, order_done: finished});
  }

  /* ---- tie this parcel to an order, or untie it ----

     By number, typed in the order book. Never by matching the name on the
     parcel to the name on the order: two customers can share a name, one
     customer's name gets typed two ways, and a near-match would sooner or
     later show a stranger's address to somebody. An exact order code or
     nothing.

     The order's phone is copied onto the parcel as it is tied. That is what
     the customer's own page matches on, so a parcel tied to the wrong order
     shows nobody anything rather than showing the wrong person something. */
  if (b.tie != null) {
    const awb = normAwb(b.tie);
    if (!isAwb(awb)) return json({ok: false, why: "That is not a parcel number."}, 400);
    const ref = String(b.ref || "").toUpperCase().replace(/\s+/g, "").slice(0, 24);

    let order = null;
    if (ref) {
      if (!isRef(ref)) return json({ok: false, why: "That does not look like an order number."}, 400);
      try {
        order = await env.DB.prepare(
          "SELECT ref, name, phone FROM orders WHERE ref = ?").bind(ref).first();
      } catch (e) { return json({ok: false, why: "Could not read the order book."}, 500); }
      if (!order) return json({ok: false, why: "There is no order " + ref + " in the book."}, 404);
    }

    try {
      /* A parcel written down here for the first time: keep the customer's
         name from the order, so the list reads the same either way. */
      if (order) {
        await env.DB.prepare(
          "INSERT OR IGNORE INTO parcels (awb, who, added_at) VALUES (?,?,?)")
          .bind(awb, String(order.name || "").slice(0, 80), new Date().toISOString()).run();
      }
      const res = await env.DB.prepare(
        "UPDATE parcels SET ref = ?, phone = ? WHERE awb = ?")
        .bind(order ? order.ref : "", order ? String(order.phone || "") : "", awb).run();
      if (!didWrite(res)) return json({ok: false, why: "That parcel is not on the list."}, 404);
    } catch (e) {
      const said = String((e && e.message) || e);
      const missing = /no such column:?\s*(\w+)/i.exec(said);
      return json({ok: false, why: missing
        ? `The parcels table has no ${missing[1]} column yet. Run the ALTER TABLE `
          + `line for it in the D1 console, then try again.`
        : "Could not write that down: " + said}, 500);
    }
    /* Tied to a parcel that has already arrived: the order is finished too. */
    let finished = "";
    if (order) {
      try {
        const pd = await env.DB.prepare("SELECT done FROM parcels WHERE awb = ?").bind(awb).first();
        if (pd && pd.done) finished = await orderFollowsParcel(env, awb, true);
      } catch (e) {}
    }
    return json({ok: true, awb, ref: order ? order.ref : "",
                 who: order ? String(order.name || "") : "", order_done: finished});
  }

  /* ---- say it has arrived ourselves, or take that back ----

     The courier does not always scan the last step, and a parcel can sit on
     this list saying IN TRANSIT long after the customer has it in her hands.
     So the shop can settle it by hand.

     Two things make this safe. The courier's own last word is kept, not
     written over, so nothing is lost. And it is undoable: taking the mark
     off puts the parcel straight back into the asking round. */
  if (b.hand != null) {
    const awb = normAwb(b.hand);
    if (!isAwb(awb)) return json({ok: false, why: "That is not a parcel number."}, 400);
    const on   = b.on !== false;                  /* leaving it out means mark it */
    const now  = new Date().toISOString();
    const whom = String(who.who || "").slice(0, 60);
    try {
      const res = await env.DB.prepare(
        `UPDATE parcels SET done = ?, by_hand = ?, by_hand_at = ? WHERE awb = ?`)
        .bind(on ? 1 : 0, on ? whom : "", on ? now : "", awb).run();
      if (!didWrite(res)) return json({ok: false, why: "That parcel is not on the list."}, 404);
    } catch (e) {
      const said = String((e && e.message) || e);
      const missing = /no such column:?\s*(\w+)/i.exec(said);
      return json({ok: false, why: missing
        ? `The parcels table has no ${missing[1]} column yet. Run the ALTER TABLE `
          + `line for it in the D1 console, then try again.`
        : "Could not write that down: " + said}, 500);
    }
    const moved = await orderFollowsParcel(env, awb, on);
    return json({ok: true, awb, done: on, by: on ? whom : "", at: on ? now : "",
                 order_done: on ? moved : "", order_back: on ? "" : moved});
  }

  /* ---- take one off the list ---- */
  if (b.drop != null) {
    const awb = normAwb(b.drop);
    if (!isAwb(awb)) return json({ok: false, why: "That is not a parcel number."}, 400);
    try { await env.DB.prepare("DELETE FROM parcels WHERE awb = ?").bind(awb).run(); }
    catch (e) { return json({ok: false, why: "could not remove it"}, 500); }
    return json({ok: true, dropped: awb});
  }

  return json({ok: false, why: "nothing to do"}, 400);
}

/* Anything on this order that somebody else has already taken. */
async function soldOut(env, items) {
  const [made, taken] = await Promise.all([howManyMade(env), takenNow(env)]);
  const gone = [], mine = {};
  for (const it of items) {
    if (!(it.code in made)) continue;             // a piece we know nothing about
    mine[it.code] = (mine[it.code] || 0) + it.qty;
    if ((taken[it.code] || 0) + mine[it.code] > made[it.code])
      gone.push({code: it.code, title: it.title, left: Math.max(0, made[it.code] - (taken[it.code] || 0))});
  }
  return gone;
}


/* ===========================================================================
   Customers, and their own view of their own parcel
   ===========================================================================
   A customer signs in with her mobile number and a password and sees her own
   orders, each with the parcel carrying it and where that parcel has got to.

   Two decisions hold this up, and both are about not showing one woman's
   address to another.

   FIRST: a phone number is not a password. Numbers circulate. So nobody is
   handed an account. To make one she must name an order placed with that
   number — which only somebody holding the order knows — and only then does
   she choose a password. The same proof resets a forgotten one, so there is
   no need to send anybody an SMS.

   SECOND: a parcel is tied to an order by hand, in the order book, by its
   number. Never by matching names. "Pallavi Jamadade" and "pallavi jamdade"
   are one customer, and two different customers can share a name outright;
   a near-match would eventually show somebody a stranger's parcel, which is
   worse than showing her nothing.

   Her session is a separate cookie from the shop's, signed with a separate
   key, so a customer's sign-in can never be read as a member of staff — the
   two are not the same kind of thing and cannot be swapped.
*/
const BUYER_COOKIE = "qala_buyer";
const BUYER_DAYS   = 60;

/* PBKDF2 rounds. 10,000 takes about six milliseconds, which fits inside the
   ten milliseconds of processor time a Worker gets on the free plan; 100,000
   would be better against somebody who had stolen the database, but it takes
   forty-six and the sign-in would simply be cut off. The number each password
   was made with is stored beside it, so raising this later re-strengthens new
   passwords without locking anybody out of an old one. */
const PASS_ROUNDS = 10000;
const PASS_MIN    = 6;

const hex   = b => [...b].map(x => x.toString(16).padStart(2, "0")).join("");
const unhex = t => {
  if (typeof t !== "string" || t.length % 2 || !/^[0-9a-f]*$/i.test(t)) throw new Error("hex");
  return Uint8Array.from(t.match(/../g) || [], x => parseInt(x, 16));
};

async function stretch(plain, salt, rounds) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(plain), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits(
    {name: "PBKDF2", salt, iterations: rounds, hash: "SHA-256"}, key, 256));
}

/* The password itself is never written down. */
async function hashPass(plain) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${PASS_ROUNDS}$${hex(salt)}$${hex(await stretch(plain, salt, PASS_ROUNDS))}`;
}

/* Compared end to end, so how long this takes says nothing about how much of
   the password was right. */
async function samePass(plain, stored) {
  const bits = String(stored || "").split("$");
  if (bits.length !== 4 || bits[0] !== "pbkdf2") return false;
  const rounds = Number(bits[1]);
  if (!Number.isFinite(rounds) || rounds < 1000 || rounds > 1e6) return false;
  let salt, want;
  try { salt = unhex(bits[2]); want = unhex(bits[3]); } catch { return false; }
  const got = await stretch(plain, salt, rounds);
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got[i] ^ want[i];
  return diff === 0;
}

/* A different key from the shop's, from the same secret. Changing
   STUDIO_PASSWORD signs everybody out, customers included. */
async function buyerKey(secret) {
  const raw = await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(secret + "|qala-buyer-v1"));
  return crypto.subtle.importKey("raw", raw, {name: "HMAC", hash: "SHA-256"}, false, ["sign"]);
}

async function makeBuyerTicket(phone, secret) {
  const payload = b64(new TextEncoder().encode(JSON.stringify(
    {b: phone, exp: Math.floor(Date.now() / 1000) + BUYER_DAYS * 86400})));
  const sig = await crypto.subtle.sign("HMAC", await buyerKey(secret),
    new TextEncoder().encode(payload));
  return payload + "." + b64(new Uint8Array(sig));
}

async function readBuyerTicket(token, secret) {
  const bits = String(token || "").split(".");
  if (bits.length !== 2) return null;
  const want = new Uint8Array(await crypto.subtle.sign("HMAC", await buyerKey(secret),
    new TextEncoder().encode(bits[0])));
  let got;
  try { got = unb64(bits[1]); } catch { return null; }
  if (got.length !== want.length) return null;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want[i] ^ got[i];
  if (diff !== 0) return null;

  let body;
  try { body = JSON.parse(new TextDecoder().decode(unb64(bits[0]))); } catch { return null; }
  /* b, not u. A shop ticket carries u and would fail here even if the two
     keys were ever confused. */
  if (!body || !isMobile(body.b)) return null;
  if (typeof body.exp !== "number" || body.exp < Math.floor(Date.now() / 1000)) return null;
  return body.b;
}

const buyerCookie = (v, age) =>
  `${BUYER_COOKIE}=${v}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;

const isMobile = p => /^[6-9]\d{9}$/.test(String(p || ""));

async function whoBuys(request, env) {
  if (!env.STUDIO_PASSWORD) return {ok: false, why: "Sign-in is not set up yet."};
  const phone = await readBuyerTicket(cookieValue(request, BUYER_COOKIE), env.STUDIO_PASSWORD);
  return phone ? {ok: true, phone} : {ok: false, why: "Sign in to see your orders."};
}

/* What the shop's own words mean to the person waiting. */
const SAYS = {
  new:       "Received",
  confirmed: "Confirmed",
  sent:      "On its way",
  done:      "Delivered",
  cancelled: "Cancelled"
};

/* Her orders, and the parcels tied to them.

   Two things must both agree before a parcel is shown: it is tied to that
   order, and the number stored on it is hers. The phone was copied onto the
   parcel when it was tied, so a parcel tied to the wrong order shows nobody
   anything rather than showing the wrong person something. */
async function myOrders(env, phone) {
  const {results} = await env.DB.prepare(
    `SELECT ref, placed_at, status, pay, poth, items, goods, shipping, cod_fee, total
       FROM orders WHERE phone = ? AND status != 'deleted'
       ORDER BY placed_at DESC LIMIT 50`).bind(phone).all();

  const mine = new Map();
  try {
    const got = await env.DB.prepare(
      `SELECT awb, ref, status, booked_at, from_c, to_c, moves, done, by_hand
         FROM parcels WHERE phone = ? AND ref != ''`).bind(phone).all();
    for (const p of got.results || []) {
      if (!mine.has(p.ref)) mine.set(p.ref, []);
      mine.get(p.ref).push({
        awb: p.awb,
        /* Marked delivered by the shop reads as delivered, not as the
           courier's stale word. Who marked it is the shop's business. */
        status: p.by_hand ? "Delivered" : (p.status || ""),
        arrived: !!p.done,
        link: trackLink(p.awb), carrier: carrierOf(p.awb),
        from_c: p.from_c || "", to_c: p.to_c || "",
        moves: (() => { try { return JSON.parse(p.moves || "[]"); } catch { return []; } })()
      });
    }
  } catch (e) { /* no ref column yet: no parcels to show, orders still do */ }

  return (results || []).map(o => ({
    ref: o.ref, placed_at: o.placed_at,
    status: SAYS[o.status] || "Received",
    pay: o.pay, poth: o.poth || "",
    items: (() => { try { return JSON.parse(o.items) || []; } catch { return []; } })(),
    goods: o.goods, shipping: o.shipping, cod_fee: o.cod_fee, total: o.total,
    parcels: mine.get(o.ref) || []
  }));
}

/* ---------------------------------------------------------------------------
   /api/track
   POST  phone   her orders and the parcels tied to them, nothing more asked

   The shop's own decision (Sept 2026): no account, no password. She types
   her number and sees what's against it — the same information /api/me
   below always showed once she'd signed in, just without the sign-in.

   That is a real trade, made on purpose and not by accident: a mobile
   number is not much of a secret — it is on WhatsApp, in a contacts list,
   handed to a courier — so anybody who has hers can now see her orders,
   their prices and her delivery address, not only whoever she meant to
   show. /api/me and the customers table below are left exactly as they
   were, in case that trade ever needs to be taken back; this endpoint
   simply does not use them.

   What it keeps from the old sign-in is the one protection that is not
   about her at all: a phone number here is one guess among ten billion,
   and something running through them by machine should not get to make
   guesses for free. So a number that turns up nothing still counts as a
   miss in the same `logins` table the old sign-in used, under its own
   prefix so the two never share a count, and ten misses from one address
   in fifteen minutes locks that address out — same rule, same table,
   turned to a new use. */
async function trackApi(request, env) {
  if (!env.DB) return json({ok: false, why: "No database."}, 503);
  if (request.method !== "POST") return json({ok: false, why: "method"}, 405);

  let b;
  try { b = await request.json(); } catch { return json({ok: false, why: "bad body"}, 400); }

  const ip = "track:" + (request.headers.get("CF-Connecting-IP") || "unknown");
  if (await tooManyTries(env, ip))
    return json({ok: false, why: "Too many tries. Wait fifteen minutes and try again."}, 429);

  const phone = String(b.phone || "").replace(/\D/g, "").slice(-10);
  if (!isMobile(phone)) {
    await noteTry(env, ip, phone, false);
    return json({ok: false, why: "That is not a ten-digit mobile number."}, 400);
  }

  let orders = [];
  try { orders = await myOrders(env, phone); }
  catch (e) { return json({ok: false, why: "We could not read your orders just now."}, 500); }

  /* Nothing found counts the same as a wrong guess, for the same reason a
     wrong password does — otherwise the rate limit only ever bites on
     numbers that are real customers, and never on the sweep itself. */
  await noteTry(env, ip, phone, orders.length > 0);

  return json({ok: true, you: pretty(phone), orders}, 200, {"cache-control": "no-store"});
}

/* ---------------------------------------------------------------------------
   /api/me
   GET             her orders
   POST /login     number and password
   POST /set       first password, or a forgotten one, proved by an order code
   POST /out       sign out

   Superseded by /api/track above for the shop's own site (Sept 2026) — kept
   working, untouched, in case the no-password trade is ever taken back.
   Nothing on the site links to a sign-in any more; this is only reachable
   by calling it directly.
--------------------------------------------------------------------------- */
async function meApi(request, env, path) {
  if (!env.DB) return json({ok: false, why: "No database."}, 503);
  const tail = path.slice("/api/me".length).replace(/^\/+/, "");

  if (request.method === "GET" && !tail) {
    const me = await whoBuys(request, env);
    if (!me.ok) return json({ok: false, login: true, why: me.why}, 401);
    try {
      return json({ok: true, you: pretty(me.phone), orders: await myOrders(env, me.phone)},
        200, {"cache-control": "no-store"});
    } catch (e) {
      return json({ok: false, why: "We could not read your orders just now."}, 500);
    }
  }
  if (request.method !== "POST") return json({ok: false, why: "nothing to do"}, 405);

  if (tail === "out")
    return json({ok: true}, 200, {"set-cookie": buyerCookie("", 0)});

  if (!env.STUDIO_PASSWORD)
    return json({ok: false, why: "Sign-in is not set up yet."}, 503);

  let b;
  try { b = await request.json(); } catch { return json({ok: false, why: "bad body"}, 400); }

  /* Customers are counted apart from the shop, so a customer getting her
     password wrong ten times cannot lock the shop out of its own order book
     from the same shop wi-fi. */
  const ip = "buyer:" + (request.headers.get("CF-Connecting-IP") || "unknown");
  if (await tooManyTries(env, ip))
    return json({ok: false, why: "Too many tries. Wait fifteen minutes and try again."}, 429);

  const phone = String(b.phone || "").replace(/\D/g, "").slice(-10);
  const given = String(b.password || "");

  if (!isMobile(phone)) {
    await noteTry(env, ip, phone, false);
    return json({ok: false, why: "That is not a ten-digit mobile number."}, 400);
  }

  if (tail === "login") {
    let row = null;
    try { row = await env.DB.prepare("SELECT pass FROM customers WHERE phone = ?")
                            .bind(phone).first(); } catch (e) {
      return json({ok: false, why: "Sign-in is not ready yet — the customers table is missing."}, 503);
    }
    const good = !!row && await samePass(given, row.pass);
    await noteTry(env, ip, phone, good);
    /* The same answer whether the number is unknown or the password is wrong,
       so this cannot be used to find out who shops here. */
    if (!good) return json({ok: false, why: "That number and password do not match."}, 401);
    try {
      await env.DB.prepare("UPDATE customers SET last_in = ? WHERE phone = ?")
        .bind(new Date().toISOString(), phone).run();
    } catch (e) { /* not worth failing a sign-in over */ }
    return json({ok: true, you: pretty(phone)}, 200,
      {"set-cookie": buyerCookie(await makeBuyerTicket(phone, env.STUDIO_PASSWORD),
                                 BUYER_DAYS * 86400)});
  }

  if (tail === "set") {
    const ref = String(b.ref || "").toUpperCase().replace(/\s+/g, "").slice(0, 24);
    if (given.length < PASS_MIN) {
      await noteTry(env, ip, phone, false);
      return json({ok: false, why: `A password needs at least ${PASS_MIN} characters.`}, 400);
    }
    if (!isRef(ref)) {
      await noteTry(env, ip, phone, false);
      return json({ok: false, why: "That does not look like an order number."}, 400);
    }
    let owns = null;
    try { owns = await env.DB.prepare(
      "SELECT ref FROM orders WHERE ref = ? AND phone = ? AND status != 'deleted'")
      .bind(ref, phone).first(); } catch (e) { owns = null; }
    await noteTry(env, ip, phone, !!owns);
    /* One answer for a wrong number and for a wrong order code alike. */
    if (!owns) return json({ok: false,
      why: "We have no order with that number against that mobile. Check both, or ask the shop."}, 401);

    try {
      await env.DB.prepare(
        `INSERT INTO customers (phone, pass, made_at) VALUES (?,?,?)
         ON CONFLICT(phone) DO UPDATE SET pass = excluded.pass`)
        .bind(phone, await hashPass(given), new Date().toISOString()).run();
    } catch (e) {
      const said = String((e && e.message) || e);
      return json({ok: false, why: /no such table/i.test(said)
        ? "The customers table has not been created yet. Run the CREATE TABLE line in the D1 console."
        : "We could not save that just now."}, 500);
    }
    return json({ok: true, you: pretty(phone)}, 200,
      {"set-cookie": buyerCookie(await makeBuyerTicket(phone, env.STUDIO_PASSWORD),
                                 BUYER_DAYS * 86400)});
  }

  return json({ok: false, why: "nothing to do"}, 400);
}

/* ===========================================================================
   The studio's way to GitHub
   ===========================================================================
   The studio used to hold a GitHub token in the browser, which meant the token
   travelled to every phone anybody signed in on. It does not any more. The
   token lives here as a secret, and the studio asks this to pass its requests
   along.

   Three things make that safe to do:

     1. Only a signed-in person gets through at all.
     2. The repository is fixed here, from GITHUB_REPO. Nothing the browser
        sends can change which repository is written to.
     3. Only the handful of GitHub paths the studio actually uses are allowed,
        and only for reading, adding and moving a branch — never deleting.

   Needs two variables on the project:
     GITHUB_REPO    owner/repository, e.g. swolfyguy/the-qala-site
     GITHUB_TOKEN   a fine-grained token with Contents: Read and write
                    on that one repository. Set it as a SECRET.
*/

/* Exactly what the studio does, and nothing else. */
const GH_ALLOWED = [
  ["GET",   /^git\/ref\/heads\/[^?]+$/],       // where the branch points
  ["GET",   /^git\/commits\/[0-9a-f]{40}$/],    // that commit
  ["GET",   /^git\/trees\/[0-9a-f]{40}/],       // and its tree
  ["GET",   /^contents\//],                     // a file, for thumbnails
  ["POST",  /^git\/blobs$/],                    // add a file
  ["POST",  /^git\/trees$/],                    // build the new tree
  ["POST",  /^git\/commits$/],                  // make the commit
  ["PATCH", /^git\/refs\/heads\/[^?]+$/]       // and move the branch to it
];

async function toGitHub(request, env, path) {
  const who = await whoGoes(request, env);
  if (!who.ok) return json({ok: false, login: true, why: who.why}, 401);

  const rest = path.slice("/office/gh/".length);

  /* The studio asks what it is allowed to see before it does anything. */
  if (rest === "config") {
    const set = !!(env.GITHUB_TOKEN && env.GITHUB_REPO);
    return json({ok: set, hosted: true, repo: env.GITHUB_REPO || "",
                 branch: env.GITHUB_BRANCH || "main", you: who.who,
                 why: set ? "" :
                   "This site has no GitHub token yet. Add GITHUB_REPO and GITHUB_TOKEN " +
                   "to the project, then deploy again."});
  }

  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO)
    return json({ok: false, why: "No GitHub token is set on this project."}, 503);
  if (!/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPO))
    return json({ok: false, why: "GITHUB_REPO should look like owner/repository."}, 503);

  const url = new URL(request.url);
  const asked = rest + (url.search || "");

  /* Both the runtime and the browser flatten "..", so this should never fire.
     It is here so that the guarantee is this file's, not the runtime's:
     checked decoded too, since %2e%2e is the same thing wearing a hat. */
  let plain = rest;
  try { plain = decodeURIComponent(rest); } catch (e) { /* leave it as it came */ }
  if (rest.startsWith("/") || /(^|[\\/])\.\.([\\/]|$)/.test(plain) || plain.includes("\\"))
    return json({ok: false, why: "not a path this can reach"}, 400);

  const allowed = GH_ALLOWED.some(([m, re]) => m === request.method && re.test(rest));
  if (!allowed) return json({ok: false, why: `${request.method} ${rest} is not something the studio does`}, 403);

  /* Built here, from the repository this project is fixed to. Nothing the
     browser sent takes part in choosing it. */
  const target = `https://api.github.com/repos/${env.GITHUB_REPO}/${asked}`;

  const headers = new Headers({
    "Authorization": "Bearer " + env.GITHUB_TOKEN,
    "Accept": request.headers.get("Accept") || "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "the-qala-studio"
  });
  const ct = request.headers.get("Content-Type");
  if (ct) headers.set("Content-Type", ct);

  let res;
  try {
    res = await fetch(target, {
      method: request.method,
      headers,
      /* Passed straight through, so a batch of photographs costs almost no
         processing here — which matters on the free plan. */
      body: (request.method === "GET" || request.method === "HEAD") ? undefined : request.body
    });
  } catch (err) {
    return json({ok: false, why: "Could not reach GitHub just now."}, 502);
  }

  const out = new Headers();
  const keep = ["content-type", "etag", "link", "x-ratelimit-remaining"];
  for (const k of keep) { const v = res.headers.get(k); if (v) out.set(k, v); }
  out.set("cache-control", "no-store");
  return new Response(res.body, {status: res.status, headers: out});
}

/* ===========================================================================
   Signing in
   ===========================================================================
   The password is compared here, on Cloudflare's side. It is never written
   into any page, so nobody can read it out of the source. What the browser
   gets back is a signed ticket that says only "this number, until this date"
   — it cannot be edited into somebody else's, and it cannot be made up.
*/
async function login(request, env) {
  const secret = env.STUDIO_PASSWORD;
  if (!secret) return json({ok: false, why:
    "No password has been set on this project yet. Add STUDIO_PASSWORD under Settings → Variables."}, 503);

  let b;
  try { b = await request.json(); } catch { return json({ok: false, why: "bad body"}, 400); }

  const phone = String(b.phone || "").replace(/\D/g, "").slice(-10);
  const given = String(b.password || "");
  const ip    = request.headers.get("CF-Connecting-IP") || "unknown";

  if (await tooManyTries(env, ip))
    return json({ok: false, why: "Too many wrong tries. Wait fifteen minutes and try again."}, 429);

  const known = STAFF.includes(phone) && await sameSecret(given, secret);
  await noteTry(env, ip, phone, known);
  if (!known) return json({ok: false, why: "That number and password do not match."}, 401);

  const token = await makeTicket(phone, secret);
  return json({ok: true, you: pretty(phone)}, 200, {"set-cookie": cookie(token, SESSION_DAYS * 86400)});
}

const logout = () => json({ok: true}, 200, {"set-cookie": cookie("", 0)});

const cookie = (v, age) =>
  `${COOKIE}=${v}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;

const pretty = p => p.slice(0, 5) + " " + p.slice(5);

/* Compared as digests of the same length, end to end, so how quickly this
   returns says nothing about how much of the password was right. */
async function sameSecret(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b))
  ]);
  const p = new Uint8Array(x), q = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < p.length; i++) diff |= p[i] ^ q[i];
  return diff === 0;
}

/* The signing key comes from the password itself, so changing the password
   signs everybody out at once. One secret to set, not two. */
async function ticketKey(secret) {
  const raw = await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(secret + "|qala-session-v1"));
  return crypto.subtle.importKey("raw", raw, {name: "HMAC", hash: "SHA-256"}, false, ["sign"]);
}

async function makeTicket(phone, secret) {
  const payload = b64(new TextEncoder().encode(JSON.stringify(
    {u: phone, exp: Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400})));
  const key = await ticketKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return payload + "." + b64(new Uint8Array(sig));
}

async function readTicket(token, secret) {
  const bits = String(token || "").split(".");
  if (bits.length !== 2) return null;

  const key = await ticketKey(secret);
  const want = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(bits[0])));
  let got;
  try { got = unb64(bits[1]); } catch { return null; }
  if (got.length !== want.length) return null;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want[i] ^ got[i];
  if (diff !== 0) return null;

  let body;
  try { body = JSON.parse(new TextDecoder().decode(unb64(bits[0]))); } catch { return null; }
  if (!body || !STAFF.includes(body.u)) return null;
  if (typeof body.exp !== "number" || body.exp < Math.floor(Date.now() / 1000)) return null;
  return body.u;
}

function cookieValue(request, name) {
  const raw = request.headers.get("Cookie") || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return "";
}

/* Wrong passwords are counted per address, so the shared password cannot be
   guessed at by a machine. Best effort — if the database is away, sign-in
   still works rather than locking the shop out of its own orders. */
async function tooManyTries(env, ip) {
  if (!env.DB) return false;
  try {
    const since = new Date(Date.now() - 15 * 60e3).toISOString();
    const r = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM logins WHERE ip = ? AND ok = 0 AND at > ?"
    ).bind(ip, since).first();
    return !!(r && r.n >= MAX_LOGIN_FAILS);
  } catch { return false; }
}

async function noteTry(env, ip, phone, ok) {
  if (!env.DB) return;
  try {
    await env.DB.prepare("INSERT INTO logins (at, ip, phone, ok) VALUES (?,?,?,?)")
      .bind(new Date().toISOString(), ip, phone, ok ? 1 : 0).run();
    /* Keep the table from growing forever. */
    await env.DB.prepare("DELETE FROM logins WHERE at < ?")
      .bind(new Date(Date.now() - 24 * 3600e3).toISOString()).run();
  } catch { /* not worth failing a sign-in over */ }
}

/* Either way in: the password ticket, or Cloudflare Access if it is set up. */
async function whoGoes(request, env) {
  if (env.STUDIO_PASSWORD) {
    const who = await readTicket(cookieValue(request, COOKIE), env.STUDIO_PASSWORD);
    if (who) return {ok: true, who: pretty(who), how: "password"};
  }
  const acc = await accessUser(request, env);
  if (acc.ok) return {ok: true, who: acc.email, how: "access"};

  return {ok: false, why: env.STUDIO_PASSWORD
    ? "Sign in to open the order book."
    : "No password has been set on this project yet. Add STUDIO_PASSWORD under Settings → Variables."};
}

/* ===========================================================================
   Reading the order book
   ===========================================================================
   This holds customers' names, numbers and home addresses, so it refuses
   every request that cannot prove who it is. If nothing has been set up yet,
   it refuses everything — including you. That is deliberate: the wrong way
   round would leave your customers exposed.
*/
/* Everybody the shop has marked as a reseller, newest first, with the last
   number used for them — for the name box to offer. */
async function resellerList(env) {
  await resellerColumns(env);
  try {
    const {results} = await env.DB.prepare(
      `SELECT o.reseller AS name, MAX(o.placed_at) AS last, COUNT(*) AS n,
              (SELECT p.reseller_phone FROM orders p WHERE p.reseller = o.reseller AND p.reseller_phone != ''
                ORDER BY p.placed_at DESC LIMIT 1) AS phone
         FROM orders o WHERE o.reseller != '' AND o.status != 'deleted'
        GROUP BY o.reseller ORDER BY last DESC LIMIT 100`).all();
    return json({ok: true, resellers: results || []});
  } catch (e) { return json({ok: true, resellers: []}); }
}

async function officeApi(request, env, url) {
  const who = await whoGoes(request, env);
  if (!who.ok) return json({ok: false, login: true, why: who.why}, 401);
  if (!env.DB)  return json({ok: false, why: "The DB binding is not attached to this project yet."}, 503);

  if (request.method === "GET" && url.searchParams.get("resellers")) return resellerList(env);
  if (request.method === "GET")  return listOrders(env, url, who.who);
  if (request.method === "POST") return updateOrder(request, env, who.who);
  return json({ok: false, why: "method"}, 405);
}

/* A day picked in the order book means that whole day in the shop, not in
   UTC — otherwise a day would start at half past five in the morning.
   "2026-09-12" becomes the moment that day began in Indian time. */
const IST = 5.5 * 3600e3;

/* ---------------------------------------------------------------------------
   The order code
   ---------------------------------------------------------------------------
   Q-2609-01 — Q, the year and the month, then this order's place in that
   month, counted from one and starting again each month. Short enough to read
   down a telephone.

   Codes made before this change, QALA-2609-4471 and the like, are still real
   orders sitting in the book, so everything that takes a code accepts both. */
const REF_NEW = /^Q-\d{4}-\d{2,4}$/;
const REF_OLD = /^QALA-\d{4}-\d{4}$/;
const isRef = r => REF_NEW.test(r) || REF_OLD.test(r);

/* Dated by the shop's day, so an order taken at half past midnight belongs to
   the month the shop thinks it does. */
const monthStamp = () => {
  const d = new Date(Date.now() + IST);
  return String(d.getUTCFullYear()).slice(2) + String(d.getUTCMonth() + 1).padStart(2, "0");
};

/* The next number for this month. Read, not held: two orders arriving in the
   same moment are both told the same number, and the insert settles which one
   actually gets it — the caller tries again with what is free by then.
   Ordered by length first so that Q-2609-100 comes after Q-2609-99. */
async function nextRef(env) {
  const stamp = monthStamp();
  const row = await env.DB.prepare(
    "SELECT ref FROM orders WHERE ref LIKE ? ORDER BY LENGTH(ref) DESC, ref DESC LIMIT 1"
  ).bind(`Q-${stamp}-%`).first();
  const last = row ? parseInt(String(row.ref).split("-")[2], 10) : 0;
  return `Q-${stamp}-${String((Number.isFinite(last) ? last : 0) + 1).padStart(2, "0")}`;
}

/* Did that write actually put a row in? INSERT OR IGNORE says nothing out
   loud when the code was taken, so the count of changed rows is the answer. */
const didWrite = res => !(res && res.meta && typeof res.meta.changes === "number")
                        || res.meta.changes > 0;
function dayStart(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(text || ""))) return null;
  const t = Date.parse(text + "T00:00:00Z");
  return Number.isFinite(t) ? new Date(t - IST).toISOString() : null;
}
function dayEnd(text) {
  const start = dayStart(text);
  return start ? new Date(Date.parse(start) + 24 * 3600e3 - 1).toISOString() : null;
}

/* Midnight in Indian time, this many days back — because a day in the book is
   the shop's day, not a UTC one, and "yesterday" has to mean what she means. */
function istMidnight(daysBack) {
  const ist = new Date(Date.now() + 5.5 * 3600e3);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - daysBack * 24 * 3600e3 - 5.5 * 3600e3).toISOString();
}
const justBefore = iso => new Date(Date.parse(iso) - 1).toISOString();

/* The stretches of time the book offers, counted in whole days: "last 3 days"
   is today and the two before it, not seventy-two hours. Worked out here so
   the list, the counts and the CSV all agree with what is on screen. */
function span(range) {
  switch (range) {
    case "today":     return {from: istMidnight(0),  upto: null};
    case "yesterday": return {from: istMidnight(1),  upto: justBefore(istMidnight(0))};
    case "3d":        return {from: istMidnight(2),  upto: null};
    case "7d":        return {from: istMidnight(6),  upto: null};
    case "30d":       return {from: istMidnight(29), upto: null};
    default:          return {from: null, upto: null};   /* everything */
  }
}

/* D1 answers at most 100 values in one query. A long list (the Sent tab holds
   well over a hundred orders) is therefore asked about in slices and the
   answers put back together; one query for all of them fails outright, and
   the catch around it would quietly report every order as having nothing. */
async function rowsWhereIn(env, sql, values) {
  const parts = [];
  for (let i = 0; i < values.length; i += 90) parts.push(values.slice(i, i + 90));
  const answers = await Promise.all(parts.map(part =>
    env.DB.prepare(sql.replace("{IN}", part.map(() => "?").join(","))).bind(...part).all()));
  return answers.flatMap(a => a.results || []);
}

async function listOrders(env, url, who) {
  const status = url.searchParams.get("status") || "";
  const q      = (url.searchParams.get("q") || "").trim();
  const range  = url.searchParams.get("range") || "all";

  /* Two picked days win over the presets, and either one alone is fine —
     "from the 12th" and "up to the 18th" are both reasonable things to ask. */
  const pickedFrom = dayStart(url.searchParams.get("from"));
  const pickedTo   = dayEnd(url.searchParams.get("to"));
  const picked     = !!(pickedFrom || pickedTo);
  const preset = span(range);
  const from = picked ? pickedFrom : preset.from;
  const upto = picked ? pickedTo   : preset.upto;
  const limit  = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "200", 10) || 200, 1), 1000);

  let sql = "SELECT * FROM orders", where = [], bind = [];
  /* Everything means everything still wanting something done to it, so three
     states are left out of it and seen only by asking for them by name:
     "deleted" is a bin rather than a state an order passes through, "sent" is
     out of the door, and "cancelled" is not going to happen. What is left is
     the work. */
  if (status && status !== "all") {
    where.push("status = ?"); bind.push(status);
  } else {
    where.push(`status NOT IN (${RESTING.map(() => "?").join(",")})`);
    bind.push(...RESTING);
  }
  if (from) { where.push("placed_at >= ?"); bind.push(from); }
  if (upto) { where.push("placed_at <= ?"); bind.push(upto); }
  await resellerColumns(env);
  if (q) {
    where.push("(ref LIKE ? OR name LIKE ? OR phone LIKE ? OR reseller LIKE ?)");
    const like = "%" + q.replace(/[%_]/g, "") + "%";
    bind.push(like, like, like, like);
  }
  if (where.length) sql += " WHERE " + where.join(" AND ");
  sql += " ORDER BY placed_at DESC LIMIT ?";
  bind.push(limit);

  const timing = [["start", Date.now()]];
  const {results} = await env.DB.prepare(sql).bind(...bind).all();
  const rows = (results || []).map(r => ({...r, items: safeItems(r.items)}));
  timing.push(["orders", Date.now()]);

  if (url.searchParams.get("format") === "csv") {
    return new Response(toCsv(rows), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="qala-orders-${new Date().toISOString().slice(0, 10)}.csv"`,
        "cache-control": "no-store"
      }
    });
  }

  /* Everything else the list needs is asked for AT ONCE, not one after the
     other (10 Dec 2026). Each question to D1 is a round trip from wherever
     Cloudflare runs this to wherever the database lives; done in a row, six of
     them took the order book ~10 s to open. None depends on another. */
  const refs = rows.map(r => r.ref);
  const cWhere = [], cBind = [];
  if (from) { cWhere.push("placed_at >= ?"); cBind.push(from); }
  if (upto) { cWhere.push("placed_at <= ?"); cBind.push(upto); }
  const pins = [...new Set(rows.map(r => r.pincode).filter(Boolean))];
  const soft = p => p.then(v => v, () => null);       // a missing table answers null, never breaks the list
  const [counts, notes, tiedRows, shotRows, pinRows] = await Promise.all([
    /* Counted over the same stretch of time, so the tabs match the list. */
    env.DB.prepare(
      "SELECT status, COUNT(*) AS n FROM orders"
      + (cWhere.length ? " WHERE " + cWhere.join(" AND ") : "")
      + " GROUP BY status"
    ).bind(...cBind).all(),
    /* Which of these carry a recording. */
    soft(rowsWhereIn(env, "SELECT ref FROM order_notes WHERE ref IN ({IN})", refs)),
    /* Which parcels are tied to each order. */
    soft(rowsWhereIn(env, "SELECT awb, ref, status, done, by_hand FROM parcels WHERE ref IN ({IN})", refs)),
    /* How many photographs each one carries. */
    soft(rowsWhereIn(env, "SELECT ref, COUNT(*) AS n FROM order_shots WHERE ref IN ({IN}) GROUP BY ref", refs)),
    /* What we already know about the courier for these pincodes — never
       somebody else's website, so the list never waits on one. */
    pins.length ? soft(rowsWhereIn(env, "SELECT pin, body FROM pincodes WHERE pin IN ({IN})", pins)) : Promise.resolve([])
  ]);
  timing.push(["lookups", Date.now()]);

  /* The Everything tab counts what Everything shows, so the bin is not in it.
     The bin's own tab counts itself, from the same rows. */
  const rows2 = counts.results || [];
  const binned = (rows2.find(r => r.status === "deleted") || {}).n || 0;

  const heard = new Set((notes || []).map(r => r.ref));
  rows.forEach(r => { r.voice = heard.has(r.ref); });

  /* So the book can say at a glance whether a sent order has its tracking
     number on it yet. */
  const tied = new Map();
  for (const p of tiedRows || []) {
    if (!tied.has(p.ref)) tied.set(p.ref, []);
    tied.get(p.ref).push({awb: p.awb, carrier: carrierOf(p.awb), link: trackLink(p.awb),
      status: p.by_hand ? "Delivered" : (p.status || ""), done: !!p.done});
  }
  rows.forEach(r => { r.parcels = tied.get(r.ref) || []; });

  /* No order_shots table yet: fall back on the one photo the row remembers. */
  const many = new Map((shotRows || []).map(r => [r.ref, r.n]));
  rows.forEach(r => { r.shots = many.get(r.ref) || (r.photo ? 1 : 0); });

  /* Whether the usual courier goes to each address — matched against the full
     address, not just the pincode, because one pincode can hold both a lane
     they serve and one they skip. A pincode never looked up has no answer. */
  try {
    const known = new Map((pinRows || []).map(r => [r.pin, keptOut(r)]));
    rows.forEach(r => {
      const kept = known.get(r.pincode);
      if (kept) r.anjani = courierSays(r.address || "", kept);
    });
  } catch (e) { /* nothing is answered */ }

  /* And the shop has the last word. Set by hand, it overrules the reading —
     and says so, so nobody wonders why the lane names disagree with it. */
  rows.forEach(r => {
    if (r.anjani_set === "yes" || r.anjani_set === "no")
      r.anjani = {verdict: r.anjani_set, byhand: true,
                  why: "set by hand in the order book"};
  });

  /* How long each part took, readable in the browser's network panel
     (Server-Timing), to see whether the database or the line is slow. */
  const st = timing.slice(1).map(([k, t], i) => `${k};dur=${t - timing[i][1]}`).join(", ");
  return json({ok: true, you: who, orders: rows, counts: rows2, binned,
                range: picked ? "picked" : range}, 200, {"server-timing": st});
}

async function updateOrder(request, env, who = "") {
  let b;
  try { b = await request.json(); } catch { return json({ok: false, why: "bad body"}, 400); }

  const ref = String(b.ref || "");
  if (!isRef(ref)) return json({ok: false, why: "ref"}, 400);

  const was = await env.DB.prepare("SELECT * FROM orders WHERE ref = ?").bind(ref).first();
  if (!was) return json({ok: false, why: "not found"}, 404);

  /* Gone for good. Deliberately only possible on an order already sitting in
     the bin: one tap can never take a live order off the books, and the row
     you are about to lose has been out of your way for a while first. */
  if (b.purge === true) {
    if (was.status !== "deleted")
      return json({ok: false, why: "Move it to Deleted first, then it can be removed for good."}, 400);
    try { await env.DB.prepare("DELETE FROM order_shots WHERE ref = ?").bind(ref).run(); }
    catch (e) { /* no photographs table on an older book, which is fine */ }
    try { await env.DB.prepare("DELETE FROM order_photos WHERE ref = ?").bind(ref).run(); }
    catch (e) { /* no photographs table on an older book, which is fine */ }
    try { await env.DB.prepare("DELETE FROM order_notes WHERE ref = ?").bind(ref).run(); }
    catch (e) { /* likewise for recordings */ }
    await env.DB.prepare("DELETE FROM orders WHERE ref = ?").bind(ref).run();
    return json({ok: true, purged: ref});
  }

  const allowed = ["new", "confirmed", "sent", "done", "cancelled", "deleted"];
  const sets = [], bind = [];
  if (b.status != null) {
    if (!allowed.includes(b.status)) return json({ok: false, why: "status"}, 400);
    sets.push("status = ?"); bind.push(b.status);
  }
  if (b.note != null) { sets.push("note = ?"); bind.push(String(b.note).slice(0, 500)); }

  /* ---------------------------------------------------------------------
     An instruction on the order — the shop's own words, not the customer's.

     "Pack the thushi separately." "Ring before the van goes." "Her sister is
     collecting." The sort of thing that is currently said once across the
     counter and forgotten by the time the parcel is taped.

     Deliberately separate from `note`, which is what the customer wrote and
     must never be typed over. This one is optional, overwritten rather than
     added to, and stamped with who last touched it so that three people
     sharing one book can tell whose instruction it is.

     An empty box clears it, and clears the stamp with it — an instruction
     that has been rubbed out should not leave a signature behind. */
  if (b.memo != null) {
    const memo = String(b.memo).replace(/\r\n/g, "\n").trim().slice(0, 1000);
    sets.push("memo = ?", "memo_by = ?", "memo_at = ?");
    bind.push(memo, memo ? who : "", memo ? new Date().toISOString() : "");
  }

  /* How she is paying, put right afterwards: she rang and said she would
     rather come and collect it, or pay online instead of cash at the door.
     Money already taken online cannot be talked out of — that one is settled. */
  let newPay = null;
  if (b.pay != null) {
    const pay = String(b.pay);
    if (!["online", "shop", "cod"].includes(pay))
      return json({ok: false, why: "That is not a way of paying."}, 400);
    if (was.pay_state === "paid" && pay !== "online")
      return json({ok: false, why: "This one is already paid online."}, 400);
    newPay = pay;
    sets.push("pay = ?"); bind.push(pay);
  }
  /* The shop overruling the courier check.

     The lookup reads their lane list, and their lane list is shorthand. When
     the shop rings the branch and is told "yes we go to Shiravane", that
     answer beats anything worked out from a list of names. "" hands the order
     back to the automatic reading. */
  /* Marking an order as a reseller's, or taking the mark off ("" clears it). */
  if (b.reseller != null) {
    await resellerColumns(env);
    const name = resellerName(b.reseller);
    const phone = name ? resellerPhone(b.reseller_phone) : "";
    if (name && String(b.reseller_phone || "").replace(/\D/g, "") && !phone)
      return json({ok: false, why: "The reseller's phone number does not look right."}, 400);
    sets.push("reseller = ?", "reseller_phone = ?"); bind.push(name, phone);
  }
  if (b.anjani != null) {
    const a = String(b.anjani);
    if (!["", "yes", "no"].includes(a)) return json({ok: false, why: "anjani"}, 400);
    /* Stored as anjani_set, not anjani: SELECT * puts every column on the row,
       and the worked-out verdict is written to r.anjani a moment later. Two
       different things must not share a name. */
    sets.push("anjani_set = ?"); bind.push(a);
  }

  /* Her address, put right afterwards: she messaged a new flat number, a
     landmark, or the right pincode. Same rules as when the order came in —
     a full address and a six-digit pincode — except on an order she is
     collecting at the shop, which needs neither. (30 Oct 2026.) */
  if (b.address != null || b.pincode != null) {
    const pickup = (newPay || was.pay) === "shop";
    if (b.address != null) {
      const addr = String(b.address).replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").trim().slice(0, 400);
      if (!pickup && addr.length < 12)
        return json({ok: false, why: "That address looks too short — give the full address."}, 400);
      sets.push("address = ?"); bind.push(addr);
    }
    if (b.pincode != null) {
      const pin = String(b.pincode).replace(/\D/g, "");
      if (!(pickup && pin === "") && !/^[1-9][0-9]{5}$/.test(pin))
        return json({ok: false, why: "A pincode is six digits."}, 400);
      sets.push("pincode = ?"); bind.push(pin);
    }
  }

  if (b.poth != null) {
    const p = String(b.poth).trim();
    if (p && !POTH.includes(p)) return json({ok: false, why: "poth"}, 400);
    sets.push("poth = ?"); bind.push(p);
  }

  /* The length of each piece on the order, when the pieces carry their own.

     An order placed on the website gives every piece its own length, and the
     order-level poth above is then left empty — so without this there was no
     way to change a length at all on exactly the orders that have one. She
     rings and says 34 not 36; this is where that gets recorded.

     Sent as a list the same length as the order's own, so there is no
     argument about which piece is which. An empty string means "not settled
     yet", which is a real answer and allowed. */
  if (b.sizes != null) {
    const was2 = safeItems(was.items);
    if (!Array.isArray(b.sizes) || b.sizes.length !== was2.length)
      return json({ok: false, why: "That is not a length for every piece on this order."}, 400);
    const sizes = b.sizes.map(x => String(x == null ? "" : x).trim());
    if (sizes.some(x => x && !POTH.includes(x)))
      return json({ok: false, why: "That is not a poth length we make."}, 400);
    const now2 = was2.map((l, i) => {
      const line = {...l};
      if (sizes[i]) line.size = sizes[i]; else delete line.size;
      return line;
    });
    sets.push("items = ?"); bind.push(JSON.stringify(now2));
  }

  /* ---------------------------------------------------------------------
     The pieces themselves, changed by the shop (31 Oct 2026): one taken off,
     another added, a quantity changed — she rang and changed her mind.

     Sent as the whole list of pieces the order should now hold (the offer
     line is the shop's to work out, never sent). A piece already on the
     order keeps the price she agreed; a piece added now comes in at today's
     price, its own offer included. Anything added beyond what was on the
     order must still be in stock. Then the money is worked out again exactly
     as for a new website order — multi-piece offer, shipping, cash on
     delivery. An order taken on WhatsApp keeps its own shipping and simply
     adds up its lines. An order already paid online cannot be changed here:
     the money taken would no longer match. */
  if (b.items != null) {
    if (b.sizes != null || b.pay != null || b.price != null)
      return json({ok: false, why: "Change the pieces on their own, then the rest."}, 400);
    if (was.pay_state === "paid")
      return json({ok: false, why: "This one is already paid online — its pieces can't be changed here."}, 400);
    if (!Array.isArray(b.items) || !b.items.length)
      return json({ok: false, why: "An order needs at least one piece. To drop the whole order, cancel it."}, 400);
    if (b.items.length > MAX_ITEMS)
      return json({ok: false, why: "That is more pieces than one order can hold."}, 400);

    await howManyMade(env);
    const oldCoupon = safeItems(was.items).find(isCouponLine);
    const old = safeItems(was.items).filter(l => l && l.code !== OFFER.code && !isCouponLine(l));
    const oldQty = {};
    for (const l of old) oldQty[l.code] = (oldQty[l.code] || 0) + (Number(l.qty) || 1);

    const lines = [];
    for (const raw of b.items) {
      const code  = String((raw && raw.code) || "").trim().toUpperCase().slice(0, 64);
      const qty   = Math.floor(Number(raw && raw.qty));
      const size  = String((raw && raw.size) || "").trim();
      const color = String((raw && raw.color) || "").trim().slice(0, 40);
      if (!code || !Number.isFinite(qty) || qty < 1 || qty > 50)
        return json({ok: false, why: "Each piece needs a quantity from 1 to 50."}, 400);
      if (size && !POTH.includes(size)) return json({ok: false, why: "That is not a poth length we make."}, 400);
      /* A price the shop typed for this piece (3 Dec 2026) — agreed with her on
         WhatsApp, a different design, a discount. Empty means: keep the price
         already on the order, or today's price for a piece added now. */
      const typed = raw && raw.price != null && String(raw.price).trim() !== "" ? Math.floor(Number(raw.price)) : null;
      if (typed != null && (!Number.isFinite(typed) || typed < 0 || typed > 5000000))
        return json({ok: false, why: "That is not a price."}, 400);
      const before = old.find(l => l.code === code && (l.color || "") === color) || old.find(l => l.code === code);
      const piece  = PIECE_OF[code];
      if (!before && !piece) return json({ok: false, why: `There is no piece ${code} in the shop.`}, 400);
      let line;
      if (before) line = {...before, qty};
      else {
        const live  = offerLive(piece.offer);
        const price = live ? offPrice(piece.price, piece.offer.pct) : piece.price;
        line = {code, title: String((raw && raw.title) || "").trim().slice(0, 120) || code, qty, price};
        if (live && price < piece.price) { line.was = piece.price; line.off = piece.offer.pct; }
      }
      if (size) line.size = size; else delete line.size;
      if (color) line.color = color; else delete line.color;
      if (typed != null && typed !== line.price) {
        /* Still below the piece's regular price: keep showing it as a saving
           off that price. Otherwise it is simply the price now. */
        const mrp = Number(line.was) || (piece && piece.price) || 0;
        line.price = typed;
        if (mrp && typed < mrp) { line.was = mrp; line.off = Math.round((mrp - typed) / mrp * 100); }
        else { delete line.was; delete line.off; }
        line.byShop = 1;
      }
      lines.push(line);
    }
    if (!(await colorsAllowed(env, lines)))
      return json({ok: false, why: "That colour is not one this piece comes in."}, 400);

    /* Only what is added beyond the order's own pieces needs to be free —
       what it already held is already counted against the shop. */
    const taken = await takenNow(env);
    const want = {};
    for (const l of lines) want[l.code] = (want[l.code] || 0) + l.qty;
    for (const [code, n] of Object.entries(want)) {
      if (!(code in MADE)) continue;
      const extra = n - (oldQty[code] || 0);
      if (extra <= 0) continue;
      const left = Math.max(0, MADE[code] - (taken[code] || 0));
      if (extra > left)
        return json({ok: false, why: left ? `Only ${left} more of ${code} left.` : `${code} is sold out.`}, 409);
    }

    const site = (was.source || "site") === "site";
    const o = {items: lines, pay: was.pay, cod_fee: 0, pincode: was.pincode, address: was.address};
    o.goods = lines.reduce((a, l) => a + l.price * l.qty, 0);
    if (site) {
      o.shipping = was.pay === "shop" ? 0 : (o.goods >= SHIP_FREE_OVER ? 0 : SHIP_FLAT) + awayFee(o);
      o.cod_fee  = was.pay === "cod" ? COD_EXTRA : 0;
      o.total    = o.goods + o.shipping + o.cod_fee;
      applyOffer(o);
      /* The coupon she used is kept, worked out again on the new pieces by
         the rule written on its own line — whatever the coupon book says
         today, she was promised what it said then. */
      if (oldCoupon) reapplyCoupon(o, oldCoupon);
      if (o.offerLine) o.items.push(o.offerLine);
      if (o.couponLine) o.items.push(o.couponLine);
    } else {
      o.shipping = Number(was.shipping) || 0;
      o.cod_fee  = Number(was.cod_fee) || 0;
      o.total    = o.goods + o.shipping + o.cod_fee;
    }
    sets.push("items = ?", "goods = ?", "shipping = ?", "cod_fee = ?", "total = ?");
    bind.push(JSON.stringify(o.items), o.goods, o.shipping, o.cod_fee, o.total);
  }

  /* Filling in the price the shop agreed in the chat.
     Only ever on an order that did not come through the website — a customer
     who saw a price on the shop must not have it changed underneath her. */
  if (b.price != null) {
    if ((was.source || "site") === "site")
      return json({ok: false, why: "A website order keeps the price the customer saw."}, 400);
    const price = Math.floor(Number(b.price));
    if (!Number.isFinite(price) || price < 0 || price > 5000000)
      return json({ok: false, why: "That is not a price."}, 400);
    sets.push("goods = ?", "total = ?"); bind.push(price, price);
    /* Carry it onto the piece as well, so the card does not contradict itself. */
    const items = safeItems(was.items);
    if (items.length === 1) {
      items[0].price = price;
      sets.push("items = ?"); bind.push(JSON.stringify(items));
    }
  }

  /* On a website order the money follows the way of paying: collecting at the
     shop pays no shipping, cash on delivery costs extra. It is worked out here
     from the goods already on the row, never from anything the browser sent.
     An order taken on WhatsApp has one agreed price with nothing added to it,
     so there changing how she pays changes only the word. */
  if (newPay && (was.source || "site") === "site") {
    const goods    = Number(was.goods) || 0;
    /* An order that earned the buy-2 offer keeps its free shipping. */
    const offered  = safeItems(was.items).some(l => l && l.code === OFFER.code);
    /* Free shipping is judged on the pieces before a coupon, as at checkout. */
    const beforeCoupon = goods + safeItems(was.items).filter(isCouponLine)
      .reduce((a, l) => a - (Number(l.price) || 0), 0);
    const shipping = newPay === "shop" ? 0
      : (offered ? 0 : (beforeCoupon >= SHIP_FREE_OVER ? 0 : SHIP_FLAT)) + (isAway(newPay, was.pincode, was.address) ? OUT_STATE_FEE : 0);
    const cod_fee  = newPay === "cod" ? COD_EXTRA : 0;
    sets.push("shipping = ?", "cod_fee = ?", "total = ?");
    bind.push(shipping, cod_fee, goods + shipping + cod_fee);
  }

  /* The photographs, added or replaced or taken away afterwards. An empty
     list means remove them. `photo` on its own is still understood, so an
     older page sending one picture goes on working. */
  const shots = cleanShots(b.photos != null ? b.photos : b.photo);
  if (shots && shots.error) return json({ok: false, why: shots.error}, 400);

  /* One picture more, or one taken away, without sending the whole set again
     (30 Nov 2026). photos_add: pictures to put after the ones already there.
     photo_drop: the number (from 0) of the one to remove; the rest move up. */
  const adding = b.photos_add != null ? cleanShots(b.photos_add) : null;
  if (adding && adding.error) return json({ok: false, why: adding.error}, 400);
  const dropAt = b.photo_drop != null ? Math.floor(Number(b.photo_drop)) : null;
  if (dropAt != null && !(dropAt >= 0 && dropAt < MAX_SHOTS)) return json({ok: false, why: "Which picture?"}, 400);
  const picking = (adding && adding.length) || dropAt != null;

  if (!sets.length && !shots && !picking) return json({ok: false, why: "nothing to change"}, 400);

  if (picking && !shots) {
    try {
      /* An order from before several pictures were allowed keeps its one in
         the old table. Move it across first, or adding would lose it. */
      let have = await env.DB.prepare("SELECT COUNT(*) AS n FROM order_shots WHERE ref = ?").bind(ref).first();
      have = have ? Number(have.n) || 0 : 0;
      if (!have) {
        let old = null;
        try { old = await env.DB.prepare("SELECT mime, data FROM order_photos WHERE ref = ?").bind(ref).first(); } catch (e) {}
        if (old) {
          await env.DB.prepare("INSERT INTO order_shots (ref, n, mime, data) VALUES (?,0,?,?)").bind(ref, old.mime, old.data).run();
          try { await env.DB.prepare("DELETE FROM order_photos WHERE ref = ?").bind(ref).run(); } catch (e) {}
          have = 1;
        }
      }
      if (dropAt != null) {
        if (dropAt >= have) return json({ok: false, why: "That picture is already gone. Refresh the page."}, 409);
        await env.DB.prepare("DELETE FROM order_shots WHERE ref = ? AND n = ?").bind(ref, dropAt).run();
        /* One at a time, lowest first, so no two ever share a number. */
        for (let n = dropAt + 1; n < have; n++)
          await env.DB.prepare("UPDATE order_shots SET n = ? WHERE ref = ? AND n = ?").bind(n - 1, ref, n).run();
        have -= 1;
      }
      if (adding && adding.length) {
        if (have + adding.length > MAX_SHOTS)
          return json({ok: false, why: `An order holds ${MAX_SHOTS} pictures. This one has ${have}, so ${MAX_SHOTS - have} more fit.`}, 400);
        for (let i = 0; i < adding.length; i++)
          await env.DB.prepare("INSERT INTO order_shots (ref, n, mime, data) VALUES (?,?,?,?)")
            .bind(ref, have + i, adding[i].mime, adding[i].data).run();
        have += adding.length;
      }
      const first = have ? await env.DB.prepare("SELECT mime FROM order_shots WHERE ref = ? AND n = 0").bind(ref).first() : null;
      sets.push("photo = ?"); bind.push(first ? first.mime : "");
    } catch (e) {
      return json({ok: false, why: "The pictures could not be saved: " + String((e && e.message) || e)}, 500);
    }
  }

  if (shots) {
    try {
      await keepShots(env, ref, shots);
      /* The old single-photo row would otherwise still be found and shown. */
      try { await env.DB.prepare("DELETE FROM order_photos WHERE ref = ?").bind(ref).run(); }
      catch (e) { /* that table may not exist at all, which is fine */ }
    } catch {
      return json({ok: false, why: "The order book has no order_shots table yet. "
        + "Paste schema.sql into the D1 console again."}, 500);
    }
    sets.push("photo = ?"); bind.push(shots.length ? shots[0].mime : "");
  }

  sets.push("updated_at = ?"); bind.push(new Date().toISOString());
  bind.push(ref);

  /* The write itself, with its own net under it.

     Everything in this file runs inside one big try/catch that falls back to
     serving the website, so that a bug can never take the shop down. That is
     right for a page and wrong for an API: a database error here would come
     back to the order book as a page of HTML, and the only thing the browser
     could say about it was that "<!DOCTYPE" is not valid JSON — which tells
     whoever is standing at the counter precisely nothing.

     The commonest cause by far is a column this code knows about and the
     database does not, because an ALTER TABLE has not been run yet. So it is
     caught here and named. */
  try {
    await env.DB.prepare(`UPDATE orders SET ${sets.join(", ")} WHERE ref = ?`).bind(...bind).run();
  } catch (err) {
    const said = String((err && err.message) || err);
    const missing = /no such column:?\s*(\w+)/i.exec(said);
    return json({ok: false, why: missing
      ? `The order book is asking for a column the database does not have yet — ${missing[1]}. `
        + `Run the ALTER TABLE line for it in the D1 console, then try again.`
      : `The order book could not write that: ${said}`}, 500);
  }
  const row = await env.DB.prepare("SELECT * FROM orders WHERE ref = ?").bind(ref).first();
  if (!row) return json({ok: false, why: "not found"}, 404);
  return json({ok: true, order: {...row, items: safeItems(row.items)}});
}

const safeItems = s => { try { return JSON.parse(s) || []; } catch { return []; } };

function toCsv(rows) {
  const head = ["ref", "placed_at", "status", "came_from", "name", "phone", "pincode", "address",
                "pay", "poth", "pieces", "goods", "shipping", "cod_fee", "total", "note", "instruction", "instruction_by"];
  const cell = v => {
    const s = v == null ? "" : String(v);
    /* A leading =, +, - or @ is how a spreadsheet gets tricked into running
       something. Prefix it so Excel treats the cell as plain text. */
    const safe = /^[=+\-@]/.test(s) ? "'" + s : s;
    return /[",\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
  };
  const line = r => [
    r.ref, r.placed_at, r.status, SOURCENAME[r.source] || r.source || "the website",
    r.name, "'" + r.phone, r.pincode, r.address, r.pay,
    r.poth ? r.poth + " in" : "",
    r.items.map(i => `${i.code} x${i.qty}`).join(" | "),
    r.goods, r.shipping, r.cod_fee, r.total, r.note, r.memo, r.memo_by
  ].map(cell).join(",");
  return "﻿" + [head.join(","), ...rows.map(line)].join("\r\n");
}

/* ===========================================================================
   An order that did not come through the website
   ===========================================================================
   Most of the shop's orders are agreed in a chat. A photograph arrives on
   WhatsApp or Instagram, a length is settled, a price is agreed, and that is
   the whole order — living in the chat and nowhere else, until it is time to
   pack and somebody has to scroll back through a month of messages.

   This puts those in the same book as the website's, marked with where they
   came from, so one list is the whole day's work. Two things make an office
   order different:

     1. Nobody outside can make one. It is behind the same sign-in as the
        order book, and the price is whatever the shop types.
     2. It does not touch how many are left on the website, because the piece
        was already set aside by hand when the chat was answered.
*/
/* ===========================================================================
   Reseller orders (30 Nov 2026)
   ===========================================================================
   Some people resell the shop's pieces to their own customers. The shop enters
   the order under the END customer's name and address, and marks whose order
   it is: `reseller` (their name) and `reseller_phone`. The order book greys it
   out with a flag, and its parcel label prints plain — no Qala logo, no
   maroon-and-gold border — with the reseller as the sender, so the parcel
   reaches their customer as theirs.

   Two columns added to orders the first time they are needed. ALTER TABLE has
   no "if missing", so it is simply tried and "duplicate column" ignored. */
let RESELLER_READY = false;
async function resellerColumns(env) {
  if (RESELLER_READY || !env.DB) return;
  for (const sql of ["ALTER TABLE orders ADD COLUMN reseller TEXT DEFAULT ''",
                     "ALTER TABLE orders ADD COLUMN reseller_phone TEXT DEFAULT ''"]) {
    try { await env.DB.prepare(sql).run(); } catch (e) { /* already there */ }
  }
  RESELLER_READY = true;
}
const resellerName  = v => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, 60);
const resellerPhone = v => { const d = String(v == null ? "" : v).replace(/\D/g, "").slice(-10); return /^[6-9]\d{9}$/.test(d) ? d : ""; };

async function newOrder(request, env) {
  const who = await whoGoes(request, env);
  if (!who.ok) return json({ok: false, login: true, why: who.why}, 401);
  if (!env.DB)  return json({ok: false, why: "The DB binding is not attached to this project yet."}, 503);

  let body;
  try { body = await request.json(); }
  catch { return json({ok: false, why: "bad body"}, 400); }

  const o = cleanOffline(body);
  if (o.error) return json({ok: false, why: o.error}, 400);

  /* A code nobody else has, in the website's own shape, so that everything
     which reads the book afterwards — the status buttons, the CSV — treats
     an office order exactly like any other. */
  let ref = "", failed = null;
  for (let i = 0; i < 6 && !ref; i++) {
    const t = await nextRef(env);
    try {
      const res = await env.DB.prepare(
        `INSERT OR IGNORE INTO orders
         (ref, placed_at, name, phone, pincode, address, pay, poth, items,
          goods, shipping, cod_fee, total, status, note, source, photo, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,0,0,?,'new',?,?,?,?)`
      ).bind(t, o.placed_at, o.name, o.phone, o.pincode, o.address, o.pay, o.poth,
             JSON.stringify(o.items), o.goods, o.total, o.note, o.source, o.mime, o.placed_at).run();
      if (didWrite(res)) ref = t;
    } catch (err) { failed = err; break; }
  }
  if (failed) return json({ok: false, why: "The order book has not been given its newer columns yet. "
    + "Run the three ALTER TABLE lines at the bottom of schema.sql, then try again."}, 500);
  if (!ref) return json({ok: false, why: "Could not make an order code. Try once more."}, 503);

  if (o.reseller) {
    await resellerColumns(env);
    try {
      await env.DB.prepare("UPDATE orders SET reseller = ?, reseller_phone = ? WHERE ref = ?")
        .bind(o.reseller, o.reseller_phone, ref).run();
    } catch (e) {
      return json({ok: true, ref, photo: false, warn: "The order is saved, but it could not be marked as a reseller order. Mark it from the order book."});
    }
  }

  /* The picture is kept in a table of its own, so listing the book never drags
     photographs along, and a picture that will not save never costs the order. */
  let kept = false;
  if (o.shots && o.shots.length) {
    try { await keepShots(env, ref, o.shots); kept = true; }
    catch { kept = false; }
    if (!kept) {
      try { await env.DB.prepare("UPDATE orders SET photo = '' WHERE ref = ?").bind(ref).run(); }
      catch { /* the order is saved either way, which is the part that matters */ }
    }
  }

  return json({ok: true, ref, photo: kept,
    warn: o.mime && !kept ? "The order is saved, but the picture would not go in." : ""});
}

/* ===========================================================================
   The details she fills in herself
   ===========================================================================
   The other half of the same idea. Instead of the shop typing her address out
   of a chat, the shop sends her a link — theqalashree.com/order/ — and she
   fills in her own name, number, address and length. The photograph and the
   price stay with the shop, because those are the shop's to decide.

   This one IS open to the whole internet, so it is treated exactly like the
   website's own order form: everything rebuilt from scratch, the same flood
   guards, and no price of any kind accepted from the browser.
*/
async function chatOrder(request, env) {
  if (!env.DB) return json({ok: false, stored: false, why: "no database"}, 200);

  let body;
  try { body = await request.json(); }
  catch { return json({ok: false, why: "bad body"}, 400); }

  const o = cleanChat(body);
  if (o.error) return json({ok: false, why: o.error}, 400);

  /* The same two counts the website's form does. */
  const dayAgo    = new Date(Date.now() - 24 * 3600e3).toISOString();
  const minuteAgo = new Date(Date.now() - 60e3).toISOString();
  try {
    const mine = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM orders WHERE phone = ? AND placed_at > ?"
    ).bind(o.phone, dayAgo).first();
    if (mine && mine.n >= MAX_PER_PHONE_PER_DAY)
      return json({ok: false, why: "You have sent this a few times today already. "
        + "Message us on WhatsApp and we will sort it out there."}, 429);

    const all = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM orders WHERE placed_at > ?"
    ).bind(minuteAgo).first();
    if (all && all.n >= MAX_PER_MINUTE)
      return json({ok: false, why: "We are a little busy. Try again in a minute."}, 429);
  } catch { /* a count that will not run is no reason to lose her address */ }

  let ref = "", failed = null;
  for (let i = 0; i < 6 && !ref; i++) {
    const t = await nextRef(env);
    try {
      const res = await env.DB.prepare(
        `INSERT OR IGNORE INTO orders
         (ref, placed_at, name, phone, pincode, address, pay, poth, items,
          goods, shipping, cod_fee, total, status, note, source, photo, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,0,0,0,0,'new',?,?,?,?)`
      ).bind(t, o.placed_at, o.name, o.phone, o.pincode, o.address, o.pay, o.poth,
             JSON.stringify(o.items), o.note, o.source,
             o.shot && o.shot.length ? o.shot[0].mime : "", o.placed_at).run();
      if (didWrite(res)) ref = t;
    } catch (err) { failed = err; break; }
  }
  if (failed) return json({ok: false, why: "We could not save that just now. "
    + "Please send us your address on WhatsApp instead."}, 500);
  if (!ref) return json({ok: false, why: "Something went wrong here. Please message us."}, 503);

  /* Said on the order which link it came through, in the instruction box.
     Switched off 12 Dec 2026: the instruction box is now read aloud when an
     order opens, and only what the shop writes by hand belongs there.
     Change false to true to bring it back. */
  if (false && o.link) {
    const L = ORDER_LINKS[o.link];
    const memo = `Came through order link ${o.link}${L.who ? " (" + L.who + ")" : ""}`
      + ` — she was sent to WhatsApp ${L.wa.slice(0, 5)} ${L.wa.slice(5)}`;
    try {
      await env.DB.prepare("UPDATE orders SET memo = ?, memo_by = ?, memo_at = ? WHERE ref = ?")
        .bind(memo, "order link " + o.link, o.placed_at, ref).run();
    } catch (e) { /* the order itself is safe */ }
  }

  /* The picture goes in a table of its own, so listing the book never drags
     photographs along with it. If it will not save, the order still stands —
     her address is the part that matters, and the shop can ask for the picture
     again in the chat. */
  let kept = false;
  if (o.shot && o.shot.length) {
    try {
      await keepShots(env, ref, o.shot);
      kept = true;
    } catch (e) {
      try { await env.DB.prepare("UPDATE orders SET photo = '' WHERE ref = ?").bind(ref).run(); }
      catch (e2) { /* then the book simply shows no picture, which is honest */ }
    }
  }
  const heard = await keepVoice(env, ref, o.voice);

  return json({ok: true, ref, photo: kept, voice: heard});
}

/* What she is allowed to tell us, and nothing else. There is no price here on
   purpose — not an ignored one, not a hidden one. The book gets a zero until
   the shop types the figure it agreed with her. */
function cleanChat(b) {
  const s = (v, max) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);

  const name = s(b.name, 80);
  if (name.length < 2) return {error: "Please put in your name."};

  const phone = String(b.phone || "").replace(/\D/g, "").slice(-10);
  if (!/^[6-9]\d{9}$/.test(phone)) return {error: "That phone number does not look right."};

  const pincode = String(b.pin || "").replace(/\D/g, "").slice(0, 6);
  if (!/^\d{6}$/.test(pincode)) return {error: "A pincode is six digits."};

  const address = s(b.addr, 400);
  if (address.length < 12) return {error: "Please put in the whole address, so the parcel arrives."};

  const poth = s(b.poth, 4);
  if (poth && !POTH.includes(poth)) return {error: "That is not a length we make."};

  const pay = ["online", "shop", "cod"].includes(b.pay) ? b.pay : "online";

  /* Which chat she came from, carried in the link the shop sent her. Anything
     else, and we simply do not know. */
  const source = SOURCES.includes(b.source) ? b.source : "whatsapp";

  const want = s(b.want, 120);
  const note = s(b.note, 500);

  /* Which of the two order links she used, if any. Only ever 1 or 2. */
  const link = Object.prototype.hasOwnProperty.call(ORDER_LINKS, String(b.link || ""))
    ? String(b.link) : "";

  /* The picture she is holding: a screenshot from Instagram, or a photograph
     of something she was shown in a chat. It is the surest way of saying which
     piece she means — surer than any words she can find for it. Optional, and
     an unreadable one is refused rather than losing the whole order. */
  let shot = null;
  const many = cleanShots(b.photos != null ? b.photos : b.photo);
  if (many && many.error) return {error: many.error};
  shot = many && many.length ? many : null;

  /* Her own voice, for what a form cannot hold: which piece she means, how
     long she wants the poth, where the lane turns off. Optional. */
  const voice = cleanVoice(b.voice);
  if (voice && voice.error) return {error: voice.error};

  return {placed_at: new Date().toISOString(), name, phone, pincode, address, pay, poth,
          items: [Object.assign({code: "OFFLINE", title: want || "To be filled in by the shop",
                                 qty: 1, price: 0}, poth ? {size: poth} : {})],
          note, source, shot, voice, link};
}

/* Everything the office form can send, checked and rebuilt from scratch —
   the same treatment the public form gets. Signed in is not the same as
   careful, and a mistyped pincode is a parcel that goes nowhere. */
function cleanOffline(b) {
  const s = (v, max) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);

  const name = s(b.name, 80);
  if (name.length < 2) return {error: "Put in a name."};

  const phone = String(b.phone || "").replace(/\D/g, "").slice(-10);
  if (!/^[6-9]\d{9}$/.test(phone)) return {error: "That phone number does not look right."};

  const source = SOURCES.includes(b.source) ? b.source : "";
  if (!source) return {error: "Say where the order came from."};

  const pay = ["online", "shop", "cod"].includes(b.pay) ? b.pay : "online";

  const poth = s(b.poth, 4);
  if (poth && !POTH.includes(poth)) return {error: "That is not a length the shop offers."};

  const pickup  = pay === "shop";
  const pincode = pickup ? "" : String(b.pin || "").replace(/\D/g, "").slice(0, 6);
  const address = pickup ? "" : s(b.addr, 400);
  /* An address often arrives later in the same chat, so it is not demanded
     here — but half a pincode is worse than none. */
  if (pincode && !/^\d{6}$/.test(pincode)) return {error: "A pincode is six digits."};

  /* The price can wait. If it is not settled yet, the order goes in at nothing
     and the book shows it as "not set yet" until somebody types the figure. */
  const asked = String(b.price == null ? "" : b.price).trim();
  const price = asked === "" ? 0 : Math.floor(Number(b.price));
  if (!Number.isFinite(price) || price < 0 || price > 5000000)
    return {error: "That is not a price."};

  /* Optional: the code of a piece that is already on the website. When it is
     given, the order book shows that piece's photograph and links to it. */
  const code  = s(b.code, 64).toUpperCase().replace(/[^A-Z0-9_-]/g, "");
  const title = s(b.title, 120) || ("Piece from " + (SOURCENAME[source] || source));
  const note  = s(b.note, 500);

  const item = {code: code || "OFFLINE", title, qty: 1, price};
  if (poth) item.size = poth;

  /* The photographs, already shrunk in the browser to what a chat-sized
     picture becomes anyway. Only the three kinds a phone camera produces, and
     never more than a handful. A custom piece is agreed over several: the
     shape, the clasp, and whatever she was shown that started it. */
  const shots = cleanShots(b.photos != null ? b.photos : b.photo);
  if (shots && shots.error) return {error: shots.error};

  /* Whose order it is, when a reseller is selling it on to her. */
  const reseller = resellerName(b.reseller);
  const reseller_phone = reseller ? resellerPhone(b.reseller_phone) : "";

  return {placed_at: new Date().toISOString(), name, phone, pincode, address, pay, poth, reseller, reseller_phone,
          items: [item], goods: price, total: price, note, source,
          shots: shots || [], mime: shots && shots.length ? shots[0].mime : ""};
}

/* Handing a picture back. Never straight from the database to the internet —
   these are customers' own photographs, so the sign-in is checked first, and
   the browser is told plainly what the file is and not to guess. */
const EXT = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"};

async function photoOut(request, env, path) {
  const who = await whoGoes(request, env);
  if (!who.ok) return new Response("Sign in first.", {status: 401});
  if (!env.DB)  return new Response("No database.", {status: 503});

  /* /office/img/Q-2609-01     the first one
     /office/img/Q-2609-01/2   the third one, counting from nought
     The plain form is what pages written before this ask for, and it still
     answers, so nothing has to change at once. */
  const tail = decodeURIComponent(path.slice("/office/img/".length));
  const cut  = tail.lastIndexOf("/");
  const ref  = cut > 0 ? tail.slice(0, cut) : tail;
  const n    = cut > 0 ? parseInt(tail.slice(cut + 1), 10) : 0;
  if (!isRef(ref) || !Number.isInteger(n) || n < 0 || n >= MAX_SHOTS)
    return new Response("Not found", {status: 404});

  let row;
  try {
    row = await env.DB.prepare(
      "SELECT mime, data FROM order_shots WHERE ref = ? AND n = ?").bind(ref, n).first();
  } catch { row = null; }
  /* Nothing there: an order from before several were allowed keeps its one. */
  if (!row && n === 0) {
    try {
      row = await env.DB.prepare(
        "SELECT mime, data FROM order_photos WHERE ref = ?").bind(ref).first();
    } catch { row = null; }
  }
  if (!row || !EXT[row.mime]) return new Response("Not found", {status: 404});

  const bin = atob(row.data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);

  return new Response(bytes, {headers: {
    "content-type": row.mime,
    /* Signed in only, and a picture never changes once it is in. */
    "cache-control": "private, max-age=86400",
    "content-disposition": `inline; filename="${ref}-${n + 1}.${EXT[row.mime]}"`,
    "x-content-type-options": "nosniff"
  }});
}

async function voiceOut(request, env, path) {
  const who = await whoGoes(request, env);
  if (!who.ok) return new Response("Sign in first.", {status: 401});
  if (!env.DB)  return new Response("No database.", {status: 503});

  const ref = decodeURIComponent(path.slice("/office/note/".length));
  if (!isRef(ref)) return new Response("Not found", {status: 404});

  let row;
  try {
    row = await env.DB.prepare("SELECT mime, data FROM order_notes WHERE ref = ?").bind(ref).first();
  } catch { return new Response("Not found", {status: 404}); }
  if (!row || !VOICE_EXT[row.mime]) return new Response("Not found", {status: 404});

  const bin = atob(row.data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);

  return new Response(bytes, {headers: {
    "content-type": row.mime,
    "content-length": String(bytes.length),
    "accept-ranges": "bytes",
    /* Signed in only, and a recording never changes once it is in. */
    "cache-control": "private, max-age=86400",
    "content-disposition": `inline; filename="${ref}.${VOICE_EXT[row.mime]}"`,
    "x-content-type-options": "nosniff"
  }});
}

/* ===========================================================================
   Cloudflare Access — the other way in, if it is ever switched on
   ===========================================================================
   Access puts a signed token on every request it lets through. We check that
   signature against your team's public keys — a copied header will not pass.

   Needs two variables on the project (Settings → Variables):
     ACCESS_TEAM   your team name, the bit before .cloudflareaccess.com
     ACCESS_AUD    the Application Audience tag of the Access application
*/
let CERTS = null, CERTS_AT = 0;

async function accessUser(request, env) {
  const team = env.ACCESS_TEAM, aud = env.ACCESS_AUD;
  if (!team || !aud) return {ok: false, why: "Access is not set up."};

  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return {ok: false, why: "No Access token on this request."};

  const bits = token.split(".");
  if (bits.length !== 3) return {ok: false, why: "Malformed token."};

  let head, body;
  try {
    head = JSON.parse(new TextDecoder().decode(unb64(bits[0])));
    body = JSON.parse(new TextDecoder().decode(unb64(bits[1])));
  } catch { return {ok: false, why: "Malformed token."}; }

  if (head.alg !== "RS256") return {ok: false, why: "Unexpected signature type."};

  const now = Math.floor(Date.now() / 1000);
  if (typeof body.exp !== "number" || body.exp < now) return {ok: false, why: "Token expired."};
  if (typeof body.nbf === "number" && body.nbf > now + 60) return {ok: false, why: "Token not valid yet."};
  if (body.iss !== `https://${team}.cloudflareaccess.com`) return {ok: false, why: "Token is for another team."};

  const auds = Array.isArray(body.aud) ? body.aud : [body.aud];
  if (!auds.includes(aud)) return {ok: false, why: "Token is for another application."};

  let jwks;
  try { jwks = await certs(team); } catch { return {ok: false, why: "Could not reach Access."}; }

  const jwk = jwks.find(k => k.kid === head.kid);
  if (!jwk) return {ok: false, why: "Token signed with an unknown key."};

  const key = await crypto.subtle.importKey(
    "jwk", {kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true},
    {name: "RSASSA-PKCS1-v1_5", hash: "SHA-256"}, false, ["verify"]
  );
  const good = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5", key, unb64(bits[2]),
    new TextEncoder().encode(bits[0] + "." + bits[1])
  );
  if (!good) return {ok: false, why: "Signature did not check out."};

  return {ok: true, email: body.email || body.common_name || "someone"};
}

async function certs(team) {
  if (CERTS && Date.now() - CERTS_AT < 3600e3) return CERTS;
  const r = await fetch(`https://${team}.cloudflareaccess.com/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error("certs " + r.status);
  const j = await r.json();
  if (!j.keys || !j.keys.length) throw new Error("no keys");
  CERTS = j.keys; CERTS_AT = Date.now();
  return CERTS;
}

const b64 = bytes => btoa(String.fromCharCode(...bytes))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const unb64 = s => Uint8Array.from(
  atob(String(s).replace(/-/g, "+").replace(/_/g, "/") + "===".slice((String(s).length + 3) % 4)),
  c => c.charCodeAt(0)
);

/* ---------------------------------------------------------------------------
   Real addresses for pages that otherwise live behind a #.

   The shop is one page; a piece is #/piece/CODE. WhatsApp, Instagram and
   Facebook never run the page's script, so a link like that always arrived
   as the shop's logo and its one general line. These addresses are real:

     /piece/<code>/      one piece — its photograph, name and price
     /shop/<slug>/       one shelf
     /shop/  /terms/  /privacy/  /shipping/  /returns/  /refunds/
     /story/  /contact/  /care/

   Each answers with the shop's own index.html, with the title, description,
   link-preview tags, canonical address and (for a piece) Product data set for
   that page, plus one line at the very top that turns the address back into
   the usual /#/piece/CODE before anything else runs. So a visitor gets the
   same shop as ever, landing on that piece, and a link preview gets the
   jewellery. Nothing is generated or committed — it follows the catalogue
   by itself. These are the addresses sitemap.xml has always listed.

   The query string is kept (?utm_source=…, ?fbclid=…), so an ad's tags still
   reach Tag Manager.
--------------------------------------------------------------------------- */
const SITE_URL = "https://theqalashree.com";
const PAGE_NAMES = {
  contact:  "Contact us",
  story:    "Our story",
  care:     "Care & polish",
  shipping: "Shipping & payment",
  returns:  "Returns & damage",
  terms:    "Terms & conditions",
  privacy:  "Privacy policy",
  refunds:  "Refunds & cancellation",
  pune:     "Bridal & Rajwadi jewellery in Pune",
  poth:     "Mangalsutra length guide — which poth length suits your height"
};
/* A line for the pages that need more than their name in a link preview —
   and in Google's results (5 Dec 2026: every page has its own now). */
const PAGE_DESC = {
  pune: "Thushi, mangalsutra, nath, Rajwadi and Victorian jewellery, handmade in Dighi, Pune. "
      + "Visit the shop or order online — delivered to your door.",
  poth: "Which mangalsutra (poth) length suits you? Pick your height from 4'8\" to 6' and see where "
      + "every length from 18 to 44 inches falls — a free guide from The Qala, Pune.",
  story: "The Qala is a small jewellery workshop in Dighi, Pune, making Rajwadi, Victorian and bridal "
      + "Maharashtrian jewellery by hand — mangalsutra, nath, thushi and rani haar.",
  contact: "Visit The Qala in Dighi, Pune, or order online. Shop address, phone numbers, "
      + "opening hours and directions.",
  care: "How to keep Rajwadi and Victorian imitation jewellery bright: storing, cleaning and polishing tips.",
  shipping: "Free insured shipping on orders over ₹1,499, ₹100 extra outside Maharashtra. Delivery in 4–5 days. "
      + "Pay online or in cash at the shop; see any piece on a WhatsApp video call first.",
  returns: "Damaged in transit? We replace or refund with an unbroken opening video. See it on a video "
      + "call before you buy.",
  terms: "Terms and conditions for ordering from The Qala, Dighi, Pune.",
  privacy: "How The Qala keeps your name, number and address private.",
  refunds: "Refunds and cancellations at The Qala — how and when money is returned."
};

/* What Google is told about delivery and returns on every piece (5 Dec 2026),
   from the shop's own rules: free over ₹1,499, ₹79 below; 1–2 days to pack,
   2–5 days on the road; no returns except damage in transit. */
const shipDetails = price => ({
  "@type": "OfferShippingDetails",
  "shippingRate": {"@type": "MonetaryAmount", "value": String(price >= SHIP_FREE_OVER ? 0 : SHIP_FLAT), "currency": "INR"},
  "shippingDestination": {"@type": "DefinedRegion", "addressCountry": "IN"},
  "deliveryTime": {"@type": "ShippingDeliveryTime",
    "handlingTime": {"@type": "QuantitativeValue", "minValue": 0, "maxValue": 2, "unitCode": "DAY"},
    "transitTime":  {"@type": "QuantitativeValue", "minValue": 2, "maxValue": 5, "unitCode": "DAY"}}
});
const RETURN_POLICY = {
  "@type": "MerchantReturnPolicy",
  "applicableCountry": "IN",
  "returnPolicyCategory": "https://schema.org/MerchantReturnNotPermitted",
  "merchantReturnLink": "https://theqalashree.com/returns/"
};
const esc = s => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const ldTag = obj => `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, "\\u003c")}</script>\n`;
const crumbs = list => ({"@context": "https://schema.org", "@type": "BreadcrumbList",
  "itemListElement": list.map(([name, item], i) => ({"@type": "ListItem", "position": i + 1, "name": name, "item": item}))});
/* What kind of page this is, for Google and AI search (11 Dec 2026): the page
   itself, tied to the WebSite and the JewelryStore that index.html describes. */
const webPage = (type, url, name, desc, more) => ({
  "@context": "https://schema.org", "@type": type, "@id": url + "#webpage", "url": url,
  "name": name, ...(desc ? {"description": desc} : {}),
  "isPartOf": {"@id": SITE_URL + "/#website"}, "about": {"@id": SITE_URL + "/#shop"},
  "inLanguage": "en-IN", ...(more || {})
});
/* The pieces on a shelf, in the order they are shown, as a list Google can read. */
const itemList = rows => ({
  "@type": "ItemList", "numberOfItems": rows.length,
  "itemListElement": rows.map(([url, name], i) => ({"@type": "ListItem", "position": i + 1, "url": url, "name": name}))
});
/* The shelf a piece code belongs to: RAJWADI-30 → rajwadi. */
const shelfOfCode = code => String(code).toLowerCase().replace(/-\d+$/, "");

/* What is in the page before its script runs (5 Dec 2026). The shop draws
   everything itself, so the HTML a search engine first receives had no
   heading, no text and no links at all — every piece looked alike. Now each
   real address carries its own heading, words, photo and links inside
   <main id="view">; the shop replaces them the moment it starts, so a
   visitor sees the same page as ever. Nothing here is hidden from people. */
const ssrPiece = (p, code, name, price, shelfName, slug, others) => `<div class="wrap ssr">
<nav class="ssr-crumbs"><a href="/">The Qala</a> › <a href="/shop/${slug}/">${esc(shelfName)}</a> › ${esc(name)}</nav>
<h1>${esc(name)}</h1>
<p class="ssr-price"><b>${inr(price)}</b>${offerLive(p.offer) && price < p.price ? ` <s>${inr(p.price)}</s> · ${p.offer.pct}% off` : ""} · ${esc(code)}</p>
${p.image ? `<img src="/${p.image.split("/").map(encodeURIComponent).join("/")}" alt="${esc(name)} — handmade ${esc(shelfName)} jewellery from The Qala, Dighi, Pune" width="600" loading="eager">` : ""}
${p.about ? `<p>${esc(p.about)}</p>` : ""}
${p.mr ? `<p lang="mr">${esc(p.mr)}</p>` : ""}
<p>Handmade in Dighi, Pune. Free insured shipping over ₹1,499 (₹100 extra outside Maharashtra), delivered in 4–5 days. Order online or visit the shop.</p>
${others.length ? `<h2>More ${esc(shelfName)}</h2><ul>${others.map(([c, o, nm, pr]) => `<li><a href="/piece/${c.toLowerCase()}/">${esc(nm)} — ${inr(pr)}</a></li>`).join("")}</ul>` : ""}
</div>`;

/* A page cached for five minutes at Cloudflare's edge, so Google (and a
   customer on a slow phone) gets it in milliseconds instead of seconds. */
const EDGE = typeof caches !== "undefined" && caches.default ? caches.default : null;

/* ₹1,40,000 — the Indian grouping, without leaning on the runtime's locale data. */
const inr = n => {
  const s = String(Math.round(Number(n) || 0));
  const head = s.slice(0, -3), tail = s.slice(-3);
  return "₹" + (head ? head.replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," : "") + tail;
};
const attr = s => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const pathUrl = p => SITE_URL + "/" + String(p).split("/").map(encodeURIComponent).join("/");
const titleish = s => String(s).split(/[-_]/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");

/* The English shelf names live in CAT_NAMES in index.html. Read from the page
   being served rather than kept twice; a shelf missing there is named from its
   folder, exactly as the shop itself does. */
function shelfNames(html) {
  const out = {};
  const block = html.slice(html.indexOf("const CAT_NAMES"), html.indexOf("const CAT_NAMES") + 20000);
  const re = /"([a-z0-9-]+)":\s*\{\s*mr:\s*"[^"]*",\s*en:\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(block))) out[m[1]] = m[2];
  return out;
}

/* ---------------------------------------------------------------------------
   The product feed (17 Dec 2026) — https://theqalashree.com/api/feed.csv

   One row per piece that can be bought right now, read live from the
   catalogue and the order book, for Meta's catalogue (Commerce Manager →
   Data sources → Data feed → scheduled, every hour) and, if wanted, Google
   Merchant Center. A sold or deleted piece simply stops being a row, so an ad
   can never show a design that is gone. The columns are the ones both of them
   read. custom_label_0 is the shelf, custom_label_1 the group (mangalsutra or
   not) and custom_label_2 the price band — what the ad product sets filter on.
--------------------------------------------------------------------------- */
async function productFeed(env) {
  const [made, taken] = await Promise.all([howManyMade(env), takenNow(env)]);
  let html = "";
  try { const r = await env.ASSETS.fetch(new Request(SITE_URL + "/")); if (r.ok) html = await r.text(); } catch (e) {}
  const names = shelfNames(html), hubs = HUBS_OF(html);
  const shelf = slug => names[slug] || titleish(slug);
  const q = v => '"' + String(v == null ? "" : v).replace(/\s+/g, " ").trim().replace(/"/g, '""') + '"';
  const cols = ["id", "title", "description", "availability", "condition", "price", "sale_price", "link", "image_link",
                "additional_image_link", "brand", "google_product_category", "product_type",
                "custom_label_0", "custom_label_1", "custom_label_2"];
  const rows = [cols.join(",")];
  for (const [code, p] of Object.entries(PIECE_OF)) {
    const left = Math.max(0, (made[code] || 0) - (taken[code] || 0));
    if (!left || !p.image) continue;
    const live = offerLive(p.offer), now = live ? offPrice(p.price, p.offer.pct) : p.price;
    const name = p.title || shelf(p.cat) + " " + String(p.n).padStart(2, "0");
    const hub = hubFor(hubs, p.cat);
    const band = now >= 2500 ? "premium" : now >= 1200 ? "mid" : "entry";
    const desc = (p.about || `${name} — handmade ${shelf(p.cat).toLowerCase()} from The Qala Shree, Dighi, Pune.`)
               + " Imitation jewellery, not real gold or silver. Sent insured across India.";
    rows.push([
      q(code), q(name.slice(0, 150)), q(desc.slice(0, 4900)), q("in stock"), q("new"),
      q(p.price + ".00 INR"), q(live ? now + ".00 INR" : ""),
      q(`${SITE_URL}/piece/${code.toLowerCase()}/`), q(pathUrl(p.image)),
      q((p.images || []).slice(1, 6).map(pathUrl).join(",")),
      q("The Qala Shree"),
      q(p.cat === "nath" ? "Apparel & Accessories > Jewelry" : "Apparel & Accessories > Jewelry > Necklaces"),
      q((hub ? hubs[hub].en + " > " : "") + shelf(p.cat)),
      q(p.cat), q(hub || p.cat), q(band)
    ].join(","));
  }
  return new Response(rows.join("\n") + "\n", {headers: {
    "content-type": "text/csv; charset=utf-8",
    "cache-control": "public, max-age=900"
  }});
}

async function realPage(url, path, env) {
  let m, want = null;
  if ((m = path.match(/^\/piece\/([A-Za-z0-9-]{1,80})$/)))   want = {kind: "piece", code: m[1].toUpperCase()};
  else if ((m = path.match(/^\/shop\/([a-z0-9-]{1,60})$/))) want = {kind: "shelf", slug: m[1]};
  else if (path === "/shop")                                 want = {kind: "shop"};
  else if ((m = path.match(/^\/([a-z]+)$/)) && PAGE_NAMES[m[1]]) want = {kind: "page", page: m[1]};
  if (!want) return null;

  const cacheKey = new Request(url.origin + path + "/");
  if (EDGE && true) {
    try { const hit = await EDGE.match(cacheKey); if (hit) return hit; } catch (e) {}
  }

  await howManyMade(env);
  const page = await env.ASSETS.fetch(new Request(url.origin + "/"));
  if (!page.ok) return null;
  let html = await page.text();
  const names = shelfNames(html);
  const shelf = slug => names[slug] || titleish(slug);
  const shelfMr = slug => (MR_NAMES(html))[slug] || "";
  const priceNow = p => offerLive(p.offer) ? offPrice(p.price, p.offer.pct) : p.price;
  const nameOf = (p, code) => p.title || shelf(p.cat) + " " + String(p.n).padStart(2, "0");
  const hubs = HUBS_OF(html);
  let ssr = "", status = 200, noindex = false;

  let hash, canonical, title, ogTitle, desc, image = null, type = "website", extra = "";

  if (want.kind === "piece") {
    const p = PIECE_OF[want.code];
    hash = "#/piece/" + want.code;
    if (!p) {
      /* Sold and taken off the shop. Said plainly — 410 Gone, not to be
         indexed — with the way to similar pieces, instead of a redirect to
         the shop that Google counted as a "soft 404" (80 of them, Dec 2026).
         The shop's own script still shows the visitor its "gone" message. */
      const slug = shelfOfCode(want.code);
      const has = Object.values(PIECE_OF).some(x => x.cat === slug);
      status = 410; noindex = true;
      canonical = `${SITE_URL}/piece/${want.code.toLowerCase()}/`;
      title = ogTitle = "This piece has found its home · The Qala";
      desc = "This piece is no longer available. See similar handmade jewellery at The Qala, Dighi, Pune.";
      ssr = `<div class="wrap ssr"><h1>This piece has found its home</h1>
<p>${esc(want.code)} is no longer available — each of our pieces is made in small numbers.</p>
<p><a href="${has ? `/shop/${slug}/` : SHELF_MOVED[slug] ? `/shop/${SHELF_MOVED[slug]}/` : "/shop/"}">See ${has ? "more " + esc(shelf(slug))
  : SHELF_MOVED[slug] ? "our " + esc(hubs[SHELF_MOVED[slug]] ? hubs[SHELF_MOVED[slug]].en.toLowerCase() : "jewellery") : "all our jewellery"} →</a></p></div>`;
    } else {
    const name  = nameOf(p, want.code);
    const live  = offerLive(p.offer);
    const price = live ? offPrice(p.price, p.offer.pct) : p.price;
    canonical = `${SITE_URL}/piece/${want.code.toLowerCase()}/`;
    title   = `${name} · ${inr(price)} · The Qala, Pune`;
    ogTitle = `${name} · ${inr(price)}`;
    desc    = `${name} — handmade ${shelf(p.cat).toLowerCase()} at ${inr(price)}`
            + (live ? ` (${p.offer.pct}% off ${inr(p.price)})` : "")
            + `, made in Dighi, Pune and sent insured across India. Order online.`;
    /* The piece's own lines (about.json) make a better preview and a better
       Google snippet — first sentence plus the price. */
    if (p.about) {
      const first = p.about.split(/(?<=\.)\s/)[0];
      desc = `${inr(price)} · ${first}`.slice(0, 300);
    }
    image = p.image ? pathUrl(p.image) : null;
    type  = "product";
    const ld = {
      "@context": "https://schema.org",
      "@type": "Product",
      "@id": canonical + "#product",
      "name": name,
      "sku": want.code,
      "category": shelf(p.cat),
      "description": desc,
      "url": canonical,
      ...(image ? {"image": [image]} : {}),
      "brand": {"@type": "Brand", "name": "The Qala"},
      "offers": {
        "@type": "Offer",
        "url": canonical,
        "priceCurrency": "INR",
        "price": String(price),
        ...(live && p.offer.until ? {"priceValidUntil": p.offer.until} : {}),
        "availability": p.qty > 0 ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
        "itemCondition": "https://schema.org/NewCondition",
        "shippingDetails": shipDetails(price),
        "hasMerchantReturnPolicy": RETURN_POLICY,
        "seller": {"@id": SITE_URL + "/#shop"}
      }
    };
    if ((p.images || []).length > 1) ld.image = p.images.map(pathUrl);
    extra = `<meta property="product:price:amount" content="${price}">\n`
          + `<meta property="product:price:currency" content="INR">\n`
          + ldTag(ld)
          + ldTag(webPage("ItemPage", canonical, title, desc, {"mainEntity": {"@id": canonical + "#product"}}))
          + ldTag(crumbs([["The Qala", SITE_URL + "/"], [shelf(p.cat), `${SITE_URL}/shop/${p.cat}/`], [name, canonical]]));
    /* Up to twelve neighbours on the same shelf, so every piece links to
       others — that is how Google finds and weighs the whole collection. */
    const others = Object.entries(PIECE_OF).filter(([c, o]) => o.cat === p.cat && c !== want.code)
      .sort((a, b) => b[1].n - a[1].n).slice(0, 12).map(([c, o]) => [c, o, nameOf(o, c), priceNow(o)]);
    ssr = ssrPiece(p, want.code, name, price, shelf(p.cat), p.cat, others);
    }
  }
  else if (want.kind === "shelf" && hubs[want.slug]) {
    /* One page for several shelves — /shop/mangalsutra/ (11 Dec 2026). */
    const hub = hubs[want.slug];
    const mine = Object.entries(PIECE_OF).filter(([, p]) => hub.cats.includes(p.cat));
    if (!mine.length) return Response.redirect(url.origin + "/shop/" + url.search, 301);
    hash = "#/shop?c=" + hub.cats.join(",");
    canonical = `${SITE_URL}/shop/${want.slug}/`;
    const from = Math.min(...mine.map(([, p]) => priceNow(p)));
    title   = `${hub.en} (${hub.mr}) — ${mine.length} handmade designs from ${inr(from)} · The Qala, Pune`;
    ogTitle = `${hub.en} — The Qala`;
    desc    = `${mine.length} designs from ${inr(from)}. ${hub.desc}`;
    mine.sort((a, b) => b[1].n - a[1].n);
    const parts = hub.cats.map(c => {
      const here = mine.filter(([, p]) => p.cat === c);
      if (!here.length) return "";
      const low = Math.min(...here.map(([, p]) => priceNow(p)));
      const label = (hub.labels || {})[c] || shelf(c);
      return `<h2>${esc(label)}${shelfMr(c) ? ` <span lang="mr">(${esc(shelfMr(c))})</span>` : ""}</h2>
<p>${here.length} designs from ${inr(low)}. <a href="/shop/${c}/">See all ${esc(label.toLowerCase())} →</a></p>
<ul>${here.slice(0, 12).map(([code, o]) => `<li><a href="/piece/${code.toLowerCase()}/">${esc(nameOf(o, code))} — ${inr(priceNow(o))}</a></li>`).join("")}</ul>`;
    }).join("\n");
    ssr = `<div class="wrap ssr">
<nav class="ssr-crumbs"><a href="/">The Qala</a> › <a href="/shop/">Shop</a> › ${esc(hub.en)}</nav>
<h1>${esc(hub.en)} <span lang="mr">${esc(hub.mr)}</span></h1>
<p>${mine.length} handmade designs from ${inr(from)}, made in Dighi, Pune and sent insured across India.</p>
<p>${esc(hub.blurb)}</p>
<p><a href="/poth/">Which mangalsutra length suits my height? →</a></p>
${parts}
</div>`;
    extra = ldTag(crumbs([["The Qala", SITE_URL + "/"], ["Shop", SITE_URL + "/shop/"], [hub.en, canonical]]))
          + ldTag(webPage("CollectionPage", canonical, title, desc, {"mainEntity": itemList(
              mine.map(([code, o]) => [`${SITE_URL}/piece/${code.toLowerCase()}/`, nameOf(o, code)]))}));
    const first = mine.find(([, p]) => p.image);
    image = first ? pathUrl(first[1].image) : null;
  }
  else if (want.kind === "shelf") {
    const mine = Object.entries(PIECE_OF).filter(([, p]) => p.cat === want.slug);
    /* A shelf that was emptied for good: moved permanently to the page that
       took its place, or else to the whole shop. */
    if (!mine.length) return Response.redirect(url.origin + (SHELF_MOVED[want.slug] ? `/shop/${SHELF_MOVED[want.slug]}/` : "/shop/") + url.search, 301);
    const inHub = hubFor(hubs, want.slug);
    hash = "#/shop?c=" + want.slug;
    canonical = `${SITE_URL}/shop/${want.slug}/`;
    const from = Math.min(...mine.map(([, p]) => priceNow(p)));
    const mr = shelfMr(want.slug);
    /* On a mangalsutra shelf the title says "Victorian Mangalsutra" — the words people search. */
    const label = (inHub && (hubs[inHub].labels || {})[want.slug]) || shelf(want.slug);
    title   = `${label}${mr ? ` (${mr})` : ""} — ${mine.length} handmade design${mine.length === 1 ? "" : "s"} from ${inr(from)} · The Qala, Pune`;
    ogTitle = `${shelf(want.slug)} — The Qala`;
    const blurb = (BLURBS(html))[want.slug] || "";
    mine.sort((a, b) => b[1].n - a[1].n);
    ssr = `<div class="wrap ssr">
<nav class="ssr-crumbs"><a href="/">The Qala</a> › <a href="/shop/">Shop</a> › ${inHub ? `<a href="/shop/${inHub}/">${esc(hubs[inHub].en)}</a> › ` : ""}${esc(shelf(want.slug))}</nav>
<h1>${esc(shelf(want.slug))}${mr ? ` <span lang="mr">${esc(mr)}</span>` : ""}</h1>
<p>${mine.length} handmade designs from ${inr(from)}, made in Dighi, Pune and sent insured across India.</p>
${blurb ? `<p>${esc(blurb)}</p>` : ""}
<ul>${mine.map(([c, o]) => `<li><a href="/piece/${c.toLowerCase()}/">${esc(nameOf(o, c))} — ${inr(priceNow(o))}</a></li>`).join("")}</ul>
</div>`;
    extra = ldTag(crumbs([["The Qala", SITE_URL + "/"], ["Shop", SITE_URL + "/shop/"],
      ...(inHub ? [[hubs[inHub].en, `${SITE_URL}/shop/${inHub}/`]] : []), [shelf(want.slug), canonical]]));
    desc    = `${mine.length} handmade ${label} ${inHub ? "design" : "piece"}${mine.length === 1 ? "" : "s"} from ${inr(from)}, `
            + `made in Dighi, Pune and sent insured across India. Order online.`;
    extra += ldTag(webPage("CollectionPage", canonical, title, desc, {"mainEntity": itemList(
      mine.map(([code, o]) => [`${SITE_URL}/piece/${code.toLowerCase()}/`, nameOf(o, code)]))}));
    const first = mine.find(([, p]) => p.image);
    image = first ? pathUrl(first[1].image) : null;
  }
  else if (want.kind === "shop") {
    hash = "#/shop";
    canonical = `${SITE_URL}/shop/`;
    title = ogTitle = "Shop Rajwadi, Victorian & bridal jewellery online · The Qala, Pune";
    const all = Object.values(PIECE_OF);
    const slugs = [...new Set(all.map(p => p.cat))];
    const count = sl => all.filter(p => p.cat === sl).length;
    const low = sl => Math.min(...all.filter(p => p.cat === sl).map(priceNow));
    desc = `${all.length} handmade designs: Rajwadi and Victorian mangalsutra, nath, rani haar, necklaces and saaj `
         + `from The Qala, Dighi, Pune. Every design priced and sent insured across India.`;
    ssr = `<div class="wrap ssr"><nav class="ssr-crumbs"><a href="/">The Qala</a> › Shop</nav>
<h1>Shop all jewellery</h1>
<p>${all.length} handmade designs, every one made in our workshop in Dighi, Pune and photographed in the shop. Mangalsutras are the heart of it — Rajwadi long mangalsutras, Victorian designs and the traditional single and double wati — alongside Maharashtrian naths, rani haar, necklaces and saaj. Every design shows its price.</p>
<p>Shipping is free on orders over ₹1,499 (₹100 extra outside Maharashtra) and takes 4–5 days. Order online (we can show you any piece on a WhatsApp video call first), or visit the shop in Dighi.</p>
<ul>${Object.keys(hubs).map(k => `<li><a href="/shop/${k}/">${esc(hubs[k].en)} (${esc(hubs[k].mr)})</a></li>`).join("")}${slugs.map(sl => `<li><a href="/shop/${sl}/">${esc(shelf(sl))}${shelfMr(sl) ? ` (${esc(shelfMr(sl))})` : ""}</a> — ${count(sl)} design${count(sl) === 1 ? "" : "s"} from ${inr(low(sl))}</li>`).join("")}
<li><a href="/poth/">Mangalsutra length guide</a></li><li><a href="/pune/">Visit our shop in Pune</a></li></ul></div>`;
    extra = ldTag(crumbs([["The Qala", SITE_URL + "/"], ["Shop", canonical]]))
          + ldTag(webPage("CollectionPage", canonical, title, desc, {"mainEntity": itemList([
              ...Object.keys(hubs).map(k => [`${SITE_URL}/shop/${k}/`, hubs[k].en]),
              ...slugs.map(sl => [`${SITE_URL}/shop/${sl}/`, shelf(sl)])])}));
  }
  else {
    hash = "#/" + want.page;
    canonical = `${SITE_URL}/${want.page}/`;
    title = ogTitle = `${PAGE_NAMES[want.page]} · The Qala`;
    desc = PAGE_DESC[want.page] || desc;
    ssr = `<div class="wrap ssr"><h1>${esc(PAGE_NAMES[want.page])}</h1>${desc ? `<p>${esc(desc)}</p>` : ""}
<p><a href="/shop/">Shop all jewellery →</a></p></div>`;
    const kind = {story: "AboutPage", contact: "ContactPage"}[want.page] || "WebPage";
    extra = ldTag(webPage(kind, canonical, PAGE_NAMES[want.page], desc));
  }

  const setMeta = (re, value) => { html = html.replace(re, (all, a, b) => a + attr(value) + b); };
  /* The first thing the page does: become /#/piece/CODE again, so the shop's
     own router, its relative links and Tag Manager all see the usual address. */
  const jump = `<script>window.__CATV=${JSON.stringify(CAT_GEN)};(function(){var h=${JSON.stringify(hash)};`
    + `try{history.replaceState(null,"","/"+location.search+h)}catch(e){location.replace("/"+location.search+h)}})();</script>`;
  html = html.replace(/<meta name="viewport"[^>]*>/, tag => tag + "\n" + jump);
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${attr(title)}</title>`);
  if (desc) setMeta(/(<meta name="description" content=")[^"]*(")/, desc);
  setMeta(/(<link rel="canonical" href=")[^"]*(")/, canonical);
  setMeta(/(<meta property="og:url" content=")[^"]*(")/, canonical);
  setMeta(/(<meta property="og:type" content=")[^"]*(")/, type);
  setMeta(/(<meta property="og:title" content=")[^"]*(")/, ogTitle);
  if (desc)  setMeta(/(<meta property="og:description" content=")[^"]*(")/, desc);
  if (image) setMeta(/(<meta property="og:image" content=")[^"]*(")/, image);
  if (extra) html = html.replace(/<meta name="twitter:card"[^>]*>/, tag => tag + "\n" + extra);
  if (noindex) html = html.replace(/<meta name="viewport"[^>]*>/, tag => tag + "\n<meta name=\"robots\" content=\"noindex\">");
  if (ssr) html = html.replace(/<main id="view">[\s\S]*?<\/main>/, `<main id="view">${ssr}</main>`);

  const res = new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=300"
    }
  });
  if (EDGE) { try { await EDGE.put(cacheKey, res.clone()); } catch (e) {} }
  return res;
}

/* Marathi shelf names and the shelf blurbs, read from CAT_NAMES in the page
   being served, like the English names in shelfNames(). */
function MR_NAMES(html) {
  const out = {};
  const block = html.slice(html.indexOf("const CAT_NAMES"), html.indexOf("const CAT_NAMES") + 20000);
  const re = /"([a-z0-9-]+)":\s*\{\s*mr:\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(block))) out[m[1]] = m[2];
  return out;
}
/* Pages that gather several shelves — HUBS in index.html, kept as JSON
   between the two markers (11 Dec 2026). */
function HUBS_OF(html) {
  try {
    const a = html.indexOf("/*HUBS*/"), b = html.indexOf("/*/HUBS*/");
    if (a < 0 || b < 0) return {};
    const t = html.slice(a, b);
    return JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1));
  } catch (e) { return {}; }
}
const hubFor = (hubs, slug) => Object.keys(hubs).find(k => hubs[k].cats.includes(slug)) || "";
/* Shelves that were emptied for good, and the page that took their place —
   the damru mangalsutras went on 9 Dec 2026 and their searchers want
   mangalsutras, not the whole shop. */
const SHELF_MOVED = {"damru-mangalsutra": "mangalsutra", "short-mangalsutra": "mangalsutra"};

function BLURBS(html) {
  const out = {};
  const block = html.slice(html.indexOf("const CAT_NAMES"), html.indexOf("const CAT_NAMES") + 20000);
  const re = /"([a-z0-9-]+)":\s*\{[^}]*?blurb:\s*"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(block))) out[m[1]] = m[2].replace(/\\"/g, '"');
  return out;
}
