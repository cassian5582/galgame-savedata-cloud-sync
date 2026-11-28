import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  CLOUD_LIMITS,
  CLOUD_PROTOCOL_VERSION,
  createSyncPlan,
  isPortableFileName,
  isSyncPath,
  isUnsyncedFileName,
  normalizeGameNameKey,
} from '../src/index.ts'

const vectors = JSON.parse(
  readFileSync(new URL('./fixtures/cloud-interop-vectors.json', import.meta.url), 'utf8'),
)

let nextEntryId = 1

function toSnapshot(deviceId, rawEntries) {
  return {
    schemaVersion: 1,
    scanId: `scan-${deviceId}`,
    deviceId,
    rootId: `root-${deviceId}`,
    observedAt: 1700000020000,
    entries: rawEntries.map((item) => ({
      entryId: `e${nextEntryId++}`,
      path: item.path,
      kind: item.isDirectory ? 'directory' : 'file',
      sizeBytes: item.isDirectory ? null : item.sizeBytes,
      modifiedAt: item.modifiedAt,
      error: null,
    })),
    error: null,
  }
}

test('跨语言夹具：云同步协议版本与资源上限常量与 Switch 端保持一致', () => {
  const { constants } = vectors
  assert.equal(CLOUD_PROTOCOL_VERSION, constants.cloudProtocolVersion)
  assert.equal(CLOUD_LIMITS.maxFiles, constants.maxFiles)
  assert.equal(CLOUD_LIMITS.maxFileBytes, constants.maxFileBytes)
  assert.equal(CLOUD_LIMITS.maxTotalFileBytes, constants.maxTotalFileBytes)
  assert.equal(CLOUD_LIMITS.maxNameLength, constants.maxNameLength)
  assert.equal(CLOUD_LIMITS.maxTokenLength, constants.maxTokenLength)
})

test('跨语言夹具：游戏名归一化判重与安全路径规则与 Switch 端保持一致', () => {
  for (const item of vectors.gameNames) {
    assert.equal(normalizeGameNameKey(item.input), item.expectedKey, item.input)
  }

  for (const item of vectors.paths) {
    const allowed =
      isSyncPath(item.segments) &&
      item.segments.every((segment) => isPortableFileName(segment) && !isUnsyncedFileName(segment))
    assert.equal(allowed, item.isAllowed, JSON.stringify(item.segments))
  }
})

test('跨语言夹具：双向同步差异计划与 Switch 端核心规划器一致', () => {
  for (const scenario of vectors.syncPlans) {
    const isUpload = scenario.direction === 'upload'
    const source = toSnapshot(
      isUpload ? 'switch' : 'cloud',
      isUpload ? scenario.localEntries : scenario.remoteEntries,
    )
    const target = toSnapshot(
      isUpload ? 'cloud' : 'switch',
      isUpload ? scenario.remoteEntries : scenario.localEntries,
    )
    const plan = createSyncPlan({
      planId: `plan-${scenario.name}`,
      projectId: 'interop-game',
      operation: 'copy',
      direction: 'listener-to-dialer',
      shouldBackup: false,
      shouldDeleteExtras: scenario.shouldDeleteExtras,
      source,
      target,
    })

    assert.equal(plan.canExecute, true, scenario.name)
    const createdDirs = plan.entries
      .filter((entry) => entry.action === 'create-directory')
      .map((entry) => entry.path.join('/'))
      .sort()
    const transferFiles = plan.entries
      .filter((entry) => entry.action === 'create-file' || entry.action === 'replace-file')
      .map((entry) => entry.path.join('/'))
      .sort()
    const deleteFiles = plan.entries
      .filter((entry) => entry.action === 'delete-file')
      .map((entry) => entry.path.join('/'))
      .sort()

    assert.deepEqual(createdDirs, [...scenario.expected.createDirectories].sort(), scenario.name)
    assert.deepEqual(transferFiles, [...scenario.expected.transferFiles].sort(), scenario.name)
    assert.deepEqual(deleteFiles, [...scenario.expected.deleteFiles].sort(), scenario.name)
  }
})
