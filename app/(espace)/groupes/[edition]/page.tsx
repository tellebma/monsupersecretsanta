import Link from "next/link";
import { notFound } from "next/navigation";
import { addHost, configureEdition, configureSharedEdition, invite, removeMember, renameGroup, reveal } from "@/app/actions";
import { ActionForm, ExceptionFields, Submit } from "@/app/components";
import { dateLabel, priceLabel } from "@/lib/format";
import { requireSession } from "@/lib/supabase";
import type { Edition, Gift, SharedInvitation } from "@/lib/types";
import GiftCard from "../../gift-card";
import EditionFields from "../edition-fields";
import MemberRemoval from "../member-removal";
import { GroupInvitation } from "../group-invitation";
import { EditionStatus, GroupProgress, PageHeader } from "@/app/ui";
import EditionMode from "../edition-mode";

export const metadata = { title: "Mon groupe de cadeaux" };
export const dynamic = "force-dynamic";

export default async function EditionPage({ params, searchParams }: {
  params: Promise<{ edition: string }>;
  searchParams: Promise<{ membre?: string }>;
}) {
  const { edition: id } = await params;
  if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) notFound();
  const db = await requireSession();
  const { data, error } = await db.rpc("santa_edition", { p_edition: id });
  if (error) throw new Error(error.message);
  if (!data) notFound();
  const edition = data as Edition;
  const account = edition.owner ? (await db.auth.getClaims()).data?.claims.sub : undefined;
  const canParticipate = !edition.members?.some((member) => member.id === account);
  const shared = edition.mode === "shared_list";
  const { membre } = await searchParams;
  const sharedMembers = edition.shared_members ?? [];
  const participant = sharedMembers.some(({ self }) => self);
  const selectedMember = sharedMembers.find(({ id }) => id === membre) ?? sharedMembers.find(({ self }) => !self) ?? sharedMembers[0];
  let invitation: SharedInvitation | null = null;
  if (edition.owner && (shared || edition.state !== "drawn")) {
    const result = await db.rpc("santa_shared_invitation", { p_edition: id });
    if (result.error) throw new Error(result.error.message);
    invitation = result.data as SharedInvitation | null;
  }
  const closed = Date.parse(edition.exchange_at) <= Date.now();
  let gifts: Gift[] = [];
  if (shared && selectedMember) {
    const result = await db.rpc("santa_member_gifts", { p_edition: id, p_member: selectedMember.id });
    if (result.error) throw new Error(result.error.message);
    gifts = result.data as Gift[];
  } else if (!shared && edition.recipient) {
    const result = await db.rpc("santa_recipient_gifts", { p_edition: id });
    if (result.error) throw new Error(result.error.message);
    gifts = result.data as Gift[];
  }
  return <div className="stack">
    <Link className="back" href="/groupes">← Mes groupes</Link>
    <PageHeader eyebrow={`ÉDITION ${edition.year}`} title={edition.name} action={<EditionStatus state={edition.state} mode={edition.mode}/>}/>
    <GroupProgress state={edition.state} mode={edition.mode}/>
    <dl className="panel facts">
      {!shared && <div><dt>Tirage</dt><dd>{dateLabel(edition.draw_at)}</dd></div>}
      <div><dt>Échange des cadeaux</dt><dd>{dateLabel(edition.exchange_at)}</dd></div>
      {edition.budget && <div><dt>Budget total indicatif</dt><dd>{priceLabel(edition.budget)}</dd></div>}
    </dl>
    {shared && <section className="stack" aria-labelledby="shared-lists-heading">
      <div className="panel stack">
        <div><p className="eyebrow"><span/> LES ENVIES DU GROUPE</p><h2 id="shared-lists-heading">Les listes de cadeaux</h2></div>
        <p>Consulte les souhaits de chacun, réserve une idée ou marque-la comme achetée. La personne qui reçoit le cadeau ne voit ni les réservations ni les achats sur sa liste.</p>
        <Link href="/mes-cadeaux">Compléter ma liste de cadeaux</Link>
        {!participant && <p className="hint">Tu peux consulter les listes en tant qu’organisateur. Ajoute-toi aux participants dans Organisation pour réserver ou marquer un cadeau comme acheté.</p>}
        {sharedMembers.length > 0 ? <nav className="inline" aria-label="Listes des participants">
          {sharedMembers.map((member) => <Link className={`button small${selectedMember?.id === member.id ? "" : " outline"}`}
            href={`/groupes/${id}?membre=${member.id}`} aria-current={selectedMember?.id === member.id ? "page" : undefined} key={member.id}>
            {member.self ? "Ma liste" : member.name} · {member.gift_count} {member.gift_count === 1 ? "souhait" : "souhaits"}
          </Link>)}
        </nav> : <p>Aucun participant n’a encore rejoint le groupe. Les listes apparaîtront ici après leur inscription.</p>}
      </div>
      {selectedMember && <>
        <div><h2>{selectedMember.self ? "Ma liste" : `Les souhaits de ${selectedMember.name}`}</h2>
          {selectedMember.self ? <p className="hint">Tes souhaits restent visibles ici, sans indication des cadeaux réservés ou achetés.</p> :
            closed && <p className="hint">L’échange est terminé. Les listes restent consultables.</p>}</div>
        {gifts.length === 0 && <p className="panel">{selectedMember.self ? "Ta liste est encore vide. Ajoute tes envies depuis Mes cadeaux." : "Cette liste est encore vide. Elle peut être complétée à tout moment."}</p>}
        <div className="card-grid">{gifts.map((gift) => <GiftCard gift={gift} edition={id} closed={closed || !participant} ownList={selectedMember.self} shared key={gift.id}/>)}</div>
      </>}
    </section>}
    {!shared && edition.can_reveal && !edition.recipient && <section className="panel reveal stack">
      <div><p className="eyebrow"><span/> LA SURPRISE T’ATTEND</p><h2>Ton tirage est prêt</h2><p>Découvre à qui tu vas offrir un cadeau.</p></div>
      <ActionForm action={reveal.bind(null, id)}><Submit>Tirer au sort</Submit></ActionForm>
    </section>}
    {!shared && edition.recipient && <section className="stack">
      <div className="panel reveal"><p className="eyebrow"><span/> TON DESTINATAIRE</p><h2>Tu offres un cadeau à {edition.recipient}</h2>
        <p>{gifts.length} {gifts.length === 1 ? "souhait" : "souhaits"} dans sa liste.</p>
        <p>{closed ? "L’échange est terminé." : "Réserve une idée de sa liste, puis marque-la comme achetée."}</p></div>
      {gifts.length === 0 && <p className="panel">Sa liste est encore vide. Elle peut être complétée après le tirage.</p>}
      <div className="card-grid">{gifts.map((gift) => <GiftCard gift={gift} edition={id} closed={closed} key={gift.id}/>)}</div>
    </section>}
    {!shared && !edition.can_reveal && !edition.owner && <p className="panel">{edition.state === "drawn" ?
      "Tu ne fais pas partie de la liste validée pour ce tirage." : "Ton résultat sera disponible ici une fois le tirage effectué."}</p>}
    {edition.owner && <Organization edition={edition} invitation={invitation} canParticipate={canParticipate}/>}
  </div>;
}

