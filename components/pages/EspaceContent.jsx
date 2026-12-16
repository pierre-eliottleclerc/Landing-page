'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { makeT } from '@/lib/i18n.js'
import { pathFor } from '@/lib/routes.js'
import { supabase, supabaseConfigured, DOCUMENTS_BUCKET, SIGNED_URL_TTL } from '@/lib/supabase.js'

// Ce module isole tout ce qui dépend du client Supabase (~65 ko). Il est chargé
// à la demande par Espace.jsx : les autres pages du site ne l'embarquent pas.

// Supabase Storage renvoie dossiers et fichiers mêlés : un dossier porte
// `id === null`. `.emptyFolderPlaceholder` est le fichier témoin que Supabase
// crée pour matérialiser un dossier vide — jamais affiché.
const PLACEHOLDER = '.emptyFolderPlaceholder'
const estFichier = (o) => o && o.id !== null && o.name !== PLACEHOLDER
const estDossier = (o) => o && o.id === null && o.name !== PLACEHOLDER

// Profondeur maximale du parcours. Garde-fou : une arborescence inattendue ne
// doit pas provoquer une récursion sans fin.
const PROFONDEUR_MAX = 5
const PAGE = 100

/**
 * Liste un dossier en paginant. Sans cela, un dossier dépassant la limite
 * d'une requête verrait ses derniers fichiers disparaître sans erreur —
 * exactement le genre de panne silencieuse à éviter sur des documents LP.
 */
async function listerDossier(prefixe) {
  const tout = []
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await supabase.storage
      .from(DOCUMENTS_BUCKET)
      .list(prefixe, { limit: PAGE, offset, sortBy: { column: 'name', order: 'asc' } })
    if (error) throw error
    const lot = data ?? []
    tout.push(...lot)
    if (lot.length < PAGE) return tout
  }
}

/**
 * Parcourt récursivement un préfixe et renvoie une section par dossier
 * contenant des fichiers, racine comprise.
 *
 * Aucun filtrage de droits n'est fait ici : la RLS de Supabase ne renvoie déjà
 * que ce à quoi la session a droit. Le site se contente d'afficher ce qu'il
 * reçoit — il ne peut donc pas élargir les droits, seulement les refléter.
 */
async function parcourir(prefixe, libelleRacine, profondeur = 0) {
  if (profondeur > PROFONDEUR_MAX) return []
  const entrees = await listerDossier(prefixe)

  const sections = []
  const fichiers = entrees.filter(estFichier)
  if (fichiers.length) {
    sections.push({ key: prefixe, label: libelleRacine, prefix: prefixe, files: fichiers })
  }

  for (const dossier of entrees.filter(estDossier)) {
    // Au-delà du premier niveau, le libellé reprend le chemin pour rester lisible.
    const libelle = profondeur === 0 ? dossier.name : `${libelleRacine} / ${dossier.name}`
    sections.push(...await parcourir(`${prefixe}/${dossier.name}`, libelle, profondeur + 1))
  }

  return sections
}

const formatSize = (bytes) => {
  if (!bytes) return ''
  return bytes >= 1024 * 1024
    ? (bytes / (1024 * 1024)).toFixed(1) + ' Mo'
    : Math.max(1, Math.round(bytes / 1024)) + ' Ko'
}

