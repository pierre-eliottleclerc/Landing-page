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

// Une version chargée dans kyc_forms ne se modifie JAMAIS. Toute évolution du
// formulaire impose d'incrémenter ce numéro et de charger une nouvelle version.
const VERSION = 1              // version du contenu du formulaire
const FORMAT = 2               // version du format de description

/**
 * Convention de qid pour les questions créées hors du Google Form.
 *
 * Le préfixe « 9 » seul ne convient pas : six qid authentiques du Google Form
 * commencent déjà par 9 (956551878, 955047488, 957885191, 973745276, 96069716,
 * 926273686). Le préfixe retenu est donc « 99 », inutilisé à ce jour.
 *
 * Quatre qid synthétiques antérieurs à cette convention sont conservés tels
 * quels : ils figurent dans la version 1 déjà chargée en base, et les renommer
 * imposerait une version 2 sans autre bénéfice.
 */
const PREFIXE_SYNTHETIQUE = '99'
const SYNTHETIQUES_HERITES = ['9000010', '9000020', '9000030', '900000001']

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

// --- Garde-fous. Chacun correspond à un défaut déjà rencontré : mieux vaut un
//     export qui échoue qu'une version erronée figée en base. ---

const doublons = questions.map((q) => q.qid).filter((id, i, t) => t.indexOf(id) !== i)
if (doublons.length) throw new Error('qid en double : ' + [...new Set(doublons)].join(', '))

const connus = new Set(questions.map((q) => q.qid))
for (const q of questions) {
  if (q.condition && !connus.has(q.condition.depend_de)) {
    throw new Error(`condition orpheline : ${q.qid} dépend de ${q.condition.depend_de}, inexistant`)
  }
  if (q.condition) {
    const parent = questions.find((x) => x.qid === q.condition.depend_de)
    for (const valeur of q.condition.affichee_si) {
      if (!(parent.options ?? []).includes(valeur)) {
        throw new Error(`condition impossible : ${q.qid} attend « ${valeur} », absent des options de ${parent.qid}`)
      }
    }
    // Règle posée par la conformité : une question conditionnelle n'apparaît que
    // lorsqu'elle est pertinente, elle doit donc être renseignée. Une personne
    // politiquement exposée déclarée sans fonction ni pays n'est pas recevable.
    if (!q.requise) throw new Error(`question conditionnelle non requise : ${q.qid}`)
  }
}

// Une question de routage laissée vide empêcherait le serveur de reconstituer
// le parcours, et le dépôt échouerait.
for (const s of descriptionSections) {
  if (!s.question_de_routage) continue
  const q = questions.find((x) => x.qid === s.question_de_routage)
  if (!q) throw new Error(`routage de ${s.cle} : question ${s.question_de_routage} inexistante`)
  if (!q.requise) throw new Error(`question de routage non requise : ${q.qid} (${s.cle})`)
}

// Toute section doit être atteignable depuis l'entrée, sinon des questions
// seraient décrites sans jamais pouvoir être posées.
const clesConnues = new Set(descriptionSections.map((s) => s.cle))
const atteignables = new Set([sections[0]?.key])
for (let change = true; change; ) {
  change = false
  for (const s of descriptionSections) {
    if (!atteignables.has(s.cle)) continue
    for (const cible of [s.suite, ...Object.values(s.routes ?? {})].filter(Boolean)) {
      if (!clesConnues.has(cible)) throw new Error(`routage de ${s.cle} vers une section inconnue : ${cible}`)
      if (!atteignables.has(cible)) { atteignables.add(cible); change = true }
    }
  }
}
const isolees = descriptionSections.filter((s) => !atteignables.has(s.cle))
if (isolees.length) throw new Error('sections inatteignables : ' + isolees.map((s) => s.cle).join(', '))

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

// Empreinte d'une forme canonique — clés triées, sans espaces — pour comparer
// ce fichier à `select definition from kyc_forms where version = …` sans
// dépendre de la mise en forme ni de l'ordre des clés.
const canonique = (v) =>
  Array.isArray(v) ? v.map(canonique)
    : v && typeof v === 'object'
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonique(v[k])]))
      : v
const empreinte = require('crypto')
  .createHash('sha256')
  .update(JSON.stringify(canonique(sortie)))
  .digest('hex')

const synthetiques = questions.filter(
  (q) => String(q.qid).startsWith(PREFIXE_SYNTHETIQUE) || SYNTHETIQUES_HERITES.includes(String(q.qid))
)

console.log(`écrit : ${CIBLE}`)
console.log(`  version ${VERSION} (format ${FORMAT})`)
console.log(`  ${descriptionSections.length} sections, ${questions.length} questions`)
console.log(`  dont ${questions.filter((q) => q.condition).length} conditionnelles`)
console.log(`  dont ${synthetiques.length} à qid synthétique : ${synthetiques.map((q) => q.qid).join(', ') || '—'}`)
console.log(`  empreinte canonique sha256 : ${empreinte}`)
