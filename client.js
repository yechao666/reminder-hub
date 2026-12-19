/**
 * Reminder hub — Client half.
 *
 * Two seats:
 *
 * - `conversation.composer.dock`: one icon-sized bell button under the
 *   composer. Clicking it opens a popover with the saved reminder phrases:
 *   - each row starts with a clock icon showing whether that phrase has its own
 *     periodic reminder (brand color + dot when active); clicking the clock
 *     swaps the shared footer area into the period picker for that phrase;
 *   - the phrase text itself is inert; only the hover-revealed bell button on
 *     the row's right injects the phrase into the conversation immediately;
 *   - the hover-revealed delete button needs two clicks (first click arms it,
 *     a second click within a few seconds deletes);
 *   - the footer is one shared area: normally it shows the count plus a "+"
 *     button to create a phrase (text input + confirm, no period options), or
 *     the period picker with preset minutes chips and a custom minute input
 *     (default 5) for the selected phrase.
 * - `conversation.chat.assistant-actions`: one icon-sized clock button in a
 *   finalized assistant message's action row. Clicking it starts (or stops) the
 *   session's rotating periodic reminder and picks its interval in minutes.
 *
 * A shared per-session store keeps both seats' buttons, chips, and status in
 * sync and refreshes them on mount and while a popover is open. The Host owns
 * the phrase list and the interval timers; this half renders them and forwards
 * user intents over the authenticated generic RPC channel `/reminder-hub`.
 */
