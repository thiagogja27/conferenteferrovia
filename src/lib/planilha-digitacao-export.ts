import * as XLSX from 'xlsx'
import JSZip from 'jszip'
import { extractCfopFromNote, extractMercadoria, parseNFE } from '@/lib/nfe-parser'
import { extractPdfTextWithPdfJs, parsePdfClientSide } from '@/lib/client-pdf-parser'
import { parseMultiDanfePdf } from '@/lib/pdf-text-parser'
import type { RumoExtractionResult } from '@/lib/rumo-pdf-parser'
import { formatCnpj, normalizeVliWagonPlate, type VliExtractionResult } from '@/lib/vli-excel-parser'
import { resolveDestinatarioCadastro, resolveCustomTransbordoFromText } from '@/lib/cadastros-logisticos-service'
import type { MrsExtractionResult } from '@/lib/mrs-excel-parser'

export const PLANILHA_DIGITACAO_HEADERS = [
  'Vagão',
  'Bruto',
  'NFe',
  'Data NFe',
  'Rateio',
  'Chave NF',
  'Mercadoria',
  'Fornecedor',
  'Transbordo',
  'Operação',
  'CNPJ Dest.',
  'Data',
  'Hora',
  'CFOP',
  'BP',
] as const

export interface PlanilhaDigitacaoRow {
  vagao: string
  bruto: string | number
  nfe: string
  dataNfe: string
  rateio: string | number
  chaveNf: string
  mercadoria: string
  fornecedor: string
  transbordo: string
  operacao: string
  cnpjDest: string
  data: string
  hora: string
  cfop: string
  bp: string
}

export interface LoadedNoteSummary {
  fileName: string
  chave: string
  nfe?: string
  cfop: string
  destNome?: string
  destCnpj?: string
  transbordo?: string
  transbordoCnpj?: string
}

export function normalizeChaveAcesso(raw?: string | null): string {
  if (!raw) return ''
  const digits = String(raw).replace(/\D/g, '')
  if (digits.length === 44) return digits
  const match = digits.match(/\d{44}/)
  return match ? match[0] : digits
}

function splitDateAndTime(rawDateTime?: string): { data: string; hora: string } {
  const clean = (rawDateTime || '').trim()
  if (!clean) return { data: '', hora: '' }

  const dateTimeMatch = clean.match(/(\d{2}[/.-]\d{2}[/.-]\d{2,4})(?:\s+(\d{2}:\d{2}(?::\d{2})?))?/)
  if (dateTimeMatch) {
    return {
      data: (dateTimeMatch[1] || '').replace(/-/g, '/'),
      hora: dateTimeMatch[2] || '',
    }
  }

  const timeOnlyMatch = clean.match(/\b(\d{2}:\d{2}(?::\d{2})?)\b/)
  if (timeOnlyMatch) {
    return { data: '', hora: timeOnlyMatch[1] }
  }

  return { data: clean, hora: '' }
}

function parseExcelWeightValue(val: string | number | undefined): string | number {
  if (val === undefined || val === null || val === '') return ''
  if (typeof val === 'number') return isNaN(val) ? '' : Math.round(val * 1000) / 1000

  const str = String(val).trim()
  if (!str) return ''

  if (/^\d+$/.test(str)) {
    return parseInt(str, 10)
  }

  if (str.includes(',')) {
    const num = parseFloat(str.replace(/\s/g, '').replace(/\./g, '').replace(',', '.'))
    return isNaN(num) ? str : Math.round(num * 1000) / 1000
  }

  const dotParts = str.split('.')
  if (dotParts.length === 2 && dotParts[1].length !== 3) {
    const num = parseFloat(str)
    return isNaN(num) ? str : Math.round(num * 1000) / 1000
  }

  const fallback = parseFloat(str.replace(/\s/g, '').replace(/\./g, ''))
  return isNaN(fallback) ? str : Math.round(fallback * 1000) / 1000
}

function formatBrutoSemVirgula(val: string | number | undefined): string | number {
  const parsed = parseExcelWeightValue(val)
  if (typeof parsed !== 'number' || isNaN(parsed)) return parsed
  if (parsed > 0 && parsed < 500) {
    return Math.round(parsed * 1000)
  }
  return Math.round(parsed)
}

function formatNfeSemZeros(rawNfe?: string): string {
  const clean = (rawNfe || '').trim()
  if (!clean) return ''
  if (/^\d+$/.test(clean)) {
    return clean.replace(/^0+/, '') || '0'
  }
  return clean.replace(/\b0+(\d+)/g, '$1')
}

