-- Keep the existing private-schema RPC boundary. Shared lists never expose
-- purchase metadata to the gift owner, including after the exchange date.
alter table santa.editions add column mode text not null default 'secret_santa'
  check (mode in ('secret_santa','shared_list'));
alter table santa.editions add constraint shared_lists_do_not_draw
  check (mode <> 'shared_list' or state = 'draft');

-- A shared-list buyer need not have a draw. Keep historical claims when a
-- participant leaves; access is checked against current membership in the RPC.
alter table santa.claims drop constraint claims_edition_id_giver_id_fkey;
alter table santa.claims add foreign key (edition_id) references santa.editions;
alter table santa.claims add foreign key (giver_id) references auth.users;

create function public.santa_create_shared_edition(p_group uuid,p_name text,p_exchange timestamptz,p_budget numeric) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_group uuid := p_group; v_id uuid;
begin
  if auth.uid() is null then raise exception 'Connectez-vous.'; end if;
  if p_exchange is null or p_exchange <= now() then raise exception 'Choisissez une date d’échange à venir.'; end if;
  if p_group is null then
    insert into santa.groups(owner_id,name) values(auth.uid(),trim(p_name)) returning id into v_group;
  else
    perform 1 from santa.groups where id=p_group and owner_id=auth.uid() for update;
    if not found then raise exception 'Groupe inaccessible.'; end if;
    if exists(select 1 from santa.editions where group_id=p_group and
      (year>=extract(year from p_exchange at time zone 'Europe/Paris') or exchange_at>now())) then
      raise exception 'Créez une édition ultérieure après la fin de l’édition précédente.';
    end if;
  end if;
  insert into santa.editions(group_id,year,draw_at,exchange_at,budget,mode)
    values(v_group,extract(year from p_exchange at time zone 'Europe/Paris'),
      now(),p_exchange,p_budget,'shared_list') returning id into v_id;
  return v_id;
end
$$;