export default function EspaceContent({ lang }) {
  // `useMemo` est indispensable ici, pas cosmétique : `makeT` renvoie une
  // nouvelle fonction à chaque appel. Sans mémoïsation, `load` change
  // d'identité à chaque rendu, l'effet qui l'appelle se redéclenche, l'état
  // change, un nouveau rendu suit — boucle infinie, avec une requête Supabase
  // à chaque tour.
  const t = useMemo(() => makeT(lang), [lang])
  const locale = lang === 'en' ? 'en-GB' : 'fr-FR'

  const [session, setSession] = useState(null)
  const [ready, setReady] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [showPwForm, setShowPwForm] = useState(false)
  const [pwChanged, setPwChanged] = useState(false)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(false)
  const [investor, setInvestor] = useState(null)   // null = aucune fiche investisseur
  // Vrai quand la table `funds` ne renvoie aucune ligne : le compte existe mais
  // ses droits n'ont pas encore été ouverts dans Supabase.
  const [enAttente, setEnAttente] = useState(false)
  const [lienEnvoye, setLienEnvoye] = useState(false)
  // Vrai quand la session en cours a été ouverte par un lien et non par un mot
  // de passe : on propose alors d'en définir un, pour ne plus dépendre de l'email.
  const [sansMotDePasse, setSansMotDePasse] = useState(false)
  const [inviteMasquee, setInviteMasquee] = useState(false)
  const [groups, setGroups] = useState([])         // [{ title, prefix, files }]

  // --- Session ---
  useEffect(() => {
    if (!supabase) { setReady(true); return }
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session ?? null)
      setReady(true)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => sub.subscription.unsubscribe()
  }, [])

  // --- Chargement des documents ---
  // On ne demande jamais « tous les documents » : on liste les dossiers auxquels
  // la session donne droit. Et même si cette page se trompait, c'est le RLS de
  // Postgres qui tranche — elle ne peut pas élargir ses propres droits.
  const load = useCallback(async (userEmail) => {
    setLoading(true)
    setError(null)
    try {
      // Nom de l'investisseur, pour l'en-tête. Lecture au mieux : les droits
      // vivent désormais dans `folder_access`, cette table n'est plus la source
      // de vérité. Son absence ne doit donc plus empêcher l'affichage des
      // documents — c'est la RLS qui décide de ce qui est visible.
      const { data: me } = await supabase
        .from('investors').select('full_name').maybeSingle()
      setInvestor(me ?? null)

      // Fonds auxquels cette session a accès, même partiellement (filtré par la RLS).
      const { data: funds, error: fundsErr } = await supabase
        .from('funds').select('code, name').order('code')
      if (fundsErr) throw fundsErr
      setEnAttente((funds ?? []).length === 0)

      const next = []

      for (const fund of funds ?? []) {
        // Parcours récursif : les documents d'un fonds peuvent être à sa racine
        // comme dans des sous-dossiers (Parts A, Parts B…).
        const sections = await parcourir(`fonds/${fund.code}`, t('Documents communs'))
        if (sections.length) next.push({ key: fund.code, title: fund.name, sections })
      }

      // Documents nominatifs — indépendants des fonds.
      const perso = await parcourir(`investisseurs/${userEmail}`, null)
      if (perso.length) {
        next.push({
          key: 'perso',
          title: t('Vos documents personnels'),
          sections: perso,
        })
      }

      setGroups(next)
    } catch (err) {
      setError(err.message ?? String(err))
    } finally {
      setLoading(false)
    }
  }, [t])

  // On dépend de l'adresse (une chaîne) et non de l'objet session : Supabase en
  // émet un nouveau à chaque rafraîchissement de jeton, ce qui relancerait un
  // chargement complet sans raison.
  const userEmail = session?.user?.email?.toLowerCase() ?? null

  useEffect(() => {
    if (userEmail) load(userEmail)
  }, [userEmail, load])

  // La session a-t-elle été ouverte par un lien plutôt que par un mot de passe ?
  // Supabase expose la méthode d'authentification employée. En cas de doute ou
  // d'échec, on n'affiche rien : une invitation affichée à tort serait du bruit
  // pour les investisseurs qui ont déjà un mot de passe.
  useEffect(() => {
    if (!supabase || !userEmail) { setSansMotDePasse(false); return }
    let actif = true
    supabase.auth.getAuthenticatorAssuranceLevel()
      .then((r) => {
        const methodes = r?.data?.currentAuthenticationMethods ?? []
        const parLien = methodes.length > 0 && methodes.every((m) => m?.method && m.method !== 'password')
        if (actif) setSansMotDePasse(parLien)
      })
      .catch(() => { if (actif) setSansMotDePasse(false) })
    return () => { actif = false }
  }, [userEmail])

  // --- Actions ---
  // Connexion par email + mot de passe. Aucun email n'est envoyé, ni à la
  // connexion ni ailleurs : le projet n'a pas de SMTP configuré, et c'est
  // volontaire. Les comptes sont créés par Florestan IM depuis le tableau de
  // bord Supabase, avec « Auto Confirm User » activé.
  const signIn = async (e) => {
    e.preventDefault()
    setError(null)
    setLoading(true)
    const { error: e2 } = await supabase.auth.signInWithPassword({
      email: email.trim().toLowerCase(),
      password,
    })
    setLoading(false)
    if (e2) {
      // Message volontairement identique pour un email inconnu et un mot de
      // passe faux : on n'indique pas à un tiers si une adresse est enregistrée.
      setError(t('Adresse email ou mot de passe incorrect.'))
    } else {
      setPassword('')
    }
  }

  /**
   * Envoie un lien de connexion à l'adresse saisie.
   *
   * `shouldCreateUser: true` volontairement : une adresse inconnue obtient un
   * compte plutôt qu'une erreur. Cela évite une impasse, et surtout cela évite
   * de révéler à un tiers si une adresse est enregistrée — la réponse est la
   * même dans les deux cas.
   */
  const envoyerLien = async () => {
    const adresse = email.trim().toLowerCase()
    if (!adresse) {
      setError(t('Merci de saisir votre adresse email.'))
      return
    }
    setError(null)
    setLoading(true)
    const { error: e2 } = await supabase.auth.signInWithOtp({
      email: adresse,
      options: {
        shouldCreateUser: true,
        emailRedirectTo: `${window.location.origin}${pathFor('espace', lang)}`,
      },
    })
    setLoading(false)
    if (e2) {
      const brut = (e2.message || '').toLowerCase()
      if (e2.status === 429 || brut.includes('rate limit') || brut.includes('too many')) {
        setError(t('Trop de tentatives. Patientez quelques minutes avant de réessayer.'))
      } else {
        setError(e2.message)
      }
    } else {
      setLienEnvoye(true)
    }
  }

  // Changement de mot de passe en session. Permet à l'investisseur de remplacer
  // le mot de passe initial transmis par Florestan IM, sans passer par un email.
  const changePassword = async (e) => {
    e.preventDefault()
    setError(null)
    if (newPassword.length < 10) {
      setError(t('Le mot de passe doit comporter au moins 10 caractères.'))
      return
    }
    setLoading(true)
    const { error: e2 } = await supabase.auth.updateUser({ password: newPassword })
    setLoading(false)
    if (e2) setError(e2.message)
    else {
      setNewPassword('')
      setPwChanged(true)
      setShowPwForm(false)
    }
  }

  const open = async (prefix, name) => {
    setError(null)
    const { data, error: e } = await supabase.storage
      .from(DOCUMENTS_BUCKET)
      .createSignedUrl(`${prefix}/${name}`, SIGNED_URL_TTL)
    if (e) { setError(t("Ce document n'est pas accessible avec votre compte.")); return }
    window.open(data.signedUrl, '_blank', 'noopener,noreferrer')
  }

  const signOut = async () => {
    await supabase.auth.signOut()
    setGroups([])
    setInvestor(null)
    setPassword('')
    setNewPassword('')
    setShowPwForm(false)
    setPwChanged(false)
    setLienEnvoye(false)
    setInviteMasquee(false)
    setSansMotDePasse(false)
    setEnAttente(false)
  }

  // --- Rendu ---
  let body

  if (!supabaseConfigured) {
    body = (
      <div className="lp-panel">
        <h3>{t('Espace non configuré')}</h3>
        <p className="note">
          {t("Les variables d'environnement Supabase ne sont pas définies sur cet environnement.")}
        </p>
      </div>
    )
  } else if (!ready) {
    body = <div className="lp-panel"><p className="note">{t('Chargement…')}</p></div>
  } else if (!session) {
    body = (
      <div className="lp-panel">
        <h3>{t('Connexion')}</h3>
        <form className="form" onSubmit={signIn} noValidate>
          <div className="field">
            <label htmlFor="lp-email">{t('Votre adresse email')}</label>
            <input
              id="lp-email" type="email" autoComplete="email" required
              value={email} onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="lp-pw">{t('Mot de passe')}</label>
            <input
              id="lp-pw" type="password" autoComplete="current-password" required
              value={password} onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <div>
            <button className="btn dark" type="submit" disabled={loading}>
              {loading ? t('Connexion…') : t('Se connecter')}
            </button>
          </div>
        </form>

        {/* Un investisseur inscrit par lien magique n'a jamais défini de mot de
            passe : sans ce second chemin, il serait enfermé dehors dès qu'il
            change d'appareil. Couvre aussi le mot de passe oublié. */}
        {lienEnvoye ? (
          <p className="note" style={{ marginTop: 22 }} role="status">
            {t('Un lien de connexion vous a été envoyé. Ouvrez-le depuis cet appareil.')}
          </p>
        ) : (
          <div className="lp-sep">
            <span>{t('Pas de mot de passe ?')}</span>
            <button type="button" className="lp-link" onClick={envoyerLien} disabled={loading}>
              {t('Recevoir un lien de connexion')}
            </button>
          </div>
        )}

        {/* L'investisseur crée désormais son compte lui-même : plus de demande
            par email à traiter à la main. Florestan IM valide ensuite ses droits
            dans Supabase. */}
        <div className="lp-sep">
          <span>{t("Pas encore d'accès ?")}</span>
          <Link className="lp-link" href={pathFor('inscription', lang)}>
            {t('Créer mon accès')}
          </Link>
        </div>
      </div>
    )
  } else {
    // Plus de verrou sur la fiche `investors` : les droits vivent dans
    // `folder_access`, et une fiche absente ne doit pas masquer des documents
    // auxquels la RLS donne pourtant accès.
    body = (
      <>
        <div className="lp-head">
          <div>
            <p className="eyebrow">{t('Connecté')}</p>
            <h3>{investor?.full_name || userEmail}</h3>
          </div>
          <div className="lp-actions">
            <button className="btn-ghost dark" type="button" onClick={() => setShowPwForm((v) => !v)}>
              {t('Changer mon mot de passe')}
            </button>
            <button className="btn dark" type="button" onClick={signOut}>
              {t('Se déconnecter')}
            </button>
          </div>
        </div>

        {pwChanged && (
          <p className="lp-ok" role="status">{t('Votre mot de passe a été modifié.')}</p>
        )}

        {/* Session ouverte par un lien : l'investisseur n'a pas de mot de passe
            et dépendra d'un email à chaque appareil. On le lui signale une fois,
            sans l'imposer. */}
        {sansMotDePasse && !pwChanged && !inviteMasquee && !showPwForm && (
          <div className="lp-invite">
            <p>{t('Définissez un mot de passe pour vous reconnecter directement, sans attendre un email.')}</p>
            <div className="lp-actions">
              <button className="btn dark" type="button" onClick={() => setShowPwForm(true)}>
                {t('Définir un mot de passe')}
              </button>
              <button className="lp-link" type="button" onClick={() => setInviteMasquee(true)}>
                {t('Plus tard')}
              </button>
            </div>
          </div>
        )}

        {showPwForm && (
          <div className="lp-panel" style={{ marginBottom: 34 }}>
            <h3>{t('Changer mon mot de passe')}</h3>
            <form className="form" onSubmit={changePassword} noValidate>
              <div className="field">
                <label htmlFor="lp-newpw">{t('Nouveau mot de passe')}</label>
                <input
                  id="lp-newpw" type="password" autoComplete="new-password" required minLength={10}
                  value={newPassword} onChange={(e) => setNewPassword(e.target.value)}
                />
              </div>
              <div>
                <button className="btn dark" type="submit" disabled={loading}>
                  {t('Enregistrer')}
                </button>
                <p className="note" style={{ marginTop: 14 }}>
                  {t('Au moins 10 caractères. Nous vous recommandons de remplacer le mot de passe initial qui vous a été transmis.')}
                </p>
              </div>
            </form>
          </div>
        )}

        {loading && <p className="note">{t('Chargement…')}</p>}

        {/* Deux situations distinctes, deux messages. Un compte fraîchement créé
            attend une validation ; un compte déjà ouvert mais sans fichier
            accessible relève d'autre chose. Dans les deux cas, jamais de page
            vide ni d'erreur. */}
        {!loading && groups.length === 0 && (
          <div className="lp-panel">
            <h3>{enAttente ? t('Compte en cours de validation') : t('Aucun document disponible')}</h3>
            <p className="note">
              {enAttente
                ? t("Votre compte est créé. Votre demande d'accès est en cours de validation par l'équipe Florestan. Vous recevrez un email dès que vos documents seront disponibles.")
                : t('Aucun document ne vous est attribué pour le moment. Écrivez-nous à contact@florestan-im.com.')}
            </p>
          </div>
        )}

        {groups.map((g) => (
          <div className="lp-group" key={g.key}>
            <h4>{g.title}</h4>
            {g.sections.map((s) => (
              <div className="lp-sub" key={s.key}>
                {/* Pas de sous-titre lorsqu'il n'y a qu'une section sans libellé
                    (documents personnels) : un intertitre seul serait du bruit. */}
                {s.label && <h5>{s.label}</h5>}
                <ul className="lp-list">
                  {s.files.map((f) => (
                    <li key={f.name}>
                      <button type="button" onClick={() => open(s.prefix, f.name)}>
                        <span className="n">{f.name}</span>
                        <span className="m">
                          {[
                            formatSize(f.metadata?.size),
                            f.updated_at ? new Date(f.updated_at).toLocaleDateString(locale) : null,
                          ].filter(Boolean).join(' · ')}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        ))}
      </>
    )
  }

  return (
    <>
      {error && <p className="lp-error" role="alert">{error}</p>}
      {body}
    </>
  )
}
