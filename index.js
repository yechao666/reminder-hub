/**
 * Reminder hub — Host half.
 *
 * Owns reminder phrases per Session and periodic reminders, and injects
 * reminder messages into the Session that set the timer:
 *
 * - The phrase list is per Session: adding, removing, or editing phrases in
 *   one conversation never shows up in another conversation.
 * - `inject` delivers one reminder phrase now. The message is a user-role
 *   notice whose source is `{ kind: 'reminder-hub', form: 'notice' }`, so the
 *   Chat renders it as an injected context row (the same shape a background
 *   task completion notice uses). An idle Agent is woken with `followup()`,
 *   a running Agent receives the reminder as steering input.
 * - `timer.set` / `timer.clear` arm or clear a fixed periodic reminder for one
 *   phrase in one Session: every n minutes that exact phrase is delivered to
 *   that Session.
 * - `schedule` / `unschedule` arm or clear the Session's rotating reminder:
 *   every n minutes the next saved phrase from that Session's list is
 *   delivered to that Session.
 * - A periodic delivery always targets the Session that owns the timer, not
 *   whichever conversation happens to be open when it fires. A periodic
 *   reminder is only delivered while that Session's Agent is running: when
 *   the Agent is absent or idle, that round is skipped. The clock still
 *   advances to the next interval, so skipped reminders are not queued or
 *   replayed when the Session becomes active later. Manual injection (the
 *   row's send button) still works against an idle Agent and wakes it.
 *
 * State is persisted at `$DSH_HOME/reminder-hub/state.json` (version 3:
 * per-session phrase list, rotation, and fixed timers) and restored on
 * activation; version 1/2 states are migrated on load.
 *
 * The Client half talks to this plugin over a fenced web route whose envelope
 * matches the generic `client-connection` RPC, so no Remote schema is needed.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

export const name = 'reminder-hub'
export const inject = ['connection', 'webServer', 'agents', 'sessions', 'tools']

const CHANNEL = '/reminder-hub'
const TOPIC_PREFIX = 'reminder-hub'
const TICK_MS = 5_000
const MAX_PHRASES = 50
const MAX_TEXT_LENGTH = 500
const MAX_MINUTES = 1440
const RPC_BODY_LIMIT = 64 * 1024
const INVALID_RPC_ID = 'invalid-request'
const ENDPOINT_SEGMENT = /^[A-Za-z0-9_$.-]+$/
const REMINDER_PREFIX = '【提醒】'

/**
 * Extract the endpoint segment after the channel prefix, matching the generic
 * Connection RPC shape used by the Client half.
 * @param {string} pathname - request pathname.
 * @returns {string | undefined} endpoint name, or undefined when malformed.
 */
function endpointFromPath(pathname) {
  if (!pathname.startsWith(`${CHANNEL}/`)) return undefined
  const endpoint = pathname.slice(CHANNEL.length + 1)
  if (endpoint === '' || endpoint.split('/').some(seg => seg === '' || seg === '.' || seg === '..' || !ENDPOINT_SEGMENT.test(seg))) {
    return undefined
  }
  return endpoint
}

/**
 * Buffer a small JSON request body with a hard size bound.
 * @param {import('node:http').IncomingMessage} req - incoming request.
 * @returns {Promise<unknown>} parsed JSON, or undefined for an empty body.
 */
async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > RPC_BODY_LIMIT) {
      const error = new Error('request body too large')
      error.code = 'body-too-large'
      throw error
    }
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text === '') return undefined
  return JSON.parse(text)
}

/**
 * Write one JSON response with a Connection server-response envelope.
 * @param {import('node:http').ServerResponse} res - response sink.
 * @param {number} status - HTTP status.
 * @param {unknown} body - JSON body.
 * @returns {void}
 */
function writeJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) })
  res.end(text)
}

function failure(code, message) {
  return { ok: false, error: { code: `${TOPIC_PREFIX}/${code}`, message, details: {} } }
}

function statePath() {
  const home = process.env.DSH_HOME !== undefined && process.env.DSH_HOME !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
  return join(home, 'reminder-hub', 'state.json')
}

