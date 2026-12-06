import { createHash, randomUUID } from 'node:crypto'
import { basename, join, posix } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  Activity,
  AgentState,
  Connection,
  ConversationProvider,
  LatexChatAttachment,
  LatexChatMode,
  LatexChatPurpose,
  LatexChatScope,
  LatexComment,
  LatexCompiler,
  LatexInlineEditHistory,
  LatexInlineEditStatus,
  LatexProjectDetails,
  LatexSection,
  LaunchProfile,
  Project,
  ProjectAction,
  ProjectType,
  TerminalBackend,
  TerminalSession,
  TerminalSessionKind
} from '../shared/types'
import { normalizeProjectIcon } from '../shared/project-icon'
import { validateLatexCompiler } from '../shared/latexCompiler'
import { validateQuickNotes, type QuickNotesDocument } from '../shared/quickNotes'
import { DEFAULT_POWER_SAVING, validatePowerSaving, type PowerSavingSettings } from '../shared/powerSaving'
import { MARKDOWN_HISTORY_LIMIT, MARKDOWN_PREVIEW_BYTE_LIMIT, type MarkdownViewerEntry, type MarkdownViewerSummary } from '../shared/markdownViewer'
import type {
  PanePilotTmuxLatexMetadata,
  PanePilotTmuxMetadata
} from './tmux-metadata'

const OUTPUT_LIMIT = 512 * 1024
const OUTPUT_CHUNK_LIMIT = 4 * 1024
const STATE_PRIORITY: AgentState[] = [
  'needs-input',
  'needs-attention',
  'running',
  'response-ready',
  'idle',
  'error',
  'completed'
]

type ConnectionRow = {
  id: string
  kind: 'local' | 'ssh'
  name: string
  ssh_alias: string | null
}

type ProjectRow = {
  id: string
  type: ProjectType
  name: string
  icon: string | null
  connection_id: string
  folder: string
  repository_url: string | null
  state: AgentState
  archived: number
  created_at: string
  updated_at: string
}

type LatexProjectRow = {
  project_id: string
  main_file: string
  overleaf_url: string | null
  context_folder: string
  compiler: LatexCompiler
}

type LatexSectionRow = {
  id: string
  project_id: string
  title: string
  level: number
  source_file: string
  start_line: number
  end_line: number
  ordinal: number
  missing: number
  updated_at: string
}

type LatexChatRow = {
  terminal_session_id: string
  project_id: string
  purpose: LatexChatPurpose
  scope: LatexChatScope
  section_id: string | null
  mode: LatexChatMode
  created_at: string
}

type LatexInlineEditRow = {
  id: string
  project_id: string
  terminal_session_id: string
  relative_path: string
  instruction: string
  original_text: string
  replacement_text: string | null
  model_output: string | null
  start_line: number
  start_column: number
  end_line: number
  end_column: number
  prefix_context: string
  suffix_context: string
  status: LatexInlineEditStatus
  error: string | null
  created_at: string
  updated_at: string
  rolled_back_at: string | null
}

type LatexCommentRow = {
  id: string
  project_id: string
  relative_path: string
  body: string
  selected_text: string
  start_line: number
  start_column: number
  end_line: number
  end_column: number
  prefix_context: string
  suffix_context: string
  created_at: string
  updated_at: string
}

export interface ParsedLatexSection {
  title: string
  level: number
  sourceFile: string
  startLine: number
  endLine: number
  ordinal: number
}

export interface LatexEditSnapshot {
  relativePath: string
  content: string
  createdAt: string
}

type SessionRow = {
  id: string
  project_id: string
  session_kind: TerminalSessionKind
  name: string
  profile: LaunchProfile
  provider_session_id: string | null
  provider_session_name: string | null
  custom_command: string | null
  backend: TerminalBackend
  tmux_name: string | null
  state: AgentState
  dangerous_mode: number
  archived: number
  pinned: number
  flagged: number
  reboot_recovery_pending: number
  output: string
  created_at: string
  updated_at: string
}

type ProjectActionRow = {
  id: string
  project_id: string
  name: string
  command: string
  last_session_id: string | null
  created_at: string
  updated_at: string
}

type ActivityRow = {
  id: string
  project_id: string
  session_id: string | null
  kind: string
  message: string
  created_at: string
}

type PortForwardRow = {
  id: string
  connection_id: string
  name: string
  bind_address: '127.0.0.1'
  local_port: number
  remote_host: string
  remote_port: number
  created_at: string
}

type GoogleDriveConnectionRow = {
  project_id: string
  remote_name: string
  folder_path: string
  folder_id: string | null
  connected_at: string
  updated_at: string
}

type GoogleDriveFileRow = {
  project_id: string
  relative_path: string
  drive_file_id: string
  web_view_link: string
  updated_at: string
}

export interface StoredPortForward {
  id: string
  connectionId: string
  name: string
  bindAddress: '127.0.0.1'
  localPort: number
  remoteHost: string
  remotePort: number
  createdAt: string
}

export interface StoredGoogleDriveConnection {
  projectId: string
  remoteName: string
  folderPath: string
  folderId: string | null
  connectedAt: string
  updatedAt: string
}

export interface StoredGoogleDriveFile {
  projectId: string
  relativePath: string
  driveFileId: string
  webViewLink: string
  updatedAt: string
}

export interface DiscoveredTmuxSessionUpsert {
  session: TerminalSession
  changed: boolean
}

function now(): string {
  return new Date().toISOString()
}

function retainedTerminalOutput(data: string): string {
  const encoded = Buffer.from(data, 'utf8')
  if (encoded.length <= OUTPUT_LIMIT) return data
  let start = encoded.length - OUTPUT_LIMIT
  while (start < encoded.length && (encoded[start] & 0xc0) === 0x80) start += 1
  return encoded.subarray(start).toString('utf8')
}

function terminalOutputChunks(data: string, bounded = true): string[] {
  const retained = Buffer.from(
    bounded ? retainedTerminalOutput(data) : data,
    'utf8'
  )
  const chunks: string[] = []
  for (let start = 0; start < retained.length; ) {
    let end = Math.min(retained.length, start + OUTPUT_CHUNK_LIMIT)
    while (end < retained.length && (retained[end] & 0xc0) === 0x80) end -= 1
    chunks.push(retained.subarray(start, end).toString('utf8'))
    start = end
  }
  return chunks
}

function terminalOutputPrefix(
  data: string,
  maximumBytes: number
): { prefix: string; remainder: string } {
  if (maximumBytes <= 0) return { prefix: '', remainder: data }
  const encoded = Buffer.from(data, 'utf8')
  if (encoded.length <= maximumBytes) return { prefix: data, remainder: '' }
  let end = maximumBytes
  while (end > 0 && (encoded[end] & 0xc0) === 0x80) end -= 1
  if (end === 0) return { prefix: '', remainder: data }
  return {
    prefix: encoded.subarray(0, end).toString('utf8'),
    remainder: encoded.subarray(end).toString('utf8')
  }
}

export function validatedActionId(value: string): string {
  const id = value.trim().toLowerCase()
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)
  ) {
    throw new Error('Action IDs must be UUIDs.')
  }
  return id
}

export function validatedActionName(value: string): string {
  const name = value.trim()
  if (!name) throw new Error('Action name cannot be empty.')
  if (name.length > 80) throw new Error('Action names must be 80 characters or fewer.')
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    throw new Error('Action names cannot contain control characters.')
  }
  return name
}

export function validatedActionCommand(value: string): string {
  const command = value.trim()
  if (!command) throw new Error('Action command cannot be empty.')
  if (command.length > 4_096) {
    throw new Error('Action commands must be 4,096 characters or fewer.')
  }
  if (command.includes('\0')) throw new Error('Action commands cannot contain null bytes.')
  return command
}

function mapConnection(row: ConnectionRow): Connection {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    sshAlias: row.ssh_alias
  }
}

function mapLatexProject(row: LatexProjectRow): LatexProjectDetails {
  return {
    projectId: row.project_id,
    mainFile: row.main_file,
    overleafUrl: row.overleaf_url,
    contextFolder: row.context_folder,
    compiler: row.compiler
  }
}

function mapLatexSection(row: LatexSectionRow): LatexSection {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    level: row.level,
    sourceFile: row.source_file,
    startLine: row.start_line,
    endLine: row.end_line,
    ordinal: row.ordinal
  }
}

