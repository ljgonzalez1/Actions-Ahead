/**
 * Texts of the document for assistants, one file per language (the base language of the locale
 * the person works in). Keys and fixed values of the plan file are never translated: they appear
 * inside the texts exactly as they are written in the file.
 */

export interface Limits {
  uid: number;
  lineMin: number;
  lineMax: number;
  stepMax: number;
  tabs: number;
  tabKeyMax: number;
  steps: number;
  lines: number;
  format: number;
}

export interface DocText {
  /** BCP 47 tag of the document */
  language: string;
  titleCreate: string;
  titleUpdate: string;
  generated: (p: { date: string; app: string; plan: string }) => string;
  footer: (p: { app: string }) => string;
  /** «path»: where the plan is uploaded, with the names of the interface in the person's language */
  part0: { heading: string; introCreate: string; introUpdate: (p: { plan: string }) => string; steps: (p: { path: string }) => string[]; dontEdit: string };
  partA: { heading: string; appHeading: string; app: string[]; fileHeading: string; file: string[]; roleHeading: string; roleCreate: string; roleUpdate: string; scope: string[] };
  english: { heading: string; rule: string; details: string[]; tableLabel: string; pairs: Array<[string, string]> };
  partB: {
    heading: string;
    procedureHeading: string;
    procedureCreate: string[];
    procedureUpdate: string[];
    interpretHeading: string;
    interpret: string[];
    structureHeading: string;
    structure: (l: Limits) => string[];
    planHeading: string;
    plan: string[];
    tabsHeading: string;
    tabs: (l: Limits & { icons: string }) => string[];
    linesHeading: string;
    lines: (l: Limits & { priorities: string }) => string[];
    stepsHeading: string;
    steps: (l: Limits) => string[];
    typesHeading: string;
    types: string[];
    requiresHeading: string;
    requires: string[];
    datesHeading: string;
    dates: string[];
    advancedHeading: string;
    advanced: string[];
    seriesLabel: string;
    loopLabel: string;
    stateHeading: string;
    state: string[];
    timelineHeading: string;
    timeline: string[];
    idsHeading: string;
    ids: (l: Limits) => string[];
    notWrittenHeading: string;
    notWritten: string[];
    exampleHeading: string;
    exampleIntro: string;
    exampleLabel: string;
    checklistHeading: string;
    checklist: (l: Limits) => string[];
    /** B.19: the usual mistakes, one by one (edge.ts builds their examples) */
    edgeHeading: string;
    edgeIntro: string;
    goodLabel: string;
    badLabel: string;
    edge: EdgeTexts;
  };
  /**
   * The request, in the person's language (the only part of the document that is not in English).
   * Editing (APP_EDITAR_SECCION_*): C.1 the changes to the tasks, C.2 the changes to the structure (optional).
   */
  partC: {
    headingCreate: string;
    headingUpdate: string;
    noteCreate: string;
    noteUpdate: string;
    start: string;
    end: string;
    empty: string;
    tasksHeading: string;
    structureHeading: string;
    structureNote: string;
    structureEmpty: string;
  };
  partD: {
    headingCreate: string;
    headingUpdate: string;
    reference: (p: { date: string }) => string;
    templateHeading: string;
    currentHeading: string;
    templateText: string;
    currentText: string;
    templateLabel: string;
    currentLabel: string;
    uidsHeading: string;
    uidsText: string;
    uidsLabel: string;
  };
  partE: { heading: string; introCreate: string; introUpdate: string; rulesCreate: (l: Limits) => string[]; rulesUpdate: (l: Limits) => string[] };
  partF: { heading: string; rulesCreate: (l: Limits) => string[]; rulesUpdate: (l: Limits) => string[] };
  /** Texts of the examples (names in the document's language) */
  example: {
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
  };
}

/** Title and explanation of a case of B.19 */
export interface EdgeText {
  title: string;
  text: string;
}

/** Texts of the cases of B.19, with the words their examples use */
export interface EdgeTexts {
  english: EdgeText & { bad: string };
  blockStyle: EdgeText;
  requiresMany: EdgeText;
  requiresOption: EdgeText;
  requiresDecided: EdgeText & { step: string };
  stateEvery: EdgeText;
  stateConsistent: EdgeText;
  stateDecision: EdgeText & { also: string };
  stateBranch: EdgeText;
  stateAt: EdgeText & { implied: string };
  stateBlocked: EdgeText & { reason: string; solved: string };
  goal: EdgeText & { inLine: string; otherLine: string; notKey: string };
  keys: EdgeText & { twice: string; start: string };
  uids: EdgeText & { from: string; short: string; twice: string };
  dates: EdgeText;
  relative: EdgeText;
  range: EdgeText;
  dueDeadline: EdgeText & { soft: string; hard: string };
  waitFields: EdgeText;
  quotes: EdgeText & { colon: string; inner: string; innerBad: string; lines: string };
  notes: EdgeText & { noteTitle: string };
  cycle: EdgeText;
}
