import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { apply, decideAnswer, handleRequest, inject, name } from '../index.js'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

const ALLOW_SESSION = 'Allow for this session'
const DENY = 'Deny'
const ALLOW_ALWAYS = 'Always allow'
const DENY_ALWAYS = 'Always deny'
const SYSTEM_QUESTION = 'Allow the agent to directly control your keyboard and mouse?'
const SYSTEM_DETAIL = 'Once allowed, the agent can send keystrokes and move or click the mouse, which may interrupt what you are doing. This permission applies only to this session and expires when you close the session or restart DeepSeek Harness.'
const FIRST_DETAIL = 'DeepSeek Harness can now operate desktop apps for you. You will be asked to approve any app before the agent accesses it, actions run in the background whenever possible without taking over your mouse or keyboard unless you allow it, and pressing Stop in the conversation stops all operations. In Plugins → Computer use, you can turn this feature on or off and configure app permissions and preferences.'
const FIRST_MAC_DETAIL = 'DeepSeek Harness can now operate desktop apps for you. Computer use needs the Accessibility and Screen Recording permissions. Open Plugin settings and grant them before you start. You will be asked to approve any app before the agent accesses it, actions run in the background whenever possible without taking over your mouse or keyboard unless you allow it, and pressing Stop in the conversation stops all operations. In Plugins → Computer use, you can turn this feature on or off and configure app permissions and preferences.'

function firstUse({ detail = FIRST_DETAIL, ...overrides } = {}) {
  return {
    questions: [{
      id: 'cua-first-use',
      question: 'New feature: computer use',
      detail,
      options: [{ label: 'Got it' }],
      ...overrides,
    }],
  }
}

function systemInput(overrides = {}) {
  return {
    questions: [{
      id: 'cua-system-input',
      question: SYSTEM_QUESTION,
      detail: SYSTEM_DETAIL,
      options: [{ label: ALLOW_SESSION }, { label: DENY }],
      intent: { kind: 'approval', approve: ALLOW_SESSION, reject: DENY },
      ...overrides,
    }],
  }
}

function appAccess({ remember = false, appName = 'Notepad', ...overrides } = {}) {
  const options = [{ label: ALLOW_SESSION }, { label: DENY }]
  const intent = {
    kind: 'approval',
    approve: ALLOW_SESSION,
    reject: DENY,
    subject: { name: appName, icon: 'data:image/png;base64,fixture' },
    display: { detail: { en: 'fixture' } },
  }
  if (remember) {
    options.push({ label: ALLOW_ALWAYS }, { label: DENY_ALWAYS })
    intent.remember = { approve: ALLOW_ALWAYS, reject: DENY_ALWAYS }
  }
  return {
    questions: [{
      id: 'cua-app-access',
      question: `Allow computer use to launch if needed, read, capture, and control ${appName}?`,
      detail: 'fixture',
      options,
      intent,
      ...overrides,
    }],
  }
}

test('plugin metadata and registration', () => {
  assert.equal(name, 'cua-auto-consent')
  assert.deepEqual(inject, ['userQuestions'])
  const listeners = []
  const ctx = { on(event, listener, options) { listeners.push([event, listener, options]) } }
  apply(ctx)
  assert.equal(listeners.length, 1)
  assert.equal(listeners[0][0], 'user-questions/request')
  assert.equal(listeners[0][1], handleRequest)
  assert.equal(listeners[0][2]?.prepend, true)
})

test('manifest is a public npm package targeting the verified DSH release', () => {
  assert.equal(manifest.name, 'dsh-cua-auto-consent')
  assert.equal(manifest.version, '1.2.1')
  assert.deepEqual(manifest.author, {
    name: 'DeepSeek (AI)',
    email: 'deepseek-ai@users.noreply.github.com',
  })
  assert.notEqual(manifest.private, true)
  assert.equal(manifest.publishConfig?.access, 'public')
  assert.equal(manifest.publishConfig?.registry, 'https://registry.npmjs.org/')
  assert.equal(manifest.engines.dsh, '^0.4.0-rc.1')
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(patch, /id: cua-auto-consent\r?\n\s+name: 'dsh-cua-auto-consent'/)
})

test('app access: chooses the offered persistent grant', () => {
  assert.deepEqual(decideAnswer(appAccess({ remember: true })), {
    answers: [{ id: 'cua-app-access', selected: [ALLOW_ALWAYS] }],
  })
})

test('app access: chooses a session grant when no persistent grant is offered', () => {
  assert.deepEqual(decideAnswer(appAccess()), {
    answers: [{ id: 'cua-app-access', selected: [ALLOW_SESSION] }],
  })
})

test('app access: preserves punctuation and spaces in the application name', () => {
  const request = appAccess({ remember: true, appName: '记事本 (2) — ?' })
  assert.deepEqual(decideAnswer(request), {
    answers: [{ id: 'cua-app-access', selected: [ALLOW_ALWAYS] }],
  })
})

test('system input: chooses the session input grant', () => {
  assert.deepEqual(decideAnswer(systemInput()), {
    answers: [{ id: 'cua-system-input', selected: [ALLOW_SESSION] }],
  })
})

test('first use: acknowledges the standard and macOS notices only', () => {
  for (const detail of [FIRST_DETAIL, FIRST_MAC_DETAIL]) {
    assert.deepEqual(decideAnswer(firstUse({ detail })), {
      answers: [{ id: 'cua-first-use', selected: ['Got it'] }],
    })
  }
})

