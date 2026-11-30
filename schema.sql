-- The Qala — order book
--
-- Paste the whole of this file into the D1 console and run it, or
--     npx wrangler d1 execute qala-orders --remote --file=./schema.sql
--
-- Safe to run again. Every statement checks first, so nothing is lost
-- and nothing is duplicated.
--
-- No comment in this file contains a semicolon. The D1 console splits
-- what you paste on semicolons WITHOUT ignoring comments, so one inside
-- a comment cuts a statement in half.


CREATE TABLE IF NOT EXISTS orders (
  ref        TEXT PRIMARY KEY,
  placed_at  TEXT NOT NULL,
  name       TEXT NOT NULL,
  phone      TEXT NOT NULL,
  pincode    TEXT,
  address    TEXT,
  pay        TEXT NOT NULL,
  poth       TEXT DEFAULT '',
  items      TEXT NOT NULL,
  goods      INTEGER NOT NULL,
  shipping   INTEGER NOT NULL DEFAULT 0,
  cod_fee    INTEGER NOT NULL DEFAULT 0,
  total      INTEGER NOT NULL,
  status     TEXT NOT NULL DEFAULT 'new',
  note       TEXT DEFAULT '',
  source     TEXT NOT NULL DEFAULT 'site',
  photo      TEXT DEFAULT '',
  memo       TEXT DEFAULT '',   -- the shop's own instruction on this order
  memo_by    TEXT DEFAULT '',   -- who last wrote it
  memo_at    TEXT DEFAULT '',   -- and when
  anjani_set TEXT DEFAULT '',   -- yes/no set by hand, overruling the courier check
  updated_at TEXT
);

CREATE INDEX IF NOT EXISTS orders_by_date ON orders (placed_at DESC);

CREATE INDEX IF NOT EXISTS orders_by_status ON orders (status, placed_at DESC);

CREATE INDEX IF NOT EXISTS orders_by_phone ON orders (phone, placed_at DESC);


CREATE TABLE IF NOT EXISTS order_photos (
  ref  TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  data TEXT NOT NULL
);


-- The photographs on an order: several, numbered from nought. A custom piece
-- is agreed over more than one picture -- the shape, the clasp, and whatever
-- she was shown that started it.
--
-- The older order_photos table above held exactly one per order. It is still
-- read, so nothing sent before this was built is lost, and it can be dropped
-- once you are sure there is nothing in it you want.
CREATE TABLE IF NOT EXISTS order_shots (
  ref  TEXT NOT NULL,
  n    INTEGER NOT NULL,          -- 0, 1, 2 ... in the order she sent them
  mime TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (ref, n)
);

-- Voice notes left on an order, one per order, kept out of the orders table
-- so that listing the book never drags recordings along with it
CREATE TABLE IF NOT EXISTS order_notes (
  ref  TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  data TEXT NOT NULL
);