create function public.santa_set_edition_mode(p_edition uuid,p_mode text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_edition santa.editions;
begin
  if not santa.owned(p_edition) then raise exception 'Groupe inaccessible.'; end if;
  select * into v_edition from santa.editions where id=p_edition for update;
  if p_mode is distinct from 'shared_list' then raise exception 'Choisissez le mode listes partagées.'; end if;
  if v_edition.mode='shared_list' then return; end if;
  if v_edition.exchange_at<=now() then raise exception 'Cet échange est terminé.'; end if;
  update santa.editions set mode='shared_list',state='draft',draw_at=least(draw_at,now()),version=version+1 where id=p_edition;
  -- No more draw notifications after conversion. Reservations stay intact.
  delete from santa.outbox where sent_at is null and payload->>'edition'=p_edition::text
    and kind in ('draw','blocked');
  update santa.outbox set payload=payload||jsonb_build_object('mode','shared_list')
    where sent_at is null and payload->>'edition'=p_edition::text;
  update santa.outbox o set payload=o.payload||jsonb_build_object('mode','shared_list','edition',p_edition)
    from santa.invites i where i.edition_id=p_edition and o.event_key='invite:'||i.id and o.sent_at is null;
end
$$;

create function public.santa_configure_shared(p_edition uuid,p_exchange timestamptz,p_budget numeric) returns void
language plpgsql security definer set search_path = '' as $$
declare v_edition santa.editions;
begin
  if not santa.owned(p_edition) then raise exception 'Groupe inaccessible.'; end if;
  select * into v_edition from santa.editions where id=p_edition for update;
  if v_edition.mode<>'shared_list' then raise exception 'Ce groupe utilise un tirage au sort.'; end if;
  if v_edition.exchange_at<=now() or p_exchange is null or p_exchange<=now() or p_exchange<=v_edition.draw_at then
    raise exception 'Choisissez une date d’échange à venir.';
  end if;
  if extract(year from p_exchange at time zone 'Europe/Paris')<>v_edition.year then
    raise exception 'L’échange doit se dérouler dans l’année de cette édition.';
  end if;
  update santa.editions set exchange_at=p_exchange,budget=p_budget,version=version+1 where id=p_edition;
  update santa.outbox set due_at=p_exchange-interval '3 days',
    payload=payload||jsonb_build_object('mode','shared_list')
    where sent_at is null and kind='exchange' and payload->>'edition'=p_edition::text;
end
$$;

create function public.santa_member_gifts(p_edition uuid,p_member uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not exists(select 1 from santa.editions e
    where e.id=p_edition and e.mode='shared_list' and
      (santa.owned(e.id) or exists(select 1 from santa.members m where m.edition_id=e.id and m.user_id=auth.uid())))
    or not exists(select 1 from santa.members where edition_id=p_edition and user_id=p_member) then
    raise exception 'Liste inaccessible.';
  end if;
  -- Do not join claims at all for the beneficiary: neither status, snapshots,
  -- archived gifts nor sorting may reveal whether someone chose a gift.
  if p_member=auth.uid() then
    return (select coalesce(jsonb_agg(jsonb_build_object('id',g.id,'name',g.name,
      'description',g.description,'links',g.links) order by g.created_at desc),'[]')
      from santa.gifts g where g.owner_id=auth.uid() and not g.archived);
  end if;
  return (select coalesce(jsonb_agg(
    (case when c.giver_id=auth.uid() and c.edition_id=p_edition then c.snapshot
      else jsonb_build_object('name',g.name,'description',g.description,'links',g.links) end)
    || jsonb_build_object('id',g.id,'status',case when c.state='bought' then 'bought'
      when c.state='reserved' and c.giver_id=auth.uid() and c.edition_id=p_edition then 'reserved'
      when c.state='reserved' then 'unavailable' end,
      'mine',coalesce(c.giver_id=auth.uid() and c.edition_id=p_edition,false))
    order by g.created_at desc),'[]')
    from santa.gifts g left join santa.claims c on c.gift_id=g.id and
      (c.state='bought' or (c.state='reserved' and c.expires_at>now()))
    where g.owner_id=p_member and (not g.archived or (c.giver_id=auth.uid() and c.edition_id=p_edition)));
end
$$;

revoke all on function public.santa_create_shared_edition(uuid,text,timestamptz,numeric),
  public.santa_set_edition_mode(uuid,text), public.santa_configure_shared(uuid,timestamptz,numeric),
  public.santa_member_gifts(uuid,uuid) from public, anon, authenticated;
grant execute on function public.santa_create_shared_edition(uuid,text,timestamptz,numeric),
  public.santa_set_edition_mode(uuid,text), public.santa_configure_shared(uuid,timestamptz,numeric),
  public.santa_member_gifts(uuid,uuid) to authenticated;


create or replace function public.santa_groups() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',e.id,'group_id',g.id,'name',g.name,'year',e.year,'draw_at',e.draw_at,
    'exchange_at',e.exchange_at,'state',e.state,'mode',e.mode,'owner',g.owner_id=auth.uid()
  ) order by e.year desc, e.draw_at), '[]')
  from santa.editions e join santa.groups g on g.id=e.group_id
  left join santa.members m on m.edition_id=e.id and m.user_id=auth.uid()
  where g.owner_id=auth.uid() or m.user_id is not null
$$;

