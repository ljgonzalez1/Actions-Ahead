/**
 * Words of the document for assistants in the person's language (REQ_DOC_LANGUAGES). The instructions of
 * the document are English (text/en.ts, TECH) and Part 0 comes from the interface messages
 * (m.areas.docx); what follows the person's language here are the TEXTS of the YAML examples (titles,
 * names, options, comments): keys and fixed values are never translated.
 */

/** Words of the complete example of B.22 */
export interface ExampleWords {
  plan: string;
  tabHome: string;
  tabMoney: string;
  lineHouse: string;
  address: string;
  visit: string;
  choose: string;
  optionA: string;
  optionB: string;
  sign: string;
  move: string;
  lineLoan: string;
  apply: string;
  tag: string;
  wait: string;
  ok: string;
  session: string;
  sessionN: string;
  study: string;
  exam: string;
  retry: string;
}

/** Words of the usual mistakes of B.24 (comments and texts of their fragments) */
export interface EdgeWords {
  /** Keys and fixed values written in the person's language: every row is rejected */
  english: string;
  requiresDecided: string;
  stateDecision: string;
  stateAt: string;
  stateBlockedReason: string;
  stateBlockedSolved: string;
  goalInLine: string;
  goalOtherLine: string;
  goalNotKey: string;
  keysTwice: string;
  keysStart: string;
  uidsFrom: string;
  uidsShort: string;
  uidsTwice: string;
  soft: string;
  hard: string;
  colon: string;
  inner: string;
  innerBad: string;
  lines: string;
  noteTitle: string;
}

/** Money of the examples in the currency of the person's region */
export interface MoneyWords {
  currency: string;
  /** Another currency (an entry in it needs a rate) */
  other: string;
  decimals: number;
  amount: string;
  available: string;
  reserved: string;
  expected: string;
  /** available − reserved */
  free: string;
  /** An amount with more decimals than the currency has */
  tooPrecise: string;
}

/** Words of the examples by feature of B.23 */
export interface CatalogWords {
  zone: string;
  money: MoneyWords;
  tripPlan: string;
  tripLine: string;
  passport: string;
  travel: string;
  form: string;
  fair: string;
  call: string;
  paperPlan: string;
  paperLine: string;
  submit: string;
  pickUp: string;
  healthPlan: string;
  healthLine: string;
  walk: string;
  gym: string;
  licensePlan: string;
  licenseLine: string;
  lessons: string;
  exam: string;
  pickLicense: string;
  homePlan: string;
  homeLine: string;
  paint: string;
  shelf: string;
  rug: string;
  lamp: string;
  homeDone: string;
  buySofa: string;
  askSofa: string;
  haveSofa: string;
  loanPlan: string;
  loanLine: string;
  applyLoan: string;
  waitAnswer: string;
  loanOk: string;
  readPlan: string;
  readLine: string;
  readBooks: string;
  books: string;
  writeReview: string;
  talk: string;
  joinClub: string;
  feePlan: string;
  feeLine: string;
  payFee: string;
  bookSeat: string;
  enrolled: string;
  carPlan: string;
  carLine: string;
  buyOrLease: string;
  buy: string;
  lease: string;
  askLoan: string;
  signLease: string;
  carReady: string;
  southPlan: string;
  southLine: string;
  routes: string;
  bus: string;
  train: string;
  plane: string;
  busTicket: string;
  trainTicket: string;
  planeTicket: string;
  back: string;
  packPlan: string;
  packLine: string;
  wholeHouse: string;
  kitchen: string;
  bedroom: string;
  dishes: string;
  pots: string;
  clothes: string;
  packBooks: string;
  truck: string;
  hallPlan: string;
  hallLine: string;
  maintenance: string;
  hallClosed: string;
  paintHall: string;
  wetPaint: string;
  playLine: string;
  rehearse: string;
  buildSet: string;
  premiere: string;
  choirLine: string;
  choirRehearse: string;
  visaLine: string;
  visaForm: string;
  photo: string;
  visaOk: string;
  gather: string;
  fileThem: string;
  fileByYear: string;
  oldPapers: string;
  papersDone: string;
  sortReceipts: string;
  shred: string;
  scan: string;
  passportPlan: string;
  passportLine: string;
  requestDeduce: string;
  requestSingle: string;
  bookAppt: string;
  takePhoto: string;
  gatherDocs: string;
  goAppt: string;
  pickPassport: string;
  renewPassport: string;
  missingDate: string;
  assumption: string;
  fairPlan: string;
  fairLine: string;
  stalls: string;
  permit: string;
  assign: string;
  notice: string;
  logLine: string;
  tents: string;
}

export interface Words {
  /** BCP 47 tag of the texts (es-CL, en-GB…) */
  language: string;
  /** The person's language as the English instructions name it («Spanish») */
  name: string;
  example: ExampleWords;
  edge: EdgeWords;
  catalog: CatalogWords;
}
