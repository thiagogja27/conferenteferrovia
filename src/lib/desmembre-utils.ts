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
  recipienteKey: string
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
    const recipientes = new Set<string>()
    grupo.forEach((item) => {
      if (item.recipienteKey) recipientes.add(item.recipienteKey)
    })
    if (recipientes.size <= 1) return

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
