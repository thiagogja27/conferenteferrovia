import {
  parseNFE,
  extractNcmFromNote,
  verifyChaveCNPJ,
  type NFEData,
} from '@/lib/nfe-parser'
import {
  sanitizeDestinatarioNome,
  formatCNPJ,
  extractCNPJFilial,
} from '@/lib/destinatario-utils'
import {
  extractVagoesFromDocument,
  extractFolderName,
  compareFolderSequence,
  getVagaoNumeralKey,
  TRANSBORDO_VAGAO_COLORS,
  type ExtractedVagao,
} from '@/lib/vagao-utils'
import {
  getDatabaseInstance,
  getOperatorName,
  getSessionId,
  formatDateBR,
  formatTimeBR,
} from '@/lib/firebase-realtime'
import {
  matchTransbordoFromText,
  resolveDestinatarioCadastro,
  resolveTransbordoForDigitacaoNote,
} from '@/lib/cadastros-logisticos-service'
import { getExplicitGuarujaTerminalCode, isUltrafertil, extractTerminalFromDeliveryRule } from '@/lib/terminal-utils'
import { ref, push, onValue, off, query, limitToLast, remove, get } from 'firebase/database'

export interface ConferenceNoteSummary {
  fileName: string
  numero: string
  serie: string
  chave: string
  dataEmissao: string
  emitNome: string
  emitCNPJ: string
  destNome: string
  destCNPJ: string
  produto: string
  produtoNcm?: string
  terminal: string
  transbordo: string
  transbordoCnpj?: string
  retirada?: string
  valorNum: number
  valorFormatted: string
  pesoNum: number
  pesoFormatted: string
  vagoes: { identificador: string; serie?: string; numero?: string; origemDoc?: string }[]
  primaryVagao: string
  allVagoesStr: string
  placa?: string
  motorista?: string
  infCpl?: string
  folderName?: string
  confrontoChaveXDest?: 'IGUAIS' | 'DIVERGENTES' | 'NÃO INFORMADO'
  isDivergentCNPJ?: boolean
  hasMissingLogistics?: boolean
  isAIAjustado?: boolean
  aiCamposAjustados?: string[]
}

export interface VagaoDetailItem {
  vagao: string
  serie?: string
  origemDoc?: string
  isFolder?: boolean
  totalNotas: number
  pesoKg: number
  pesoFormatted: string
  valorTotal: number
  valorFormatted: string
  notas: string[]
}

export interface VagaoTransbordoSummary {
  name: string
  fullName: string
  transbordo: string
  totalVagoes: number
  vagoesList: string[]
  totalNotas: number
  pesoTotalKg: number
  pesoTotalFormatted: string
  valorTotal: number
  valorTotalFormatted: string
  color: string
  isMissing?: boolean
  vagoesDetails: VagaoDetailItem[]
}

export interface VagaoSequenciaSummary {
  ordem: number
  pasta: string
  vagao: string
  transbordo: string
  totalNotas: number
}

export interface ChartCategoryItem {
  name: string
  fullName: string
  value: number
  destNome?: string
  destCNPJ?: string
  color?: string
  hasMultipleBranches?: boolean
  isMissing?: boolean
}

export interface ConferenceDashboardSnapshot {
  id: string
  sessionId: string
  operatorName: string
  operatorEmail?: string
  title?: string
  timestamp: number
  dateFormatted: string
  timeFormatted: string
  
  // KPIs & Agregações Gerais
  totalNotas: number
  totalValor: number
  valorTotal?: number
  valorTotalFormatted: string
  totalPesoKg: number
  pesoTotalKg?: number
  pesoTotalFormatted: string
  totalVagoesUnicos: number
  totalDestinatariosUnicos: number
  totalTerminaisUnicos: number
  totalTransbordosUnicos: number
  totalDivergenciasCNPJ: number
  missingTerminalCount: number
  missingTransbordoCount: number
  missingDestinatarioCount: number
  missingDataCount: number
  isDerivedFromFolders: boolean
  hasFolderDerivedWagons: boolean
  hasDocExtractedWagons: boolean

  // Conjuntos de dados para os Gráficos
  destinatarios: ChartCategoryItem[]
  terminais: ChartCategoryItem[]
  produtos: ChartCategoryItem[]
  transbordos: ChartCategoryItem[]
  vagoesPorTransbordo: VagaoTransbordoSummary[]
  vagoesEmSequencia: VagaoSequenciaSummary[]

  // Lista de todas as notas fiscais resumidas da sessão para drilldown e busca
  notes: ConferenceNoteSummary[]
}

export function buildVagoesEmSequencia(notes: ConferenceNoteSummary[]): VagaoSequenciaSummary[] {
  const wagons = new Map<string, VagaoSequenciaSummary>()

  for (const note of notes) {
    const processedInNote = new Set<string>()
    for (const wagon of note.vagoes || []) {
      const key = getVagaoNumeralKey(wagon.numero || wagon.identificador)
      const folder = note.folderName || note.fileName || 'Pasta não identificada'
      const sequenceKey = `${folder.toLocaleUpperCase()}::${key}`
      if (!key || processedInNote.has(sequenceKey)) continue
      processedInNote.add(sequenceKey)

      const existing = wagons.get(sequenceKey)
      if (existing) {
        existing.totalNotas += 1
        if (
          (!existing.transbordo || existing.transbordo === 'Não Informado') &&
          note.transbordo &&
          note.transbordo !== 'Não Informado'
        ) {
          existing.transbordo = note.transbordo
        }
        continue
      }

      wagons.set(sequenceKey, {
        ordem: 0,
        pasta: folder,
        vagao: wagon.identificador,
        transbordo: note.transbordo || 'Não Informado',
        totalNotas: 1,
      })
    }
  }

  return Array.from(wagons.values())
    .sort((a, b) => compareFolderSequence(a.pasta, b.pasta))
    .map((wagon, index) => ({ ...wagon, ordem: index + 1 }))
}

