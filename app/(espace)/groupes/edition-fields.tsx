"use client";

import { useState } from "react";
import type { Edition } from "@/lib/types";
import { dateInput } from "@/lib/format";

export default function EditionFields({ edition, initialMode }: { edition?: Edition; initialMode?: Edition["mode"] }) {
  const [mode, setMode] = useState(edition?.mode ?? initialMode ?? "secret_santa");
  const shared = mode === "shared_list";
  return <>
    {!edition && <fieldset>
      <legend>Comment veux-tu offrir les cadeaux ?</legend>
      <label className="check-row"><input type="radio" name="mode" value="secret_santa" checked={!shared} onChange={() => setMode("secret_santa")}/>
        <span>Secret Santa<small>Un tirage attribue une personne à chacun.</small></span>
      </label>
      <label className="check-row"><input type="radio" name="mode" value="shared_list" checked={shared} onChange={() => setMode("shared_list")}/>
        <span>Listes de cadeaux partagées<small>Chacun consulte les souhaits des autres et peut leur offrir un cadeau, sans tirage.</small></span>
      </label>
    </fieldset>}
    {shared && <p className="hint">Les réservations et les achats sur ta propre liste te restent cachés pour préserver la surprise.</p>}
    <div className="split">
      {!shared && <label>Date et heure du tirage<input type="datetime-local" name="draw" required defaultValue={edition ? dateInput(edition.draw_at) : undefined}/></label>}
      <label>Date et heure de l’échange<input type="datetime-local" name="exchange" required defaultValue={edition ? dateInput(edition.exchange_at) : undefined}/></label>
    </div>
    <p className="hint">Heures de Paris. {shared ? "Chacun peut compléter sa liste depuis Mes cadeaux." : "Les listes de cadeaux restent modifiables après le tirage."}</p>
    <label>Budget total indicatif (€)<input type="number" name="budget" step="0.01" min="0.01" max="99999999.99" defaultValue={edition?.budget ?? undefined} placeholder="Facultatif"/></label>
  </>;
}