function mapProjectAction(row: ProjectActionRow): ProjectAction {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    command: row.command,
    lastSessionId: row.last_session_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function mapLatexChat(row: LatexChatRow): LatexChatAttachment {
  return {
    terminalSessionId: row.terminal_session_id,
    projectId: row.project_id,
    purpose: row.purpose,
    scope: row.scope,
    sectionId: row.section_id,
    mode: row.mode,
    createdAt: row.created_at
  }
}

function mapLatexInlineEdit(row: LatexInlineEditRow): LatexInlineEditHistory {
  return {
    id: row.id,
    projectId: row.project_id,
    terminalSessionId: row.terminal_session_id,
    path: row.relative_path,
    instruction: row.instruction,
    originalText: row.original_text,
    replacementText: row.replacement_text,
    modelOutput: row.model_output,
    startLine: row.start_line,
    startColumn: row.start_column,
    endLine: row.end_line,
    endColumn: row.end_column,
    prefixContext: row.prefix_context,
    suffixContext: row.suffix_context,
    status: row.status,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    rolledBackAt: row.rolled_back_at
  }
}

function mapLatexComment(row: LatexCommentRow): LatexComment {
  return {
    id: row.id,
    projectId: row.project_id,
    path: row.relative_path,
    body: row.body,
    selectedText: row.selected_text,
    startLine: row.start_line,
    startColumn: row.start_column,
    endLine: row.end_line,
    endColumn: row.end_column,
    prefixContext: row.prefix_context,
    suffixContext: row.suffix_context,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function mapSession(
  row: SessionRow,
  latexChat: LatexChatAttachment | null = null,
  output = row.output
): TerminalSession {
  return {
    id: row.id,
    projectId: row.project_id,
    kind: row.session_kind,
    name: row.name,
    profile: row.profile,
    providerSessionId: row.provider_session_id,
    providerSessionName: row.provider_session_name,
    customCommand: row.custom_command,
    backend: row.backend,
    tmuxName: row.tmux_name,
    state: row.state,
    dangerousMode: Boolean(row.dangerous_mode),
    archived: Boolean(row.archived),
    pinned: Boolean(row.pinned),
    flagged: Boolean(row.flagged),
    recoveryPending: Boolean(row.reboot_recovery_pending),
    output,
    latexChat,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function mapPortForward(row: PortForwardRow): StoredPortForward {
  return {
    id: row.id,
    connectionId: row.connection_id,
    name: row.name,
    bindAddress: row.bind_address,
    localPort: row.local_port,
    remoteHost: row.remote_host,
    remotePort: row.remote_port,
    createdAt: row.created_at
  }
}

function mapActivity(row: ActivityRow): Activity {
  return {
    id: row.id,
    projectId: row.project_id,
    sessionId: row.session_id,
    kind: row.kind,
    message: row.message,
    createdAt: row.created_at
  }
}

function mapGoogleDriveConnection(
  row: GoogleDriveConnectionRow
): StoredGoogleDriveConnection {
  return {
    projectId: row.project_id,
    remoteName: row.remote_name,
    folderPath: row.folder_path,
    folderId: row.folder_id,
    connectedAt: row.connected_at,
    updatedAt: row.updated_at
  }
}

function mapGoogleDriveFile(row: GoogleDriveFileRow): StoredGoogleDriveFile {
  return {
    projectId: row.project_id,
    relativePath: row.relative_path,
    driveFileId: row.drive_file_id,
    webViewLink: row.web_view_link,
    updatedAt: row.updated_at
  }
}

export class Store {
  private readonly db: DatabaseSync

  constructor(appDataPath: string) {
    this.db = new DatabaseSync(join(appDataPath, 'project-console.sqlite'))
    this.db.exec('PRAGMA busy_timeout = 5000')
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA foreign_keys = ON')
    this.migrate()
  }

  private migrate(): void {
    const previousVersion = (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS power_saving_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        enabled INTEGER NOT NULL DEFAULT 0,
        idle_minutes INTEGER NOT NULL DEFAULT 30,
        keep_at_least INTEGER NOT NULL DEFAULT 3
      );
      INSERT OR IGNORE INTO power_saving_settings (id) VALUES (1);
      CREATE TABLE IF NOT EXISTS markdown_previews (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('clipboard', 'file')),
        source_path TEXT,
        content TEXT NOT NULL,
        opened_at TEXT NOT NULL,
        opened_order INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS quick_notes (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        revision INTEGER NOT NULL DEFAULT 0,
        content TEXT NOT NULL
      );
      INSERT OR IGNORE INTO quick_notes (id, revision, content) VALUES (1, 0, '{"thoughts":"","items":[]}');
      CREATE TABLE IF NOT EXISTS connections (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('local', 'ssh')),
        name TEXT NOT NULL,
        ssh_alias TEXT
      );

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL DEFAULT 'terminal',
        name TEXT NOT NULL,
        icon TEXT,
        connection_id TEXT NOT NULL REFERENCES connections(id),
        folder TEXT NOT NULL,
        repository_url TEXT,
        state TEXT NOT NULL DEFAULT 'idle',
        archived INTEGER NOT NULL DEFAULT 0,
        parent_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS terminal_sessions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        session_kind TEXT NOT NULL DEFAULT 'terminal'
          CHECK (session_kind IN ('terminal', 'action', 'project-qna', 'temporary-chat', 'latex-chat')),
        name TEXT NOT NULL,
        profile TEXT NOT NULL,
        provider_session_id TEXT,
        provider_session_name TEXT,
        custom_command TEXT,
        backend TEXT NOT NULL,
        tmux_name TEXT,
        state TEXT NOT NULL DEFAULT 'idle',
        dangerous_mode INTEGER NOT NULL DEFAULT 0,
        tmux_metadata_version INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        pinned INTEGER NOT NULL DEFAULT 0,
        flagged INTEGER NOT NULL DEFAULT 0,
        output TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS terminal_output_chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        terminal_session_id TEXT NOT NULL
          REFERENCES terminal_sessions(id) ON DELETE CASCADE,
        content BLOB NOT NULL,
        byte_count INTEGER NOT NULL
          CHECK (
            byte_count > 0 AND
            typeof(content) = 'blob' AND
            byte_count = length(content)
          )
      );

      CREATE TABLE IF NOT EXISTS project_actions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        command TEXT NOT NULL,
        last_session_id TEXT UNIQUE REFERENCES terminal_sessions(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS activities (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        session_id TEXT REFERENCES terminal_sessions(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_events (
        id TEXT PRIMARY KEY,
        terminal_session_id TEXT NOT NULL REFERENCES terminal_sessions(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,
        payload TEXT NOT NULL,
        received_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS port_forwards (
        id TEXT PRIMARY KEY,
        connection_id TEXT NOT NULL REFERENCES connections(id),
        name TEXT NOT NULL,
        bind_address TEXT NOT NULL DEFAULT '127.0.0.1',
        local_port INTEGER NOT NULL,
        remote_host TEXT NOT NULL,
        remote_port INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );

      -- v27: client-local project shortcuts. A link is navigation only and
      -- disappears with either project; it is not a parent/child relationship.
      -- Created here because project hydration reads it during later steps.
      CREATE TABLE IF NOT EXISTS project_links (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        linked_project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        PRIMARY KEY (project_id, linked_project_id),
        CHECK (project_id <> linked_project_id)
      );
      CREATE INDEX IF NOT EXISTS project_links_target_idx
        ON project_links(linked_project_id);

      CREATE TABLE IF NOT EXISTS latex_projects (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        main_file TEXT NOT NULL DEFAULT 'main.tex',
        overleaf_url TEXT,
        context_folder TEXT NOT NULL DEFAULT 'context',
        compiler TEXT NOT NULL DEFAULT 'auto'
          CHECK (compiler IN ('auto', 'pdflatex', 'lualatex', 'xelatex'))
      );

      CREATE TABLE IF NOT EXISTS latex_sections (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        level INTEGER NOT NULL,
        source_file TEXT NOT NULL,
        start_line INTEGER NOT NULL,
        end_line INTEGER NOT NULL,
        ordinal INTEGER NOT NULL,
        missing INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS latex_chat_sessions (
        terminal_session_id TEXT PRIMARY KEY REFERENCES terminal_sessions(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        purpose TEXT NOT NULL DEFAULT 'writing'
          CHECK (purpose IN ('writing', 'inline-edit')),
        scope TEXT NOT NULL CHECK (scope IN ('project', 'section')),
        section_id TEXT REFERENCES latex_sections(id),
        mode TEXT NOT NULL CHECK (mode IN ('ask', 'edit')),
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS latex_edit_snapshots (
        terminal_session_id TEXT NOT NULL REFERENCES terminal_sessions(id) ON DELETE CASCADE,
        relative_path TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (terminal_session_id, relative_path)
      );

      CREATE TABLE IF NOT EXISTS latex_inline_edits (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        terminal_session_id TEXT NOT NULL
          REFERENCES terminal_sessions(id) ON DELETE CASCADE,
        relative_path TEXT NOT NULL,
        instruction TEXT NOT NULL,
        original_text TEXT NOT NULL,
        replacement_text TEXT,
        model_output TEXT,
        start_line INTEGER NOT NULL,
        start_column INTEGER NOT NULL,
        end_line INTEGER NOT NULL,
        end_column INTEGER NOT NULL,
        prefix_context TEXT NOT NULL DEFAULT '',
        suffix_context TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK (
          status IN ('running', 'applied', 'failed', 'rolled-back')
        ),
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        rolled_back_at TEXT
      );

      CREATE TABLE IF NOT EXISTS latex_comments (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        relative_path TEXT NOT NULL,
        body TEXT NOT NULL,
        selected_text TEXT NOT NULL,
        start_line INTEGER NOT NULL,
        start_column INTEGER NOT NULL,
        end_line INTEGER NOT NULL,
        end_column INTEGER NOT NULL,
        prefix_context TEXT NOT NULL DEFAULT '',
        suffix_context TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS google_drive_connections (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        remote_name TEXT NOT NULL,
        folder_path TEXT NOT NULL DEFAULT '',
        folder_id TEXT,
        connected_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS google_drive_files (
        project_id TEXT NOT NULL
          REFERENCES google_drive_connections(project_id) ON DELETE CASCADE,
        relative_path TEXT NOT NULL,
        drive_file_id TEXT NOT NULL,
        web_view_link TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (project_id, relative_path)
      );
    `)

    this.ensureAgentEventDeleteCascade()
    this.ensureGoogleDriveRcloneSchema()
    this.ensureColumn('latex_projects', 'compiler',
      `TEXT NOT NULL DEFAULT 'auto' CHECK (compiler IN ('auto', 'pdflatex', 'lualatex', 'xelatex'))`)
    this.ensureColumn('connections', 'ssh_alias', 'TEXT')
    this.ensureColumn('projects', 'created_at', `TEXT NOT NULL DEFAULT ''`)
    this.ensureColumn('projects', 'archived', 'INTEGER NOT NULL DEFAULT 0')
    this.ensureColumn('projects', 'icon', 'TEXT')
    this.ensureColumn(
      'terminal_sessions',
      'session_kind',
      `TEXT NOT NULL DEFAULT 'terminal'`
    )
    this.ensureColumn('terminal_sessions', 'name', `TEXT NOT NULL DEFAULT ''`)
    this.ensureColumn('terminal_sessions', 'provider_session_id', 'TEXT')
    this.ensureColumn('terminal_sessions', 'provider_session_name', 'TEXT')
    this.ensureColumn('terminal_sessions', 'custom_command', 'TEXT')
    this.ensureColumn('terminal_sessions', 'tmux_name', 'TEXT')
    this.ensureColumn('terminal_sessions', 'dangerous_mode', 'INTEGER NOT NULL DEFAULT 0')
    this.ensureColumn(
      'terminal_sessions',
      'tmux_metadata_version',
      'INTEGER NOT NULL DEFAULT 0'
    )
    this.ensureColumn('terminal_sessions', 'pinned', 'INTEGER NOT NULL DEFAULT 0')
    this.ensureColumn('terminal_sessions', 'flagged', 'INTEGER NOT NULL DEFAULT 0')
    this.ensureColumn('activities', 'session_id', 'TEXT')
    this.ensureColumn('activities', 'message', `TEXT NOT NULL DEFAULT ''`)
    this.ensureColumn(
      'latex_chat_sessions',
      'purpose',
      `TEXT NOT NULL DEFAULT 'writing'`
    )
    this.ensureActivityDeleteCascades()

    const connectionColumns = this.tableColumns('connections')
    const sessionColumns = this.tableColumns('terminal_sessions')
    const activityColumns = this.tableColumns('activities')
    if (connectionColumns.has('host')) {
      this.db.exec(`UPDATE connections SET ssh_alias = host WHERE ssh_alias IS NULL AND kind = 'ssh'`)
    }
    if (sessionColumns.has('label')) {
      this.db.exec(`UPDATE terminal_sessions SET name = label WHERE name = ''`)
    }
    if (sessionColumns.has('command')) {
      this.db.exec(
        `UPDATE terminal_sessions SET custom_command = command WHERE custom_command IS NULL`
      )
    }
    if (sessionColumns.has('backend_name')) {
      this.db.exec(`UPDATE terminal_sessions SET tmux_name = backend_name WHERE tmux_name IS NULL`)
    }
    if (sessionColumns.has('dangerous')) {
      this.db.exec(
        `UPDATE terminal_sessions SET dangerous_mode = dangerous WHERE dangerous_mode = 0`
      )
    }
    if (activityColumns.has('content')) {
      this.db.exec(`UPDATE activities SET message = content WHERE message = ''`)
    }
    this.ensureTemporaryChatSessionKind()
    this.ensureColumn('terminal_sessions', 'reboot_recovery_pending', 'INTEGER NOT NULL DEFAULT 0')

    this.db.exec(`
      UPDATE terminal_sessions
      SET session_kind = 'latex-chat'
      WHERE id IN (SELECT terminal_session_id FROM latex_chat_sessions);

      INSERT OR IGNORE INTO project_actions
        (id, project_id, name, command, last_session_id, created_at, updated_at)
      SELECT id, project_id, name, custom_command, id, created_at, updated_at
      FROM terminal_sessions
      WHERE profile = 'custom' AND custom_command IS NOT NULL;

      UPDATE terminal_sessions
      SET session_kind = 'action'
      WHERE profile = 'custom'
        AND id IN (SELECT last_session_id FROM project_actions);

      UPDATE projects SET created_at = updated_at WHERE created_at = '';
      CREATE INDEX IF NOT EXISTS terminal_sessions_project_idx
        ON terminal_sessions(project_id, archived);
      CREATE INDEX IF NOT EXISTS terminal_sessions_provider_idx
        ON terminal_sessions(provider_session_id);
      CREATE INDEX IF NOT EXISTS terminal_sessions_provider_name_idx
        ON terminal_sessions(provider_session_name);
      CREATE INDEX IF NOT EXISTS terminal_output_chunks_session_idx
        ON terminal_output_chunks(terminal_session_id, id);
      CREATE INDEX IF NOT EXISTS activities_project_idx
        ON activities(project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS port_forwards_connection_idx
        ON port_forwards(connection_id, created_at);
      CREATE INDEX IF NOT EXISTS latex_sections_project_idx
        ON latex_sections(project_id, missing, ordinal);
      CREATE INDEX IF NOT EXISTS latex_chat_sessions_project_idx
        ON latex_chat_sessions(project_id, scope, section_id);
      CREATE UNIQUE INDEX IF NOT EXISTS latex_inline_chat_project_idx
        ON latex_chat_sessions(project_id) WHERE purpose = 'inline-edit';
      CREATE INDEX IF NOT EXISTS latex_inline_edits_project_idx
        ON latex_inline_edits(project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS latex_comments_project_path_idx
        ON latex_comments(project_id, relative_path, start_line, created_at);
      CREATE INDEX IF NOT EXISTS project_actions_project_idx
        ON project_actions(project_id, created_at);
      CREATE INDEX IF NOT EXISTS google_drive_files_drive_id_idx
        ON google_drive_files(drive_file_id);
      DROP INDEX IF EXISTS terminal_sessions_project_qna_idx;

      UPDATE projects SET parent_id = NULL WHERE parent_id IS NOT NULL;
      -- Read aloud was removed; discard its obsolete settings and usage counters.
      DROP TABLE IF EXISTS speech_usage;
      DROP TABLE IF EXISTS speech_settings;
    `)
    this.migrateLegacyTerminalOutput()
    // v23 retains remotely lost interactive tabs for lazy recovery. Older
    // clients recorded transport-confirmed tmux loss as completed/error. Only
    // upgrade that exact ending, never explicit stops or restored archives.
    if (previousVersion < 23) {
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS activities_session_idx ON activities(session_id, created_at DESC);
        UPDATE terminal_sessions AS s SET reboot_recovery_pending = 1, state = 'idle'
        WHERE backend = 'tmux' AND tmux_name IS NOT NULL AND archived = 0
          AND state IN ('completed', 'error')
          AND session_kind IN ('terminal', 'temporary-chat', 'latex-chat')
          AND profile IN ('shell', 'codex', 'claude')
          AND NOT EXISTS (SELECT 1 FROM latex_chat_sessions l
            WHERE l.terminal_session_id = s.id AND l.purpose = 'inline-edit')
          AND project_id IN (SELECT p.id FROM projects p JOIN connections c ON c.id = p.connection_id
            WHERE p.archived = 0 AND c.kind = 'ssh')
          AND (SELECT a.message FROM activities a WHERE a.session_id = s.id
            AND a.kind IN ('state-changed', 'terminal-archived', 'terminal-restored')
            ORDER BY a.created_at DESC, a.rowid DESC LIMIT 1) = s.name || ' is no longer running in tmux.';
      `)
      const pendingProjects = this.db.prepare('SELECT DISTINCT project_id FROM terminal_sessions WHERE reboot_recovery_pending = 1')
        .all() as { project_id: string }[]
      for (const project of pendingProjects) this.updateProjectState(project.project_id)
    }
    // v22 reintroduces per-project terminal archives. Keep any old archives
    // still present; migration must not delete saved sessions or their output.
    this.db.exec(`CREATE INDEX IF NOT EXISTS terminal_sessions_archive_idx
      ON terminal_sessions(project_id, archived, session_kind, updated_at DESC);
      PRAGMA user_version = ${Math.max(previousVersion, 27)};`)
  }

  getPowerSavingSettings(): PowerSavingSettings {
    const row = this.db.prepare('SELECT enabled, idle_minutes, keep_at_least FROM power_saving_settings WHERE id = 1')
      .get() as { enabled: number; idle_minutes: number; keep_at_least: number } | undefined
    if (!row) return { ...DEFAULT_POWER_SAVING }
    return validatePowerSaving({ enabled: Boolean(row.enabled), idleMinutes: row.idle_minutes, keepAtLeast: row.keep_at_least })
  }

  savePowerSavingSettings(settings: PowerSavingSettings): void {
    const value = validatePowerSaving(settings)
    this.db.prepare('UPDATE power_saving_settings SET enabled = ?, idle_minutes = ?, keep_at_least = ? WHERE id = 1')
      .run(Number(value.enabled), value.idleMinutes, value.keepAtLeast)
  }

  deferSessionForPowerSaving(id: string): void {
    const session = this.requireSession(id)
    if (session.archived || ['completed', 'error'].includes(session.state) || session.backend !== 'tmux' || !session.providerSessionId) {
      throw new Error('Only idle, resumable chats can be paused for power saving.')
    }
    this.db.prepare('UPDATE terminal_sessions SET reboot_recovery_pending = 1, updated_at = ? WHERE id = ?').run(now(), id)
    this.addActivity(session.projectId, id, 'terminal-power-saved', `${session.name} was paused for power saving. Open it to resume the saved chat.`)
  }

  listMarkdownPreviews(): MarkdownViewerSummary[] {
    return this.db.prepare(`SELECT id, title, source, source_path AS sourcePath, opened_at AS openedAt
      FROM markdown_previews ORDER BY opened_order DESC LIMIT ${MARKDOWN_HISTORY_LIMIT}`).all() as unknown as MarkdownViewerSummary[]
  }

  getMarkdownPreview(id: string): MarkdownViewerEntry {
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid Markdown preview ID.')
    const entry = this.db.prepare(`SELECT id, title, source, source_path AS sourcePath, opened_at AS openedAt, content
      FROM markdown_previews WHERE id = ?`).get(id) as unknown as MarkdownViewerEntry | undefined
    if (!entry) throw new Error('This Markdown preview is no longer in history.')
    return entry
  }

  addMarkdownPreview(content: string, source: 'clipboard' | 'file', sourcePath: string | null = null): MarkdownViewerEntry {
    if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MARKDOWN_PREVIEW_BYTE_LIMIT) {
      throw new Error('Markdown previews support up to 1 MB of text.')
    }
    if (source !== 'clipboard' && source !== 'file') throw new Error('Invalid Markdown preview source.')
    if (!content.trim()) throw new Error('There is no Markdown text to preview.')
    if (content.includes('\0')) throw new Error('Binary data cannot be previewed as Markdown.')
    if (source === 'file' && (typeof sourcePath !== 'string' || !sourcePath || sourcePath.length > 4096)) {
      throw new Error('A selected Markdown file path is required.')
    }
    const path = source === 'file' ? sourcePath : null
    const title = path ? basename(path) : content.trimStart().split(/\r?\n/, 1)[0]
      .replace(/^\s*#{1,6}\s+/, '').replace(/\s+/g, ' ').trim().slice(0, 100).replace(/[\uD800-\uDBFF]$/, '') || 'Clipboard Markdown'
    const id = createHash('sha256').update(JSON.stringify([source, path, content])).digest('hex')
    this.inTransaction(() => {
      this.db.prepare(`INSERT INTO markdown_previews (id, title, source, source_path, content, opened_at, opened_order)
        VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(opened_order), 0) + 1 FROM markdown_previews))
        ON CONFLICT(id) DO UPDATE SET opened_at = excluded.opened_at, opened_order = excluded.opened_order`)
        .run(id, title, source, path, content, now())
      this.db.exec(`DELETE FROM markdown_previews WHERE id NOT IN
        (SELECT id FROM markdown_previews ORDER BY opened_order DESC LIMIT ${MARKDOWN_HISTORY_LIMIT})`)
    })
    return this.getMarkdownPreview(id)
  }

  removeMarkdownPreview(id: string): void {
    this.getMarkdownPreview(id)
    this.db.prepare('DELETE FROM markdown_previews WHERE id = ?').run(id)
  }

  getQuickNotes(): QuickNotesDocument {
    const row = this.db.prepare('SELECT revision, content FROM quick_notes WHERE id = 1').get() as { revision: number; content: string }
    return validateQuickNotes({ ...JSON.parse(row.content), revision: row.revision })
  }

  saveQuickNotes(input: unknown): QuickNotesDocument {
    const { thoughts, items, revision } = validateQuickNotes(input)
    const result = this.db.prepare('UPDATE quick_notes SET content = ?, revision = revision + 1 WHERE id = 1 AND revision = ?')
      .run(JSON.stringify({ thoughts, items }), revision)
    if (result.changes !== 1) throw new Error('Quick notes changed in another window. Your unsaved text has been kept; copy it before reloading.')
    return { thoughts, items, revision: revision + 1 }
  }

  private migrateLegacyTerminalOutput(): void {
    const rows = this.db
      .prepare(
        `SELECT session.id, session.output
         FROM terminal_sessions session
         WHERE session.output <> ''
           AND NOT EXISTS (
             SELECT 1
             FROM terminal_output_chunks chunk
             WHERE chunk.terminal_session_id = session.id
           )`
      )
      .all() as Array<{ id: string; output: string }>
    if (rows.length === 0) return

    this.inTransaction(() => {
      for (const row of rows) this.insertOutputChunks(row.id, row.output, false)
    })
  }

  private ensureAgentEventDeleteCascade(): void {
    const foreignKeys = this.db
      .prepare('PRAGMA foreign_key_list(agent_events)')
      .all() as Array<{
      table: string
      from: string
      on_delete: string
    }>
    const cascadesWithTerminal = foreignKeys.some(
      (foreignKey) =>
        foreignKey.table === 'terminal_sessions' &&
        foreignKey.from === 'terminal_session_id' &&
        foreignKey.on_delete.toUpperCase() === 'CASCADE'
    )
    if (cascadesWithTerminal) return

    this.inTransaction(() => {
      this.db.exec(`
        CREATE TABLE agent_events_with_delete_cascade (
          id TEXT PRIMARY KEY,
          terminal_session_id TEXT NOT NULL
            REFERENCES terminal_sessions(id) ON DELETE CASCADE,
          provider TEXT NOT NULL,
          payload TEXT NOT NULL,
          received_at TEXT NOT NULL
        );
        INSERT INTO agent_events_with_delete_cascade
          (id, terminal_session_id, provider, payload, received_at)
        SELECT id, terminal_session_id, provider, payload, received_at
        FROM agent_events;
        DROP TABLE agent_events;
        ALTER TABLE agent_events_with_delete_cascade RENAME TO agent_events;
      `)
    })
  }

  private ensureActivityDeleteCascades(): void {
    const foreignKeys = this.db
      .prepare('PRAGMA foreign_key_list(activities)')
      .all() as Array<{
      table: string
      from: string
      on_delete: string
    }>
    const cascadesWithProject = foreignKeys.some(
      (foreignKey) =>
        foreignKey.table === 'projects' &&
        foreignKey.from === 'project_id' &&
        foreignKey.on_delete.toUpperCase() === 'CASCADE'
    )
    const cascadesWithSession = foreignKeys.some(
      (foreignKey) =>
        foreignKey.table === 'terminal_sessions' &&
        foreignKey.from === 'session_id' &&
        foreignKey.on_delete.toUpperCase() === 'CASCADE'
    )
    if (cascadesWithProject && cascadesWithSession) return

    this.inTransaction(() => {
      this.db.exec(`
        CREATE TABLE activities_with_delete_cascades (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          session_id TEXT REFERENCES terminal_sessions(id) ON DELETE CASCADE,
          kind TEXT NOT NULL,
          message TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        INSERT INTO activities_with_delete_cascades
          (id, project_id, session_id, kind, message, created_at)
        SELECT activity.id, activity.project_id,
               CASE
                 WHEN activity.session_id IS NULL THEN NULL
                 WHEN EXISTS (
                   SELECT 1 FROM terminal_sessions session
                   WHERE session.id = activity.session_id
                 ) THEN activity.session_id
                 ELSE NULL
               END,
               activity.kind, activity.message, activity.created_at
        FROM activities activity;
        DROP TABLE activities;
        ALTER TABLE activities_with_delete_cascades RENAME TO activities;
      `)
    })
  }

  private ensureGoogleDriveRcloneSchema(): void {
    const columns = this.tableColumns('google_drive_connections')
    if (columns.has('remote_name') && columns.has('folder_path')) return

    // The original unreleased Drive prototype stored OAuth credentials itself.
    // rclone now owns account credentials, so no secret material is migrated.
    this.inTransaction(() => {
      this.db.exec(`
        DROP TABLE IF EXISTS google_drive_files;
        DROP TABLE IF EXISTS google_drive_connections;
        CREATE TABLE google_drive_connections (
          project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
          remote_name TEXT NOT NULL,
          folder_path TEXT NOT NULL DEFAULT '',
          folder_id TEXT,
          connected_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE google_drive_files (
          project_id TEXT NOT NULL
            REFERENCES google_drive_connections(project_id) ON DELETE CASCADE,
          relative_path TEXT NOT NULL,
          drive_file_id TEXT NOT NULL,
          web_view_link TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (project_id, relative_path)
        );
      `)
    })
  }

  private ensureTemporaryChatSessionKind(): void {
    const row = this.db
      .prepare(
        `SELECT sql FROM sqlite_master
         WHERE type = 'table' AND name = 'terminal_sessions'`
      )
      .get() as { sql: string | null } | undefined
    if (row?.sql?.includes("'temporary-chat'")) return

    this.db.exec('PRAGMA foreign_keys = OFF')
    try {
      this.inTransaction(() => {
        this.db.exec(`
          CREATE TABLE terminal_sessions_with_temporary_chat (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            session_kind TEXT NOT NULL DEFAULT 'terminal'
              CHECK (session_kind IN ('terminal', 'action', 'project-qna', 'temporary-chat', 'latex-chat')),
            name TEXT NOT NULL,
            profile TEXT NOT NULL,
            provider_session_id TEXT,
            provider_session_name TEXT,
            custom_command TEXT,
            backend TEXT NOT NULL,
            tmux_name TEXT,
            state TEXT NOT NULL DEFAULT 'idle',
            dangerous_mode INTEGER NOT NULL DEFAULT 0,
            tmux_metadata_version INTEGER NOT NULL DEFAULT 0,
            archived INTEGER NOT NULL DEFAULT 0,
            pinned INTEGER NOT NULL DEFAULT 0,
            flagged INTEGER NOT NULL DEFAULT 0,
            output TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          INSERT INTO terminal_sessions_with_temporary_chat
            (id, project_id, session_kind, name, profile, provider_session_id,
             provider_session_name, custom_command, backend, tmux_name, state,
             dangerous_mode, tmux_metadata_version, archived, pinned, flagged,
             output, created_at, updated_at)
          SELECT id, project_id, session_kind, name, profile, provider_session_id,
                 provider_session_name, custom_command, backend, tmux_name, state,
                 dangerous_mode, tmux_metadata_version, archived, pinned, flagged,
                 output, created_at, updated_at
          FROM terminal_sessions;
          DROP TABLE terminal_sessions;
          ALTER TABLE terminal_sessions_with_temporary_chat
            RENAME TO terminal_sessions;
        `)
      })
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON')
    }
    const violations = this.db.prepare('PRAGMA foreign_key_check').all()
    if (violations.length > 0) {
      throw new Error('Terminal session migration left invalid references.')
    }
  }

  private tableColumns(table: string): Set<string> {
    const rows = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
    return new Set(rows.map((row) => row.name))
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    if (this.tableColumns(table).has(column)) return
    this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
  }

  syncConnections(sshAliases: string[]): void {
    const upsert = this.db.prepare(`
      INSERT INTO connections (id, kind, name, ssh_alias)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, ssh_alias = excluded.ssh_alias
    `)
    this.inTransaction(() => {
      upsert.run('local', 'local', 'This Mac', null)
      for (const alias of sshAliases) {
        upsert.run(`ssh:${alias}`, 'ssh', alias, alias)
      }
      const configured = new Set(sshAliases.map((alias) => `ssh:${alias}`))
      const stored = this.db
        .prepare(`SELECT id FROM connections WHERE kind = 'ssh'`)
        .all() as Array<{ id: string }>
      const removeUnused = this.db.prepare(`
        DELETE FROM connections
        WHERE id = ?
          AND kind = 'ssh'
          AND NOT EXISTS (
            SELECT 1 FROM projects WHERE connection_id = connections.id
          )
          AND NOT EXISTS (
            SELECT 1 FROM port_forwards WHERE connection_id = connections.id
          )
      `)
      for (const connection of stored) {
        if (!configured.has(connection.id)) removeUnused.run(connection.id)
      }
    })
  }

  listConnections(): Connection[] {
    const rows = this.db
      .prepare(
        `SELECT id, kind, name, ssh_alias
         FROM connections
         ORDER BY CASE kind WHEN 'local' THEN 0 ELSE 1 END, name COLLATE NOCASE`
      )
      .all() as ConnectionRow[]
    return rows.map(mapConnection)
  }

  getConnection(id: string): Connection | null {
    const row = this.db
      .prepare('SELECT id, kind, name, ssh_alias FROM connections WHERE id = ?')
      .get(id) as ConnectionRow | undefined
    return row ? mapConnection(row) : null
  }

  createProject(input: {
    type: ProjectType
    name: string
    connectionId: string
    folder: string
    repositoryUrl: string | null
    latex?: {
      mainFile: string
      overleafUrl: string | null
      contextFolder: string
      compiler?: LatexCompiler
    }
  }): Project {
    const id = randomUUID()
    const timestamp = now()
    this.inTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO projects
           (id, type, name, connection_id, folder, repository_url, state, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'idle', ?, ?)`
        )
        .run(
          id,
          input.type,
          input.name,
          input.connectionId,
          input.folder,
          input.repositoryUrl,
          timestamp,
          timestamp
        )
      if (input.type === 'latex') {
        if (!input.latex) throw new Error('LaTeX project settings are required.')
        this.db
          .prepare(
            `INSERT INTO latex_projects
             (project_id, main_file, overleaf_url, context_folder, compiler)
             VALUES (?, ?, ?, ?, ?)`
          )
          .run(
            id,
            input.latex.mainFile,
            input.latex.overleafUrl,
            input.latex.contextFolder,
            validateLatexCompiler(input.latex.compiler)
          )
      }
    })
    this.addActivity(id, null, 'project-created', `Created project in ${input.folder}`)
    return this.getProjectForRuntime(id)!
  }

  updateProjectRepository(id: string, repositoryUrl: string | null): void {
    const project = this.getProjectForRuntime(id)
    if (!project) throw new Error('Project not found.')
    if (project.repositoryUrl === repositoryUrl) return
    this.db
      .prepare('UPDATE projects SET repository_url = ?, updated_at = ? WHERE id = ?')
      .run(repositoryUrl, now(), id)
    this.addActivity(
      id,
      null,
      'repository-updated',
      repositoryUrl ? 'Updated the project repository link' : 'Removed the project repository link'
    )
  }

  renameProject(id: string, name: string): void {
    const cleaned = name.trim()
    const project = this.getProjectForRuntime(id)
    if (!project) throw new Error('Project not found.')
    if (!cleaned) throw new Error('Project name cannot be empty.')
    if (cleaned === project.name) return
    this.db
      .prepare('UPDATE projects SET name = ?, updated_at = ? WHERE id = ?')
      .run(cleaned, now(), id)
    this.addActivity(id, null, 'project-renamed', `Renamed project to ${cleaned}`)
  }

  setProjectIcon(id: string, value: string | null): void {
    const project = this.getProjectForRuntime(id)
    if (!project) throw new Error('Project not found.')
    const icon = normalizeProjectIcon(value)
    if (icon === project.icon) return
    this.db
      .prepare('UPDATE projects SET icon = ?, updated_at = ? WHERE id = ?')
      .run(icon, now(), id)
    this.addActivity(
      id,
      null,
      'project-icon-updated',
      icon ? `Changed the project icon to ${icon}` : 'Reset the project icon'
    )
  }

  /**
   * Adds a sidebar shortcut from a terminal project to a LaTeX project. The
   * link only records navigation; neither project's folder, connection,
   * sessions, nor archive state changes.
   */
  linkProject(id: string, linkedProjectId: string): void {
    const project = this.getProjectForRuntime(id)
    if (!project) throw new Error('Project not found.')
    if (project.type !== 'terminal') {
      throw new Error('Only a terminal project can link a LaTeX project.')
    }
    const target = this.getProjectForRuntime(linkedProjectId)
    if (!target) throw new Error('The LaTeX project was not found.')
    if (target.type !== 'latex') {
      throw new Error('Only a LaTeX project can be linked.')
    }
    if (target.archived) {
      throw new Error('Restore the LaTeX project before linking it.')
    }
    const result = this.db
      .prepare(
        `INSERT OR IGNORE INTO project_links
           (project_id, linked_project_id, created_at)
         VALUES (?, ?, ?)`
      )
      .run(id, linkedProjectId, now())
    if (Number(result.changes) === 0) return
    this.addActivity(
      id,
      null,
      'project-linked',
      `Linked LaTeX project ${target.name}`
    )
  }

  unlinkProject(id: string, linkedProjectId: string): void {
    const project = this.getProjectForRuntime(id)
    if (!project) throw new Error('Project not found.')
    const result = this.db
      .prepare(
        'DELETE FROM project_links WHERE project_id = ? AND linked_project_id = ?'
      )
      .run(id, linkedProjectId)
    if (Number(result.changes) === 0) return
    const target = this.getProjectForRuntime(linkedProjectId)
    this.addActivity(
      id,
      null,
      'project-unlinked',
      `Removed the link to LaTeX project ${target?.name ?? linkedProjectId}`
    )
  }

  archiveProject(id: string, archived: boolean): void {
    const project = this.getProjectForRuntime(id)
    if (!project) throw new Error('Project not found.')
    if (project.archived === archived) return
    if (
      archived &&
      project.sessions.some((session) => !['completed', 'error'].includes(session.state))
    ) {
      throw new Error('Stop every running terminal or chat before archiving this project.')
    }
    this.db
      .prepare('UPDATE projects SET archived = ?, updated_at = ? WHERE id = ?')
      .run(archived ? 1 : 0, now(), id)
    this.addActivity(
      id,
      null,
      archived ? 'project-archived' : 'project-restored',
      `${archived ? 'Archived' : 'Restored'} project ${project.name}`
    )
  }

  deleteProject(id: string): void {
    const project = this.getProjectForRuntime(id)
    if (!project) throw new Error('Project not found.')
    if (!project.archived) {
      throw new Error('Archive the project before deleting it.')
    }
    if (
      project.sessions.some(
        (session) => !['completed', 'error'].includes(session.state)
      )
    ) {
      throw new Error('Stop every terminal or chat before deleting this project.')
    }
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(id)
  }

  getProject(id: string): Project | null {
    const row = this.db
      .prepare(
        `SELECT id, type, name, icon, connection_id, folder, repository_url, state, archived,
                created_at, updated_at
         FROM projects WHERE id = ?`
      )
      .get(id) as ProjectRow | undefined
    if (!row) return null
    return this.hydrateProject(row)
  }

  getProjectForRenderer(id: string): Project | null {
    return this.getProjectWithoutOutput(id)
  }

  getProjectWithoutOutput(id: string): Project | null {
    return this.getProjectSnapshot(id, true)
  }

  getProjectForRuntime(id: string): Project | null {
    return this.getProjectSnapshot(id, false)
  }

  private getProjectSnapshot(
    id: string,
    includeWorkspaceCollections: boolean
  ): Project | null {
    const row = this.db
      .prepare(
        `SELECT id, type, name, icon, connection_id, folder, repository_url, state, archived,
                created_at, updated_at
         FROM projects WHERE id = ?`
      )
      .get(id) as ProjectRow | undefined
    return row
      ? this.hydrateProject(row, false, includeWorkspaceCollections)
      : null
  }

  listProjects(): Project[] {
    const rows = this.db
      .prepare(
        `SELECT id, type, name, icon, connection_id, folder, repository_url, state, archived,
                created_at, updated_at
         FROM projects ORDER BY updated_at DESC`
      )
      .all() as ProjectRow[]
    return rows.map((row) => this.hydrateProject(row))
  }

  listProjectsForRenderer(): Project[] {
    return this.listProjectsWithoutOutput()
  }

  listProjectsWithoutOutput(): Project[] {
    return this.listProjectSnapshots(true)
  }

  listProjectsForRuntime(): Project[] {
    return this.listProjectSnapshots(false)
  }

  private listProjectSnapshots(includeWorkspaceCollections: boolean): Project[] {
    const rows = this.db
      .prepare(
        `SELECT id, type, name, icon, connection_id, folder, repository_url, state, archived,
                created_at, updated_at
         FROM projects ORDER BY updated_at DESC`
      )
      .all() as ProjectRow[]
    return rows.map((row) =>
      this.hydrateProject(row, false, includeWorkspaceCollections)
    )
  }

  getLatexProject(projectId: string): LatexProjectDetails | null {
    const row = this.db
      .prepare(
        `SELECT project_id, main_file, overleaf_url, context_folder, compiler
         FROM latex_projects WHERE project_id = ?`
      )
      .get(projectId) as LatexProjectRow | undefined
    return row ? mapLatexProject(row) : null
  }

  updateLatexProject(
    projectId: string,
    input: {
      mainFile: string
      overleafUrl: string | null
      contextFolder: string
      compiler?: LatexCompiler
    }
  ): void {
    const project = this.getProjectForRuntime(projectId)
    if (!project || project.type !== 'latex' || !project.latex) {
      throw new Error('LaTeX project not found.')
    }
    this.db
      .prepare(
        `UPDATE latex_projects
         SET main_file = ?, overleaf_url = ?, context_folder = ?, compiler = ?
         WHERE project_id = ?`
      )
      .run(input.mainFile, input.overleafUrl, input.contextFolder,
        validateLatexCompiler(input.compiler === undefined ? project.latex.compiler : input.compiler), projectId)
    this.addActivity(projectId, null, 'latex-settings-updated', 'Updated LaTeX project settings')
  }

  syncLatexSections(
    projectId: string,
    parsedSections: ParsedLatexSection[]
  ): LatexSection[] {
    const existing = this.db
      .prepare(
        `SELECT id, project_id, title, level, source_file, start_line, end_line,
                ordinal, missing, updated_at
         FROM latex_sections WHERE project_id = ? ORDER BY ordinal`
      )
      .all(projectId) as LatexSectionRow[]
    const available = new Set(existing.map((row) => row.id))
    const timestamp = now()

    this.inTransaction(() => {
      this.db
        .prepare('UPDATE latex_sections SET missing = 1, updated_at = ? WHERE project_id = ?')
        .run(timestamp, projectId)
      for (const section of parsedSections) {
        const exact = existing.find(
          (row) =>
            available.has(row.id) &&
            row.source_file === section.sourceFile &&
            row.title === section.title &&
            row.level === section.level
        )
        const positional =
          exact ??
          existing.find(
            (row) =>
              available.has(row.id) &&
              row.source_file === section.sourceFile &&
              row.ordinal === section.ordinal
          )
        const id = positional?.id ?? randomUUID()
        available.delete(id)
        this.db
          .prepare(
            `INSERT INTO latex_sections
             (id, project_id, title, level, source_file, start_line, end_line,
              ordinal, missing, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
             ON CONFLICT(id) DO UPDATE SET
               title = excluded.title,
               level = excluded.level,
               source_file = excluded.source_file,
               start_line = excluded.start_line,
               end_line = excluded.end_line,
               ordinal = excluded.ordinal,
               missing = 0,
               updated_at = excluded.updated_at`
          )
          .run(
            id,
            projectId,
            section.title,
            section.level,
            section.sourceFile,
            section.startLine,
            section.endLine,
            section.ordinal,
            timestamp
          )
      }
    })
    return this.listLatexSections(projectId)
  }

  listLatexSections(projectId: string): LatexSection[] {
    const rows = this.db
      .prepare(
        `SELECT id, project_id, title, level, source_file, start_line, end_line,
                ordinal, missing, updated_at
         FROM latex_sections
         WHERE project_id = ? AND missing = 0
         ORDER BY ordinal`
      )
      .all(projectId) as LatexSectionRow[]
    return rows.map(mapLatexSection)
  }

  getLatexSection(id: string): LatexSection | null {
    const row = this.db
      .prepare(
        `SELECT id, project_id, title, level, source_file, start_line, end_line,
                ordinal, missing, updated_at
         FROM latex_sections WHERE id = ? AND missing = 0`
      )
      .get(id) as LatexSectionRow | undefined
    return row ? mapLatexSection(row) : null
  }

  attachLatexChat(
    terminalSessionId: string,
    input: {
      projectId: string
      purpose?: LatexChatPurpose
      scope: LatexChatScope
      sectionId: string | null
      mode: LatexChatMode
    }
  ): LatexChatAttachment {
    const session = this.getSessionWithoutOutput(terminalSessionId)
    const project = this.getProjectForRuntime(input.projectId)
    if (!session || session.projectId !== input.projectId) {
      throw new Error('The terminal does not belong to this LaTeX project.')
    }
    if (!project || project.type !== 'latex') throw new Error('LaTeX project not found.')
    if (input.scope === 'section') {
      const section = input.sectionId ? this.getLatexSection(input.sectionId) : null
      if (!section || section.projectId !== input.projectId) {
        throw new Error('Choose a section from this LaTeX project.')
      }
    }
    const timestamp = now()
    const purpose = input.purpose ?? 'writing'
    if (!['writing', 'inline-edit'].includes(purpose)) {
      throw new Error('Choose a valid LaTeX chat purpose.')
    }
    if (purpose === 'inline-edit' && (input.scope !== 'project' || input.mode !== 'edit')) {
      throw new Error('Inline edit chats must use project scope in Edit mode.')
    }
    this.inTransaction(() => {
      this.db
        .prepare(
          `UPDATE terminal_sessions
           SET session_kind = 'latex-chat', updated_at = ? WHERE id = ?`
        )
        .run(timestamp, terminalSessionId)
      this.db
        .prepare(
          `INSERT INTO latex_chat_sessions
           (terminal_session_id, project_id, purpose, scope, section_id, mode, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          terminalSessionId,
          input.projectId,
          purpose,
          input.scope,
          input.scope === 'section' ? input.sectionId : null,
          input.mode,
          timestamp
        )
    })
    this.addActivity(
      input.projectId,
      terminalSessionId,
      'latex-chat-attached',
      purpose === 'inline-edit'
        ? `Attached ${session.name} as the project inline editor`
        : `Attached ${session.name} to ${input.scope === 'project' ? 'the project' : 'a section'} in ${input.mode} mode`
    )
    return this.getLatexChat(terminalSessionId)!
  }

  getLatexChat(terminalSessionId: string): LatexChatAttachment | null {
    const row = this.db
      .prepare(
        `SELECT terminal_session_id, project_id, purpose, scope, section_id, mode, created_at
         FROM latex_chat_sessions WHERE terminal_session_id = ?`
      )
      .get(terminalSessionId) as LatexChatRow | undefined
    return row ? mapLatexChat(row) : null
  }

  getLatexInlineEditSession(projectId: string): TerminalSession | null {
    const row = this.db
      .prepare(
        `SELECT terminal_session_id AS id
         FROM latex_chat_sessions
         WHERE project_id = ? AND purpose = 'inline-edit'
         LIMIT 1`
      )
      .get(projectId) as { id: string } | undefined
    return row ? this.getSessionWithoutOutput(row.id) : null
  }

  setLatexChatMode(terminalSessionId: string, mode: LatexChatMode): void {
    const chat = this.getLatexChat(terminalSessionId)
    if (!chat) throw new Error('LaTeX chat not found.')
    if (chat.mode === mode) return
    this.db
      .prepare('UPDATE latex_chat_sessions SET mode = ? WHERE terminal_session_id = ?')
      .run(mode, terminalSessionId)
    this.addActivity(
      chat.projectId,
      terminalSessionId,
      'latex-chat-mode-changed',
      `Changed the chat to ${mode === 'ask' ? 'Ask' : 'Edit'} mode`
    )
  }

  replaceLatexSnapshots(
    terminalSessionId: string,
    files: Record<string, string>
  ): void {
    const timestamp = now()
    const insert = this.db.prepare(
      `INSERT INTO latex_edit_snapshots
       (terminal_session_id, relative_path, content, created_at)
       VALUES (?, ?, ?, ?)`
    )
    this.inTransaction(() => {
      this.db
        .prepare('DELETE FROM latex_edit_snapshots WHERE terminal_session_id = ?')
        .run(terminalSessionId)
      for (const [relativePath, content] of Object.entries(files)) {
        insert.run(terminalSessionId, relativePath, content, timestamp)
      }
    })
  }

  getLatexSnapshots(terminalSessionId: string): LatexEditSnapshot[] {
    const rows = this.db
      .prepare(
        `SELECT relative_path, content, created_at
         FROM latex_edit_snapshots
         WHERE terminal_session_id = ?
         ORDER BY relative_path`
      )
      .all(terminalSessionId) as Array<{
      relative_path: string
      content: string
      created_at: string
    }>
    return rows.map((row) => ({
      relativePath: row.relative_path,
      content: row.content,
      createdAt: row.created_at
    }))
  }

  clearLatexSnapshots(terminalSessionId: string): void {
    this.db
      .prepare('DELETE FROM latex_edit_snapshots WHERE terminal_session_id = ?')
      .run(terminalSessionId)
  }

  createLatexInlineEdit(input: {
    projectId: string
    terminalSessionId: string
    path: string
    instruction: string
    originalText: string
    startLine: number
    startColumn: number
    endLine: number
    endColumn: number
    prefixContext: string
    suffixContext: string
  }): LatexInlineEditHistory {
    const project = this.getProjectForRuntime(input.projectId)
    const session = this.getSessionWithoutOutput(input.terminalSessionId)
    if (
      !project ||
      project.type !== 'latex' ||
      !session ||
      session.projectId !== project.id ||
      session.latexChat?.purpose !== 'inline-edit'
    ) {
      throw new Error('Persistent inline Codex session not found.')
    }
    const id = randomUUID()
    const timestamp = now()
    this.db
      .prepare(
        `INSERT INTO latex_inline_edits
         (id, project_id, terminal_session_id, relative_path, instruction,
          original_text, replacement_text, model_output, start_line,
          start_column, end_line, end_column, prefix_context, suffix_context,
          status, error, created_at, updated_at, rolled_back_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?,
                 'running', NULL, ?, ?, NULL)`
      )
      .run(
        id,
        input.projectId,
        input.terminalSessionId,
        input.path,
        input.instruction,
        input.originalText,
        input.startLine,
        input.startColumn,
        input.endLine,
        input.endColumn,
        input.prefixContext,
        input.suffixContext,
        timestamp,
        timestamp
      )
    return this.getLatexInlineEdit(id)!
  }

  getLatexInlineEdit(id: string): LatexInlineEditHistory | null {
    const row = this.db
      .prepare(
        `SELECT id, project_id, terminal_session_id, relative_path,
                instruction, original_text, replacement_text, model_output,
                start_line, start_column, end_line, end_column,
                prefix_context, suffix_context, status, error, created_at,
                updated_at, rolled_back_at
         FROM latex_inline_edits WHERE id = ?`
      )
      .get(id) as LatexInlineEditRow | undefined
    return row ? mapLatexInlineEdit(row) : null
  }

  listLatexInlineEdits(projectId: string): LatexInlineEditHistory[] {
    const rows = this.db
      .prepare(
        `SELECT id, project_id, terminal_session_id, relative_path,
                instruction, original_text, replacement_text, model_output,
                start_line, start_column, end_line, end_column,
                prefix_context, suffix_context, status, error, created_at,
                updated_at, rolled_back_at
         FROM latex_inline_edits
         WHERE project_id = ?
         ORDER BY created_at DESC, id DESC`
      )
      .all(projectId) as LatexInlineEditRow[]
    return rows.map(mapLatexInlineEdit)
  }

  completeLatexInlineEdit(
    id: string,
    replacementText: string,
    modelOutput: string
  ): LatexInlineEditHistory {
    const edit = this.getLatexInlineEdit(id)
    if (!edit) throw new Error('Inline edit history entry not found.')
    if (edit.status !== 'running') {
      throw new Error('This inline edit is no longer running.')
    }
    this.db
      .prepare(
        `UPDATE latex_inline_edits
         SET replacement_text = ?, model_output = ?, status = 'applied',
             error = NULL, updated_at = ?
         WHERE id = ?`
      )
      .run(replacementText, modelOutput, now(), id)
    return this.getLatexInlineEdit(id)!
  }

  failLatexInlineEdit(
    id: string,
    error: string,
    modelOutput: string | null = null
  ): LatexInlineEditHistory | null {
    const edit = this.getLatexInlineEdit(id)
    if (!edit) return null
    if (edit.status !== 'running') return edit
    this.db
      .prepare(
        `UPDATE latex_inline_edits
         SET model_output = ?, status = 'failed', error = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(modelOutput, error, now(), id)
    return this.getLatexInlineEdit(id)
  }

  markLatexInlineEditRolledBack(id: string): LatexInlineEditHistory {
    const edit = this.getLatexInlineEdit(id)
    if (!edit) throw new Error('Inline edit history entry not found.')
    if (edit.status !== 'applied') {
      throw new Error('Only an applied inline edit can be rolled back.')
    }
    const timestamp = now()
    this.db
      .prepare(
        `UPDATE latex_inline_edits
         SET status = 'rolled-back', rolled_back_at = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(timestamp, timestamp, id)
    return this.getLatexInlineEdit(id)!
  }

  deleteLatexInlineEdit(id: string): void {
    const edit = this.getLatexInlineEdit(id)
    if (!edit) return
    if (edit.status === 'running') {
      throw new Error('Wait for this inline edit to finish before deleting it.')
    }
    this.db.prepare('DELETE FROM latex_inline_edits WHERE id = ?').run(id)
  }

  createLatexComment(input: {
    projectId: string
    path: string
    body: string
    selectedText: string
    startLine: number
    startColumn: number
    endLine: number
    endColumn: number
    prefixContext: string
    suffixContext: string
  }): LatexComment {
    const project = this.getProjectForRuntime(input.projectId)
    if (!project || project.type !== 'latex') {
      throw new Error('LaTeX project not found.')
    }
    const id = randomUUID()
    const timestamp = now()
    this.db
      .prepare(
        `INSERT INTO latex_comments
         (id, project_id, relative_path, body, selected_text, start_line,
          start_column, end_line, end_column, prefix_context, suffix_context,
          created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.projectId,
        input.path,
        input.body,
        input.selectedText,
        input.startLine,
        input.startColumn,
        input.endLine,
        input.endColumn,
        input.prefixContext,
        input.suffixContext,
        timestamp,
        timestamp
      )
    return this.getLatexComment(id)!
  }

  getLatexComment(id: string): LatexComment | null {
    const row = this.db
      .prepare(
        `SELECT id, project_id, relative_path, body, selected_text,
                start_line, start_column, end_line, end_column,
                prefix_context, suffix_context, created_at, updated_at
         FROM latex_comments WHERE id = ?`
      )
      .get(id) as LatexCommentRow | undefined
    return row ? mapLatexComment(row) : null
  }

  listLatexComments(projectId: string): LatexComment[] {
    const rows = this.db
      .prepare(
        `SELECT id, project_id, relative_path, body, selected_text,
                start_line, start_column, end_line, end_column,
                prefix_context, suffix_context, created_at, updated_at
         FROM latex_comments
         WHERE project_id = ?
         ORDER BY relative_path, start_line, start_column, created_at, id`
      )
      .all(projectId) as LatexCommentRow[]
    return rows.map(mapLatexComment)
  }

  deleteLatexComment(id: string): void {
    this.db.prepare('DELETE FROM latex_comments WHERE id = ?').run(id)
  }

  private outputBySessionForProject(projectId: string): Map<string, string> {
    const rows = this.db
      .prepare(
        `SELECT chunk.terminal_session_id, chunk.content
         FROM terminal_output_chunks chunk
         JOIN terminal_sessions session ON session.id = chunk.terminal_session_id
         WHERE session.project_id = ?
         ORDER BY chunk.terminal_session_id, chunk.id`
      )
      .all(projectId) as Array<{
      terminal_session_id: string
      content: Uint8Array
    }>
    const chunksBySession = new Map<string, string[]>()
    for (const row of rows) {
      const chunks = chunksBySession.get(row.terminal_session_id) ?? []
      chunks.push(Buffer.from(row.content).toString('utf8'))
      chunksBySession.set(row.terminal_session_id, chunks)
    }
    return new Map(
      [...chunksBySession].map(([sessionId, chunks]) => [
        sessionId,
        chunks.join('')
      ])
    )
  }

  private outputForSession(id: string, legacyOutput: string): string {
    const rows = this.db
      .prepare(
        `SELECT content
         FROM terminal_output_chunks
         WHERE terminal_session_id = ?
         ORDER BY id`
      )
      .all(id) as Array<{ content: Uint8Array }>
    return rows.length > 0
      ? Buffer.concat(rows.map((row) => Buffer.from(row.content))).toString('utf8')
      : legacyOutput
  }

  private insertOutputChunks(id: string, data: string, bounded = true): void {
    const insert = this.db.prepare(
      `INSERT INTO terminal_output_chunks
       (terminal_session_id, content, byte_count)
       VALUES (?, ?, ?)`
    )
    for (const chunk of terminalOutputChunks(data, bounded)) {
      const encoded = Buffer.from(chunk, 'utf8')
      insert.run(id, encoded, encoded.length)
    }
  }

  private appendOutputChunks(id: string, data: string): void {
    let remaining = retainedTerminalOutput(data)
    const lastChunk = this.db
      .prepare(
        `SELECT id, content, byte_count
         FROM terminal_output_chunks
         WHERE terminal_session_id = ?
         ORDER BY id DESC
         LIMIT 1`
      )
      .get(id) as
      | { id: number; content: Uint8Array; byte_count: number }
      | undefined
    if (lastChunk && lastChunk.byte_count < OUTPUT_CHUNK_LIMIT) {
      const { prefix, remainder } = terminalOutputPrefix(
        remaining,
        OUTPUT_CHUNK_LIMIT - lastChunk.byte_count
      )
      if (prefix) {
        const combined = Buffer.concat([
          Buffer.from(lastChunk.content),
          Buffer.from(prefix, 'utf8')
        ])
        this.db
          .prepare(
            `UPDATE terminal_output_chunks
             SET content = ?, byte_count = ?
             WHERE id = ?`
          )
          .run(combined, combined.length, lastChunk.id)
        remaining = remainder
      }
    }
    if (remaining) this.insertOutputChunks(id, remaining)
  }

  private pruneOutputChunks(id: string): void {
    this.db
      .prepare(
        `DELETE FROM terminal_output_chunks
         WHERE terminal_session_id = ?
           AND id IN (
             SELECT id
             FROM (
               SELECT id,
                      SUM(byte_count) OVER (
                        ORDER BY id DESC
                        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                      ) AS retained_bytes
               FROM terminal_output_chunks
               WHERE terminal_session_id = ?
             )
             WHERE retained_bytes > ?
           )`
      )
      .run(id, id, OUTPUT_LIMIT)
  }

  private hydrateProject(
    row: ProjectRow,
    includeOutput = true,
    includeWorkspaceCollections = true
  ): Project {
    const latexChatRows = this.db
      .prepare(
        `SELECT terminal_session_id, project_id, purpose, scope, section_id, mode, created_at
         FROM latex_chat_sessions WHERE project_id = ?`
      )
      .all(row.id) as LatexChatRow[]
    const latexChats = new Map(
      latexChatRows.map((chat) => [chat.terminal_session_id, mapLatexChat(chat)])
    )
    const sessionRows = this.db
      .prepare(
        `SELECT id, project_id, session_kind, name, profile,
                provider_session_id, provider_session_name,
                custom_command, backend, tmux_name, state,
                dangerous_mode, archived, pinned, flagged, reboot_recovery_pending,
                ${includeOutput ? 'output' : "'' AS output"},
                created_at, updated_at
         FROM terminal_sessions WHERE project_id = ? ORDER BY created_at`
      )
      .all(row.id) as SessionRow[]
    const outputBySession = includeOutput
      ? this.outputBySessionForProject(row.id)
      : new Map<string, string>()
    const sessions = sessionRows.map((session) =>
      mapSession(
        session,
        latexChats.get(session.id) ?? null,
        includeOutput
          ? outputBySession.get(session.id) ?? session.output
          : ''
      )
    )
    const visibleSessions = includeWorkspaceCollections
      ? sessions.filter((session) => session.kind !== 'project-qna')
      : sessions
    const state = visibleSessions.length === sessions.length
      ? row.state
      : STATE_PRIORITY.find((candidate) =>
          visibleSessions.some((session) =>
            !session.archived && session.kind !== 'action' && session.state === candidate
          )
        ) ?? 'idle'
    const actions = includeWorkspaceCollections
      ? (
          this.db
            .prepare(
              `SELECT id, project_id, name, command, last_session_id, created_at, updated_at
               FROM project_actions WHERE project_id = ? ORDER BY created_at`
            )
            .all(row.id) as ProjectActionRow[]
        ).map(mapProjectAction)
      : []
    const activities = includeWorkspaceCollections
      ? (
          this.db
            .prepare(
              `SELECT id, project_id, session_id, kind, message, created_at
               FROM activities WHERE project_id = ? ORDER BY created_at DESC LIMIT 100`
            )
            .all(row.id) as ActivityRow[]
        ).map(mapActivity)
      : []

    return {
      id: row.id,
      type: row.type,
      name: row.name,
      icon: row.icon,
      connectionId: row.connection_id,
      folder: row.folder,
      repositoryUrl: row.repository_url,
      latex: this.getLatexProject(row.id),
      linkedProjectIds: (
        this.db
          .prepare(
            `SELECT linked_project_id FROM project_links
             WHERE project_id = ? ORDER BY created_at, rowid`
          )
          .all(row.id) as { linked_project_id: string }[]
      ).map((link) => link.linked_project_id),
      state,
      archived: Boolean(row.archived),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      sessions: visibleSessions,
      actions,
      activities
    }
  }

  getProjectAction(id: string): ProjectAction | null {
    const row = this.db
      .prepare(
        `SELECT id, project_id, name, command, last_session_id, created_at, updated_at
         FROM project_actions WHERE id = ?`
      )
      .get(id) as ProjectActionRow | undefined
    return row ? mapProjectAction(row) : null
  }

  getActionForSession(sessionId: string): ProjectAction | null {
    const row = this.db
      .prepare(
        `SELECT id, project_id, name, command, last_session_id, created_at, updated_at
         FROM project_actions WHERE last_session_id = ?`
      )
      .get(sessionId) as ProjectActionRow | undefined
    return row ? mapProjectAction(row) : null
  }

  createProjectAction(input: {
    id?: string
    projectId: string
    name: string
    command: string
  }): ProjectAction {
    const project = this.getProjectForRuntime(input.projectId)
    if (!project || project.archived) throw new Error('Choose an active project.')
    const id = input.id ? validatedActionId(input.id) : randomUUID()
    const collision = this.getProjectAction(id)
    if (collision) throw new Error('That Action ID is already in use.')
    const timestamp = now()
    const name = validatedActionName(input.name)
    const command = validatedActionCommand(input.command)
    this.db
      .prepare(
        `INSERT INTO project_actions
         (id, project_id, name, command, last_session_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?)`
      )
      .run(id, input.projectId, name, command, timestamp, timestamp)
    this.addActivity(
      input.projectId,
      null,
      'action-created',
      `Created action ${name}`
    )
    return this.getProjectAction(id)!
  }

  upsertSharedProjectAction(
    projectId: string,
    input: { id: string; name: string; command: string }
  ): boolean {
    const project = this.getProjectForRuntime(projectId)
    if (!project || project.archived) throw new Error('Choose an active project.')
    const id = validatedActionId(input.id)
    const name = validatedActionName(input.name)
    const command = validatedActionCommand(input.command)
    const existing = this.getProjectAction(id)
    if (existing && existing.projectId !== projectId) {
      throw new Error('A shared Action ID belongs to another project.')
    }
    if (existing?.name === name && existing.command === command) return false
    const timestamp = now()
    this.db
      .prepare(
        `INSERT INTO project_actions
         (id, project_id, name, command, last_session_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           command = excluded.command,
           updated_at = excluded.updated_at`
      )
      .run(
        id,
        projectId,
        name,
        command,
        existing?.createdAt ?? timestamp,
        timestamp
      )
    return true
  }

  updateProjectAction(
    id: string,
    input: { name: string; command: string }
  ): ProjectAction {
    const action = this.getProjectAction(id)
    if (!action) throw new Error('Action not found.')
    const name = validatedActionName(input.name)
    const command = validatedActionCommand(input.command)
    if (action.name === name && action.command === command) return action
    this.db
      .prepare(
        `UPDATE project_actions
         SET name = ?, command = ?, updated_at = ? WHERE id = ?`
      )
      .run(name, command, now(), id)
    this.addActivity(
      action.projectId,
      null,
      'action-updated',
      `Updated action ${name}`
    )
    return this.getProjectAction(id)!
  }

  setProjectActionSession(actionId: string, sessionId: string | null): void {
    const action = this.getProjectAction(actionId)
    if (!action) throw new Error('Action not found.')
    if (sessionId) {
      const session = this.getSessionWithoutOutput(sessionId)
      if (
        !session ||
        session.projectId !== action.projectId ||
        session.kind !== 'action'
      ) {
        throw new Error('The action run is invalid.')
      }
    }
    this.db
      .prepare(
        `UPDATE project_actions
         SET last_session_id = ?, updated_at = ? WHERE id = ?`
      )
      .run(sessionId, now(), actionId)
  }

  upsertDiscoveredProjectAction(
    projectId: string,
    sessionId: string,
    input: { id: string; name: string; command: string }
  ): boolean {
    const session = this.getSessionWithoutOutput(sessionId)
    if (
      !session ||
      session.projectId !== projectId ||
      session.kind !== 'action'
    ) {
      return false
    }
    const collision = this.getProjectAction(input.id)
    if (collision && collision.projectId !== projectId) return false
    const name = validatedActionName(input.name)
    const command = validatedActionCommand(input.command)
    if (
      collision?.name === name &&
      collision.command === command &&
      collision.lastSessionId === sessionId
    ) {
      return false
    }
    const timestamp = now()
    this.db
      .prepare(
        `INSERT INTO project_actions
         (id, project_id, name, command, last_session_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           command = excluded.command,
           last_session_id = excluded.last_session_id,
           updated_at = excluded.updated_at`
      )
      .run(
        input.id,
        projectId,
        name,
        command,
        sessionId,
        collision?.createdAt ?? timestamp,
        timestamp
      )
    return true
  }

  deleteProjectAction(id: string): void {
    const action = this.getProjectAction(id)
    if (!action) throw new Error('Action not found.')
    const session = action.lastSessionId
      ? this.getSessionWithoutOutput(action.lastSessionId)
      : null
    if (session && !['completed', 'error'].includes(session.state)) {
      throw new Error('Stop the current action run before deleting it.')
    }
    this.db.prepare('DELETE FROM project_actions WHERE id = ?').run(id)
    if (session) this.deleteSession(session.id)
    this.addActivity(
      action.projectId,
      null,
      'action-deleted',
      `Deleted action ${action.name}`
    )
  }

  listLegacyProjectQnaSessions(): TerminalSession[] {
    const rows = this.db
      .prepare(`SELECT id FROM terminal_sessions WHERE session_kind = 'project-qna'`)
      .all() as Array<{ id: string }>
    return rows.flatMap(({ id }) => {
      const session = this.getSessionWithoutOutput(id)
      return session ? [session] : []
    })
  }

  createSession(input: {
    projectId: string
    kind?: TerminalSessionKind
    name: string
    profile: LaunchProfile
    providerSessionName: string | null
    customCommand: string | null
    backend: TerminalBackend
    tmuxName: string | null
    dangerousMode: boolean
  }): TerminalSession {
    const id = randomUUID()
    const timestamp = now()
    const kind = input.kind ?? 'terminal'
    if (this.tableColumns('terminal_sessions').has('label')) {
      this.db
        .prepare(
          `INSERT INTO terminal_sessions
           (id, project_id, name, label, profile, provider_session_name, custom_command, command,
            session_kind, backend, tmux_name, backend_name, state, dangerous_mode, dangerous,
            tmux_metadata_version, archived, pinned, output,
            created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle', ?, ?, ?, 0, 0, '', ?, ?)`
        )
        .run(
          id,
          input.projectId,
          input.name,
          input.name,
          input.profile,
          input.providerSessionName,
          input.customCommand,
          input.customCommand,
          kind,
          input.backend,
          input.tmuxName,
          input.tmuxName,
          input.dangerousMode ? 1 : 0,
          input.dangerousMode ? 1 : 0,
          input.backend === 'tmux' ? 1 : 0,
          timestamp,
          timestamp
        )
    } else {
      this.db
        .prepare(
          `INSERT INTO terminal_sessions
           (id, project_id, name, profile, provider_session_name, custom_command, backend, tmux_name, state,
            session_kind, dangerous_mode, tmux_metadata_version, archived, pinned, output,
            created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'idle', ?, ?, ?, 0, 0, '', ?, ?)`
        )
        .run(
          id,
          input.projectId,
          input.name,
          input.profile,
          input.providerSessionName,
          input.customCommand,
          input.backend,
          input.tmuxName,
          kind,
          input.dangerousMode ? 1 : 0,
          input.backend === 'tmux' ? 1 : 0,
          timestamp,
          timestamp
        )
    }
    this.addActivity(
      input.projectId,
      id,
      'terminal-created',
      `${input.name} started with the ${input.profile} profile${input.dangerousMode ? ' (permission checks disabled)' : ''}`
    )
    return this.getSessionWithoutOutput(id)!
  }

  upsertDiscoveredTmuxSession(
    projectId: string,
    name: string,
    metadata: PanePilotTmuxMetadata
  ): DiscoveredTmuxSessionUpsert | null {
    const project = this.getProjectForRuntime(projectId)
    if (
      !project ||
      !name.trim() ||
      name.length > 80 ||
      /[:\u0000-\u001f\u007f]/.test(name)
    ) {
      return null
    }
    const existing = this.getSessionWithoutOutput(metadata.terminalId)
    if (existing && existing.projectId !== projectId) return null
    // A discovery snapshot started before Archive must not undo that decision.
    if (existing?.archived) return null
    // A v0.7 LaTeX chat could briefly publish its initial ordinary-terminal
    // metadata before the attachment was written. Never let that stale remote
    // snapshot erase a richer attachment already known by this client.
    const sessionKind =
      existing?.latexChat && metadata.latex == null
        ? 'latex-chat'
        : metadata.sessionKind ??
          existing?.kind ??
          (metadata.latex ? 'latex-chat' : 'terminal')
    // A retired Q&A tmux session must not be rediscovered as a new capability.
    if (sessionKind === 'project-qna') return null
    const customCommand =
      sessionKind === 'action' ? metadata.action?.command ?? null : null
    if (sessionKind === 'action' && !metadata.action) return null

    let providerSessionId = metadata.providerSessionId
    if (providerSessionId) {
      const duplicate = this.db
        .prepare(
          `SELECT ts.id
           FROM terminal_sessions ts
           JOIN projects owner ON owner.id = ts.project_id
           WHERE owner.connection_id = ?
             AND ts.provider_session_id = ?
             AND ts.id <> ?`
        )
        .get(project.connectionId, providerSessionId, metadata.terminalId) as
        | { id: string }
        | undefined
      if (duplicate) providerSessionId = null
    }

    const timestamp = now()
    if (existing) {
      const nextProviderSessionId =
        existing.providerSessionId ?? providerSessionId
      const nextProviderSessionName =
        existing.providerSessionName ?? metadata.providerSessionName
      const shouldReactivate =
        existing.state === 'completed' || existing.state === 'error'
      const changed =
        existing.name !== name ||
        existing.kind !== sessionKind ||
        existing.profile !== metadata.profile ||
        existing.customCommand !== customCommand ||
        existing.tmuxName !== name ||
        existing.dangerousMode !== metadata.dangerousMode ||
        existing.providerSessionId !== nextProviderSessionId ||
        existing.providerSessionName !== nextProviderSessionName ||
        existing.archived ||
        shouldReactivate ||
        this.getSessionTmuxMetadataVersion(existing.id) !== 1
      if (!changed) return { session: existing, changed: false }

      if (this.tableColumns('terminal_sessions').has('label')) {
        this.db
          .prepare(
            `UPDATE terminal_sessions
             SET name = ?, label = ?, session_kind = ?, profile = ?,
                 custom_command = ?, command = ?, provider_session_id = ?,
                 provider_session_name = ?, backend = 'tmux', tmux_name = ?,
                 backend_name = ?, dangerous_mode = ?, dangerous = ?,
                 tmux_metadata_version = 1, archived = 0,
                 state = CASE WHEN state IN ('completed', 'error') THEN 'idle' ELSE state END,
                 updated_at = ?
             WHERE id = ?`
          )
          .run(
            name,
            name,
            sessionKind,
            metadata.profile,
            customCommand,
            customCommand,
            nextProviderSessionId,
            nextProviderSessionName,
            name,
            name,
            metadata.dangerousMode ? 1 : 0,
            metadata.dangerousMode ? 1 : 0,
            timestamp,
            existing.id
          )
      } else {
        this.db
          .prepare(
            `UPDATE terminal_sessions
             SET name = ?, session_kind = ?, profile = ?, custom_command = ?,
                 provider_session_id = ?,
                 provider_session_name = ?, backend = 'tmux', tmux_name = ?,
                 dangerous_mode = ?, tmux_metadata_version = 1, archived = 0,
                 state = CASE WHEN state IN ('completed', 'error') THEN 'idle' ELSE state END,
                 updated_at = ?
             WHERE id = ?`
          )
          .run(
            name,
            sessionKind,
            metadata.profile,
            customCommand,
            nextProviderSessionId,
            nextProviderSessionName,
            name,
            metadata.dangerousMode ? 1 : 0,
            timestamp,
            existing.id
          )
      }
      if (shouldReactivate) {
        this.addActivity(
          projectId,
          existing.id,
          'remote-terminal-rediscovered',
          `Rediscovered running tmux session ${name}`
        )
      }
      this.updateProjectState(projectId)
      return {
        session: this.getSessionWithoutOutput(existing.id)!,
        changed: true
      }
    }

    if (this.tableColumns('terminal_sessions').has('label')) {
      this.db
        .prepare(
          `INSERT INTO terminal_sessions
           (id, project_id, session_kind, name, label, profile, provider_session_id,
            provider_session_name, custom_command, command, backend, tmux_name,
            backend_name, state, dangerous_mode, dangerous, tmux_metadata_version,
            archived, pinned, output, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'tmux', ?, ?, 'idle', ?, ?, 1, 0, 0, '', ?, ?)`
        )
        .run(
          metadata.terminalId,
          projectId,
          sessionKind,
          name,
          name,
          metadata.profile,
          providerSessionId,
          metadata.providerSessionName,
          customCommand,
          customCommand,
          name,
          name,
          metadata.dangerousMode ? 1 : 0,
          metadata.dangerousMode ? 1 : 0,
          metadata.createdAt,
          timestamp
        )
    } else {
      this.db
        .prepare(
          `INSERT INTO terminal_sessions
           (id, project_id, session_kind, name, profile, provider_session_id,
            provider_session_name, custom_command, backend, tmux_name, state,
            dangerous_mode, tmux_metadata_version, archived, pinned, output,
            created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'tmux', ?, 'idle', ?, 1, 0, 0, '', ?, ?)`
        )
        .run(
          metadata.terminalId,
          projectId,
          sessionKind,
          name,
          metadata.profile,
          providerSessionId,
          metadata.providerSessionName,
          customCommand,
          name,
          metadata.dangerousMode ? 1 : 0,
          metadata.createdAt,
          timestamp
        )
    }
    this.addActivity(
      projectId,
      metadata.terminalId,
      'remote-terminal-discovered',
      `Discovered running tmux session ${name}`
    )
    this.updateProjectState(projectId)
    return {
      session: this.getSessionWithoutOutput(metadata.terminalId)!,
      changed: true
    }
  }

  upsertDiscoveredLatexChat(
    terminalSessionId: string,
    projectId: string,
    metadata: PanePilotTmuxLatexMetadata
  ): boolean {
    const project = this.getProjectForRuntime(projectId)
    const session = this.getSessionWithoutOutput(terminalSessionId)
    if (
      !project ||
      project.type !== 'latex' ||
      !session ||
      session.projectId !== projectId
    ) {
      return false
    }

    let sectionId: string | null = null
    if (metadata.scope === 'section') {
      const rawSource = metadata.sectionSource?.trim() ?? ''
      const sourceFile = posix.normalize(rawSource).replace(/^\.\//, '')
      const title = metadata.sectionTitle?.trim() ?? ''
      if (
        !rawSource ||
        !title ||
        title.length > 1_024 ||
        /[\u0000-\u001f\u007f]/.test(title) ||
        sourceFile === '..' ||
        sourceFile.startsWith('../') ||
        sourceFile.startsWith('/') ||
        metadata.sectionLevel == null ||
        metadata.sectionLevel < 0 ||
        metadata.sectionLevel > 6
      ) {
        return false
      }
      const matching = this.listLatexSections(projectId).find(
        (section) =>
          section.sourceFile === sourceFile && section.title === title
      )
      if (matching) {
        sectionId = matching.id
      } else {
        const desiredId = metadata.sectionId ?? randomUUID()
        const collision = this.db
          .prepare(
            `SELECT project_id, source_file, title
             FROM latex_sections WHERE id = ?`
          )
          .get(desiredId) as
          | { project_id: string; source_file: string; title: string }
          | undefined
        sectionId =
          collision &&
          (collision.project_id !== projectId ||
            collision.source_file !== sourceFile ||
            collision.title !== title)
            ? randomUUID()
            : desiredId
        const ordinalRow = this.db
          .prepare(
            'SELECT COALESCE(MAX(ordinal), -1) + 1 AS ordinal FROM latex_sections WHERE project_id = ?'
          )
          .get(projectId) as { ordinal: number }
        this.db
          .prepare(
            `INSERT INTO latex_sections
             (id, project_id, title, level, source_file, start_line, end_line,
              ordinal, missing, updated_at)
             VALUES (?, ?, ?, ?, ?, 1, 1, ?, 0, ?)
             ON CONFLICT(id) DO UPDATE SET
               title = excluded.title,
               level = excluded.level,
               source_file = excluded.source_file,
               missing = 0,
               updated_at = excluded.updated_at`
          )
          .run(
            sectionId,
            projectId,
            title,
            metadata.sectionLevel,
            sourceFile,
            ordinalRow.ordinal,
            now()
          )
      }
    }

    const existing = this.getLatexChat(terminalSessionId)
    if (
      existing?.purpose === metadata.purpose &&
      existing?.scope === metadata.scope &&
      existing.mode === metadata.mode &&
      existing.sectionId === sectionId
    ) {
      return false
    }
    const timestamp = now()
    this.db
      .prepare(
        `INSERT INTO latex_chat_sessions
         (terminal_session_id, project_id, purpose, scope, section_id, mode, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(terminal_session_id) DO UPDATE SET
           purpose = excluded.purpose,
           scope = excluded.scope,
           section_id = excluded.section_id,
           mode = excluded.mode`
      )
      .run(
        terminalSessionId,
        projectId,
        metadata.purpose,
        metadata.scope,
        sectionId,
        metadata.mode,
        existing?.createdAt ?? timestamp
      )
    if (!existing) {
      this.addActivity(
        projectId,
        terminalSessionId,
        'latex-chat-discovered',
        metadata.purpose === 'inline-edit'
          ? `Restored ${session.name} as the project inline editor`
          : `Restored ${session.name} as a ${metadata.scope} chat in ${metadata.mode} mode`
      )
    }
    return true
  }

  getSessionTmuxMetadataVersion(id: string): number {
    const row = this.db
      .prepare(
        'SELECT tmux_metadata_version AS version FROM terminal_sessions WHERE id = ?'
      )
      .get(id) as { version: number } | undefined
    return row?.version ?? 0
  }

  markSessionTmuxMetadataManaged(id: string): boolean {
    if (this.getSessionTmuxMetadataVersion(id) === 1) return false
    const result = this.db
      .prepare(
        'UPDATE terminal_sessions SET tmux_metadata_version = 1, updated_at = ? WHERE id = ?'
      )
      .run(now(), id)
    return result.changes > 0
  }

  isSessionPendingRebootRecovery(id: string): boolean {
    const row = this.db.prepare(
      'SELECT reboot_recovery_pending AS pending FROM terminal_sessions WHERE id = ?'
    ).get(id) as { pending: number } | undefined
    return row?.pending === 1
  }

  clearSessionRebootRecovery(id: string): void {
    this.db.prepare(
      'UPDATE terminal_sessions SET reboot_recovery_pending = 0 WHERE id = ? AND reboot_recovery_pending = 1'
    ).run(id)
  }

  deferSessionForRebootRecovery(id: string, remote = false): void {
    const session = this.requireSession(id)
    if (this.isSessionPendingRebootRecovery(id)) return
    if (session.backend !== 'tmux' || !session.tmuxName ||
        ['completed', 'error'].includes(session.state)) {
      throw new Error('Only an active tmux session can wait for reboot recovery.')
    }
    this.db.prepare(
      "UPDATE terminal_sessions SET reboot_recovery_pending = 1, state = 'idle', updated_at = ? WHERE id = ?"
    ).run(now(), id)
    this.addActivity(
      session.projectId, id, remote ? 'terminal-remote-pending' : 'terminal-reboot-pending',
      remote
        ? `${session.name} will resume on its SSH host when opened; its tmux session is missing.`
        : `${session.name} will resume when opened after the computer restarted.`
    )
    this.updateProjectState(session.projectId)
  }

  prepareSessionForRebootRecovery(
    id: string,
    recreated = true,
    remote = false
  ): TerminalSession {
    const session = this.requireSession(id)
    if (
      session.backend !== 'tmux' ||
      !session.tmuxName ||
      ['completed', 'error'].includes(session.state)
    ) {
      throw new Error('Only an active tmux session can be restored after reboot.')
    }
    const timestamp = now()
    this.db
      .prepare(
        "UPDATE terminal_sessions SET state = 'idle', reboot_recovery_pending = 0, updated_at = ? WHERE id = ?"
      )
      .run(timestamp, id)
    this.addActivity(
      session.projectId,
      session.id,
      remote ? 'terminal-remote-restored' : 'terminal-reboot-restored',
      remote
        ? `${recreated ? 'Recreated' : 'Recovered'} ${session.name} on its SSH host.`
        : `${recreated ? 'Recreated' : 'Recovered'} ${session.name} from its saved session.`
    )
    this.updateProjectState(session.projectId)
    return this.requireSession(id)
  }

  markMissingTmuxSession(id: string): boolean {
    const session = this.getSessionWithoutOutput(id)
    if (
      !session ||
      session.backend !== 'tmux' ||
      session.state === 'completed' ||
      session.state === 'error'
    ) {
      return false
    }
    return this.setSessionState(
      id,
      'completed',
      `${session.name} is no longer running in tmux.`
    )
  }

  getSession(id: string): TerminalSession | null {
    return this.getSessionSnapshot(id, true)
  }

  getSessionWithoutOutput(id: string): TerminalSession | null {
    return this.getSessionSnapshot(id, false)
  }

  private getSessionSnapshot(
    id: string,
    includeOutput: boolean
  ): TerminalSession | null {
    const row = this.db
      .prepare(
        `SELECT id, project_id, session_kind, name, profile,
                provider_session_id, provider_session_name,
                custom_command, backend, tmux_name, state,
                dangerous_mode, archived, pinned, flagged, reboot_recovery_pending,
                ${includeOutput ? 'output' : "'' AS output"},
                created_at, updated_at
         FROM terminal_sessions WHERE id = ?`
      )
      .get(id) as SessionRow | undefined
    return row
      ? mapSession(
          row,
          this.getLatexChat(id),
          includeOutput ? this.outputForSession(id, row.output) : ''
        )
      : null
  }

  appendOutput(id: string, data: string): void {
    if (!data) return
    this.inTransaction(() => {
      this.appendOutputChunks(id, data)
      this.pruneOutputChunks(id)
      this.db
        .prepare(
          `UPDATE terminal_sessions
           SET output = '', updated_at = ?
           WHERE id = ?`
        )
        .run(now(), id)
    })
  }

  replaceOutput(id: string, data: string): void {
    this.inTransaction(() => {
      this.db
        .prepare('DELETE FROM terminal_output_chunks WHERE terminal_session_id = ?')
        .run(id)
      this.insertOutputChunks(id, data)
      this.db
        .prepare(
          `UPDATE terminal_sessions
           SET output = '', updated_at = ?
           WHERE id = ?`
        )
        .run(now(), id)
    })
  }

  setSessionState(id: string, state: AgentState, message?: string): boolean {
    if (state === 'completed' || state === 'error') this.clearSessionRebootRecovery(id)
    const session = this.getSessionWithoutOutput(id)
    if (!session || session.state === state || (session.archived && state !== 'completed' && state !== 'error')) return false
    const timestamp = now()
    this.db
      .prepare('UPDATE terminal_sessions SET state = ?, updated_at = ? WHERE id = ?')
      .run(state, timestamp, id)
    if (message) this.addActivity(session.projectId, id, 'state-changed', message)
    this.updateProjectState(session.projectId)
    return true
  }

  setSessionProviderId(
    id: string,
    provider: ConversationProvider,
    providerSessionId: string
  ): boolean {
    const session = this.requireSession(id)
    if (session.profile !== provider) {
      throw new Error(
        `A ${provider} session cannot be linked to a ${session.profile} terminal.`
      )
    }
    const cleaned = providerSessionId.trim()
    if (!cleaned || cleaned.length > 200) {
      throw new Error('The provider session ID is invalid.')
    }
    if (session.providerSessionId === cleaned) return false
    if (session.providerSessionId) {
      throw new Error('This terminal is already linked to a provider session.')
    }
    const duplicate = this.db
      .prepare(
        `SELECT ts.id
         FROM terminal_sessions ts
         JOIN projects owner ON owner.id = ts.project_id
         JOIN projects target ON target.id = ?
         WHERE owner.connection_id = target.connection_id
           AND ts.provider_session_id = ?
           AND ts.id <> ?`
      )
      .get(session.projectId, cleaned, id) as { id: string } | undefined
    if (duplicate) {
      throw new Error('That provider session is already linked to another terminal.')
    }
    this.db
      .prepare(
        'UPDATE terminal_sessions SET provider_session_id = ?, updated_at = ? WHERE id = ?'
      )
      .run(cleaned, now(), id)
    this.addActivity(
      session.projectId,
      id,
      'provider-session-linked',
      `Linked ${session.name} to ${provider === 'claude' ? 'Claude' : 'Codex'} session ${cleaned}`
    )
    return true
  }

  clearSessionProviderId(id: string): boolean {
    const session = this.requireSession(id)
    if (!session.providerSessionId) return false
    this.db
      .prepare(
        `UPDATE terminal_sessions
         SET provider_session_id = NULL, updated_at = ?
         WHERE id = ?`
      )
      .run(now(), id)
    return true
  }

  listReservedTmuxNames(connectionId: string): Set<string> {
    const rows = this.db.prepare(
      `SELECT ts.tmux_name AS name FROM terminal_sessions ts
       JOIN projects p ON p.id = ts.project_id
       WHERE p.connection_id = ? AND ts.tmux_name IS NOT NULL`
    ).all(connectionId) as Array<{ name: string }>
    return new Set(rows.map((row) => row.name))
  }

  listClaimedProviderSessionIds(connectionId: string): Set<string> {
    const rows = this.db
      .prepare(
        `SELECT ts.provider_session_id AS id
         FROM terminal_sessions ts
         JOIN projects p ON p.id = ts.project_id
         WHERE p.connection_id = ? AND ts.provider_session_id IS NOT NULL`
      )
      .all(connectionId) as Array<{ id: string }>
    return new Set(rows.map((row) => row.id))
  }

  renameSession(id: string, name: string, tmuxName?: string | null): void {
    const session = this.requireSession(id)
    const timestamp = now()
    if (this.tableColumns('terminal_sessions').has('label')) {
      this.db
        .prepare(
          `UPDATE terminal_sessions
           SET name = ?, label = ?, tmux_name = COALESCE(?, tmux_name),
               backend_name = COALESCE(?, backend_name), updated_at = ?
           WHERE id = ?`
        )
        .run(name, name, tmuxName ?? null, tmuxName ?? null, timestamp, id)
    } else {
      this.db
        .prepare(
          `UPDATE terminal_sessions
           SET name = ?, tmux_name = COALESCE(?, tmux_name), updated_at = ?
           WHERE id = ?`
        )
        .run(name, tmuxName ?? null, timestamp, id)
    }
    this.addActivity(session.projectId, id, 'terminal-renamed', `Renamed terminal to ${name}`)
  }

  transferSession(id: string, targetProjectId: string): TerminalSession {
    const session = this.requireSession(id)
    if (session.kind !== 'terminal') {
      throw new Error('Only ordinary terminal sessions can be transferred.')
    }
    const sourceProject = this.getProjectForRuntime(session.projectId)
    const targetProject = this.getProjectForRuntime(targetProjectId)
    if (!sourceProject || !targetProject || targetProject.archived) {
      throw new Error('Choose an active destination project.')
    }
    if (sourceProject.id === targetProject.id) return session
    if (sourceProject.connectionId !== targetProject.connectionId) {
      throw new Error('A terminal can only move to a project on the same machine.')
    }
    const timestamp = now()
    this.inTransaction(() => {
      this.db
        .prepare(
          `UPDATE terminal_sessions
           SET project_id = ?, pinned = 0, updated_at = ?
           WHERE id = ?`
        )
        .run(targetProject.id, timestamp, id)
      this.addActivity(
        sourceProject.id,
        id,
        'terminal-transferred-out',
        `Transferred ${session.name} to ${targetProject.name}`
      )
      this.addActivity(
        targetProject.id,
        id,
        'terminal-transferred-in',
        `Received ${session.name} from ${sourceProject.name}`
      )
      this.updateProjectState(sourceProject.id)
      this.updateProjectState(targetProject.id)
    })
    return this.requireSession(id)
  }

  setSessionPinned(id: string, pinned: boolean): void {
    const session = this.requireSession(id)
    if (session.pinned === pinned) return
    this.db
      .prepare('UPDATE terminal_sessions SET pinned = ?, updated_at = ? WHERE id = ?')
      .run(pinned ? 1 : 0, now(), id)
    this.addActivity(
      session.projectId,
      id,
      pinned ? 'terminal-pinned' : 'terminal-unpinned',
      `${pinned ? 'Pinned' : 'Unpinned'} ${session.name}`
    )
  }

  setSessionFlagged(id: string, flagged: boolean): void {
    const session = this.requireSession(id)
    if (session.flagged === flagged) return
    this.db
      .prepare('UPDATE terminal_sessions SET flagged = ?, updated_at = ? WHERE id = ?')
      .run(flagged ? 1 : 0, now(), id)
    this.addActivity(
      session.projectId,
      id,
      flagged ? 'terminal-flagged' : 'terminal-unflagged',
      `${flagged ? 'Flagged' : 'Unflagged'} ${session.name}`
    )
  }

  setSessionArchived(id: string, archived: boolean): TerminalSession {
    const session = this.requireSession(id)
    if (session.kind !== 'terminal') throw new Error('Only ordinary terminal tabs can be archived.')
    const project = this.getProjectForRuntime(session.projectId)
    if (!project || project.archived) throw new Error('Restore the project before changing its terminal archive.')
    if (session.archived === archived) return session
    if (archived && !['completed', 'error'].includes(session.state)) {
      throw new Error('Stop the terminal before archiving it.')
    }
    this.inTransaction(() => {
      this.db.prepare('UPDATE terminal_sessions SET archived = ?, reboot_recovery_pending = 0, updated_at = ? WHERE id = ?')
        .run(archived ? 1 : 0, now(), id)
      this.addActivity(session.projectId, id, archived ? 'terminal-archived' : 'terminal-restored',
        `${archived ? 'Archived' : 'Restored'} terminal ${session.name}`)
      this.updateProjectState(session.projectId)
    })
    return this.getSessionWithoutOutput(id)!
  }

  deleteSession(id: string): void {
    const session = this.requireSession(id)
    if (!['completed', 'error'].includes(session.state)) {
      throw new Error('Stop the terminal before deleting it.')
    }
    this.inTransaction(() => {
      this.db.prepare('DELETE FROM agent_events WHERE terminal_session_id = ?').run(id)
      this.db.prepare('DELETE FROM terminal_sessions WHERE id = ?').run(id)
    })
    this.addActivity(session.projectId, null, 'terminal-deleted', `Permanently deleted ${session.name}`)
    this.updateProjectState(session.projectId)
  }

  listPortForwards(connectionId: string): StoredPortForward[] {
    const rows = this.db
      .prepare(
        `SELECT id, connection_id, name, bind_address, local_port, remote_host, remote_port,
                created_at
         FROM port_forwards WHERE connection_id = ? ORDER BY created_at`
      )
      .all(connectionId) as PortForwardRow[]
    return rows.map(mapPortForward)
  }

  getPortForward(id: string): StoredPortForward | null {
    const row = this.db
      .prepare(
        `SELECT id, connection_id, name, bind_address, local_port, remote_host, remote_port,
                created_at
         FROM port_forwards WHERE id = ?`
      )
      .get(id) as PortForwardRow | undefined
    return row ? mapPortForward(row) : null
  }

  createPortForward(input: {
    connectionId: string
    name: string
    localPort: number
    remoteHost: string
    remotePort: number
  }): StoredPortForward {
    const connection = this.getConnection(input.connectionId)
    if (!connection || connection.kind !== 'ssh') {
      throw new Error('Port forwarding requires an SSH connection.')
    }
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO port_forwards
         (id, connection_id, name, bind_address, local_port, remote_host, remote_port, created_at)
         VALUES (?, ?, ?, '127.0.0.1', ?, ?, ?, ?)`
      )
      .run(
        id,
        input.connectionId,
        input.name,
        input.localPort,
        input.remoteHost,
        input.remotePort,
        now()
      )
    return this.getPortForward(id)!
  }

  deletePortForward(id: string): void {
    this.db.prepare('DELETE FROM port_forwards WHERE id = ?').run(id)
  }

  getGoogleDriveConnection(projectId: string): StoredGoogleDriveConnection | null {
    const row = this.db
      .prepare(
        `SELECT project_id, remote_name, folder_path, folder_id,
                connected_at, updated_at
         FROM google_drive_connections WHERE project_id = ?`
      )
      .get(projectId) as GoogleDriveConnectionRow | undefined
    return row ? mapGoogleDriveConnection(row) : null
  }

  saveGoogleDriveConnection(input: {
    projectId: string
    remoteName: string
    folderPath: string
    folderId: string | null
  }): StoredGoogleDriveConnection {
    const project = this.getProjectForRuntime(input.projectId)
    if (!project) throw new Error('Project not found.')
    const timestamp = now()
    const existing = this.getGoogleDriveConnection(input.projectId)
    this.db
      .prepare(
        `INSERT INTO google_drive_connections
           (project_id, remote_name, folder_path, folder_id, connected_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           remote_name = excluded.remote_name,
           folder_path = excluded.folder_path,
           folder_id = excluded.folder_id,
           connected_at = excluded.connected_at,
           updated_at = excluded.updated_at`
      )
      .run(
        input.projectId,
        input.remoteName,
        input.folderPath,
        input.folderId,
        timestamp,
        timestamp
      )
    if (existing) {
      this.db
        .prepare('DELETE FROM google_drive_files WHERE project_id = ?')
        .run(input.projectId)
    }
    this.addActivity(
      input.projectId,
      null,
      'google-drive-connected',
      `Connected Google Drive at ${input.remoteName}:${input.folderPath}`
    )
    return this.getGoogleDriveConnection(input.projectId)!
  }

  deleteGoogleDriveConnection(projectId: string): void {
    const connection = this.getGoogleDriveConnection(projectId)
    if (!connection) return
    this.db
      .prepare('DELETE FROM google_drive_connections WHERE project_id = ?')
      .run(projectId)
    this.addActivity(
      projectId,
      null,
      'google-drive-disconnected',
      'Removed the Google Drive connection from this project'
    )
  }

  getGoogleDriveFile(
    projectId: string,
    relativePath: string
  ): StoredGoogleDriveFile | null {
    const row = this.db
      .prepare(
        `SELECT project_id, relative_path, drive_file_id, web_view_link, updated_at
         FROM google_drive_files WHERE project_id = ? AND relative_path = ?`
      )
      .get(projectId, relativePath) as GoogleDriveFileRow | undefined
    return row ? mapGoogleDriveFile(row) : null
  }

  saveGoogleDriveFile(input: {
    projectId: string
    relativePath: string
    driveFileId: string
    webViewLink: string
  }): StoredGoogleDriveFile {
    const timestamp = now()
    const existing = this.getGoogleDriveFile(input.projectId, input.relativePath)
    this.db
      .prepare(
        `INSERT INTO google_drive_files
           (project_id, relative_path, drive_file_id, web_view_link, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(project_id, relative_path) DO UPDATE SET
           drive_file_id = excluded.drive_file_id,
           web_view_link = excluded.web_view_link,
           updated_at = excluded.updated_at`
      )
      .run(
        input.projectId,
        input.relativePath,
        input.driveFileId,
        input.webViewLink,
        timestamp
      )
    this.addActivity(
      input.projectId,
      null,
      existing ? 'google-drive-file-updated' : 'google-drive-file-uploaded',
      `${existing ? 'Updated' : 'Uploaded'} ${input.relativePath} in Google Drive · ${input.webViewLink}`
    )
    return this.getGoogleDriveFile(input.projectId, input.relativePath)!
  }

  recordGoogleDrivePublicLink(
    projectId: string,
    relativePath: string,
    url: string
  ): void {
    this.addActivity(
      projectId,
      null,
      'google-drive-public-link-created',
      `Created a public Drive link for ${relativePath} · ${url}`
    )
  }

  recordGoogleDrivePublicLinkRemoved(
    projectId: string,
    relativePath: string
  ): void {
    this.addActivity(
      projectId,
      null,
      'google-drive-public-link-removed',
      `Removed the public Drive link for ${relativePath}`
    )
  }

  deleteGoogleDriveFile(projectId: string, relativePath: string): void {
    this.db
      .prepare(
        'DELETE FROM google_drive_files WHERE project_id = ? AND relative_path = ?'
      )
      .run(projectId, relativePath)
  }

  private requireSession(id: string): TerminalSession {
    const session = this.getSessionWithoutOutput(id)
    if (!session) throw new Error('Terminal session not found.')
    return session
  }

  private addActivity(
    projectId: string,
    sessionId: string | null,
    kind: string,
    message: string
  ): void {
    const timestamp = now()
    if (this.tableColumns('activities').has('content')) {
      this.db
        .prepare(
          `INSERT INTO activities
           (id, project_id, session_id, kind, message, content, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(randomUUID(), projectId, sessionId, kind, message, message, timestamp)
    } else {
      this.db
        .prepare(
          `INSERT INTO activities (id, project_id, session_id, kind, message, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(randomUUID(), projectId, sessionId, kind, message, timestamp)
    }
    this.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(timestamp, projectId)
  }

  private updateProjectState(projectId: string): void {
    const states = this.db
      .prepare(
        `SELECT state FROM terminal_sessions
         WHERE project_id = ? AND archived = 0
           AND session_kind NOT IN ('action', 'project-qna')`
      )
      .all(projectId) as Array<{ state: AgentState }>
    const aggregate =
      STATE_PRIORITY.find((candidate) => states.some(({ state }) => state === candidate)) ?? 'idle'
    this.db
      .prepare('UPDATE projects SET state = ?, updated_at = ? WHERE id = ?')
      .run(aggregate, now(), projectId)
  }

  private inTransaction<T>(action: () => T): T {
    this.db.exec('BEGIN')
    try {
      const result = action()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  close(): void {
    this.db.close()
  }
}
