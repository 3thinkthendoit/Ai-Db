import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import './App.css'
import logoSrc from './assets/logo.svg'
import { ConnectionForm } from './components/ConnectionForm'
import { ConnTypeIcon, connTypeLabel } from './components/ConnTypeIcon'
import { PickConnectionModal } from './components/PickConnectionModal'
import { DbToolTopNav } from './components/DbToolTopNav'
import { SettingsMenu } from './components/SettingsMenu'
import { TasksSidebar } from './components/TasksSidebar'
import { useConfirm } from './components/ConfirmDialog'
import { AgentWorkspace } from './pages/AgentWorkspace'
import { ConnectionsView } from './pages/ConnectionsView'
import { PrefsView } from './pages/PrefsView'
import { QueryView } from './pages/QueryView'
import { AdminView } from './pages/AdminView'
import { DbaReviewView } from './pages/DbaReviewView'
import { PermAdminView } from './pages/PermAdminView'
import { PermApplyView } from './pages/PermApplyView'
import { ProfileView } from './pages/ProfileView'
import { SettingsView } from './pages/SettingsView'
import { SysSettingsView } from './pages/SysSettingsView'
import { AccountSession, AppMode, ChatMessage, Connection, ObjectNode, emptyConnection } from './types'
import { useI18n } from './i18n'
import { canOpenPage } from './lib/navAccess'
import { ensureDbtoolDefault, getUiEdition, type UiEdition } from './uiEdition'
import { isDesktop } from './lib/api'
import {
  createTask,
  loadActiveTaskId,
  loadTasks,
  normalizeTasks,
  saveActiveTaskId,
  saveTasks,
  touchTask,
  Task,
} from './tasks'
import {
  AgentChat,
  Connect,
  DeleteConnection,
  ListConnections,
  ListObjects,
  SetActiveSchema,
  TestConnection,
  UpsertConnection,
  WritesAllowed,
} from './lib/api'
import { WindowSetTitle } from '../wailsjs/runtime/runtime'

const NEW_TASK_ICON =
  'M4 6h11a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3H9l-4 3v-3H7a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3z M19 4v6 M16 7h6'

/** Redis catalog labels are numeric ("0"); accept legacy "db0" and blank → "0". */
function redisSchemaLabel(raw: string | undefined | null): string {
  const s = (raw || '').trim()
  if (!s) return '0'
  const m = /^db(\d+)$/i.exec(s)
  if (m) return m[1]
  return s
}

function preferSchemaForConn(conn: Connection | null | undefined, schemaOptions: string[]): string {
  if (!conn) return schemaOptions[0] || ''
  if (conn.type === 'redis') {
    const prefer = redisSchemaLabel(conn.database)
    if (schemaOptions.length === 0) return prefer
    if (schemaOptions.includes(prefer)) return prefer
    return schemaOptions[0] || prefer
  }
  const prefer = (conn.database || '').trim()
  if (schemaOptions.length === 0) return prefer
  if (prefer && schemaOptions.includes(prefer)) return prefer
  return schemaOptions[0] || prefer
}

interface AppProps {
  /** Web-only; desktop build mounts <App/> with no account chrome. */
  account?: AccountSession
}

