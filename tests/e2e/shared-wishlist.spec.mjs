import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import pg from "pg";
import { demoEmail, localPassword } from "../../scripts/preprod-data.mjs";

async function signIn(page, person) {
  await page.goto("/connexion");
  await page.getByLabel("Adresse mail").fill(demoEmail(person));
  await page.getByLabel("Mot de passe", { exact: true }).fill(localPassword);
  await page.getByRole("button", { name: "Se connecter", exact: true }).click();
  await expect(page).toHaveURL(/\/groupes$/);
}

function gift(page, title) {
  return page.getByRole("article").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
}

async function join(page, invitation, name, editionUrl) {
  await page.goto(invitation);
  await page.getByLabel("Quel est votre nom ?").selectOption({ label: name });
  await page.getByRole("button", { name: "C’est moi, continuer", exact: true }).click();
  await page.getByRole("button", { name: `Rejoindre en tant que ${name}`, exact: true }).click();
  await expect(page).toHaveURL(editionUrl);
}

test("trois comptes partagent leurs listes sans révéler les réservations et achats au destinataire", async ({ page, browser, browserName, baseURL }) => {
  test.setTimeout(90_000);
  const guestContext = await browser.newContext({ baseURL, viewport: page.viewportSize() });
  const observerContext = await browser.newContext({ baseURL, viewport: page.viewportSize() });
  const recipient = await guestContext.newPage();
  const observer = await observerContext.newPage();
  const db = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
  try {
    await db.connect();
    await signIn(page, "camille");
    await page.getByRole("link", { name: "Créer un groupe", exact: true }).click();
    const name = `Listes famille QA ${randomUUID().slice(0, 8)}`;
    await page.getByLabel("Nom du groupe").fill(name);
    await page.getByRole("radio", { name: /^Listes de cadeaux partagées/ }).check();
    await expect(page.getByLabel("Date et heure du tirage")).toHaveCount(0);
    await page.getByLabel("Date et heure de l’échange").fill(new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 16));
    await page.getByRole("button", { name: "Créer le groupe", exact: true }).click();
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    const editionUrl = page.url();
    const edition = new URL(editionUrl).pathname.split("/").at(-1);
    await expect(page.getByText("Listes partagées", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Préparer le tirage", exact: true })).toHaveCount(0);
    await page.getByLabel("Noms des participants").fill("Léa listes QA\nNora listes QA");
    await page.getByRole("button", { name: "Créer l’invitation du groupe", exact: true }).click();
    const invitation = await page.getByLabel("Lien d’invitation du groupe").inputValue();
    await signIn(recipient, "lea");
    await join(recipient, invitation, "Léa listes QA", editionUrl);
    await signIn(observer, "nora");
    await join(observer, invitation, "Nora listes QA", editionUrl);
    const recipientId = (await db.query("select id from auth.users where email=$1", [demoEmail("lea")])).rows[0].id;
    const title = `Livre surprise QA ${randomUUID().slice(0, 8)}`;
    await db.query("insert into santa.gifts(owner_id,name,description) values($1,$2,'Une idée pour Noël')", [recipientId, title]);

    // The organizer can read the group before opting into participation.
    await page.goto(`${editionUrl}?membre=${recipientId}`);
    await expect(gift(page, title)).toBeVisible();
    await expect(gift(page, title).getByRole("button")).toHaveCount(0);
    await expect(page.getByText("Ajoute-toi aux participants", { exact: false })).toBeVisible();
    await page.getByLabel("Nom d’affichage").fill("Camille listes QA");
    await page.getByRole("button", { name: "M’ajouter aux participants", exact: true }).click();
    await expect(gift(page, title).getByRole("button", { name: /^Réserver ce cadeau/ })).toBeVisible();
    await gift(page, title).getByRole("button", { name: /^Réserver ce cadeau/ }).click();
    await expect(gift(page, title).getByText("Réservé par toi", { exact: true })).toBeVisible();

    await observer.goto(`${editionUrl}?membre=${recipientId}`);
    await expect(gift(observer, title).getByText("Indisponible", { exact: true })).toBeVisible();
    await expect(gift(observer, title).getByRole("button")).toHaveCount(0);
    await recipient.goto(`${editionUrl}?membre=${recipientId}`);
    await expect(gift(recipient, title)).toBeVisible();
    await expect(gift(recipient, title).getByText(/Réservé par toi|Indisponible|Déjà acheté/)).toHaveCount(0);
    await expect(gift(recipient, title).getByRole("button", { name: /Réserver|acheté/ })).toHaveCount(0);

    await gift(page, title).getByRole("button", { name: /^Marquer comme acheté/ }).click();
    await expect(gift(page, title).getByText("Déjà acheté", { exact: true })).toBeVisible();
    await observer.reload();
    await expect(gift(observer, title).getByText("Déjà acheté", { exact: true })).toBeVisible();
    await recipient.reload();
    await expect(gift(recipient, title).getByText(/Réservé par toi|Indisponible|Déjà acheté/)).toHaveCount(0);
    await recipient.goto("/mes-cadeaux");
    await expect(gift(recipient, title)).toBeVisible();
    await expect(gift(recipient, title).getByText("Déjà acheté", { exact: true })).toHaveCount(0);

    const directTitle = `Cadeau direct QA ${randomUUID().slice(0, 8)}`;
    await db.query("insert into santa.gifts(owner_id,name,description) values($1,$2,'Achat direct')", [recipientId, directTitle]);
    await page.reload();
    await gift(page, directTitle).getByRole("button", { name: /^Marquer comme acheté/ }).click();
    await expect(gift(page, directTitle).getByText("Déjà acheté", { exact: true })).toBeVisible();
    // Run the automated accessibility audit on Chromium (desktop and mobile).
    // Firefox on Windows crashes inside axe's frame evaluation with three tabs;
    // the functional and privacy assertions below still run on every engine.
    if (browserName === "chromium") {
      const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
      expect(violations.map(({ id }) => id)).toEqual([]);
    }

    // Closing an edition enables the next one without revealing purchases.
    await db.query("update santa.editions set draw_at=now()-interval '2 days',exchange_at=now()-interval '1 day' where id=$1", [edition]);
    await recipient.goto(`${editionUrl}?membre=${recipientId}`);
    await expect(gift(recipient, title)).toBeVisible();
    await expect(gift(recipient, title).getByText("Déjà acheté", { exact: true })).toHaveCount(0);
    await recipient.goto("/mes-cadeaux");
    await expect(gift(recipient, title)).toBeVisible();
    await expect(gift(recipient, title).getByText("Déjà acheté", { exact: true })).toHaveCount(0);
    await page.reload();
    await page.getByRole("link", { name: "Créer la prochaine édition", exact: true }).click();
    await expect(page.getByRole("radio", { name: /^Listes de cadeaux partagées/ })).toBeChecked();
    await expect(page.getByLabel("Date et heure du tirage")).toHaveCount(0);
  } finally {
    await db.end();
    await guestContext.close();
    await observerContext.close();
  }
});

test("l’organisateur confirme la conversion d’un tirage programmé en listes partagées", async ({ page }) => {
  const db = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
  const group = randomUUID();
  const edition = randomUUID();
  const name = `Conversion listes QA ${edition.slice(0, 8)}`;
  try {
    await db.connect();
    const people = (await db.query("select id,email from auth.users where email=any($1) order by email", [[demoEmail("camille"), demoEmail("lea")]])).rows;
    expect(people).toHaveLength(2);
    await db.query("insert into santa.groups(id,owner_id,name) values($1,$2,$3)", [group, people[0].id, name]);
    await db.query(`insert into santa.editions(id,group_id,year,draw_at,exchange_at,state)
      values($1,$2,extract(year from (now()+interval '20 days') at time zone 'Europe/Paris'),
        now()+interval '1 day',now()+interval '20 days','scheduled')`, [edition, group]);
    for (const [index, person] of people.entries()) {
      await db.query("insert into santa.members(edition_id,user_id,name,email) values($1,$2,$3,$4)", [edition, person.id, ["Camille conversion QA", "Léa conversion QA"][index], person.email]);
    }
    await signIn(page, "camille");
    await page.goto(`/groupes/${edition}`);
    await expect(page.getByText("Tirage programmé", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Changer le fonctionnement du groupe", exact: true }).click();
    await expect(page.getByText("Tous les membres auront accès aux listes de cadeaux du groupe.", { exact: false })).toBeVisible();
    await page.getByRole("button", { name: "Annuler", exact: true }).click();
    await expect(page.getByText("Tirage programmé", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Changer le fonctionnement du groupe", exact: true }).click();
    await page.getByRole("button", { name: "Confirmer le passage aux listes partagées", exact: true }).click();
    await expect(page.getByText("Listes partagées", { exact: true })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Listes des participants", exact: true }).getByRole("link", { name: /^Léa conversion QA/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Valider et programmer", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Tirer au sort", exact: true })).toHaveCount(0);
    expect((await db.query("select mode,state from santa.editions where id=$1", [edition])).rows).toEqual([{ mode: "shared_list", state: "draft" }]);
  } finally {
    await db.end();
  }
});