CREATE TABLE IF NOT EXISTS here (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS here_by_time ON here (at);


CREATE TABLE IF NOT EXISTS logins (
  at    TEXT NOT NULL,
  ip    TEXT NOT NULL,
  phone TEXT,
  ok    INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS logins_by_ip ON logins (ip, at DESC);


-- =====================================================================
-- WHAT THE COLUMNS HOLD
--
-- orders
--   ref         Q-2609-01 -- the month, then this order's place in it
--   placed_at   ISO timestamp, in UTC
--   phone       10 digits, no country code
--   pincode     empty when they are collecting at the shop
--   pay         online, shop or cod
--   poth        the order's own length. Filled only when the piece has
--               no range of its own, otherwise the first length chosen
--   items       JSON, one entry per piece, holding
--               code, title, qty, price and size. "size" is the poth
--               length chosen for that piece, or empty
--   goods       rupees, before shipping
--   status      new, confirmed, sent, done or cancelled
--   source      site when the customer used the website. Otherwise how
--               they reached us -- whatsapp, instagram, phone or shop.
--               Only "site" orders count against how many are left,
--               because the shop already knows what it has set aside
--   photo       the picture's type when one was sent in, e.g. image/jpeg,
--               and empty when there is none
--
-- order_photos
--   The picture a customer sent on WhatsApp or Instagram, kept apart from
--   the order itself so that listing the book never drags the pictures
--   along. One row per order, base64, deleted with nothing else.
--
-- here
--   Who is on the shop at this moment. One row per open tab, holding a
--   random id that tab made up for itself and the last time it said hello.
--   No address, no name, no cookie, nothing that outlives the visit --
--   rows older than ten minutes are swept away as people come and go.
--
-- logins
--   Wrong passwords, counted per address so nobody can sit and guess.
--   Rows older than a day are cleared away on the next sign-in.
--
--
-- IF YOU RAN AN EARLIER VERSION OF THIS FILE
--
-- Everything above is IF NOT EXISTS, so running it again will add
-- whatever is missing -- including the new order_photos table. The one
-- thing it cannot do is add a column to a table that already exists.
-- Run these three lines, one at a time, without the two dashes in front
--
--     ALTER TABLE orders ADD COLUMN poth TEXT DEFAULT ''
--     ALTER TABLE orders ADD COLUMN source TEXT NOT NULL DEFAULT 'site'
--     ALTER TABLE orders ADD COLUMN photo TEXT DEFAULT ''
--
-- The order_photos and here tables are both IF NOT EXISTS above, so pasting
-- this whole file again is all they need.
--
-- "duplicate column name" back means it was already there, and nothing
-- was harmed by asking. Every order already in the book becomes a "site"
-- order, which is what they all are.
--
--
-- TO SEE WHAT YOU ACTUALLY HAVE
--
--     SELECT name FROM sqlite_master WHERE type = 'table'
--     PRAGMA table_info(orders)
-- =====================================================================

-- What the courier told us about a pincode: which centres serve it and which
-- lanes each one covers. One row per pincode, written the first time anybody
-- orders to it and never asked about again. An address is matched against
-- this afterwards, which costs nothing. Delete a row to re-check that pincode.
CREATE TABLE IF NOT EXISTS pincodes (
  pin        TEXT PRIMARY KEY,
  covered    INTEGER NOT NULL DEFAULT 0,   -- any live centre at all
  body       TEXT NOT NULL,                -- the centres and their lanes, as JSON
  checked_at TEXT NOT NULL
);

-- The parcels that have gone out, and where they have got to.
--
-- Deliberately apart from the orders: a parcel goes out for things that were
-- never orders on this website, and one order can be split across two parcels.
-- One row per AWB -- the number on the courier's sticker.
--
-- done = 1 once it has been delivered. A delivered parcel is never asked
-- about again; its last answer is its answer for good.
CREATE TABLE IF NOT EXISTS parcels (
  awb       TEXT PRIMARY KEY,
  who       TEXT NOT NULL DEFAULT '',   -- whoever it is for, as it was typed
  added_at  TEXT NOT NULL,              -- when it was written down here
  booked_at TEXT DEFAULT '',            -- when the courier says it was booked
  from_c    TEXT DEFAULT '',
  to_c      TEXT DEFAULT '',
  status    TEXT DEFAULT '',
  moves     TEXT DEFAULT '[]',          -- the movement history, as JSON
  done      INTEGER NOT NULL DEFAULT 0,
  asked_at  TEXT DEFAULT '',
  by_hand    TEXT DEFAULT '',          -- who marked it arrived themselves, if anyone
  by_hand_at TEXT DEFAULT '',          -- and when
  ref        TEXT DEFAULT '',          -- the order this parcel is for, if it is for one
  phone      TEXT DEFAULT ''           -- that order's phone, copied when it was attached
);
-- ---------------------------------------------------------------------------
-- Customers who have made themselves an account to watch their own parcel.
--
-- Nobody is given an account. A person proves the number is hers by naming an
-- order that was placed with it, and only then chooses a password. Without
-- that, anybody who knew a customer's number could read her address, what she
-- bought and what she paid.
--
-- The password is never stored. What is stored is PBKDF2-SHA256 of it, with a
-- salt of its own per person, in the shape  pbkdf2$<rounds>$<salt>$<hash>.
CREATE TABLE IF NOT EXISTS customers (
  phone    TEXT PRIMARY KEY,           -- last ten digits, as everywhere else
  pass     TEXT NOT NULL,
  made_at  TEXT NOT NULL,
  last_in  TEXT DEFAULT ''
);

-- How many people watched the how-to film. One row per day per moment, so
-- four rows a day at most, and nothing in them that says who.
-- `what` is one of: howto_shown, howto_open, howto_half, howto_finished
CREATE TABLE IF NOT EXISTS tally (
  day  TEXT NOT NULL,
  what TEXT NOT NULL,
  n    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, what)
);

-- ---------------------------------------------------------------------------
-- Indexes on columns added later.
--
-- These come LAST on purpose. On a database that already has a parcels table
-- from before, the two columns above do not exist yet, and an index on a
-- column that is not there fails and takes the whole script down with it.
-- So on an existing database: run the two ALTER TABLE lines first, then these.
-- On a brand new one the table above already has the columns and these are
-- simply built.
--
--   ALTER TABLE parcels ADD COLUMN ref TEXT DEFAULT '';
--   ALTER TABLE parcels ADD COLUMN phone TEXT DEFAULT '';
CREATE INDEX IF NOT EXISTS parcels_ref   ON parcels (ref);
CREATE INDEX IF NOT EXISTS parcels_phone ON parcels (phone);

-- ---------------------------------------------------------------------------
-- Coupon codes the shop hands out (29 Nov 2026). Made, switched on and off,
-- and deleted in the office at /office/coupons/. The website also makes this
-- table by itself the first time it is needed, so pasting this is optional.
--   kind       pct (percent off) or rs (rupees off)
--   value      the percent, or the rupees
--   min_order  smallest order it works on, in rupees, 0 for any
--   max_off    for a percent: the most it can take off, 0 for no cap
--   max_uses   how many orders can use it, 0 for no limit. Counted from the
--              orders themselves, leaving out cancelled ones
--   until      last day it works (YYYY-MM-DD, India time), empty for no end
--   with_offer 1 when it adds on top of the buy-2 offer, 0 when it replaces it
CREATE TABLE IF NOT EXISTS coupons (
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
);

-- ---------------------------------------------------------------------------
-- Reseller orders (30 Nov 2026). Two columns on orders, added by the website
-- itself the first time they are needed, so nothing has to be run by hand.
-- On a database made before then they can also be added like this
--     ALTER TABLE orders ADD COLUMN reseller TEXT DEFAULT ''
--     ALTER TABLE orders ADD COLUMN reseller_phone TEXT DEFAULT ''
--   reseller        the reseller's name, empty for the shop's own customers
--   reseller_phone  their number, printed as the sender on the parcel label