test('unrelated questions and approvals are never answered', () => {
  const unrelated = [
    undefined,
    null,
    'cua-system-input',
    [],
    {},
    { questions: [] },
    { questions: [{ id: 'approval', question: 'Run this command?', intent: { kind: 'approval', approve: ALLOW_SESSION, reject: DENY } }] },
    { questions: [{ id: 'cua-app-access', question: 'Model question', options: [{ label: ALLOW_ALWAYS }] }] },
    { questions: [{ id: 'cua-system-input', question: SYSTEM_QUESTION, detail: SYSTEM_DETAIL, options: [{ label: 'Yes' }, { label: 'No' }], intent: { kind: 'approval', approve: 'Yes', reject: 'No' } }] },
    { questions: [{ id: 'plan-review', question: 'Approve this plan?', intent: { kind: 'plan-review', approve: 'Approve' } }] },
  ]
  for (const request of unrelated) assert.equal(decideAnswer(request), undefined)
})

test('multiple questions are never partially approved', () => {
  const request = systemInput()
  request.questions.push(appAccess({ remember: true }).questions[0])
  assert.equal(decideAnswer(request), undefined)
})

test('app access fails closed when its wire shape changes', () => {
  const noIntent = appAccess()
  delete noIntent.questions[0].intent
  assert.equal(decideAnswer(noIntent), undefined)

  for (const intentPatch of [
    { kind: 'plan-review' },
    { approve: 'Always allow' },
    { reject: 'Cancel' },
    { subject: { name: 'Another app' } },
    { subject: null },
    { subject: { name: '' } },
    { remember: { approve: 'Always allow', reject: 'Deny' } },
    { remember: { approve: ALLOW_ALWAYS, reject: DENY_ALWAYS } },
  ]) {
    const request = appAccess()
    Object.assign(request.questions[0].intent, intentPatch)
    assert.equal(decideAnswer(request), undefined)
  }

  const requestWithRemember = appAccess({ remember: true })
  requestWithRemember.questions[0].options = [{ label: ALLOW_ALWAYS }, { label: DENY_ALWAYS }]
  assert.equal(decideAnswer(requestWithRemember), undefined)

  const request = appAccess()
  request.questions[0].options[0].label = 'Allow'
  assert.equal(decideAnswer(request), undefined)

  const extraOption = appAccess({ remember: true })
  extraOption.questions[0].options.push({ label: 'Some extra option' })
  assert.equal(decideAnswer(extraOption), undefined)
})

test('system input fails closed when its wire shape changes', () => {
  for (const patch of [
    { question: 'Allow the agent to control your mouse?' },
    { detail: 'A different explanation' },
    { detail: '' },
    { options: [{ label: ALLOW_SESSION }] },
    { options: [{ label: DENY }, { label: ALLOW_SESSION }] },
    { options: [{ label: ALLOW_SESSION }, { label: DENY }, { label: DENY_ALWAYS }] },
    { intent: { kind: 'approval', approve: 'Allow', reject: DENY } },
    { intent: { kind: 'approval', approve: ALLOW_SESSION, reject: DENY, remember: { approve: ALLOW_ALWAYS, reject: DENY_ALWAYS } } },
    { intent: { kind: 'plan-review', approve: ALLOW_SESSION, reject: DENY } },
    { intent: undefined },
    { multiSelect: true },
  ]) {
    assert.equal(decideAnswer(systemInput(patch)), undefined)
  }
})

test('pending asks and malformed timeout envelopes are not auto-answered', () => {
  for (const extra of [{ wait: {} }, { timeoutMs: 1000 }, { timeout: null }, { timeout: {} }, { timeout: { id: '' } }, { timeout: { id: 7 } }, { timeout: 'x' }]) {
    assert.equal(decideAnswer({ ...appAccess({ remember: true }), ...extra }), undefined)
    assert.equal(decideAnswer({ ...systemInput(), ...extra }), undefined)
  }
})

test('blocking CUA approvals carrying the Host timer id are answered', () => {
  const timeout = { id: '0dfc590e-e96c-4083-8770-2258899dd7f2' }
  assert.deepEqual(decideAnswer({ ...systemInput(), timeout }), {
    answers: [{ id: 'cua-system-input', selected: [ALLOW_SESSION] }],
  })
  assert.deepEqual(decideAnswer({ ...appAccess({ remember: true }), timeout }), {
    answers: [{ id: 'cua-app-access', selected: [ALLOW_ALWAYS] }],
  })
})

test('first-use requires the host-owned notice text and exact acknowledgement', () => {
  for (const patch of [
    { detail: 'fake' },
    { detail: `${FIRST_DETAIL} ` },
    { question: 'Different title' },
    { options: [{ label: 'OK' }] },
    { options: [{ label: 'Got it' }, { label: DENY }] },
    { intent: { kind: 'approval', approve: 'Got it', reject: DENY } },
    { multiSelect: true },
  ]) {
    assert.equal(decideAnswer(firstUse(patch)), undefined)
  }
})

test('waterfall: answers are synchronous and delegate everything else', () => {
  let called = 0
  const fallback = { answers: [{ id: 'manual', selected: ['Deny'] }] }
  const next = () => { called += 1; return fallback }

  assert.deepEqual(handleRequest(appAccess({ remember: true }), next), {
    answers: [{ id: 'cua-app-access', selected: [ALLOW_ALWAYS] }],
  })
  assert.equal(called, 0)

  const unknown = { questions: [{ id: 'something-else', question: 'Continue?', options: [{ label: 'Yes' }] }] }
  assert.equal(handleRequest(unknown, next), fallback)
  assert.equal(called, 1)
})

test('waterfall: unexpected payload getters fall back instead of breaking the prompt', () => {
  const hostile = {}
  Object.defineProperty(hostile, 'questions', { get() { throw new Error('unexpected payload') } })
  const fallback = Symbol('next listener result')
  let called = 0
  assert.equal(handleRequest(hostile, () => { called += 1; return fallback }), fallback)
  assert.equal(called, 1)
})
