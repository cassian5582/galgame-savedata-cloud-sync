import { normalizeCloudBaseUrl } from './cloud-url.ts'

/** 内置官方云同步服务器配置 ID。 */
export const OFFICIAL_CLOUD_SERVER_ID = 'official-cloud-server'

/** 添加服务器界面展示的官方服务器名称。 */
export const OFFICIAL_CLOUD_SERVER_NAME = '官方服务器'

/** 内置官方云同步服务器 HTTPS 地址。 */
export const OFFICIAL_CLOUD_SERVER_URL = 'https://47.116.3.34:8443'

/**
 * 官方服务器自签 CA 公开证书（PEM 文本，不含私钥）。
 *
 * 为空字符串时客户端回落使用系统默认根证书；部署自签证书后填入公开的 CA 证书全文，
 * 仅对匹配 OFFICIAL_CLOUD_SERVER_URL 的连接固定信任该公钥证书。
 */
export const OFFICIAL_CLOUD_SERVER_CA_PEM = ''

/** 判断给定云服务器地址是否指向内置官方服务器。 */
export function isOfficialCloudServerUrl(baseUrl: string): boolean {
  try {
    return normalizeCloudBaseUrl(baseUrl) === OFFICIAL_CLOUD_SERVER_URL
  } catch {
    return false
  }
}
