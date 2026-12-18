-- ATTENTION — CE FICHIER NE FAIT PLUS FOI.
--
-- Le schéma KYC a été créé directement dans le projet Supabase « WebSite »
-- (branche main), avec des renforcements qui ne figurent pas ci-dessous :
--
--   * kyc_submissions.email  : valeur par défaut lower(auth.jwt()->>'email')
--                              et contrainte imposant les minuscules ;
--   * answers                : contrainte imposant un objet JSON ;
--   * submitted_at           : imposé à now() par un trigger, de sorte qu'une
--                              valeur envoyée par le navigateur soit écrasée —
--                              une déclaration ne peut pas être antidatée ;
--   * les politiques comparent à lower(auth.jwt()->>'email') ;
--   * kyc_drafts             : brouillons, une ligne par investisseur, avec
--                              SELECT / INSERT / UPDATE / DELETE restreints à
--                              l'adresse de la session, et updated_at posé par
--                              un trigger ;
--   * submit_kyc(p_investor_type, p_answers, p_labels) : fonction SECURITY
--                              INVOKER qui dépose la fiche et supprime le
--                              brouillon dans une même transaction, et renvoie
--                              l'identifiant de la fiche. Exécutable par le seul
--                              rôle authenticated.
--
-- Le dump réel reste à récupérer depuis Supabase et à placer ici. Tant que ce
-- n'est pas fait, se fier à la base, pas à ce fichier.
--
-- Ce qui suit est la première version, conservée pour mémoire et volontairement
-- neutralisée afin que personne ne l'exécute par inadvertance.

/*
create table if not exists public.kyc_submissions (
  id            uuid primary key default gen_random_uuid(),
  email         text        not null,
  investor_type text,
  answers       jsonb       not null,
  labels        jsonb       not null,
  submitted_at  timestamptz not null default now()
);

create index if not exists kyc_submissions_email_date_idx
  on public.kyc_submissions (email, submitted_at desc);

alter table public.kyc_submissions enable row level security;

create policy "lecture de sa propre fiche"
  on public.kyc_submissions for select to authenticated
  using (email = (auth.jwt() ->> 'email'));

create policy "depot de sa propre fiche"
  on public.kyc_submissions for insert to authenticated
  with check (email = (auth.jwt() ->> 'email'));
*/