create or replace function public.santa_edition(p_edition uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_owner boolean := santa.owned(p_edition); v_result jsonb;
begin
  if not v_owner and not exists (
    select 1 from santa.members where edition_id=p_edition and user_id=auth.uid()
  ) then return null; end if;
  select jsonb_build_object('id',e.id,'group_id',g.id,'name',g.name,'year',e.year,
    'state',e.state,'mode',e.mode,'draw_at',e.draw_at,'exchange_at',e.exchange_at,'budget',e.budget,
    'owner',v_owner,'can_reveal', e.mode='secret_santa' and d.giver_id is not null,
    'recipient',case when e.mode='secret_santa' and d.revealed then r.name end)
  into v_result from santa.editions e join santa.groups g on g.id=e.group_id
  left join santa.draws d on d.edition_id=e.id and d.giver_id=auth.uid()
  left join santa.members r on r.edition_id=e.id and r.user_id=d.receiver_id where e.id=p_edition;
  if v_owner then
    v_result := v_result || jsonb_build_object(
      'members',coalesce((select jsonb_agg(jsonb_build_object('id',user_id,'name',name,'email',email,'selected',selected,
          'gift_count',(select count(*) from santa.gifts gift where gift.owner_id=member.user_id and not gift.archived)) order by name)
        from santa.members member where edition_id=p_edition),'[]'),
      'pending',coalesce((select jsonb_agg(email order by email)
        from santa.invites where edition_id=p_edition and accepted_by is null),'[]'),
      'exceptions',coalesce((select jsonb_agg(jsonb_build_array(first_id,second_id))
        from santa.exceptions where edition_id=p_edition),'[]')
    );
  end if;
  if v_result->>'mode'='shared_list' then
    v_result := v_result || jsonb_build_object('shared_members',coalesce((
      select jsonb_agg(jsonb_build_object('id',m.user_id,'name',m.name,'self',m.user_id=auth.uid(),
        'gift_count',(select count(*) from santa.gifts g where g.owner_id=m.user_id and not g.archived)) order by m.name)
      from santa.members m where m.edition_id=p_edition),'[]'));
  end if;
  return v_result;
end
$$;

create or replace function public.santa_configure(p_edition uuid,p_draw timestamptz,p_exchange timestamptz,
  p_budget numeric,p_members uuid[],p_exceptions jsonb,p_schedule boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare v_edition santa.editions; v_pair jsonb; v_a uuid; v_b uuid;
begin
  if not santa.owned(p_edition) then raise exception 'Groupe inaccessible.'; end if;
  select * into v_edition from santa.editions where id=p_edition for update;
  if v_edition.mode='shared_list' then raise exception 'Ce groupe utilise des listes partagées, sans tirage.'; end if;
  if v_edition.state='drawn' then raise exception 'Le tirage est définitif.'; end if;
  if p_exchange<=p_draw or (p_schedule and p_draw<=now()) then
    raise exception 'Choisissez un futur tirage, avant la date de l’échange.';
  end if;
  if extract(year from p_exchange at time zone 'Europe/Paris')<>v_edition.year then
    raise exception 'L’échange doit se dérouler dans l’année de cette édition.';
  end if;
  if p_schedule and (select count(*) from santa.members where edition_id=p_edition and user_id=any(p_members))<2 then
    raise exception 'Sélectionnez au moins deux participants qui ont rejoint le groupe.';
  end if;
  update santa.members set selected=user_id=any(p_members) where edition_id=p_edition;
  delete from santa.exceptions where edition_id=p_edition;
  for v_pair in select value from jsonb_array_elements(p_exceptions) loop
    v_a := (v_pair->>0)::uuid; v_b := (v_pair->>1)::uuid;
    if v_a is distinct from v_b then
      insert into santa.exceptions values(p_edition,least(v_a,v_b),greatest(v_a,v_b)) on conflict do nothing;
    end if;
  end loop;
  update santa.editions set draw_at=p_draw,exchange_at=p_exchange,budget=p_budget,
    state=case when p_schedule then 'scheduled' else 'draft' end,version=version+1 where id=p_edition;
end
$$;

create or replace function public.santa_my_gifts() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',g.id,'name',g.name,'description',g.description,'links',g.links,
    'status',case when exists (select 1 from santa.claims c join santa.editions e on e.id=c.edition_id
      where c.gift_id=g.id and c.state='bought' and e.mode='secret_santa' and e.exchange_at<=now()
      and not exists(select 1 from santa.members m join santa.editions se on se.id=m.edition_id
        where m.user_id=auth.uid() and se.mode='shared_list')) then 'bought' end)
    order by g.created_at desc),'[]')
  from santa.gifts g where g.owner_id=auth.uid() and not g.archived
$$;

create or replace function public.santa_recipient_gifts(p_edition uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(
    (case when c.giver_id=auth.uid() and c.edition_id=p_edition then c.snapshot
      else jsonb_build_object('name',g.name,'description',g.description,'links',g.links) end)
    || jsonb_build_object('id',g.id,'status',case
      when c.state='bought' then 'bought'
      when c.state='reserved' and c.giver_id=auth.uid() and c.edition_id=p_edition then 'reserved'
      when c.state='reserved' then 'unavailable' end,
      'mine',coalesce(c.giver_id=auth.uid() and c.edition_id=p_edition,false))
    order by g.created_at desc),'[]')
  from santa.draws d join santa.editions e on e.id=d.edition_id and e.mode='secret_santa' join santa.gifts g on g.owner_id=d.receiver_id
  left join santa.claims c on c.gift_id=g.id and (c.state='bought' or (c.state='reserved' and c.expires_at>now()))
  where d.edition_id=p_edition and d.giver_id=auth.uid() and d.revealed
    and (not g.archived or (c.giver_id=auth.uid() and c.edition_id=p_edition))
