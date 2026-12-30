import { ref, set, onValue } from 'firebase/database'
import { getDatabaseInstance } from './firebase-realtime'

export interface EmailConfig {
  host: string
  port: number
  secure: boolean
  user: string
  pass: string
  fromName: string
  fromEmail: string
}

export interface EmailAttachment {
  filename: string
  contentBase64: string
  contentType?: string
}

export interface SendEmailRequest {
  to: string
  cc?: string
  subject: string
  text: string
  attachments?: EmailAttachment[]
}

export interface SmtpPreset {
  id: string
  label: string
  host: string
  port: number
  secure: boolean
  hint: string
}

export const SMTP_PRESETS: SmtpPreset[] = [
  {
    id: 'gmail',
    label: 'Gmail / Google Workspace',
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    hint: 'Use uma "Senha de app" do Google (requer verificação em duas etapas ativada).',
  },
  {
    id: 'office365',
    label: 'Outlook / Office 365',
    host: 'smtp.office365.com',
    port: 587,
    secure: false,
    hint: 'Porta 587 com STARTTLS. Em contas corporativas, a senha pode ser de app.',
  },
  {
    id: 'outlook',
    label: 'Hotmail / Outlook.com',
    host: 'smtp-mail.outlook.com',
    port: 587,
    secure: false,
    hint: 'Porta 587 com STARTTLS.',
  },
  {
    id: 'yahoo',
    label: 'Yahoo Mail',
    host: 'smtp.mail.yahoo.com',
    port: 465,
    secure: true,
    hint: 'Use a senha de app gerada nas configurações de segurança do Yahoo.',
  },
]

export const DEFAULT_EMAIL_CONFIG: EmailConfig = {
  host: 'smtp.gmail.com',
  port: 465,
  secure: true,
  user: '',
  pass: '',
  fromName: '',
  fromEmail: '',
}

export const DEFAULT_CONFRONTO_EMAIL_TO = [
  'te-gporto-recepcao-balanca-cargillonly@tegporto.com.br',
  'te-gporto-estoque-ALL@tegporto.com.br',
  'gerson.fernandes@tegporto.com.br',
  'leandro.junior@tegporto.com.br',
].join(', ')

export const DEFAULT_CONFRONTO_EMAIL_CC = [
  'wesley.oliveira@tegporto.com.br',
  'clodoaldo.santos@tegporto.com.br',
].join(', ')

const STORAGE_KEY = 'vlic_email_smtp_config'
const RTDB_PATH = 'vlic_telemetry/email_config'

let memoryConfig: EmailConfig | null = null
const listeners: Array<(config: EmailConfig) => void> = []

export function getEmailConfig(): EmailConfig {
  if (memoryConfig) return memoryConfig

  if (typeof window !== 'undefined') {
    try {
      const stored = localStorage.getItem(STORAGE_KEY)
      if (stored) {
        const parsed = JSON.parse(stored)
        memoryConfig = { ...DEFAULT_EMAIL_CONFIG, ...parsed }
        return memoryConfig!
      }
    } catch (e) {
      console.warn('Erro ao carregar configuração de e-mail local:', e)
    }
  }

  memoryConfig = { ...DEFAULT_EMAIL_CONFIG }
  return memoryConfig
}

export async function saveEmailConfig(config: EmailConfig): Promise<void> {
  const normalized: EmailConfig = {
    ...config,
    host: (config.host || '').trim(),
    port: Number(config.port) || 465,
    secure: Boolean(config.secure),
    user: (config.user || '').trim(),
    fromEmail: (config.fromEmail || '').trim(),
    fromName: (config.fromName || '').trim(),
  }

  memoryConfig = normalized

  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized))
    } catch (e) {
      console.warn('Erro ao salvar configuração de e-mail no localStorage:', e)
    }
  }

  listeners.forEach((fn) => fn(normalized))

  try {
    const db = getDatabaseInstance()
    if (db) {
      await set(ref(db, RTDB_PATH), normalized)
    }
  } catch (err) {
    console.warn('Aviso: Não foi possível salvar configuração de e-mail no Firebase Realtime:', err)
  }
}

export function subscribeToEmailConfig(callback: (config: EmailConfig) => void): () => void {
  listeners.push(callback)
  callback(getEmailConfig())

  let unsubRtdb: (() => void) | null = null
  try {
    const db = getDatabaseInstance()
    if (db) {
      unsubRtdb = onValue(ref(db, RTDB_PATH), (snapshot) => {
        if (snapshot.exists()) {
          const remote = snapshot.val()
          if (remote && typeof remote === 'object') {
            const merged = { ...DEFAULT_EMAIL_CONFIG, ...remote }
            memoryConfig = merged
            if (typeof window !== 'undefined') {
              try {
                localStorage.setItem(STORAGE_KEY, JSON.stringify(merged))
              } catch {
                // ignora falha de storage
              }
            }
            callback(merged)
          }
        }
      })
    }
  } catch (e) {
    console.warn('Erro ao assinar configuração de e-mail no RTDB:', e)
  }

  return () => {
    const idx = listeners.indexOf(callback)
    if (idx !== -1) listeners.splice(idx, 1)
    if (unsubRtdb) unsubRtdb()
  }
}

export async function sendEmail(
  request: SendEmailRequest,
  config?: EmailConfig
): Promise<{ success: boolean; message: string; accepted?: string[]; rejected?: string[] }> {
  const smtp = config || getEmailConfig()

  try {
    const response = await fetch('/api/send-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ smtp, email: request }),
    })

    const data = await response.json().catch(() => ({} as any))

    if (!response.ok || data?.success === false) {
      return {
        success: false,
        message: data?.error || `Falha ao enviar o e-mail (HTTP ${response.status}).`,
      }
    }

    return {
      success: true,
      message: data?.message || 'E-mail enviado com sucesso.',
      accepted: data?.accepted,
      rejected: data?.rejected,
    }
  } catch (err: any) {
    return {
      success: false,
      message: err?.message || 'Erro de rede ao enviar o e-mail.',
    }
  }
}

export function splitEmailList(value: string): string[] {
  return String(value || '')
    .split(/[,;\s]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}