window.__ModuleLoader__.load({
  id: '@local/reminder-hub',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'reminder-hub'

    /** react-dom is a baseline browser module; a portal keeps popovers out of the composer flow. */
    let createPortal = null
    try {
      const reactDom = require('react-dom')
      if (reactDom !== null && reactDom !== undefined && typeof reactDom.createPortal === 'function') {
        createPortal = reactDom.createPortal.bind(reactDom)
      }
    } catch (error) {
      createPortal = null
    }

    const DICT = {
      zh: {
        'dock.aria': '本会话提醒',
        'dock.title': '提醒语',
        'dock.scope': '仅本会话生效',
        'dock.scopeTitle': '提醒语和定时只对当前会话生效，不会影响其他会话。',
        'dock.statusActive': '本会话生效中：',
        'dock.statusFixed': '定时提醒 {count} 条',
        'dock.statusRotation': '轮换每 {minutes} 分钟',
        'dock.statusJoin': '，',
        'dock.empty': '还没有提醒语，点右下角 + 新建一条。',
        'dock.count': '共 {count} 条提醒语',
        'dock.new': '新建提醒语',
        'dock.createPlaceholder': '输入提醒语…',
        'dock.confirm': '确认',
        'dock.added': '已新增提醒语',
        'dock.addedWithTimer': '已新增提醒语，并开启定时：每 {minutes} 分钟',
        'dock.exists': '这条提醒语已经存在。',
        'dock.createTitle': '新建提醒语',
        'dock.timerViewTitle': '定时提醒',
        'dock.detailTitle': '提醒语详情',
        'dock.detail': '点击查看详情',
        'dock.noTimer': '未开启定时提醒',
        'dock.intervalLabel': '提醒间隔',
        'dock.customLabel': '自定义',
        'dock.activeTimer': '当前已开启：每 {minutes} 分钟提醒这一条',
        'dock.cancel': '取消',
        'dock.remind': '立即注入到当前对话',
        'dock.remove': '删除提醒语',
        'dock.confirmDelete': '再点确认',
        'dock.clockStart': '设置定时提醒',
        'dock.clockEdit': '调整定时提醒',
        'dock.unit': '分钟',
        'dock.timerTitle': '每 N 分钟提醒「{text}」',
        'dock.enableTimer': '开启提醒',
        'dock.saveTimer': '保存',
        'dock.disableTimer': '关闭定时提醒',
        'dock.timerStarted': '已开启定时提醒：每 {minutes} 分钟',
        'dock.timerStopped': '已关闭定时提醒',
        'dock.removed': '已删除提醒语',
        'dock.undoText': '刚刚删除了一条提醒语，点击',
        'dock.undo': '撤回',
        'dock.undoTail': '恢复',
        'dock.restored': '已恢复提醒语',
        'message.aria': '设置本会话的周期性提醒',
        'message.title': '周期性提醒',
        'message.minutes': '{n} 分钟',
        'message.customPlaceholder': '自定义分钟',
        'message.start': '开始',
        'message.started': '已开启：每 {minutes} 分钟轮换提醒一次',
        'message.stop': '停止周期提醒',
        'message.stopped': '已停止周期提醒',
        'message.active': '当前：每 {minutes} 分钟轮换提醒一次',
        'common.close': '关闭',
        'toast.title': '提醒',
        'toast.dismiss': '点击关闭',
        'common.fail': '操作失败：{message}',
        'common.invalidMinutes': '请输入 1–1440 之间的整数分钟。',
        'common.invalidText': '提醒语不能为空，最多 500 字。',
        'common.injected': '已注入当前对话',
        'error.noAgent': '当前会话没有运行中的助手，无法注入提醒。',
        'error.noPhrases': '请先新增一条提醒语，再开启周期提醒。',
        'error.notFound': '这条提醒语已经不存在了。',
        'error.tooMany': '提醒语数量已达上限（50 条）。',
        'error.badRequest': '请求参数不合法。',
        'error.internal': 'Host 处理失败。',
      },
      en: {
        'dock.aria': 'Session reminders',
        'dock.title': 'Reminder phrases',
        'dock.scope': 'This session only',
        'dock.scopeTitle': 'Phrases and timers apply only to this session and do not affect other sessions.',
        'dock.statusActive': 'Active in this session: ',
        'dock.statusFixed': '{count} timed reminder(s)',
        'dock.statusRotation': 'rotation every {minutes} min',
        'dock.statusJoin': ', ',
        'dock.empty': 'No phrases yet — click + at the bottom right to create one.',
        'dock.count': '{count} reminder phrase(s)',
        'dock.new': 'New reminder phrase',
        'dock.createPlaceholder': 'Enter a reminder phrase…',
        'dock.confirm': 'Confirm',
        'dock.added': 'Phrase added',
        'dock.addedWithTimer': 'Phrase added with a periodic reminder every {minutes} min',
        'dock.exists': 'That phrase already exists.',
        'dock.createTitle': 'New reminder phrase',
        'dock.timerViewTitle': 'Periodic reminder',
        'dock.detailTitle': 'Reminder phrase details',
        'dock.detail': 'Click to view details',
        'dock.noTimer': 'No periodic reminder',
        'dock.intervalLabel': 'Interval',
        'dock.customLabel': 'Custom',
        'dock.activeTimer': 'Active: this phrase repeats every {minutes} min',
        'dock.cancel': 'Cancel',
        'dock.remind': 'Inject into this conversation now',
        'dock.remove': 'Delete reminder phrase',
        'dock.confirmDelete': 'Click again',
        'dock.clockStart': 'Set a periodic reminder',
        'dock.clockEdit': 'Adjust periodic reminder',
        'dock.unit': 'min',
        'dock.timerTitle': 'Remind every N minutes: “{text}”',
        'dock.enableTimer': 'Start',
        'dock.saveTimer': 'Save',
        'dock.disableTimer': 'Stop periodic reminder',
        'dock.timerStarted': 'Periodic reminder on: every {minutes} min',
        'dock.timerStopped': 'Periodic reminder stopped',
        'dock.removed': 'Phrase removed',
        'dock.undoText': 'Just deleted a reminder phrase — click',
        'dock.undo': 'Undo',
        'dock.undoTail': 'to restore',
        'dock.restored': 'Phrase restored',
        'message.aria': 'Set this session\'s periodic reminder',
        'message.title': 'Periodic reminder',
        'message.minutes': '{n} min',
        'message.customPlaceholder': 'Custom minutes',
        'message.start': 'Start',
        'message.started': 'Started: cycling every {minutes} min',
        'message.stop': 'Stop periodic reminder',
        'message.stopped': 'Periodic reminder stopped',
        'message.active': 'Active: cycling every {minutes} min',
        'common.close': 'Close',
        'toast.title': 'Reminder',
        'toast.dismiss': 'Click to dismiss',
        'common.fail': 'Failed: {message}',
        'common.invalidMinutes': 'Enter a whole number of minutes between 1 and 1440.',
        'common.invalidText': 'A reminder phrase must be 1–500 characters.',
        'common.injected': 'Injected into this conversation',
        'error.noAgent': 'This conversation has no running assistant, so the reminder cannot be injected.',
        'error.noPhrases': 'Add a reminder phrase before starting a periodic reminder.',
        'error.notFound': 'That reminder phrase no longer exists.',
        'error.tooMany': 'The phrase list is full (50 phrases).',
        'error.badRequest': 'The request is not valid.',
        'error.internal': 'The Host failed to handle the request.',
      },
    }

    /** Intervals offered as one-click chips in both periodic pickers. */
    const INTERVAL_CHIPS = [1, 5, 15, 30, 60]
    const DEFAULT_MINUTES = '5'
    const POPOVER_WIDTH = 340
    const DELETE_CONFIRM_MS = 4000
    const FEEDBACK_MS = 4000
    const UNDO_MS = 10000

    const ERROR_KEYS = {
      'reminder-hub/no-agent': 'error.noAgent',
      'reminder-hub/no-phrases': 'error.noPhrases',
      'reminder-hub/not-found': 'error.notFound',
      'reminder-hub/too-many': 'error.tooMany',
      'reminder-hub/bad-request': 'error.badRequest',
      'reminder-hub/internal': 'error.internal',
    }

    const EMPTY_STATE = Object.freeze({ sessionId: undefined, phrases: null, rotation: null, timers: [], lastDelivery: null, loaded: false, error: undefined })

    const CSS = `
.rh-anchor { position: relative; display: inline-flex; }
.rh-dock-btn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 22px; height: 22px; padding: 0; border: none; border-radius: 6px;
  background: transparent; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  cursor: pointer; flex: none;
}
.rh-dock-btn:hover, .rh-dock-btn[aria-expanded='true'] {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent));
  color: #2f6fed;
}
.rh-dock-btn[data-active='true'] { color: #2f6fed; }
.rh-msg-btn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; padding: 6px; box-sizing: border-box;
  border: none; border-radius: var(--dsw-radius-sm, 6px);
  background: transparent; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  cursor: pointer; flex: none;
}
.rh-msg-btn:hover, .rh-msg-btn[aria-expanded='true'] {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent));
  color: #2f6fed;
}
.rh-msg-btn[data-active='true'] { color: #2f6fed; }
.rh-popover {
  box-sizing: border-box; padding: 10px; border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 16px 48px rgba(0, 0, 0, .24);
  font-size: 12.5px; line-height: 1.45; font-family: inherit;
}
.rh-popover:focus { outline: none; }
.rh-head {
  display: flex; align-items: center; gap: 6px;
  margin-bottom: 6px;
}
.rh-title {
  flex: 1; min-width: 0; font-size: 12px; font-weight: 600;
  color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere;
}
.rh-close {
  flex: none; border: none; background: transparent; color: var(--dsw-alias-label-secondary);
  cursor: pointer; font-size: 13px; line-height: 16px; padding: 2px 4px; border-radius: 5px;
}
.rh-close:hover { color: #2f6fed; }
.rh-quote {
  margin: 0; padding: 8px 10px; border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2, transparent);
  border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-primary); font-size: 12.5px;
  max-height: 120px; overflow-y: auto; overflow-wrap: anywhere;
}
.rh-field { display: flex; flex-direction: column; gap: 6px; }
.rh-field-label { flex: none; font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
.rh-chip-grid { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 6px; }
.rh-chip-grid .rh-chip {
  padding: 4px 0; box-sizing: border-box; min-width: 0; text-align: center; white-space: nowrap;
}
.rh-actions-row { display: flex; align-items: center; gap: 8px; }
.rh-actions-row .rh-danger { margin-right: auto; }
.rh-danger {
  color: var(--dsw-alias-state-error-primary);
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent);
}
.rh-danger:hover {
  color: var(--dsw-alias-state-error-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
}
.rh-textarea {
  width: 100%; min-height: 108px; box-sizing: border-box; resize: vertical;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2, transparent);
  color: var(--dsw-alias-label-primary); border-radius: 8px; padding: 7px 9px;
  font-family: inherit; font-size: 12.5px; line-height: 1.45; outline: none;
}
.rh-textarea:focus { border-color: var(--dsw-alias-brand-primary); }
.rh-submit { width: 100%; }
.rh-hint { color: var(--dsw-alias-label-secondary); font-size: 11.5px; margin: 0 0 6px; }
.rh-list { display: flex; flex-direction: column; gap: 1px; }
.rh-row {
  position: relative; display: flex; align-items: center; gap: 2px;
  border-radius: 8px; min-height: 32px;
  --rh-row-bg: color-mix(in srgb, var(--dsw-alias-label-primary) 5%, var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1)));
}
.rh-row:hover,
.rh-row:focus-within,
.rh-row[data-confirming='true'] { background: var(--rh-row-bg); }
.rh-row-clock, .rh-remind-btn, .rh-row-del {
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  height: 24px; min-width: 24px; padding: 0; border: none; border-radius: 6px;
  background: transparent; color: var(--dsw-alias-label-secondary);
  cursor: pointer; font-family: inherit; line-height: 1;
}
.rh-row-clock { color: var(--dsw-alias-label-secondary); opacity: .78; }
.rh-row-clock[data-active='true'] { color: var(--dsw-alias-state-success-primary, #16a34a); opacity: 1; }
.rh-row-clock:hover, .rh-row-clock[data-active='true']:hover {
  color: #2f6fed; opacity: 1;
}
.rh-row-text {
  flex: 1; min-width: 0; display: flex; align-items: center; height: 32px;
  padding: 0 4px; border: none; border-radius: 6px; background: transparent;
  color: var(--dsw-alias-label-primary); font-family: inherit; font-size: 12.5px;
  text-align: left; cursor: pointer; overflow: hidden;
}
.rh-marquee { flex: 1; min-width: 0; overflow: hidden; }
.rh-marquee .rh-marquee-track {
  display: inline-flex; align-items: center; gap: 32px; white-space: nowrap;
  vertical-align: middle; will-change: transform;
  animation-duration: var(--rh-marquee-duration, 12s);
}
.rh-marquee[data-overflowing='true'] .rh-marquee-track {
  animation-name: rh-marquee-slide; animation-timing-function: linear; animation-iteration-count: infinite;
}
.rh-row:hover .rh-marquee-track { animation-play-state: paused; }
@keyframes rh-marquee-slide {
  from { transform: translateX(0); }
  to { transform: translateX(calc(-50% - 16px)); }
}
@media (prefers-reduced-motion: reduce) {
  .rh-marquee .rh-marquee-track { animation: none !important; }
}
.rh-row-actions {
  position: absolute; top: 0; right: 2px; height: 100%;
  display: inline-flex; align-items: center; gap: 2px;
  padding-left: 28px; border-radius: 0 8px 8px 0;
  background: linear-gradient(to right, transparent 0%, color-mix(in srgb, var(--rh-row-bg) 78%, transparent) 32%);
  opacity: 0; pointer-events: none; transition: opacity 80ms ease;
}
.rh-row:hover .rh-row-actions,
.rh-row:focus-within .rh-row-actions,
.rh-row[data-confirming='true'] .rh-row-actions { opacity: 1; pointer-events: auto; }
@media (hover: none) { .rh-row-actions { opacity: 1; pointer-events: auto; } }
.rh-remind-btn:hover { color: #2f6fed; }
.rh-row-del { font-size: 13px; }
.rh-row-del:hover { color: #e5484d; }
.rh-row-del[data-confirming='true'] {
  width: auto; padding: 0 8px; font-size: 11px; white-space: nowrap;
  color: #e5484d;
  border: 1px solid color-mix(in srgb, #e5484d 40%, transparent);
}
.rh-row-clock:disabled, .rh-remind-btn:disabled, .rh-row-del:disabled { opacity: .4; cursor: default; }
.rh-footer {
  margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--dsw-alias-border-l1);
  display: flex; flex-direction: column; gap: 7px;
}
.rh-footer-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.rh-count { color: var(--dsw-alias-label-secondary); font-size: 11.5px; }
.rh-plus {
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  width: 24px; height: 24px; padding: 0; border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 7px; background: transparent; color: var(--dsw-alias-label-secondary);
  cursor: pointer; font-size: 16px; line-height: 1; font-family: inherit;
}
.rh-plus:hover {
  color: #2f6fed; border-color: #2f6fed;
  background: color-mix(in srgb, #2f6fed 10%, transparent);
}
.rh-field-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.rh-field-title {
  min-width: 0; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.rh-link {
  flex: none; border: none; background: transparent; color: var(--dsw-alias-label-secondary);
  font-family: inherit; font-size: 11.5px; cursor: pointer; padding: 2px 4px; border-radius: 5px;
}
.rh-link:hover { color: var(--dsw-alias-label-primary); }
.rh-add { display: flex; gap: 6px; align-items: center; }
.rh-input {
  flex: 1; min-width: 0; box-sizing: border-box;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2, transparent);
  color: var(--dsw-alias-label-primary);
  border-radius: 7px; padding: 5px 8px; font-family: inherit; font-size: 12px; outline: none;
}
.rh-input:focus { border-color: var(--dsw-alias-brand-primary); }
.rh-input-number { flex: 0 0 72px; width: 72px; text-align: center; }
.rh-unit { flex: none; color: var(--dsw-alias-label-secondary); font-size: 11.5px; }
.rh-btn {
  flex: none; border: 1px solid var(--dsw-alias-border-l2); background: transparent;
  color: var(--dsw-alias-label-primary); border-radius: 7px; padding: 4px 10px;
  font-family: inherit; font-size: 12px; cursor: pointer; white-space: nowrap;
}
.rh-btn:hover { background: color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent); }
.rh-btn:disabled { opacity: .5; cursor: default; }
.rh-btn-primary {
  background: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary, transparent);
  color: var(--dsw-alias-bg-base, #fff);
}
.rh-btn-primary:hover { filter: brightness(1.05); background: var(--dsw-alias-brand-primary); }
.rh-custom { display: flex; align-items: center; gap: 6px; }
.rh-custom .rh-btn { margin-left: auto; }
.rh-section { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--dsw-alias-border-l1); }
.rh-status {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  color: var(--dsw-alias-label-primary); font-size: 12px;
}
.rh-status > span { overflow-wrap: anywhere; }
.rh-status-dot {
  display: inline-block; width: 6px; height: 6px; border-radius: 50%; margin-right: 6px;
  background: var(--dsw-alias-state-success-primary); vertical-align: 1px;
}
.rh-chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; }
.rh-chip {
  border: 1px solid var(--dsw-alias-border-l2); background: transparent;
  color: var(--dsw-alias-label-secondary); border-radius: 999px;
  padding: 2px 9px; font-family: inherit; font-size: 11.5px; cursor: pointer;
}
.rh-chip:hover { color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-label-secondary); }
.rh-chip:disabled { opacity: .5; cursor: default; }
.rh-chip[data-selected='true'] {
  border-color: #2f6fed; color: #2f6fed;
  background: color-mix(in srgb, #2f6fed 9%, transparent);
}
.rh-muted { color: var(--dsw-alias-label-secondary); font-size: 11.5px; }
.rh-error { color: var(--dsw-alias-state-error-primary); font-size: 11.5px; margin-top: 6px; overflow-wrap: anywhere; }
.rh-ok { color: var(--dsw-alias-state-success-primary); font-size: 11.5px; margin-top: 6px; overflow-wrap: anywhere; }
.rh-undo { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; margin-top: 6px; font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
.rh-undo-btn { border: none; background: transparent; padding: 0 2px; border-radius: 4px; color: #2f6fed; font-family: inherit; font-size: 11.5px; font-weight: 500; cursor: pointer; }
.rh-undo-btn:hover { color: #1f5fd0; }
.rh-undo-btn:disabled { opacity: .5; cursor: default; }
.rh-modal-backdrop {
  position: fixed; inset: 0; z-index: 9300; box-sizing: border-box; padding: 16px;
  display: flex; align-items: center; justify-content: center;
  background: rgba(0, 0, 0, .3);
}
.rh-modal {
  box-sizing: border-box; max-width: 100%; max-height: 82vh; overflow-y: auto;
  padding: 14px 16px 16px; border-radius: 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 24px 64px rgba(0, 0, 0, .32);
  font-size: 13px; line-height: 1.5; font-family: inherit;
}
.rh-modal:focus { outline: none; }
.rh-modal-head { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.rh-modal-title {
  flex: 1; min-width: 0; font-size: 13px; font-weight: 600;
  color: var(--dsw-alias-label-primary); overflow-wrap: anywhere;
}
.rh-modal-body { display: flex; flex-direction: column; gap: 12px; }
.rh-scope {
  flex: none; display: inline-flex; align-items: center; padding: 1px 7px;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px;
  color: var(--dsw-alias-label-secondary); font-size: 10.5px; line-height: 1.5;
  white-space: nowrap; background: color-mix(in srgb, var(--dsw-alias-label-primary) 4%, transparent);
}
.rh-active-line {
  display: flex; align-items: center; margin: 0 0 6px;
  color: var(--dsw-alias-label-secondary); font-size: 11.5px; overflow-wrap: anywhere;
}
.rh-detail {
  margin: 0; padding: 10px 12px; border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2, transparent);
  font-size: 13px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere;
  max-height: 46vh; overflow-y: auto; user-select: text;
}
.rh-toast {
  position: fixed; top: 16px; left: 50%; transform: translateX(-50%);
  z-index: 9400; max-width: min(520px, calc(100vw - 32px)); box-sizing: border-box;
  display: flex; align-items: flex-start; gap: 8px; padding: 10px 14px;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px;
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 12px 40px rgba(0, 0, 0, .28);
  font-family: inherit; font-size: 12.5px; line-height: 1.5; cursor: pointer;
  animation: rh-toast-in 160ms ease-out;
}
.rh-toast-icon { flex: none; margin-top: 1px; color: #2f6fed; display: inline-flex; }
.rh-toast-body { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.rh-toast-label { font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
.rh-toast-text { overflow-wrap: anywhere; }
@keyframes rh-toast-in {
  from { opacity: 0; transform: translate(-50%, -8px); }
  to { opacity: 1; transform: translate(-50%, 0); }
}
@media (prefers-reduced-motion: reduce) {
  .rh-toast { animation: none; }
}
`

    /**
     * Small bell glyph for the composer-dock trigger.
     * @param {{ size: number }} props - glyph size.
     * @returns {object} the svg element.
     */
    function BellGlyph({ size }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        'aria-hidden': 'true', style: { display: 'block', flex: 'none' },
      },
      h('path', {
        d: 'M8 2a3.6 3.6 0 0 0-3.6 3.6v2.2c0 .8-.3 1.5-.9 2l-.4.4c-.4.4-.1 1.1.5 1.1h8.8c.6 0 .9-.7.5-1.1l-.4-.4c-.6-.5-.9-1.2-.9-2V5.6A3.6 3.6 0 0 0 8 2Z',
        stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round',
      }),
      h('path', {
        d: 'M6.4 12.6a1.7 1.7 0 0 0 3.2 0',
        stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round',
      }))
    }

    /**
     * Paper-plane send glyph for the row's inject action.
     * @param {{ size: number }} props - glyph size.
     * @returns {object} the svg element.
     */
    function SendGlyph({ size }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        'aria-hidden': 'true', style: { display: 'block', flex: 'none' },
      },
      h('path', {
        d: 'M14.6 1.9 9.9 14.4 7.4 8.6 1.6 6.1Z',
        stroke: 'currentColor', strokeWidth: 1.25, strokeLinejoin: 'round',
      }),
      h('path', {
        d: 'M14.6 1.9 7.4 8.6',
        stroke: 'currentColor', strokeWidth: 1.25, strokeLinecap: 'round',
      }))
    }

    /**
     * Clean outline clock glyph for the periodic reminder controls.
     * @param {{ size: number }} props - glyph size.
     * @returns {object} the svg element.
     */
    function ClockGlyph({ size }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        'aria-hidden': 'true', style: { display: 'block', flex: 'none' },
      },
      h('circle', { cx: 8, cy: 8.15, r: 5.15, stroke: 'currentColor', strokeWidth: 1.15 }),
      h('path', {
        d: 'M8 5.05v3.35l2.15 1.3',
        stroke: 'currentColor', strokeWidth: 1.15, strokeLinecap: 'round', strokeLinejoin: 'round',
      }))
    }

    /**
     * Translate one failed RPC into the current UI language when its code is known.
     * @param {Function} t - namespace translate function.
     * @param {unknown} error - thrown failure.
     * @returns {string} localized message.
     */
    function errorMessage(t, error) {
      const code = error !== null && typeof error === 'object' ? error.code : undefined
      if (typeof code === 'string' && ERROR_KEYS[code] !== undefined) return t(ERROR_KEYS[code])
      return error instanceof Error ? error.message : String(error)
    }

    /**
     * Position a fixed popover near its anchor button without leaving the viewport.
     * @param {HTMLElement} anchor - button element.
     * @returns {object} inline style for the popover.
     */
    function popoverPosition(anchor) {
      const rect = anchor.getBoundingClientRect()
      const viewportWidth = window.innerWidth
      const viewportHeight = window.innerHeight
      const width = Math.min(POPOVER_WIDTH, viewportWidth - 16)
      let left = rect.left + rect.width / 2 - width / 2
      left = Math.max(8, Math.min(left, viewportWidth - width - 8))
      const spaceAbove = rect.top
      const spaceBelow = viewportHeight - rect.bottom
      const placeAbove = spaceAbove >= 220 || spaceAbove >= spaceBelow
      const style = {
        position: 'fixed', zIndex: 9200, left, width,
        maxHeight: Math.max(160, (placeAbove ? spaceAbove : spaceBelow) - 12),
        overflowY: 'auto',
      }
      if (placeAbove) style.bottom = viewportHeight - rect.top + 8
      else style.top = rect.bottom + 8
      return style
    }

    /**
     * One anchored popover rendered through a body portal with outside-click,
     * Escape, and focus restoration.
     * @param {object} props - open state, anchor ref, label, close callback, children.
     * @returns {object | null} the popover element.
     */
    function Popover({ open, anchorRef, label, onClose, onEscape, children }) {
      const panelRef = React.useRef(null)
      const previousFocusRef = React.useRef(null)
      const focusedOnOpenRef = React.useRef(false)
      const [style, setStyle] = React.useState(null)

      React.useLayoutEffect(() => {
        if (!open) {
          setStyle(null)
          return undefined
        }
        const place = (event) => {
          // A scroll inside the popover (a growing textarea, a candidate list)
          // must not move the popover or re-render it.
          const target = event === undefined ? undefined : event.target
          if (panelRef.current !== null && target instanceof Node && panelRef.current.contains(target)) return
          const anchor = anchorRef.current
          if (anchor === null) return
          const next = popoverPosition(anchor)
          setStyle((previous) => {
            if (previous !== null
              && previous.left === next.left
              && previous.top === next.top
              && previous.bottom === next.bottom
              && previous.width === next.width
              && previous.maxHeight === next.maxHeight) return previous
            return next
          })
        }
        place()
        window.addEventListener('resize', place)
        window.addEventListener('scroll', place, true)
        return () => {
          window.removeEventListener('resize', place)
          window.removeEventListener('scroll', place, true)
        }
      }, [open, anchorRef])

      React.useEffect(() => {
        if (!open) {
          focusedOnOpenRef.current = false
          return undefined
        }
        const active = typeof document !== 'undefined' ? document.activeElement : null
        previousFocusRef.current = active !== null && typeof active === 'object' ? active : null
        return () => {
          focusedOnOpenRef.current = false
          const previous = previousFocusRef.current
          if (previous !== null && typeof previous.focus === 'function' && document.contains(previous)) previous.focus()
        }
      }, [open])

      // Move focus into the dialog once per open, never on later re-renders:
      // stealing focus again while the user is composing IME text in an input
      // would cancel the composition and leave the typed pinyin as letters.
      React.useEffect(() => {
        if (!open || style === null || focusedOnOpenRef.current) return
        focusedOnOpenRef.current = true
        const panel = panelRef.current
        if (panel !== null && typeof panel.focus === 'function' && !panel.contains(document.activeElement)) {
          panel.focus()
        }
      }, [open, style])

      React.useEffect(() => {
        if (!open) return undefined
        const onPointer = (event) => {
          const target = event.target
          if (target !== null && typeof target === 'object'
            && typeof target.closest === 'function' && target.closest('[data-reminder-hub-modal]') !== null) return
          if (panelRef.current !== null && panelRef.current.contains(target)) return
          if (anchorRef.current !== null && anchorRef.current.contains(target)) return
          onClose()
        }
        const onKey = (event) => {
          if (event.key !== 'Escape' || event.isComposing) return
          if (document.querySelector('[data-reminder-hub-modal]') !== null) return
          (onEscape ?? onClose)()
        }
        document.addEventListener('pointerdown', onPointer, true)
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('pointerdown', onPointer, true)
          document.removeEventListener('keydown', onKey)
        }
      }, [open, anchorRef, onClose, onEscape])

      if (!open || style === null) return null
      const panel = h('div', {
        ref: panelRef,
        role: 'dialog',
        'aria-modal': 'false',
        'aria-label': label,
        tabIndex: -1,
        'data-reminder-hub-panel': '',
        className: 'rh-popover',
        style,
      }, children)
      return createPortal !== null ? createPortal(panel, document.body) : panel
    }

    /**
     * Shared per-session state store: one snapshot per session, deduplicated
     * refreshes, and subscriber notification so both seats stay in sync.
     * @param {Function} call - RPC caller.
     * @returns {object} store handle.
     */
    function createReminderStore(call) {
      const sessions = new Map()
      const pending = new Map()
      const latest = new Map()
      const listeners = new Set()

      const emit = () => {
        for (const listener of [...listeners]) listener()
      }

      const snapshot = (sessionId) => sessions.get(sessionId) ?? EMPTY_STATE

      const patch = (sessionId, values) => {
        const previous = sessions.get(sessionId) ?? EMPTY_STATE
        sessions.set(sessionId, { ...previous, ...values, sessionId })
        emit()
      }

      const subscribe = (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      }

      const refresh = (sessionId) => {
        if (typeof sessionId !== 'string' || sessionId === '') return Promise.resolve()
        const existing = pending.get(sessionId)
        if (existing !== undefined) return existing
        const sequence = (latest.get(sessionId) ?? 0) + 1
        latest.set(sessionId, sequence)
        const request = (async () => {
          try {
            const value = await call('state', { sessionId })
            if (latest.get(sessionId) !== sequence) return
            const next = {
              phrases: Array.isArray(value?.phrases) ? value.phrases : [],
              rotation: value?.rotation ?? null,
              timers: Array.isArray(value?.timers) ? value.timers : [],
              lastDelivery: value?.lastDelivery ?? null,
            }
            const previous = sessions.get(sessionId)
            if (previous !== undefined
              && previous.loaded === true
              && previous.error === undefined
              && JSON.stringify({
                phrases: previous.phrases,
                rotation: previous.rotation,
                timers: previous.timers,
                lastDelivery: previous.lastDelivery,
              }) === JSON.stringify(next)) return
            patch(sessionId, { ...next, loaded: true, error: undefined })
          } catch (error) {
            if (latest.get(sessionId) !== sequence) return
            patch(sessionId, { loaded: true, error })
          } finally {
            if (pending.get(sessionId) === request) pending.delete(sessionId)
          }
        })()
        pending.set(sessionId, request)
        return request
      }

      const applyValue = (sessionId, value) => {
        if (value === null || typeof value !== 'object') return
        const values = {}
        if (Array.isArray(value.phrases)) {
          values.phrases = value.phrases
          values.loaded = true
          values.error = undefined
        }
        if (Object.prototype.hasOwnProperty.call(value, 'rotation')) {
          values.rotation = value.rotation ?? null
          values.loaded = true
          values.error = undefined
        }
        if (Array.isArray(value.timers)) {
          values.timers = value.timers
          values.loaded = true
          values.error = undefined
        }
        if (Object.prototype.hasOwnProperty.call(value, 'lastDelivery')) {
          values.lastDelivery = value.lastDelivery ?? null
          values.loaded = true
          values.error = undefined
        }
        if (Object.keys(values).length > 0) patch(sessionId, values)
      }

      const act = async (sessionId, endpoint, payload) => {
        const value = await call(endpoint, { sessionId, ...(payload ?? {}) })
        applyValue(sessionId, value)
        return value
      }

      return { snapshot, subscribe, refresh, act }
    }

    /**
     * Subscribe one component to a session's store snapshot.
     * @param {object} store - reminder store.
     * @param {string} sessionId - current session.
     * @returns {object} current state.
     */
    function useReminderState(store, sessionId) {
      const [state, setState] = React.useState(() => store.snapshot(sessionId))
      React.useEffect(() => {
        setState(store.snapshot(sessionId))
        return store.subscribe(() => setState(store.snapshot(sessionId)))
      }, [store, sessionId])
      React.useEffect(() => {
        void store.refresh(sessionId)
      }, [store, sessionId])
      return state
    }

    /**
     * Poll the store while a popover stays open.
     * @param {object} store - reminder store.
     * @param {string} sessionId - current session.
     * @param {boolean} open - popover visibility.
     * @returns {void}
     */
    function useRefreshWhileOpen(store, sessionId, open) {
      React.useEffect(() => {
        if (!open) return undefined
        void store.refresh(sessionId)
        const timer = setInterval(() => { void store.refresh(sessionId) }, 5000)
        return () => clearInterval(timer)
      }, [store, sessionId, open])
    }

    /**
     * Clear transient feedback after a short delay.
     * @param {object | null} feedback - current feedback entry.
     * @param {Function} setFeedback - setter.
     * @returns {void}
     */
    function useFeedbackTimeout(feedback, setFeedback) {
      React.useEffect(() => {
        if (feedback === null) return undefined
        const timer = setTimeout(() => { setFeedback(null) }, FEEDBACK_MS)
        return () => clearTimeout(timer)
      }, [feedback, setFeedback])
    }

    /**
     * Wrap a seat in an error boundary so one failure cannot blank the seat.
     * @param {Function} Component - seat component.
     * @param {string} label - diagnostic name.
     * @returns {Function} the guarded component.
     */
    function withGuard(Component, label) {
      return class ReminderBoundary extends React.Component {
        constructor(props) {
          super(props)
          this.state = { failed: false }
        }

        static getDerivedStateFromError() {
          return { failed: true }
        }

        componentDidCatch(error) {
          console.error(`reminder-hub: ${label} failed`, error)
        }

        render() {
          return this.state.failed ? null : this.props.children
        }
      }
    }

    /**
     * Guarded seat constructor.
     * @param {Function} Component - seat component.
     * @param {string} label - diagnostic name.
     * @returns {Function} guarded component.
     */
    function guarded(Component, label) {
      const Boundary = withGuard(Component, label)
      function Guarded(props) {
        return h(Boundary, null, h(Component, props))
      }
      return Guarded
    }

    /**
     * Composer-dock seat: the bell button and the reminder phrase list popover.
     * @param {object} props - session, translate function, reminder store.
     * @returns {object | null} the button and its popover.
     */
    /**
     * Centered modal dialog rendered through a body portal. The phrase popover
     * ignores pointer and Escape events that belong to an open modal.
     * @param {object} props - title, close label, close callback, width, return focus ref, children.
     * @returns {object} the portal content.
     */
    function Modal({ title, badge, closeLabel, onClose, width, returnFocusRef, children }) {
      const dialogRef = React.useRef(null)
      const onCloseRef = React.useRef(onClose)
      onCloseRef.current = onClose

      React.useEffect(() => {
        const frame = requestAnimationFrame(() => {
          const dialog = dialogRef.current
          if (dialog !== null && !dialog.contains(document.activeElement)) dialog.focus()
        })
        return () => {
          cancelAnimationFrame(frame)
          const target = returnFocusRef !== undefined && returnFocusRef !== null ? returnFocusRef.current : null
          if (target !== null && typeof target.focus === 'function' && document.contains(target)) target.focus()
        }
      }, [])

      React.useEffect(() => {
        const onPointer = (event) => {
          const dialog = dialogRef.current
          if (dialog !== null && !dialog.contains(event.target)) onCloseRef.current()
        }
        const onKey = (event) => {
          if (event.key !== 'Escape' || event.isComposing) return
          event.stopPropagation()
          onCloseRef.current()
        }
        document.addEventListener('pointerdown', onPointer, true)
        document.addEventListener('keydown', onKey, true)
        return () => {
          document.removeEventListener('pointerdown', onPointer, true)
          document.removeEventListener('keydown', onKey, true)
        }
      }, [])

      const backdrop = h('div', { className: 'rh-modal-backdrop', 'data-reminder-hub-modal': '' },
        h('div', {
          ref: dialogRef,
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': title,
          tabIndex: -1,
          className: 'rh-modal',
          style: { width: width ?? 'min(440px, calc(100vw - 32px))' },
        },
        h('div', { className: 'rh-modal-head' },
          h('span', { className: 'rh-modal-title' }, title),
          badge !== undefined ? h('span', { className: 'rh-scope' }, badge) : null,
          h('button', {
            type: 'button', className: 'rh-close', 'aria-label': closeLabel,
            onClick: () => onCloseRef.current(),
          }, '✕')),
        h('div', { className: 'rh-modal-body' }, children)))
      return createPortal !== null ? createPortal(backdrop, document.body) : backdrop
    }

    /**
     * One-line phrase text that scrolls as a marquee when it overflows, and
     * opens the phrase detail dialog when clicked.
     * @param {object} props - phrase text, tooltip title, click callback.
     * @returns {object} the text button.
     */
    function PhraseText({ text, title, onOpen }) {
      const viewportRef = React.useRef(null)
      const copyRef = React.useRef(null)
      const [overflowing, setOverflowing] = React.useState(false)

      React.useEffect(() => {
        const viewport = viewportRef.current
        const copy = copyRef.current
        if (viewport === null || copy === null) return undefined
        const measure = () => {
          const next = copy.offsetWidth > viewport.clientWidth + 1
          setOverflowing(previous => previous === next ? previous : next)
        }
        measure()
        let observer = null
        if (typeof ResizeObserver === 'function') {
          observer = new ResizeObserver(measure)
          observer.observe(viewport)
        }
        window.addEventListener('resize', measure)
        return () => {
          if (observer !== null) observer.disconnect()
          window.removeEventListener('resize', measure)
        }
      }, [text])

      const seconds = Math.max(6, Math.min(22, Math.round(text.length * 0.4)))
      return h('button', {
        type: 'button', className: 'rh-row-text', title: title ?? text, onClick: (event) => onOpen(event.currentTarget),
      },
      h('span', {
        ref: viewportRef,
        className: 'rh-marquee',
        'data-overflowing': overflowing ? 'true' : undefined,
        style: { '--rh-marquee-duration': `${seconds}s` },
      },
      h('span', { className: 'rh-marquee-track' },
        h('span', { ref: copyRef, className: 'rh-marquee-copy' }, text),
        overflowing ? h('span', { className: 'rh-marquee-copy', 'aria-hidden': 'true' }, text) : null)))
    }

    /**
     * Composer-dock seat: the bell button, the single-line phrase list and the
     * modal dialogs for creating phrases, editing a phrase's period, and
     * viewing the full phrase text.
     * @param {object} props - session, translate function, reminder store.
     * @returns {object | null} the button, popover, and modals.
     */
    /**
     * Floating reminder toast shown inside the chat window whenever a reminder
     * is delivered to this session.
     * @param {object} props - session, translate function, reminder store.
     * @returns {object | null} the toast portal.
     */
    function ReminderToast({ sessionId, t, store }) {
      const state = useReminderState(store, sessionId)
      const [toast, setToast] = React.useState(null)
      const seenRef = React.useRef(0)
      const sessionRef = React.useRef(null)

      React.useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId === '') return undefined
        const timer = setInterval(() => { void store.refresh(sessionId) }, 2000)
        return () => clearInterval(timer)
      }, [store, sessionId])

      React.useEffect(() => {
        if (state.sessionId !== sessionId) return
        const delivery = state.lastDelivery ?? null
        if (sessionRef.current !== sessionId) {
          // Adopt deliveries that predate this session view instead of
          // replaying an old reminder as a toast when the session opens.
          sessionRef.current = sessionId
          seenRef.current = delivery !== null ? delivery.seq : 0
          setToast(null)
          return
        }
        if (delivery === null || delivery.seq === seenRef.current) return
        seenRef.current = delivery.seq
        setToast({ seq: delivery.seq, text: delivery.text })
      }, [sessionId, state.sessionId, state.lastDelivery])

      React.useEffect(() => {
        if (toast === null) return undefined
        const timer = setTimeout(() => setToast(null), 5000)
        return () => clearTimeout(timer)
      }, [toast])

      if (toast === null || typeof document === 'undefined') return null
      const node = h('div', {
        className: 'rh-toast',
        role: 'status',
        'aria-live': 'polite',
        title: t('toast.dismiss'),
        'data-reminder-hub-toast': '',
        onClick: () => setToast(null),
      },
      h('span', { className: 'rh-toast-icon' }, h(BellGlyph, { size: 15 })),
      h('span', { className: 'rh-toast-body' },
        h('span', { className: 'rh-toast-label' }, t('toast.title')),
        h('span', { className: 'rh-toast-text' }, toast.text)))
      return createPortal !== null ? createPortal(node, document.body) : node
    }

    function DockSeat({ sessionId, t, store }) {
      const state = useReminderState(store, sessionId)
      const [open, setOpen] = React.useState(false)
      const [dialog, setDialog] = React.useState(null)
      const [draft, setDraft] = React.useState('')
      const [createMinutes, setCreateMinutes] = React.useState(null)
      const [minutes, setMinutes] = React.useState(DEFAULT_MINUTES)
      const [confirmingId, setConfirmingId] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [feedback, setFeedback] = React.useState(null)
      const [undo, setUndo] = React.useState(null)
      const buttonRef = React.useRef(null)
      const draftRef = React.useRef(null)
      const returnFocusRef = React.useRef(null)
      const confirmTimerRef = React.useRef(null)
      const close = React.useCallback(() => {
        setOpen(false)
        setDialog(null)
        setDraft('')
        setCreateMinutes(null)
        setFeedback(null)
        setUndo(null)
      }, [])
      useRefreshWhileOpen(store, sessionId, open)
      useFeedbackTimeout(feedback, setFeedback)

      React.useEffect(() => {
        if (undo === null) return undefined
        const timer = setTimeout(() => setUndo(null), UNDO_MS)
        return () => clearTimeout(timer)
      }, [undo])

      React.useEffect(() => () => {
        if (confirmTimerRef.current !== null) clearTimeout(confirmTimerRef.current)
      }, [])

      // Local UI state belongs to one conversation: switching sessions must
      // not carry a dialog, undo bar, or confirmation over to the new one.
      React.useEffect(() => {
        setDialog(null)
        setDraft('')
        setCreateMinutes(null)
        setFeedback(null)
        setUndo(null)
        setConfirmingId(null)
      }, [sessionId])

      if (typeof sessionId !== 'string' || sessionId === '') return null

      const phrases = state.phrases
      const rotation = state.rotation
      const timers = state.timers
      const timerMap = new Map(timers.map(timer => [timer.phraseId, timer]))
      const dialogPhrase = dialog === null || dialog.phraseId === undefined || phrases === null
        ? null
        : (phrases.find(item => item.id === dialog.phraseId) ?? null)
      const activeDialog = dialog !== null && dialog.type !== 'create' && dialogPhrase === null ? null : dialog
      const dialogTimer = dialogPhrase === null ? undefined : timerMap.get(dialogPhrase.id)
      const anyActive = rotation !== null || timers.length > 0
      const pickedMinutes = Number(minutes)

      const clearConfirm = () => {
        if (confirmTimerRef.current !== null) {
          clearTimeout(confirmTimerRef.current)
          confirmTimerRef.current = null
        }
        setConfirmingId(null)
      }

      const fail = (error) => setFeedback({ kind: 'error', text: t('common.fail', { message: errorMessage(t, error) }) })

      const run = async (operation) => {
        if (busy) return false
        setBusy(true)
        try {
          await operation()
          return true
        } catch (error) {
          fail(error)
          return false
        } finally {
          setBusy(false)
        }
      }

      const rememberTrigger = (element) => {
        const target = element !== undefined && element !== null
          ? element
          : (typeof document !== 'undefined' ? document.activeElement : null)
        returnFocusRef.current = target !== null && typeof target === 'object' ? target : null
      }

      const showDialog = (next, trigger) => {
        if (dialog === null) rememberTrigger(trigger)
        setDialog(next)
      }

      const closeDialog = () => {
        clearConfirm()
        setDialog(null)
        setDraft('')
        setCreateMinutes(null)
        setFeedback(null)
      }

      const inject = async (phraseId) => {
        clearConfirm()
        setFeedback(null)
        const done = await run(async () => {
          await store.act(sessionId, 'inject', { phraseId })
        })
        if (done) setFeedback({ kind: 'ok', text: t('common.injected') })
      }

      const create = async () => {
        // Read the uncontrolled textarea so an IME composition is never
        // overwritten by a React value update while typing.
        const value = (draftRef.current !== null ? draftRef.current.value : draft).trim()
        if (value === '' || value.length > 500) {
          setFeedback({ kind: 'error', text: t('common.invalidText') })
          return
        }
        if ((phrases ?? []).some(item => item.text === value)) {
          setFeedback({ kind: 'error', text: t('dock.exists') })
          return
        }
        clearConfirm()
        setFeedback(null)
        const withTimer = createMinutes
        let addedTimer = false
        const done = await run(async () => {
          const result = await store.act(sessionId, 'add', { text: value })
          const created = Array.isArray(result?.phrases)
            ? result.phrases.find(item => item.text === value)
            : undefined
          if (withTimer !== null && created !== undefined) {
            await store.act(sessionId, 'timer.set', { phraseId: created.id, minutes: withTimer })
            addedTimer = true
          }
          if (draftRef.current !== null) draftRef.current.value = ''
          setDraft('')
        })
        if (done) {
          setDialog(null)
          setFeedback({
            kind: 'ok',
            text: addedTimer ? t('dock.addedWithTimer', { minutes: withTimer }) : t('dock.added'),
          })
        }
      }

      const remove = async (phraseId) => {
        clearConfirm()
        setFeedback(null)
        setUndo(null)
        let removed = null
        const done = await run(async () => {
          const result = await store.act(sessionId, 'remove', { id: phraseId })
          if (result !== null && typeof result === 'object'
            && result.removed !== null && typeof result.removed === 'object') {
            removed = result.removed
          }
        })
        if (done) {
          if (removed !== null) setUndo(removed)
          else setFeedback({ kind: 'ok', text: t('dock.removed') })
        }
      }

      const undoRemove = async () => {
        if (undo === null) return
        clearConfirm()
        setFeedback(null)
        const payload = undo
        const done = await run(async () => {
          await store.act(sessionId, 'restore', { removed: payload })
        })
        if (done) {
          setUndo(null)
          setFeedback({ kind: 'ok', text: t('dock.restored') })
        }
      }

      const deleteClick = (phraseId) => {
        if (confirmingId === phraseId) {
          void remove(phraseId)
          return
        }
        setConfirmingId(phraseId)
        if (confirmTimerRef.current !== null) clearTimeout(confirmTimerRef.current)
        confirmTimerRef.current = setTimeout(() => {
          confirmTimerRef.current = null
          setConfirmingId(null)
        }, DELETE_CONFIRM_MS)
      }

      const openDetail = (phrase, trigger) => {
        clearConfirm()
        setFeedback(null)
        showDialog({ type: 'detail', phraseId: phrase.id }, trigger)
      }

      const openTimer = (phrase, trigger) => {
        clearConfirm()
        setFeedback(null)
        const timerEntry = timerMap.get(phrase.id)
        setMinutes(timerEntry !== undefined ? String(timerEntry.minutes) : DEFAULT_MINUTES)
        showDialog({ type: 'timer', phraseId: phrase.id }, trigger)
      }

      const openCreate = (trigger) => {
        clearConfirm()
        setFeedback(null)
        setDraft('')
        setCreateMinutes(null)
        showDialog({ type: 'create' }, trigger)
      }

      const saveTimer = async () => {
        if (dialogPhrase === null) return
        if (!Number.isInteger(pickedMinutes) || pickedMinutes < 1 || pickedMinutes > 1440) {
          setFeedback({ kind: 'error', text: t('common.invalidMinutes') })
          return
        }
        clearConfirm()
        setFeedback(null)
        const done = await run(async () => {
          await store.act(sessionId, 'timer.set', { phraseId: dialogPhrase.id, minutes: pickedMinutes })
        })
        if (done) {
          setDialog(null)
          setFeedback({ kind: 'ok', text: t('dock.timerStarted', { minutes: pickedMinutes }) })
        }
      }

      const clearTimer = async () => {
        if (dialogPhrase === null) return
        clearConfirm()
        setFeedback(null)
        const done = await run(async () => {
          await store.act(sessionId, 'timer.clear', { phraseId: dialogPhrase.id })
        })
        if (done) {
          setDialog(null)
          setFeedback({ kind: 'ok', text: t('dock.timerStopped') })
        }
      }

      const button = h('button', {
        ref: buttonRef,
        type: 'button',
        className: 'rh-dock-btn',
        'data-reminder-hub-dock': '',
        'data-active': anyActive ? 'true' : undefined,
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
        'aria-label': t('dock.aria'),
        title: t('dock.aria'),
        onClick: () => {
          if (open) {
            close()
            return
          }
          setFeedback(null)
          clearConfirm()
          setOpen(true)
        },
      }, h(BellGlyph, { size: 14 }))

      const rows = phrases === null
        ? h('p', { className: 'rh-hint' }, t('dock.empty'))
        : phrases.length === 0
          ? h('p', { className: 'rh-hint' }, t('dock.empty'))
          : h('div', { className: 'rh-list' },
            phrases.map(phrase => {
              const timerEntry = timerMap.get(phrase.id)
              const confirming = confirmingId === phrase.id
              return h('div', {
                key: phrase.id,
                className: 'rh-row',
                'data-confirming': confirming ? 'true' : undefined,
              },
              h('button', {
                type: 'button', className: 'rh-row-clock',
                'data-active': timerEntry !== undefined ? 'true' : undefined,
                'aria-label': t(timerEntry !== undefined ? 'dock.clockEdit' : 'dock.clockStart'),
                title: t(timerEntry !== undefined ? 'dock.clockEdit' : 'dock.clockStart'),
                disabled: busy,
                onClick: (event) => openTimer(phrase, event.currentTarget),
              }, h(ClockGlyph, { size: 14 })),
              h(PhraseText, {
                text: phrase.text,
                title: t('dock.detail'),
                onOpen: (trigger) => openDetail(phrase, trigger),
              }),
              h('span', { className: 'rh-row-actions' },
                h('button', {
                  type: 'button', className: 'rh-remind-btn',
                  'aria-label': t('dock.remind'), title: t('dock.remind'),
                  disabled: busy,
                  onClick: () => { void inject(phrase.id) },
                }, h(SendGlyph, { size: 14 })),
                h('button', {
                  type: 'button', className: 'rh-row-del',
                  'data-confirming': confirming ? 'true' : undefined,
                  'aria-label': confirming ? t('dock.confirmDelete') : t('dock.remove'),
                  title: confirming ? t('dock.confirmDelete') : t('dock.remove'),
                  disabled: busy,
                  onClick: () => deleteClick(phrase.id),
                }, confirming ? t('dock.confirmDelete') : '✕')))
            }))

      const errorLine = state.error !== undefined
        ? h('div', { className: 'rh-error' }, t('common.fail', { message: errorMessage(t, state.error) }))
        : null
      const feedbackLine = feedback !== null
        ? h('div', { className: feedback.kind === 'ok' ? 'rh-ok' : 'rh-error' }, feedback.text)
        : null
      const statusParts = []
      if (timers.length > 0) statusParts.push(t('dock.statusFixed', { count: timers.length }))
      if (rotation !== null) statusParts.push(t('dock.statusRotation', { minutes: rotation.minutes }))
      const activeLine = statusParts.length > 0
        ? h('div', { className: 'rh-active-line' },
          h('span', { className: 'rh-status-dot' }),
          t('dock.statusActive') + statusParts.join(t('dock.statusJoin')))
        : null
      const undoLine = undo !== null
        ? h('div', { className: 'rh-undo' },
          h('span', null, t('dock.undoText')),
          h('button', {
            type: 'button', className: 'rh-undo-btn', disabled: busy,
            onClick: () => { void undoRemove() },
          }, t('dock.undo')),
          h('span', null, t('dock.undoTail')))
        : null

      const panel = h(Popover, {
        open, anchorRef: buttonRef, label: t('dock.title'), onClose: close,
      },
      h('div', { className: 'rh-head' },
        h('span', { className: 'rh-title' }, t('dock.title')),
        h('span', { className: 'rh-scope', title: t('dock.scopeTitle') }, t('dock.scope')),
        h('button', {
          type: 'button', className: 'rh-close', 'aria-label': t('common.close'),
          onClick: close,
        }, '✕')),
      activeLine,
      rows,
      errorLine,
      undoLine,
      feedbackLine,
      h('div', { className: 'rh-footer' },
        h('div', { className: 'rh-footer-row' },
          h('span', { className: 'rh-count' }, t('dock.count', { count: phrases === null ? 0 : phrases.length })),
          h('button', {
            type: 'button', className: 'rh-plus',
            'aria-label': t('dock.new'), title: t('dock.new'),
            onClick: (event) => openCreate(event.currentTarget),
          }, '+'))))

      let modal = null
      if (activeDialog !== null && activeDialog.type === 'create') {
        modal = h(Modal, {
          title: t('dock.createTitle'), badge: t('dock.scope'), closeLabel: t('common.close'),
          onClose: closeDialog, width: 'min(460px, calc(100vw - 32px))',
          returnFocusRef,
        },
        h('textarea', {
          ref: draftRef,
          className: 'rh-textarea', rows: 5, defaultValue: '',
          placeholder: t('dock.createPlaceholder'), 'aria-label': t('dock.createPlaceholder'),
          maxLength: 500, autoFocus: true,
          onChange: (event) => setDraft(event.target.value),
          onKeyDown: (event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              void create()
            }
          },
        }),
        h('div', { className: 'rh-footer-row' },
          h('div', { className: 'rh-chips' },
            INTERVAL_CHIPS.map(value => h('button', {
              key: value, type: 'button', className: 'rh-chip',
              'data-selected': createMinutes === value ? 'true' : undefined,
              disabled: busy,
              onMouseDown: (event) => event.preventDefault(),
              onClick: () => setCreateMinutes(current => current === value ? null : value),
            }, t('message.minutes', { n: value })))),
          h('span', { className: 'rh-muted' }, `${draft.length}/500`)),
        feedbackLine,
        h('button', {
          type: 'button', className: 'rh-btn rh-btn-primary rh-submit',
          disabled: busy || draft.trim() === '',
          onClick: () => { void create() },
        }, t('dock.confirm')))
      } else if (activeDialog !== null && activeDialog.type === 'timer' && dialogPhrase !== null) {
        modal = h(Modal, {
          title: t('dock.timerViewTitle'), badge: t('dock.scope'), closeLabel: t('common.close'),
          onClose: closeDialog, width: 'min(480px, calc(100vw - 32px))',
          returnFocusRef,
        },
        h('div', { className: 'rh-quote' }, dialogPhrase.text),
        h('div', { className: 'rh-field' },
          h('span', { className: 'rh-field-label' }, t('dock.intervalLabel')),
          h('div', { className: 'rh-chip-grid' },
            INTERVAL_CHIPS.map(value => h('button', {
              key: value, type: 'button', className: 'rh-chip',
              'data-selected': Number.isInteger(pickedMinutes) && pickedMinutes === value ? 'true' : undefined,
              disabled: busy,
              onClick: () => setMinutes(String(value)),
            }, t('message.minutes', { n: value })))),
          h('div', { className: 'rh-custom' },
            h('span', { className: 'rh-field-label' }, t('dock.customLabel')),
            h('input', {
              type: 'number', min: 1, max: 1440, step: 1,
              className: 'rh-input rh-input-number', value: minutes,
              placeholder: t('message.customPlaceholder'), 'aria-label': t('message.customPlaceholder'),
              onChange: (event) => setMinutes(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void saveTimer()
                }
              },
            }),
            h('span', { className: 'rh-unit' }, t('dock.unit')))),
        dialogTimer !== undefined
          ? h('div', { className: 'rh-status' },
            h('span', null,
              h('span', { className: 'rh-status-dot' }),
              t('dock.activeTimer', { minutes: dialogTimer.minutes })))
          : null,
        feedbackLine,
        h('div', { className: 'rh-actions-row' },
          dialogTimer !== undefined
            ? h('button', {
              type: 'button', className: 'rh-btn rh-danger', disabled: busy,
              onClick: () => { void clearTimer() },
            }, t('dock.disableTimer'))
            : null,
          h('button', {
            type: 'button', className: 'rh-btn rh-btn-primary',
            disabled: busy || minutes.trim() === '',
            onClick: () => { void saveTimer() },
          }, dialogTimer !== undefined ? t('dock.saveTimer') : t('dock.enableTimer'))))
      } else if (activeDialog !== null && activeDialog.type === 'detail' && dialogPhrase !== null) {
        modal = h(Modal, {
          title: t('dock.detailTitle'), badge: t('dock.scope'), closeLabel: t('common.close'),
          onClose: closeDialog, width: 'min(460px, calc(100vw - 32px))',
          returnFocusRef,
        },
        h('p', { className: 'rh-detail' }, dialogPhrase.text),
        h('div', { className: 'rh-status' },
          h('span', null,
            dialogTimer !== undefined ? h('span', { className: 'rh-status-dot' }) : null,
            dialogTimer !== undefined
              ? t('dock.activeTimer', { minutes: dialogTimer.minutes })
              : t('dock.noTimer'))),
        h('div', { className: 'rh-actions-row' },
          h('button', {
            type: 'button', className: 'rh-btn rh-btn-primary',
            onClick: () => openTimer(dialogPhrase),
          }, dialogTimer !== undefined ? t('dock.clockEdit') : t('dock.clockStart'))))
      }

      return h(React.Fragment, null,
        h('span', { className: 'rh-anchor' }, button),
        panel,
        modal,
        h(ReminderToast, { sessionId, t, store }))
    }

    /**
     * Per-message action seat: configure the conversation's rotating periodic reminder.
     * @param {object} props - message id, session, translate function, reminder store.
     * @returns {object | null} the button and its popover.
     */
    function MessageSeat({ messageId, sessionId, t, store }) {
      const state = useReminderState(store, sessionId)
      const [open, setOpen] = React.useState(false)
      const [minutes, setMinutes] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [feedback, setFeedback] = React.useState(null)
      const buttonRef = React.useRef(null)
      const close = React.useCallback(() => setOpen(false), [])
      useRefreshWhileOpen(store, sessionId, open)
      useFeedbackTimeout(feedback, setFeedback)

      const rotation = state.rotation
      const phrases = state.phrases
      const activeMinutes = rotation !== null ? String(rotation.minutes) : ''

      React.useEffect(() => {
        if (!open) return
        if (rotation !== null && minutes === '') setMinutes(String(rotation.minutes))
      }, [open, rotation, minutes])

      React.useEffect(() => {
        setOpen(false)
        setMinutes('')
        setFeedback(null)
      }, [sessionId])

      if (typeof sessionId !== 'string' || sessionId === '') return null

      const noPhrases = phrases !== null && phrases.length === 0
      const selected = minutes !== '' ? minutes : activeMinutes

      const fail = (error) => setFeedback({ kind: 'error', text: t('common.fail', { message: errorMessage(t, error) }) })

      const start = async (value) => {
        const parsed = Number(value)
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1440) {
          setFeedback({ kind: 'error', text: t('common.invalidMinutes') })
          return
        }
        if (busy) return
        setBusy(true)
        setFeedback(null)
        try {
          await store.act(sessionId, 'schedule', { minutes: parsed })
          setMinutes(String(parsed))
          setFeedback({ kind: 'ok', text: t('message.started', { minutes: parsed }) })
        } catch (error) {
          fail(error)
        } finally {
          setBusy(false)
        }
      }

      const stop = async () => {
        if (busy) return
        setBusy(true)
        setFeedback(null)
        try {
          await store.act(sessionId, 'unschedule', {})
          setFeedback({ kind: 'ok', text: t('message.stopped') })
        } catch (error) {
          fail(error)
        } finally {
          setBusy(false)
        }
      }

      const button = h('button', {
        ref: buttonRef,
        type: 'button',
        className: 'rh-msg-btn',
        'data-reminder-hub-message': typeof messageId === 'string' ? messageId : '',
        'data-active': rotation !== null ? 'true' : undefined,
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
        'aria-label': t('message.aria'),
        title: t('message.aria'),
        onClick: () => {
          setFeedback(null)
          setOpen(value => !value)
        },
      }, h(ClockGlyph, { size: 15 }))

      const panel = h(Popover, {
        open, anchorRef: buttonRef, label: t('message.title'), onClose: close,
      },
      h('div', { className: 'rh-head' },
        h('span', { className: 'rh-title' }, t('message.title')),
        h('span', { className: 'rh-scope', title: t('dock.scopeTitle') }, t('dock.scope')),
        h('button', {
          type: 'button', className: 'rh-close', 'aria-label': t('common.close'),
          onClick: close,
        }, '✕')),
      rotation !== null
        ? h('div', { className: 'rh-section' },
          h('div', { className: 'rh-status' },
            h('span', null,
              h('span', { className: 'rh-status-dot' }),
              t('message.active', { minutes: rotation.minutes })),
            h('button', {
              type: 'button', className: 'rh-btn', disabled: busy,
              onClick: () => { void stop() },
            }, t('message.stop'))))
        : null,
      h('div', { className: 'rh-chips' },
        INTERVAL_CHIPS.map(value => h('button', {
          key: value, type: 'button', className: 'rh-chip',
          'data-selected': String(value) === selected ? 'true' : undefined,
          disabled: busy || noPhrases,
          onClick: () => { void start(value) },
        }, t('message.minutes', { n: value })))),
      h('div', { className: 'rh-add' },
        h('input', {
          type: 'number', min: 1, max: 1440, step: 1, className: 'rh-input',
          value: minutes, placeholder: t('message.customPlaceholder'),
          'aria-label': t('message.customPlaceholder'),
          onChange: (event) => setMinutes(event.target.value),
          onKeyDown: (event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              void start(minutes)
            }
          },
        }),
        h('button', {
          type: 'button', className: 'rh-btn rh-btn-primary',
          disabled: busy || minutes === '' || noPhrases,
          onClick: () => { void start(minutes) },
        }, t('message.start'))),
      noPhrases ? h('div', { className: 'rh-error' }, t('error.noPhrases')) : null,
      state.error !== undefined
        ? h('div', { className: 'rh-error' }, t('common.fail', { message: errorMessage(t, state.error) }))
        : null,
      feedback !== null
        ? h('div', { className: feedback.kind === 'ok' ? 'rh-ok' : 'rh-error' }, feedback.text)
        : null,
      )

      return h(React.Fragment, null, button, panel)
    }

    return {
      inject: ['slots', 'locale', 'connection'],
      apply(ctx) {
        for (const [locale, dict] of Object.entries(DICT)) {
          ctx.effect(() => ctx.locale.register(NS, locale, dict))
        }
        const t = ctx.locale.bind(NS)

        ctx.effect(() => {
          if (typeof document === 'undefined') return undefined
          const id = 'reminder-hub-style'
          if (document.getElementById(id) !== null) return undefined
          const style = document.createElement('style')
          style.id = id
          style.textContent = CSS
          document.head.appendChild(style)
          return () => {
            const existing = document.getElementById(id)
            if (existing !== null) existing.remove()
          }
        }, 'reminder-hub: styles')

        const call = async (endpoint, payload) => {
          const result = await ctx.connection.rpc.call('/reminder-hub', endpoint, payload ?? {})
          if (result !== null && typeof result === 'object' && result.ok === true) return result.value
          const error = result !== null && typeof result === 'object' ? result.error : undefined
          const failure = new Error(
            error !== null && typeof error === 'object' && typeof error.message === 'string'
              ? error.message
              : 'reminder-hub request failed',
          )
          if (error !== null && typeof error === 'object' && typeof error.code === 'string') failure.code = error.code
          throw failure
        }

        const store = createReminderStore(call)
        const dock = guarded(DockSeat, 'dock seat')
        const messageSeat = guarded(MessageSeat, 'message seat')

        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'reminder-hub.dock',
          order: 30,
          locale: NS,
          inject: () => ({ t, store }),
        }, dock))

        ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
          name: 'conversation.chat.assistant-actions',
          id: 'reminder-hub.message',
          order: 40,
          locale: NS,
          inject: () => ({ t, store }),
        }, messageSeat))
      },
    }
  },
})
