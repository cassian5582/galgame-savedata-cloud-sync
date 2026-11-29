import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  SIDECAR_EXTERNAL_BIN,
  buildSidecarExecutable,
  resolveNumericVersion,
} from './build-sidecar-exe.mjs'

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const TAURI_ROOT = join(APP_ROOT, 'src-tauri')
const RELEASE_DIRECTORY = join(APP_ROOT, 'release')

const MACOS_TARGETS = {
  arm64: { rustTarget: 'aarch64-apple-darwin', dmgArch: 'aarch64' },
  x64: { rustTarget: 'x86_64-apple-darwin', dmgArch: 'x64' },
}

function resolveTargetArch() {
  const archIndex = process.argv.indexOf('--arch')
  const flagArch =
    archIndex >= 0
      ? process.argv[archIndex + 1]
      : process.argv.find((arg) => arg.startsWith('--arch='))?.slice('--arch='.length)
  const arch = flagArch || process.arch
  if (arch !== 'arm64' && arch !== 'x64') {
    throw new Error(`Unsupported macOS target architecture: ${arch} (expected arm64 or x64).`)
  }
  return arch
}

/**
 * 构建指定架构的 macOS `.app` 与未签名 `.dmg`，将 `.dmg` 输出到 `apps/desktop/release/`，同名文件被覆盖。
 * 支持 `--arch arm64` 与 `--arch x64`，默认使用当前宿主机架构。
 */
async function main() {
  if (process.platform !== 'darwin') {
    throw new Error('macOS packages can only be built on macOS.')
  }
  const arch = resolveTargetArch()
  const target = MACOS_TARGETS[arch]
  const version = resolveNumericVersion()
  const vitePackagePath = createRequire(import.meta.url).resolve('vite/package.json')
  const { bin: viteBin } = JSON.parse(await readFile(vitePackagePath, 'utf8'))
  const viteCli = join(
    dirname(vitePackagePath),
    typeof viteBin === 'string' ? viteBin : viteBin.vite,
  )
  execFileSync(process.execPath, [viteCli, 'build'], { cwd: APP_ROOT, stdio: 'inherit' })
  execFileSync(process.execPath, [viteCli, 'build', '-c', 'vite.sidecar.config.ts'], {
    cwd: APP_ROOT,
    stdio: 'inherit',
  })
  const sidecarBinary = await buildSidecarExecutable(version, arch)

  const workDirectory = await mkdtemp(join(tmpdir(), 'savedata-sync-package-'))
  try {
    // externalBin 只在打包时登记：登记后 tauri dev 和 cargo build 也会要求 sidecar 可执行文件已经存在。
    const overridePath = join(workDirectory, 'tauri.package.json')
    await writeFile(
      overridePath,
      JSON.stringify({
        version,
        build: { beforeBuildCommand: '' },
        bundle: {
          active: true,
          targets: ['app', 'dmg'],
          externalBin: [SIDECAR_EXTERNAL_BIN],
          category: 'Utility',
          macOS: { minimumSystemVersion: '11.0' },
        },
      }),
      { encoding: 'utf8', flag: 'wx' },
    )
    const tauriCli = createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js')
    execFileSync(
      process.execPath,
      [tauriCli, 'build', '--target', target.rustTarget, '--config', overridePath],
      {
        cwd: APP_ROOT,
        stdio: 'inherit',
      },
    )

    const { productName } = JSON.parse(await readFile(join(TAURI_ROOT, 'tauri.conf.json'), 'utf8'))
    const bundleDirectory = join(TAURI_ROOT, 'target', target.rustTarget, 'release', 'bundle')
    const appSidecar = join(
      bundleDirectory,
      'macos',
      `${productName}.app`,
      'Contents',
      'MacOS',
      basename(SIDECAR_EXTERNAL_BIN),
    )
    const [bundledBytes, builtBytes] = await Promise.all([
      readFile(appSidecar),
      readFile(sidecarBinary),
    ])
    if (!bundledBytes.equals(builtBytes)) {
      throw new Error('The sidecar inside the .app bundle differs from the built sidecar binary.')
    }

    await mkdir(RELEASE_DIRECTORY, { recursive: true })
    const sourceDmg = join(
      bundleDirectory,
      'dmg',
      `${productName}_${version}_${target.dmgArch}.dmg`,
    )
    const targetDmg = join(RELEASE_DIRECTORY, `SavedataSync-${version}-macos-${arch}.dmg`)
    await copyFile(sourceDmg, targetDmg)
    console.log(targetDmg)
  } finally {
    await rm(workDirectory, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
