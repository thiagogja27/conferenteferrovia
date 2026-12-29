import * as pdfjsLib from 'pdfjs-dist'
import pdfWorkerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { parseMultiDanfePdf } from './pdf-text-parser'
import { parseNFE } from './nfe-parser'

// Configuração segura do worker do pdf.js no browser
if (typeof window !== 'undefined') {
  try {
    if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerSrc
    }
  } catch (e) {
    console.warn('Configuração de worker pdf.js:', e)
  }
}

// Helper para converter ArrayBuffer para Base64 com segurança
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  let binary = ''
  const bytes = new Uint8Array(buffer)
  const len = bytes.byteLength
  const chunkSize = 8192
  for (let i = 0; i < len; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, len))
    binary += String.fromCharCode.apply(null, chunk as unknown as number[])
  }
  return btoa(binary)
}

/**
 * Extrator com pdfjs-dist no navegador
 */
export async function extractPdfTextWithPdfJs(arrayBuffer: ArrayBuffer): Promise<{ text: string; pages: { num: number; text: string }[] }> {
  try {
    if (typeof window !== 'undefined' && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerSrc
    }
    // O pdfjs transfere (desanexa) o buffer recebido; usamos uma cópia para que o
    // extrator nativo de fallback ainda possa ler o arrayBuffer original.
    const data = new Uint8Array(arrayBuffer.slice(0))
    const loadingTask = pdfjsLib.getDocument({
      data,
      useSystemFonts: true,
    })
    const pdfDoc = await loadingTask.promise
    const pages: { num: number; text: string }[] = new Array(pdfDoc.numPages)
    let nextPageNumber = 1

    const extractPage = async () => {
      while (true) {
        const pageNumber = nextPageNumber++
        if (pageNumber > pdfDoc.numPages) return

        const page = await pdfDoc.getPage(pageNumber)
        const textContent = await page.getTextContent()
        let pageText = ''
        let lastY: number | null = null

        for (const item of textContent.items as any[]) {
          const str = item.str ?? ''
          const currentY = item.transform ? item.transform[5] : null

          if (lastY !== null && currentY !== null && Math.abs(currentY - lastY) > 3) {
            pageText += '\n'
          } else if (item.hasEOL) {
            pageText += '\n'
          } else if (pageText.length > 0 && !pageText.endsWith('\n') && !pageText.endsWith(' ') && str) {
            pageText += ' '
          }
          pageText += str
          if (currentY !== null) {
            lastY = currentY
          }
        }

        pages[pageNumber - 1] = { num: pageNumber, text: pageText }
      }
    }

    const pageWorkerCount = Math.min(3, pdfDoc.numPages)
    await Promise.all(Array.from({ length: pageWorkerCount }, () => extractPage()))
    const fullTextParts = pages.map((page) => page.text)

    if (fullTextParts.length > 0 && fullTextParts.join(' ').trim().length > 10) {
      return {
        text: fullTextParts.join('\n\n'),
        pages,
      }
    }
  } catch (err) {
    console.warn('pdfjs-dist falhou, usando extrator nativo:', err)
  }

  return extractPdfTextClientPure(arrayBuffer)
}

/**
 * Extrator nativo de texto de PDF no navegador para ambientes 100% estáticos (Vercel / SPA)
 * Sem dependência de workers externos ou CDNs remotas.
 */
