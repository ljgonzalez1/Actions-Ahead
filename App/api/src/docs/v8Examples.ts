import { FORMAT_VERSION, UID_LENGTH } from '@plan/config';
import type { PartFile } from '@plan/core/file';
import type { DocText } from './text/types.ts';

const sampleUid = (text: string) => text.repeat(Math.ceil(UID_LENGTH / text.length)).slice(0, UID_LENGTH);
const quoted = (text: string) => JSON.stringify(text);

/** A small split delivery with a line continuing by UID and a reference crossing the parts. */
export function exampleParts(locale: DocText, base: string): PartFile[] {
  const example = locale.example;
  const planUid = sampleUid('SamplePartPlan8');
  const lineUid = sampleUid('SamplePartLine8');
  const entries = [
    { uid: sampleUid('SamplePartVisit8'), id: 'HOU_VISIT', title: example.visit },
    { uid: sampleUid('SamplePartMove8'), id: 'HOU_MOVE', title: example.move, type: 'milestone', requires: 'HOU_VISIT' },
  ];
  return entries.map((entry, index) => {
    const name = `${base}.part${index + 1}.yaml`;
    const envelope = JSON.stringify({ format: FORMAT_VERSION, plan_uid: planUid, delivery: 'ExampleDelivery8', base, index: index + 1, total: entries.length, declarations: 1 });
    return { name, text: `# ${name}
format: ${FORMAT_VERSION}
part: ${envelope}
plan: { uid: ${planUid}, title: ${quoted(example.plan)}, start: 2027-03-01 }
lines:
  - uid: ${lineUid}
    id: HOU
    name: ${quoted(example.lineHouse)}
    goal: HOU_MOVE
    steps:
      - ${JSON.stringify(entry)}
end_part: ${envelope}
` };
  });
}

/** A complete fixture for the v8 fields that don't fit in the main example. */
export function exampleV8Plan(locale: DocText): string {
  const example = locale.example;
  const uid = (key: string) => sampleUid(`V8Demo${key}`);
  return `format: ${FORMAT_VERSION}
plan:
  uid: ${uid('Plan')}
  title: ${quoted(example.plan)}
  timezone: America/Santiago
  start: 2027-03-01
  workdays: [mon, tue, wed, thu, fri]
  holidays: [2027-03-05]
lines:
  - uid: ${uid('Line')}
    id: PRO
    name: ${quoted(example.lineHouse)}
    goal: PRO_GROUP
    steps:
      - uid: ${uid('Group')}
        id: PRO_GROUP
        type: milestone
        title: ${quoted(example.move)}
        group: { container: true }
      - uid: ${uid('Subgroup')}
        id: PRO_SUB
        type: milestone
        title: ${quoted(example.tabHome)}
        group: { container: true, parent: ${uid('Group')}, order: 0 }
      - uid: ${uid('Decision')}
        id: PRO_CHOOSE
        type: decision
        title: ${quoted(example.choose)}
        options: [${quoted(example.optionA)}, ${quoted(example.optionB)}, ${quoted(example.visit)}]
        decision_mode: many
        state: { decision: { confirmed: [${quoted(example.optionA)}, ${quoted(example.optionB)}], discarded: [${quoted(example.visit)}] } }
        group: { parent: ${uid('Subgroup')}, order: 0 }
      - uid: ${uid('Training')}
        id: PRO_TRAIN
        title: ${quoted(example.session)}
        date: 2027-03-08 18:00
        repeat:
          times: 7
          successes: 5
          every: 1 d
          chained: false
          timezone: America/Santiago
          title: ${quoted(example.sessionN)}
          closes: 2027-03-15
          occurrences:
            - { n: 2, date: '2027-03-09 19:00' }
            - { n: 3, state: { phase: cancelled } }
      - uid: ${uid('Quantity')}
        id: PRO_ITEMS
        title: ${quoted(example.apply)}
        quantity: { unit: forms, target: '10', collected: '6' }
      - uid: ${uid('Funds')}
        id: PRO_FUND
        title: ${quoted(example.lineLoan)}
        funds: { currency: CLP, total: '5000', reserved: '750', paid: '1000' }
      - uid: ${uid('Order')}
        id: PRO_ORDER
        title: ${quoted(example.sign)}
        requires: none
        amounts:
          mode: all
          items:
            - { source: ${uid('Quantity')}, metric: collected, unit: forms, minimum: '5' }
            - { source: ${uid('Funds')}, metric: paid, unit: CLP, minimum: '1000' }
        group: { parent: ${uid('Subgroup')}, order: 1 }
      - uid: ${uid('Wait')}
        id: PRO_WAIT
        type: wait
        title: ${quoted(example.wait)}
        requires: PRO_ORDER
        auto_complete: PRO_ORDER.done + 5 bd
        group: { parent: ${uid('Subgroup')}, order: 2 }
      - uid: ${uid('GateA')}
        id: PRO_SITE_A
        title: ${quoted(example.visit)}
        date: { from: '2027-03-06 10:00', to: '2027-03-06 12:00' }
        gate: { mode: scheduled, exclusive: site, targets: [${uid('Order')}], reason: ${quoted(example.visit)} }
      - uid: ${uid('GateB')}
        id: PRO_SITE_B
        title: ${quoted(example.optionB)}
        gate: { mode: doing, exclusive: site }
        state: pending
`;
}
