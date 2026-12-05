import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

const [host, alex, lea, stranger] = [1, 2, 3, 4].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
const exchange = () => new Date(Date.now() + 20 * 86400000).toISOString();
const draw = () => new Date(Date.now() + 3600000).toISOString();

async function fixture() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users(id uuid primary key, email text not null,
      raw_user_meta_data jsonb default '{}', email_confirmed_at timestamptz default now());
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  `);
  const folder = new URL("../supabase/migrations/", import.meta.url);
  for (const file of (await readdir(folder)).filter((file) => file.endsWith(".sql")).sort()) {
    await db.exec(await readFile(new URL(file, folder), "utf8"));
  }
  for (const id of [host, alex, lea, stranger]) {
    await db.query("insert into auth.users(id,email) values($1,$2)", [id, `${id}@example.com`]);
  }
  const scalar = async (sql, params = []) => Object.values((await db.query(sql, params)).rows[0])[0];
  const call = (name, ...params) => scalar(`select public.santa_${name}(${params.map((_, i) => `$${i + 1}`).join(",")})`, params);
  async function user(id, role = id ? "authenticated" : null) {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id ?? ""]);
    if (role) await db.exec(`set role ${role}`);
  }
  async function members(edition) {
    await user(host);
    await call("add_host", edition, "Hôte");
    await call("add_invitation_names", edition, ["Alex", "Léa"]);
    const invitation = await call("shared_invitation", edition);
    for (const [id, name] of [[alex, "Alex"], [lea, "Léa"]]) {
      await user(id);
      const slot = invitation.participants.find((item) => item.name === name).id;
      assert.equal((await call("join_shared", invitation.token, slot)).status, "joined");
    }
  }
  return { db, scalar, call, user, members };
}

test("shared lists expose wishes to members while every own-list response hides reservations and purchases", async () => {
  const { db, scalar, call, user, members } = await fixture();
  try {
    await user(host);
    const edition = await call("create_shared_edition", null, "Noël en famille", exchange(), 30);
    await members(edition);
    await user(host);
    const gift = await call("save_gift", null, "Livre de cuisine", "Une édition illustrée", "[]");
    const ownBefore = await call("member_gifts", edition, host);
    assert.equal(ownBefore.length, 1);
    assert.equal(ownBefore[0].status ?? null, null);
    await user(alex);
    const details = await call("edition", edition);
    assert.equal(details.mode, "shared_list");
    assert.equal(details.shared_members.length, 3);
    assert.equal(details.shared_members.find((member) => member.id === alex).self, true);
    assert.ok(details.shared_members.every((member) => !("email" in member)));
    assert.equal("members" in details, false);
    assert.equal((await call("member_gifts", edition, host))[0].name, "Livre de cuisine");
    await call("claim", edition, gift, "reserve");
    await user(host);
    assert.deepEqual(await call("member_gifts", edition, host), ownBefore);
    assert.equal((await call("my_gifts"))[0].status ?? null, null);
    await assert.rejects(call("claim", edition, gift, "buy"));
    await assert.rejects(db.query("select * from santa.claims"), /permission denied/);
    await user(lea);
    const reserved = (await call("member_gifts", edition, host))[0];
    assert.equal(reserved.status, "unavailable");
    assert.equal(reserved.mine, false);
    assert.equal("giver_id" in reserved || "expires_at" in reserved || "snapshot" in reserved, false);
    await assert.rejects(call("claim", edition, gift, "buy"));
    await assert.rejects(call("claim", edition, gift, "release"));
    await user(alex);
    await call("claim", edition, gift, "buy");
    await user(lea);
    assert.equal((await call("member_gifts", edition, host))[0].status, "bought");
    await assert.rejects(call("claim", edition, gift, "reserve"));
    await user(host);
    assert.deepEqual(await call("member_gifts", edition, host), ownBefore);
    assert.equal((await call("my_gifts"))[0].status ?? null, null);
    // The owner cannot infer who purchased their wish from a notification.
    await user();
    assert.equal(await scalar("select count(*)::int from santa.outbox where kind='reservation' and email=$1", [`${host}@example.com`]), 0);
    await db.query("update santa.editions set draw_at=now()-interval '2 days',exchange_at=now()-interval '1 day' where id=$1", [edition]);
    await user(host);
    assert.deepEqual(await call("member_gifts", edition, host), ownBefore);
    assert.equal((await call("my_gifts"))[0].status ?? null, null);
    await call("save_gift", gift, "Mon nouveau titre", "Description modifiée", "[]");
    assert.equal((await call("member_gifts", edition, host))[0].name, "Mon nouveau titre");
    await call("remove_gift", gift);
    assert.deepEqual(await call("member_gifts", edition, host), []);
    assert.deepEqual(await call("my_gifts"), []);
    await user(alex);
    const purchased = (await call("member_gifts", edition, host))[0];
    assert.equal(purchased.name, "Livre de cuisine");
    assert.equal(purchased.status, "bought");
  } finally { await db.close(); }
});

test("shared-list permissions reject outsiders, forged targets and unauthenticated callers", async () => {
  const { db, call, user, members } = await fixture();
  try {
    await user(host);
    const edition = await call("create_shared_edition", null, "Famille", exchange(), null);
    await members(edition);
    await user(stranger);
    const unrelated = await call("save_gift", null, "Souhait privé", "", "[]");
    await assert.rejects(call("member_gifts", edition, host));
    assert.equal(await call("edition", edition), null);
    await assert.rejects(call("set_edition_mode", edition, "secret_santa"));
    await assert.rejects(call("configure_shared", edition, exchange(), 50));
    await user(alex);
    await assert.rejects(call("member_gifts", edition, stranger));
    await assert.rejects(call("claim", edition, unrelated, "buy"));
    await assert.rejects(call("set_edition_mode", edition, "secret_santa"));
    await user(null, "authenticated");
    await assert.rejects(call("create_shared_edition", null, "Intrusion", exchange(), null));
    await assert.rejects(call("member_gifts", edition, host));
    await assert.rejects(call("claim", edition, unrelated, "buy"));
    await user(null, "anon");
    for (const [name, params] of [["member_gifts", [edition, host]], ["set_edition_mode", [edition, "shared_list"]],
      ["create_shared_edition", [null, "Intrusion", exchange(), null]], ["configure_shared", [edition, exchange(), null]]]) {
      await assert.rejects(call(name, ...params), /permission denied/);
    }
  } finally { await db.close(); }
});

test("conversion cancels a scheduled draw and shared purchases prevent duplicates across groups", async () => {
  const { db, scalar, call, user, members } = await fixture();
  try {
    await user(host);
    const original = await call("create_edition", null, "Ancien Secret Santa", draw(), exchange(), 20);
    await members(original);
    await user(host);
    assert.equal((await call("edition", original)).mode, "secret_santa");
    await assert.rejects(call("member_gifts", original, alex));
    await call("configure", original, draw(), exchange(), 20, [host, alex, lea], "[]", true);
    await user();
    await db.query("update santa.editions set draw_at=now()-interval '1 minute' where id=$1", [original]);
    await user(null, "service_role");
    const oldJob = (await call("due_draws")).find((item) => item.id === original);
    assert.ok(oldJob);
    await user(host);
    await call("set_edition_mode", original, "shared_list");
    assert.equal((await call("edition", original)).mode, "shared_list");
    await user(null, "service_role");
    assert.equal((await call("due_draws")).some((item) => item.id === original), false);
    assert.equal(await call("finish_draw", original, oldJob.version,
      JSON.stringify([{ giver: host, receiver: alex }, { giver: alex, receiver: lea }, { giver: lea, receiver: host }])), false);
    await user(host);
    const other = await call("create_shared_edition", null, "Autre famille", exchange(), null);
    await members(other);
    await user(host);
    const gift = await call("save_gift", null, "Casque", "", "[]");
    await user(alex);
    await call("claim", original, gift, "buy");
    await user(lea);
    assert.equal((await call("member_gifts", other, host))[0].status, "bought");
    await assert.rejects(call("claim", other, gift, "buy"));
    await user();
    assert.equal(await scalar("select count(*)::int from santa.claims where gift_id=$1 and state='bought'", [gift]), 1);
  } finally { await db.close(); }
});

test("member removal gives no purchase clues, releases reservations and retains purchased-gift protection", async () => {
  const { db, scalar, call, user, members } = await fixture();
  try {
    await user(host);
    const edition = await call("create_shared_edition", null, "Famille", exchange(), null);
    await members(edition);
    await user(host);
    const reserved = await call("save_gift", null, "Livre", "", "[]");
    const bought = await call("save_gift", null, "Casque", "", "[]");
    const before = await call("member_gifts", edition, host);
    await user(alex);
    await call("claim", edition, reserved, "reserve");
    await call("claim", edition, bought, "buy");
    await user(host);
    // The organizer is also the recipient. A conditional failure here would
    // disclose that a removed participant chose one of the organizer's gifts.
    const removal = await call("remove_member", edition, alex);
    assert.equal(JSON.stringify(removal).includes("bought"), false);
    assert.equal(JSON.stringify(removal).includes("reserved"), false);
    assert.deepEqual(await call("member_gifts", edition, host), before);
    await user(alex);
    assert.equal(await call("edition", edition), null);
    await assert.rejects(call("member_gifts", edition, host));
    await assert.rejects(call("claim", edition, reserved, "buy"));
    await user(lea);
    const gifts = await call("member_gifts", edition, host);
    assert.equal(gifts.find(({ id }) => id === reserved).status ?? null, null);
    assert.equal(gifts.find(({ id }) => id === bought).status, "bought");
    await call("claim", edition, reserved, "reserve");
    await assert.rejects(call("claim", edition, bought, "buy"));
    await user();
    assert.equal(await scalar("select count(*)::int from santa.claims where gift_id=$1 and state='bought'", [bought]), 1);
  } finally { await db.close(); }
});

test("converting a completed draw preserves claims, hides old results and updates pending invitation emails", async () => {
  const { db, call, user, members } = await fixture();
  try {
    await user(host);
    const edition = await call("create_edition", null, "Famille", draw(), exchange(), 25);
    await members(edition);
    await user(host);
    const reserved = await call("save_gift", null, "Livre", "Édition reliée", "[]");
    const bought = await call("save_gift", null, "Casque", "Sans fil", "[]");
    await call("invite", edition, ["avant@example.com"]);
    await call("configure", edition, draw(), exchange(), 25, [host, alex, lea], "[]", true);
    await user();
    const oldInvite = (await db.query("select payload from santa.outbox where email='avant@example.com' and kind='invite'")).rows[0].payload;
    assert.equal(oldInvite.mode, "secret_santa");
    assert.equal(oldInvite.edition, edition);
    await db.query("update santa.editions set draw_at=now()-interval '1 minute' where id=$1", [edition]);
    await user(null, "service_role");
    const job = (await call("due_draws")).find(({ id }) => id === edition);
    assert.equal(await call("finish_draw", edition, job.version, JSON.stringify([
      { giver: alex, receiver: host }, { giver: host, receiver: lea }, { giver: lea, receiver: alex },
    ])), true);
    await user(alex);
    await call("reveal", edition);
    assert.equal((await call("edition", edition)).recipient, "Hôte");
    await call("claim", edition, reserved, "reserve");
    await call("claim", edition, bought, "reserve");
    await call("claim", edition, bought, "buy");
    await user();
    const claimsBefore = (await db.query("select id,gift_id,state,snapshot from santa.claims where edition_id=$1 order by gift_id", [edition])).rows;
    assert.equal(claimsBefore.length, 2);
    await user(host);
    await call("set_edition_mode", edition, "shared_list");
    await call("invite", edition, ["apres@example.com"]);
    assert.ok((await call("member_gifts", edition, host)).every((gift) => !("status" in gift)));
    await user(alex);
    const shared = await call("edition", edition);
    assert.equal(shared.mode, "shared_list");
    assert.equal(shared.can_reveal, false);
    assert.equal(shared.recipient, null);
    assert.deepEqual(await call("recipient_gifts", edition), []);
    // Calling the old reveal endpoint must not restore access to the old draw.
    await call("reveal", edition);
    assert.deepEqual(await call("recipient_gifts", edition), []);
    const gifts = await call("member_gifts", edition, host);
    assert.equal(gifts.find(({ id }) => id === reserved).status, "reserved");
    assert.equal(gifts.find(({ id }) => id === bought).status, "bought");
    assert.ok(gifts.every((gift) => gift.mine));
    await user();
    assert.deepEqual((await db.query("select id,gift_id,state,snapshot from santa.claims where edition_id=$1 order by gift_id", [edition])).rows, claimsBefore);
    const invites = (await db.query("select payload from santa.outbox where kind='invite' and email in ('avant@example.com','apres@example.com')")).rows;
    assert.equal(invites.length, 2);
    for (const { payload } of invites) {
      assert.equal(payload.mode, "shared_list");
      assert.equal(payload.edition, edition);
    }
    assert.equal((await db.query("select count(*)::int as count from santa.outbox where kind in ('draw','blocked') and payload->>'edition'=$1", [edition])).rows[0].count, 0);
    await user(host);
    const newExchange = new Date(Date.now() + 10 * 86400000).toISOString();
    await call("configure_shared", edition, newExchange, 25);
    await user();
    const reminders = (await db.query("select due_at,payload from santa.outbox where kind='exchange' and payload->>'edition'=$1", [edition])).rows;
    assert.equal(reminders.length, 3);
    assert.ok(reminders.every(({ due_at, payload }) => new Date(due_at).getTime() === Date.parse(newExchange) - 3 * 86400000 && payload.mode === "shared_list"));
    await user(alex);
    await call("claim", edition, reserved, "buy");
  } finally { await db.close(); }
});

test("shared settings ignore the old draw date and a finished shared edition can be followed by a Secret Santa", async () => {
  const { db, call, user } = await fixture();
  try {
    await user(host);
    const edition = await call("create_edition", null, "Famille", draw(), exchange(), 25);
    await call("set_edition_mode", edition, "shared_list");
    const earlierExchange = new Date(Date.now() + 1800000).toISOString();
    await call("configure_shared", edition, earlierExchange, 40);
    const shared = await call("edition", edition);
    assert.equal(Date.parse(shared.exchange_at), Date.parse(earlierExchange));
    assert.equal(shared.budget, 40);
    for (const schedule of [true, false]) {
      await assert.rejects(call("configure", edition, draw(), exchange(), 25, [], "[]", schedule), /listes partagées/);
    }
    const year = shared.year + 1;
    const nextDraw = new Date(Date.UTC(year, 11, 1, 17)).toISOString();
    const nextExchange = new Date(Date.UTC(year, 11, 24, 17)).toISOString();
    await assert.rejects(call("create_edition", shared.group_id, "", nextDraw, nextExchange, 30));
    await user();
    await db.query("update santa.editions set draw_at=now()-interval '2 days',exchange_at=now()-interval '1 day' where id=$1", [edition]);
    await user(host);
    const next = await call("create_edition", shared.group_id, "", nextDraw, nextExchange, 30);
    const nextEdition = await call("edition", next);
    assert.equal(nextEdition.group_id, shared.group_id);
    assert.equal(nextEdition.mode, "secret_santa");
    assert.equal(nextEdition.year, year);
    assert.equal(nextEdition.state, "draft");
  } finally { await db.close(); }
});

test("a shared-list purchase is visible to other groups but never to its recipient after either exchange", async () => {
  const { db, call, user, members } = await fixture();
  try {
    await user(host);
    const shared = await call("create_shared_edition", null, "Famille", exchange(), null);
    await members(shared);
    await user(host);
    const gift = await call("save_gift", null, "Casque", "Sans fil", "[]");
    const ownBefore = await call("member_gifts", shared, host);
    const secret = await call("create_edition", null, "Amis", draw(), exchange(), null);
    await members(secret);
    await user(host);
    await call("configure", secret, draw(), exchange(), null, [host, alex, lea], "[]", true);
    await user();
    await db.query("update santa.editions set draw_at=now()-interval '1 minute' where id=$1", [secret]);
    await user(null, "service_role");
    const job = (await call("due_draws")).find(({ id }) => id === secret);
    assert.equal(await call("finish_draw", secret, job.version, JSON.stringify([
      { giver: lea, receiver: host }, { giver: host, receiver: alex }, { giver: alex, receiver: lea },
    ])), true);
    await user(alex);
    await call("claim", shared, gift, "buy");
    await user(lea);
    await call("reveal", secret);
    assert.equal((await call("recipient_gifts", secret))[0].status, "bought");
    await assert.rejects(call("claim", secret, gift, "reserve"));
    await user();
    await db.query("update santa.editions set draw_at=now()-interval '2 days',exchange_at=now()-interval '1 day' where id=any($1::uuid[])", [[shared, secret]]);
    await user(host);
    assert.deepEqual(await call("member_gifts", shared, host), ownBefore);
    assert.equal((await call("my_gifts"))[0].status ?? null, null);
    assert.deepEqual(await call("recipient_gifts", shared), []);
  } finally { await db.close(); }
});

test("shared lists retain group renaming and personal descriptions in current wishes and reservation snapshots", async () => {
  const { db, call, user, members } = await fixture();
  try {
    await user(host);
    const edition = await call("create_shared_edition", null, "Famille", exchange(), null);
    await members(edition);
    await user(host);
    const group = (await call("edition", edition)).group_id;
    const gift = await call("save_gift", null, "Pull", "Taille M, en bleu", "[]");
    await call("invite", edition, ["en-attente@example.com"]);
    await user(alex);
    await call("claim", edition, gift, "reserve");
    await user(host);
    await call("rename_group", group, "Noël chez nous");
    await call("save_gift", gift, "Pull", "Taille L, en vert", "[]");
    assert.equal((await call("edition", edition)).name, "Noël chez nous");
    assert.equal((await call("groups")).find(({ id }) => id === edition).name, "Noël chez nous");
    const own = (await call("member_gifts", edition, host))[0];
    assert.equal(own.description, "Taille L, en vert");
    assert.equal(own.status ?? null, null);
    assert.equal((await call("my_gifts"))[0].description, "Taille L, en vert");
    await user(alex);
    assert.equal((await call("member_gifts", edition, host))[0].description, "Taille M, en bleu");
    await call("claim", edition, gift, "buy");
    await user(lea);
    assert.equal((await call("edition", edition)).name, "Noël chez nous");
    assert.equal((await call("member_gifts", edition, host))[0].description, "Taille L, en vert");
    await user();
    const mail = (await db.query("select payload from santa.outbox where kind='invite' and email='en-attente@example.com'")).rows[0].payload;
    assert.equal(mail.group, "Noël chez nous");
    assert.equal(mail.mode, "shared_list");
    assert.equal(mail.edition, edition);
  } finally { await db.close(); }
});
