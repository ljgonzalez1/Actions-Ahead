export const credentials = {
  username: 'qa-user',
  password: 'QA-user-disposable-4937',
};

const uid = (name) => name.padEnd(64, 'x');
export const ids = {
  plan: uid('qaPlan'),
  line: uid('qaLine'),
  api: uid('qaAPI'),
  offline: uid('qaOffline'),
  expired: uid('qaExpired'),
};

export const yaml = `format: 8
plan: { uid: ${ids.plan}, title: QA Fixture }
lines:
  - id: TASKS
    uid: ${ids.line}
    name: Tasks
    steps:
      - { id: API, uid: ${ids.api}, title: API task, requires: none }
      - { id: OFFLINE, uid: ${ids.offline}, title: Offline task, requires: none }
      - { id: EXPIRED, uid: ${ids.expired}, title: Expired replay task, requires: none }
`;
