import Link from "next/link";
import { giftClaim, removeGift } from "@/app/actions";
import { ActionForm, Submit } from "@/app/components";
import { priceLabel, safeLink, safeProductImage } from "@/lib/format";
import type { Gift } from "@/lib/types";
import { ProductImage } from "@/app/product-image";
import { ConfirmAction } from "@/app/confirm-action";

const statuses = { reserved: "Réservé par toi", unavailable: "Indisponible", bought: "Déjà acheté" };
const availability: Record<string, string> = {
  instock: "En stock", outofstock: "Rupture de stock", soldout: "Épuisé", preorder: "En précommande",
  backorder: "En réapprovisionnement", instoreonly: "En magasin uniquement", limitedavailability: "Stock limité",
};

export default function GiftCard({ gift, edition, closed = false, ownList = false, shared = false }: { gift: Gift; edition?: string; closed?: boolean; ownList?: boolean; shared?: boolean }) {
  const cover = gift.links.map((offer) => safeProductImage(offer.image)).find(Boolean);
  const coverUrl = cover ? undefined : gift.links.map((offer) => safeLink(offer.url)).find(Boolean)?.href;
  return <article className="panel gift-card stack">
    {(cover || coverUrl) && <ProductImage src={cover?.href} productUrl={coverUrl} className="gift-cover"/>}
    <div className="inline spread start">
      <h3>{gift.name}</h3>
      {!ownList && gift.status && <span className="pill">{statuses[gift.status]}</span>}
    </div>
    {gift.description && <p className="gift-description">{gift.description}</p>}
    {gift.links.length > 0 && <ul className="merchant-list">
      {gift.links.map((offer) => {
        const url = safeLink(offer.url);
        if (!url) return null;
        const image = safeProductImage(offer.image);
        const available = typeof offer.availability === "string" ? offer.availability.split(/[\/#]/).at(-1)?.toLowerCase() : undefined;
        return <li className="offer" key={url.href}>
          <ProductImage src={image?.href} size={60}/>
          <div className="break"><a href={url.href} target="_blank" rel="noopener noreferrer">Voir le produit sur {url.hostname.replace(/^www\d*\./, "")} ↗</a>
            {offer.name && offer.name !== gift.name && <p>{offer.name}</p>}
            {offer.description && offer.description !== gift.description && <details><summary>Description du marchand</summary><p>{offer.description}</p></details>}
            {(typeof offer.price === "number" || available) && <p>{typeof offer.price === "number" ? priceLabel(offer.price, offer.currency) : ""}
              {available && <> <span className="hint">{availability[available] ?? offer.availability}</span></>}</p>}
          </div>
        </li>;
      })}
    </ul>}
    {(!edition || ownList) && <div className="card-actions">
      <Link className="button outline small" href={`/mes-cadeaux/${gift.id}`}>Modifier<span className="sr-only"> · {gift.name}</span></Link>
      <ConfirmAction action={removeGift.bind(null, gift.id)} label="Retirer de ma liste" item={gift.name} question={`Retirer « ${gift.name} » de ta liste ?`}/>
    </div>}
    {edition && !ownList && !closed && (!gift.status || (gift.status === "reserved" && gift.mine)) &&
      <ActionForm action={giftClaim.bind(null, edition, gift.id)} className="inline">
        {gift.status ? <>
          <Submit className="button small" intent="buy">Marquer comme acheté<span className="sr-only"> · {gift.name}</span></Submit>
          <Submit className="text-button" intent="release">Libérer la réservation<span className="sr-only"> · {gift.name}</span></Submit>
        </> : <>
          <Submit className="button small" intent="reserve">Réserver ce cadeau<span className="sr-only"> · {gift.name}</span></Submit>
          {shared && <Submit className="button outline small" intent="buy">Marquer comme acheté<span className="sr-only"> · {gift.name}</span></Submit>}
        </>}
      </ActionForm>}
  </article>;
}
