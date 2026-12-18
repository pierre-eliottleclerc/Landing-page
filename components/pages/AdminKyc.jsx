'use client'

import Link from 'next/link'
import dynamic from 'next/dynamic'
import { makeT } from '@/lib/i18n.js'
import { pathFor } from '@/lib/routes.js'

// Même découpage que les autres pages adossées à Supabase : l'enveloppe
// n'embarque pas le client, le contenu est chargé à la demande.
const AdminKycContent = dynamic(() => import('./AdminKycContent.jsx'), {
  ssr: false,
  loading: () => <div className="lp-panel"><p className="note">…</p></div>,
})

export default function AdminKyc({ lang }) {
  const t = makeT(lang)

  return (
    <>
      <section className="tight no-print" style={{ paddingTop: 150, paddingBottom: 0 }}>
        <div className="wrap">
          {/* Cette page n'est pas atteignable par le menu : sans ce lien,
              l'administrateur n'a aucun chemin de retour vers son espace. */}
          <Link className="lp-retour" href={pathFor('espace', lang)}>
            {t('← Retour à l’espace investisseurs')}
          </Link>
          <p className="eyebrow">{t('Administration')}</p>
          <h1 style={{ fontSize: 'clamp(1.7rem,3vw,2.4rem)', color: 'var(--teal)' }}>
            {t('Validation KYC')}
          </h1>
          <div className="rule"></div>
        </div>
      </section>

      <section className="tight">
        <div className="wrap">
          <AdminKycContent lang={lang} />
        </div>
      </section>
    </>
  )
}
