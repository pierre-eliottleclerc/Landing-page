/**
 * Exporte la définition du formulaire KYC vers supabase/kyc-form.json.
 *
 * Cette définition est la référence chargée dans la table kyc_forms : c'est
 * elle, et non le navigateur, qui fait foi sur le texte des questions. Le site
 * n'envoie plus que les réponses, et submit_kyc() reconstruit les libellés.
 *
 * À relancer après toute modification de FORM_SECTIONS dans
 * public/kyc/form.html, en incrémentant VERSION — sans quoi la base et le
 * formulaire servi divergeraient en silence.
 *
 *   node scripts/export-kyc-form.js
 */

const fs = require('fs')
const path = require('path')

const VERSION = 1              // version du contenu du formulaire
const FORMAT = 2               // version du format de description

const SOURCE = path.join(__dirname, '..', 'public', 'kyc', 'form.html')
const CIBLE = path.join(__dirname, '..', 'supabase', 'kyc-form.json')

/** Extrait le littéral FORM_SECTIONS en équilibrant les crochets, en ignorant
 *  ceux qui apparaissent à l'intérieur des chaînes. */
function lireSections(html) {
  const ancre = html.indexOf('const FORM_SECTIONS = [')
  if (ancre < 0) throw new Error('FORM_SECTIONS introuvable dans ' + SOURCE)
  const debut = html.indexOf('[', ancre)
  let profondeur = 0, dansTexte = false, echappe = false
  for (let i = debut; i < html.length; i++) {
    const c = html[i]
    if (dansTexte) {
      if (echappe) echappe = false
      else if (c === '\\') echappe = true
      else if (c === '"') dansTexte = false
      continue
    }
    if (c === '"') { dansTexte = true; continue }
    if (c === '[') profondeur++
    else if (c === ']') { profondeur--; if (profondeur === 0) return JSON.parse(html.slice(debut, i + 1)) }
  }
  throw new Error('Littéral FORM_SECTIONS non refermé')
}

const sections = lireSections(fs.readFileSync(SOURCE, 'utf8'))

// Le routage est indispensable au serveur : sans lui, impossible de savoir
// quelles sections ont été présentées, et donc de distinguer une question non
// posée d'une question laissée vide.
const descriptionSections = sections.map((s) => ({
  cle: s.key,
  titre: s.title ?? null,
  description: s.desc ?? null,
  suite: s.next_key ?? null,
  question_de_routage: s.route_q ?? null,
  routes: s.routes ?? null,
}))

let ordre = 0
const questions = []
for (const s of sections) {
  for (const q of s.questions ?? []) {
    ordre += 1
    const entree = {
      qid: q.id,
      ordre,
      section_cle: s.key,
      section_titre: s.title ?? null,
      question: q.label ?? null,
      type: q.type,
      requise: Boolean(q.required),
    }
    if (q.options?.length) entree.options = q.options
    if (q.scale_min != null) entree.echelle_min = q.scale_min
    if (q.scale_max != null) entree.echelle_max = q.scale_max
    // `affichee_si` est toujours une liste, même à une seule valeur : le serveur
    // n'a ainsi qu'un seul chemin d'évaluation, une appartenance à l'ensemble,
    // plutôt qu'un type variable selon le nombre de valeurs.
    if (q.cond) {
      const valeurs = Array.isArray(q.cond.show_when) ? q.cond.show_when : [q.cond.show_when]
      entree.condition = { depend_de: q.cond.parent, affichee_si: valeurs }
    }
    questions.push(entree)
  }
}

// Garde-fou : un qid en double rendrait les réponses ambiguës, puisque
// `answers` est indexé par qid.
const doublons = questions.map((q) => q.qid).filter((id, i, t) => t.indexOf(id) !== i)
if (doublons.length) throw new Error('qid en double : ' + [...new Set(doublons)].join(', '))

const sortie = {
  format: FORMAT,
  version: VERSION,
  source: 'public/kyc/form.html',
  section_initiale: sections[0]?.key ?? null,
  sections: descriptionSections,
  questions,
}

fs.mkdirSync(path.dirname(CIBLE), { recursive: true })
fs.writeFileSync(CIBLE, JSON.stringify(sortie, null, 2) + '\n', 'utf8')

console.log(`écrit : ${CIBLE}`)
console.log(`  version ${VERSION} (format ${FORMAT})`)
console.log(`  ${descriptionSections.length} sections, ${questions.length} questions`)
console.log(`  dont ${questions.filter((q) => q.condition).length} conditionnelles`)
