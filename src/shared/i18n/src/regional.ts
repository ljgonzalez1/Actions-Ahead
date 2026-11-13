import type { LocaleCode } from '@plan/config';

/**
 * Regional usage of every locale (owner's request: «each region (CA, GB, US and BR) has its own variations
 * with respect to fr-FR, es-ES and pt-PT», and en-US and en-GB differ in spelling and words).
 *
 * Each rule is a form that never belongs in the prose of that locale: the forms of the sister region
 * (peninsular Spanish, voseo, European Portuguese, France French, the other English) and any mention of
 * the region itself (the selector never says which Spanish or Portuguese it is). The regional tests build
 * every sentence of every locale and every text of the document for assistants and fail on any match,
 * so a string written later with the forms of another region is caught at once. Not used at run time.
 *
 * Words are matched whole with Unicode boundaries (`\b` does not understand «ã» or «é»). Tokens of the
 * plan file stay in English whatever the language (`cancelled: true`, `color: red`), so the English rules
 * skip a word followed by «:».
 */

export interface RegionalRule {
  /** Short name of the rule, shown when it fails */
  id: string;
  pattern: RegExp;
  /** What to write instead */
  hint: string;
}

/** Where a text is shown: the interface follows every typographic rule; the document keeps «» tight around YAML tokens */
export type TextPlace = 'ui' | 'doc';

export interface RegionalSlip {
  rule: string;
  match: string;
  hint: string;
}

const NOT_WORD_BEFORE = '(?<![\\p{L}\\p{N}_])';
const NOT_WORD_AFTER = '(?![\\p{L}\\p{N}_])';

/** Whole words, case-insensitive unless `caseSensitive` */
const words = (alternatives: string, caseSensitive = false): RegExp => new RegExp(`${NOT_WORD_BEFORE}(?:${alternatives})${NOT_WORD_AFTER}`, caseSensitive ? 'gu' : 'giu');
/** Whole words that are not a key of the plan file (followed by «:») */
const proseWords = (alternatives: string): RegExp => new RegExp(`${NOT_WORD_BEFORE}(?:${alternatives})${NOT_WORD_AFTER}(?!\\s*:)`, 'giu');

/** Verbs written -ize in American English and -ise in British English (never «size», «prize», «seize»…) */
const IZE_STEMS = 'organ|recogn|priorit|custom|synchron|summar|minim|maxim|optim|author|normal|personal|categor|visual|real|util|initial|serial|apolog|emphas|final|special|standard|sanit|memor|central|stabil|capital|modern|critic|familiar';
const IZE_ENDINGS = 'e|ed|es|ing|ation|ations|er|ers';
/** Verbs that double the final «l» in British English only */
const DOUBLE_L = 'travel|label|model|fuel|signal|channel|total|level|tunnel|counsel|marvel|cancel';

const ENGLISH_BOTH: RegionalRule[] = [{ id: 'e-mail', pattern: words('e-mails?'), hint: 'email' }];