const STORAGE_KEY_LATEST = 'vlic_latest_conference_dashboard'
const STORAGE_KEY_HISTORY = 'vlic_conference_dashboards_history'
const BROADCAST_CHANNEL_NAME = 'vlic_conference_mirror_channel'

const DEST_BRANCH_COLORS = [
  '#2563eb',
  '#10b981',
  '#f97316',
  '#8b5cf6',
  '#ec4899',
  '#06b6d4',
  '#eab308',
  '#14b8a6',
  '#6366f1',
  '#84cc16',
  '#d946ef',
  '#0284c7',
]

/**
 * Constrói um snapshot completo dos dashboards gerados a partir da lista de notas
 * processadas na sessão do Painel de Conferência.
 */
export function buildConferenceDashboardSnapshot(
  files: any[],
  operatorNameInput?: string,
  logisticsOverridesInput?: Record<string, any>,
  operatorEmailInput?: string,
  sessionIdInput?: string
): ConferenceDashboardSnapshot {
  const operatorName = operatorNameInput || getOperatorName()
  const sessionId = sessionIdInput || getSessionId()
  const now = Date.now()
  const id = 'cdash_' + now + '_' + Math.random().toString(36).substring(2, 7)

  const validFiles = files.filter(
    (f) => f && (f.nfeData !== null || (f.parsedData && f.parsedData !== null) || f.xmlContent)
  )

  const destinatarioGroupCounts: Record<string, number> = {}
  const destinatarioGroupMeta: Record<string, { destNome: string; destCNPJ: string }> = {}
  const destNomeToCnpjsMap = new Map<string, Set<string>>()

  const terminalCount: Record<string, number> = {}
  const produtoCount: Record<string, number> = {}
  const transbordoCount: Record<string, number> = {}

  const transbordoVagoesMap = new Map<
    string,
    Map<
      string,
      {
        identificador: string
        serie?: string
        numero?: string
        origemDoc?: string
        totalNotas: number
        pesoTotal: number
        valorTotal: number
        notas: string[]
      }
    >
  >()

  const allUniqueVagoesGlobal = new Set<string>()
  let hasFolderDerivedWagons = false
  let hasDocExtractedWagons = false

  let totalValorAcumulado = 0
  let totalPesoKgAcumulado = 0
  let totalDivergenciasCNPJ = 0
  let missingTerminalCount = 0
  let missingTransbordoCount = 0
  let missingDestinatarioCount = 0
  let totalNotesWithMissingData = 0

  const notesList: ConferenceNoteSummary[] = []

  validFiles.forEach((f) => {
    let nfe: NFEData | null = f.nfeData || null
    const parsed = f.parsedData || null
    const rawXml = f.xmlContent || f.xmlGerado || ''

    if (!nfe && rawXml) {
      try {
        nfe = parseNFE(rawXml)
      } catch (e) {}
    }

    const numero = nfe?.numero || parsed?.nNF || 'S/N'
    const serie = nfe?.serie || parsed?.serie || '1'
    const chave = nfe?.chaveAcesso || parsed?.chave || 'Sem Chave'
    const dataEmissao = nfe?.dataEmissao || parsed?.dhEmi || 'Não informada'

    let emitNome = 'Não informado'
    if (nfe?.emitente?.nome && nfe.emitente.nome !== 'EMITENTE NÃO IDENTIFICADO') {
      emitNome = nfe.emitente.nome
    } else if (parsed?.emitNome) {
      emitNome = parsed.emitNome
    }
    const emitCNPJ = nfe?.emitente?.cnpj || parsed?.emitCNPJ || ''

    let rawDestNome =
      nfe?.destinatario?.nome && nfe.destinatario.nome !== 'DESTINATÁRIO NÃO IDENTIFICADO'
        ? nfe.destinatario.nome
        : parsed?.destNome && parsed.destNome !== 'DESTINATÁRIO NÃO IDENTIFICADO'
        ? parsed.destNome
        : ''
    let rawDestCnpj = nfe?.destinatario?.cpfCnpj || parsed?.destCNPJ || ''
    const infCpl = nfe?.informacoesComplementares || parsed?.infCpl || rawXml || f.rawSnippet || ''

    let destNome = sanitizeDestinatarioNome(
      rawDestNome,
      rawDestCnpj,
      `${infCpl} ${rawXml} ${f.rawSnippet || ''}`,
      emitNome,
      emitCNPJ
    )

    // Se o destinatário não foi informado separadamente ou é a própria usina/remetente (ex: transferência/filial)
    if ((!destNome || destNome === 'Não informado' || destNome === 'DESTINATÁRIO NÃO IDENTIFICADO') && rawDestCnpj) {
      const cad = resolveDestinatarioCadastro(undefined, rawDestCnpj)
      if (cad?.nome) destNome = cad.nome
    }

    if ((!destNome || destNome === 'Não informado' || destNome === 'DESTINATÁRIO NÃO IDENTIFICADO') && emitNome) {
      destNome = emitNome.toUpperCase()
    }

    if (!rawDestCnpj && emitCNPJ && (destNome === emitNome.toUpperCase() || destNome === emitNome)) {
      rawDestCnpj = emitCNPJ
    }
    const destCNPJ = rawDestCnpj ? formatCNPJ(rawDestCnpj) : ''

    let produto = 'Outros'
    if (nfe?.tipoProduto && nfe.tipoProduto !== 'OUTRO') {
      produto = nfe.tipoProduto
    } else if (parsed?.prodNome) {
      produto = parsed.prodNome
    }
    const produtoNcm = extractNcmFromNote(f)

    const explicitInfCpl = nfe?.informacoesComplementares || parsed?.infCpl || ''
    const explicitTerminal = getExplicitGuarujaTerminalCode(explicitInfCpl)
    let terminal = explicitTerminal || nfe?.terminalEntrega || parsed?.terminalEntrega || 'Não Informado'
    let transbordo = nfe?.transbordo || parsed?.transbordo || 'Não Informado'
    const retirada = parsed?.retirada || ''
    const fullDocText = explicitInfCpl

    if (terminal === 'Não Informado' || !terminal) {
      const deliveryRuleTerminal = extractTerminalFromDeliveryRule(fullDocText)
      if (deliveryRuleTerminal) {
        terminal = deliveryRuleTerminal
      }
    }

    // Se o terminal capturado foi UBERABA / TIUB, corrigir para transbordo
    if (/UBERABA|TIUB/i.test(terminal)) {
      if (transbordo === 'Não Informado' || !transbordo) {
        transbordo = 'UBERABA'
      }
      terminal = 'Não Informado'
    } else if (/ATT\s*ARMAZENAGEM|FERNAND[OÓ]POLIS/i.test(terminal)) {
      if (transbordo === 'Não Informado' || !transbordo) {
        transbordo = 'FERNANDOPOLIS'
      }
      terminal = 'Não Informado'
    }

    // Se o transbordo for inválido e o terminal estiver vazio, buscar mecanicamente
    if (/^TEAG\b|^TEG\b|^TES\b|^CLI\b|^TGG\b|^TIPLAM\b|^BTP\b|\bULTRAFERTIL\b|\bULTRAF[EÉ]RTIL\b|SANTOS|GUARUJ[AÁ]/i.test(transbordo)) {
      if (terminal === 'Não Informado' || !terminal) {
        const deliveryRuleTerminal = extractTerminalFromDeliveryRule(fullDocText)
        if (deliveryRuleTerminal) {
          terminal = deliveryRuleTerminal
        }
      }
      transbordo = 'Não Informado'
    }

    // Validação prioritária de transbordos cadastrados (Pradópolis, Pederneiras, Fernandópolis, etc.)
    const combinedTransbordoSync = `${infCpl} ${rawXml} ${f.rawSnippet || ""} ${nfe?.emitente?.nome || ""} ${nfe?.emitente?.cidade || ""} ${destNome || ""}`.toUpperCase()
    if (transbordo === 'Não Informado' || !transbordo || /^TEAG\b|^TEG\b|^TES\b|^CLI\b|^TGG\b|^TIPLAM\b|^BTP\b|SANTOS|GUARUJ[AÁ]/i.test(transbordo)) {
      const catalogTransMatch = matchTransbordoFromText(combinedTransbordoSync)
      if (catalogTransMatch) transbordo = catalogTransMatch
      else if (/PRADOPOLIS|PRADÓPOLIS|SAO MARTINHO|SÃO MARTINHO/i.test(combinedTransbordoSync)) transbordo = 'PRADOPOLIS'
      else if (/PEDERNEIRAS/i.test(combinedTransbordoSync)) transbordo = 'PEDERNEIRAS'
      else if (/FERNANDOPOLIS|FERNANDÓPOLIS|ATT\s*ARMAZENAGEM|72\.?451\.?917\/?0016-?08/i.test(combinedTransbordoSync)) transbordo = 'FERNANDOPOLIS'
      else if (/ITURAMA/i.test(combinedTransbordoSync)) transbordo = 'ITURAMA'
      else if (/UBERABA|TIUB/i.test(combinedTransbordoSync)) transbordo = 'UBERABA'
      else if (/GUARA|GUARÁ/i.test(combinedTransbordoSync)) transbordo = 'GUARA'
      else if (/ALTO\s*TAQUARI/i.test(combinedTransbordoSync)) transbordo = 'ALTO TAQUARI'
      else if (/RONDONOPOLIS|RONDONÓPOLIS/i.test(combinedTransbordoSync)) transbordo = 'RONDONOPOLIS'
      else if (/RIO\s*VERDE/i.test(combinedTransbordoSync)) transbordo = 'RIO VERDE'
      else if (/ARAGUARI/i.test(combinedTransbordoSync)) transbordo = 'ARAGUARI'
      else if (/UBERLANDIA|UBERLÂNDIA/i.test(combinedTransbordoSync)) transbordo = 'UBERLANDIA'
      else if (/SAO\s*SIMAO|SÃO\s*SIMÃO/i.test(combinedTransbordoSync)) transbordo = 'SAO SIMAO'
      else if (/CHAPADAO\s*DO\s*SUL|CHAPADÃO\s*DO\s*SUL/i.test(combinedTransbordoSync)) transbordo = 'CHAPADAO DO SUL'
      else if (/INOCENCIA|INOCÊNCIA/i.test(combinedTransbordoSync)) transbordo = 'INOCENCIA'
      else if (/ITIQUIRA/i.test(combinedTransbordoSync)) transbordo = 'ITIQUIRA'
      else if (/ALTO\s*ARAGUAIA|ARAGUAIA/i.test(combinedTransbordoSync)) transbordo = 'ALTO ARAGUAIA'
      else if (/SANTA\s*ADELIA|SANTA\s*ADÉLIA/i.test(combinedTransbordoSync)) transbordo = 'SANTA ADELIA'
    }

    if (logisticsOverridesInput && chave && logisticsOverridesInput[chave]) {
      const ov = logisticsOverridesInput[chave]
      // Terminal é 100% mecânico e não é sobrescrito pela IA
      if (ov.transbordo) transbordo = ov.transbordo
      if (ov.destinatario) destNome = ov.destinatario
    }

    const registeredTransbordo = resolveTransbordoForDigitacaoNote({
      transbordo,
      nfeData: nfe,
      parsedData: parsed,
      infCpl,
      rawSnippet: f.rawSnippet,
      xmlContent: rawXml,
    })
    if (registeredTransbordo) transbordo = registeredTransbordo.nome

    let valorNum = 0
    if (nfe?.impostos?.valorTotal) {
      valorNum = nfe.impostos.valorTotal
    } else if (parsed?.vNF) {
      const parsedVal = parseFloat(String(parsed.vNF).replace(/\./g, '').replace(',', '.'))
      valorNum = isNaN(parsedVal) ? 0 : parsedVal
    }

    let pesoNum = 0
    if (nfe?.transportador?.pesoBruto) {
      pesoNum = nfe.transportador.pesoBruto
    } else if (nfe?.transportador?.pesoLiquido) {
      pesoNum = nfe.transportador.pesoLiquido
    } else if (parsed?.transpPesoB) {
      const parsedPeso = parseFloat(String(parsed.transpPesoB).replace(/\./g, '').replace(',', '.'))
      pesoNum = isNaN(parsedPeso) ? 0 : parsedPeso
    }

    totalValorAcumulado += valorNum
    totalPesoKgAcumulado += pesoNum

    const placa = nfe?.transportador?.placaVeiculo || ''

    let vagoes: ExtractedVagao[] = extractVagoesFromDocument({
      text: `${f.fileName || ''} ${f.rawSnippet || ''}`,
      xmlContent: f.xmlContent || f.xmlGerado,
      placa,
      rawSnippet: f.rawSnippet,
      infCpl,
    })

    const folderName = extractFolderName(f)
    if (vagoes.length === 0 && folderName) {
      const vagoesFromFolder = extractVagoesFromDocument({ text: folderName })
      if (vagoesFromFolder.length > 0) {
        vagoes = vagoesFromFolder
      } else {
        vagoes = [
          {
            identificador: folderName,
            serie: 'PASTA',
            numero: folderName,
            origemDoc: 'PASTA_INPUT',
          },
        ]
      }
    }

    const primaryVagao = vagoes.length > 0 ? vagoes[0].identificador : ''
    const allVagoesStr = vagoes.map((v) => v.identificador).join(', ')

    // Validação Chave x CNPJ Destinatário
    let isDivergentCNPJ = false
    let confrontoChaveXDest: 'IGUAIS' | 'DIVERGENTES' | 'NÃO INFORMADO' = 'NÃO INFORMADO'
    if (chave && emitCNPJ && rawDestCnpj) {
      const vCNPJ = verifyChaveCNPJ(chave, emitCNPJ, rawDestCnpj)
      confrontoChaveXDest = vCNPJ.confrontoChaveXDest
      if (confrontoChaveXDest === 'DIVERGENTES') {
        isDivergentCNPJ = true
        totalDivergenciasCNPJ++
      }
    }

    const hasMissingLogistics =
      terminal === 'Não Informado' ||
      transbordo === 'Não Informado' ||
      destNome === 'Não informado' ||
      destNome === 'DESTINATÁRIO NÃO IDENTIFICADO' ||
      destNome.startsWith('DESTINATÁRIO (')

    if (terminal === 'Não Informado') missingTerminalCount++
    if (transbordo === 'Não Informado') missingTransbordoCount++
    if (
      destNome === 'Não informado' ||
      destNome === 'DESTINATÁRIO NÃO IDENTIFICADO' ||
      destNome.startsWith('DESTINATÁRIO (')
    ) {
      missingDestinatarioCount++
    }
    if (hasMissingLogistics) {
      totalNotesWithMissingData++
    }

    // Vagões por Transbordo
    const transKey = transbordo
    if (vagoes && vagoes.length > 0) {
      if (!transbordoVagoesMap.has(transKey)) {
        transbordoVagoesMap.set(transKey, new Map())
      }
      const vagoesMapForTransbordo = transbordoVagoesMap.get(transKey)!
      const processedVagKeysInNote = new Set<string>()

      vagoes.forEach((vag) => {
        if (vag.origemDoc === 'PASTA_INPUT') {
          hasFolderDerivedWagons = true
        } else {
          hasDocExtractedWagons = true
        }

        const numKey = getVagaoNumeralKey(vag.numero || vag.identificador)
        if (!numKey || processedVagKeysInNote.has(numKey)) return
        processedVagKeysInNote.add(numKey)
        allUniqueVagoesGlobal.add(numKey)

        if (!vagoesMapForTransbordo.has(numKey)) {
          vagoesMapForTransbordo.set(numKey, {
            identificador: vag.identificador,
            serie: vag.serie,
            numero: vag.numero,
            origemDoc: vag.origemDoc,
            totalNotas: 0,
            pesoTotal: 0,
            valorTotal: 0,
            notas: [],
          })
        }
        const entry = vagoesMapForTransbordo.get(numKey)!
        if (vag.serie && vag.serie !== 'PASTA' && (!entry.serie || entry.serie.length < vag.serie.length)) {
          entry.identificador = vag.identificador
          entry.serie = vag.serie
          entry.origemDoc = vag.origemDoc
        }
        entry.totalNotas += 1
        entry.pesoTotal += pesoNum
        entry.valorTotal += valorNum
        if (numero && numero !== 'S/N' && !entry.notas.includes(numero)) {
          entry.notas.push(numero)
        }
      })
    }

    // Destinatário
    const destGroupKey = destCNPJ ? `${destNome}###${destCNPJ}` : destNome
    destinatarioGroupCounts[destGroupKey] = (destinatarioGroupCounts[destGroupKey] || 0) + 1
    destinatarioGroupMeta[destGroupKey] = { destNome, destCNPJ }
    if (!destNomeToCnpjsMap.has(destNome)) {
      destNomeToCnpjsMap.set(destNome, new Set())
    }
    if (destCNPJ) {
      destNomeToCnpjsMap.get(destNome)!.add(destCNPJ)
    }

    // Terminal
    terminalCount[terminal] = (terminalCount[terminal] || 0) + 1

    // Produto
    produtoCount[produto] = (produtoCount[produto] || 0) + 1

    // Transbordo
    transbordoCount[transKey] = (transbordoCount[transKey] || 0) + 1

    notesList.push({
      fileName: f.fileName || 'Nota Fiscal',
      numero,
      serie,
      chave,
      dataEmissao,
      emitNome,
      emitCNPJ,
      destNome,
      destCNPJ,
      produto,
      produtoNcm,
      terminal,
      transbordo,
      transbordoCnpj: registeredTransbordo?.cnpj || '',
      retirada,
      valorNum,
      valorFormatted:
        valorNum > 0
          ? `R$ ${valorNum.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
          : '-',
      pesoNum,
      pesoFormatted: pesoNum > 0 ? `${pesoNum.toLocaleString('pt-BR')} kg` : '-',
      vagoes: vagoes.map((v) => ({
        identificador: v.identificador,
        serie: v.serie,
        numero: v.numero,
        origemDoc: v.origemDoc,
      })),
      primaryVagao,
      allVagoesStr,
      placa,
      infCpl: infCpl.substring(0, 300),
      folderName: folderName || f.fileName || 'Pasta não identificada',
      confrontoChaveXDest,
      isDivergentCNPJ,
      hasMissingLogistics,
    })
  })

  // Monta dados dos gráficos
  const destCnpjColorIndexMap = new Map<string, number>()
  destNomeToCnpjsMap.forEach((cnpjs, nome) => {
    Array.from(cnpjs).forEach((cnpj, idx) => {
      destCnpjColorIndexMap.set(`${nome}###${cnpj}`, idx)
    })
  })

  const destinatariosChartData: ChartCategoryItem[] = Object.entries(destinatarioGroupCounts)
    .map(([groupKey, value]) => {
      const meta = destinatarioGroupMeta[groupKey] || { destNome: groupKey, destCNPJ: '' }
      const { destNome, destCNPJ } = meta
      const cnpjsForThisNome = destNomeToCnpjsMap.get(destNome)
      const hasMultipleBranches = !!(cnpjsForThisNome && cnpjsForThisNome.size > 1)
      const isMissing =
        destNome === 'Não Informado' ||
        destNome === 'Não informado' ||
        destNome === 'DESTINATÁRIO NÃO IDENTIFICADO' ||
        destNome.startsWith('DESTINATÁRIO (')

      let displayName = destNome
      if (hasMultipleBranches && destCNPJ) {
        const filialShort = extractCNPJFilial(destCNPJ)
        const baseTrunc = destNome.length > 20 ? destNome.substring(0, 18) + '...' : destNome
        displayName = `${baseTrunc} (${filialShort})`
      } else if (destNome.length > 30) {
        displayName = destNome.substring(0, 28) + '...'
      }

      let barColor = '#2563eb'
      if (isMissing) {
        barColor = '#f59e0b'
      } else if (hasMultipleBranches && destCNPJ) {
        const colorIdx = destCnpjColorIndexMap.get(groupKey) ?? 0
        barColor = DEST_BRANCH_COLORS[colorIdx % DEST_BRANCH_COLORS.length]
      }

      return {
        name: displayName,
        fullName: destCNPJ ? `${destNome} (CNPJ: ${destCNPJ})` : destNome,
        destNome,
        destCNPJ,
        value,
        color: barColor,
        hasMultipleBranches,
        isMissing,
      }
    })
    .sort((a, b) => b.value - a.value)
    .slice(0, 12)

  const toChartData = (counts: Record<string, number>): ChartCategoryItem[] =>
    Object.entries(counts)
      .map(([name, value]) => ({
        name: name.length > 30 ? name.substring(0, 28) + '...' : name,
        fullName: name,
        value,
        isMissing:
          name === 'Não Informado' ||
          name === 'Não informado' ||
          name === 'TRANSBORDO NÃO INFORMADO',
      }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 12)

  const vagoesPorTransbordo: VagaoTransbordoSummary[] = Array.from(transbordoVagoesMap.entries())
    .map(([transbordo, vagoesMap], index) => {
      const vagoesEntries = Array.from(vagoesMap.values())
      const totalVagoes = vagoesEntries.length
      const vagoesList = vagoesEntries.map((v) => v.identificador)
      let pesoTotalKg = 0
      let valorTotal = 0
      let totalNotas = 0

      vagoesEntries.forEach((e) => {
        pesoTotalKg += e.pesoTotal
        valorTotal += e.valorTotal
        totalNotas += e.totalNotas
      })

      const isMissing =
        transbordo === 'Não Informado' ||
        transbordo === 'Não informado' ||
        transbordo === 'TRANSBORDO NÃO INFORMADO'
      const color = isMissing ? '#f59e0b' : TRANSBORDO_VAGAO_COLORS[index % TRANSBORDO_VAGAO_COLORS.length]

      return {
        name: transbordo.length > 25 ? transbordo.substring(0, 23) + '...' : transbordo,
        fullName: transbordo,
        transbordo,
        totalVagoes,
        vagoesList,
        totalNotas,
        pesoTotalKg,
        pesoTotalFormatted: pesoTotalKg > 0 ? `${pesoTotalKg.toLocaleString('pt-BR')} kg` : '-',
        valorTotal,
        valorTotalFormatted:
          valorTotal > 0
            ? `R$ ${valorTotal.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
            : '-',
        color,
        isMissing,
        vagoesDetails: vagoesEntries.map((entry) => ({
          vagao: entry.identificador,
          serie: entry.serie,
          origemDoc: entry.origemDoc,
          isFolder: entry.origemDoc === 'PASTA_INPUT',
          totalNotas: entry.totalNotas,
          pesoKg: entry.pesoTotal,
          pesoFormatted: entry.pesoTotal > 0 ? `${entry.pesoTotal.toLocaleString('pt-BR')} kg` : '-',
          valorTotal: entry.valorTotal,
          valorFormatted:
            entry.valorTotal > 0
              ? `R$ ${entry.valorTotal.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
              : '-',
          notas: entry.notas,
        })),
      }
    })
    .filter((t) => t.totalVagoes > 0)
    .sort((a, b) => b.totalVagoes - a.totalVagoes)

  return {
    id,
    sessionId,
    operatorName,
    operatorEmail: operatorEmailInput || '',
    title: `Conferência Fiscal - ${validFiles.length} nota(s)`,
    timestamp: now,
    dateFormatted: formatDateBR(now),
    timeFormatted: formatTimeBR(now),
    totalNotas: validFiles.length,
    totalValor: totalValorAcumulado,
    valorTotalFormatted:
      totalValorAcumulado > 0
        ? `R$ ${totalValorAcumulado.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
        : 'R$ 0,00',
    totalPesoKg: totalPesoKgAcumulado,
    pesoTotalFormatted: totalPesoKgAcumulado > 0 ? `${totalPesoKgAcumulado.toLocaleString('pt-BR')} kg` : '0 kg',
    totalVagoesUnicos: allUniqueVagoesGlobal.size,
    totalDestinatariosUnicos: Object.keys(destinatarioGroupCounts).length,
    totalTerminaisUnicos: Object.keys(terminalCount).length,
    totalTransbordosUnicos: Object.keys(transbordoCount).length,
    totalDivergenciasCNPJ,
    missingTerminalCount,
    missingTransbordoCount,
    missingDestinatarioCount,
    missingDataCount: totalNotesWithMissingData,
    isDerivedFromFolders: hasFolderDerivedWagons && !hasDocExtractedWagons,
    hasFolderDerivedWagons,
    hasDocExtractedWagons,
    destinatarios: destinatariosChartData,
    terminais: toChartData(terminalCount),
    produtos: toChartData(produtoCount),
    transbordos: toChartData(transbordoCount),
    vagoesPorTransbordo,
    vagoesEmSequencia: buildVagoesEmSequencia(notesList),
    notes: notesList,
  }
}

// -------------------------------------------------------------
// Sincronização Local & Firebase
// -------------------------------------------------------------

export function sanitizeSnapshot(data: any): ConferenceDashboardSnapshot | null {
  if (!data || typeof data !== 'object') return null
  if (data.id?.startsWith('demo_') || data.id?.includes('demo')) return null

  const notesList: ConferenceNoteSummary[] = Array.isArray(data.notes)
    ? data.notes.map((n: any) => ({
        fileName: n?.fileName || 'Nota Fiscal',
        chave: n?.chave || '',
        numero: n?.numero || '',
        serie: n?.serie || '',
        dataEmissao: n?.dataEmissao || '',
        emitNome: n?.emitNome || '',
        emitCNPJ: n?.emitCNPJ || '',
        destNome: n?.destNome || '',
        destCNPJ: n?.destCNPJ || '',
        produto: n?.produto || '',
        terminal: n?.terminal || '',
        transbordo: n?.transbordo || '',
        transbordoCnpj: n?.transbordoCnpj || '',
        infCpl: n?.infCpl || '',
        vagoes: Array.isArray(n?.vagoes) ? n.vagoes : [],
        folderName: n?.folderName || n?.fileName || 'Pasta não identificada',
        primaryVagao: n?.primaryVagao || '',
        allVagoesStr: n?.allVagoesStr || '',
        pesoNum: Number(n?.pesoNum) || 0,
        pesoFormatted: n?.pesoFormatted || '0 kg',
        valorNum: Number(n?.valorNum) || 0,
        valorFormatted: n?.valorFormatted || 'R$ 0,00',
        confrontoChaveXDest: n?.confrontoChaveXDest || '',
        isDivergentCNPJ: Boolean(n?.isDivergentCNPJ),
        placa: n?.placa || '',
        isDerivedFromFolder: Boolean(n?.isDerivedFromFolder),
      }))
    : []

  const vagoesPorTransbordo: VagaoTransbordoSummary[] = Array.isArray(data.vagoesPorTransbordo)
    ? data.vagoesPorTransbordo.map((v: any) => ({
        fullName: v?.fullName || '',
        name: v?.name || '',
        totalVagoes: Number(v?.totalVagoes) || 0,
        vagoesList: Array.isArray(v?.vagoesList) ? v.vagoesList : [],
        totalNotas: Number(v?.totalNotas) || 0,
        pesoTotalKg: Number(v?.pesoTotalKg) || 0,
        pesoTotalFormatted: v?.pesoTotalFormatted || '0 kg',
        valorTotal: Number(v?.valorTotal) || 0,
        valorTotalFormatted: v?.valorTotalFormatted || 'R$ 0,00',
        color: v?.color || '#f59e0b',
      }))
    : []

  return {
    id: data.id || `snap_${Date.now()}`,
    sessionId: data.sessionId || `session_${Date.now()}`,
    timestamp: Number(data.timestamp) || Date.now(),
    dateFormatted: data.dateFormatted || '',
    timeFormatted: data.timeFormatted || '',
    operatorName: data.operatorName || 'Operador',
    operatorEmail: data.operatorEmail || '',
    title: data.title || '',
    totalNotas: Number(data.totalNotas) || notesList.length,
    totalPesoKg: Number(data.totalPesoKg || data.pesoTotalKg) || 0,
    pesoTotalKg: Number(data.totalPesoKg || data.pesoTotalKg) || 0,
    pesoTotalFormatted: data.pesoTotalFormatted || '0 kg',
    totalValor: Number(data.totalValor || data.valorTotal) || 0,
    valorTotal: Number(data.totalValor || data.valorTotal) || 0,
    valorTotalFormatted: data.valorTotalFormatted || 'R$ 0,00',
    totalVagoesUnicos: Number(data.totalVagoesUnicos) || 0,
    totalDestinatariosUnicos: Number(data.totalDestinatariosUnicos) || (Array.isArray(data.destinatarios) ? data.destinatarios.length : 0),
    totalTerminaisUnicos: Number(data.totalTerminaisUnicos) || (Array.isArray(data.terminais) ? data.terminais.length : 0),
    totalTransbordosUnicos: Number(data.totalTransbordosUnicos) || (Array.isArray(data.transbordos) ? data.transbordos.length : 0),
    totalDivergenciasCNPJ: Number(data.totalDivergenciasCNPJ) || 0,
    missingDestinatarioCount: Number(data.missingDestinatarioCount) || 0,
    missingTerminalCount: Number(data.missingTerminalCount) || 0,
    missingTransbordoCount: Number(data.missingTransbordoCount) || 0,
    missingDataCount: Number(data.missingDataCount) || 0,
    isDerivedFromFolders: Boolean(data.isDerivedFromFolders),
    hasFolderDerivedWagons: Boolean(data.hasFolderDerivedWagons),
    hasDocExtractedWagons: Boolean(data.hasDocExtractedWagons),
    destinatarios: Array.isArray(data.destinatarios) ? data.destinatarios : [],
    terminais: Array.isArray(data.terminais) ? data.terminais : [],
    produtos: Array.isArray(data.produtos) ? data.produtos : [],
    transbordos: Array.isArray(data.transbordos) ? data.transbordos : [],
    vagoesPorTransbordo,
    vagoesEmSequencia: buildVagoesEmSequencia(notesList),
    notes: notesList,
  }
}

function getStoredLatestSnapshot(): ConferenceDashboardSnapshot | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = localStorage.getItem(STORAGE_KEY_LATEST)
    if (raw) {
      const parsed = JSON.parse(raw)
      const sanitized = sanitizeSnapshot(parsed)
      if (sanitized) {
        return sanitized
      } else {
        localStorage.removeItem(STORAGE_KEY_LATEST)
      }
    }
  } catch (e) {
    console.warn('Erro ao ler último snapshot de dashboard:', e)
  }
  return null
}

function getStoredHistory(): ConferenceDashboardSnapshot[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = localStorage.getItem(STORAGE_KEY_HISTORY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        const real: ConferenceDashboardSnapshot[] = parsed
          .map((item) => sanitizeSnapshot(item))
          .filter((item): item is ConferenceDashboardSnapshot => item !== null)
        if (real.length !== parsed.length) {
          localStorage.setItem(STORAGE_KEY_HISTORY, JSON.stringify(real))
        }
        return real
      }
    }
  } catch (e) {
    console.warn('Erro ao ler histórico de dashboards:', e)
  }
  return []
}

// Canal de comunicação cross-tab nativo
let broadcastChannel: BroadcastChannel | null = null
if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
  try {
    broadcastChannel = new BroadcastChannel(BROADCAST_CHANNEL_NAME)
  } catch (e) {
    console.warn('BroadcastChannel não suportado no ambiente:', e)
  }
}

let latestListeners: ((snap: ConferenceDashboardSnapshot | null) => void)[] = []
let historyListeners: ((history: ConferenceDashboardSnapshot[]) => void)[] = []

let activeConferenceSnapshotId: string | null = null

export function resetActiveConferenceSnapshotId(): void {
  activeConferenceSnapshotId = null
}

export function getActiveConferenceSnapshotId(): string | null {
  return activeConferenceSnapshotId
}

/**
 * Publica um novo snapshot gerado no Painel de Conferência para ser espelhado em tempo real
 */
export async function publishConferenceDashboard(
  _snapshot: ConferenceDashboardSnapshot,
  _isManualSync?: boolean
): Promise<void> {
  activeConferenceSnapshotId = _snapshot.id || null
  latestListeners.forEach((cb) => cb(null))
  historyListeners.forEach((cb) => cb([]))
  if (broadcastChannel) {
    try {
      broadcastChannel.postMessage({ type: 'DASHBOARD_DELETED', clearedAll: true, history: [] })
    } catch (e) {}
  }
}

/**
 * Escuta em tempo real o último dashboard gerado no Painel de Conferência (Espelho Ao Vivo)
 */
export function subscribeToLatestConferenceDashboard(
  callback: (snapshot: ConferenceDashboardSnapshot | null) => void
): () => void {
  latestListeners.push(callback)
  
  // Dispara valor imediato salvo local
  const current = getStoredLatestSnapshot()
  callback(current)

  // Escuta BroadcastChannel para atualizações de outras abas
  const handleMessage = (event: MessageEvent) => {
    if (event.data?.type === 'DASHBOARD_UPDATED' && event.data.snapshot) {
      const sanitized = sanitizeSnapshot(event.data.snapshot)
      if (sanitized) {
        callback(sanitized)
      }
    } else if (event.data?.type === 'DASHBOARD_DELETED') {
      const current = getStoredLatestSnapshot()
      callback(current)
    }
  }
  if (broadcastChannel) {
    broadcastChannel.addEventListener('message', handleMessage)
  }

  // Escuta Firebase Realtime Database
  const db = getDatabaseInstance()
  let unsubFirebase: (() => void) | null = null

  if (db) {
    try {
      const latestRef = ref(db, 'vlic_telemetry/latest_conference_dashboard')
      unsubFirebase = onValue(
        latestRef,
        (snap) => {
          if (snap.exists()) {
            const data = snap.val()
            const sanitized = sanitizeSnapshot(data)
            callback(sanitized)
          } else {
            callback(null)
          }
        },
        (err) => {
          console.warn('Erro ao escutar latest_conference_dashboard no Firebase:', err)
        }
      )
    } catch (e) {}
  }

  return () => {
    latestListeners = latestListeners.filter((cb) => cb !== callback)
    if (broadcastChannel) {
      broadcastChannel.removeEventListener('message', handleMessage)
    }
    if (unsubFirebase) {
      unsubFirebase()
    }
  }
}

/**
 * Escuta o histórico de todos os dashboards gerados para permitir consultas passadas (apenas dados reais)
 */
export function subscribeToConferenceDashboardHistory(
  callback: (history: ConferenceDashboardSnapshot[]) => void,
  limitCount: number = 50
): () => void {
  historyListeners.push(callback)

  // Dispara histórico local imediato (somente conferências reais)
  const localHist = getStoredHistory()
  callback(localHist)

  // Escuta BroadcastChannel
  const handleMessage = (event: MessageEvent) => {
    if (event.data?.type === 'DASHBOARD_UPDATED' && Array.isArray(event.data.history)) {
      const realHistory: ConferenceDashboardSnapshot[] = event.data.history
        .map((item: any) => sanitizeSnapshot(item))
        .filter((item: any): item is ConferenceDashboardSnapshot => item !== null)
      callback(realHistory)
    } else if (event.data?.type === 'DASHBOARD_DELETED') {
      const realHistory = getStoredHistory()
      callback(realHistory)
    }
  }
  if (broadcastChannel) {
    broadcastChannel.addEventListener('message', handleMessage)
  }

  // Escuta Firebase
  const db = getDatabaseInstance()
  let unsubFirebase: (() => void) | null = null

  if (db) {
    try {
      const historyQuery = query(ref(db, 'vlic_telemetry/conference_dashboards'), limitToLast(limitCount))
      unsubFirebase = onValue(
        historyQuery,
        (snap) => {
          if (!snap.exists()) {
            callback([])
            return
          }
          const val = snap.val()
          if (!val || typeof val !== 'object') {
            callback([])
            return
          }
          const list: ConferenceDashboardSnapshot[] = Object.keys(val)
            .map((k) => sanitizeSnapshot(val[k]))
            .filter((item): item is ConferenceDashboardSnapshot => item !== null)
          list.sort((a, b) => b.timestamp - a.timestamp)
          callback(list)
        },
        (err) => {
          console.warn('Erro ao ler histórico de dashboards no Firebase:', err)
          callback(getStoredHistory())
        }
      )
    } catch (e) {}
  }

  return () => {
    historyListeners = historyListeners.filter((cb) => cb !== callback)
    if (broadcastChannel) {
      broadcastChannel.removeEventListener('message', handleMessage)
    }
    if (unsubFirebase) {
      unsubFirebase()
    }
  }
}

/**
 * Remove uma sessão histórica específica de conferência
 */
export async function deleteConferenceDashboardSession(id: string): Promise<void> {
  // 1. Atualiza histórico local
  const currentHistory = getStoredHistory().filter((item) => item.id !== id)
  if (typeof window !== 'undefined') {
    localStorage.setItem(STORAGE_KEY_HISTORY, JSON.stringify(currentHistory))
  }
  historyListeners.forEach((cb) => cb(currentHistory))

  // 2. Se a sessão excluída for a que estava projetada ao vivo, limpa o espelho ao vivo também
  const latest = getStoredLatestSnapshot()
  let wasLatest = false
  if (latest && latest.id === id) {
    wasLatest = true
    if (typeof window !== 'undefined') {
      localStorage.removeItem(STORAGE_KEY_LATEST)
    }
    latestListeners.forEach((cb) => cb(null))
  }

  // 3. Notifica outras abas via BroadcastChannel
  if (broadcastChannel) {
    try {
      broadcastChannel.postMessage({
        type: 'DASHBOARD_DELETED',
        deletedId: id,
        wasLatest,
        history: currentHistory,
      })
    } catch (e) {}
  }

  // 4. Remove do Firebase Realtime Database
  const db = getDatabaseInstance()
  if (db) {
    try {
      const itemRef = ref(db, `vlic_telemetry/conference_dashboards/${id}`)
      await remove(itemRef)

      // Se o latest no banco tiver este mesmo id, remove também
      const latestRef = ref(db, 'vlic_telemetry/latest_conference_dashboard')
      const latestSnap = await get(latestRef)
      if (latestSnap.exists()) {
        const val = latestSnap.val()
        if (val?.id === id) {
          await remove(latestRef)
        }
      }
    } catch (e) {
      console.warn('Erro ao remover sessão no Firebase:', e)
    }
  }
}

/**
 * Remove o espelho ao vivo atualmente projetado no Monitor Realtime
 */
export async function deleteLiveConferenceDashboard(): Promise<void> {
  const latest = getStoredLatestSnapshot()
  const latestId = latest?.id

  // 1. Limpa espelho local
  if (typeof window !== 'undefined') {
    localStorage.removeItem(STORAGE_KEY_LATEST)
  }
  latestListeners.forEach((cb) => cb(null))

  // 2. Se o espelho também estava no histórico, remove-o
  let updatedHistory = getStoredHistory()
  if (latestId) {
    updatedHistory = updatedHistory.filter((item) => item.id !== latestId)
    if (typeof window !== 'undefined') {
      localStorage.setItem(STORAGE_KEY_HISTORY, JSON.stringify(updatedHistory))
    }
    historyListeners.forEach((cb) => cb(updatedHistory))
  }

  // 3. Transmite via BroadcastChannel
  if (broadcastChannel) {
    try {
      broadcastChannel.postMessage({
        type: 'DASHBOARD_DELETED',
        deletedId: latestId,
        wasLatest: true,
        history: updatedHistory,
      })
    } catch (e) {}
  }

  // 4. Remove do Firebase
  const db = getDatabaseInstance()
  if (db) {
    try {
      const latestRef = ref(db, 'vlic_telemetry/latest_conference_dashboard')
      await remove(latestRef)
      if (latestId) {
        await remove(ref(db, `vlic_telemetry/conference_dashboards/${latestId}`))
      }
    } catch (e) {
      console.warn('Erro ao remover espelho ao vivo no Firebase:', e)
    }
  }
}

/**
 * Limpa todo o histórico de sessões e o espelho ao vivo
 */
export async function clearConferenceDashboardHistory(): Promise<void> {
  if (typeof window !== 'undefined') {
    localStorage.removeItem(STORAGE_KEY_HISTORY)
    localStorage.removeItem(STORAGE_KEY_LATEST)
  }
  historyListeners.forEach((cb) => cb([]))
  latestListeners.forEach((cb) => cb(null))

  if (broadcastChannel) {
    try {
      broadcastChannel.postMessage({
        type: 'DASHBOARD_DELETED',
        clearedAll: true,
        history: [],
      })
    } catch (e) {}
  }

  const db = getDatabaseInstance()
  if (!db) throw new Error('Firebase Realtime Database indisponível para limpar o histórico de conferências.')
  await Promise.all([
    remove(ref(db, 'vlic_telemetry/conference_dashboards')),
    remove(ref(db, 'vlic_telemetry/latest_conference_dashboard')),
  ])
}
