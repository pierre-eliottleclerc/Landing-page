'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { makeT } from '@/lib/i18n.js'
import { pathFor } from '@/lib/routes.js'
import { supabase, supabaseConfigured, MIN_MOT_DE_PASSE } from '@/lib/supabase.js'

/**
 * Choix d'un nouveau mot de passe, depuis le lien reçu par email.
 *
 * Rien n'est consommé à l'ouverture de la page, et c'est délibéré. Les
 * messageries d'entreprise — Microsoft 365 et son analyse automatique des
 * liens — ouvrent les adresses contenues dans un email avant leur destinataire.
 * Une page qui validerait le jeton au chargement verrait donc son lien à usage
 * unique déjà consommé quand l'investisseur clique enfin.
 *
 * Le jeton n'est validé qu'au clic sur « Continuer », geste qu'un analyseur ne
 * reproduit pas.
 */
export default function MotDePasseForm({ lang }) {
  const t = useMemo(() => makeT(lang), [lang])
  const router = useRouter()
  const params = useSearchParams()

  const tokenHash = params.get('token_hash')
  const type = params.get('type') || 'recovery'

  // 'attente'   : le jeton n'a pas encore été présenté à Supabase
  // 'verifie'   : jeton accepté, le mot de passe peut être choisi
  // 'invalide'  : lien expiré, déjà utilisé, ou absent
  // 'termine'   : mot de passe changé
  const [etape, setEtape] = useState(tokenHash ? 'attente' : 'invalide')
  const [motDePasse, setMotDePasse] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [erreur, setErreur] = useState(null)
  const [enCours, setEnCours] = useState(false)

  const verifier = async () => {
    setErreur(null)
    setEnCours(true)
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type })
    setEnCours(false)
    if (error) {
      setEtape('invalide')
      return
    }
    setEtape('verifie')
  }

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

  if (etape === 'invalide') {
    return (
      <div className="lp-panel">
        <h3>{t('Ce lien n’est plus valable')}</h3>
        <p className="note">
          {t('Les liens de réinitialisation expirent et ne servent qu’une fois. Demandez-en un nouveau depuis la page de connexion.')}
        </p>
        <div style={{ marginTop: 22 }}>
          <Link className="btn dark" href={pathFor('espace', lang)}>
            {t('Retour à la connexion')}
          </Link>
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
