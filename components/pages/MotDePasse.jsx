'use client'

import { Suspense } from 'react'
import dynamic from 'next/dynamic'
import { makeT } from '@/lib/i18n.js'

// Même découpage que l'espace et l'inscription : l'enveloppe n'importe pas le
// client Supabase, le formulaire qui l'embarque est chargé à la demande.
const MotDePasseForm = dynamic(() => import('./MotDePasseForm.jsx'), {
  ssr: false,
  loading: () => <div className="lp-panel"><p className="note">…</p></div>,
})

export default function MotDePasse({ lang }) {
  const t = makeT(lang)

  return (
    <>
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
            {t('Réinitialiser votre mot de passe')}
          </h1>
          <div className="rule rv"></div>
        </div>
      </section>

      <section className="tight">
        <div className="wrap">
          {/* useSearchParams impose une frontière de suspense : sans elle, la
              génération statique de la page échoue au build. */}
          <Suspense fallback={<div className="lp-panel"><p className="note">…</p></div>}>
            <MotDePasseForm lang={lang} />
          </Suspense>
        </div>
      </section>
    </>
  )
}
