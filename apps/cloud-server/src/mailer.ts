import { connect as tlsConnect } from 'node:tls'
import type { TLSSocket } from 'node:tls'
import type { CloudVerificationPurpose } from '@savedata-sync/shared'
import { CloudServerError } from './errors.ts'

const SMTP_TIMEOUT_MS = 15_000

/** SMTPS（465 端口）发信服务器配置。 */
export interface CloudSmtpConfig {
  readonly host: string
  readonly port: number
  readonly user: string
  readonly pass: string
  readonly from: string
}

/** 验证码邮件发送接口（正式运行用 SMTPS，单测可注入内存桩）。 */
export interface EmailSender {
  /** 向指定邮箱发送数字验证码邮件。 */
  sendVerificationCode(
    email: string,
    code: string,
    purpose: CloudVerificationPurpose,
  ): Promise<void>
}

interface SmtpResponse {
  readonly code: number
  readonly message: string
}

class SmtpLineReader {
  private readonly socket: TLSSocket
  private buffer = ''
  private closedError: Error | null = null
  private waiter: ((response: SmtpResponse) => void) | null = null
  private rejecter: ((error: Error) => void) | null = null
  private lines: string[] = []

  constructor(socket: TLSSocket) {
    this.socket = socket
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => this.onData(chunk))
    socket.on('error', (error: Error) => this.failAll(error))
    socket.on('timeout', () => this.failAll(new Error('SMTP socket timed out.')))
    socket.on('close', () => this.failAll(new Error('SMTP connection closed unexpectedly.')))
  }

  readResponse(): Promise<SmtpResponse> {
    if (this.closedError) {
      return Promise.reject(this.closedError)
    }
    const ready = this.consumeCompleteResponse()
    if (ready) {
      return Promise.resolve(ready)
    }
    return new Promise<SmtpResponse>((resolve, reject) => {
      this.waiter = resolve
      this.rejecter = reject
    })
  }

  async command(line: string, expectedCodes: readonly number[]): Promise<SmtpResponse> {
    this.socket.write(`${line}\r\n`, 'utf8')
    const response = await this.readResponse()
    if (!expectedCodes.includes(response.code)) {
      throw new Error(`SMTP command failed with code ${response.code}: ${response.message}`)
    }
    return response
  }

  private onData(chunk: string): void {
    this.buffer += chunk
    let lineEnd = this.buffer.indexOf('\n')
    while (lineEnd !== -1) {
      const line = this.buffer.slice(0, lineEnd).replace(/\r$/, '')
      this.buffer = this.buffer.slice(lineEnd + 1)
      if (line.length > 0) {
        this.lines.push(line)
        const ready = this.consumeCompleteResponse()
        if (ready && this.waiter) {
          const resolve = this.waiter
          this.waiter = null
          this.rejecter = null
          resolve(ready)
        }
      }
      lineEnd = this.buffer.indexOf('\n')
    }
  }

  private consumeCompleteResponse(): SmtpResponse | null {
    if (this.lines.length === 0) {
      return null
    }
    const last = this.lines[this.lines.length - 1]
    if (!last || !/^\d{3} /.test(last)) {
      return null
    }
    const code = Number(last.slice(0, 3))
    const message = this.lines.join('\n')
    this.lines = []
    return { code, message }
  }

  private failAll(error: Error): void {
    if (this.closedError) {
      return
    }
    this.closedError = error
    if (this.rejecter) {
      const reject = this.rejecter
      this.waiter = null
      this.rejecter = null
      reject(error)
    }
  }
}

function sanitizeHeaderField(text: string): string {
  return text.replace(/[\r\n]/g, '')
}

function encodeMimeSubject(subject: string): string {
  return `=?UTF-8?B?${Buffer.from(subject, 'utf8').toString('base64')}?=`
}

/** 基于 Node 原生 TLS（465 端口 SMTPS）发送验证码邮件。 */
export class SmtpsMailer implements EmailSender {
  private readonly config: CloudSmtpConfig

  constructor(config: CloudSmtpConfig) {
    this.config = config
  }

  /** 向目标邮箱发送 6 位数字验证码邮件；连接或认证失败抛出 `CloudServerError`。 */
  async sendVerificationCode(
    email: string,
    code: string,
    purpose: CloudVerificationPurpose,
  ): Promise<void> {
    const socket = await new Promise<TLSSocket>((resolve, reject) => {
      const conn = tlsConnect({
        host: this.config.host,
        port: this.config.port,
        servername: this.config.host,
      })
      conn.setTimeout(SMTP_TIMEOUT_MS)
      const onError = (error: Error): void => {
        conn.destroy()
        reject(error)
      }
      conn.once('error', onError)
      conn.once('timeout', () => onError(new Error('SMTP TLS handshake timed out.')))
      conn.once('secureConnect', () => {
        conn.off('error', onError)
        resolve(conn)
      })
    }).catch((error: unknown) => {
      throw new CloudServerError('network-failure', 'Failed to connect to email server.', error)
    })

    const reader = new SmtpLineReader(socket)
    try {
      const greeting = await reader.readResponse()
      if (greeting.code !== 220) {
        throw new Error(`Unexpected SMTP greeting ${greeting.code}`)
      }
      await reader.command('EHLO galgame-savedata-cloud', [250])
      await reader.command('AUTH LOGIN', [334])
      await reader.command(Buffer.from(this.config.user, 'utf8').toString('base64'), [334])
      await reader.command(Buffer.from(this.config.pass, 'utf8').toString('base64'), [235])
      await reader.command(`MAIL FROM:<${sanitizeHeaderField(this.config.from)}>`, [250])
      await reader.command(`RCPT TO:<${sanitizeHeaderField(email)}>`, [250, 251])
      await reader.command('DATA', [354])

      const isRegister = purpose === 'register'
      const subject = isRegister
        ? 'Galgame Cloud Sync 注册验证码'
        : 'Galgame Cloud Sync 重置密码验证码'
      const body = [
        `From: <${sanitizeHeaderField(this.config.from)}>`,
        `To: <${sanitizeHeaderField(email)}>`,
        `Subject: ${encodeMimeSubject(subject)}`,
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=UTF-8',
        '',
        isRegister
          ? `您正在注册 Galgame Cloud Sync 账号，验证码为：${code}（10 分钟内有效）。`
          : `您正在重置 Galgame Cloud Sync 账号密码，验证码为：${code}（10 分钟内有效）。`,
        '',
        '如果不是本人操作，请忽略此邮件。',
      ].join('\r\n')
      await reader.command(`${body}\r\n.`, [250])
      await reader.command('QUIT', [221, 250])
    } catch (error: unknown) {
      throw new CloudServerError('network-failure', 'Failed to deliver verification email.', error)
    } finally {
      socket.destroy()
    }
  }
}