$$;

create or replace function public.santa_claim(p_edition uuid,p_gift uuid,p_action text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_gift santa.gifts; v_claim santa.claims; v_email text; v_exchange timestamptz; v_mode text;
begin
  select e.exchange_at,e.mode into v_exchange,v_mode from santa.editions e where e.id=p_edition for update;
  if auth.uid() is null or not found then raise exception 'Cadeau inaccessible.'; end if;
  select email into v_email from santa.members where edition_id=p_edition and user_id=auth.uid();
  if not found then raise exception 'Cadeau inaccessible.'; end if;
  select g.* into v_gift from santa.gifts g where g.id=p_gift and g.owner_id<>auth.uid() and (
    (v_mode='shared_list' and exists(select 1 from santa.members m where m.edition_id=p_edition and m.user_id=g.owner_id))
    or (v_mode='secret_santa' and exists(select 1 from santa.draws d where d.edition_id=p_edition
      and d.giver_id=auth.uid() and d.receiver_id=g.owner_id and d.revealed))) for update of g;
  if not found then raise exception 'Cadeau inaccessible.'; end if;
  if now()>=v_exchange then raise exception 'Cet échange est terminé.'; end if;
  update santa.claims set state='expired' where gift_id=p_gift and state='reserved' and expires_at<=now();
  select * into v_claim from santa.claims where gift_id=p_gift and state in ('reserved','bought');
  if p_action='reserve' or (p_action='buy' and v_mode='shared_list' and v_claim.id is null) then
    if v_gift.archived then raise exception 'Ce cadeau a été retiré de la liste.'; end if;
    if v_claim.id is not null then raise exception 'Ce cadeau est déjà indisponible.'; end if;
    insert into santa.claims(gift_id,edition_id,giver_id,state,expires_at,snapshot)
      values(p_gift,p_edition,auth.uid(),case when p_action='buy' then 'bought' else 'reserved' end,now()+interval '14 days',
        jsonb_build_object('name',v_gift.name,'description',v_gift.description,'links',v_gift.links))
      returning * into v_claim;
    if p_action='reserve' then
    perform santa.queue('reservation:'||v_claim.id,'reservation',v_email,
      jsonb_build_object('claim',v_claim.id,'edition',p_edition,'gift',v_gift.name),now()+interval '5 days');
    end if;
  elsif p_action in ('buy','release') then
    if v_claim.id is null or v_claim.giver_id<>auth.uid() or v_claim.edition_id<>p_edition or v_claim.state<>'reserved' then
      raise exception 'Cette réservation est arrivée à échéance ou n’est plus disponible.';
    end if;
    update santa.claims set state=case when p_action='buy' then 'bought' else 'released' end where id=v_claim.id;
  else raise exception 'Action inconnue.';
  end if;
end
$$;

create or replace function public.santa_invitation_preview(p_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_preview jsonb;
begin
  if p_token is null or p_token !~ '^[a-f0-9]{64}$' then return null; end if;
  select jsonb_build_object('group',g.name,'mode',e.mode,
    'organizer',coalesce(nullif(trim(m.name),''),nullif(left(trim(u.raw_user_meta_data->>'full_name'),80),'')),
    'shared',true,'open',e.state in ('draft','blocked'),
    'participants',case when e.state in ('draft','blocked') then coalesce((
      select jsonb_agg(jsonb_build_object('id',n.id,'name',n.name,'available',n.user_id is null) order by n.name)
      from santa.invitation_names n where n.edition_id=e.id
    ),'[]'::jsonb) else '[]'::jsonb end)
  into v_preview from santa.shared_invitations s
  join santa.editions e on e.id=s.edition_id
  join santa.groups g on g.id=e.group_id
  join auth.users u on u.id=g.owner_id
  left join santa.members m on m.edition_id=e.id and m.user_id=g.owner_id
  where s.token=p_token;
  if found then return v_preview; end if;
  -- Keep existing personal email invitation links working.
  return (select jsonb_build_object('group',g.name,'mode',e.mode,
    'organizer',coalesce(nullif(trim(m.name),''),nullif(left(trim(u.raw_user_meta_data->>'full_name'),80),'')))
    from santa.invites i join santa.editions e on e.id=i.edition_id
    join santa.groups g on g.id=e.group_id join auth.users u on u.id=g.owner_id
    left join santa.members m on m.edition_id=e.id and m.user_id=g.owner_id
    where i.token_hash=sha256(convert_to(p_token,'UTF8')) and i.accepted_by is null and e.state in ('draft','blocked'));
end
$$;

create or replace function public.santa_invite(p_edition uuid,p_emails text[]) returns int
language plpgsql security definer set search_path = '' as $$
declare v_edition santa.editions; v_email text; v_token text; v_id uuid; v_count int := 0;
begin
  if not santa.owned(p_edition) then raise exception 'Groupe inaccessible.'; end if;
  select * into v_edition from santa.editions where id=p_edition for update;
  if v_edition.state not in ('draft','blocked') then raise exception 'Rouvrez la liste pour inviter des participants.'; end if;
  if cardinality(p_emails) not between 1 and 100 then raise exception 'Saisissez entre 1 et 100 adresses.'; end if;
  foreach v_email in array p_emails loop
    v_email := lower(trim(v_email));
    if v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or length(v_email)>254 then
      raise exception 'Vérifiez les adresses mail saisies.';
    end if;
    v_token := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
    insert into santa.invites(edition_id,email,token_hash) values(p_edition,v_email,sha256(convert_to(v_token,'UTF8')))
      on conflict(edition_id,email) do nothing returning id into v_id;
    if v_id is not null then
      perform santa.queue('invite:'||v_id,'invite',v_email,jsonb_build_object(
        'token',v_token,'edition',p_edition,'mode',v_edition.mode,
        'group',(select name from santa.groups where id=v_edition.group_id)));
      v_count := v_count+1;
    end if;
  end loop;
  return v_count;
end
$$;

create function santa.guard_shared_member_removal() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists(select 1 from santa.editions where id=old.edition_id and mode='shared_list') then
    update santa.claims c set state='released' from santa.gifts g
      where g.id=c.gift_id and c.edition_id=old.edition_id
        and (c.giver_id=old.user_id or g.owner_id=old.user_id) and c.state='reserved';
    delete from santa.draws where edition_id=old.edition_id and old.user_id in (giver_id,receiver_id);
  end if;
  return old;
end
$$;
revoke all on function santa.guard_shared_member_removal() from public, anon, authenticated;
create trigger guard_shared_member_removal before delete on santa.members
  for each row execute function santa.guard_shared_member_removal();

create or replace function public.santa_create_edition(p_group uuid,p_name text,p_draw timestamptz,p_exchange timestamptz,p_budget numeric) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_group uuid := p_group; v_edition uuid;
begin
  if auth.uid() is null then raise exception 'Connectez-vous.'; end if;
  if p_draw <= now() or p_exchange <= p_draw then
    raise exception 'Le tirage doit être à venir et précéder l’échange.';
  end if;
  if p_group is null then
    insert into santa.groups(owner_id,name) values(auth.uid(),trim(p_name)) returning id into v_group;
  elsif not exists (select 1 from santa.groups where id=p_group and owner_id=auth.uid()) then
    raise exception 'Groupe inaccessible.';
  else
    perform 1 from santa.groups where id=p_group for update;
    if exists (select 1 from santa.editions where group_id=p_group and
      ((mode='secret_santa' and state<>'drawn') or (mode='shared_list' and exchange_at>now())
       or year>=extract(year from p_exchange at time zone 'Europe/Paris'))) then
      raise exception 'Créez une édition ultérieure après le tirage de l’édition précédente.';
    end if;
  end if;
  insert into santa.editions(group_id,year,draw_at,exchange_at,budget)
    values(v_group,extract(year from p_exchange at time zone 'Europe/Paris'),p_draw,p_exchange,p_budget)
    returning id into v_edition;
  return v_edition;
exception when unique_violation then
  raise exception 'Une édition existe déjà pour ce groupe et cette année.';
end
$$;
