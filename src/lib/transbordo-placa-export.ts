import * as XLSX from "xlsx"
import { compareFolderSequence } from "@/lib/vagao-utils"

export interface TransbordoPlacaExportRow {
  placa: string
  nota: string
  chave: string
  transbordoNome: string
  transbordoCnpj: string
  destCnpj: string
  destNome: string
}

const HEADERS = [
  "PLACA",
  "NOTA",
  "CHAVE DA NOTA",
  "NOME TRANSBORDO",
  "CNPJ TRANSBORDO",
  "CNPJ DESTINATÁRIO",
  "NOME DESTINATÁRIO",
] as const

const COLUMN_WIDTHS = [{ wch: 18 }, { wch: 12 }, { wch: 50 }, { wch: 34 }, { wch: 22 }, { wch: 22 }, { wch: 44 }]

const SEM_PLACA = "SEM PLACA"

function triggerDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = fileName
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

function formatTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}`
}

export async function exportNotasTransbordoPorPlaca(rows: TransbordoPlacaExportRow[]) {
  if (rows.length === 0) return null

  const sortedRows = [...rows].sort((a, b) => {
    const plateA = (a.placa || SEM_PLACA).trim().toUpperCase()
    const plateB = (b.placa || SEM_PLACA).trim().toUpperCase()
    if (plateA === SEM_PLACA && plateB !== SEM_PLACA) return 1
    if (plateB === SEM_PLACA && plateA !== SEM_PLACA) return -1
    if (plateA !== plateB) return compareFolderSequence(plateA, plateB)
    return (a.nota || "").localeCompare(b.nota || "", "pt-BR", { numeric: true })
  })

  const data = sortedRows.map((row) => ({
    [HEADERS[0]]: (row.placa || SEM_PLACA).trim() || SEM_PLACA,
    [HEADERS[1]]: row.nota,
    [HEADERS[2]]: row.chave,
    [HEADERS[3]]: row.transbordoNome,
    [HEADERS[4]]: row.transbordoCnpj,
    [HEADERS[5]]: row.destCnpj,
    [HEADERS[6]]: row.destNome,
  }))

  // Todos os valores são gravados como texto para preservar zeros à esquerda (placa, nota, CNPJ)
  const worksheet = XLSX.utils.json_to_sheet(data, { header: [...HEADERS] })
  worksheet["!cols"] = COLUMN_WIDTHS

  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, worksheet, "Transbordo")
  const buffer = XLSX.write(workbook, { bookType: "xlsx", type: "array" }) as ArrayBuffer

  const fileName = `notas_por_transbordo_${formatTimestamp(new Date())}.xlsx`
  triggerDownload(
    new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
    fileName,
  )

  return { fileName, rows: sortedRows.length, plates: new Set(sortedRows.map((r) => (r.placa || SEM_PLACA).toUpperCase())).size }
}
