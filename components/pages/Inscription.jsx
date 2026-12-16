'use client'

import dynamic from 'next/dynamic'
import { makeT } from '@/lib/i18n.js'

// Enveloppe légère : elle n'importe pas le client Supabase. Le formulaire, qui
// l'embarque, est chargé à la demande — même découpage que l'espace
// investisseurs, pour ne pas alourdir le bundle des autres pages.
const InscriptionForm = dynamic(() => import('./InscriptionForm.jsx'), {
  ssr: false,
  loading: () => <div className="lp-panel"><p className="note">…</p></div>,
})

export default function Inscription({ lang }) {
  const t = makeT(lang)

  return (
    <>
      {/* Dégradé conservé en repli : chargement de la vidéo, et visiteurs ayant
          demandé la réduction des animations (le CSS masque alors les vidéos). */}
      <section
        className="pg-hero tight soft-media"
        style={{ padding: '110px 0', background: 'linear-gradient(140deg,var(--navy) 0%,var(--teal) 100%)' }}
      >
        <div className="bg-media">
          <video src="/assets/wave-hero.mp4" autoPlay muted loop playsInline preload="auto" />
        </div>
        <div className="wrap">
          <p className="eyebrow rv">{t('Espace Personnel')}</p>
          <h1 className="rv" style={{ fontSize: 'clamp(2.1rem,4.2vw,3.4rem)' }}>
            {t('Créer mon accès')}
          </h1>
          <div className="rule rv"></div>
          <p className="rv" style={{ maxWidth: '56ch', color: 'rgba(255,255,255,.8)' }}>
            {t("Saisissez votre adresse email pour créer votre accès à l'espace investisseurs. Vos droits seront ensuite validés par l'équipe Florestan.")}
          </p>
        </div>
      </section>

      <section className="tight">
        <div className="wrap">
          <InscriptionForm lang={lang} />
        </div>
      </section>
    </>
  )
}
