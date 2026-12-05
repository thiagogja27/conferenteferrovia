import * as XLSX from 'xlsx'

export interface MrsRowData {
  vagao: string
  nfe: string
  chaveNf: string
  raw: Record<string, unknown>
  bruto: string
  pesoNotaVagao: string
  dataEmissao: string
  cnpjDest: string
  cnpjDestFormatted: string
  originalRowIndex: number
}

export interface MrsExtractionResult {
  allRows: MrsRowData[]
  desmembreRows: MrsRowData[]
  desmembreWagons: string[]
  headers: string[]
  desmembreCount: number
  totalUniqueWagons: number
  outputFileName: string
  excelBase64: string
}

function normalizeHeader(value: unknown): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
}

function cleanCnpj(value: unknown): string {
  return String(value ?? '').replace(/\D/g, '')
}

function formatCnpj(value: unknown): string {
  const digits = cleanCnpj(value)
  if (digits.length !== 14) return String(value ?? '').trim()
  return digits.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
}

function getCell(row: unknown[], index: number): unknown {
  return index >= 0 ? row[index] : ''
}

function findHeader(headers: string[], aliases: string[], fallback?: (header: string) => boolean): number {
  for (let index = 0; index < headers.length; index += 1) {
    const header = normalizeHeader(headers[index])
    if (aliases.some((alias) => header === alias || header.includes(alias))) return index
  }
  if (fallback) {
    for (let index = 0; index < headers.length; index += 1) {
      if (fallback(normalizeHeader(headers[index]))) return index
    }
  }
  return -1
}

function parseDecimal(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const text = String(value ?? '').trim()
  if (!text) return undefined
  const normalized = text.replace(/\s/g, '').replace(/\./g, '').replace(',', '.')
  const parsed = Number(normalized)
  return Number.isFinite(parsed) ? parsed : undefined
}

function formatWeight(value: unknown): string {
  const parsed = parseDecimal(value)
  if (parsed === undefined) return String(value ?? '').trim()
  const kg = Math.round(parsed * 1000)
  return String(kg)
}

function formatNotaWeight(value: unknown): string {
  const text = String(value ?? '').trim()
  const parsed = parseDecimal(value)
  if (parsed === undefined) return text
  return String(text.includes(',') || !Number.isInteger(parsed) ? Math.round(parsed * 1000) : parsed)
}

