'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { makeT } from '@/lib/i18n.js'
import { pathFor } from '@/lib/routes.js'
import { supabase, supabaseConfigured } from '@/lib/supabase.js'

// Ce module isole le client Supabase (~65 ko) : il est chargé à la demande par
// Inscription.jsx, afin que les autres pages du site ne l'embarquent pas.

export default function InscriptionForm({ lang }) {
  const t = useMemo(() => makeT(lang), [lang])
  const [email, setEmail] = useState('')
  const [envoye, setEnvoye] = useState(false)
  const [erreur, setErreur] = useState(null)
  const [enCours, setEnCours] = useState(false)

  /**
   * Un seul appel couvre les deux cas : il crée le compte si l'adresse est
   * inconnue, et ouvre simplement une session si elle existe déjà. Le site ne
   * sait donc jamais si une adresse est enregistrée — et ne peut pas le
   * révéler à un tiers qui testerait des adresses.
   *
   * Les droits ne sont pas accordés ici : un déclencheur Supabase crée la fiche
   * avec toutes les permissions à faux, et Florestan IM les ouvre ensuite.
   */
  const envoyer = async (e) => {
    e.preventDefault()
    const adresse = email.trim().toLowerCase()
    if (!adresse) {
      setErreur(t('Merci de saisir votre adresse email.'))
      return
    }
    setErreur(null)
    setEnCours(true)

    const { error } = await supabase.auth.signInWithOtp({
      email: adresse,
      options: {
        shouldCreateUser: true,
        // Construit depuis l'origine courante : fonctionne en local comme en
        // production, sans URL codée en dur à maintenir.
        emailRedirectTo: `${window.location.origin}${pathFor('espace', lang)}`,
      },
    })

    setEnCours(false)

    if (!error) {
      setEnvoye(true)
      return
    }

    // Messages explicites sur les deux échecs courants ; le reste est relayé
    // tel quel plutôt que masqué derrière un message générique inutile.
    const brut = (error.message || '').toLowerCase()
    if (error.status === 429 || brut.includes('rate limit') || brut.includes('too many')) {
      setErreur(t('Trop de tentatives. Patientez quelques minutes avant de réessayer.'))
    } else if (brut.includes('invalid') && brut.includes('email')) {
      setErreur(t('Cette adresse email ne semble pas valide.'))
    } else {
      setErreur(error.message)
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

  if (envoye) {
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
      <form className="form" onSubmit={envoyer} noValidate>
        <div className="field">
          <label htmlFor="su-email">{t('Votre adresse email')}</label>
          <input
            id="su-email" type="email" autoComplete="email" required
            value={email} onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div>
          <button className="btn dark" type="submit" disabled={enCours}>
            {enCours ? t('Envoi…') : t('Recevoir mon lien de confirmation')}
          </button>
          <p className="note" style={{ marginTop: 14 }}>
            {t("Après activation, l'équipe Florestan validera vos droits d'accès aux documents.")}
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
