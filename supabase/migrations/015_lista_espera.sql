-- ============================================================================
-- 015 — Warteliste für das Buch ("lista_espera")
--
-- Wer sich auf der Website einträgt, wird benachrichtigt, sobald das Buch
-- "Luna y el secreto de la colmena" erscheint. Erhoben werden genau zwei
-- Angaben: Name und E-Mail-Adresse.
--
-- Gleiches Sicherheitsmodell wie 005_solicitudes.sql:
--   anon           darf NUR einfügen. Kein SELECT, UPDATE, DELETE.
--   authenticated  darf alles, aber jede Policy fragt is_admin().
--
-- RECHTLICH (Ley 18.331, Uruguay):
--   Art. 8  Zweckbindung -- die Adresse dient allein der einen Nachricht
--           "das Buch ist da". Das ist ein ANDERER Zweck als bei den
--           Schulanfragen, darum eine eigene Tabelle und eine eigene
--           Einwilligung (consentimiento_texto).
--   Art. 9  Einwilligung nachweisbar: Zeitpunkt (Serverzeit) und Wortlaut.
--   Art. 15 Löschung ist hart (borrar_lista_espera), kein Soft-Delete.
--   Art. 29 Die Datenbank ist bei der URCDP anzumelden -- offener Punkt,
--           siehe Kopf von 005_solicitudes.sql; die Warteliste erweitert
--           diese Anmeldung.
--
-- Läuft nach 014. Setzt public.is_admin() aus 002 voraus.
-- ============================================================================

create table if not exists public.lista_espera (
  id         uuid primary key default gen_random_uuid(),
  creado_en  timestamptz not null default now(),

  nombre     text not null check (length(btrim(nombre)) between 2 and 120),
  mail       text not null check (length(btrim(mail)) between 5 and 254
                                  and mail like '%_@_%.__%'),

  -- Sprache der Seite, auf der man sich eingetragen hat: damit die
  -- Benachrichtigung später in der richtigen Sprache rausgeht.
  idioma     text not null default 'es' check (idioma in ('es', 'en')),

  -- Woher der Eintrag kommt. Reine Auswertung: welcher Weg funktioniert?
  origen     text not null default 'banner' check (origen in ('banner', 'popup')),

  -- Nachweis der Einwilligung, wie in 005.
  consentimiento       boolean not null check (consentimiento = true),
  consentimiento_en    timestamptz not null default now(),
  consentimiento_texto text not null
                       check (length(btrim(consentimiento_texto)) between 20 and 1000),

  -- 'pendiente' = noch nicht benachrichtigt, 'avisado' = Nachricht ist raus.
  estado     text not null default 'pendiente'
             check (estado in ('pendiente', 'avisado'))
);

comment on table public.lista_espera is
  'Warteliste für das Buch. Personenbezogene Daten nach Ley 18.331, '
  'zweckgebunden an die eine Benachrichtigung zum Erscheinen. Anonyme dürfen '
  'ausschliesslich INSERT. Löschen hart über public.borrar_lista_espera().';

-- Eine Adresse nur einmal, unabhängig von Gross-/Kleinschreibung. Der Client
-- behandelt den Verstoss als Erfolg -- so verrät das Formular nicht, wer
-- schon auf der Liste steht.
create unique index if not exists lista_espera_mail_uniq
  on public.lista_espera (lower(btrim(mail)));

create index if not exists lista_espera_estado_creado_idx
  on public.lista_espera (estado, creado_en desc);


-- Serverseitige Wahrheit: Zeitstempel und Status setzt der Server, und die
-- Adresse wird normalisiert abgelegt.
create or replace function public.lista_espera_sellar()
returns trigger
language plpgsql
as $$
begin
  new.creado_en         := now();
  new.consentimiento_en := now();
  new.estado            := 'pendiente';
  new.nombre            := btrim(new.nombre);
  new.mail              := lower(btrim(new.mail));
  return new;
end;
$$;

drop trigger if exists lista_espera_sellar on public.lista_espera;
create trigger lista_espera_sellar
  before insert on public.lista_espera
  for each row
  execute function public.lista_espera_sellar();


alter table public.lista_espera enable row level security;

revoke all on public.lista_espera from anon, authenticated;
grant insert on public.lista_espera to anon;
grant select, insert, update, delete on public.lista_espera to authenticated;

drop policy if exists lista_espera_anon_insert on public.lista_espera;
create policy lista_espera_anon_insert
  on public.lista_espera for insert
  to anon
  with check (consentimiento = true);

drop policy if exists lista_espera_admin_all on public.lista_espera;
create policy lista_espera_admin_all
  on public.lista_espera for all
  to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));


-- Echtes Löschen (habeas data, Art. 15).
create or replace function public.borrar_lista_espera(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Nicht berechtigt.' using errcode = '42501';
  end if;

  delete from public.lista_espera where id = p_id;

  if not found then
    raise exception 'Eintrag % existiert nicht.', p_id using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.borrar_lista_espera(uuid) from public, anon;
grant execute on function public.borrar_lista_espera(uuid) to authenticated;


-- Selbstprüfung nach dem Ausführen. Erwartet: 0, 0, true.
-- select
--   (select count(*) from information_schema.role_table_grants
--     where table_schema = 'public' and table_name = 'lista_espera'
--       and grantee = 'anon' and privilege_type <> 'INSERT')  as anon_rechte_ausser_insert,
--   (select count(*) from pg_policies
--     where schemaname = 'public' and tablename = 'lista_espera'
--       and 'anon' = any(roles) and cmd <> 'INSERT')          as anon_policys_ausser_insert,
--   (select relrowsecurity from pg_class
--     where oid = 'public.lista_espera'::regclass)            as rls_an;
