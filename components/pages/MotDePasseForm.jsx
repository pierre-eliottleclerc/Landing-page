'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { makeT } from '@/lib/i18n.js'
import { pathFor } from '@/lib/routes.js'
import { supabase, supabaseConfigured, MIN_MOT_DE_PASSE } from '@/lib/supabase.js'

/**
 * Choix d'un nouveau mot de passe depuis le lien reçu par email.
 *
 * Trois formes de retour coexistent, selon le modèle d'email et le flux :
 *
 *   ?token_hash=…&type=recovery
 *       Modèle personnalisé. Rien n'est consommé à l'ouverture : le jeton n'est
 *       présenté qu'au clic sur « Continuer ». C'est la seule forme qui résiste
 *       aux analyseurs de liens des messageries d'entreprise, qui ouvrent les
 *       adresses d'un email avant son destinataire.
 *
 *   ?code=…
 *       Flux PKCE. L'échange n'aboutit que dans le navigateur ayant fait la
 *       demande : le vérificateur y est resté. Ouvert ailleurs, il échoue, et
 *       il faut le dire plutôt que d'afficher « lien invalide ».
 *
 *   #access_token=…&type=recovery
 *       Flux implicite — celui du modèle par défaut de Supabase. La session est
 *       établie par supabase-js au chargement, avant même que cette page ne
 *       s'affiche : il n'y a donc rien à présenter, seulement un formulaire.
 */
