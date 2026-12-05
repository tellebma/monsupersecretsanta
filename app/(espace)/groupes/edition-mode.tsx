"use client";

import { useState } from "react";
import { setEditionMode } from "@/app/actions";
import { ActionForm, Submit } from "@/app/components";

export default function EditionMode({ edition, drawn }: { edition: string; drawn: boolean }) {
  const [confirming, setConfirming] = useState(false);
  return <section className="panel stack" aria-labelledby="edition-mode-heading">
    <h3 id="edition-mode-heading">Passer aux listes de cadeaux partagées</h3>
    <p>Pour un Noël en famille, chacun peut consulter les souhaits des autres et choisir à qui offrir un cadeau.</p>
    {!confirming ? <button className="button outline" type="button" onClick={() => setConfirming(true)}>Changer le fonctionnement du groupe</button> :
      <ActionForm action={setEditionMode.bind(null, edition)} className="stack tight">
        <input type="hidden" name="mode" value="shared_list"/>
        <p>Tous les membres auront accès aux listes de cadeaux du groupe. Les réservations et les achats resteront cachés à la personne qui reçoit le cadeau.</p>
        <p>{drawn ? "Le tirage ne déterminera plus à qui offrir un cadeau." : "Aucun tirage ne sera effectué."} Les réservations et achats déjà enregistrés seront conservés. Le retour au Secret Santa n’est pas proposé pour cette édition.</p>
        <div className="inline">
          <Submit>Confirmer le passage aux listes partagées</Submit>
          <button type="button" className="button outline" onClick={() => setConfirming(false)}>Annuler</button>
        </div>
      </ActionForm>}
  </section>;
}
