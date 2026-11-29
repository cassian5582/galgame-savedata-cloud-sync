import type { CloudConversionOutcome } from '@savedata-sync/shared'
import type { useT } from '@savedata-sync/shared/ui'

/** 将服务端返回的跨平台存档转换结果格式化为可展示的本地化提示文本。 */
export function formatCloudConversionText(
  conversion: CloudConversionOutcome,
  t: ReturnType<typeof useT>,
): string {
  const platform =
    conversion.targetPlatform === 'switch' ? t('cloud.platformSwitch') : t('cloud.platformWindows')
  if (conversion.status === 'succeeded') {
    return t('cloud.conversionSucceeded', { platform })
  }
  if (conversion.status === 'partial') {
    return t('cloud.conversionPartial', {
      converted: conversion.convertedRecords,
      failed: conversion.failedRecords,
      platform,
    })
  }
  return t('cloud.conversionFailed', { message: conversion.message ?? t('cloud.syncFailed') })
}
