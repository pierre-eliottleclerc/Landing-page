-- Dossiers KYC des investisseurs.
--
-- Le site n'applique aucun contrôle d'accès lui-même : c'est la RLS de Postgres
-- qui décide, exactement comme pour les documents. Une fiche n'est lisible que
-- par la session dont l'adresse correspond, et ne peut être déposée que sous
-- cette même adresse — une adresse saisie dans le formulaire ne permet donc pas
-- d'usurper l'identité d'un autre investisseur.
--
-- À exécuter une fois dans l'éditeur SQL de Supabase.

create table if not exists public.kyc_submissions (
  id            uuid primary key default gen_random_uuid(),
  email         text        not null,
  investor_type text,                        -- « Personne Physique » / « Personne Morale »
  answers       jsonb       not null,        -- { identifiant de question : réponse }
  labels        jsonb       not null,        -- { identifiant de question : « Section — Question » }
  submitted_at  timestamptz not null default now()
);

-- Le site ne lit jamais qu'une fiche à la fois, la plus récente d'une adresse.
create index if not exists kyc_submissions_email_date_idx
  on public.kyc_submissions (email, submitted_at desc);

alter table public.kyc_submissions enable row level security;

-- Lecture : sa propre fiche, rien d'autre.
drop policy if exists "lecture de sa propre fiche" on public.kyc_submissions;
create policy "lecture de sa propre fiche"
  on public.kyc_submissions
  for select
  to authenticated
  using (email = (auth.jwt() ->> 'email'));

-- Dépôt : sous sa propre adresse uniquement. `with check` est évalué par
-- Postgres à l'insertion ; une ligne portant une autre adresse est refusée.
drop policy if exists "depot de sa propre fiche" on public.kyc_submissions;
create policy "depot de sa propre fiche"
  on public.kyc_submissions
  for insert
  to authenticated
  with check (email = (auth.jwt() ->> 'email'));

-- Volontairement : aucune politique UPDATE ni DELETE.
-- Une fiche KYC déposée ne doit pas pouvoir être modifiée ni effacée depuis le
-- site — c'est la trace de ce que l'investisseur a déclaré, et à quelle date.
-- Une mise à jour crée une nouvelle ligne ; le site affiche la plus récente.
-- Les corrections éventuelles se font depuis le tableau de bord Supabase.
