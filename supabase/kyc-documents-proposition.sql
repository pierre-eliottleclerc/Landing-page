-- PROPOSITION — pièces justificatives du dossier KYC. À relire avant création.
--
-- Contrainte posée : préfixe kyc/<email>/ et non investisseurs/<email>/, qui
-- sert aux documents que Florestan met à disposition. Donner à l'investisseur
-- le droit d'y écrire lui permettrait d'écraser ce que Florestan y a déposé.
--
-- Difficulté principale : les pièces sont déposées PENDANT la saisie, donc avant
-- que la fiche n'existe. Elles sont donc d'abord rattachées à l'investisseur
-- seul (submission_id à null, comme le brouillon), puis estampillées par
-- submit_kyc() au moment du dépôt. Aucun déplacement de fichier n'est nécessaire.

-- ---------------------------------------------------------------------------
-- 1. Un bucket distinct plutôt que le bucket « documents »
-- ---------------------------------------------------------------------------
-- Recommandation : créer un bucket « kyc » séparé, privé, plutôt que d'ouvrir un
-- préfixe inscriptible dans « documents ».
--
--   * les limites de taille et de types MIME se règlent par bucket : on peut
--     n'y autoriser que PDF et images, ce qui est impossible à exprimer dans une
--     politique ;
--   * aucune erreur de politique sur « documents » ne peut alors exposer ou
--     laisser écraser les documents de fonds ;
--   * la purge et la conservation réglementaire se pilotent séparément.
--
-- Si tu préfères rester dans « documents », tout ce qui suit fonctionne en
-- remplaçant 'kyc' par 'documents' et en préfixant les chemins par 'kyc/'.

-- ---------------------------------------------------------------------------
-- 2. Table
-- ---------------------------------------------------------------------------
create table if not exists public.kyc_documents (
  id            uuid primary key default gen_random_uuid(),
  -- Null tant que le dossier n'est pas déposé : la pièce appartient alors au
  -- brouillon. submit_kyc() renseigne ce champ pour toutes les lignes de
  -- l'investisseur encore à null, dans la même transaction.
  submission_id uuid references public.kyc_submissions(id) on delete cascade,
  email         text        not null default lower(auth.jwt() ->> 'email'),
  -- Chemin complet dans le bucket : kyc/<email>/<uuid>-<nom de fichier>.
  -- Unique, pour qu'une même pièce ne puisse pas être déclarée deux fois.
  chemin        text        not null unique,
  nom           text        not null,
  type_piece    text        not null,
  taille        bigint,
  deposee_le    timestamptz not null default now(),

  constraint kyc_documents_email_minuscules check (email = lower(email)),
  constraint kyc_documents_type check (type_piece in (
    'identite',        -- pièce d'identité
    'justif_domicile',
    'kbis',
    'statuts',
    'beneficiaires',   -- registre des bénéficiaires effectifs
    'rib',
    'autre'
  ))
);

create index if not exists kyc_documents_email_idx
  on public.kyc_documents (email, deposee_le desc);
create index if not exists kyc_documents_submission_idx
  on public.kyc_documents (submission_id);

alter table public.kyc_documents enable row level security;

-- ---------------------------------------------------------------------------
-- 3. Politiques de table
-- ---------------------------------------------------------------------------

-- L'investisseur voit ses propres pièces, déposées ou non.
drop policy if exists "lecture de ses propres pieces" on public.kyc_documents;
create policy "lecture de ses propres pieces"
  on public.kyc_documents for select to authenticated
  using (email = lower(auth.jwt() ->> 'email'));

-- Il ne peut déclarer une pièce que sous sa propre adresse, et jamais la
-- rattacher lui-même à une fiche : c'est submit_kyc() qui le fait.
drop policy if exists "depot de ses propres pieces" on public.kyc_documents;
create policy "depot de ses propres pieces"
  on public.kyc_documents for insert to authenticated
  with check (
    email = lower(auth.jwt() ->> 'email')
    and submission_id is null
    and chemin like 'kyc/' || lower(auth.jwt() ->> 'email') || '/%'
  );

-- Il peut retirer une pièce tant que le dossier n'est pas déposé. Après, elle
-- fait partie d'une déclaration datée et n'est plus la sienne à effacer.
drop policy if exists "retrait avant depot" on public.kyc_documents;
create policy "retrait avant depot"
  on public.kyc_documents for delete to authenticated
  using (email = lower(auth.jwt() ->> 'email') and submission_id is null);

-- Aucune politique UPDATE : une pièce se retire et se redépose.

-- L'administrateur lit tout, comme pour les fiches.
drop policy if exists "lecture administrateur" on public.kyc_documents;
create policy "lecture administrateur"
  on public.kyc_documents for select to authenticated
  using (public.is_admin());

-- ---------------------------------------------------------------------------
-- 4. Politiques Storage, bucket « kyc »
-- ---------------------------------------------------------------------------
-- Le chemin est kyc/<email>/… ; (storage.foldername(name))[2] est donc l'adresse.
-- Si tu crées un bucket dédié « kyc », le préfixe interne devient <email>/… et
-- il faut lire [1] au lieu de [2]. Les exemples ci-dessous supposent le bucket
-- dédié.

drop policy if exists "kyc lecture de ses pieces" on storage.objects;
create policy "kyc lecture de ses pieces"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'kyc'
    and (storage.foldername(name))[1] = lower(auth.jwt() ->> 'email')
  );

drop policy if exists "kyc depot de ses pieces" on storage.objects;
create policy "kyc depot de ses pieces"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'kyc'
    and (storage.foldername(name))[1] = lower(auth.jwt() ->> 'email')
  );

-- Suppression autorisée seulement tant que la pièce n'est rattachée à aucune
-- fiche. Sans cette jointure, un investisseur pourrait effacer après coup une
-- pièce sur laquelle une décision a été prise.
drop policy if exists "kyc retrait avant depot" on storage.objects;
create policy "kyc retrait avant depot"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'kyc'
    and (storage.foldername(name))[1] = lower(auth.jwt() ->> 'email')
    and exists (
      select 1 from public.kyc_documents d
      where d.chemin = storage.objects.name and d.submission_id is null
    )
  );

drop policy if exists "kyc lecture administrateur" on storage.objects;
create policy "kyc lecture administrateur"
  on storage.objects for select to authenticated
  using (bucket_id = 'kyc' and public.is_admin());

-- ---------------------------------------------------------------------------
-- 5. Points à trancher de ton côté
-- ---------------------------------------------------------------------------
-- a) submit_kyc() doit estampiller les pièces du brouillon :
--      update public.kyc_documents
--         set submission_id = <id de la fiche créée>
--       where email = lower(auth.jwt() ->> 'email') and submission_id is null;
--    Dans la même transaction que l'insertion de la fiche.
--
-- b) Faut-il exiger certaines pièces selon le type d'investisseur — identité
--    pour une personne physique, Kbis et statuts pour une personne morale —
--    et refuser le dépôt sans elles ? Côté site je peux le signaler, mais la
--    règle doit vivre dans submit_kyc() pour avoir une valeur.
--
-- c) Un fichier téléversé dont la ligne kyc_documents n'est jamais créée reste
--    orphelin dans le bucket. Une purge périodique des objets sans ligne
--    correspondante serait utile, au même titre que celle des brouillons
--    abandonnés.
--
-- d) Le formulaire ne comporte aujourd'hui aucun champ de téléversement. Les
--    ajouter est un chantier à part, côté formulaire, une fois ce schéma figé.