function Organization({ edition, invitation, canParticipate }: { edition: Edition; invitation: SharedInvitation | null; canParticipate: boolean }) {
  const { id } = edition;
  const members = edition.members ?? [];
  const closed = Date.parse(edition.exchange_at) <= Date.now();
  if (edition.mode === "shared_list") return <section className="stack">
    <div className="page-header"><h2>Organisation</h2>
      {closed && <Link className="button outline" href={`/groupes/nouveau?groupe=${edition.group_id}`}>Créer la prochaine édition</Link>}
    </div>
    <div className="organization-grid">
      {closed ? <div className="panel stack"><h3>Échange terminé</h3><p>Les listes restent consultables. Crée la prochaine édition pour préparer un nouvel échange.</p></div> : <ActionForm action={configureSharedEdition.bind(null, id)} className="panel stack">
        <h3>Préparer l’échange de cadeaux</h3>
        <EditionFields edition={edition}/>
        <p className="hint">Tous les participants peuvent consulter les listes du groupe. Les invitations restent ouvertes.</p>
        <Submit>Enregistrer les modifications</Submit>
      </ActionForm>}
      <div className="stack">
        <GroupInvitation edition={id} group={edition.name} invitation={invitation} mode={edition.mode} open/>
        <details className="panel stack"><summary>Inviter aussi par e-mail</summary>
          <ActionForm action={invite.bind(null, id)} className="stack tight">
            <label>Adresses mail<textarea name="emails" rows={3} required placeholder="Une adresse par ligne"/></label>
            <Submit className="button outline">Envoyer les invitations</Submit>
          </ActionForm>
          {Boolean(edition.pending?.length) && <div><b>En attente</b><ul className="pending">{edition.pending?.map((mail) => <li key={mail}>{mail}</li>)}</ul></div>}
        </details>
        {canParticipate && <ActionForm action={addHost.bind(null, id)} className="panel stack">
          <h3>Participer à mon groupe</h3>
          <label>Nom d’affichage<input name="name" maxLength={80} required/></label>
          <p className="hint">Ajoute ton nom pour partager tes souhaits et préparer les cadeaux des autres participants.</p>
          <Submit className="button outline">M’ajouter aux participants</Submit>
        </ActionForm>}
      </div>
    </div>
    <GroupSettings edition={edition}/>
  </section>;
  return <section className="stack">
    <div className="page-header">
      <h2>Organisation</h2>
      {edition.state === "drawn" && <Link className="button outline" href={`/groupes/nouveau?groupe=${edition.group_id}`}>Créer la prochaine édition</Link>}
    </div>
    {!closed && <EditionMode edition={id} drawn={edition.state === "drawn"}/>}
    {edition.state === "blocked" && <p className="feedback error">Le tirage n’a pas pu être réalisé. Vérifie la liste, les exceptions et les trois années précédentes, puis programme une nouvelle date.</p>}
    {edition.state === "drawn" ? <div className="panel stack">
      <p>Ce tirage est définitif. Chaque participant peut ouvrir son propre résultat.</p>
      <h3>Listes de souhaits</h3>
      <ul className="pending">{members.filter((member) => member.selected).map((member) => <li key={member.id}>
        {member.name} · {member.gift_count} {member.gift_count === 1 ? "souhait" : "souhaits"}
      </li>)}</ul>
    </div> :
      <div className="organization-grid">
        <div className="stack">
          <GroupInvitation edition={id} group={edition.name} invitation={invitation} mode={edition.mode} open={edition.state !== "scheduled"}/>
          <details className="panel">
            <summary>Inviter aussi par e-mail</summary>
            {edition.state === "scheduled" ? <p>Les inscriptions sont closes. Tu peux les rouvrir avant le tirage.</p> :
              <ActionForm action={invite.bind(null, id)} className="stack tight">
                <label>Adresses mail<textarea name="emails" rows={3} required placeholder="Une adresse par ligne"/></label>
                <Submit className="button outline">Envoyer les invitations</Submit>
              </ActionForm>}
            {Boolean(edition.pending?.length) && <div><b>En attente</b><ul className="pending">{edition.pending?.map((mail) => <li key={mail}>{mail}</li>)}</ul></div>}
          </details>
          {edition.state !== "scheduled" && canParticipate && <ActionForm action={addHost.bind(null, id)} className="panel stack">
            <h3>Participer à mon groupe</h3>
            <p className="hint">Tu organises ce Secret Santa. Ajoute aussi ton nom si tu souhaites recevoir et offrir un cadeau.</p>
            <label>Nom d’affichage<input name="name" maxLength={80} required/></label>
            <Submit className="button outline">M’ajouter aux participants</Submit>
          </ActionForm>}
        </div>
        <ActionForm action={configureEdition.bind(null, id)} className="panel stack">
          <div><span className="card-kicker">ÉTAPE 2</span><h3>Préparer le tirage</h3><p>Choisis les dates et les participants, puis programme le tirage.</p></div>
          <EditionFields edition={edition}/>
          <fieldset><legend>Participants retenus</legend>
            {members.length ? members.map((member) => <label className="check-row" key={member.id}>
              <input type="checkbox" name="member" value={member.id} defaultChecked={member.selected}/>
              <span className="break">{member.name}<small>{member.email}</small><small>{member.gift_count} {member.gift_count === 1 ? "souhait" : "souhaits"}</small></span>
            </label>) : <p className="hint">Les invités apparaissent ici après avoir rejoint le groupe.</p>}
          </fieldset>
          {members.length > 1 && <details className="disclosure" open={Boolean(edition.exceptions?.length)}>
            <summary>Exceptions au tirage{edition.exceptions?.length ? ` · ${edition.exceptions.length}` : " (facultatif)"}</summary>
            <ExceptionFields key={members.map(({ id }) => id).join(":")} members={members} initial={edition.exceptions}/>
          </details>}
          <p className="hint">Valider la liste ferme les inscriptions. Le tirage se lance ensuite à la date indiquée.</p>
          <div className="inline">
            <Submit intent="schedule">Valider et programmer</Submit>
            <Submit className="button outline" intent="draft">{edition.state === "scheduled" ? "Rouvrir les inscriptions" : "Enregistrer le brouillon"}</Submit>
          </div>
        </ActionForm>
      </div>}
    <GroupSettings edition={edition}/>
  </section>;
}

function GroupSettings({ edition }: { edition: Edition }) {
  const { id } = edition;
  const members = edition.members ?? [];
  return <div className="settings-grid">
      <details className="panel">
        <summary>Modifier le nom du groupe</summary>
        <ActionForm action={renameGroup.bind(null, edition.group_id)} className="stack tight">
          <label>Nom du groupe<input key={edition.name} name="name" defaultValue={edition.name} maxLength={100} required autoComplete="off"/></label>
          <p className="hint">Ce nom est commun à toutes les éditions du groupe.</p>
          <div><Submit>Enregistrer le nom</Submit></div>
        </ActionForm>
      </details>
      {(edition.mode === "shared_list" || edition.state !== "drawn") && members.length > 0 && <details className="panel">
        <summary>Gérer les participants</summary>
        <MemberRemoval action={removeMember.bind(null, id)} members={members} scheduled={edition.state === "scheduled"}/>
      </details>}
    </div>;
}
