'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { makeT } from '@/lib/i18n.js'
import { supabase, supabaseConfigured } from '@/lib/supabase.js'

/**
 * Relecture et validation des dossiers KYC.
 *
 * Cette page n'applique aucun contrôle d'accès : elle est servie à tout le
 * monde, et c'est la RLS de Postgres qui décide de ce qu'elle reçoit. Un
 * visiteur sans le rôle administrateur obtient zéro ligne et voit une liste
 * vide. Ajouter un verrou ici donnerait l'illusion d'une protection, sans en
 * être une — et masquerait le vrai garde-fou.
 */

const DECISIONS = ['valide', 'a_completer', 'refuse']

// Repérage par le texte de la question plutôt que par son identifiant : le
// formulaire changera de version, ces formulations non.
const MOTIF_PPE = /fonctions politiques|proches collaborateurs/i
const MOTIF_US = /am[ée]ricain|US person/i

export default function AdminKycContent({ lang }) {
  const t = useMemo(() => makeT(lang), [lang])

  const [pret, setPret] = useState(false)
  const [estAdmin, setEstAdmin] = useState(false)
  const [dossiers, setDossiers] = useState([])
  const [filtre, setFiltre] = useState('arelire')
  const [ouvert, setOuvert] = useState(null)
  const [erreur, setErreur] = useState(null)
  const [chargement, setChargement] = useState(true)

  // Formulaire de décision
  const [decision, setDecision] = useState('valide')
  const [interne, setInterne] = useState('')
  const [messageInv, setMessageInv] = useState('')
  const [envoi, setEnvoi] = useState(false)

  const charger = useCallback(async () => {
    setChargement(true)
    setErreur(null)
    try {
      const { data: fiches, error: e1 } = await supabase
        .from('kyc_submissions')
        .select('id, email, investor_type, answers, labels, submitted_at')
        .order('submitted_at', { ascending: false })
      if (e1) throw e1

      const { data: avis, error: e2 } = await supabase
        .from('kyc_reviews')
        .select('submission_id, decision, commentaire_interne, message_investisseur, reviewer_email, reviewed_at')
        .order('reviewed_at', { ascending: false })
      if (e2) throw e2

      const parFiche = new Map()
      for (const a of avis ?? []) {
        if (!parFiche.has(a.submission_id)) parFiche.set(a.submission_id, [])
        parFiche.get(a.submission_id).push(a)
      }

      setDossiers((fiches ?? []).map((f) => ({ ...f, decisions: parFiche.get(f.id) ?? [] })))
    } catch (err) {
      setErreur(err.message ?? String(err))
    } finally {
      setChargement(false)
    }
  }, [])

  useEffect(() => {
    if (!supabase) { setPret(true); return }
    let actif = true
    ;(async () => {
      // Un rôle accordé après la connexion ne figure pas dans le jeton en cours :
      // sans ce rafraîchissement, l'administrateur ne se verrait pas comme tel
      // tant qu'il ne se serait pas reconnecté.
      try { await supabase.auth.refreshSession() } catch { /* session absente */ }
      const { data } = await supabase.auth.getSession()
      if (!actif) return

      // Deux sources, car elles peuvent diverger : le jeton porte app_metadata,
      // mais c'est is_admin() qui décide de ce que la RLS renverra. Se fier au
      // seul jeton afficherait à tort « vous n'êtes pas administrateur » devant
      // une liste pourtant peuplée.
      const parJeton = data?.session?.user?.app_metadata?.role === 'admin'
      let parBase = false
      try {
        const { data: r, error } = await supabase.rpc('is_admin')
        if (!error) parBase = r === true
      } catch { /* fonction absente ou refusée */ }
      if (!actif) return
      setEstAdmin(parJeton || parBase)
      setPret(true)
      if (data?.session) await charger()
      else setChargement(false)
    })()
    return () => { actif = false }
  }, [charger])

  /** Statut d'un dossier : sa décision la plus récente, ou « à relire ». */
  const statut = (d) => d.decisions[0]?.decision ?? 'arelire'

  const libelleStatut = (s) => ({
    arelire: t('À relire'),
    valide: t('Validé'),
    a_completer: t('À compléter'),
    refuse: t('Refusé'),
  }[s] ?? s)

  const visibles = useMemo(
    () => (filtre === 'tous' ? dossiers : dossiers.filter((d) => statut(d) === filtre)),
    [dossiers, filtre]
  )

  const dossier = useMemo(() => dossiers.find((d) => d.id === ouvert) ?? null, [dossiers, ouvert])

  /** Questions réellement posées, dans l'ordre, groupées par section. */
  const sections = useMemo(() => {
    const questions = dossier?.labels?.questions
    if (!Array.isArray(questions)) return []
    const groupes = new Map()
    for (const q of [...questions].sort((a, b) => (a.ordre ?? 0) - (b.ordre ?? 0))) {
      if (q.posee === false) continue
      const brut = dossier.answers?.[q.qid]
      const valeur = Array.isArray(brut) ? brut.join(', ') : (brut ?? '')
      const titre = q.section_titre || t('Informations générales')
      if (!groupes.has(titre)) groupes.set(titre, [])
      groupes.get(titre).push({
        qid: q.qid,
        question: q.question,
        valeur,
        // Un « Oui » sur une question d'exposition politique ou de nationalité
        // américaine change le traitement du dossier : il ne doit pas se perdre
        // au milieu de deux cents réponses.
        signale: valeur === 'Oui' && (MOTIF_PPE.test(q.question || '') || MOTIF_US.test(q.question || '')),
      })
    }
    return [...groupes.entries()].map(([titre, lignes]) => ({ titre, lignes }))
  }, [dossier, t])

  /** Autres dépôts du même investisseur, du plus récent au plus ancien. */
  const historique = useMemo(
    () => (dossier ? dossiers.filter((d) => d.email === dossier.email) : []),
    [dossiers, dossier]
  )

  const enregistrerDecision = async (e) => {
    e.preventDefault()
    setErreur(null)

    // Une demande de complément sans explication laisserait l'investisseur
    // devant un refus sans indication de ce qu'il doit corriger.
    if (decision === 'a_completer' && !messageInv.trim()) {
      setErreur(t('Un message à l’investisseur est obligatoire pour une demande de complément.'))
      return
    }

    setEnvoi(true)
    const { error } = await supabase.from('kyc_reviews').insert({
      submission_id: dossier.id,
      decision,
      commentaire_interne: interne.trim() || null,
      message_investisseur: messageInv.trim() || null,
    })
    setEnvoi(false)

    if (error) { setErreur(error.message); return }

    setInterne('')
    setMessageInv('')
    setDecision('valide')
    await charger()
  }

  if (!supabaseConfigured) {
    return <div className="lp-panel"><h3>{t('Espace non configuré')}</h3></div>
  }
  if (!pret || chargement) {
    return <div className="lp-panel"><p className="note">{t('Chargement…')}</p></div>
  }

  // --- Fiche d'un dossier ---
  if (dossier) {
    return (
      <>
        <button className="lp-retour no-print" type="button" onClick={() => setOuvert(null)}>
          {t('← Retour à la liste')}
        </button>

        {erreur && <p className="lp-error" role="alert">{erreur}</p>}

        <div className="adm-fiche">
          <div className="lp-group-head">
            <h4>{dossier.email}</h4>
            <span className={`adm-statut ${statut(dossier)}`}>{libelleStatut(statut(dossier))}</span>
          </div>
          <p className="note" style={{ marginBottom: 26 }}>
            {dossier.investor_type || t('Type non renseigné')} ·{' '}
            {t('Déposé le')}{' '}
            {new Date(dossier.submitted_at).toLocaleDateString(lang === 'en' ? 'en-GB' : 'fr-FR', {
              day: 'numeric', month: 'long', year: 'numeric',
            })}
            {' · '}
            <button className="lp-link no-print" type="button" onClick={() => window.print()}>
              {t('Imprimer')}
            </button>
          </p>

          {sections.length === 0 && (
            <p className="note">{t('Ce dossier ne contient aucune réponse exploitable.')}</p>
          )}

          {sections.map((sec) => (
            <div className="lp-sub" key={sec.titre}>
              <h5>{sec.titre}</h5>
              <dl className="lp-fiche">
                {sec.lignes.map((l) => (
                  <div key={l.qid} className={l.signale ? 'signale' : undefined}>
                    <dt>{l.question}</dt>
                    <dd>{l.valeur || <span className="note">{t('(sans réponse)')}</span>}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>

        {historique.length > 1 && (
          <div className="lp-group">
            <div className="lp-group-head"><h4>{t('Versions de cet investisseur')}</h4></div>
            <ul className="adm-liste">
              {historique.map((h) => (
                <li key={h.id} className={h.id === dossier.id ? 'courant' : undefined}>
                  <button type="button" onClick={() => setOuvert(h.id)}>
                    <span>
                      {new Date(h.submitted_at).toLocaleDateString(lang === 'en' ? 'en-GB' : 'fr-FR')}
                      {h.id === dossier.id ? ` · ${t('version affichée')}` : ''}
                    </span>
                    <span className={`adm-statut ${statut(h)}`}>{libelleStatut(statut(h))}</span>
                  </button>
                  {h.decisions.length > 0 && (
                    <ul className="adm-decisions">
                      {h.decisions.map((d, i) => (
                        <li key={i}>
                          <strong>{libelleStatut(d.decision)}</strong>
                          {' — '}
                          {new Date(d.reviewed_at).toLocaleDateString(lang === 'en' ? 'en-GB' : 'fr-FR')}
                          {d.reviewer_email ? ` · ${d.reviewer_email}` : ''}
                          {d.message_investisseur && (
                            <div className="note">{t('À l’investisseur')} : {d.message_investisseur}</div>
                          )}
                          {d.commentaire_interne && (
                            <div className="note">{t('Interne')} : {d.commentaire_interne}</div>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="lp-panel no-print">
          <h3>{t('Décision')}</h3>
          <form className="form" onSubmit={enregistrerDecision} noValidate>
            <div className="field">
              <label htmlFor="adm-dec">{t('Décision')}</label>
              <select id="adm-dec" value={decision} onChange={(e) => setDecision(e.target.value)}>
                {DECISIONS.map((d) => <option key={d} value={d}>{libelleStatut(d)}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="adm-msg">
                {t('Message à l’investisseur')}
                {decision !== 'a_completer' && <span className="opt"> {t('(facultatif)')}</span>}
              </label>
              <textarea
                id="adm-msg" rows={3}
                value={messageInv} onChange={(e) => setMessageInv(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="adm-int">
                {t('Commentaire interne')}<span className="opt"> {t('(jamais visible par l’investisseur)')}</span>
              </label>
              <textarea
                id="adm-int" rows={3}
                value={interne} onChange={(e) => setInterne(e.target.value)}
              />
            </div>
            <div>
              <button className="btn dark" type="submit" disabled={envoi}>
                {envoi ? t('Enregistrement…') : t('Enregistrer la décision')}
              </button>
              <p className="note" style={{ marginTop: 14 }}>
                {t('Une décision s’ajoute à l’historique et ne peut être ni modifiée ni supprimée.')}
              </p>
            </div>
          </form>
        </div>
      </>
    )
  }

  // --- Liste ---
  return (
    <>
      {erreur && <p className="lp-error" role="alert">{erreur}</p>}

      {!estAdmin && (
        <p className="note" style={{ maxWidth: 920, margin: '0 auto 20px' }}>
          {t('Votre compte ne porte pas le rôle administrateur : cette page ne vous montrera aucun dossier.')}
        </p>
      )}

      <div className="adm-filtres">
        {['arelire', 'a_completer', 'valide', 'refuse', 'tous'].map((f) => (
          <button
            key={f} type="button"
            className={filtre === f ? 'actif' : undefined}
            onClick={() => setFiltre(f)}
          >
            {f === 'tous' ? t('Tous') : libelleStatut(f)}
            {' '}
            ({f === 'tous' ? dossiers.length : dossiers.filter((d) => statut(d) === f).length})
          </button>
        ))}
      </div>

      {dossiers.length === 0 ? (
        <div className="lp-panel"><p className="note">{t('Aucun dossier déposé')}</p></div>
      ) : visibles.length === 0 ? (
        <div className="lp-panel"><p className="note">{t('Aucun dossier dans cette catégorie')}</p></div>
      ) : (
        <ul className="adm-liste">
          {visibles.map((d) => (
            <li key={d.id}>
              <button type="button" onClick={() => setOuvert(d.id)}>
                <span className="adm-mail">{d.email}</span>
                <span className="adm-meta">
                  {d.investor_type || '—'} ·{' '}
                  {new Date(d.submitted_at).toLocaleDateString(lang === 'en' ? 'en-GB' : 'fr-FR')}
                </span>
                <span className={`adm-statut ${statut(d)}`}>{libelleStatut(statut(d))}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