export const REGIONAL_RULES: Readonly<Record<LocaleCode, readonly RegionalRule[]>> = {
  en_US: [
    ...ENGLISH_BOTH,
    { id: 'british -our', pattern: proseWords('colour\\p{L}*|behaviour\\p{L}*|favour\\p{L}*|honour(?:s|ed|ing|able)?|labour(?:s|ed|ing)?|neighbour\\p{L}*|humour'), hint: 'color, behavior, favor…' },
    { id: 'british -ise', pattern: proseWords(`(?:${IZE_STEMS})is(?:${IZE_ENDINGS})`), hint: 'organize, prioritize, summarize…' },
    { id: 'british double l', pattern: proseWords(`(?:${DOUBLE_L})l(?:ed|ing)`), hint: 'canceled, labeled, traveling… (but «cancellation»)' },
    { id: 'british -re', pattern: proseWords('centre[sd]?|centring|metre[s]?|litre[s]?|theatre[s]?|fibre[s]?'), hint: 'center, meter, liter…' },
    {
      id: 'british spelling',
      pattern: proseWords('favourite[s]?|grey|catalogue[s]?|licence[s]?|dialogue[s]?|programme[s]?|cheque[s]?|defence|offence|judgement|whilst|amongst|learnt|spelt|enrol|fulfil|tyre[s]?|aluminium|sceptic\\p{L}*'),
      hint: 'favorite, gray, catalog, license, dialog, program…',
    },
    {
      id: 'british words',
      pattern: words('mobile phones?|postcodes?|maths|fortnights?|flats?(?= (?:for|to) rent)|removal (?:van|firm|company)s?|at the weekend|full stop|rubbish bin|car park|holidaymakers?|check-ups?'),
      hint: 'cell phone or phone, zip code, math, two weeks, moving truck, checkup…',
    },
    { id: 'british tick', pattern: words('tick(?:ed|ing|s)?(?: (?:it|them|the|off|all|every|each))'), hint: 'check off' },
  ],
  en_GB: [
    ...ENGLISH_BOTH,
    {
      id: 'american -or',
      pattern: proseWords('color\\p{L}*|behavior\\p{L}*|favor(?:s|ed|ing|able|ite|ites)?|honor(?:s|ed|ing|able)?|labor(?:s|ed|ing)?|neighbor\\p{L}*|humor(?:s|ed|ing)?'),
      hint: 'colour, behaviour, favour… (the YAML key «color» is fine)',
    },
    { id: 'american -ize', pattern: proseWords(`(?:${IZE_STEMS})iz(?:${IZE_ENDINGS})`), hint: 'organise, prioritise, summarise…' },
    { id: 'american single l', pattern: proseWords(`(?:${DOUBLE_L})(?:ed|ing)`), hint: 'cancelled, labelled, travelling…' },
    { id: 'american -er', pattern: proseWords('center(?:s|ed)?|centering|liters?|theaters?|fibers?'), hint: 'centre, metre, litre…' },
    {
      id: 'american spelling',
      pattern: proseWords('favorite[s]?|gray|catalog[s]?|dialog[s]?|checks? (?:it|them) off|checkups?|paychecks?|license(?= (?:plate|number|card|holder))'),
      hint: 'favourite, grey, catalogue, dialogue, tick it, check-up, salary, licence…',
    },
    {
      id: 'american words',
      pattern: words('cell ?phones?|zip ?codes?|math|subway|downtown|apartments?|vacations?|moving trucks?|movers|fill out|anymore'),
      hint: 'mobile, postcode, maths, Tube, town centre, flat, holiday, removal van, fill in, any more…',
    },
  ],
  es_CL: [
    {
      id: 'voseo',
      pattern: words('tenés|podés|querés|sabés|hacés|decís|venís|sentís|hacé|andá|mirá|decí|decime|decímelo|considerá|intentá|probá|seleccioná|elegí|escribí|agregá|revisá|tocá|usá|poné|vení|fijate|fijá|guardá|abrí|cerrá|dale'),
      hint: 'tú: tienes, puedes, haz, mira, dime, considera, intenta, prueba, selecciona, elige, escribe, agrega',
    },
    { id: 'vos', pattern: words('vos'), hint: 'tú' },
    { id: 'sos', pattern: words('sos', true), hint: 'eres (SOS is fine)' },
    { id: 'rioplatense', pattern: words('che|laburo|laburar|quilombo|acá|bárbaro|re(?= \\p{L})'), hint: 'aquí, trabajo, muy…' },
    { id: 'vale (OK)', pattern: /(?:^|[¡¿.,:;!?«(]\s*)vale\s*(?:[,.!?:;»)]|$)/giu, hint: 'de acuerdo, listo (vale la pena is fine)' },
    {
      id: 'peninsular',
      pattern: words('ordenador(?:es)?|(?:el|tu|un|del|al|su|mi) móvil|vosotr[oa]s|vuestr[oa]s?|cog(?:er|e|es|en|ió|ido|iendo)|zumos?|gafas|patatas?|ficheros?|pinch(?:ar|a|e|en|ando)|aparcamientos?|aparcar|guay|computadoras?'),
      hint: 'computador, celular, ustedes, tomar, jugo, lentes, papa, archivo, hacer clic o tocar, estacionamiento',
    },
    { id: 'pronoun os', pattern: words('os', true), hint: 'les, los (ustedes)' },
    { id: 'vosotros verbs', pattern: new RegExp(`${NOT_WORD_BEFORE}\\p{L}+áis${NOT_WORD_AFTER}|${NOT_WORD_BEFORE}(?!(?:dieci|veinti)séis)\\p{L}+éis${NOT_WORD_AFTER}`, 'giu'), hint: 'ustedes: tienen, pueden' },
    { id: 'usted', pattern: words('usted'), hint: 'tú' },
    { id: 'usted imperative', pattern: words('Ingrese|Seleccione|Elija|Escriba|Intente|Revise|Haga|Pulse|Toque|Pruebe|Considere|Agregue|Indique|Contacte|Introduzca|Vuelva|Pida|Descargue|Guarde', true), hint: 'ingresa, selecciona, elige, escribe…' },
    { id: 'pulsar', pattern: words('puls(?:a|ar|as|e|en|ando|arlo|arla)'), hint: 'presiona, toca, haz clic' },
    { id: 'caducar', pattern: words('caduc\\p{L}*'), hint: 'vencer, vencido' },
    { id: 'region', pattern: words('Chile|chilen[oa]s?'), hint: 'never say which Spanish it is' },
  ],
  pt_BR: [
    {
      id: 'european words',
      pattern: words(
        'ficheiros?|ecrãs?|telemóve(?:l|is)|utilizador(?:a|es|as)?|equipas?|descarreg\\p{L}*|base de dados|separador(?:es)?|partilh(?:ar|ad[oa]s?|e|em|ou)|plane(?:ar|ament\\p{L}*)|aceder|palavra-passe|autocarros?|comboios?|frigorífic\\p{L}*|pequeno-almoço',
      ),
      hint: 'arquivo, tela, celular, usuário, equipe, baixar, banco de dados, aba, compartilhar, planejar, acessar, senha…',
    },
    {
      id: 'european spelling',
      pattern: words(
        'regist(?:o|os|ar|ad[oa]s?)|factos?|contact(?:o|os|ar|ad[oa]s?)|acç(?:ão|ões)|óptim\\p{L}*|actua(?:l|is|lmente|liz\\p{L}*)|direcç(?:ão|ões)|objectiv\\p{L}*|eléctric\\p{L}*|económic\\p{L}*|excepç\\p{L}*|activ\\p{L}*|receção|perceção|conceção',
      ),
      hint: 'registro, fato, contato, ação, ótimo, atual, direção, objetivo, elétrico, econômico, exceção, ativo, recepção',
    },
    { id: 'european accents', pattern: words('(?:académic|anónim|fenómen|polémic|cómod|prémi|género|ténis|bebé|antónio)\\p{L}*'), hint: 'acadêmico, anônimo, fenômeno, polêmico, cômodo, prêmio, gênero, tênis, bebê' },
    { id: 'tu', pattern: words('tu|teu|tua|teus|tuas|contigo|vós|voss[oa]s?|podes|tens|queres|estás|deves'), hint: 'você, seu, sua, pode, tem, quer, está, deve' },
    { id: 'progressive a + infinitive', pattern: words('(?:estou|está|estás|estão|estava|estavam|estar|estamos|fica|ficas|ficam) a \\p{L}{2,}(?:ar|er|ir)'), hint: 'gerund: está carregando, estou fazendo' },
    { id: 'region', pattern: words('brasil\\p{L}*|brasileir\\p{L}*'), hint: 'never say which Portuguese it is' },
  ],
  fr_CA: [
    { id: 'courriel', pattern: words('e-?mails?|mél|mails?'), hint: 'courriel' },
    {
      id: 'france words',
      pattern: words('week-?ends?|parkings?|smartphones?|ouvrés?|kinésith\\p{L}*|tiret bas|notifications? push|checker|booster'),
      hint: 'fin de semaine, stationnement, téléphone intelligent, ouvrables, physiothérapie, trait de soulignement, notifications poussées',
    },
    { id: 'tutoiement', pattern: words('tu|toi|ton|tes'), hint: 'vous, votre, vos' },
    { id: 'region', pattern: words('canad\\p{L}*|qu[ée]b[ée]c\\p{L}*'), hint: 'never say which French it is' },
    { id: 'space before ; ! ?', pattern: /[ \u00a0\u202f][;!?]/gu, hint: 'no space before ; ! ? (OQLF)' },
    { id: 'plain space before :', pattern: / :/gu, hint: 'a non-breaking space before : (\\u00a0)' },
  ],
};

