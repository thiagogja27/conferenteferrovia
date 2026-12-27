import {
  ensureRemoteCadastrosLoaded,
  resolveDestinatarioCadastro,
} from './cadastros-logisticos-service'
import {
  DEST_LABEL_CNPJ_NAO_CADASTRADO,
  DEST_LABEL_NAO_ENCONTRADO_NA_NOTA,
} from './destinatario-utils'
import type { NFEData } from './nfe-parser'
import {
  generateNFeXML,
  formatCNPJStr,
  type ParsedNFeData,
} from './pdf-text-parser'

export function normalizeNfeRecipient<T extends NFEData>(nfeData: T): T {
  const rawCnpj = nfeData.destinatario?.cpfCnpj || ''
  if (rawCnpj.replace(/\D/g, '').length !== 14) return nfeData

  const recipient = resolveDestinatarioCadastro(undefined, rawCnpj)
  if (!recipient) return nfeData

  return {
    ...nfeData,
    destinatario: {
      ...nfeData.destinatario,
      nome: recipient.nome,
      cpfCnpj: formatCNPJStr(recipient.cnpj),
    },
  }
}

export async function prioritizeSavedRecipient<T extends {
  xml?: string
  parsedData?: ParsedNFeData
}>(item: T): Promise<T> {
  const parsedData = item.parsedData
  if (!parsedData) return item

  await ensureRemoteCadastrosLoaded()

  const cadastroRecipient = resolveDestinatarioCadastro(
    parsedData.destNome,
    parsedData.destCNPJ,
    {
      fullText: parsedData.rawSnippet,
      emitenteCnpj: parsedData.emitCNPJ,
    }
  )

  const recipient = cadastroRecipient

  const extractedCnpjDigits = (parsedData.destCNPJ || '').replace(/\D/g, '')
  const hasExtractedCnpj = extractedCnpjDigits.length === 14

  let updatedData: ParsedNFeData
  if (recipient) {
    const matchedInNoteText = recipient.matchedBy === 'cnpj-no-texto'
    updatedData = {
      ...parsedData,
      destNome: recipient.nome || parsedData.destNome,
      destCNPJ: matchedInNoteText
        ? formatCNPJStr(recipient.cnpj)
        : hasExtractedCnpj
        ? formatCNPJStr(parsedData.destCNPJ)
        : recipient.cnpj
        ? formatCNPJStr(recipient.cnpj)
        : '',
    }
  } else if (hasExtractedCnpj) {
    updatedData = {
      ...parsedData,
      destNome: DEST_LABEL_CNPJ_NAO_CADASTRADO,
      destCNPJ: formatCNPJStr(parsedData.destCNPJ),
    }
  } else {
    updatedData = {
      ...parsedData,
      destNome: DEST_LABEL_NAO_ENCONTRADO_NA_NOTA,
      destCNPJ: '',
    }
  }

  return {
    ...item,
    parsedData: updatedData,
    xml: generateNFeXML(updatedData),
  }
}
