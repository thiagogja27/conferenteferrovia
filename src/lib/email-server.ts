import nodemailer from 'nodemailer'

export interface SmtpInput {
  host?: string
  port?: number | string
  secure?: boolean
  user?: string
  pass?: string
  fromName?: string
  fromEmail?: string
}

export interface EmailAttachmentInput {
  filename?: string
  contentBase64?: string
  contentType?: string
}

export interface SendEmailInput {
  to?: string | string[]
  cc?: string | string[]
  subject?: string
  text?: string
  html?: string
  attachments?: EmailAttachmentInput[]
}

const EMAIL_REGEX = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/
const ALLOWED_ATTACHMENT_EXTENSIONS = ['.xlsx', '.xls', '.pdf', '.csv']
const MAX_ATTACHMENTS = 5
const MAX_TOTAL_ATTACHMENT_BYTES = 15 * 1024 * 1024
const MAX_SUBJECT_LENGTH = 200
const MAX_BODY_LENGTH = 50_000
const MAX_RECIPIENTS = 20

function parseRecipients(value: string | string[] | undefined): string[] {
  if (!value) return []
  const list = Array.isArray(value) ? value : String(value).split(/[,;\s]+/)
  return list.map((item) => item.trim()).filter(Boolean)
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

function sanitizeFileName(name: string): string {
  return name.replace(/[\\/]/g, '_').replace(/[^\w.\-() ]/g, '_').slice(0, 120)
}

export function validateSendEmailInput(smtp: SmtpInput | undefined, payload: SendEmailInput | undefined): string | null {
  if (!smtp || typeof smtp !== 'object') return 'Configuração SMTP ausente.'
  if (!smtp.host || !String(smtp.host).trim()) return 'Informe o servidor SMTP (host).'
  const port = Number(smtp.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return 'Porta SMTP inválida.'
  const user = String(smtp.user || '').trim()
  if (!user || !EMAIL_REGEX.test(user)) return 'Informe um e-mail de remetente válido.'
  if (!smtp.pass || !String(smtp.pass)) return 'Informe a senha (ou senha de app) do e-mail remetente.'

  if (!payload || typeof payload !== 'object') return 'Dados do e-mail ausentes.'

  const to = parseRecipients(payload.to)
  const cc = parseRecipients(payload.cc)
  if (to.length === 0) return 'Informe ao menos um destinatário.'
  if (to.length + cc.length > MAX_RECIPIENTS) return `Limite de ${MAX_RECIPIENTS} destinatários por envio.`
  const invalid = [...to, ...cc].find((addr) => !EMAIL_REGEX.test(addr))
  if (invalid) return `E-mail inválido: ${invalid}`

  const subject = sanitizeHeaderValue(String(payload.subject || ''))
  if (!subject) return 'Informe o assunto do e-mail.'
  if (subject.length > MAX_SUBJECT_LENGTH) return `Assunto muito longo (máx. ${MAX_SUBJECT_LENGTH} caracteres).`

  const text = String(payload.text || '')
  if (text.length > MAX_BODY_LENGTH) return 'Mensagem muito longa.'

  const attachments = Array.isArray(payload.attachments) ? payload.attachments : []
  if (attachments.length > MAX_ATTACHMENTS) return `Limite de ${MAX_ATTACHMENTS} anexos por envio.`

  let totalBytes = 0
  for (const att of attachments) {
    const name = String(att?.filename || '').toLowerCase()
    if (!ALLOWED_ATTACHMENT_EXTENSIONS.some((ext) => name.endsWith(ext))) {
      return `Tipo de anexo não permitido: ${att?.filename || 'arquivo'}. Permitidos: ${ALLOWED_ATTACHMENT_EXTENSIONS.join(', ')}.`
    }
    if (!att?.contentBase64 || typeof att.contentBase64 !== 'string') return `Anexo vazio ou inválido: ${att?.filename || ''}.`
    const bytes = Math.floor((att.contentBase64.length * 3) / 4)
    totalBytes += bytes
  }
  if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
    return 'Os anexos excedem o limite total de 15 MB.'
  }

  return null
}

function mapSmtpError(err: any): string {
  const code = err?.code || ''
  const message = String(err?.message || '')
  if (code === 'EAUTH' || /invalid login|authentication/i.test(message)) {
    return 'Falha de autenticação no servidor de e-mail. Verifique o e-mail remetente e a senha (para Gmail/Outlook, use uma senha de app).'
  }
  if (code === 'ECONNECTION' || code === 'ESOCKET' || code === 'ETIMEDOUT' || code === 'EDNS') {
    return `Não foi possível conectar ao servidor SMTP (${code || 'erro de rede'}). Confira host, porta e se a porta/SSL estão corretas.`
  }
  if (code === 'EENVELOPE') {
    return 'Destinatário recusado pelo servidor de e-mail. Verifique os endereços informados.'
  }
  return message || 'Erro ao enviar o e-mail.'
}

export async function sendEmailViaSmtp(
  smtp: SmtpInput,
  payload: SendEmailInput
): Promise<{ messageId: string; accepted: string[]; rejected: string[] }> {
  const host = String(smtp.host).trim()
  const port = Number(smtp.port)
  const secure = Boolean(smtp.secure)
  const user = String(smtp.user || '').trim()
  const pass = String(smtp.pass || '')
  const fromEmail = smtp.fromEmail && EMAIL_REGEX.test(String(smtp.fromEmail).trim()) ? String(smtp.fromEmail).trim() : user
  const fromName = sanitizeHeaderValue(String(smtp.fromName || ''))

  const to = parseRecipients(payload.to)
  const cc = parseRecipients(payload.cc)
  const subject = sanitizeHeaderValue(String(payload.subject || ''))
  const text = String(payload.text || '')
  const attachments = (payload.attachments || []).map((att) => ({
    filename: sanitizeFileName(String(att.filename || 'anexo')),
    content: Buffer.from(String(att.contentBase64 || ''), 'base64'),
    contentType: att.contentType || undefined,
  }))

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    // Porta 587/25 em servidores que exigem TLS obrigatório
    requireTLS: !secure && port === 587,
    auth: { user, pass },
    connectionTimeout: 20_000,
    greetingTimeout: 20_000,
    socketTimeout: 60_000,
  })

  try {
    const info = await transporter.sendMail({
      from: fromName ? `"${fromName.replace(/"/g, '')}" <${fromEmail}>` : fromEmail,
      to,
      cc: cc.length > 0 ? cc : undefined,
      subject,
      text,
      attachments,
    })
    return {
      messageId: String(info?.messageId || ''),
      accepted: (info?.accepted || []).map((a: any) => String(a)),
      rejected: (info?.rejected || []).map((a: any) => String(a)),
    }
  } catch (err: any) {
    err.userFacingMessage = mapSmtpError(err)
    throw err
  } finally {
    transporter.close()
  }
}