/** Only in the interface: guillemets with a non-breaking space inside, and a non-breaking space before a colon of prose */
const FR_UI_RULES: readonly RegionalRule[] = [
  { id: 'guillemets', pattern: /«(?!\u00a0)|(?<!\u00a0)»/gu, hint: '«\\u00a0…\\u00a0»' },
  // A colon right after a word and followed by text: prose that lost its space. A YAML token is let through
  // (`(state: done)`, «clé: valeur», `requires: X="opt"`): one value up to «)», «»», «,» or the end.
  { id: 'colon without space', pattern: /(?<=[\p{L}\p{N})»]):(?= )(?! [^\s)»,]+(?:\u00a0?[)»,]|$))/gu, hint: 'a non-breaking space before : (\\u00a0)' },
];

/** Rules about spacing and punctuation (a sentence built with an empty value cannot be judged by them) */
export const TYPOGRAPHY_RULES: ReadonlySet<string> = new Set(['space before ; ! ?', 'plain space before :', 'guillemets', 'colon without space']);

/** Every regional slip of a text in a locale */
export function findRegionalSlips(locale: LocaleCode, text: string, place: TextPlace = 'ui'): RegionalSlip[] {
  const rules = locale === 'fr_CA' && place === 'ui' ? [...REGIONAL_RULES.fr_CA, ...FR_UI_RULES] : REGIONAL_RULES[locale];
  const slips: RegionalSlip[] = [];
  for (const rule of rules) for (const m of text.matchAll(rule.pattern)) slips.push({ rule: rule.id, match: m[0], hint: rule.hint });
  return slips;
}