function defaultPhrases() {
  return [
    { id: randomUUID(), text: '继续推进当前任务，保持节奏。' },
    { id: randomUUID(), text: '检查一下当前进度，继续下一步。' },
    { id: randomUUID(), text: '记得保存并验证刚才的改动。' },
  ]
}

function defaultState() {
  return { version: 3, sessions: {} }
}

/**
 * Validate a stored phrase list.
 * @param {unknown} raw - stored value.
 * @returns {{ id: string, text: string }[] | null} normalized phrases, or null when not an array.
 */
function normalizePhrases(raw) {
  if (!Array.isArray(raw)) return null
  return raw
    .filter(item => item !== null && typeof item === 'object'
      && typeof item.id === 'string' && item.id !== ''
      && typeof item.text === 'string' && item.text.trim() !== '')
    .map(item => ({ id: item.id, text: item.text.trim() }))
}

function clonePhrases(phrases) {
  return phrases.map(item => ({ id: item.id, text: item.text }))
}

/**
 * Validate one stored timer record.
 * @param {unknown} raw - stored value.
 * @returns {{ minutes: number, nextAt: number } | undefined} valid timer, or undefined.
 */
function normalizeTimer(raw) {
  if (raw === null || typeof raw !== 'object') return undefined
  const minutes = Number(raw.minutes)
  const nextAt = Number(raw.nextAt)
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) return undefined
  if (!Number.isFinite(nextAt)) return undefined
  return { minutes, nextAt }
}

/**
 * Validate one stored rotating-schedule record.
 * @param {unknown} raw - stored value.
 * @returns {{ minutes: number, nextAt: number, phraseIndex: number } | undefined} valid rotation, or undefined.
 */
function normalizeRotation(raw) {
  const timer = normalizeTimer(raw)
  if (timer === undefined) return undefined
  const phraseIndex = raw !== null && typeof raw === 'object'
    && Number.isInteger(raw.phraseIndex) && raw.phraseIndex >= 0
    ? raw.phraseIndex
    : 0
  return { minutes: timer.minutes, nextAt: timer.nextAt, phraseIndex }
}

/**
 * Validate a stored fixed-timer table against the session's surviving phrases.
 * @param {unknown} raw - stored value.
 * @param {Set<string>} knownPhraseIds - phrase ids present in the session.
 * @returns {Record<string, { minutes: number, nextAt: number }>} validated table.
 */
function normalizeFixed(raw, knownPhraseIds) {
  const fixed = {}
  if (raw === null || typeof raw !== 'object') return fixed
  for (const [phraseId, entry] of Object.entries(raw)) {
    if (!knownPhraseIds.has(phraseId)) continue
    const timer = normalizeTimer(entry)
    if (timer === undefined) continue
    fixed[phraseId] = timer
  }
  return fixed
}

function loadState() {
  try {
    const path = statePath()
    if (!existsSync(path)) return defaultState()
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    if (parsed === null || typeof parsed !== 'object') return defaultState()
    const legacyPhrases = normalizePhrases(parsed.phrases) ?? defaultPhrases()
    const sessions = {}
    const put = (sessionId, phrases, rotation, fixed) => {
      sessions[sessionId] = {
        phrases,
        ...(rotation === undefined ? {} : { rotation }),
        ...(Object.keys(fixed).length === 0 ? {} : { fixed }),
      }
    }
    if (parsed.sessions !== null && typeof parsed.sessions === 'object') {
      for (const [sessionId, entry] of Object.entries(parsed.sessions)) {
        if (typeof sessionId !== 'string' || sessionId === '') continue
        if (entry === null || typeof entry !== 'object') continue
        const storedEntryPhrases = normalizePhrases(entry.phrases)
        // Version 3 owns a phrase list per session. Version 2 stored one
        // global list; copy it into every session that had timers.
        const phrases = storedEntryPhrases !== null
          ? storedEntryPhrases
          : parsed.version === 3 ? [] : clonePhrases(legacyPhrases)
        const knownPhraseIds = new Set(phrases.map(item => item.id))
        put(sessionId, phrases, normalizeRotation(entry.rotation), normalizeFixed(entry.fixed, knownPhraseIds))
      }
    } else if (parsed.schedules !== null && typeof parsed.schedules === 'object') {
      // Version 1 layout: one schedule per session, optionally pinned to a phrase.
      const legacyPhraseIds = new Set(legacyPhrases.map(item => item.id))
      for (const [sessionId, schedule] of Object.entries(parsed.schedules)) {
        if (typeof sessionId !== 'string' || sessionId === '') continue
        if (schedule === null || typeof schedule !== 'object') continue
        const timer = normalizeTimer(schedule)
        let rotation
        let fixed = {}
        if (timer !== undefined) {
          const rawPhraseId = typeof schedule.phraseId === 'string' && schedule.phraseId !== ''
            ? schedule.phraseId
            : undefined
          if (rawPhraseId !== undefined) {
            // A pinned phrase that no longer exists drops its stale schedule,
            // but the session still keeps its migrated phrase list.
            if (legacyPhraseIds.has(rawPhraseId)) fixed = { [rawPhraseId]: timer }
          } else {
            rotation = normalizeRotation(schedule)
          }
        }
        put(sessionId, clonePhrases(legacyPhrases), rotation, fixed)
      }
    }
    return { version: 3, sessions }
  } catch {
    return defaultState()
  }
}

