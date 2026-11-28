import { OperationFailure } from '../result.ts'
import { CLOUD_LIMITS } from './cloud-contracts.ts'

interface ParsedCloudUrl {
  readonly protocol: 'http:' | 'https:'
  readonly hostname: string
  readonly port: string
  readonly pathname: string
}

function parseIpv4Octets(hostname: string): readonly [number, number, number, number] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname)
  if (!match) {
    return null
  }
  const octets = match.slice(1, 5).map(Number)
  if (octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return null
  }
  return [octets[0] ?? 0, octets[1] ?? 0, octets[2] ?? 0, octets[3] ?? 0]
}

function isValidHost(hostname: string): boolean {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    const inner = hostname.slice(1, -1)
    return inner.length > 0 && /^[a-f0-9:]+(?:\.\d{1,3}){0,3}$/i.test(inner) && inner.includes(':')
  }
  if (/^\d+(?:\.\d+)*$/.test(hostname)) {
    return parseIpv4Octets(hostname) !== null
  }
  return (
    hostname.length > 0 &&
    hostname.length <= 253 &&
    !hostname.startsWith('.') &&
    !hostname.endsWith('.') &&
    !hostname.includes('..') &&
    /^[a-z0-9.-]+$/i.test(hostname)
  )
}

function parseCloudUrl(raw: string): ParsedCloudUrl | null {
  const trimmed = raw.trim()
  if (
    trimmed.length === 0 ||
    trimmed.length > CLOUD_LIMITS.maxUrlLength ||
    /[\s?#\\]/.test(trimmed) ||
    [...trimmed].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)
  ) {
    return null
  }
  const schemeMatch = /^(https?):\/\//i.exec(trimmed)
  if (!schemeMatch) {
    return null
  }
  const protocol = schemeMatch[1]?.toLowerCase() === 'https' ? 'https:' : 'http:'
  const rest = trimmed.slice(schemeMatch[0].length)
  const slashIndex = rest.indexOf('/')
  const authority = slashIndex === -1 ? rest : rest.slice(0, slashIndex)
  const rawPathname = slashIndex === -1 ? '' : rest.slice(slashIndex)

  if (authority.length === 0 || authority.includes('@')) {
    return null
  }

  let hostname: string
  let portPart = ''
  if (authority.startsWith('[')) {
    const closeBracket = authority.indexOf(']')
    if (closeBracket === -1) {
      return null
    }
    hostname = authority.slice(0, closeBracket + 1).toLowerCase()
    const afterBracket = authority.slice(closeBracket + 1)
    if (afterBracket.length > 0) {
      if (!afterBracket.startsWith(':')) {
        return null
      }
      portPart = afterBracket.slice(1)
    }
  } else {
    const colonIndex = authority.indexOf(':')
    if (colonIndex === -1) {
      hostname = authority.toLowerCase()
    } else {
      if (authority.indexOf(':', colonIndex + 1) !== -1) {
        return null
      }
      hostname = authority.slice(0, colonIndex).toLowerCase()
      portPart = authority.slice(colonIndex + 1)
    }
  }

  if (!isValidHost(hostname)) {
    return null
  }

  let normalizedPort = ''
  if (portPart.length > 0) {
    if (!/^[1-9]\d{0,4}$/.test(portPart)) {
      return null
    }
    const portNumber = Number(portPart)
    if (portNumber < 1 || portNumber > 65535) {
      return null
    }
    const defaultPort = protocol === 'https:' ? 443 : 80
    if (portNumber !== defaultPort) {
      normalizedPort = `:${portNumber}`
    }
  }

  const pathname = rawPathname.replace(/\/+$/u, '')
  if (pathname.length > 0) {
    const segments = pathname.slice(1).split('/')
    if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
      return null
    }
  }

  return { protocol, hostname, port: normalizedPort, pathname }
}

function isPrivateIpv4(octets: readonly [number, number, number, number]): boolean {
  const [a, b] = octets
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254)
  )
}

function isLocalOrPrivateHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  const bare = lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower
  if (bare === 'localhost' || bare.endsWith('.localhost') || bare === '::1') {
    return true
  }
  if (bare.startsWith('fc') || bare.startsWith('fd') || bare.startsWith('fe80:')) {
    return true
  }
  if (bare.startsWith('::ffff:')) {
    const mapped = bare.slice('::ffff:'.length)
    const mappedOctets = parseIpv4Octets(mapped)
    if (mappedOctets) {
      return isPrivateIpv4(mappedOctets)
    }
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped)
    if (hexMatch) {
      const high = Number.parseInt(hexMatch[1] ?? '0', 16)
      const low = Number.parseInt(hexMatch[2] ?? '0', 16)
      return isPrivateIpv4([(high >> 8) & 0xff, high & 0xff, (low >> 8) & 0xff, low & 0xff])
    }
  }
  const octets = parseIpv4Octets(bare)
  return octets !== null && isPrivateIpv4(octets)
}

/**
 * 规范化云服务器基础地址：只接受 http 或 https，拒绝内嵌凭据、查询参数和哈希片段，并去掉路径末尾斜杠。
 *
 * @throws OperationFailure 地址不合法或长度超出 CLOUD_LIMITS.maxUrlLength 时抛出，code 为 invalid-request。
 */
export function normalizeCloudBaseUrl(value: string): string {
  const parsed = parseCloudUrl(value)
  if (!parsed) {
    throw new OperationFailure('invalid-request', 'Enter a valid http:// or https:// server URL.')
  }
  const normalized = `${parsed.protocol}//${parsed.hostname}${parsed.port}${parsed.pathname}`
  if (normalized.length > CLOUD_LIMITS.maxUrlLength) {
    throw new OperationFailure('invalid-request', 'The server URL exceeds the length limit.')
  }
  return normalized
}

/**
 * 判断云服务器地址是否为加密传输或本机、内网地址。
 *
 * @returns 非法 URL 返回 false。
 */
export function isLocalOrPrivateCloudUrl(normalizedUrl: string): boolean {
  const parsed = parseCloudUrl(normalizedUrl)
  if (!parsed) {
    return false
  }
  if (parsed.protocol === 'https:') {
    return true
  }
  return isLocalOrPrivateHost(parsed.hostname)
}

/** 判断云服务器地址是否通过明文 HTTP 暴露在非本机、非内网网络中。 */
export function isInsecureCloudUrl(normalizedUrl: string): boolean {
  return !isLocalOrPrivateCloudUrl(normalizedUrl)
}