function formatDateOnly(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const day = String(value.getDate()).padStart(2, '0')
    const month = String(value.getMonth() + 1).padStart(2, '0')
    return `${day}/${month}/${value.getFullYear()}`
  }

  const text = String(value ?? '').trim()
  if (!text) return ''

  const isoMatch = text.match(/^(\d{4})[-/]?(\d{2})[-/]?(\d{2})/)
  if (isoMatch) return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`

  const brMatch = text.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})/)
  if (brMatch) {
    const year = brMatch[3].length === 2 ? `20${brMatch[3]}` : brMatch[3]
    return `${brMatch[1].padStart(2, '0')}/${brMatch[2].padStart(2, '0')}/${year}`
  }

  return text.replace(/\s+.*$/, '')
}

export function generateMrsWorkbook(allRows: MrsRowData[], desmembreRows: MrsRowData[], originalHeaders: string[]): XLSX.WorkBook {
  const wb = XLSX.utils.book_new()
  const header = ['VAGAO', 'BRUTO', 'PESO_NOTA_VAGAO', 'DATA_EMISSAO', 'CNPJ_DESTINATARIO', ...originalHeaders.filter((item) => !['VAGAO', 'BRUTO', 'PESO_NOTA_VAGAO', 'DATA_EMISSAO', 'CNPJ_DESTINATARIO'].includes(item.toUpperCase()))]

  const makeTable = (rows: MrsRowData[]) => {
    const table: unknown[][] = [header]
    rows.forEach((row) => {
      const rawOutput = header.slice(5).map((name) => row.raw[name] ?? '')
      table.push([row.vagao, row.bruto, row.pesoNotaVagao, row.dataEmissao, row.cnpjDestFormatted, ...rawOutput])
    })
    return table
  }

  const desmembrws = XLSX.utils.aoa_to_sheet(makeTable(desmembreRows))
  desmembrws['!cols'] = header.map((name) => ({ wch: Math.min(Math.max(name.length + 2, 12), 32) }))
  XLSX.utils.book_append_sheet(wb, desmembrws, 'Desmembres')

  const allws = XLSX.utils.aoa_to_sheet(makeTable(allRows))
  allws['!cols'] = desmembrws['!cols']
  XLSX.utils.book_append_sheet(wb, allws, 'Dados Completos')

  const resumen = [
    ['RESUMO MRS - CONTROLE DE DESMEMBRES'],
    ['Total de vagões analisados', String(new Set(allRows.map((row) => row.vagao)).size)],
    ['Total de vagões com desmembre', String(new Set(desmembreRows.map((row) => row.vagao)).size)],
    ['Total de linhas desmembradas', String(desmembreRows.length)],
  ]
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(resumen), 'Resumo')
  return wb
}

export function parseMrsExcelData(workbookData: ArrayBuffer | Uint8Array, fileName = 'resumo-mrs.xlsx'): MrsExtractionResult {
  const wb = XLSX.read(workbookData, { type: 'array', cellDates: true })
  const sheetName = wb.SheetNames.find((name) => name.trim().toLowerCase() === 'dados')
  if (!sheetName) {
    throw new Error('Não é possível prosseguir com a importação do resumo MRS: a planilha não contém a aba obrigatória "Dados".')
  }
  const ws = wb.Sheets[sheetName]
  if (!ws) throw new Error('A aba "Dados" está vazia ou não contém dados válidos.')

  const formatted = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false, dateNF: 'dd/mm/yyyy' }) as unknown[][]
  const values = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true }) as unknown[][]

  let headerRowIndex = -1
  for (let rowIndex = 0; rowIndex < Math.min(formatted.length, 30); rowIndex += 1) {
    const headers = formatted[rowIndex].map((value) => normalizeHeader(value))
    const hasSerie = headers.some((header) => header.includes('serie_vagao') || header === 'serie')
    const hasVagao = headers.some((header) => header === 'vagao' || header.includes('vagao'))
    if ((hasSerie || hasVagao) && headers.some((header) => header.includes('cnpj') || header.includes('destinatario'))) {
      headerRowIndex = rowIndex
      break
    }
  }

  if (headerRowIndex === -1) {
    for (let rowIndex = 0; rowIndex < Math.min(formatted.length, 30); rowIndex += 1) {
      const headers = formatted[rowIndex].map((value) => normalizeHeader(value))
      if (headers.some((header) => header === 'vagao' || header.includes('vagao')) || headers.some((header) => header.includes('serie_vagao'))) {
        headerRowIndex = rowIndex
        break
      }
    }
  }

  if (headerRowIndex === -1) throw new Error('Não foi possível localizar o cabeçalho da tabela MRS.')

  const originalHeaders = formatted[headerRowIndex].map((value) => String(value ?? '').trim())
  const normalizedHeaders = originalHeaders.map(normalizeHeader)
  const colSerie = findHeader(originalHeaders, ['serie_vagao', 'serie_vago'])
  const colVagao = findHeader(originalHeaders, ['vagao', 'placa'], (header) => header.includes('vagao'))
  const colBruto = findHeader(originalHeaders, ['bruto', 'peso_bruto'], (header) => header === 'bruto' || header.includes('bruto'))
  const colPesoNota = findHeader(originalHeaders, ['peso_nota_vagao', 'peso_nota', 'peso_nf_vagao'], (header) => header.includes('peso_nota') || header.includes('peso_nf'))
  const colData = findHeader(originalHeaders, ['data_emissao', 'dt_emissao', 'data_nfe', 'data_nf'], (header) => header.includes('emissao') || header.includes('data'))
  const colCnpj = findHeader(originalHeaders, ['cnpj_destinatario', 'cnpj_dest', 'destinatario_cnpj'], (header) => header.includes('cnpj') && (header.includes('dest') || header.includes('destinatario')))
  const colNfe = findHeader(
    originalHeaders,
    ['numero', 'numero_nfe', 'numero_nf', 'nfe', 'nf_e', 'nota_fiscal', 'n_fiscal'],
    (header) => header === 'numero' || header === 'nf' || header === 'nfe' || header.includes('numero_nf') || header.includes('numero_nfe') || header.includes('nota_fiscal')
  )
  const colChaveNf = findHeader(
    originalHeaders,
    ['chave', 'chave_nf_e', 'chave_nfe', 'chave_nf', 'chave_acesso', 'chave_acesso_nfe'],
    (header) => header === 'chave' || (header.includes('chave') && (header.includes('acesso') || header.includes('nf') || header.includes('nfe')))
  )

  if (colVagao === -1 && colSerie === -1) throw new Error('Não foi possível localizar as colunas SERIE_VAGAO e/ou Vagão.')

  const allRows: MrsRowData[] = []
  const wagonMap = new Map<string, MrsRowData[]>()

  for (let rowIndex = headerRowIndex + 1; rowIndex < formatted.length; rowIndex += 1) {
    const row = formatted[rowIndex]
    if (!row || row.every((value) => String(value ?? '').trim() === '')) continue

    const rawRow = values[rowIndex] || row
    const serie = colSerie >= 0 ? String(getCell(row, colSerie) ?? '').trim() : ''
    const wagonNumber = colVagao >= 0 ? String(getCell(row, colVagao) ?? '').trim() : ''
    if (!serie && !wagonNumber) continue

    const wagonClean = wagonNumber.replace(/[^A-Z0-9]/gi, '').toUpperCase()
    const serieClean = serie.replace(/[^A-Z0-9]/gi, '').toUpperCase()
    let vagao = wagonClean
    if (serieClean) vagao = `${serieClean}${wagonClean}`
    else if (/^\d+$/.test(wagonClean)) vagao = `MRS${wagonClean}`

    if (!vagao || /total|media|resumo/i.test(vagao)) continue

    const cnpjDestRaw = colCnpj >= 0 ? getCell(row, colCnpj) : ''
    const nfeRaw = colNfe >= 0 ? getCell(row, colNfe) : ''
    const chaveRaw = colChaveNf >= 0 ? getCell(row, colChaveNf) : ''
    const cnpjDest = cleanCnpj(cnpjDestRaw)
    const bruto = formatWeight(colBruto >= 0 ? getCell(rawRow, colBruto) : '')
    const pesoNotaVagao = formatNotaWeight(colPesoNota >= 0 ? getCell(rawRow, colPesoNota) : '')
    const dataEmissao = formatDateOnly(colData >= 0 ? getCell(rawRow, colData) : '')

    const raw: Record<string, unknown> = {}
    originalHeaders.forEach((header, index) => {
      raw[header] = row[index] ?? ''
    })

    const item: MrsRowData = {
      vagao,
      nfe: String(nfeRaw ?? '').trim(),
      chaveNf: String(chaveRaw ?? '')
        .replace(/^\s*NFe\s*/i, '')
        .replace(/\D/g, '')
        .trim(),
      raw,
      bruto,
      pesoNotaVagao,
      dataEmissao,
      cnpjDest,
      cnpjDestFormatted: cnpjDest ? formatCnpj(cnpjDest) : '',
      originalRowIndex: rowIndex,
    }

    allRows.push(item)
    wagonMap.set(vagao, [...(wagonMap.get(vagao) || []), item])
  }

  const desmembreWagons: string[] = []
  const desmembreRows: MrsRowData[] = []
  for (const [vagao, rows] of wagonMap.entries()) {
    const cnpjs = new Set(rows.map((row) => row.cnpjDest).filter(Boolean))
    if (cnpjs.size > 1) {
      desmembreWagons.push(vagao)
      desmembreRows.push(...rows)
    }
  }

  const wbOut = generateMrsWorkbook(allRows, desmembreRows, originalHeaders)
  const excelBase64 = XLSX.write(wbOut, { bookType: 'xlsx', type: 'base64' })
  const baseName = fileName.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_')

  return {
    allRows,
    desmembreRows,
    desmembreWagons,
    headers: originalHeaders,
    desmembreCount: desmembreWagons.length,
    totalUniqueWagons: new Set(allRows.map((row) => row.vagao)).size,
    outputFileName: `desmembre_mrs_${baseName}.xlsx`,
    excelBase64,
  }
}

export function exportMrsExcelFile(result: MrsExtractionResult, fileName = result.outputFileName): void {
  const wb = generateMrsWorkbook(result.allRows, result.desmembreRows, result.headers)
  XLSX.writeFile(wb, fileName)
}
