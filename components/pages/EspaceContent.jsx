'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { makeT } from '@/lib/i18n.js'
import { pathFor } from '@/lib/routes.js'
import { supabase, supabaseConfigured, DOCUMENTS_BUCKET, SIGNED_URL_TTL, MIN_MOT_DE_PASSE } from '@/lib/supabase.js'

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
  const [groups, setGroups] = useState([])         // [{ title, racine, sections }]
  // Archive en cours de constitution : { key, fait, total }, ou null.
  const [zip, setZip] = useState(null)
  // Fiche KYC la plus récente de l'investisseur, ou null s'il n'en a pas.
  const [kyc, setKyc] = useState(null)
  // Vrai quand l'investisseur veut redéposer une fiche alors qu'il en a déjà une.
  const [kycEdition, setKycEdition] = useState(false)
  // Rôle administrateur. Deux sources, car elles peuvent diverger : le jeton
  // porte app_metadata, mais c'est la fonction is_admin() qui fait autorité
  // côté base — et rien ne garantit qu'elle lise la même chose.
  const [estAdmin, setEstAdmin] = useState(false)
  // Formulaire « mot de passe oublié » : déplié, puis confirmation envoyée.
  const [oubliOuvert, setOubliOuvert] = useState(false)
  const [lienReinitEnvoye, setLienReinitEnvoye] = useState(false)
  // Navigation interne à l'espace : 'accueil' | 'investisseur' | 'fonds'.
  // Pas de route dédiée — l'espace n'est pas indexé et l'état n'a pas vocation
  // à être partagé par URL.
  const [vue, setVue] = useState('accueil')

  // --- Session ---
  useEffect(() => {
    if (!supabase) { setReady(true); return }
    // Rafraîchissement d'abord : un rôle accordé après la connexion ne figure
    // pas dans le jeton en cours, et l'administrateur ne se verrait pas comme
    // tel tant qu'il ne se serait pas reconnecté.
    supabase.auth.refreshSession()
      .catch(() => null)
      .then(() => supabase.auth.getSession())
      .then(({ data }) => {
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
        const racine = `fonds/${fund.code}`
        const sections = await parcourir(racine, t('Documents communs'))
        // `racine` sert au téléchargement groupé : elle permet de reconstituer
        // l'arborescence des sous-dossiers à l'intérieur de l'archive.
        if (sections.length) next.push({ key: fund.code, title: fund.name, racine, sections })
      }

      // Documents nominatifs — indépendants des fonds.
      const racinePerso = `investisseurs/${userEmail}`
      const perso = await parcourir(racinePerso, null)
      if (perso.length) {
        next.push({
          key: 'perso',
          title: t('Vos documents personnels'),
          racine: racinePerso,
          sections: perso,
        })
      }

      setGroups(next)

      // Fiche KYC : lecture séparée et tolérante. Tant que la table n'existe
      // pas côté Supabase, l'espace doit continuer de montrer les documents.
      const { data: fiche, error: kycErr } = await supabase
        .from('kyc_submissions')
        .select('submitted_at, investor_type, answers, labels')
        .order('submitted_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      setKyc(kycErr ? null : (fiche ?? null))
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

  // Le rôle est demandé à la base plutôt que déduit du seul jeton : is_admin()
  // est ce qui décide réellement de ce que la RLS renverra. On retient l'une ou
  // l'autre source, pour qu'une divergence n'enferme pas l'administrateur
  // dehors. L'échec de l'appel n'est pas une erreur à montrer : un investisseur
  // ordinaire n'a pas à savoir que cette fonction existe.
  useEffect(() => {
    if (!supabase || !userEmail) { setEstAdmin(false); return }
    let actif = true
    ;(async () => {
      const parJeton = session?.user?.app_metadata?.role === 'admin'
      let parBase = false
      try {
        const { data, error } = await supabase.rpc('is_admin')
        if (!error) parBase = data === true
      } catch { /* fonction absente ou refusée */ }
      if (actif) setEstAdmin(parJeton || parBase)
    })()
    return () => { actif = false }
  }, [userEmail, session])

  // --- Cadre du formulaire KYC ---
  // Le formulaire est long et change de hauteur à chaque section. Plutôt que de
  // l'enfermer dans un cadre défilant — une zone qui défile dans une page qui
  // défile —, le cadre épouse la hauteur de son contenu : la page n'a qu'un seul
  // défilement, et le formulaire se lit comme s'il en faisait partie.
  const cadreKyc = useRef(null)
  const observateurKyc = useRef(null)

  const ajusterCadre = useCallback(() => {
    const cadre = cadreKyc.current
    const doc = cadre?.contentDocument
    if (!doc?.documentElement) return
    cadre.style.height = `${doc.documentElement.scrollHeight + 2}px`
  }, [])

  const brancherCadre = useCallback(() => {
    ajusterCadre()
    const doc = cadreKyc.current?.contentDocument
    if (!doc?.documentElement || typeof ResizeObserver === 'undefined') return
    observateurKyc.current?.disconnect()
    const obs = new ResizeObserver(ajusterCadre)
    obs.observe(doc.documentElement)
    observateurKyc.current = obs
  }, [ajusterCadre])

  useEffect(() => () => observateurKyc.current?.disconnect(), [])

  // --- Brouillon KYC ---
  // Les enregistrements sont mis à la queue leu leu. Deux requêtes parallèles
  // pourraient arriver dans le désordre, et un état plus ancien écraserait alors
  // des réponses plus récentes.
  const chaineBrouillon = useRef(Promise.resolve())

  const enregistrerBrouillon = useCallback((donnees) => {
    chaineBrouillon.current = chaineBrouillon.current
      .catch(() => {})
      .then(async () => {
        if (!supabase) return
        // Ni `email` ni `updated_at` : la base les pose elle-même, à partir de
        // la session pour l'un et de son horloge pour l'autre.
        await supabase.from('kyc_drafts').upsert(
          {
            answers: donnees.answers ?? {},
            history: Array.isArray(donnees.history) ? donnees.history : [],
            current_key: donnees.current_key ?? null,
          },
          { onConflict: 'email' }
        )
      })
  }, [])

  // Réception des réponses du formulaire KYC, affiché dans un cadre de même
  // origine. C'est l'espace — et non le formulaire — qui écrit dans Supabase :
  // la ligne porte l'adresse de la session, jamais une adresse saisie.
  useEffect(() => {
    const onMessage = async (e) => {
      if (e.origin !== window.location.origin) return
      if (!e.data) return

      // Changement de section : réajuster la hauteur, puis ramener le haut du
      // formulaire sous l'en-tête fixe, dont la hauteur varie selon le défilement.
      if (e.data.type === 'kyc-step') {
        ajusterCadre()
        const cadre = cadreKyc.current
        if (cadre) {
          const entete = document.querySelector('header')
          const marge = (entete?.offsetHeight ?? 70) + 16
          const y = cadre.getBoundingClientRect().top + window.scrollY - marge
          window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' })
        }
        return
      }

      const repondre = (msg) => e.source?.postMessage(msg, window.location.origin)

      // Le formulaire vient de s'ouvrir et réclame son brouillon.
      if (e.data.type === 'kyc-ready') {
        let brouillon = null
        if (supabase && userEmail) {
          const { data } = await supabase
            .from('kyc_drafts')
            .select('answers, history, current_key')
            .maybeSingle()
          brouillon = data ?? null
        }
        repondre({ type: 'kyc-restore', draft: brouillon })
        return
      }

      // Avancement de la saisie, à conserver.
      if (e.data.type === 'kyc-draft') {
        if (userEmail) enregistrerBrouillon(e.data)
        return
      }

      if (e.data.type !== 'kyc-submit') return

      if (!supabase || !userEmail) {
        repondre({ type: 'kyc-result', ok: false, error: t('Votre session a expiré. Reconnectez-vous puis réessayez.') })
        return
      }

      // Dépôt par fonction : insertion de la fiche et suppression du brouillon
      // dans une seule transaction. Le navigateur n'envoie que les réponses et
      // un numéro de version — les libellés, le type d'investisseur, l'adresse
      // et l'horodatage sont produits par la base à partir de kyc_forms, pour
      // qu'aucun d'eux ne puisse être forgé depuis la page.
      const { error: e2 } = await supabase.rpc('submit_kyc', {
        p_form_version: e.data.form_version,
        p_answers: e.data.answers ?? {},
      })

      if (e2) {
        // Les refus de validation de la base commencent par « kyc: » et portent
        // le qid fautif ; le formulaire s'en sert pour y ramener l'investisseur.
        // Les autres erreurs restent techniques et ne lui apprendraient rien.
        const brut = e2.message || ''
        repondre({
          type: 'kyc-result',
          ok: false,
          error: brut.startsWith('kyc:')
            ? brut
            : t("Votre dossier n'a pas pu être enregistré. Réessayez, et contactez-nous si le problème persiste."),
        })
        return
      }

      repondre({ type: 'kyc-result', ok: true })
      setKycEdition(false)
      load(userEmail)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [userEmail, load, t, ajusterCadre, enregistrerBrouillon])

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
      const brut = (e2.message || '').toLowerCase()
      if (brut.includes('not confirmed') || brut.includes('email not confirmed')) {
        // Cas distinct : le compte existe et le mot de passe est bon, mais
        // Supabase exige encore une confirmation par email. Sans ce message,
        // l'investisseur et nous-mêmes cherchons un problème de mot de passe
        // qui n'existe pas.
        setError(t("Votre compte n'est pas encore confirmé. Contactez l'équipe Florestan pour l'activer."))
      } else {
        // Message volontairement identique pour un email inconnu et un mot de
        // passe faux : on n'indique pas à un tiers si une adresse est enregistrée.
        setError(t('Adresse email ou mot de passe incorrect.'))
      }
    } else {
      setPassword('')
    }
  }

  // Changement de mot de passe en session. Permet à l'investisseur de remplacer
  // le mot de passe initial transmis par Florestan IM, sans passer par un email.
  const changePassword = async (e) => {
    e.preventDefault()
    setError(null)
    if (newPassword.length < MIN_MOT_DE_PASSE) {
      setError(t('Le mot de passe doit comporter au moins 12 caractères.'))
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

  /**
   * Téléchargement groupé d'un fonds, sous forme d'archive ZIP.
   *
   * Tout se passe dans le navigateur : chaque fichier est signé puis récupéré
   * avec la session de l'investisseur, exactement comme un téléchargement
   * unitaire. Aucune clé privilégiée n'intervient, et la RLS reste seule juge —
   * un fichier auquel la session n'a pas droit n'est tout simplement pas signé.
   *
   * JSZip n'est chargé qu'au clic : les visiteurs qui n'utilisent pas ce bouton
   * ne téléchargent jamais la bibliothèque.
   */
  const telechargerTout = async (g) => {
    setError(null)

    const fichiers = g.sections.flatMap((s) =>
      s.files.map((f) => ({
        chemin: `${s.prefix}/${f.name}`,
        // Chemin dans l'archive, relatif à la racine du fonds : les sous-dossiers
        // (Parts A, Parts B…) sont ainsi conservés.
        dansZip: s.prefix === g.racine
          ? f.name
          : `${s.prefix.slice(g.racine.length + 1)}/${f.name}`,
      }))
    )
    if (!fichiers.length) return

    // Garde-fou : l'archive est construite en mémoire. Au-delà de cette taille,
    // l'onglet risque de saturer — mieux vaut le dire que de le faire planter.
    const octets = g.sections.reduce(
      (n, s) => n + s.files.reduce((m, f) => m + (f.metadata?.size ?? 0), 0), 0
    )
    if (octets > 1.5e9) {
      setError(t('Ce dossier est trop volumineux pour être téléchargé en une archive. Ouvrez les documents un par un.'))
      return
    }

    setZip({ key: g.key, fait: 0, total: fichiers.length })

    try {
      const { default: JSZip } = await import('jszip')
      const archive = new JSZip()
      let echecs = 0
      const LOT = 8

      for (let i = 0; i < fichiers.length; i += LOT) {
        const lot = fichiers.slice(i, i + LOT)
        // Signatures demandées juste avant l'usage : leur durée de vie est
        // courte, les signer toutes d'avance les ferait expirer en route.
        const { data, error: e } = await supabase.storage
          .from(DOCUMENTS_BUCKET)
          .createSignedUrls(lot.map((f) => f.chemin), SIGNED_URL_TTL)
        if (e) throw e

        await Promise.all((data ?? []).map(async (sig, j) => {
          if (!sig?.signedUrl) { echecs++; return }
          try {
            const r = await fetch(sig.signedUrl)
            if (!r.ok) { echecs++; return }
            archive.file(lot[j].dansZip, await r.blob())
          } catch { echecs++ }
        }))

        setZip({ key: g.key, fait: Math.min(i + LOT, fichiers.length), total: fichiers.length })
      }

      if (echecs === fichiers.length) {
        setError(t("Aucun document n'a pu être téléchargé avec votre compte."))
        return
      }

      const blob = await archive.generateAsync({ type: 'blob' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${g.title.replace(/[^\p{L}\p{N} .-]+/gu, ' ').trim() || 'documents'}.zip`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)

      if (echecs) setError(t('Certains documents ont été ignorés : votre compte n’y a pas accès.'))
    } catch (err) {
      setError(err.message ?? String(err))
    } finally {
      setZip(null)
    }
  }

  /**
   * Demande d'un lien de réinitialisation.
   *
   * La confirmation est volontairement identique, que l'adresse ait un compte
   * ou non : une réponse différenciée transformerait ce formulaire en moyen de
   * savoir quels investisseurs sont clients de Florestan.
   */
  const demanderReinitialisation = async (e) => {
    e.preventDefault()
    const adresse = email.trim().toLowerCase()
    if (!adresse) {
      setError(t('Merci de saisir votre adresse email.'))
      return
    }
    setError(null)
    setLoading(true)
    const { error: e2 } = await supabase.auth.resetPasswordForEmail(adresse, {
      redirectTo: `${window.location.origin}${pathFor('motdepasse', lang)}`,
    })
    setLoading(false)
    if (e2 && (e2.status === 429 || /rate limit|too many/i.test(e2.message || ''))) {
      setError(t('Trop de tentatives. Patientez quelques minutes avant de réessayer.'))
      return
    }
    // Toute autre erreur est tue : la révéler reviendrait à distinguer les
    // adresses connues des autres.
    setLienReinitEnvoye(true)
  }

  const signOut = async () => {
    await supabase.auth.signOut()
    setGroups([])
    setInvestor(null)
    setPassword('')
    setNewPassword('')
    setShowPwForm(false)
    setPwChanged(false)
    setEnAttente(false)
    setVue('accueil')
    setKyc(null)
    setKycEdition(false)
  }

  // Réponses KYC regroupées par section, pour l'affichage. Les libellés sont
  // de la forme « Section — Question » : on les scinde pour retrouver la
  // structure du formulaire sans la dupliquer ici.
  const kycSections = useMemo(() => {
    if (!kyc?.answers) return []
    const parSection = new Map()
    for (const [qid, valeur] of Object.entries(kyc.answers)) {
      const complet = kyc.labels?.[qid] ?? qid
      const sep = complet.indexOf(' — ')
      const section = sep > 0 ? complet.slice(0, sep) : ''
      const question = sep > 0 ? complet.slice(sep + 3) : complet
      const texte = Array.isArray(valeur) ? valeur.join(', ') : String(valeur ?? '')
      if (!texte) continue  // question non posée dans ce parcours : on l'omet
      if (!parSection.has(section)) parSection.set(section, [])
      parSection.get(section).push({ qid, question, texte })
    }
    return [...parSection.entries()].map(([titre, lignes]) => ({ titre, lignes }))
  }, [kyc])

  // --- Rendu ---
  // Nombre total de documents accessibles, affiché sur la tuile des fonds.
  const nbDocuments = groups.reduce(
    (n, g) => n + g.sections.reduce((m, s) => m + s.files.length, 0), 0
  )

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

        {lienReinitEnvoye ? (
          <p className="note" style={{ marginTop: 22 }} role="status">
            {t('Si un compte existe pour cette adresse, un email vient d’être envoyé.')}
          </p>
        ) : oubliOuvert ? (
          <form className="form" onSubmit={demanderReinitialisation} noValidate style={{ marginTop: 22 }}>
            <div className="field">
              <label htmlFor="lp-oubli">{t('Votre adresse email')}</label>
              <input
                id="lp-oubli" type="email" autoComplete="email" required
                value={email} onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div>
              <button className="btn dark" type="submit" disabled={loading}>
                {loading ? t('Envoi…') : t('Recevoir un lien')}
              </button>
              <button
                className="lp-link" type="button" style={{ marginLeft: 16 }}
                onClick={() => setOubliOuvert(false)}
              >
                {t('Annuler')}
              </button>
            </div>
          </form>
        ) : (
          <p className="note" style={{ marginTop: 22 }}>
            <button className="lp-link" type="button" onClick={() => setOubliOuvert(true)}>
              {t('Mot de passe oublié ?')}
            </button>
          </p>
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
            {/* Simple choix d'affichage : la page de validation est servie à
                tout le monde, et c'est la RLS qui décide de ce qu'elle renvoie. */}
            {estAdmin && (
              <Link className="btn-ghost dark lp-admin" href={pathFor('adminkyc', lang)}>
                {t('Validation KYC')}
              </Link>
            )}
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

        {showPwForm && (
          <div className="lp-panel" style={{ marginBottom: 34 }}>
            <h3>{t('Changer mon mot de passe')}</h3>
            <form className="form" onSubmit={changePassword} noValidate>
              <div className="field">
                <label htmlFor="lp-newpw">{t('Nouveau mot de passe')}</label>
                <input
                  id="lp-newpw" type="password" autoComplete="new-password" required minLength={MIN_MOT_DE_PASSE}
                  value={newPassword} onChange={(e) => setNewPassword(e.target.value)}
                />
              </div>
              <div>
                <button className="btn dark" type="submit" disabled={loading}>
                  {t('Enregistrer')}
                </button>
                <p className="note" style={{ marginTop: 14 }}>
                  {t('Au moins 12 caractères. Nous vous recommandons de remplacer le mot de passe initial qui vous a été transmis.')}
                </p>
              </div>
            </form>
          </div>
        )}

        {/* Accueil : deux entrées. Les informations propres à l'investisseur
            (conformité, KYC) d'un côté, les documents des fonds de l'autre. */}
        {vue === 'accueil' && (
          <div className="lp-tuiles">
            <button className="lp-tuile" type="button" onClick={() => setVue('investisseur')}>
              <span className="eyebrow">{t('Votre dossier')}</span>
              <h4>{t('Informations investisseur')}</h4>
              <p>{t('Vos informations personnelles et votre dossier de conformité.')}</p>
              <span className={`lp-tuile-etat${kyc ? ' fait' : ''}`}>
                {loading ? t('Chargement…') : kyc ? t('Complété') : t('À compléter')}
              </span>
            </button>

            <button className="lp-tuile" type="button" onClick={() => setVue('fonds')}>
              <span className="eyebrow">{t('Vos fonds')}</span>
              <h4>{t('Informations du fonds')}</h4>
              <p>{t('Documents et reporting des fonds auxquels vous avez accès.')}</p>
              <span className="lp-tuile-etat">
                {loading
                  ? t('Chargement…')
                  : enAttente
                    ? t('En cours de validation')
                    : nbDocuments === 0
                      ? t('Aucun document')
                      : `${nbDocuments} ${nbDocuments > 1 ? t('documents') : t('document')}`}
              </span>
            </button>
          </div>
        )}

        {vue === 'investisseur' && (
          <>
            <button className="lp-retour" type="button" onClick={() => setVue('accueil')}>
              {t('← Retour')}
            </button>
            {kyc && !kycEdition ? (
              <>
                <div className="lp-group">
                  <div className="lp-group-head">
                    <h4>{t('Dossier de conformité')}</h4>
                    <span className="lp-badge">{t('Complété')}</span>
                  </div>
                  <p className="note" style={{ marginBottom: 26 }}>
                    {t('Transmis le')}{' '}
                    {new Date(kyc.submitted_at).toLocaleDateString(locale, {
                      day: 'numeric', month: 'long', year: 'numeric',
                    })}
                    {kyc.investor_type ? ` · ${kyc.investor_type}` : ''}
                  </p>

                  {kycSections.map((sec) => (
                    <div className="lp-sub" key={sec.titre}>
                      {sec.titre && <h5>{sec.titre}</h5>}
                      <dl className="lp-fiche">
                        {sec.lignes.map((l) => (
                          <div key={l.qid}>
                            <dt>{l.question}</dt>
                            <dd>{l.texte}</dd>
                          </div>
                        ))}
                      </dl>
                    </div>
                  ))}
                </div>

                <button className="lp-dl" type="button" onClick={() => setKycEdition(true)}>
                  {t('Mettre à jour mes informations')}
                </button>
              </>
            ) : (
              <>
                {kyc && (
                  <p className="note" style={{ marginBottom: 16 }}>
                    {t('Vos informations actuelles restent affichées tant que ce nouveau formulaire n’est pas envoyé.')}{' '}
                    <button className="lp-link" type="button" onClick={() => setKycEdition(false)}>
                      {t('Annuler')}
                    </button>
                  </p>
                )}
                {/* Document autonome, isolé dans un cadre de même origine : il
                    n'a accès ni à la session ni au reste de la page. */}
                <iframe
                  ref={cadreKyc}
                  onLoad={brancherCadre}
                  className="lp-kyc"
                  src="/kyc/form.html"
                  title={t('Formulaire de conformité')}
                  scrolling="no"
                />
              </>
            )}
          </>
        )}

        {vue === 'fonds' && (
          <>
            <button className="lp-retour" type="button" onClick={() => setVue('accueil')}>
              {t('← Retour')}
            </button>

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
            <div className="lp-group-head">
              <h4>{g.title}</h4>
              {/* Désactivé pendant qu'une autre archive se construit : deux
                  constitutions simultanées satureraient la mémoire de l'onglet. */}
              <button
                className="lp-dl" type="button"
                onClick={() => telechargerTout(g)}
                disabled={zip !== null}
              >
                {zip?.key === g.key
                  ? `${t('Préparation…')} ${zip.fait}/${zip.total}`
                  : t('Tout télécharger')}
              </button>
            </div>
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
        )}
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
