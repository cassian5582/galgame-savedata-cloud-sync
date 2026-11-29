import { execFile } from 'node:child_process'
import { lstat, mkdir, readdir, readFile, realpath } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { isCloudConverterId, isCloudRelativePath, isUnsyncedFileName } from '@savedata-sync/shared'
import type {
  CloudConversionOutcome,
  CloudConversionStatus,
  CloudConverterCatalog,
  CloudConverterInfo,
  CloudSavePlatform,
} from '@savedata-sync/shared'
import type { CloudServerConfig } from './config.ts'
import { CloudServerError } from './errors.ts'
import { KeyedAsyncLock } from './locks.ts'

const execFileAsync = promisify(execFile)

const DEFAULT_CONVERTER_PYTHON = 'python3'
const DEFAULT_CONVERTER_TIMEOUT_MS = 120_000
const GIT_TIMEOUT_MS = 120_000
const MAX_STDIO_BYTES = 4 * 1024 * 1024
const DEFAULT_IGNORED_OUTPUTS = new Set(['conversion_report.json'])
const IGNORED_CONVERTER_DIRS = new Set(['dist', '__pycache__', 'node_modules'])

interface ConverterManifest {
  readonly id: string
  readonly name: string
  readonly version: string | null
  readonly description: string | null
  readonly dirPath: string
  readonly entrypoint: string
  readonly toSwitchArgs: readonly string[] | null
  readonly toPcArgs: readonly string[] | null
  readonly ignoreOutputs: ReadonlySet<string>
}

/** 单次跨平台存档转换任务的输入参数。 */
export interface RunSaveConversionInput {
  readonly converterId: string
  readonly sourcePlatform: CloudSavePlatform
  readonly sourceDir: string
  readonly existingTargetDir: string | null
  readonly workDir: string
}

/** 已输出的转换后相对路径与磁盘绝对路径。 */
export interface ConvertedOutputFile {
  readonly path: readonly string[]
  readonly fullPath: string
}

/** 单次跨平台存档转换结果及待发布的文件列表。 */
export interface RunSaveConversionResult {
  readonly outcome: CloudConversionOutcome
  readonly outputDir: string
  readonly files: readonly ConvertedOutputFile[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isInsideRoot(rootRealPath: string, candidateRealPath: string): boolean {
  const rel = relative(rootRealPath, candidateRealPath)
  return rel === '' || (!rel.startsWith('..') && !rel.includes(`..${sep}`) && rel !== '..')
}

function sanitizeMessage(raw: string, pathsToMask: readonly string[]): string {
  let text = raw
  for (const pathItem of pathsToMask) {
    if (pathItem) {
      text = text.split(pathItem).join('<dir>')
    }
  }
  const compact = text.replace(/\s+/gu, ' ').trim()
  if (compact.length === 0) {
    return 'Save conversion failed.'
  }
  return compact.length > 240 ? `${compact.slice(0, 237)}...` : compact
}

function isValidRepoUrl(rawUrl: string): boolean {
  if (rawUrl.startsWith('-')) {
    return false
  }
  try {
    const parsed = new URL(rawUrl)
    return (
      parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'file:'
    )
  } catch {
    return false
  }
}

function buildChildEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: process.env.HOME ?? '/tmp',
    TMPDIR: process.env.TMPDIR ?? '/tmp',
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    PYTHONIOENCODING: 'utf-8',
  }
}

async function readOptionalVersionFromInit(toolDir: string): Promise<string | null> {
  try {
    const initSource = await readFile(join(toolDir, 'savebridge', '__init__.py'), 'utf8')
    const match = /__version__\s*=\s*['"]([^'"]+)['"]/u.exec(initSource)
    return match?.[1]?.trim() || null
  } catch {
    return null
  }
}

function isSafeEntrypoint(value: string): boolean {
  if (!value || value.includes('\\') || value.startsWith('/') || value.startsWith('.')) {
    return false
  }
  const segments = value.split('/')
  return isCloudRelativePath(segments)
}

function parseArgsTemplate(value: unknown): readonly string[] | null {
  if (!Array.isArray(value) || value.length === 0) {
    return null
  }
  const args: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0) {
      return null
    }
    args.push(item)
  }
  return args
}