function saveState(state) {
  const path = statePath()
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, JSON.stringify(state, null, 2), 'utf8')
  renameSync(temporary, path)
}

function cleanText(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text === '' || text.length > MAX_TEXT_LENGTH) return null
  return text
}

function cleanMinutes(value) {
  const minutes = Number(value)
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= MAX_MINUTES ? minutes : null
}

function cleanSessionId(value) {
  return typeof value === 'string' && value !== '' ? value : null
}

/**
 * Build one reminder user message. The source carries a plugin-owned kind and
 * the `notice` presentation form, so Chat shows a collapsed injection row with
 * a one-line summary.
 * @param {string} text - reminder phrase.
 * @returns {object} frozen user message.
 */
function reminderMessage(text) {
  const summary = text.length > 119 ? `${text.slice(0, 118)}…` : text
  // Tell the model this is a scheduled/configured reminder, not a fresh task.
  const body = `${REMINDER_PREFIX}${text}`
  return createUserMessage({
    content: [{ type: 'text', text: body }],
    source: { kind: 'reminder-hub', form: 'notice', summary },
  })
}

export function apply(ctx, config) {
  const state = loadState()
  let timer = null
  let ticking = false
  let deliverySeq = 0
  // Recent in-memory delivery marker per session, used by the client toast.
  const lastDeliveries = new Map()

  const persist = () => {
    try {
      saveState(state)
    } catch (error) {
      ctx.logger?.warn?.(`reminder-hub: could not persist state: ${String(error)}`)
    }
  }

  const deliver = async (sessionId, text) => {
    const agent = ctx.agents.get(sessionId)
    if (agent === undefined) return false
    const message = reminderMessage(text)
    if (agent.status === 'idle') agent.followup(message)
    else agent.steer(message)
    try {
      await ctx.sessions.flush(agent.session)
    } catch (error) {
      ctx.logger?.warn?.(`reminder-hub: session flush failed after reminder: ${String(error)}`)
    }
    deliverySeq += 1
    lastDeliveries.set(sessionId, { seq: deliverySeq, at: Date.now(), text })
    return true
  }

  const entryOf = (sessionId) => state.sessions[sessionId]

  /**
   * Return the session's record, seeding an independent default phrase list the
   * first time a session is touched.
   * @param {string} sessionId - session id.
   * @returns {object} session record.
   */
  const ensureSession = (sessionId) => {
    let entry = state.sessions[sessionId]
    if (entry === undefined) {
      entry = { phrases: defaultPhrases() }
      state.sessions[sessionId] = entry
      persist()
    }
    return entry
  }

  const rotationView = (sessionId) => {
    const rotation = entryOf(sessionId)?.rotation
    return rotation === undefined ? null : { minutes: rotation.minutes, nextAt: rotation.nextAt }
  }
  const timersView = (sessionId) => {
    const fixed = entryOf(sessionId)?.fixed ?? {}
    return Object.entries(fixed).map(([phraseId, timerEntry]) => ({
      phraseId,
      minutes: timerEntry.minutes,
      nextAt: timerEntry.nextAt,
    }))
  }
  const sessionState = (sessionId) => {
    const entry = ensureSession(sessionId)
    return {
      phrases: entry.phrases,
      rotation: rotationView(sessionId),
      timers: timersView(sessionId),
      lastDelivery: lastDeliveries.get(sessionId) ?? null,
    }
  }

  const tick = async () => {
    if (ticking) return
    ticking = true
    try {
      const now = Date.now()
      let changed = false
      for (const [sessionId, entry] of Object.entries(state.sessions)) {
        const phrases = Array.isArray(entry.phrases) ? entry.phrases : []
        if (entry.rotation !== undefined && entry.rotation.nextAt <= now) {
          const rotation = entry.rotation
          if (phrases.length > 0) {
            const agent = ctx.agents.get(sessionId)
            if (agent !== undefined && agent.status === 'running') {
              const phrase = phrases[rotation.phraseIndex % phrases.length]
              let delivered = false
              try {
                delivered = await deliver(sessionId, phrase.text)
              } catch (error) {
                ctx.logger?.warn?.(`reminder-hub: periodic delivery failed: ${String(error)}`)
              }
              if (delivered) rotation.phraseIndex = (rotation.phraseIndex + 1) % phrases.length
            }
          }
          // Skipped rounds are dropped: the timer moves on to the next interval
          // instead of queuing a catch-up reminder.
          rotation.nextAt = now + rotation.minutes * 60_000
          changed = true
        }
        if (entry.fixed !== undefined) {
          for (const [phraseId, timerEntry] of Object.entries(entry.fixed)) {
            if (timerEntry.nextAt > now) continue
            const phrase = phrases.find(item => item.id === phraseId)
            if (phrase === undefined) {
              delete entry.fixed[phraseId]
              changed = true
              continue
            }
            const agent = ctx.agents.get(sessionId)
            if (agent !== undefined && agent.status === 'running') {
              try {
                await deliver(sessionId, phrase.text)
              } catch (error) {
                ctx.logger?.warn?.(`reminder-hub: fixed reminder delivery failed: ${String(error)}`)
              }
            }
            // Due tick always moves to the next interval, whether or not the
            // Session was running, so idle time does not accumulate reminders.
            timerEntry.nextAt = now + timerEntry.minutes * 60_000
            changed = true
          }
          if (Object.keys(entry.fixed).length === 0) delete entry.fixed
        }
      }
      if (changed) persist()
    } finally {
      ticking = false
    }
  }

  const armTimer = () => {
    if (timer !== null) return
    timer = setInterval(() => { void tick() }, TICK_MS)
    if (typeof timer.unref === 'function') timer.unref()
  }

  ctx.effect(() => {
    armTimer()
    return () => {
      if (timer !== null) clearInterval(timer)
      timer = null
    }
  }, 'reminder-hub: periodic ticker')

  persist()

  const handle = async (endpoint, payload) => {
    const input = payload !== null && typeof payload === 'object' ? payload : {}
    switch (endpoint) {
      case 'state': {
        const sessionId = cleanSessionId(input.sessionId)
        if (sessionId === null) return failure('bad-request', '缺少会话标识。')
        return { ok: true, value: sessionState(sessionId) }
      }
      case 'add': {
        const sessionId = cleanSessionId(input.sessionId)
        if (sessionId === null) return failure('bad-request', '缺少会话标识。')
        const text = cleanText(input.text)
        if (text === null) return failure('bad-request', `提醒语需为 1–${MAX_TEXT_LENGTH} 个字符。`)
        const entry = ensureSession(sessionId)
        let created = false
        if (!entry.phrases.some(item => item.text === text)) {
          if (entry.phrases.length >= MAX_PHRASES) {
            return failure('too-many', `最多保存 ${MAX_PHRASES} 条提醒语。`)
          }
          entry.phrases.push({ id: randomUUID(), text })
          created = true
          persist()
        }
        const value = sessionState(sessionId)
        value.created = created
        return { ok: true, value }
      }
      case 'remove': {
        const sessionId = cleanSessionId(input.sessionId)
        if (sessionId === null) return failure('bad-request', '缺少会话标识。')
        const id = typeof input.id === 'string' ? input.id : ''
        const entry = ensureSession(sessionId)
        const index = entry.phrases.findIndex(item => item.id === id)
        const phrase = index >= 0 ? entry.phrases[index] : undefined
        // Capture what undo needs before the phrase and its timer are dropped.
        let removed = null
        if (phrase !== undefined) {
          removed = {
            phrase: { id: phrase.id, text: phrase.text },
            index,
            timers: entry.fixed !== undefined && entry.fixed[id] !== undefined
              ? [{ sessionId, minutes: entry.fixed[id].minutes }]
              : [],
            rotations: [],
          }
        }
        entry.phrases = entry.phrases.filter(item => item.id !== id)
        let changed = phrase !== undefined
        if (entry.fixed !== undefined && entry.fixed[id] !== undefined) {
          delete entry.fixed[id]
          if (Object.keys(entry.fixed).length === 0) delete entry.fixed
          changed = true
        }
        if (entry.phrases.length === 0 && entry.rotation !== undefined) {
          if (removed !== null) {
            removed.rotations.push({
              sessionId,
              minutes: entry.rotation.minutes,
              nextAt: entry.rotation.nextAt,
              phraseIndex: entry.rotation.phraseIndex,
            })
          }
          delete entry.rotation
          changed = true
        }
        if (changed) persist()
        const value = sessionState(sessionId)
        if (removed !== null) value.removed = removed
        return { ok: true, value }
      }
      case 'restore': {
        const sessionId = cleanSessionId(input.sessionId)
        if (sessionId === null) return failure('bad-request', '缺少会话标识。')
        const removed = input.removed
        if (removed === null || typeof removed !== 'object') return failure('bad-request', '缺少可恢复的数据。')
        const rawPhrase = removed.phrase
        const id = rawPhrase !== null && typeof rawPhrase === 'object' && typeof rawPhrase.id === 'string' && rawPhrase.id !== ''
          ? rawPhrase.id
          : null
        const text = rawPhrase !== null && typeof rawPhrase === 'object' ? cleanText(rawPhrase.text) : null
        if (id === null || text === null) return failure('bad-request', '提醒语数据不合法。')
        const entry = ensureSession(sessionId)
        if (!entry.phrases.some(item => item.id === id) && !entry.phrases.some(item => item.text === text)) {
          if (entry.phrases.length >= MAX_PHRASES) {
            return failure('too-many', `最多保存 ${MAX_PHRASES} 条提醒语。`)
          }
          const index = Number.isInteger(removed.index)
            ? Math.max(0, Math.min(entry.phrases.length, removed.index))
            : entry.phrases.length
          entry.phrases.splice(index, 0, { id, text })
        }
        if (Array.isArray(removed.timers)) {
          for (const item of removed.timers) {
            const minutes = item !== null && typeof item === 'object' ? cleanMinutes(item.minutes) : null
            if (minutes === null) continue
            entry.fixed = entry.fixed ?? {}
            if (entry.fixed[id] === undefined) {
              entry.fixed[id] = { minutes, nextAt: Date.now() + minutes * 60_000 }
            }
          }
        }
        if (Array.isArray(removed.rotations)) {
          for (const item of removed.rotations) {
            const minutes = item !== null && typeof item === 'object' ? cleanMinutes(item.minutes) : null
            const nextAt = item !== null && typeof item === 'object' ? Number(item.nextAt) : NaN
            if (minutes === null || !Number.isFinite(nextAt)) continue
            if (entry.rotation === undefined) {
              entry.rotation = {
                minutes,
                nextAt,
                phraseIndex: Number.isInteger(item.phraseIndex) && item.phraseIndex >= 0 ? item.phraseIndex : 0,
              }
            }
          }
        }
        persist()
        return { ok: true, value: sessionState(sessionId) }
      }
      case 'inject': {
        const sessionId = cleanSessionId(input.sessionId)
        if (sessionId === null) return failure('bad-request', '缺少会话标识。')
        const entry = ensureSession(sessionId)
        const phrase = typeof input.phraseId === 'string'
          ? entry.phrases.find(item => item.id === input.phraseId)
          : undefined
        const text = phrase !== undefined ? phrase.text : cleanText(input.text)
        if (text === null) return failure('not-found', '这条提醒语已经不存在了。')
        const delivered = await deliver(sessionId, text)
        if (!delivered) return failure('no-agent', '当前会话没有运行中的 Agent，无法注入提醒。')
        return { ok: true, value: { delivered: true, lastDelivery: lastDeliveries.get(sessionId) ?? null } }
      }
      case 'schedule': {
        // Rotating periodic reminder (from the assistant-message action row).
        const sessionId = cleanSessionId(input.sessionId)
        if (sessionId === null) return failure('bad-request', '缺少会话标识。')
        const minutes = cleanMinutes(input.minutes)
        if (minutes === null) return failure('bad-request', `间隔需为 1–${MAX_MINUTES} 之间的整数分钟。`)
        const entry = ensureSession(sessionId)
        if (entry.phrases.length === 0) return failure('no-phrases', '请先新增一条提醒语，再开启周期提醒。')
        entry.rotation = {
          minutes,
          nextAt: Date.now() + minutes * 60_000,
          phraseIndex: entry.rotation === undefined ? 0 : entry.rotation.phraseIndex,
        }
        persist()
        return { ok: true, value: sessionState(sessionId) }
      }
      case 'unschedule': {
        const sessionId = cleanSessionId(input.sessionId)
        if (sessionId === null) return failure('bad-request', '缺少会话标识。')
        const entry = ensureSession(sessionId)
        if (entry.rotation !== undefined) {
          delete entry.rotation
          persist()
        }
        return { ok: true, value: sessionState(sessionId) }
      }
      case 'timer.set': {
        const sessionId = cleanSessionId(input.sessionId)
        if (sessionId === null) return failure('bad-request', '缺少会话标识。')
        const phraseId = typeof input.phraseId === 'string' ? input.phraseId : ''
        const entry = ensureSession(sessionId)
        const phrase = entry.phrases.find(item => item.id === phraseId)
        if (phrase === undefined) return failure('not-found', '这条提醒语已经不存在了。')
        const minutes = cleanMinutes(input.minutes)
        if (minutes === null) return failure('bad-request', `间隔需为 1–${MAX_MINUTES} 之间的整数分钟。`)
        entry.fixed = entry.fixed ?? {}
        entry.fixed[phraseId] = { minutes, nextAt: Date.now() + minutes * 60_000 }
        persist()
        return { ok: true, value: sessionState(sessionId) }
      }
      case 'timer.clear': {
        const sessionId = cleanSessionId(input.sessionId)
        if (sessionId === null) return failure('bad-request', '缺少会话标识。')
        const phraseId = typeof input.phraseId === 'string' ? input.phraseId : ''
        const entry = ensureSession(sessionId)
        if (entry.fixed !== undefined && entry.fixed[phraseId] !== undefined) {
          delete entry.fixed[phraseId]
          if (Object.keys(entry.fixed).length === 0) delete entry.fixed
          persist()
        }
        return { ok: true, value: sessionState(sessionId) }
      }
      default:
        return failure('not-found', `未知操作：${endpoint}`)
    }
  }

  ctx.effect(() => ctx.tools.register({
    name: 'reminder_add',
    description: '在当前会话的提醒语列表里添加一条提醒语，并可选地开启固定周期提醒。提醒语和定时只对当前会话生效，不会影响其他会话。',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '提醒语正文，1–500 个字符。' },
        minutes: {
          type: 'integer',
          description: '可选。给这条提醒语开启固定周期提醒，每隔 N 分钟注入一次（1–1440 的整数）。不传则只加入当前会话的列表，不定时。',
        },
      },
      required: ['text'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          phraseId: { type: 'string' },
          text: { type: 'string' },
          created: { type: 'boolean' },
          timed: { type: 'boolean' },
          minutes: { type: 'integer' },
          phraseCount: { type: 'integer' },
        },
      },
      render(_args, value) {
        const data = value !== null && typeof value === 'object' ? value : {}
        const phrase = String(data.text ?? '')
        const timerText = data.timed === true
          ? `，并开启定时：每 ${String(data.minutes)} 分钟提醒一次`
          : '（未开启定时）'
        if (data.created === true) {
          return [{ type: 'text', text: `已为当前会话添加提醒语「${phrase}」${timerText}。` }]
        }
        return [{ type: 'text', text: `当前会话已有这条提醒语「${phrase}」${timerText}。` }]
      },
    },
    async execute(args, exec) {
      const sessionId = exec.agent !== undefined && exec.agent !== null ? cleanSessionId(exec.agent.id) : null
      if (sessionId === null) throw new Error('无法确定当前会话，不能添加提醒。')
      const input = args !== null && typeof args === 'object' ? args : {}
      const text = typeof input.text === 'string' ? input.text.trim() : ''
      if (text === '' || text.length > MAX_TEXT_LENGTH) {
        throw new Error(`提醒语需为 1–${MAX_TEXT_LENGTH} 个字符。`)
      }
      const wantsTimer = input.minutes !== undefined && input.minutes !== null
      const minutes = wantsTimer ? cleanMinutes(input.minutes) : null
      if (wantsTimer && minutes === null) {
        throw new Error(`间隔需为 1–${MAX_MINUTES} 之间的整数分钟。`)
      }
      const added = await handle('add', { sessionId, text })
      if (added.ok !== true) throw new Error(added.error.message)
      const phrase = added.value.phrases.find(item => item.text === text)
      if (phrase === undefined) throw new Error('添加提醒语失败。')
      let value = added.value
      if (minutes !== null) {
        const timerResult = await handle('timer.set', { sessionId, phraseId: phrase.id, minutes })
        if (timerResult.ok !== true) throw new Error(timerResult.error.message)
        value = timerResult.value
      }
      return {
        phraseId: phrase.id,
        text: phrase.text,
        created: added.value.created === true,
        timed: minutes !== null,
        minutes: minutes === null ? 0 : minutes,
        phraseCount: value.phrases.length,
      }
    },
  }), 'reminder-hub: reminder_add tool')

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: CHANNEL,
    handler: async (req, res) => {
      const connection = ctx.connection
      let rejection
      try {
        rejection = connection.requestRejection(req)
      } catch (error) {
        rejection = 403
      }
      if (rejection !== undefined) {
        res.writeHead(rejection, { 'content-type': 'text/plain; charset=utf-8' })
        res.end(rejection === 401 ? 'unauthorized' : 'forbidden')
        return
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('method not allowed')
        return
      }
      const pathname = new URL(req.url ?? '/', 'http://dsh.internal').pathname
      const endpoint = endpointFromPath(pathname)
      if (endpoint === undefined) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('not found')
        return
      }
      const mediaType = String(req.headers['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase()
      if (mediaType !== 'application/json') {
        res.writeHead(415, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('content type must be application/json')
        return
      }
      let body
      try {
        body = await readJsonBody(req)
      } catch (error) {
        if (error !== null && typeof error === 'object' && error.code === 'body-too-large') {
          res.writeHead(413, { connection: 'close', 'content-type': 'text/plain; charset=utf-8' })
          res.end()
          return
        }
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('body is not JSON')
        return
      }
      const rpcId = body !== null && typeof body === 'object' && typeof body.rpcId === 'string' && body.rpcId !== ''
        ? body.rpcId
        : INVALID_RPC_ID
      const method = body !== null && typeof body === 'object' && typeof body.method === 'string' ? body.method : null
      if (rpcId === INVALID_RPC_ID || method === null) {
        writeJson(res, 200, {
          type: 'server-response',
          rpcId: INVALID_RPC_ID,
          result: { ok: false, error: { code: 'gateway/bad-request', message: 'invalid client-request message', details: { issues: [] } } },
        })
        return
      }
      if (method !== endpoint) {
        writeJson(res, 200, {
          type: 'server-response',
          rpcId,
          result: {
            ok: false,
            error: {
              code: 'gateway/bad-request',
              message: `method ${JSON.stringify(method)} does not match endpoint ${JSON.stringify(endpoint)}`,
              details: { issues: [] },
            },
          },
        })
        return
      }
      let result
      try {
        result = await handle(endpoint, body.payload)
      } catch (error) {
        result = failure('internal', error instanceof Error ? error.message : String(error))
      }
      writeJson(res, 200, { type: 'server-response', rpcId, result })
    },
  }), 'reminder-hub: rpc route')
}
