import { OperationFailure, nonRetryableError } from '@savedata-sync/shared'
import type { OperationError, OperationErrorCode } from '@savedata-sync/shared'

/** 云服务端统一业务错误，operationError 为已脱敏的对外错误结构。 */
export class CloudServerError extends Error {
  readonly operationError: OperationError

  constructor(code: OperationErrorCode, message: string, cause?: unknown) {
    super(message, { cause })
    this.name = 'CloudServerError'
    this.operationError = nonRetryableError(code, message)
  }
}

/** 把任意异常映射为不包含路径或凭据的 CloudServerError。 */
export function toCloudServerError(error: unknown): CloudServerError {
  if (error instanceof CloudServerError) {
    return error
  }
  if (error instanceof OperationFailure) {
    return new CloudServerError(error.code, error.message, error)
  }
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return new CloudServerError('not-found', 'The requested cloud resource was not found.', error)
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return new CloudServerError('permission-denied', 'Cloud storage permission denied.', error)
  }
  if (code === 'ENOSPC' || code === 'EDQUOT') {
    return new CloudServerError('insufficient-space', 'Cloud server storage is full.', error)
  }
  return new CloudServerError('internal-error', 'Internal cloud server error.', error)
}