async function loadToolManifest(
  dirPath: string,
  dirName: string,
): Promise<ConverterManifest | null> {
  let manifestRaw: unknown
  try {
    const text = await readFile(join(dirPath, 'converter.json'), 'utf8')
    manifestRaw = JSON.parse(text) as unknown
  } catch {
    manifestRaw = null
  }

  if (manifestRaw !== null) {
    if (!isRecord(manifestRaw)) {
      return null
    }
    const entrypoint =
      typeof manifestRaw.entrypoint === 'string' ? manifestRaw.entrypoint.trim() : 'app.py'
    if (!isSafeEntrypoint(entrypoint)) {
      return null
    }
    const entryStats = await lstat(join(dirPath, ...entrypoint.split('/'))).catch(() => null)
    if (!entryStats || !entryStats.isFile() || entryStats.isSymbolicLink()) {
      return null
    }
    const name =
      typeof manifestRaw.name === 'string' && manifestRaw.name.trim().length > 0
        ? manifestRaw.name.trim()
        : dirName
    const version =
      typeof manifestRaw.version === 'string' && manifestRaw.version.trim().length > 0
        ? manifestRaw.version.trim()
        : await readOptionalVersionFromInit(dirPath)
    const description =
      typeof manifestRaw.description === 'string' && manifestRaw.description.trim().length > 0
        ? manifestRaw.description.trim()
        : null
    const ignoreOutputs = new Set(DEFAULT_IGNORED_OUTPUTS)
    if (Array.isArray(manifestRaw.ignoreOutputs)) {
      for (const item of manifestRaw.ignoreOutputs) {
        if (typeof item === 'string' && item.trim().length > 0) {
          ignoreOutputs.add(item.trim())
        }
      }
    }
    return {
      id: dirName,
      name,
      version,
      description,
      dirPath,
      entrypoint,
      toSwitchArgs: parseArgsTemplate(manifestRaw.toSwitchArgs),
      toPcArgs: parseArgsTemplate(manifestRaw.toPcArgs),
      ignoreOutputs,
    }
  }

  const entryStats = await lstat(join(dirPath, 'app.py')).catch(() => null)
  if (!entryStats || !entryStats.isFile() || entryStats.isSymbolicLink()) {
    return null
  }
  return {
    id: dirName,
    name: dirName,
    version: await readOptionalVersionFromInit(dirPath),
    description: null,
    dirPath,
    entrypoint: 'app.py',
    toSwitchArgs: null,
    toPcArgs: null,
    ignoreOutputs: DEFAULT_IGNORED_OUTPUTS,
  }
}

async function collectFiles(
  rootDir: string,
  ignoreNames: ReadonlySet<string>,
): Promise<readonly ConvertedOutputFile[]> {
  const results: ConvertedOutputFile[] = []
  const walk = async (dirPath: string, prefix: readonly string[]): Promise<void> => {
    const dirents = await readdir(dirPath, { withFileTypes: true })
    dirents.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
    for (const dirent of dirents) {
      if (dirent.name.startsWith('.') || ignoreNames.has(dirent.name)) {
        continue
      }
      if (dirent.isSymbolicLink() || isUnsyncedFileName(dirent.name)) {
        continue
      }
      const fullPath = join(dirPath, dirent.name)
      const relPath = [...prefix, dirent.name]
      if (!isCloudRelativePath(relPath)) {
        continue
      }
      if (dirent.isDirectory()) {
        await walk(fullPath, relPath)
      } else if (dirent.isFile()) {
        results.push({ path: relPath, fullPath })
      }
    }
  }
  await walk(rootDir, [])
  return results
}

async function findSwitchSaveFile(sourceDir: string): Promise<string | null> {
  const topEntries = await readdir(sourceDir, { withFileTypes: true }).catch(() => [])
  const preferredTop = topEntries.find(
    (item) => item.isFile() && item.name.toLowerCase() === 'savedata000',
  )
  if (preferredTop) {
    return join(sourceDir, preferredTop.name)
  }
  const allFiles = await collectFiles(sourceDir, new Set())
  const preferredNested = allFiles.find(
    (item) => item.path[item.path.length - 1]?.toLowerCase() === 'savedata000',
  )
  if (preferredNested) {
    return preferredNested.fullPath
  }
  if (allFiles.length === 1 && allFiles[0]) {
    return allFiles[0].fullPath
  }
  return null
}