function App({ account }: AppProps) {
  const { t } = useI18n()
  const { confirm, confirmNode } = useConfirm()
  const [mode, setMode] = useState<AppMode>('work')
  const [connections, setConnections] = useState<Connection[]>([])
  const [activeConnId, setActiveConnId] = useState('')
  const [connectedIds, setConnectedIds] = useState<Set<string>>(new Set())
  const [objects, setObjects] = useState<ObjectNode[]>([])
  const [editing, setEditing] = useState<Connection | null | undefined>(undefined)
  const [banner, setBanner] = useState('')
  const [tasks, setTasks] = useState<Task[]>(() => loadTasks())
  const [activeTaskId, setActiveTaskId] = useState(() => {
    const id = loadActiveTaskId()
    if (!id) return ''
    const list = loadTasks()
    if (list.some((t) => t.id === id)) return id
    saveActiveTaskId('')
    return ''
  })
  /** null | 进 Query 选库 | Agent 发送前选库 */
  const [pickConnPurpose, setPickConnPurpose] = useState<null | 'query' | 'agent'>(null)
  /** Agent 未选库发送时暂存文案，选完库后交回 AgentWorkspace 续发。 */
  const [pendingAgentSend, setPendingAgentSend] = useState<string | null>(null)
  const [uiEdition, setUiEditionState] = useState<UiEdition>(() => {
    if (isDesktop()) return 'agent'
    ensureDbtoolDefault()
    return getUiEdition()
  })
  const [workSurface, setWorkSurface] = useState<'agent' | 'sql'>(() => {
    if (isDesktop()) return 'agent'
    ensureDbtoolDefault()
    return getUiEdition() === 'dbtool' ? 'sql' : 'agent'
  })
  const [activeSchema, setActiveSchema] = useState('')
  /** Last schema successfully applied to the live driver (UI revert target). */
  const appliedSchemaRef = useRef('')
  /** Source of truth for in-flight history reads; avoid `ref = state` each render (clobbers optimistic writes). */
  const tasksRef = useRef(tasks)
  const [schemaMenuOpen, setSchemaMenuOpen] = useState(false)
  const [nodeMenuOpen, setNodeMenuOpen] = useState(false)
  const schemaMenuRoot = useRef<HTMLDivElement>(null)
  const nodeMenuRoot = useRef<HTMLDivElement>(null)

  const persistTasks = useCallback((next: Task[]) => {
    tasksRef.current = next
    setTasks(next)
    saveTasks(next)
  }, [])

  useEffect(() => {
    function onEdition(e: Event) {
      const v = (e as CustomEvent<UiEdition>).detail
      if (v !== 'agent' && v !== 'dbtool') return
      setUiEditionState(v)
      setWorkSurface(v === 'dbtool' ? 'sql' : 'agent')
      setMode('work')
    }
    window.addEventListener('aidb-ui-edition', onEdition)
    return () => window.removeEventListener('aidb-ui-edition', onEdition)
  }, [])

  const selectTask = useCallback((id: string) => {
    setActiveTaskId(id)
    saveActiveTaskId(id)
    const task = tasks.find((x) => x.id === id)
    if (task) setActiveConnId(task.connectionId)
    setMode('work')
    setWorkSurface('agent')
  }, [tasks])

  function openQuerySurface(connectionId?: string) {
    setMode('work')
    setWorkSurface('sql')
    if (connectionId) {
      setActiveConnId(connectionId)
      void handleConnect(connectionId)
    }
  }

  /** Home / Settings → Query: bind a connection first when no task is open. */
  function requestOpenQuery() {
    if (activeTask) {
      openQuerySurface(activeTask.connectionId)
      return
    }
    if (connections.length === 0) {
      if (isDesktop()) {
        setMode('connections')
        return
      }
      const role = account?.role || 'user'
      if (canOpenPage(role, 'sys')) setMode('sys')
      else if (canOpenPage(role, 'permApply')) setMode('permApply')
      else setBanner(t('work.node.empty'))
      return
    }
    setPickConnPurpose('query')
  }

  function openWorkPage(page: AppMode) {
    const role = account?.role || 'user'
    const desktop = isDesktop()
    if (!desktop && (page === 'connections' || page === 'settings')) {
      if (canOpenPage(role, 'sys')) {
        setMode('sys')
        return
      }
    }
    if (page !== 'query' && !canOpenPage(role, page, desktop)) {
      setBanner(t('nav.forbidden'))
      return
    }
    if (page === 'query') {
      requestOpenQuery()
      return
    }
    setMode(page)
  }

  const menuActivePage: AppMode = mode === 'work' && workSurface === 'sql' ? 'query' : mode

  const reload = useCallback(async () => {
    const list = (await ListConnections()) as unknown as Connection[]
    setConnections(list || [])
    // 不自动选第一个连接：首页 / 新建任务应为「未选择」，发送时再提示选库。
  }, [])

  useEffect(() => {
    void reload().catch((e) => setBanner(String(e)))
  }, [reload])

  useEffect(() => {
    function onDoc(e: MouseEvent) {
      const t = e.target as Node
      if (schemaMenuRoot.current && !schemaMenuRoot.current.contains(t)) {
        setSchemaMenuOpen(false)
      }
      if (nodeMenuRoot.current && !nodeMenuRoot.current.contains(t)) {
        setNodeMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [])

  const activeTask = useMemo(
    () => tasks.find((x) => x.id === activeTaskId) || null,
    [tasks, activeTaskId]
  )

  // 任务列表被清理后，丢掉孤儿 activeTaskId，避免空白「对话模式」。
  useEffect(() => {
    if (activeTaskId && !activeTask) {
      setActiveTaskId('')
      saveActiveTaskId('')
    }
  }, [activeTask, activeTaskId])

  const workConnId = activeTask?.connectionId || activeConnId

  const activeConn = useMemo(
    () => connections.find((c) => c.id === workConnId) || null,
    [connections, workConnId]
  )

  // Native window title bar: "AI-DB — 未命名任务 · jd-test"
  useEffect(() => {
    if (typeof window === 'undefined' || !(window as unknown as { runtime?: unknown }).runtime) return
    const base = 'AI-DB'
    const name = activeTask?.name || (activeTask ? t('ss.unnamedTask') : '')
    const title = !activeTask
      ? base
      : activeConn?.name
        ? `${base} — ${name} · ${activeConn.name}`
        : `${base} — ${name}`
    WindowSetTitle(title)
  }, [activeTask, activeConn, t])

  const refreshObjects = useCallback(async () => {
    if (!workConnId || !connectedIds.has(workConnId)) {
      setObjects([])
      return
    }
    try {
      const nodes = (await ListObjects(workConnId)) as unknown as ObjectNode[]
      setObjects(nodes || [])
    } catch (e: any) {
      setBanner(String(e?.message || e))
      setObjects([])
    }
  }, [workConnId, connectedIds])

  useEffect(() => {
    void refreshObjects()
  }, [refreshObjects])

  // Query 需要对象树，进入 SQL 面再连；Agent 选节点不连，发送时再连。
  useEffect(() => {
    if (mode !== 'work' || workSurface !== 'sql' || !workConnId || connectedIds.has(workConnId)) return
    void handleConnect(workConnId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, workSurface, workConnId])

  const schemaOptions = useMemo(
    () =>
      objects
        .filter((n) => n.kind === 'schema' || n.kind === 'database')
        .map((n) => n.name)
        .filter(Boolean),
    [objects]
  )

  // Keep / default the selected schema when objects or connection change.
  useEffect(() => {
    if (!workConnId) {
      setActiveSchema('')
      appliedSchemaRef.current = ''
      return
    }
    if (schemaOptions.length === 0) {
      // Objects still loading / empty — seed from connection default (App owns schema; QueryView must not clear).
      setActiveSchema(preferSchemaForConn(activeConn, []))
      return
    }
    setActiveSchema((prev) => {
      if (prev && schemaOptions.includes(prev)) return prev
      // Legacy Redis sessions may still hold "db0" while catalog lists "0".
      if (activeConn?.type === 'redis' && prev) {
        const n = redisSchemaLabel(prev)
        if (schemaOptions.includes(n)) return n
      }
      return preferSchemaForConn(activeConn, schemaOptions)
    })
  }, [workConnId, schemaOptions, activeConn])

  // Push UI-selected catalog into the live driver (MySQL USE / PG database switch / Redis Options.DB).
  // Go Manager already waits ~3s for Expand/query refs; one short frontend retry is enough.
  useEffect(() => {
    if (!workConnId || !connectedIds.has(workConnId) || !activeSchema) return
    if (schemaOptions.length === 0 || !schemaOptions.includes(activeSchema)) return
    const want = activeSchema
    const connId = workConnId
    let cancelled = false
    void (async () => {
      const trySwitch = () => SetActiveSchema(connId, want)
      try {
        await trySwitch()
        if (cancelled) return
        appliedSchemaRef.current = want
        return
      } catch (e: any) {
        const msg = String(e?.message || e)
        if (/connection busy/i.test(msg) && !cancelled) {
          await new Promise((r) => setTimeout(r, 80))
          if (cancelled) return
          try {
            await trySwitch()
            if (cancelled) return
            appliedSchemaRef.current = want
            return
          } catch (e2: any) {
            if (cancelled) return
            setBanner(String(e2?.message || e2))
          }
        } else if (!cancelled) {
          setBanner(msg)
        }
      }
      if (cancelled) return
      // Revert to last successfully applied schema (not prefer===want no-op).
      const fallback =
        (appliedSchemaRef.current && schemaOptions.includes(appliedSchemaRef.current)
          ? appliedSchemaRef.current
          : preferSchemaForConn(activeConn, schemaOptions)) || ''
      setActiveSchema((prev) => (prev === want ? fallback : prev))
    })()
    return () => {
      cancelled = true
    }
  }, [workConnId, connectedIds, activeSchema, schemaOptions, activeConn])

  async function handleConnect(id: string): Promise<boolean> {
    setBanner('')
    try {
      await Connect(id)
      setConnectedIds((prev) => new Set(prev).add(id))
      setActiveConnId(id)
      const schema = activeSchema.trim()
      if (schema && schemaOptions.includes(schema)) {
        try {
          await SetActiveSchema(id, schema)
          appliedSchemaRef.current = schema
        } catch { /* effect retries when options settle */ }
      }
      return true
    } catch (e: any) {
      setBanner(String(e?.message || e))
      return false
    }
  }

  async function handleDeleteConn(id: string) {
    if (!(await confirm(t('conn.deleteConfirm')))) return
    await DeleteConnection(id)
    setConnectedIds((prev) => {
      const n = new Set(prev)
      n.delete(id)
      return n
    })
    if (activeConnId === id) setActiveConnId('')
    const nextTasks = tasks.filter((task) => task.connectionId !== id)
    persistTasks(nextTasks)
    if (activeTask && activeTask.connectionId === id) {
      setActiveTaskId('')
      saveActiveTaskId('')
    }
    await reload()
  }

  /** 回软件首页：无任务 / 无预选连接；发送时再弹窗选库。 */
  function goHomeClearConnection() {
    setActiveTaskId('')
    saveActiveTaskId('')
    setActiveConnId('')
    setActiveSchema('')
    setSchemaMenuOpen(false)
    setNodeMenuOpen(false)
    setPickConnPurpose(null)
    setPendingAgentSend(null)
    setMode('work')
    setWorkSurface('agent')
  }

  function handleNewTask() {
    goHomeClearConnection()
  }

  function selectWorkNode(id: string) {
    setNodeMenuOpen(false)
    setSchemaMenuOpen(false)
    setBanner('')
    if (!id || id === workConnId) return
    // Agent 任务已有对话时不可换绑连接（与 AgentWorkspace 一致）；Query 面允许切换。
    if (activeTask && activeTask.connectionId !== id) {
      if (workSurface !== 'sql' && activeTask.messages.length > 0) {
        setBanner(t('work.node.taskLocked'))
        return
      }
      persistTasks(
        tasksRef.current.map((task) =>
          task.id === activeTask.id ? touchTask(task, { connectionId: id }) : task
        )
      )
    }
    setActiveConnId(id)
    if (workSurface === 'sql') void handleConnect(id)
  }

  function ensureTask(connectionId: string): string {
    if (activeTask) {
      if (connectionId && activeTask.connectionId !== connectionId && activeTask.messages.length === 0) {
        persistTasks(
          tasksRef.current.map((task) =>
            task.id === activeTask.id ? touchTask(task, { connectionId }) : task
          )
        )
        setActiveConnId(connectionId)
      }
      return activeTask.id
    }
    if (!connectionId) return ''
    const task = createTask('', connectionId)
    persistTasks(normalizeTasks([task, ...tasksRef.current]))
    setActiveTaskId(task.id)
    saveActiveTaskId(task.id)
    setActiveConnId(connectionId)
    return task.id
  }

  function upsertTaskMessages(list: Task[], taskId: string, history: ChatMessage[], connectionId?: string): Task[] {
    const idx = list.findIndex((task) => task.id === taskId)
    if (idx < 0) {
      return normalizeTasks([
        {
          id: taskId,
          name: '',
          connectionId: connectionId || '',
          updatedAt: new Date().toISOString(),
          messages: history,
        },
        ...list,
      ])
    }
    return list.map((task) =>
      task.id === taskId ? touchTask(task, { messages: history }) : task
    )
  }

  /** Replace task history (clear / absolute). Syncs tasksRef immediately. */
  function updateTaskHistoryFor(taskId: string, history: ChatMessage[], connectionId?: string) {
    if (!taskId) return
    persistTasks(upsertTaskMessages(tasksRef.current, taskId, history, connectionId))
  }

  function getTaskMessages(taskId: string): ChatMessage[] {
    return tasksRef.current.find((task) => task.id === taskId)?.messages || []
  }

  /** Append without clobbering concurrent turns (Agent ↔ AI分析). */
  function appendTaskMessages(taskId: string, messages: ChatMessage[], connectionId?: string) {
    if (!taskId || messages.length === 0) return
    const list = tasksRef.current
    const existing = list.find((task) => task.id === taskId)
    const prior = existing?.messages || []
    persistTasks(
      upsertTaskMessages(list, taskId, [...prior, ...messages], connectionId || existing?.connectionId)
    )
  }

  /** Drop one user turn by content (last match); keeps messages after it. */
  function removeTaskUserMessage(taskId: string, content: string) {
    if (!taskId) return
    const list = tasksRef.current
    const existing = list.find((task) => task.id === taskId)
    if (!existing) return
    let idx = -1
    for (let i = existing.messages.length - 1; i >= 0; i--) {
      const m = existing.messages[i]
      if (m.role === 'user' && m.content === content) {
        idx = i
        break
      }
    }
    if (idx < 0) return
    const history = [...existing.messages.slice(0, idx), ...existing.messages.slice(idx + 1)]
    persistTasks(upsertTaskMessages(list, taskId, history, existing.connectionId))
  }

  /** Query「AI分析」：留在结果区展示，同时把对话写入当前任务（Agent 模式可见）。 */
  async function runAiAnalyze(sql: string): Promise<string> {
    const prompt = t('query.agentExplainPrompt', { sql })
    let connId = workConnId
    if (!connId) {
      if (connections.length === 1) connId = connections[0].id
      else if (connections.length === 0) throw new Error(t('chat.pickConn.empty'))
      else throw new Error(t('chat.pickConn.hint'))
    }
    if (!connectedIds.has(connId)) {
      const ok = await handleConnect(connId)
      if (!ok) throw new Error(t('agent.needConnect'))
    }
    let confirmWrites = false
    try {
      if (await WritesAllowed()) {
        if (!(await confirm(t('agent.writeConfirm')))) {
          throw new Error(t('query.aiCancelled'))
        }
        confirmWrites = true
      }
    } catch (e: any) {
      if (String(e?.message || e) === t('query.aiCancelled')) throw e
      /* read-only config */
    }
    const tid = ensureTask(connId)
    if (!tid) throw new Error(t('agent.needConnect'))
    const prior = getTaskMessages(tid)
    appendTaskMessages(tid, [{ role: 'user', content: prompt, createdAt: Date.now() }], connId)
    try {
      const res = await AgentChat({
        connectionId: connId,
        history: prior.map((m) => ({ role: m.role, content: m.content })),
        message: prompt,
        confirmWrites,
        preferredSchema: activeSchema || '',
      } as any)
      const final = String(res?.final || '')
      appendTaskMessages(tid, [{ role: 'assistant', content: final, createdAt: Date.now() }], connId)
      return final
    } catch (e: any) {
      removeTaskUserMessage(tid, prompt)
      throw e
    }
  }

  const workspaceHistory = activeTask?.messages || []

  // DB 工具版始终无任务侧栏；SQL 面隐藏任务侧栏（Agent 任务菜单只属于 Agent 面）。
  // Web SQL 面入口由顶部导航提供；桌面 SQL 面入口由对象树底部设置插槽提供。
  const dbtool = uiEdition === 'dbtool'
  const webTopNav = !isDesktop() && !!account
  const hideTaskSidebar =
    dbtool || (mode === 'work' && workSurface === 'sql')

  return (
    <div className={`layout${hideTaskSidebar ? ' sql-focus' : ''}${webTopNav ? ' dbtool-edition' : ''}`}>
      {webTopNav && (
        <DbToolTopNav
          activePage={menuActivePage}
          onPage={openWorkPage}
          account={{
            username: account.username,
            role: account.role,
            displayName: account.displayName,
            avatar: account.avatar,
            onLogout: account.onLogout,
          }}
        />
      )}
      {!hideTaskSidebar && (
        <aside className="sidebar">
          <div className="brand">
            <img className="brand-mark" src={logoSrc} alt="AI-DB" />
            <div>
              <div className="brand-title">AI-DB</div>
              <div className="brand-sub">{t('app.brand.sub')}</div>
            </div>
          </div>

          <nav className="sidebar-nav">
            <button
              type="button"
              className="nav-btn"
              onClick={handleNewTask}
            >
              <svg className="nav-icon" width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
                <path d={NEW_TASK_ICON} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {t('app.nav.newTask')}
            </button>
          </nav>

          <div className="ssb-wrap">
            <TasksSidebar
              tasks={tasks}
              connections={connections}
              activeTaskId={activeTaskId}
              onOpen={(id) => selectTask(id)}
              onRename={(id, name) => {
                persistTasks(
                  tasksRef.current.map((task) => (task.id === id ? touchTask(task, { name }) : task))
                )
              }}
              onDelete={(id) => {
                const next = tasksRef.current.filter((task) => task.id !== id)
                persistTasks(next)
                if (activeTaskId === id) {
                  setActiveTaskId('')
                  saveActiveTaskId('')
                }
              }}
            />
          </div>

          <div className="posture">
            <SettingsMenu
              activePage={menuActivePage}
              onPage={openWorkPage}
              account={
                account
                  ? {
                      username: account.username,
                      role: account.role,
                      displayName: account.displayName,
                      avatar: account.avatar,
                      onLogout: account.onLogout,
                    }
                  : undefined
              }
            />
          </div>
        </aside>
      )}

      <main className="main">
        {banner && <div className="banner" onClick={() => setBanner('')}>{banner}</div>}

        {/* Keep workbench mounted across Settings/Connections/Prefs so Query tabs survive. */}
        <div className={`work-surface${mode === 'work' ? '' : ' is-hidden'}`} aria-hidden={mode !== 'work'}>
            {(() => {
              const workBar = (
                <header className="work-bar">
                  <div className="work-bar-left">
                    <div className="work-bar-field work-bar-node-pick">
                      <span className="work-bar-field-label">{t('work.node')}</span>
                      <div className="host-menu-wrap work-bar-field-control" ref={nodeMenuRoot}>
                        <button
                          type="button"
                          className={`tool-pill meta-btn work-node-btn${nodeMenuOpen ? ' open' : ''}${activeConn ? '' : ' muted'}`}
                          title={
                            activeConn
                              ? t('work.node.hint', { name: `${activeConn.name} · ${connTypeLabel(activeConn.type)}` })
                              : t('work.node.pick')
                          }
                          onClick={() => {
                            setSchemaMenuOpen(false)
                            setNodeMenuOpen((v) => !v)
                          }}
                        >
                          {activeConn ? (
                            <ConnTypeIcon type={activeConn.type} size={14} />
                          ) : (
                            <span className="work-bar-node-ico-placeholder" aria-hidden />
                          )}
                          <span className={`conn-dot${workConnId && connectedIds.has(workConnId) ? ' on' : ''}`} />
                          <strong className="work-bar-node-label">
                            {activeConn
                              ? `${activeConn.name} · ${activeConn.host}:${activeConn.port}`
                              : t('work.node.offline')}
                          </strong>
                          <span className="caret-down">{nodeMenuOpen ? '▴' : '▾'}</span>
                        </button>
                        {nodeMenuOpen && (
                          <div className="host-menu" role="listbox">
                            {connections.length === 0 ? (
                              <button type="button" className="model-menu-item" disabled>
                                {t('work.node.empty')}
                              </button>
                            ) : (
                              connections.map((c) => (
                                <button
                                  key={c.id}
                                  type="button"
                                  className={`model-menu-item work-node-menu-item${c.id === workConnId ? ' on' : ''}`}
                                  onClick={() => selectWorkNode(c.id)}
                                >
                                  <ConnTypeIcon type={c.type} size={14} />
                                  <span className={`conn-dot${connectedIds.has(c.id) ? ' on' : ''}`} />
                                  <span className="work-node-menu-text">
                                    <span className="work-node-menu-name">{c.name}</span>
                                    <span className="work-node-menu-meta">
                                      {connTypeLabel(c.type)} · {c.host}:{c.port}
                                    </span>
                                  </span>
                                </button>
                              ))
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="work-bar-field work-bar-schema-pick">
                      <span className="work-bar-field-label">{t('work.schema')}</span>
                      <div className="host-menu-wrap work-bar-field-control" ref={schemaMenuRoot}>
                        <button
                          type="button"
                          className={`tool-pill meta-btn work-schema-btn${schemaMenuOpen ? ' open' : ''}`}
                          title={activeSchema ? t('work.schema.hint', { name: activeSchema }) : t('work.schema.pick')}
                          disabled={!workConnId || !connectedIds.has(workConnId)}
                          onClick={() => {
                            setNodeMenuOpen(false)
                            setSchemaMenuOpen((v) => !v)
                          }}
                        >
                          <strong className="work-bar-schema-name">{activeSchema || t('work.schema.pick')}</strong>
                          <span className="caret-down">{schemaMenuOpen ? '▴' : '▾'}</span>
                        </button>
                        {schemaMenuOpen && (
                          <div className="host-menu" role="listbox">
                            {schemaOptions.length === 0 ? (
                              <button type="button" className="model-menu-item" disabled>
                                {t('work.schema.empty')}
                              </button>
                            ) : (
                              schemaOptions.map((name) => (
                                <button
                                  key={name}
                                  type="button"
                                  className={`model-menu-item${name === activeSchema ? ' on' : ''}`}
                                  onClick={() => {
                                    setActiveSchema(name)
                                    setSchemaMenuOpen(false)
                                  }}
                                >
                                  {name}
                                </button>
                              ))
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="work-bar-right">
                    <div className="seg" role="tablist" aria-label="Agent / Query">
                      <button
                        type="button"
                        className={workSurface === 'agent' ? 'on' : ''}
                        onClick={() => setWorkSurface('agent')}
                      >
                        {t('work.view.agent')}
                      </button>
                      <button
                        type="button"
                        className={workSurface === 'sql' ? 'on' : ''}
                        onClick={() => setWorkSurface('sql')}
                      >
                        {t('work.view.sql')}
                      </button>
                    </div>
                  </div>
                </header>
              )
              return (
                <>
                  {/* Agent keeps work-bar above chat; Query renders it inside the content pane. */}
                  {workSurface === 'agent' && !!activeTask && workBar}
                  <div className="work-surface-body">
                    <div className={`work-surface-panel${workSurface === 'agent' ? '' : ' is-hidden'}`}>
                      <AgentWorkspace
                        taskId={activeTaskId}
                        connectionId={workConnId}
                        connected={!!workConnId && connectedIds.has(workConnId)}
                        connections={connections}
                        connectionName={activeConn?.name || ''}
                        preferredSchema={activeSchema}
                        history={workspaceHistory}
                        onSelectConnection={(id) => {
                          setBanner('')
                          setActiveConnId(id)
                          if (activeTask && activeTask.messages.length === 0) {
                            persistTasks(tasksRef.current.map((task) =>
                              task.id === activeTask.id ? touchTask(task, { connectionId: id }) : task
                            ))
                          }
                        }}
                        onEnsureConnected={handleConnect}
                        onGotoQuery={requestOpenQuery}
                        onGotoConnections={() => openWorkPage('connections')}
                        onGotoSettings={() => openWorkPage('settings')}
                        onEnsureTask={ensureTask}
                        onGetHistory={getTaskMessages}
                        onAppendMessages={appendTaskMessages}
                        onRemoveUserMessage={removeTaskUserMessage}
                        onHistoryChangeFor={updateTaskHistoryFor}
                        onRequestPickConnection={(text) => {
                          setPendingAgentSend(text)
                          setPickConnPurpose('agent')
                        }}
                        pendingSendAfterPick={pendingAgentSend}
                        onPendingSendConsumed={() => setPendingAgentSend(null)}
                      />
                    </div>
                    <div className={`work-surface-panel${workSurface === 'sql' ? '' : ' is-hidden'}`}>
                      <QueryView
                        active={mode === 'work' && workSurface === 'sql'}
                        connectionId={workConnId}
                        connected={!!workConnId && connectedIds.has(workConnId)}
                        connType={activeConn?.type || 'mysql'}
                        objects={objects}
                        activeSchema={activeSchema}
                        onRefreshObjects={refreshObjects}
                        onActiveSchemaChange={setActiveSchema}
                        onAiAnalyze={runAiAnalyze}
                        toolbar={workSurface === 'sql' ? workBar : undefined}
                        settingsSlot={
                          isDesktop() ? (
                            <SettingsMenu
                              activePage={menuActivePage}
                              onPage={openWorkPage}
                              account={
                                account
                                  ? {
                                      username: account.username,
                                      role: account.role,
                                      displayName: account.displayName,
                                      avatar: account.avatar,
                                      onLogout: account.onLogout,
                                    }
                                  : undefined
                              }
                            />
                          ) : undefined
                        }
                      />
                    </div>
                  </div>
                </>
              )
            })()}
          </div>
        {mode === 'connections' && (isDesktop() || account?.role === 'admin') && (
          <div className="conn-page">
            <ConnectionsView
              connections={connections}
              connectedIds={connectedIds}
              activeId={activeConnId}
              onSelect={setActiveConnId}
              onEdit={(c) => setEditing(c)}
              onDelete={handleDeleteConn}
              onAdd={() => setEditing(emptyConnection())}
            />
          </div>
        )}
        {mode === 'sys' && account?.role === 'admin' && (
          <SysSettingsView
            connections={connections}
            connectedIds={connectedIds}
            activeId={activeConnId}
            onSelect={setActiveConnId}
            onEdit={(c) => setEditing(c)}
            onDelete={handleDeleteConn}
            onAdd={() => setEditing(emptyConnection())}
          />
        )}
        {mode === 'prefs' && <PrefsView />}
        {mode === 'settings' && (isDesktop() || account?.role === 'admin') && (
          <div className="conn-page">
            <SettingsView />
          </div>
        )}
        {mode === 'profile' && account && (
          <ProfileView onUpdated={account.onProfileUpdated} />
        )}
        {mode === 'admin' && (account?.role === 'admin' || account?.role === 'dba') && (
          <AdminView selfUsername={account.username} />
        )}
        {mode === 'perms' && (account?.role === 'admin' || account?.role === 'dba') && <PermAdminView />}
        {mode === 'permApply' && !!account && <PermApplyView />}
        {mode === 'dba' && !!account && <DbaReviewView viewerRole={account.role} />}
      </main>

      {pickConnPurpose && (
        <PickConnectionModal
          connections={connections}
          defaultConnectionId={pickConnPurpose === 'query' ? (activeConnId || '') : ''}
          hint={t(pickConnPurpose === 'agent' ? 'work.pickConn.hintAgent' : 'work.pickConn.hint')}
          confirmLabel={t(pickConnPurpose === 'agent' ? 'work.pickConn.confirm' : 'work.pickConn.open')}
          onClose={() => {
            setPickConnPurpose(null)
            setPendingAgentSend(null)
          }}
          onManage={() => {
            setPickConnPurpose(null)
            setPendingAgentSend(null)
            openWorkPage(isDesktop() ? 'connections' : account?.role === 'admin' ? 'sys' : 'permApply')
          }}
          onPick={(id) => {
            const purpose = pickConnPurpose
            setPickConnPurpose(null)
            if (purpose === 'agent') {
              setActiveConnId(id)
              // pendingAgentSend 留给 AgentWorkspace 在 connectionId 就绪后续发
              return
            }
            setPendingAgentSend(null)
            // Reuse an empty unnamed task on the same connection to avoid sidebar spam.
            const existing = tasks.find(
              (task) => !task.name.trim() && task.connectionId === id && task.messages.length === 0
            )
            const task = existing || createTask('', id)
            if (!existing) persistTasks([task, ...tasks])
            setActiveTaskId(task.id)
            saveActiveTaskId(task.id)
            openQuerySurface(id)
          }}
        />
      )}

      {editing !== undefined && (
        <ConnectionForm
          initial={editing}
          onClose={() => setEditing(undefined)}
          onSave={async (c) => {
            const saved = (await UpsertConnection(c as any)) as unknown as Connection
            await reload()
            setActiveConnId(saved.id)
          }}
          onTest={async (c) => {
            await TestConnection(c as any)
          }}
        />
      )}
      {confirmNode}
    </div>
  )
}

export default App