export async function extractPdfTextClientPure(arrayBuffer: ArrayBuffer): Promise<{ text: string; pages: { num: number; text: string }[] }> {
  const uint8 = new Uint8Array(arrayBuffer)
  const rawString = new TextDecoder('latin1').decode(uint8)

  let extractedText = ''
  const pages: { num: number; text: string }[] = []

  // 1. Tentar descompactar streams /FlateDecode se houver DecompressionStream
  const streamRegex = /stream[\r\n]+([\s\S]*?)[\r\n]+endstream/g
  let match: RegExpExecArray | null

  const textBlocks: string[] = []

  while ((match = streamRegex.exec(rawString)) !== null) {
    const streamContent = match[1]
    const streamBytes = new Uint8Array(streamContent.length)
    for (let i = 0; i < streamContent.length; i++) {
      streamBytes[i] = streamContent.charCodeAt(i) & 0xff
    }

    let decodedString = ''

    // Tentar descomprimir via DecompressionStream nativo do browser
    if (typeof DecompressionStream !== 'undefined') {
      try {
        const ds = new DecompressionStream('deflate')
        const writer = ds.writable.getWriter()
        writer.write(streamBytes)
        writer.close()
        const response = new Response(ds.readable)
        const decompressedBuffer = await response.arrayBuffer()
        decodedString = new TextDecoder('latin1').decode(new Uint8Array(decompressedBuffer))
      } catch (e) {
        // Se não for deflate ou falhar, usa o stream original
        decodedString = streamContent
      }
    } else {
      decodedString = streamContent
    }

    // Extrair texto de blocos BT ... ET
    const btRegex = /BT[\s\S]*?ET/g
    let btMatch: RegExpExecArray | null
    while ((btMatch = btRegex.exec(decodedString)) !== null) {
      const btBlock = btMatch[0]
      // Extrair strings em parênteses: (Texto) Tj ou [(T1)(T2)] TJ
      const strRegex = /\((?:[^()\\]|\\.)*\)\s*(?:Tj|'|")|\[((?:[^\[\]\\]|\\.)*)\]\s*TJ/g
      let strMatch: RegExpExecArray | null
      let lineText = ''

      while ((strMatch = strRegex.exec(btBlock)) !== null) {
        if (strMatch[1]) {
          // Array TJ
          const subMatches = strMatch[1].match(/\((?:[^()\\]|\\.)*\)/g) || []
          const tjStr = subMatches
            .map(s => s.slice(1, -1).replace(/\\([()\\])/g, '$1'))
            .join('')
          if (tjStr.trim()) lineText += (lineText ? ' ' : '') + tjStr
        } else {
          // String simples Tj
          const raw = strMatch[0]
          const content = raw.substring(raw.indexOf('(') + 1, raw.lastIndexOf(')'))
          const clean = content.replace(/\\([()\\])/g, '$1')
          if (clean.trim()) lineText += (lineText ? ' ' : '') + clean
        }
      }

      if (lineText.trim()) {
        textBlocks.push(lineText)
      }
    }
  }

  if (textBlocks.length > 0) {
    extractedText = textBlocks.join('\n')
    pages.push({ num: 1, text: extractedText })
  } else {
    // Fallback: busca por padrões legíveis no binário
    const rawMatches = rawString.match(/\((?:[^()\\]|\\.)*\)/g) || []
    const plainText = rawMatches
      .map(s => s.slice(1, -1))
      .filter(s => s.length > 1 && /[a-zA-Z0-9]/.test(s))
      .join(' ')
    extractedText = plainText
    pages.push({ num: 1, text: plainText })
  }

  return { text: extractedText, pages }
}

export interface ParsedPdfItem {
  fileName?: string
  xml?: string
  parsedData?: any
  nfeData?: any
}

export interface ParsedPdfResult {
  xml?: string
  fileName: string
  parsedData?: any
  items: ParsedPdfItem[]
  nfeData: any
  pdfText: string
}

function withParsedNfe(items: any[]): ParsedPdfItem[] {
  return (items || []).map((it: any) => {
    if (it.nfeData) return it
    let nfeData = null
    if (it.xml) {
      try {
        nfeData = parseNFE(it.xml)
      } catch (e) {}
    }
    return { ...it, nfeData }
  })
}

function buildParsedPdfResult(
  parsed: { items?: any[]; xml?: string; data?: any },
  fileName: string,
  pdfText: string
): ParsedPdfResult {
  let nfeData = null
  if (parsed.xml) {
    try {
      nfeData = parseNFE(parsed.xml)
    } catch (e) {}
  }

  return {
    xml: parsed.xml,
    fileName: fileName ? fileName.replace(/\.pdf$/i, '.xml') : 'convertido.xml',
    parsedData: parsed.data,
    items: withParsedNfe(parsed.items || []),
    nfeData,
    pdfText,
  }
}

/**
 * Extrai o texto e interpreta a DANFE fazendo uma única chamada ao servidor.
 * Se a API não responder (ou retornar apenas o texto extraído), a interpretação
 * acontece no próprio navegador com o pdfjs-dist, mantendo as mesmas validações.
 */
export async function parsePdfClientSide(fileOrBuffer: File | ArrayBuffer | Uint8Array, fileName: string): Promise<ParsedPdfResult> {
  let arrayBuffer: ArrayBuffer
  if (fileOrBuffer instanceof File) {
    arrayBuffer = await fileOrBuffer.arrayBuffer()
  } else if (fileOrBuffer instanceof Uint8Array) {
    arrayBuffer = fileOrBuffer.buffer.slice(
      fileOrBuffer.byteOffset,
      fileOrBuffer.byteOffset + fileOrBuffer.byteLength
    ) as ArrayBuffer
  } else {
    arrayBuffer = fileOrBuffer
  }

  const base64 = arrayBufferToBase64(arrayBuffer)

  // 1. Chamada única ao servidor (Express local ou Vercel Serverless)
  try {
    const response = await fetch('/api/pdf-to-xml', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileBase64: base64, fileName }),
    })

    const contentType = response.headers.get('content-type') || ''
    if (response.ok && contentType.includes('application/json')) {
      const resData = await response.json()
      const pdfText: string = resData?.pdfTextoOriginal || resData?.text || ''

      if (resData && (resData.xml || (resData.items && resData.items.length > 0))) {
        const result = buildParsedPdfResult(
          { items: resData.items || [], xml: resData.xml, data: resData.parsedData },
          fileName,
          pdfText
        )
        return {
          ...result,
          fileName: resData.fileName || result.fileName,
        }
      }

      if (pdfText) {
        const parsed = parseMultiDanfePdf(pdfText, fileName, resData.pages || [])
        return buildParsedPdfResult(parsed, fileName, pdfText)
      }
    }
  } catch (apiErr) {
    console.warn('API /api/pdf-to-xml indisponível, usando extração local no navegador...', apiErr)
  }

  // 2. Fallback 100% no navegador com pdfjs-dist
  const localRes = await extractPdfTextWithPdfJs(arrayBuffer)
  const parsed = parseMultiDanfePdf(localRes.text || '', fileName, localRes.pages || [])
  return buildParsedPdfResult(parsed, fileName, localRes.text || '')
}
