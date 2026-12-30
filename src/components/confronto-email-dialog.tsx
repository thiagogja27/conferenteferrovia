'use client'

import React, { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  ExternalLink,
  Info,
  Mail,
  Paperclip,
  Send,
  Server,
} from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  DEFAULT_CONFRONTO_EMAIL_CC,
  DEFAULT_CONFRONTO_EMAIL_TO,
  SMTP_PRESETS,
  getEmailConfig,
  saveEmailConfig,
  sendEmail,
  splitEmailList,
  subscribeToEmailConfig,
  type EmailAttachment,
  type EmailConfig,
} from '@/lib/email-service'

interface ConfrontoEmailDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  defaultSubject: string
  defaultText: string
  attachments: EmailAttachment[]
  onNotify?: (message: string, type?: 'success' | 'warning' | 'error') => void
}

const formatBytes = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function downloadAttachment(att: EmailAttachment) {
  const binary = atob(att.contentBase64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  const blob = new Blob([bytes], { type: att.contentType || 'application/octet-stream' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = att.filename
  link.style.display = 'none'
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  window.setTimeout(() => URL.revokeObjectURL(url), 10000)
}

function buildMailtoUrl(to: string[], cc: string[], subject: string, body: string) {
  const encodeAddresses = (list: string[]) =>
    list.map((addr) => encodeURIComponent(addr).replace(/%40/g, '@')).join(',')
  const query: string[] = []
  if (cc.length > 0) query.push(`cc=${encodeAddresses(cc)}`)
  if (subject) query.push(`subject=${encodeURIComponent(subject)}`)
  if (body) query.push(`body=${encodeURIComponent(body.replace(/\r?\n/g, '\r\n'))}`)
  const toPart = to.length > 0 ? encodeAddresses(to) : ''
  return `mailto:${toPart}${query.length > 0 ? `?${query.join('&')}` : ''}`
}

export function ConfrontoEmailDialog({
  open,
  onOpenChange,
  defaultSubject,
  defaultText,
  attachments,
  onNotify,
}: ConfrontoEmailDialogProps) {
  const [to, setTo] = useState(DEFAULT_CONFRONTO_EMAIL_TO)
  const [cc, setCc] = useState(DEFAULT_CONFRONTO_EMAIL_CC)
  const [subject, setSubject] = useState(defaultSubject)
  const [message, setMessage] = useState(defaultText)
  const [selectedAttachmentNames, setSelectedAttachmentNames] = useState<string[]>([])
  const [smtp, setSmtp] = useState<EmailConfig>(getEmailConfig())
  const [presetId, setPresetId] = useState('custom')
  const [showSmtp, setShowSmtp] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<{ success: boolean; message: string } | null>(null)

  useEffect(() => {
    const unsub = subscribeToEmailConfig((config) => {
      setSmtp((prev) => (prev.host || prev.user ? prev : config))
    })
    return () => unsub()
  }, [])

  useEffect(() => {
    if (!open) return
    const config = getEmailConfig()
    setTo(DEFAULT_CONFRONTO_EMAIL_TO)
    setCc(DEFAULT_CONFRONTO_EMAIL_CC)
    setSubject(defaultSubject)
    setMessage(defaultText)
    setSelectedAttachmentNames(attachments.map((a) => a.filename))
    setSmtp(config)
    setPresetId('custom')
    setShowSmtp(false)
    setShowPassword(false)
    setError(null)
    setResult(null)
    setSending(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defaultSubject, defaultText])

  const smtpConfigured = Boolean(smtp.host && smtp.port && smtp.user && smtp.pass)

  const activePresetHint = useMemo(
    () => SMTP_PRESETS.find((p) => p.id === presetId)?.hint || null,
    [presetId]
  )

  const applyPreset = (id: string) => {
    setPresetId(id)
    const preset = SMTP_PRESETS.find((p) => p.id === id)
    if (preset) {
      setSmtp((prev) => ({ ...prev, host: preset.host, port: preset.port, secure: preset.secure }))
    }
  }

  const toggleAttachment = (filename: string) => {
    setSelectedAttachmentNames((prev) =>
      prev.includes(filename) ? prev.filter((name) => name !== filename) : [...prev, filename]
    )
  }

  const handleOpenOutlook = () => {
    setError(null)
    const chosenAttachments = attachments.filter((a) => selectedAttachmentNames.includes(a.filename))

    try {
      chosenAttachments.forEach(downloadAttachment)
    } catch (err: any) {
      console.error('[v0] Falha ao baixar anexos do confronto:', err)
      setError(`Não foi possível baixar os arquivos do confronto: ${err?.message || 'erro desconhecido'}`)
      return
    }

    const mailtoUrl = buildMailtoUrl(
      splitEmailList(to),
      splitEmailList(cc),
      subject.trim(),
      message
    )
    const link = document.createElement('a')
    link.href = mailtoUrl
    link.style.display = 'none'
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)

    if (chosenAttachments.length > 0) {
      onNotify?.(
        `Outlook aberto com o e-mail preenchido. ${chosenAttachments.length} arquivo(s) baixado(s) — anexe-os ao e-mail antes de enviar.`,
        'success'
      )
    } else {
      onNotify?.('Outlook aberto com o e-mail preenchido (nenhum anexo selecionado).', 'warning')
    }
    onOpenChange(false)
  }

  const handleSubmit = async (event?: React.FormEvent) => {
    event?.preventDefault()
    setError(null)
    setResult(null)

    if (!subject.trim()) {
      setError('Informe o assunto do e-mail.')
      return
    }

    if (!smtpConfigured) {
      handleOpenOutlook()
      return
    }

    const toList = splitEmailList(to)
    const ccList = splitEmailList(cc)
    if (toList.length === 0) {
      setError('Informe ao menos um destinatário.')
      return
    }

    const chosenAttachments = attachments.filter((a) => selectedAttachmentNames.includes(a.filename))

    setSending(true)
    try {
      await saveEmailConfig(smtp)
      const response = await sendEmail(
        {
          to: toList.join(', '),
          cc: ccList.length > 0 ? ccList.join(', ') : undefined,
          subject: subject.trim(),
          text: message,
          attachments: chosenAttachments,
        },
        smtp
      )

      if (!response.success) {
        setError(response.message)
        setResult({ success: false, message: response.message })
        onNotify?.(`Falha ao enviar e-mail: ${response.message}`, 'error')
        return
      }

      const rejectedInfo =
        response.rejected && response.rejected.length > 0
          ? ` (recusados: ${response.rejected.join(', ')})`
          : ''
      setResult({ success: true, message: `${response.message}${rejectedInfo}` })
      onNotify?.(
        `E-mail enviado para ${toList.join(', ')} com ${chosenAttachments.length} anexo(s).${rejectedInfo}`,
        response.rejected && response.rejected.length > 0 ? 'warning' : 'success'
      )
      onOpenChange(false)
    } finally {
      setSending(false)
    }
  }

  if (!open) return null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        role="dialog"
        aria-modal="true"
        aria-labelledby="confronto-email-title"
        className="max-w-2xl max-h-[92vh] overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle id="confronto-email-title" className="flex items-center gap-2 pr-8">
            <Mail className="h-5 w-5 text-indigo-500" />
            Enviar Confronto por E-mail
          </DialogTitle>
          <DialogDescription>
            Escolha os destinatários e os anexos do confronto. Sem servidor SMTP configurado, o envio
            abre o Outlook com o e-mail preenchido e baixa os arquivos para você anexar.
          </DialogDescription>
        </DialogHeader>

        {!smtpConfigured && (
          <div className="mt-2 flex items-start gap-2 rounded-lg border border-indigo-200 dark:border-indigo-900 bg-indigo-50/70 dark:bg-indigo-950/30 px-3 py-2 text-xs text-indigo-800 dark:text-indigo-200">
            <Info className="h-4 w-4 shrink-0 mt-0.5" />
            <span>
              Sem servidor SMTP configurado: ao clicar em <strong>Enviar</strong>, seu Outlook (app de
              e-mail padrão) abre com assunto e mensagem preenchidos, e os arquivos do confronto são
              baixados para você anexar ao e-mail.
            </span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 mt-2">
          <div className="space-y-1.5">
            <Label htmlFor="confronto-email-to" className="text-xs font-semibold">
              Para{' '}
              {smtpConfigured ? (
                <span className="text-rose-500">*</span>
              ) : (
                <span className="font-normal text-zinc-500">(opcional — você pode completar no Outlook)</span>
              )}
            </Label>
            <Input
              id="confronto-email-to"
              type="text"
              inputMode="email"
              placeholder="destinatario@empresa.com.br, outro@empresa.com.br"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              autoComplete="off"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="confronto-email-cc" className="text-xs font-semibold">
              Cópia (Cc)
            </Label>
            <Input
              id="confronto-email-cc"
              type="text"
              inputMode="email"
              placeholder="opcional@empresa.com.br"
              value={cc}
              onChange={(e) => setCc(e.target.value)}
              autoComplete="off"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="confronto-email-subject" className="text-xs font-semibold">
              Assunto <span className="text-rose-500">*</span>
            </Label>
            <Input
              id="confronto-email-subject"
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              maxLength={200}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="confronto-email-message" className="text-xs font-semibold">
              Mensagem
            </Label>
            <textarea
              id="confronto-email-message"
              rows={5}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-foreground focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
            />
          </div>

          <div className="space-y-1.5">
            <span className="text-xs font-semibold flex items-center gap-1.5">
              <Paperclip className="h-3.5 w-3.5" /> Anexos do confronto
            </span>
            <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-200 dark:divide-zinc-800">
              {attachments.length === 0 ? (
                <p className="px-3 py-2 text-xs text-zinc-500">Nenhum arquivo do confronto disponível.</p>
              ) : (
                attachments.map((att) => {
                  const checked = selectedAttachmentNames.includes(att.filename)
                  const bits = Math.floor((att.contentBase64.length * 3) / 4)
                  return (
                    <label
                      key={att.filename}
                      className="flex items-center gap-2.5 px-3 py-2 text-xs cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-900"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleAttachment(att.filename)}
                        className="h-4 w-4 accent-indigo-600"
                      />
                      <span className="font-mono truncate flex-1" title={att.filename}>
                        {att.filename}
                      </span>
                      <span className="text-[11px] text-zinc-500 shrink-0">{formatBytes(bits)}</span>
                    </label>
                  )
                })
              )}
            </div>
          </div>

          <div className="rounded-lg border border-zinc-200 dark:border-zinc-800">
            <button
              type="button"
              onClick={() => setShowSmtp((prev) => !prev)}
              className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-left cursor-pointer"
              aria-expanded={showSmtp}
            >
              <span className="flex items-center gap-2 text-xs font-semibold">
                <Server className="h-3.5 w-3.5 text-indigo-500" />
                Servidor de envio (SMTP)
              </span>
              <span className="flex items-center gap-2 text-[11px] text-zinc-500">
                {smtpConfigured ? (
                  <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                    {smtp.user}
                  </span>
                ) : (
                  <span className="text-amber-600 dark:text-amber-400 font-medium">Não configurado</span>
                )}
                <ChevronDown
                  className={`h-4 w-4 transition-transform ${showSmtp ? 'rotate-180' : ''}`}
                />
              </span>
            </button>

            {showSmtp && (
              <div className="px-3 pb-3 pt-1 space-y-3 border-t border-zinc-200 dark:border-zinc-800">
                <div className="space-y-1.5">
                  <Label htmlFor="smtp-preset" className="text-xs font-semibold">
                    Provedor de e-mail
                  </Label>
                  <select
                    id="smtp-preset"
                    value={presetId}
                    onChange={(e) => applyPreset(e.target.value)}
                    className="w-full h-9 px-3 text-sm rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-foreground focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="custom">Personalizado</option>
                    {SMTP_PRESETS.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.label}
                      </option>
                    ))}
                  </select>
                  {activePresetHint && (
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">{activePresetHint}</p>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2 space-y-1.5">
                    <Label htmlFor="smtp-host" className="text-xs font-semibold">
                      Servidor SMTP
                    </Label>
                    <Input
                      id="smtp-host"
                      type="text"
                      placeholder="smtp.gmail.com"
                      value={smtp.host}
                      onChange={(e) => setSmtp({ ...smtp, host: e.target.value })}
                      autoComplete="off"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="smtp-port" className="text-xs font-semibold">
                      Porta
                    </Label>
                    <Input
                      id="smtp-port"
                      type="number"
                      min={1}
                      max={65535}
                      value={smtp.port}
                      onChange={(e) => setSmtp({ ...smtp, port: Number(e.target.value) || 0 })}
                    />
                  </div>
                </div>

                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={smtp.secure}
                    onChange={(e) => setSmtp({ ...smtp, secure: e.target.checked })}
                    className="h-4 w-4 accent-indigo-600"
                  />
                  Conexão segura SSL/TLS (porta 465). Desmarque para STARTTLS (porta 587).
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="smtp-user" className="text-xs font-semibold">
                      E-mail remetente <span className="text-rose-500">*</span>
                    </Label>
                    <Input
                      id="smtp-user"
                      type="email"
                      placeholder="seu.email@empresa.com.br"
                      value={smtp.user}
                      onChange={(e) => setSmtp({ ...smtp, user: e.target.value })}
                      autoComplete="off"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="smtp-pass" className="text-xs font-semibold">
                      Senha / Senha de app <span className="text-rose-500">*</span>
                    </Label>
                    <div className="relative">
                      <Input
                        id="smtp-pass"
                        type={showPassword ? 'text' : 'password'}
                        placeholder="••••••••"
                        value={smtp.pass}
                        onChange={(e) => setSmtp({ ...smtp, pass: e.target.value })}
                        autoComplete="new-password"
                        className="pr-9"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-foreground cursor-pointer"
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="smtp-from-name" className="text-xs font-semibold">
                    Nome exibido do remetente
                  </Label>
                  <Input
                    id="smtp-from-name"
                    type="text"
                    placeholder="Conferente Ferrovia"
                    value={smtp.fromName}
                    onChange={(e) => setSmtp({ ...smtp, fromName: e.target.value })}
                    autoComplete="off"
                  />
                </div>

                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  A configuração fica salva neste navegador e sincronizada com a equipe. A senha é usada
                  apenas no envio pelo servidor da aplicação.
                </p>
              </div>
            )}
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
            >
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {result && !result.success && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{result.message}</span>
            </div>
          )}

          {result?.success && (
            <div className="flex items-start gap-2 rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{result.message}</span>
            </div>
          )}

          <DialogFooter className="pt-2 gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenChange(false)}
              disabled={sending}
              className="cursor-pointer"
            >
              Cancelar
            </Button>
            {smtpConfigured && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleOpenOutlook}
                disabled={sending}
                title="Abrir seu Outlook com o e-mail preenchido e baixar os arquivos para anexar"
                className="cursor-pointer gap-1.5 border-indigo-300 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Abrir no Outlook
              </Button>
            )}
            <Button
              type="submit"
              size="sm"
              disabled={sending || attachments.length === 0}
              title={
                smtpConfigured
                  ? 'Enviar o e-mail pelo servidor SMTP configurado'
                  : 'Abrir o Outlook com o e-mail preenchido e baixar os arquivos para anexar'
              }
              className="bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer gap-1.5"
            >
              {sending ? (
                <>
                  <span className="h-3.5 w-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  Enviando...
                </>
              ) : smtpConfigured ? (
                <>
                  <Send className="h-3.5 w-3.5" />
                  Enviar com anexo
                </>
              ) : (
                <>
                  <Send className="h-3.5 w-3.5" />
                  Enviar
                </>
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