async function hasAnySudFile(targetDir: string | null): Promise<boolean> {
  if (!targetDir) {
    return false
  }
  const entries = await readdir(targetDir, { withFileTypes: true }).catch(() => [])
  return entries.some((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.sud'))
}

async function findSwitchBaseFile(targetDir: string | null): Promise<string | null> {
  if (!targetDir) {
    return null
  }
  const entries = await readdir(targetDir, { withFileTypes: true }).catch(() => [])
  const matched = entries.find(
    (entry) => entry.isFile() && entry.name.toLowerCase() === 'savedata000',
  )
  return matched ? join(targetDir, matched.name) : null
}

function renderCustomArgs(
  template: readonly string[],
  vars: Readonly<Record<string, string | null>>,
): string[] {
  const rendered: string[] = []
  for (const token of template) {
    if (token === '{base}' && !vars.base) {
      rendered.pop()
      continue
    }
    if (token === '{template}' && !vars.template) {
      rendered.pop()
      continue
    }
    rendered.push(
      token
        .replaceAll('{source}', vars.source ?? '')
        .replaceAll('{output}', vars.output ?? '')
        .replaceAll('{base}', vars.base ?? '')
        .replaceAll('{template}', vars.template ?? ''),
    )
  }
  return rendered
}

async function readConversionReportStats(outputDir: string): Promise<{
  readonly converted: number
  readonly failed: number
  readonly firstReason: string | null
}> {
  try {
    const raw = JSON.parse(
      await readFile(join(outputDir, 'conversion_report.json'), 'utf8'),
    ) as unknown
    if (!isRecord(raw)) {
      return { converted: 0, failed: 0, firstReason: null }
    }
    const converted =
      typeof raw.converted_records === 'number' && Number.isSafeInteger(raw.converted_records)
        ? Math.max(0, raw.converted_records)
        : Array.isArray(raw.converted)
          ? raw.converted.length
          : 0
    const failedList: unknown[] = Array.isArray(raw.failed) ? raw.failed : []
    const firstItem = failedList[0]
    const firstReason =
      isRecord(firstItem) && typeof firstItem.reason === 'string' && firstItem.reason.trim()
        ? firstItem.reason.trim()
        : null
    return {
      converted,
      failed: failedList.length,
      firstReason,
    }
  } catch {
    return { converted: 0, failed: 0, firstReason: null }
  }
}

/** 管理服务端 SaveBridge 存档转换工具的自动发现、在线拉取更新与跨平台转换执行。 */
export class SaveBridgeManager {
  private readonly convertersDir: string | null
  private readonly repoUrl: string | null
  private readonly pythonBin: string
  private readonly timeoutMs: number
  private readonly updateLock = new KeyedAsyncLock()

  constructor(config: CloudServerConfig) {
    this.convertersDir = config.convertersDir ?? null
    this.repoUrl = config.convertersRepoUrl ?? null
    this.pythonBin = config.converterPythonBin || DEFAULT_CONVERTER_PYTHON
    this.timeoutMs = config.converterTimeoutMs || DEFAULT_CONVERTER_TIMEOUT_MS
  }

  /** 列出当前已发现的存档转换工具目录与仓库版本状态。 */
  async listCatalog(): Promise<CloudConverterCatalog> {
    const manifests = await this.scanManifests()
    const converters: CloudConverterInfo[] = manifests.map((item) => ({
      id: item.id,
      name: item.name,
      version: item.version,
      description: item.description,
    }))
    const gitInfo = await this.readGitMetadata()
    return {
      converters,
      repoUrl: this.repoUrl,
      gitCommit: gitInfo.commit,
      updatedAt: gitInfo.updatedAt,
      canUpdate: Boolean(this.convertersDir && this.repoUrl),
    }
  }

  /** 校验转换工具标识是否存在并返回其内部描述。 */
  async requireConverter(converterId: string): Promise<CloudConverterInfo> {
    if (!isCloudConverterId(converterId)) {
      throw new CloudServerError('invalid-request', 'Invalid save converter ID.')
    }
    const manifests = await this.scanManifests()
    const found = manifests.find((item) => item.id === converterId)
    if (!found) {
      throw new CloudServerError('not-found', `Save converter "${converterId}" was not found.`)
    }
    return {
      id: found.id,
      name: found.name,
      version: found.version,
      description: found.description,
    }
  }

  /** 从配置的 Git 仓库克隆或快进拉取最新存档转换工具，并返回最新目录。 */
  async updateFromRepo(): Promise<CloudConverterCatalog> {
    if (!this.convertersDir || !this.repoUrl) {
      throw new CloudServerError(
        'unsupported-operation',
        'Converter repository updates are not configured on this server.',
      )
    }
    if (!isValidRepoUrl(this.repoUrl)) {
      throw new CloudServerError('invalid-request', 'Converter repository URL is invalid.')
    }
    const targetDir = this.convertersDir
    const repoUrl = this.repoUrl

    return this.updateLock.runExclusive('converters-update', async () => {
      const gitDirStats = await lstat(join(targetDir, '.git')).catch(() => null)
      try {
        if (gitDirStats?.isDirectory()) {
          await execFileAsync('git', ['-C', targetDir, 'pull', '--ff-only'], {
            timeout: GIT_TIMEOUT_MS,
            maxBuffer: MAX_STDIO_BYTES,
            env: buildChildEnv(),
          })
        } else {
          const existingEntries = await readdir(targetDir).catch(() => null)
          if (existingEntries && existingEntries.length > 0) {
            throw new CloudServerError(
              'task-conflict',
              'Converter directory is non-empty and is not a git repository.',
            )
          }
          await mkdir(dirname(targetDir), { recursive: true })
          await execFileAsync('git', ['clone', '--depth', '1', '--', repoUrl, targetDir], {
            timeout: GIT_TIMEOUT_MS,
            maxBuffer: MAX_STDIO_BYTES,
            env: buildChildEnv(),
          })
        }
      } catch (error) {
        if (error instanceof CloudServerError) {
          throw error
        }
        const rawStderr =
          typeof error === 'object' && error !== null && 'stderr' in error
            ? String(error.stderr)
            : error instanceof Error
              ? error.message
              : 'Git update failed.'
        throw new CloudServerError(
          'network-failure',
          `Failed to update converters: ${sanitizeMessage(rawStderr, [targetDir, repoUrl])}`,
          error,
        )
      }
      return this.listCatalog()
    })
  }

  /** 执行跨平台存档转换，返回输出文件列表与结构化转换结果；失败时不抛出异常。 */
  async convertSave(input: RunSaveConversionInput): Promise<RunSaveConversionResult> {
    const targetPlatform: CloudSavePlatform =
      input.sourcePlatform === 'windows' ? 'switch' : 'windows'
    const outputDir = join(input.workDir, 'output')
    const failResult = (message: string): RunSaveConversionResult => ({
      outcome: {
        converterId: input.converterId,
        sourcePlatform: input.sourcePlatform,
        targetPlatform,
        status: 'failed',
        convertedRecords: 0,
        failedRecords: 0,
        message: sanitizeMessage(message, [
          this.convertersDir ?? '',
          input.sourceDir,
          input.existingTargetDir ?? '',
          input.workDir,
        ]),
      },
      outputDir,
      files: [],
    })

    if (!this.convertersDir) {
      return failResult('Converters directory is not configured on this server.')
    }
    const manifests = await this.scanManifests()
    const manifest = manifests.find((item) => item.id === input.converterId)
    if (!manifest) {
      return failResult(`Converter "${input.converterId}" is not available.`)
    }

    const rootReal = await realpath(this.convertersDir).catch(() => null)
    const toolReal = await realpath(manifest.dirPath).catch(() => null)
    if (!rootReal || !toolReal || !isInsideRoot(rootReal, toolReal)) {
      return failResult('Converter path validation failed.')
    }

    let cliArgs: string[]
    if (input.sourcePlatform === 'windows') {
      const baseFile = await findSwitchBaseFile(input.existingTargetDir)
      const subArgs = manifest.toSwitchArgs
        ? renderCustomArgs(manifest.toSwitchArgs, {
            source: input.sourceDir,
            output: outputDir,
            base: baseFile,
            template: null,
          })
        : [
            'to-switch',
            '--source',
            input.sourceDir,
            '--output',
            outputDir,
            ...(baseFile ? ['--base', baseFile] : []),
          ]
      cliArgs = [manifest.entrypoint, ...subArgs]
    } else {
      const switchFile = await findSwitchSaveFile(input.sourceDir)
      if (!switchFile) {
        return failResult('No Switch save file (savedata000) found to convert.')
      }
      const hasTemplate = await hasAnySudFile(input.existingTargetDir)
      const subArgs = manifest.toPcArgs
        ? renderCustomArgs(manifest.toPcArgs, {
            source: switchFile,
            output: outputDir,
            base: null,
            template: hasTemplate ? input.existingTargetDir : null,
          })
        : [
            'to-pc',
            '--source',
            switchFile,
            '--output',
            outputDir,
            ...(hasTemplate && input.existingTargetDir
              ? ['--template', input.existingTargetDir]
              : []),
          ]
      cliArgs = [manifest.entrypoint, ...subArgs]
    }

    let exitCode = 0
    let stderrText = ''
    try {
      await execFileAsync(this.pythonBin, cliArgs, {
        cwd: manifest.dirPath,
        timeout: this.timeoutMs,
        maxBuffer: MAX_STDIO_BYTES,
        env: buildChildEnv(),
      })
    } catch (error) {
      const errObj = error as {
        code?: unknown
        signal?: unknown
        stderr?: unknown
        message?: string
      }
      stderrText = typeof errObj.stderr === 'string' ? errObj.stderr : (errObj.message ?? '')
      if (typeof errObj.code === 'number') {
        exitCode = errObj.code
      } else if (errObj.signal === 'SIGTERM' || errObj.signal === 'SIGKILL') {
        return failResult('Save conversion timed out.')
      } else {
        return failResult(stderrText || 'Failed to execute save converter.')
      }
    }

    if (exitCode !== 0 && exitCode !== 2) {
      return failResult(stderrText || `Converter exited with code ${exitCode}.`)
    }

    const reportStats = await readConversionReportStats(outputDir)
    const files = await collectFiles(outputDir, manifest.ignoreOutputs).catch(() => [])
    if (files.length === 0) {
      return failResult(reportStats.firstReason || 'Converter produced no output files.')
    }

    const status: CloudConversionStatus =
      exitCode === 2 || reportStats.failed > 0 ? 'partial' : 'succeeded'
    const message =
      status === 'partial' && reportStats.firstReason
        ? sanitizeMessage(reportStats.firstReason, [
            this.convertersDir,
            input.sourceDir,
            input.existingTargetDir ?? '',
            input.workDir,
          ])
        : null

    return {
      outcome: {
        converterId: manifest.id,
        sourcePlatform: input.sourcePlatform,
        targetPlatform,
        status,
        convertedRecords: reportStats.converted || files.length,
        failedRecords: reportStats.failed,
        message,
      },
      outputDir,
      files,
    }
  }

  private async scanManifests(): Promise<readonly ConverterManifest[]> {
    if (!this.convertersDir) {
      return []
    }
    const dirents = await readdir(this.convertersDir, { withFileTypes: true }).catch(() => null)
    if (!dirents) {
      return []
    }
    const manifests: ConverterManifest[] = []
    for (const dirent of dirents) {
      if (
        !dirent.isDirectory() ||
        dirent.isSymbolicLink() ||
        dirent.name.startsWith('.') ||
        IGNORED_CONVERTER_DIRS.has(dirent.name) ||
        !isCloudConverterId(dirent.name)
      ) {
        continue
      }
      const fullDir = join(this.convertersDir, dirent.name)
      const manifest = await loadToolManifest(fullDir, dirent.name)
      if (manifest) {
        manifests.push(manifest)
      }
    }
    manifests.sort((left, right) => left.id.localeCompare(right.id))
    return manifests
  }

  private async readGitMetadata(): Promise<{
    readonly commit: string | null
    readonly updatedAt: number | null
  }> {
    if (!this.convertersDir) {
      return { commit: null, updatedAt: null }
    }
    const gitStats = await lstat(join(this.convertersDir, '.git')).catch(() => null)
    if (gitStats?.isDirectory()) {
      try {
        const [{ stdout: hashOut }, { stdout: timeOut }] = await Promise.all([
          execFileAsync('git', ['-C', this.convertersDir, 'rev-parse', '--short', 'HEAD'], {
            timeout: 10_000,
            env: buildChildEnv(),
          }),
          execFileAsync('git', ['-C', this.convertersDir, 'log', '-1', '--format=%ct'], {
            timeout: 10_000,
            env: buildChildEnv(),
          }),
        ])
        const commit = hashOut.trim() || null
        const unixSeconds = Number(timeOut.trim())
        const updatedAt =
          Number.isSafeInteger(unixSeconds) && unixSeconds > 0 ? unixSeconds * 1000 : null
        return { commit, updatedAt }
      } catch {
        return { commit: null, updatedAt: null }
      }
    }
    const dirStats = await lstat(this.convertersDir).catch(() => null)
    return {
      commit: null,
      updatedAt: dirStats ? Math.trunc(dirStats.mtimeMs) : null,
    }
  }
}