function resolveCnpjDest(rawDest?: string): string {
  const clean = (rawDest || '').trim()
  if (!clean || clean === '-') return ''

  const cnpjMatch = clean.match(/\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}/)
  if (cnpjMatch) {
    const digits = cnpjMatch[0].replace(/\D/g, '')
    if (digits.length === 14) return formatCnpj(digits)
  }

  const onlyDigits = clean.replace(/\D/g, '')
  if (onlyDigits.length === 14) {
    return formatCnpj(onlyDigits)
  }

  const matched = resolveDestinatarioCadastro(clean, undefined)
  if (matched?.cnpj && matched.cnpj.length === 14) {
    return formatCnpj(matched.cnpj)
  }

  return clean
}

function normalizeMercadoriaDigitacao(rawMercadoria?: string): string {
  const clean = (rawMercadoria || '').trim()
  if (!clean || clean === '-' || clean === 'N/A' || clean === 'N/I' || clean === 'null') return ''

  const standardized = extractMercadoria(undefined, clean)
  if (!standardized || standardized === 'N/I') return ''

  if (standardized.toUpperCase() === clean.toUpperCase()) {
    const stripped = standardized
      .replace(/^\d+\s*[-–:]\s*/, '')
      .replace(/\b(SECO|UMIDO|ÚMIDO|A GRANEL|GRANEL|EM GRAOS?|EM GRÃOS?)\b/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim()
    return stripped || standardized
  }

  return standardized
}

function normalizeTextUpper(val?: string): string {
  return (val || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
}

function extractCnpj14(val?: string): string {
  if (!val) return ''
  const formattedMatch = String(val).match(/\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}/)
  if (formattedMatch) {
    const d = formattedMatch[0].replace(/\D/g, '')
    if (d.length === 14) return d
  }
  const onlyDigits = String(val).replace(/\D/g, '')
  return onlyDigits.length === 14 ? onlyDigits : ''
}

export function resolveOperacaoAndBp(
  mercadoria?: string,
  destinatarioRaw?: string,
  cnpjDest?: string
): { operacao: string; bp: string } {
  // 1. Quando o produto for Açúcar, a operação sempre será Subprodutos
  const normMerc = normalizeTextUpper(mercadoria)
  if (normMerc.includes('ACUCAR') || /\bVHP\b/.test(normMerc)) {
    return {
      operacao: 'RECEPÇÃO SUBPRODUTOS',
      bp: '0222000901',
    }
  }

  // 2. Caso contrário, classifica pelo Destinatário / CNPJ Dest.
  const normDest = normalizeTextUpper(destinatarioRaw)
  const digitsCnpj = extractCnpj14(cnpjDest) || extractCnpj14(destinatarioRaw)
  const cadastro = resolveDestinatarioCadastro(
    destinatarioRaw,
    digitsCnpj.length === 14 ? digitsCnpj : undefined
  )
  const normCadastro = normalizeTextUpper(cadastro?.nome)
  const combinedDest = `${normDest} ${normCadastro}`.trim()

  if (
    /CARGIL+/.test(combinedDest) ||
    digitsCnpj.startsWith('60498706') ||
    digitsCnpj.startsWith('44934648')
  ) {
    return {
      operacao: 'RECEPÇÃO TRANSFERÊNCIA',
      bp: '0217100901',
    }
  }

  if (
    /LOUIS\s*DRE[UY]FUS|DRE[UY]FUS|\bLDC\b/.test(combinedDest) ||
    digitsCnpj.startsWith('47067525')
  ) {
    return {
      operacao: 'RECEPÇÃO TERCEIROS',
      bp: '0217113104',
    }
  }

  return { operacao: '', bp: '' }
}

function findRawRowValue(rawRow: Record<string, any> | undefined, pattern: RegExp): string {
  if (!rawRow) return ''
  const key = Object.keys(rawRow).find((k) => pattern.test(k))
  if (!key) return ''
  const val = rawRow[key]
  return val === undefined || val === null ? '' : String(val).trim()
}

function getTransbordoForChave(chaveNf: string, loadedNotes: any[] = []): TransbordoDigitacaoMatch | null {
  const cleanKey = normalizeChaveAcesso(chaveNf)
  if (cleanKey.length !== 44) return null

  const note = loadedNotes.find((item) => {
    if (!item || item.error) return false
    let noteKey = normalizeChaveAcesso(
      item.nfeData?.chaveAcesso ||
      item.nfeData?.chave ||
      item.parsedData?.chaveAcesso ||
      item.parsedData?.chave ||
      item.chaveAcesso ||
      item.chave ||
      ''
    )
    if (noteKey.length !== 44 && typeof item.xmlContent === 'string') {
      const match = item.xmlContent.match(/<chNFe>\s*(\d{44})\s*<\/chNFe>|Id=["']NFe(\d{44})["']/i)
      noteKey = match?.[1] || match?.[2] || ''
    }
    return noteKey === cleanKey
  })

  if (!note) return null
  return resolveTransbordoForDigitacaoNote(note)
}

function getFornecedorTransbordoCnpj(chaveNf: string, loadedNotes: any[] = []): string {
  return getTransbordoForChave(chaveNf, loadedNotes)?.cnpj || ''
}

export interface TransbordoDigitacaoMatch {
  nome: string
  cnpj: string
}

function extractInfCplTransbordoSection(text: string): string {
  const marker = /(?:MERCADORIA\s+)?SOFRER[ÁA]?\s+TRANSBORDO\b/i
  const match = marker.exec(text)
  if (!match || match.index === undefined) return ''

  const sectionStart = match.index
  const remaining = text.slice(sectionStart, sectionStart + 1800)
  const endMarker = /\b(?:REMESSA\s+PARA\s+FORMA[CÇ][AÃ]O|LOCAL\s+DE\s+DESCARGA|ATO\s+DECLARATORIO|CLASSIF(?:ICA[CÇ][AÃ]O)?|NOME\s+DO\s+MOTORISTA)\b/i
  const endMatch = endMarker.exec(remaining.slice(match[0].length))
  const sectionEnd = endMatch
    ? match[0].length + (endMatch.index ?? 0)
    : remaining.length

  return remaining.slice(0, sectionEnd).trim()
}

export function resolveTransbordoForDigitacaoNote(note: any): TransbordoDigitacaoMatch | null {
  if (!note || note.error) return null

  const names = [note.transbordo, note.nfeData?.transbordo, note.parsedData?.transbordo]
    .filter((value): value is string =>
      typeof value === 'string' && Boolean(value.trim()) && !/^n[aã]o informado$/i.test(value.trim())
    )
  const context = [
    ...names,
    note.transbordoCnpj,
    note.nfeData?.informacoesComplementares,
    note.parsedData?.infCpl,
    note.rawSnippet,
    note.xmlContent,
  ].filter((value) => typeof value === 'string' && value.trim()).join(' ')
  const complementaryText = [
    note.nfeData?.informacoesComplementares,
    note.parsedData?.infCpl,
  ].find((value) => typeof value === 'string' && value.trim()) || ''
  const explicitTransbordoSection = extractInfCplTransbordoSection(complementaryText)

  const cadastro =
    names.map((name) => resolveCustomTransbordoFromText(name)).find(Boolean) ||
    (explicitTransbordoSection
      ? resolveCustomTransbordoFromText(explicitTransbordoSection)
      : resolveCustomTransbordoFromText(context))

  if (!cadastro?.cnpj) return null
  return { nome: cadastro.nome, cnpj: formatCnpj(cadastro.cnpj) }
}

function getTransbordoNoteInfo(
  transbordo: unknown,
  complementaryText: unknown,
  xmlText?: unknown
): { transbordo: string; transbordoCnpj: string } {
  const rawName = typeof transbordo === 'string' ? transbordo.trim() : ''
  const additionalText = typeof complementaryText === 'string' ? complementaryText : ''
  const xml = typeof xmlText === 'string' ? xmlText : ''
  const explicitTransbordoSection = extractInfCplTransbordoSection(additionalText)
  const contextsToSearch = explicitTransbordoSection
    ? [explicitTransbordoSection]
    : [additionalText, xml]
  const cadastro =
    resolveCustomTransbordoFromText(rawName) ||
    contextsToSearch.map((context) => resolveCustomTransbordoFromText(context)).find(Boolean)

  return {
    transbordo: cadastro?.nome || rawName,
    transbordoCnpj: cadastro?.cnpj ? formatCnpj(cadastro.cnpj) : '',
  }
}

function getDclTransbordoInfo(pdfText: string): { transbordo: string; transbordoCnpj: string } {
  const dclStart = pdfText.search(/\bDCL\b/i)
  if (dclStart < 0) return { transbordo: '', transbordoCnpj: '' }

  const dclText = pdfText.slice(dclStart)
  const originMatch = dclText.match(/(?:^|\n)\s*Origem\s*:\s*([^\r\n]+)/i)
  const origin = originMatch?.[1]?.trim() || ''
  let cadastro = origin ? resolveCustomTransbordoFromText(origin) : null

  if (!cadastro) {
    const expedidorMatch = dclText.match(
      /\bExpedidor\s*:\s*([\s\S]*?)(?=\bRecebedor\s*:|\bDados de Carregamento\b|\bDocumentos Origin[aá]rios\b)/i
    )
    const cnpjMatch = expedidorMatch?.[1]?.match(/\bCNPJ\s*:\s*([\d.\-/]+)/i)
    const expedidorCnpj = cnpjMatch?.[1]?.replace(/\D/g, '') || ''
    if (expedidorCnpj) cadastro = resolveCustomTransbordoFromText(expedidorCnpj)
  }

  return {
    transbordo: cadastro?.nome || origin,
    transbordoCnpj: cadastro?.cnpj ? formatCnpj(cadastro.cnpj) : '',
  }
}

export function mapRumoToDigitacaoRows(result: RumoExtractionResult, loadedNotes: any[] = []): PlanilhaDigitacaoRow[] {
  if (!result?.aoaData || result.aoaData.length <= 1) return []

  return result.aoaData.slice(1).map((r) => {
    const chaveNf = normalizeChaveAcesso(r[12])
    const transbordoMatch = getTransbordoForChave(chaveNf, loadedNotes)
    const { data, hora } = splitDateAndTime(r[10])
    const mercadoria = normalizeMercadoriaDigitacao(r[9])
    const destinatarioRaw = (r[17] || '').trim()
    const cnpjDest = resolveCnpjDest(destinatarioRaw)
    const { operacao, bp } = resolveOperacaoAndBp(mercadoria, destinatarioRaw, cnpjDest)

    return {
      vagao: (r[1] || '').trim(),
      bruto: formatBrutoSemVirgula(r[5]),
      nfe: formatNfeSemZeros(r[11]),
      dataNfe: (r[13] || '').trim(),
      rateio: parseExcelWeightValue(r[15]),
      chaveNf,
      mercadoria,
      fornecedor: transbordoMatch?.cnpj || '',
      transbordo: transbordoMatch?.nome || '',
      operacao,
      cnpjDest,
      data,
      hora,
      cfop: '',
      bp,
    }
  })
}

export function mapVliToDigitacaoRows(result: VliExtractionResult, loadedNotes: any[] = []): PlanilhaDigitacaoRow[] {
  if (!result?.allRows || result.allRows.length === 0) return []

  const metaDt = splitDateAndTime(result.metadata.dataFim || result.metadata.dataInicio)

  return result.allRows.map((row) => {
    const chaveNf = normalizeChaveAcesso(row.chaveNf)
    const transbordoMatch = getTransbordoForChave(chaveNf, loadedNotes)

    let rateioVal: string | number = ''
    if (row.rateioNumeric !== undefined && row.rateioNumeric > 0) {
      rateioVal = row.rateioNumeric
    } else if (row.rateio) {
      rateioVal = parseExcelWeightValue(row.rateio)
    } else if (row.pesoNfNumeric !== undefined && row.pesoNfNumeric > 0) {
      rateioVal = row.pesoNfNumeric
    } else if (row.pesoNf) {
      rateioVal = parseExcelWeightValue(row.pesoNf)
    } else if (row.pesoLiquidoNumeric !== undefined && row.pesoLiquidoNumeric > 0) {
      rateioVal = row.pesoLiquidoNumeric
    } else if (row.pesoLiquido) {
      rateioVal = parseExcelWeightValue(row.pesoLiquido)
    }

    const brutoVal: string | number = formatBrutoSemVirgula(
      row.pesoBrutoNumeric !== undefined ? row.pesoBrutoNumeric : row.pesoBruto
    )

    const rawMercadoria = (
      row.mercadoria || findRawRowValue(row.rawRow, /mercadoria|produto/i)
    ).trim()
    const mercadoria = normalizeMercadoriaDigitacao(rawMercadoria)

    const destinatarioRaw = (
      row.destinatario || findRawRowValue(row.rawRow, /^(?!.*cnpj).*dest/i)
    ).trim()

    const cnpjDest =
      row.cnpjDestFormatted && row.cnpjDestFormatted !== '-'
        ? row.cnpjDestFormatted
        : resolveCnpjDest(row.cnpjDest || destinatarioRaw)

    const { operacao, bp } = resolveOperacaoAndBp(mercadoria, destinatarioRaw, cnpjDest)

    const rowDt = row.data ? splitDateAndTime(row.data) : { data: '', hora: '' }
    const dataFinal = rowDt.data || metaDt.data
    const horaFinal = (row.hora || '').trim() || rowDt.hora || metaDt.hora

    return {
      vagao: normalizeVliWagonPlate(row.vagao),
      bruto: brutoVal,
      nfe: formatNfeSemZeros(row.nfe),
      dataNfe: (row.dataNfe || '').trim(),
      rateio: rateioVal,
      chaveNf,
      mercadoria,
      fornecedor: transbordoMatch?.cnpj || '',
      transbordo: transbordoMatch?.nome || '',
      operacao,
      cnpjDest,
      data: dataFinal,
      hora: horaFinal,
      cfop: '',
      bp,
    }
  })
}

export function mapMrsToDigitacaoRows(result: MrsExtractionResult, loadedNotes: any[] = []): PlanilhaDigitacaoRow[] {
  if (!result?.allRows?.length) return []

  const findRaw = (row: Record<string, unknown>, patterns: RegExp[]): string => {
    for (const [key, value] of Object.entries(row || {})) {
      if (patterns.some((pattern) => pattern.test(key)) && value !== undefined && value !== null) {
        const text = String(value).trim()
        if (text) return text
      }
    }
    return ''
  }

  return result.allRows.map((row) => {
    const chaveNf = normalizeChaveAcesso(
      row.chaveNf || findRaw(row.raw, [/chave.*(nf|nfe|acesso)|chave_acesso/i])
    )
    const transbordoMatch = getTransbordoForChave(chaveNf, loadedNotes)
    const nfe = formatNfeSemZeros(
      row.nfe || findRaw(row.raw, [/^numero$|^nfe?$|nota_fiscal|numero_nf|numero_nfe|nro_nf|n.?fiscal/i])
    )
    const rawMercadoria = findRaw(row.raw, [/mercadoria|produto|descricao/i])
    const mercadoria = normalizeMercadoriaDigitacao(rawMercadoria)
    const destinatarioRaw = findRaw(row.raw, [/destinatario(?!.*cnpj)|nome.*dest/i])
    const cnpjDest = row.cnpjDestFormatted || resolveCnpjDest(row.cnpjDest || destinatarioRaw)
    const { operacao, bp } = resolveOperacaoAndBp(mercadoria, destinatarioRaw, cnpjDest)

    return {
      vagao: row.vagao,
      bruto: formatBrutoSemVirgula(row.bruto),
      nfe,
      dataNfe: row.dataEmissao,
      rateio: parseExcelWeightValue(row.pesoNotaVagao),
      chaveNf,
      mercadoria,
      fornecedor: transbordoMatch?.cnpj || '',
      transbordo: transbordoMatch?.nome || '',
      operacao,
      cnpjDest,
      data: row.dataEmissao,
      hora: '',
      cfop: '',
      bp,
    }
  })
}

/**
 * Extrai mapa Chave de Acesso (44 dígitos) -> CFOP a partir de notas já carregadas no sistema
 */
export function buildCfopMapFromExistingNotes(existingNotes: any[] = []): Map<string, string> {
  const cfopMap = new Map<string, string>()

  for (const note of existingNotes) {
    if (!note || note.error) continue
    const rawKey =
      note.nfeData?.chaveAcesso ||
      note.nfeData?.chave ||
      note.parsedData?.chaveAcesso ||
      note.parsedData?.chave ||
      note.chaveAcesso ||
      note.chave ||
      ''
    let chave = normalizeChaveAcesso(rawKey)

    if (chave.length !== 44 && typeof note.xmlContent === 'string' && note.xmlContent) {
      const chMatch =
        note.xmlContent.match(/<chNFe>\s*(\d{44})\s*<\/chNFe>/i) ||
        note.xmlContent.match(/Id=["']NFe(\d{44})["']/i)
      if (chMatch?.[1]) chave = chMatch[1]
    }

    if (chave.length !== 44) continue
    const cfop = extractCfopFromNote(note)
    if (cfop && cfop !== '-') {
      cfopMap.set(chave, cfop)
    }
  }

  return cfopMap
}

function extractXmlNoteInfo(xmlText: string): {
  chave: string
  nfe: string
  cfop: string
  destNome?: string
  destCnpj?: string
  transbordo?: string
  transbordoCnpj?: string
} {
  let nfeData: any = null
  try {
    nfeData = parseNFE(xmlText)
  } catch {
    nfeData = null
  }

  let chave = normalizeChaveAcesso(nfeData?.chaveAcesso)
  if (chave.length !== 44) {
    const chMatch =
      xmlText.match(/<chNFe>\s*(\d{44})\s*<\/chNFe>/i) ||
      xmlText.match(/Id=["']NFe(\d{44})["']/i)
    if (chMatch?.[1]) chave = chMatch[1]
  }

  const destBlockMatch = xmlText.match(/<dest>([\s\S]*?)<\/dest>/i)
  const destNome =
    nfeData?.destinatario?.nome ||
    destBlockMatch?.[1]?.match(/<xNome>([\s\S]*?)<\/xNome>/i)?.[1]?.trim() ||
    ''
  const destCnpj =
    nfeData?.destinatario?.cpfCnpj ||
    destBlockMatch?.[1]?.match(/<CNPJ>([\s\S]*?)<\/CNPJ>/i)?.[1]?.trim() ||
    ''

  const cfop = extractCfopFromNote({ nfeData, xmlContent: xmlText })
  const nfeMatch = xmlText.match(/<(?:ns\d+:)?nNF[^>]*>([^<]+)<\/(?:ns\d+:)?nNF>/i)
  const nfe = formatNfeSemZeros(nfeMatch?.[1] || nfeData?.numeroNFe || nfeData?.nfe || '')
  const transbordoInfo = getTransbordoNoteInfo(
    nfeData?.transbordo,
    nfeData?.informacoesComplementares,
    xmlText
  )
  return {
    chave,
    nfe,
    cfop: cfop && cfop !== '-' ? cfop : '',
    destNome,
    destCnpj,
    ...transbordoInfo,
  }
}

export function buildNoteInfoMapFromExistingNotes(
  existingNotes: any[] = []
): Map<string, { cfop: string; destNome?: string; destCnpj?: string }> {
  const infoMap = new Map<string, { cfop: string; destNome?: string; destCnpj?: string }>()

  for (const note of existingNotes) {
    if (!note || note.error) continue
    const rawKey =
      note.nfeData?.chaveAcesso ||
      note.nfeData?.chave ||
      note.parsedData?.chaveAcesso ||
      note.parsedData?.chave ||
      note.chaveAcesso ||
      note.chave ||
      ''
    let chave = normalizeChaveAcesso(rawKey)

    if (chave.length !== 44 && typeof note.xmlContent === 'string' && note.xmlContent) {
      const chMatch =
        note.xmlContent.match(/<chNFe>\s*(\d{44})\s*<\/chNFe>/i) ||
        note.xmlContent.match(/Id=["']NFe(\d{44})["']/i)
      if (chMatch?.[1]) chave = chMatch[1]
    }

    if (chave.length !== 44) continue
    const cfop = extractCfopFromNote(note)
    const destNome =
      note.nfeData?.destinatario?.nome ||
      note.parsedData?.destNome ||
      ''
    const destCnpj =
      note.nfeData?.destinatario?.cpfCnpj ||
      note.parsedData?.destCNPJ ||
      ''

    if ((cfop && cfop !== '-') || destNome || destCnpj) {
      infoMap.set(chave, {
        cfop: cfop && cfop !== '-' ? cfop : '',
        destNome,
        destCnpj,
      })
    }
  }

  return infoMap
}

/**
 * Lê arquivos XML, PDF (DANFE) e ZIP e extrai Chave de Acesso -> CFOP de cada nota fiscal
 */
export async function parseNotesForCfop(
  inputFiles: File[],
  onProgress?: (current: number, total: number, currentFile: string) => void
): Promise<{ entries: LoadedNoteSummary[]; errors: string[] }> {
  const entries: LoadedNoteSummary[] = []
  const errors: string[] = []

  type RawEntry = { name: string; lowerName: string; getBuffer: () => Promise<ArrayBuffer>; getText?: () => Promise<string> }
  const expanded: RawEntry[] = []

  const collectZip = async (zipBuffer: ArrayBuffer, prefix: string) => {
    try {
      const zip = await JSZip.loadAsync(zipBuffer)
      for (const [relativePath, zipEntry] of Object.entries(zip.files)) {
        if (zipEntry.dir) continue
        const cleanName = (relativePath.split('/').pop() || relativePath).toLowerCase()
        if (
          cleanName.startsWith('.') ||
          cleanName.includes('__macosx') ||
          cleanName.endsWith('.ds_store') ||
          cleanName.endsWith('thumbs.db')
        ) {
          continue
        }
        if (cleanName.endsWith('.zip')) {
          const nestedBuf = await zipEntry.async('arraybuffer')
          await collectZip(nestedBuf, `${prefix}/${relativePath}`)
        } else if (cleanName.endsWith('.xml') || cleanName.endsWith('.pdf')) {
          expanded.push({
            name: relativePath,
            lowerName: cleanName,
            getBuffer: () => zipEntry.async('arraybuffer'),
            getText: () => zipEntry.async('string'),
          })
        }
      }
    } catch (err: any) {
      errors.push(`Erro ao descompactar ${prefix}: ${err?.message || 'arquivo ZIP inválido'}`)
    }
  }

  for (const file of inputFiles) {
    const lower = file.name.toLowerCase()
    if (lower.endsWith('.zip')) {
      const buf = await file.arrayBuffer()
      await collectZip(buf, file.name)
    } else if (lower.endsWith('.xml') || lower.endsWith('.pdf')) {
      expanded.push({
        name: file.name,
        lowerName: lower,
        getBuffer: () => file.arrayBuffer(),
        getText: () => file.text(),
      })
    }
  }

  const total = expanded.length
  for (let i = 0; i < expanded.length; i++) {
    const item = expanded[i]
    onProgress?.(i + 1, total, item.name)

    try {
      if (item.lowerName.endsWith('.xml')) {
        const xmlText = item.getText ? await item.getText() : new TextDecoder('utf-8').decode(await item.getBuffer())
        const { chave, nfe, cfop, destNome, destCnpj, transbordo, transbordoCnpj } = extractXmlNoteInfo(xmlText)
        if (chave.length === 44) {
          entries.push({ fileName: item.name, chave, nfe, cfop, destNome, destCnpj, transbordo, transbordoCnpj })
        } else {
          errors.push(`${item.name}: chave de acesso de 44 dígitos não encontrada no XML`)
        }
      } else if (item.lowerName.endsWith('.pdf')) {
        const buffer = await item.getBuffer()
        let subItems: Array<{ xml?: string | null; parsedData?: any; nfeData?: any }> = []
        let documentTransbordoInfo = { transbordo: '', transbordoCnpj: '' }

        // Extrai localmente via pdfjs primeiro para não sobrecarregar o proxy com centenas de requisições HTTP
        try {
          const localRes = await extractPdfTextWithPdfJs(buffer)
          if (localRes?.text && localRes.text.trim().length > 10) {
            documentTransbordoInfo = getDclTransbordoInfo(localRes.text)
            const { items, xml, data } = parseMultiDanfePdf(localRes.text, item.name, localRes.pages || [])
            const mappedItems = (items || []).map((it) => {
              let nfeData = null
              if (it.xml) {
                try {
                  nfeData = parseNFE(it.xml)
                } catch {}
              }
              return { xml: it.xml, parsedData: it.parsedData, nfeData }
            })
            if (mappedItems.length > 0) {
              subItems = mappedItems
            } else if (xml || data?.chave) {
              let nfeData = null
              if (xml) {
                try {
                  nfeData = parseNFE(xml)
                } catch {}
              }
              subItems = [{ xml, parsedData: data, nfeData }]
            }
          }
        } catch {}

        // Fallback via parsePdfClientSide somente se a leitura local não encontrou nenhuma chave
        const hasValidLocalKey = subItems.some(
          (s) => normalizeChaveAcesso(s.nfeData?.chaveAcesso || s.parsedData?.chave).length === 44
        )
        if (!hasValidLocalKey) {
          const pdfRes = await parsePdfClientSide(buffer, item.name)
          const childPdfContext = (pdfRes?.items || [])
            .map((sub: any) => [
              sub.nfeData?.informacoesComplementares,
              sub.parsedData?.infCpl,
              sub.xml,
            ].filter(Boolean).join(' '))
            .filter(Boolean)
            .join(' ')
          const fallbackTransbordoInfo = getDclTransbordoInfo(childPdfContext)
          if (fallbackTransbordoInfo.transbordoCnpj) {
            documentTransbordoInfo = fallbackTransbordoInfo
          }
          subItems =
            Array.isArray(pdfRes?.items) && pdfRes.items.length > 0
              ? pdfRes.items
              : [{ xml: pdfRes?.xml, parsedData: pdfRes?.parsedData, nfeData: pdfRes?.nfeData }]
        }

        let foundAny = false
        for (const sub of subItems) {
          const rawKey = sub.nfeData?.chaveAcesso || sub.parsedData?.chave || ''
          let chave = normalizeChaveAcesso(rawKey)
          if (chave.length !== 44 && typeof sub.xml === 'string' && sub.xml) {
            const chMatch =
              sub.xml.match(/<chNFe>\s*(\d{44})\s*<\/chNFe>/i) ||
              sub.xml.match(/Id=["']NFe(\d{44})["']/i)
            if (chMatch?.[1]) chave = chMatch[1]
          }

          if (chave.length === 44) {
            const cfopRaw = extractCfopFromNote({
              nfeData: sub.nfeData,
              parsedData: sub.parsedData,
              xmlContent: sub.xml,
            })
            const destNome =
              sub.nfeData?.destinatario?.nome ||
              sub.parsedData?.destNome ||
              ''
            const destCnpj =
              sub.nfeData?.destinatario?.cpfCnpj ||
              sub.parsedData?.destCNPJ ||
              ''
            const childDclContext = [
              sub.nfeData?.informacoesComplementares,
              sub.parsedData?.infCpl,
              sub.xml,
            ].filter(Boolean).join(' ')
            const transbordoInfo = documentTransbordoInfo.transbordoCnpj
              ? documentTransbordoInfo
              : getDclTransbordoInfo(childDclContext)
            const nfeRaw =
              sub.nfeData?.numeroNFe ||
              sub.nfeData?.nfe ||
              sub.parsedData?.numeroNota ||
              sub.parsedData?.nfe ||
              sub.parsedData?.nf ||
              ''
            entries.push({
              fileName: item.name,
              chave,
              nfe: formatNfeSemZeros(String(nfeRaw || '')),
              cfop: cfopRaw && cfopRaw !== '-' ? cfopRaw : '',
              destNome,
              destCnpj,
              ...transbordoInfo,
            })
            foundAny = true
          }
        }

        if (!foundAny) {
          errors.push(`${item.name}: nenhuma chave de acesso de 44 dígitos encontrada no PDF`)
        }
      }
    } catch (err: any) {
      errors.push(`${item.name}: ${err?.message || 'erro ao ler nota'}`)
    }
  }

  return { entries, errors }
}

/**
 * Aplica Data/Hora da Digitação e cruza CFOP / fallback de Operação & BP por Chave de Acesso
 */
export function applyDigitacaoInputsToRows(
  rows: PlanilhaDigitacaoRow[],
  options: {
    dataDigitacao?: string
    horaDigitacao?: string
    cfopByChave?: Map<string, string>
    cfopByNfe?: Map<string, string>
    noteInfoByChave?: Map<string, { cfop?: string; destNome?: string; destCnpj?: string }>
    transbordoNotes?: any[]
  }
): PlanilhaDigitacaoRow[] {
  const customData = (options.dataDigitacao || '').trim()
  const customHora = (options.horaDigitacao || '').trim()
  const cfopMap = options.cfopByChave
  const cfopNfeMap = options.cfopByNfe
  const noteInfoMap = options.noteInfoByChave
  const transbordoNotes = options.transbordoNotes || []

  return rows.map((row) => {
    const cleanChave = normalizeChaveAcesso(row.chaveNf)
    const noteInfo = cleanChave && noteInfoMap ? noteInfoMap.get(cleanChave) : undefined
    const cleanNfe = formatNfeSemZeros(row.nfe)
    const matchedCfop =
      (cleanChave && cfopMap ? cfopMap.get(cleanChave) : undefined) ||
      (cleanNfe && cfopNfeMap ? cfopNfeMap.get(cleanNfe) : undefined) ||
      noteInfo?.cfop ||
      row.cfop

    let operacao = row.operacao || ''
    let bp = row.bp || ''

    // Garante prioridade do produto Açúcar mesmo em linhas pré-construídas
    const sugarCheck = resolveOperacaoAndBp(row.mercadoria)
    if (sugarCheck.operacao) {
      operacao = sugarCheck.operacao
      bp = sugarCheck.bp
    } else if (!operacao && noteInfo && (noteInfo.destNome || noteInfo.destCnpj)) {
      const fromNote = resolveOperacaoAndBp(row.mercadoria, noteInfo.destNome, noteInfo.destCnpj)
      operacao = fromNote.operacao
      bp = fromNote.bp
    }

    return {
      ...row,
      data: customData || row.data,
      hora: customHora || row.hora,
      cfop: matchedCfop || '',
      fornecedor: getFornecedorTransbordoCnpj(cleanChave, transbordoNotes) || row.fornecedor,
      transbordo: getTransbordoForChave(cleanChave, transbordoNotes)?.nome || row.transbordo,
      operacao,
      bp,
    }
  })
}

export function exportPlanilhaDigitacaoExcel(
  rows: PlanilhaDigitacaoRow[],
  baseFileName: string = 'planilha_digitacao'
): string {
  const wb = XLSX.utils.book_new()

  const aoa: (string | number)[][] = [
    [...PLANILHA_DIGITACAO_HEADERS],
    ...rows.map((r) => [
      r.vagao || '',
      r.bruto,
      r.nfe || '',
      r.dataNfe || '',
      r.rateio,
      r.chaveNf || '',
      r.mercadoria || '',
      r.fornecedor || '',
      r.transbordo || '',
      r.operacao || '',
      r.cnpjDest || '',
      r.data || '',
      r.hora || '',
      r.cfop || '',
      r.bp || '',
    ]),
  ]

  const ws = XLSX.utils.aoa_to_sheet(aoa)

  // Garante Bruto inteiro sem vírgula (col B / 1), 3 casas decimais para Rateio fracionado (col E / 4) e BP como texto (col N / 13)
  for (let rowIdx = 1; rowIdx < aoa.length; rowIdx++) {
    const brutoRef = XLSX.utils.encode_cell({ r: rowIdx, c: 1 })
    const brutoCell = ws[brutoRef]
    if (brutoCell && brutoCell.t === 'n' && typeof brutoCell.v === 'number') {
      brutoCell.z = '0'
    }

    const rateioRef = XLSX.utils.encode_cell({ r: rowIdx, c: 4 })
    const rateioCell = ws[rateioRef]
    if (rateioCell && rateioCell.t === 'n' && typeof rateioCell.v === 'number' && !Number.isInteger(rateioCell.v)) {
      rateioCell.z = '0.000'
    }

    const bpRef = XLSX.utils.encode_cell({ r: rowIdx, c: 13 })
    const bpCell = ws[bpRef]
    if (bpCell && bpCell.v !== undefined && bpCell.v !== '') {
      bpCell.t = 's'
      bpCell.v = String(bpCell.v)
      bpCell.z = '@'
    }
  }

  ws['!cols'] = [
    { wch: 14 }, // Vagão
    { wch: 12 }, // Bruto
    { wch: 14 }, // NFe
    { wch: 14 }, // Data NFe
    { wch: 12 }, // Rateio
    { wch: 46 }, // Chave NF
    { wch: 24 }, // Mercadoria
    { wch: 20 }, // Fornecedor
    { wch: 26 }, // Operação
    { wch: 20 }, // CNPJ Dest.
    { wch: 13 }, // Data
    { wch: 11 }, // Hora
    { wch: 12 }, // CFOP
    { wch: 15 }, // BP
  ]

  XLSX.utils.book_append_sheet(wb, ws, 'Planilha de Digitação')

  const cleanBase = baseFileName
    .replace(/\.(pdf|xlsx|xls)$/i, '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/^_+|_+$/g, '')

  const outputName = cleanBase
    ? `planilha_digitacao_${cleanBase}.xlsx`
    : `planilha_digitacao_${new Date().toISOString().slice(0, 10)}.xlsx`

  XLSX.writeFile(wb, outputName)
  return outputName
}
