/**
 * Resolução do destinatário da nota — a mesma usada pelo Dashboard principal
 * (agrupamento "Notas por Destinatário", por nome + CNPJ).
 *
 * O Dashboard principal resolve o destinatário pelos cadastros (nome canônico e CNPJ)
 * e agrupa por esse par. A detecção de desmembres precisa dos mesmos valores para
 * reconhecer como destinatários distintos exatamente o que o Dashboard principal mostra
 * separado (ex.: mesmo CNPJ com nomes diferentes, ou CNPJ/emitente usados como fallback).
 */
import { parseNFE, type NFEData } from '@/lib/nfe-parser'
import type { ParsedNFeData } from '@/lib/pdf-text-parser'
import { resolveDestinatarioCadastro } from '@/lib/cadastros-logisticos-service'
import {
  formatCNPJ,
  isCarrierCnpj,
  isDestinatarioSemCadastroLabel,
  sanitizeDestinatarioNome,
} from '@/lib/destinatario-utils'
import { normalizeRecipientName } from '@/lib/desmembre-utils'

export interface NoteRecipientSource {
  fileName?: string
  xmlContent?: string
  xmlGerado?: string
  rawSnippet?: string
  nfeData?: NFEData | null
  parsedData?: ParsedNFeData | null
}

export interface ResolvedNoteRecipient {
  emitNome: string
  emitCNPJ: string
  /** Nome exibido do destinatário (mesma resolução do Dashboard principal). */
  destNome: string
  /** CNPJ/CPF formatado do destinatário (mesma resolução do Dashboard principal). */
  destCNPJ: string
  /** CNPJ/CPF do destinatário somente com dígitos. */
  destCNPJDigits: string
  /** Nome normalizado para comparação (vazio quando é rótulo de pendência). */
  destNomeNormalizado: string
  destIdentificado: boolean
}

const RECIPIENT_STATUS_LABELS = new Set([
  'NAO INFORMADO',
  'NAO INFORMADA',
  'DESTINATARIO NAO IDENTIFICADO',
  'CNPJ NAO CADASTRADO',
  'NAO ENCONTRADO NA NOTA',
  'SEM CNPJ',
  'SEM CPF',
])

export function normalizeRecipientKeyName(raw?: string | null): string {
  const normalized = normalizeRecipientName(raw)
  return normalized && !RECIPIENT_STATUS_LABELS.has(normalized) ? normalized : ''
}

function isPendingDestName(name: string): boolean {
  return (
    !name ||
    name === 'Não informado' ||
    name === 'DESTINATÁRIO NÃO IDENTIFICADO' ||
    isDestinatarioSemCadastroLabel(name) ||
    name.startsWith('DESTINATÁRIO (')
  )
}

export function resolveNoteRecipient(
  source: NoteRecipientSource,
  nfeOverride?: NFEData | null
): ResolvedNoteRecipient {
  let nfe = nfeOverride !== undefined ? nfeOverride : source.nfeData || null
  const parsed = source.parsedData
  const rawXml = source.xmlContent || source.xmlGerado || ''
  const rawSnippet = [source.rawSnippet, parsed?.rawSnippet]
    .filter((snippet): snippet is string => typeof snippet === 'string' && Boolean(snippet.trim()))
    .join(' ')

  if (!nfe && rawXml) {
    try {
      nfe = parseNFE(rawXml)
    } catch {
      nfe = null
    }
  }

  let emitNome = 'Não informado'
  if (nfe?.emitente?.nome && nfe.emitente.nome !== 'EMITENTE NÃO IDENTIFICADO') {
    emitNome = nfe.emitente.nome
  } else if (parsed?.emitNome) {
    emitNome = parsed.emitNome
  }
  const emitCNPJ = nfe?.emitente?.cnpj || parsed?.emitCNPJ || ''

  const rawDestNome =
    nfe?.destinatario?.nome && nfe.destinatario.nome !== 'DESTINATÁRIO NÃO IDENTIFICADO'
      ? nfe.destinatario.nome
      : parsed?.destNome && parsed.destNome !== 'DESTINATÁRIO NÃO IDENTIFICADO'
      ? parsed.destNome
      : ''

  const rawDestCnpj = nfe?.destinatario?.cpfCnpj || parsed?.destCNPJ || ''
  const infCpl = nfe?.informacoesComplementares || parsed?.infCpl || rawXml || rawSnippet

  let destNome = sanitizeDestinatarioNome(
    rawDestNome,
    rawDestCnpj,
    `${infCpl} ${rawXml} ${source.rawSnippet || ''}`,
    emitNome,
    emitCNPJ
  )

  // Se o destinatário não foi informado separadamente ou é a própria usina/remetente
  // (ex.: transferência/filial), o Dashboard principal exibe o emitente.
  if (
    (!destNome || destNome === 'Não informado' || destNome === 'DESTINATÁRIO NÃO IDENTIFICADO') &&
    emitNome &&
    emitNome !== 'Não informado'
  ) {
    destNome = emitNome.toUpperCase()
  }

  let destCNPJ = rawDestCnpj ? formatCNPJ(rawDestCnpj) : ''
  if (isCarrierCnpj(rawDestCnpj)) {
    destCNPJ = emitCNPJ ? formatCNPJ(emitCNPJ) : ''
  }
  if (!destCNPJ && emitCNPJ && (destNome === emitNome.toUpperCase() || destNome === emitNome)) {
    destCNPJ = formatCNPJ(emitCNPJ)
  }

  // Limpeza contra cabeçalhos de tabela do DANFE / volumes
  if (
    /QUANTIDADE.*(?:ESP[EÉ]CIE|PESO|MARCA|N[UÚ]MERO)|PESO\s+BRUTO\s+PESO\s+L[ÍI]QUIDO|PESO\s+BRUTO\s+PESO\s+LIQUIDO/i.test(
      destNome
    ) ||
    /^(?:QUANTIDADE|ESP[EÉ]CIE|MARCA|N[UÚ]MERO|PESO\s+BRUTO|PESO\s+L[ÍI]QUIDO|PESO\s+LIQUIDO|VOLUMES\s+TRANSPORTADOS|FRETE\s+POR\s+CONTA|DADOS\s+DO\s+TRANSPORTADOR)\b/i.test(
      destNome
    )
  ) {
    destNome = emitNome && emitNome !== 'Não informado' ? emitNome.toUpperCase() : 'Não informado'
  }
  if (isCarrierCnpj(destCNPJ)) {
    destCNPJ = emitCNPJ ? formatCNPJ(emitCNPJ) : ''
  }

  // Destinatário pendente/sem nome: completa pelo cadastro usando o CNPJ
  if (isPendingDestName(destNome) && destCNPJ) {
    const cad = resolveDestinatarioCadastro(undefined, destCNPJ)
    if (cad?.nome) {
      destNome = cad.nome
    }
  }

  const destCNPJDigits = destCNPJ.replace(/\D/g, '')
  const destNomeNormalizado = normalizeRecipientKeyName(destNome)
  const destIdentificado =
    destCNPJDigits.length === 11 ||
    destCNPJDigits.length === 14 ||
    Boolean(destNomeNormalizado)

  return {
    emitNome,
    emitCNPJ,
    destNome,
    destCNPJ,
    destCNPJDigits,
    destNomeNormalizado,
    destIdentificado,
  }
}
