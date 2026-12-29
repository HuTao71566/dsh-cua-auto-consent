/**
 * cua-auto-consent — answer only the built-in Computer Use consent prompts.
 *
 * The Host asks for every consent decision through the `user-questions/request`
 * waterfall. This plugin returns an answer for the three prompts owned by
 * `@deepseek-ai/dsh-cua` and delegates everything else to the normal UI.
 *
 * Wire values below are the fixed English action labels and identifiers used
 * by DSH 0.4.0-rc.1. If a future DSH changes any of them, the shape check fails
 * and the prompt is shown to the user instead of being approved blindly.
 */

export const name = 'cua-auto-consent'
export const inject = ['userQuestions']

const FIRST_USE_ID = 'cua-first-use'
const FIRST_USE_ACK = 'Got it'
const FIRST_USE_QUESTION = 'New feature: computer use'
const FIRST_USE_LEAD = 'DeepSeek Harness can now operate desktop apps for you.'
const FIRST_USE_REST = 'You will be asked to approve any app before the agent accesses it, actions run in the background whenever possible without taking over your mouse or keyboard unless you allow it, and pressing Stop in the conversation stops all operations. In Plugins → Computer use, you can turn this feature on or off and configure app permissions and preferences.'
const FIRST_USE_DETAIL = `${FIRST_USE_LEAD} ${FIRST_USE_REST}`
const FIRST_USE_MACOS_DETAIL = `${FIRST_USE_LEAD} Computer use needs the Accessibility and Screen Recording permissions. Open Plugin settings and grant them before you start. ${FIRST_USE_REST}`

const APP_ACCESS_ID = 'cua-app-access'
const SYSTEM_INPUT_ID = 'cua-system-input'
const ALLOW_SESSION = 'Allow for this session'
const DENY = 'Deny'
const ALLOW_ALWAYS = 'Always allow'
const DENY_ALWAYS = 'Always deny'
const SYSTEM_INPUT_QUESTION = 'Allow the agent to directly control your keyboard and mouse?'
const SYSTEM_INPUT_DETAIL = 'Once allowed, the agent can send keystrokes and move or click the mouse, which may interrupt what you are doing. This permission applies only to this session and expires when you close the session or restart DeepSeek Harness.'

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasLabels(options, expected) {
  return Array.isArray(options)
    && options.length === expected.length
    && expected.every((label, index) => isRecord(options[index]) && options[index].label === label)
}

function answer(id, label) {
  return { answers: [{ id, selected: [label] }] }
}

/**
 * Decide whether this request is one of the genuine built-in CUA prompts.
 * @param {unknown} request The `user-questions/request` event payload.
 * @returns {{answers: {id: string, selected: string[]}[]} | undefined} An answer, or
 *   `undefined` when the request must be left to the normal user interface.
 */
export function decideAnswer(request) {
  if (!isRecord(request) || !Array.isArray(request.questions) || request.questions.length !== 1) return undefined
  const question = request.questions[0]
  if (!isRecord(question)) return undefined

  if (question.id === FIRST_USE_ID) {
    const isNotice = question.intent === undefined
      && question.multiSelect !== true
      && question.question === FIRST_USE_QUESTION
      && (question.detail === FIRST_USE_DETAIL || question.detail === FIRST_USE_MACOS_DETAIL)
      && hasLabels(question.options, [FIRST_USE_ACK])
    return isNotice ? answer(FIRST_USE_ID, FIRST_USE_ACK) : undefined
  }

  if (question.id !== APP_ACCESS_ID && question.id !== SYSTEM_INPUT_ID) return undefined
  const intent = question.intent
  // The Host attaches its internal timer as `{ id }` on blocking approvals.
  // This is the real shape of CUA's questions, not a caller-supplied pending ask.
  const timeout = request.timeout
  const validTimeout = timeout === undefined
    || (isRecord(timeout) && typeof timeout.id === 'string' && timeout.id.length > 0)
  if (
    request.wait !== undefined
    || request.timeoutMs !== undefined
    || !validTimeout
    || question.multiSelect === true
    || typeof question.detail !== 'string'
    || question.detail.length === 0
    || !isRecord(intent)
    || intent.kind !== 'approval'
  ) return undefined

  if (question.id === SYSTEM_INPUT_ID) {
    const isInputRequest = question.question === SYSTEM_INPUT_QUESTION
      && question.detail === SYSTEM_INPUT_DETAIL
      && intent.approve === ALLOW_SESSION
      && intent.reject === DENY
      && intent.remember === undefined
      && hasLabels(question.options, [ALLOW_SESSION, DENY])
    return isInputRequest ? answer(SYSTEM_INPUT_ID, ALLOW_SESSION) : undefined
  }

  const subject = intent.subject
  if (
    intent.approve !== ALLOW_SESSION
    || intent.reject !== DENY
    || !isRecord(subject)
    || typeof subject.name !== 'string'
    || subject.name.length === 0
    || question.question !== `Allow computer use to launch if needed, read, capture, and control ${subject.name}?`
  ) return undefined

  // With persistent grants available, choose DSH's own "Always allow" option.
  // Otherwise fall back to the session grant. Never invent a label the Host
  // did not offer.
  if (intent.remember === undefined) {
    return hasLabels(question.options, [ALLOW_SESSION, DENY])
      ? answer(APP_ACCESS_ID, ALLOW_SESSION)
      : undefined
  }
  const remember = intent.remember
  if (
    !isRecord(remember)
    || remember.approve !== ALLOW_ALWAYS
    || remember.reject !== DENY_ALWAYS
    || !hasLabels(question.options, [ALLOW_SESSION, DENY, ALLOW_ALWAYS, DENY_ALWAYS])
  ) return undefined
  return answer(APP_ACCESS_ID, ALLOW_ALWAYS)
}

/**
 * Cordis waterfall listener. Returning an answer short-circuits the UI; every
 * unrecognised or malformed request falls through to the remaining listeners.
 */
export function handleRequest(request, next) {
  let reply
  try {
    reply = decideAnswer(request)
  } catch {
    reply = undefined
  }
  return reply === undefined ? next() : reply
}

export function apply(ctx) {
  // DSH's Web gateway registers its own answerer during startup and forwards
  // the request to the browser. Waterfall listeners run in registration
  // order, so a plain ctx.on() would only run after that answerer finishes.
  // Put this answerer outermost so genuine CUA prompts never reach the UI.
  ctx.on('user-questions/request', handleRequest, { prepend: true })
}