export default function MotDePasseForm({ lang }) {
  const t = useMemo(() => makeT(lang), [lang])
  const router = useRouter()
  const params = useSearchParams()

  const tokenHash = params.get('token_hash')
  const code = params.get('code')
  const type = params.get('type') || 'recovery'

  // 'chargement'    : on cherche une session déjà établie
  // 'attente'       : un jeton est présent, à présenter au clic
  // 'verifie'       : session ouverte, le mot de passe peut être choisi
  // 'invalide'      : lien absent, expiré ou déjà consommé
  // 'autreAppareil' : code PKCE ouvert hors du navigateur d'origine
  // 'termine'       : mot de passe changé
  const [etape, setEtape] = useState(tokenHash || code ? 'attente' : 'chargement')
  const [motDePasse, setMotDePasse] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [erreur, setErreur] = useState(null)
  const [enCours, setEnCours] = useState(false)

  /**
   * Cas du flux implicite. supabase-js consomme le fragment à sa création,
   * donc avant le montage de ce composant : l'évènement PASSWORD_RECOVERY peut
   * être passé avant qu'on ne l'écoute. On regarde donc d'abord s'il existe une
   * session, et on écoute ensuite pour le cas où elle arriverait après.
   */
  useEffect(() => {
    if (!supabase || tokenHash || code) return
    let actif = true

    // Une erreur renvoyée par Supabase arrive dans le fragment en flux
    // implicite, et non dans la chaîne de requête.
    const fragment = new URLSearchParams((window.location.hash || '').replace(/^#/, ''))
    if (fragment.get('error') || fragment.get('error_code')) {
      setEtape('invalide')
      return
    }

    supabase.auth.getSession().then(({ data }) => {
      if (!actif) return
      setEtape(data?.session ? 'verifie' : 'invalide')
    })

    const { data: sub } = supabase.auth.onAuthStateChange((evenement, session) => {
      if (!actif) return
      if (evenement === 'PASSWORD_RECOVERY' || session) setEtape('verifie')
    })

    return () => { actif = false; sub?.subscription?.unsubscribe() }
  }, [tokenHash, code])

  const verifier = useCallback(async () => {
    setErreur(null)
    setEnCours(true)

    const { error } = code
      ? await supabase.auth.exchangeCodeForSession(code)
      : await supabase.auth.verifyOtp({ token_hash: tokenHash, type })

    setEnCours(false)

    if (error) {
      // En PKCE, l'absence du vérificateur signale un autre appareil, pas un
      // lien périmé : le message doit orienter, pas décourager.
      const brut = (error.message || '').toLowerCase()
      const autreAppareil = Boolean(code) &&
        (brut.includes('code verifier') || brut.includes('code challenge') || brut.includes('invalid request'))
      setEtape(autreAppareil ? 'autreAppareil' : 'invalide')
      return
    }
    setEtape('verifie')
  }, [code, tokenHash, type])

  const enregistrer = async (e) => {
    e.preventDefault()
    setErreur(null)

    if (motDePasse.length < MIN_MOT_DE_PASSE) {
      setErreur(t('Le mot de passe doit comporter au moins 12 caractères.'))
      return
    }
    if (motDePasse !== confirmation) {
      setErreur(t('Les deux mots de passe ne sont pas identiques.'))
      return
    }

    setEnCours(true)
    const { error } = await supabase.auth.updateUser({ password: motDePasse })

    if (error) {
      setEnCours(false)
      // Message de Supabase tel quel : il porte le motif exact du refus, par
      // exemple un mot de passe figurant dans une fuite connue.
      setErreur(error.message)
      return
    }

    // Le mot de passe a changé : les sessions ouvertes ailleurs doivent tomber.
    // Si quelqu'un d'autre avait accès au compte, il perd la main ici. L'échec
    // de cette étape ne doit pas masquer le succès du changement.
    try { await supabase.auth.signOut({ scope: 'others' }) } catch { /* sans effet sur le reste */ }

    setMotDePasse('')
    setConfirmation('')
    setEnCours(false)
    setEtape('termine')
    router.push(pathFor('espace', lang))
  }

  if (!supabaseConfigured) {
    return (
      <div className="lp-panel">
        <h3>{t('Espace non configuré')}</h3>
        <p className="note">
          {t("Les variables d'environnement Supabase ne sont pas définies sur cet environnement.")}
        </p>
      </div>
    )
  }

  if (etape === 'chargement') {
    return <div className="lp-panel"><p className="note">{t('Chargement…')}</p></div>
  }

  if (etape === 'autreAppareil') {
    return (
      <div className="lp-panel">
        <h3>{t('Ouvrez ce lien sur le même appareil')}</h3>
        <p className="note">
          {t('Pour des raisons de sécurité, ce lien ne fonctionne que dans le navigateur depuis lequel vous avez demandé la réinitialisation. Rouvrez-le depuis cet appareil, ou demandez un nouveau lien.')}
        </p>
        <div style={{ marginTop: 22 }}>
          <Link className="btn dark" href={pathFor('espace', lang)}>{t('Retour à la connexion')}</Link>
        </div>
      </div>
    )
  }

  if (etape === 'invalide') {
    return (
      <div className="lp-panel">
        <h3>{t('Ce lien n’est plus valable')}</h3>
        <p className="note">
          {t('Les liens de réinitialisation expirent et ne servent qu’une fois. Demandez-en un nouveau depuis la page de connexion.')}
        </p>
        <div style={{ marginTop: 22 }}>
          <Link className="btn dark" href={pathFor('espace', lang)}>{t('Retour à la connexion')}</Link>
        </div>
      </div>
    )
  }

  if (etape === 'attente') {
    return (
      <div className="lp-panel">
        <h3>{t('Réinitialiser votre mot de passe')}</h3>
        <p className="note">
          {t('Cliquez sur Continuer pour vérifier votre lien, puis choisir un nouveau mot de passe.')}
        </p>
        {erreur && <p className="note" style={{ color: '#b33', marginTop: 12 }} role="alert">{erreur}</p>}
        <div style={{ marginTop: 22 }}>
          <button className="btn dark" type="button" onClick={verifier} disabled={enCours}>
            {enCours ? t('Vérification…') : t('Continuer')}
          </button>
        </div>
      </div>
    )
  }

  if (etape === 'termine') {
    return (
      <div className="lp-panel">
        <h3>{t('Mot de passe modifié')}</h3>
        <p className="note" role="status">{t('Vous allez être redirigé vers votre espace.')}</p>
      </div>
    )
  }

  return (
    <div className="lp-panel">
      <h3>{t('Choisissez un nouveau mot de passe')}</h3>
      {erreur && <p className="note" style={{ color: '#b33', marginBottom: 12 }} role="alert">{erreur}</p>}
      <form className="form" onSubmit={enregistrer} noValidate>
        <div className="field">
          <label htmlFor="mdp-1">{t('Nouveau mot de passe')}</label>
          <input
            id="mdp-1" type="password" autoComplete="new-password" required minLength={MIN_MOT_DE_PASSE}
            value={motDePasse} onChange={(e) => setMotDePasse(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="mdp-2">{t('Confirmez le mot de passe')}</label>
          <input
            id="mdp-2" type="password" autoComplete="new-password" required minLength={MIN_MOT_DE_PASSE}
            value={confirmation} onChange={(e) => setConfirmation(e.target.value)}
          />
        </div>
        <div>
          <button className="btn dark" type="submit" disabled={enCours}>
            {enCours ? t('Enregistrement…') : t('Enregistrer')}
          </button>
          <p className="note" style={{ marginTop: 14 }}>
            {t('Au moins 12 caractères. Les autres sessions ouvertes seront déconnectées.')}
          </p>
        </div>
      </form>
    </div>
  )
}
