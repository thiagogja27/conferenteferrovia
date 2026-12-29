/**
 * Utilitários de detecção de desmembres a partir das notas inputadas.
 *
 * Regra (a mesma dos Resumos VLI/Rumo, aplicada às notas): a pasta de cada nota tem o nome
 * da placa do vagão. Um vagão cujas notas possuem destinatários diferentes é um desmembre.
 */

export type FerroviaDetectada = 'VLI' | 'RUMO' | 'OUTRA'
export type FerroviaComposicao = 'RUMO' | 'VLI' | 'MRS' | ''

// Prefixos de série de vagões operados pela Rumo (Malha Norte/Sul/Paulista/Oeste).
const RUMO_WAGON_PREFIXES = [
  'HPT', 'HTT', 'HPE', 'HFT', 'TDT', 'FCT', 'ACT', 'GDT', 'PRD',
  'FHD', 'HAD', 'HND', 'HSD', 'TSD', 'TCB', 'GHT', 'TPT',
]

export function detectFerroviaByPlate(rawPlate?: string | null): 'VLI' | 'RUMO' | null {
  const clean = (rawPlate || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (!clean) return null
  // A normalização do Resumo VLI usa o prefixo HFE (série da Ferrovia Centro-Atlântica/VLI).
  if (clean.startsWith('HFE')) return 'VLI'
  if (RUMO_WAGON_PREFIXES.some((prefix) => clean.startsWith(prefix))) return 'RUMO'
  return null
}

export function detectFerroviaByText(text?: string): 'VLI' | 'RUMO' | null {
  if (!text) return null
  const hasVli = /(?:^|[^A-Z])VLI(?:[^A-Z]|$)|VLI\s+MULTIMODAL|FERROVIA\s+CENTRO[\s-]*ATL[AÂ]NTICA|<VLI[\s>]/i.test(text)
  const hasRumo = /(?:^|[^A-Z])RUMO(?:[^A-Z]|$)|MALHA\s+(?:NORTE|PAULISTA|SUL|OESTE)/i.test(text)
  if (hasVli && !hasRumo) return 'VLI'
  if (hasRumo && !hasVli) return 'RUMO'
  return null
}

export interface DesmembreCandidateItem {
  vagaoKey: string
  pasta: string
  pastaVagao: string
  ferrovia: FerroviaDetectada
  /** CNPJ/CPF do destinatário (somente dígitos), resolvido como no Dashboard principal. */
  recipienteCnpj?: string
  /** Nome do destinatário normalizado, resolvido como no Dashboard principal. */
  recipienteNome?: string
  /** Compatibilidade com chaves legadas 'cnpj:...' / 'nome:...'. */
  recipienteKey?: string
  recipienteAliases?: string[]
}

const CNPJ_KEY_PREFIX = 'cnpj:'
const NOME_KEY_PREFIX = 'nome:'

const LABEL_KEYS = new Set([
  'NAO INFORMADO',
  'NAO INFORMADA',
  'DESTINATARIO NAO IDENTIFICADO',
  'CNPJ NAO CADASTRADO',
  'NAO ENCONTRADO NA NOTA',
  'SEM CNPJ',
  'SEM CPF',
])

/** Normaliza nome de destinatário para comparação (sem acento, caixa alta, só alfanumérico). */
export function normalizeRecipientName(raw?: string | null): string {
  return (raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
}

function cleanRecipientCnpj(raw?: string | null): string {
  const digits = (raw || '').replace(/\D/g, '')
  return digits.length === 11 || digits.length === 14 ? digits : ''
}

function getRecipientIdentity(item: DesmembreCandidateItem): { cnpj: string; nome: string } {
  let cnpj = cleanRecipientCnpj(item.recipienteCnpj)
  let nome = normalizeRecipientName(item.recipienteNome)
  if (nome && LABEL_KEYS.has(nome)) nome = ''

  ;[item.recipienteKey || '', ...(item.recipienteAliases || [])].forEach((key) => {
    const trimmed = (key || '').trim()
    if (!trimmed) return
    if (trimmed.startsWith(CNPJ_KEY_PREFIX) && !cnpj) {
      cnpj = cleanRecipientCnpj(trimmed.slice(CNPJ_KEY_PREFIX.length))
    } else if (trimmed.startsWith(NOME_KEY_PREFIX) && !nome) {
      const normalized = normalizeRecipientName(trimmed.slice(NOME_KEY_PREFIX.length))
      if (normalized && !LABEL_KEYS.has(normalized)) nome = normalized
    }
  })

  return { cnpj, nome }
}

/**
 * Conta destinatários distintos no grupo (pasta/vagão) usando a mesma identidade do
 * agrupamento "Notas por Destinatário" do Dashboard principal: o par (nome, CNPJ) do
 * destinatário resolvido pelos cadastros. Assim, destinatários que o Dashboard principal
 * mostra separados (mesmo CNPJ com nomes diferentes, filiais diferentes, etc.) também são
 * reconhecidos aqui.
 * - notas com CNPJ e nome: destinatário = par (nome, CNPJ);
 * - notas só com CNPJ: vinculadas ao par de mesmo CNPJ, se existir; senão, destinatário próprio;
 * - notas só com nome: vinculadas ao destinatário de mesmo nome, se existir; senão, próprio;
 * - notas sem nenhum destinatário identificado contam como um destinatário "em aberto".
 */
function countDistinctRecipients(grupo: DesmembreCandidateItem[]): number {
  const identidades = grupo.map(getRecipientIdentity)
  let unidentified = 0

  const pares = new Map<string, { nome: string; cnpj: string }>()
  identidades.forEach(({ nome, cnpj }) => {
    if (!cnpj && !nome) {
      unidentified += 1
      return
    }
    if (nome && cnpj) pares.set(`${nome}###${cnpj}`, { nome, cnpj })
  })

  const chaves = new Set<string>(pares.keys())
  const nomesComCnpj = new Set<string>()
  const cnpjsComNome = new Set<string>()
  pares.forEach(({ nome, cnpj }) => {
    nomesComCnpj.add(nome)
    cnpjsComNome.add(cnpj)
  })

  identidades.forEach(({ nome, cnpj }) => {
    if (!cnpj && !nome) return
    if (cnpj && !nome) {
      if (!cnpjsComNome.has(cnpj)) chaves.add(`cnpj:${cnpj}`)
      return
    }
    if (nome && !cnpj) {
      if (!nomesComCnpj.has(nome)) chaves.add(`nome:${nome}`)
    }
  })

  return chaves.size + (unidentified > 0 ? 1 : 0)
}

/**
 * Agrupa as notas por vagão (pasta/placa) e retorna apenas os vagões com mais de um
 * destinatário distinto, já classificados por ferrovia (VLI/Rumo/OUTRA).
 */
export function findDesmembreWagons(
  items: DesmembreCandidateItem[],
  railway: FerroviaComposicao = ''
): Map<string, FerroviaDetectada> {
  const gruposPorVagao = new Map<string, DesmembreCandidateItem[]>()
  items.forEach((item) => {
    if (!item.vagaoKey) return
    const grupo = gruposPorVagao.get(item.vagaoKey) || []
    grupo.push(item)
    gruposPorVagao.set(item.vagaoKey, grupo)
  })

  const desmembrePorVagao = new Map<string, FerroviaDetectada>()

  gruposPorVagao.forEach((grupo, vagaoKey) => {
    if (countDistinctRecipients(grupo) <= 1) return

    const votos = { VLI: 0, RUMO: 0 }
    grupo.forEach((item) => {
      if (item.ferrovia === 'VLI') votos.VLI += 1
      else if (item.ferrovia === 'RUMO') votos.RUMO += 1
    })

    let ferrovia: FerroviaDetectada = 'OUTRA'
    if (votos.VLI > votos.RUMO) ferrovia = 'VLI'
    else if (votos.RUMO > votos.VLI) ferrovia = 'RUMO'
    else if (railway === 'VLI' || railway === 'RUMO') ferrovia = railway
    else {
      // Placa somente numérica: o Resumo VLI normaliza para o prefixo HFE
      const etiqueta = (grupo[0].pastaVagao || grupo[0].pasta || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
      if (/^\d{4,10}$/.test(etiqueta)) ferrovia = 'VLI'
    }

    desmembrePorVagao.set(vagaoKey, ferrovia)
  })

  return desmembrePorVagao
}
