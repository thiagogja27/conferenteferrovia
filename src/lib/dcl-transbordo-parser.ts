import { resolveCustomTransbordoByCnpjInText } from './cadastros-logisticos-service'

export interface DclTransbordoInfo {
  hasDcl: boolean
  transbordo: string
  transbordoCnpj: string
}

export function getDclTransbordoInfo(pdfText: string): DclTransbordoInfo {
  const dclStart = pdfText.search(/\bDCL\b/i)
  if (dclStart < 0) return { hasDcl: false, transbordo: '', transbordoCnpj: '' }

  const dclText = pdfText.slice(dclStart)
  const expedidorMatch = dclText.match(
    /\bExpedidor\s*:\s*([\s\S]*?)(?=\bRecebedor\s*:|\bDados de Carregamento\b|\bDocumentos Origin[aá]rios\b)/i
  )
  const cadastro = resolveCustomTransbordoByCnpjInText(expedidorMatch?.[1] || '')
  const digits = cadastro?.cnpj?.replace(/\D/g, '') || ''
  const transbordoCnpj = digits.length === 14
    ? `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`
    : ''

  return {
    hasDcl: true,
    transbordo: cadastro?.nome || '',
    transbordoCnpj,
  }
}
