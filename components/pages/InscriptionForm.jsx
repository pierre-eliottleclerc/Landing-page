'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { makeT } from '@/lib/i18n.js'
import { pathFor } from '@/lib/routes.js'
import { supabase, supabaseConfigured, MIN_MOT_DE_PASSE } from '@/lib/supabase.js'

// Ce module isole le client Supabase (~65 ko) : il est chargé à la demande par
// Inscription.jsx, afin que les autres pages du site ne l'embarquent pas.

const LONGUEUR_MIN = MIN_MOT_DE_PASSE

export default function InscriptionForm({ lang }) {
  const t = useMemo(() => makeT(lang), [lang])
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [motDePasse, setMotDePasse] = useState('')
  const [aConfirmer, setAConfirmer] = useState(false) // « Confirm email » actif côté Supabase
  const [erreur, setErreur] = useState(null)
  const [enCours, setEnCours] = useState(false)

  /**
   * Création de compte avec mot de passe choisi par l'investisseur.
   *
   * Aucun droit n'est accordé ici : un déclencheur Supabase crée la fiche avec
   * toutes les permissions à faux, et Florestan IM les ouvre ensuite. Tant
   * qu'elles ne le sont pas, la RLS ne renvoie rien.
   */
  const inscrire = async (e) => {
    e.preventDefault()
    const adresse = email.trim().toLowerCase()

    if (!adresse) {
      setErreur(t('Merci de saisir votre adresse email.'))
      return
    }
    if (motDePasse.length < LONGUEUR_MIN) {
      setErreur(t('Le mot de passe doit comporter au moins 12 caractères.'))
      return
    }

    setErreur(null)
    setEnCours(true)

    const { data, error } = await supabase.auth.signUp({
      email: adresse,
      password: motDePasse,
    })

    setEnCours(false)

    if (error) {
      const brut = (error.message || '').toLowerCase()
      if (brut.includes('already registered') || brut.includes('already exists')) {
        setErreur(t('Un compte existe déjà pour cette adresse. Connectez-vous avec votre mot de passe.'))
      } else if (error.status === 429 || brut.includes('rate limit') || brut.includes('too many')) {
        setErreur(t('Trop de tentatives. Patientez quelques minutes avant de réessayer.'))
      } else if (brut.includes('password')) {
        setErreur(t('Le mot de passe doit comporter au moins 12 caractères.'))
      } else {
        setErreur(error.message)
      }
      return
    }

    // Deux configurations possibles côté Supabase, toutes deux gérées :
    // – « Confirm email » désactivé : la session est ouverte immédiatement et
    //   l'investisseur arrive directement sur son espace, sans aucun email ;
    // – « Confirm email » activé : pas de session, un email part et il faut
    //   l'ouvrir. On le dit plutôt que de laisser l'écran sans suite.
    if (data?.session) {
      setMotDePasse('')
      router.push(pathFor('espace', lang))
    } else {
      setMotDePasse('')
      setAConfirmer(true)
    }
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

  if (aConfirmer) {
    return (
      <div className="lp-panel">
        <h3>{t('Vérifiez votre boîte mail')}</h3>
        <p className="note" role="status">
          {t('Un email de confirmation vous a été envoyé. Cliquez sur le lien pour activer votre compte.')}
        </p>
        <p className="note" style={{ marginTop: 14 }}>
          {t("Pensez à regarder vos indésirables si l'email tarde à arriver.")}
        </p>
      </div>
    )
  }

  return (
    <div className="lp-panel">
      <h3>{t('Créer mon accès')}</h3>
      {erreur && <p className="note" style={{ color: '#b33', marginBottom: 12 }} role="alert">{erreur}</p>}
      <form className="form" onSubmit={inscrire} noValidate>
        <div className="field">
          <label htmlFor="su-email">{t('Votre adresse email')}</label>
          <input
            id="su-email" type="email" autoComplete="email" required
            value={email} onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="su-pw">{t('Choisissez un mot de passe')}</label>
          <input
            id="su-pw" type="password" autoComplete="new-password" required minLength={LONGUEUR_MIN}
            value={motDePasse} onChange={(e) => setMotDePasse(e.target.value)}
          />
        </div>
        <div>
          <button className="btn dark" type="submit" disabled={enCours}>
            {enCours ? t('Création…') : t('Créer mon accès')}
          </button>
          <p className="note" style={{ marginTop: 14 }}>
            {t("Au moins 12 caractères. L'équipe Florestan validera ensuite vos droits d'accès aux documents.")}
          </p>
        </div>
      </form>

      <div className="lp-sep">
        <span>{t('Vous avez déjà un accès ?')}</span>
        <Link className="lp-link" href={pathFor('espace', lang)}>{t('Se connecter')}</Link>
      </div>
    </div>
  )
}
