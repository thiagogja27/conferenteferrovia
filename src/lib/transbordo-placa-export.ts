import JSZip from "jszip"
import * as XLSX from "xlsx"
import { compareFolderSequence } from "@/lib/vagao-utils"

export interface TransbordoPlacaExportRow {
  placa: string
  nota: string
  transbordoNome: string
  transbordoCnpj: string
  destCnpj: string
  destNome: string
}

const NOTE_HEADERS = [
  "NOTA",
  "NOME TRANSBORDO",
  "CNPJ TRANSBORDO",
  "CNPJ DESTINATÁRIO",
  "NOME DESTINATÁRIO",
] as const

const NOTE_COLUMN_WIDTHS = [{ wch: 12 }, { wch: 34 }, { wch: 22 }, { wch: 22 }, { wch: 44 }]

const SUMMARY_HEADERS = ["PLACA DO VAGÃO", ...NOTE_HEADERS] as const

const SUMMARY_COLUMN_WIDTHS = [{ wch: 18 }, ...NOTE_COLUMN_WIDTHS]

const SEM_PLACA_FOLDER = "SEM PLACA"

function sanitizeFolderName(value: string): string {
  const clean = (value || "")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
  return clean || SEM_PLACA_FOLDER
}

function buildNoteSheet(rows: TransbordoPlacaExportRow[]): XLSX.WorkSheet {
  const data = rows.map((row) => ({
    [NOTE_HEADERS[0]]: row.nota,
    [NOTE_HEADERS[1]]: row.transbordoNome,
    [NOTE_HEADERS[2]]: row.transbordoCnpj,
    [NOTE_HEADERS[3]]: row.destCnpj,
    [NOTE_HEADERS[4]]: row.destNome,
  }))
  const worksheet = XLSX.utils.json_to_sheet(data, { header: [...NOTE_HEADERS] })
  worksheet["!cols"] = NOTE_COLUMN_WIDTHS
  return worksheet
}

function buildSummarySheet(groups: { folderName: string; rows: TransbordoPlacaExportRow[] }[]): XLSX.WorkSheet {
  const data = groups.flatMap((group) =>
    group.rows.map((row) => ({
      [SUMMARY_HEADERS[0]]: row.placa || group.folderName,
      [SUMMARY_HEADERS[1]]: row.nota,
      [SUMMARY_HEADERS[2]]: row.transbordoNome,
      [SUMMARY_HEADERS[3]]: row.transbordoCnpj,
      [SUMMARY_HEADERS[4]]: row.destCnpj,
      [SUMMARY_HEADERS[5]]: row.destNome,
    }))
  )
  const worksheet = XLSX.utils.json_to_sheet(data, { header: [...SUMMARY_HEADERS] })
  worksheet["!cols"] = SUMMARY_COLUMN_WIDTHS
  return worksheet
}

function workbookToArrayBuffer(worksheet: XLSX.WorkSheet, sheetName: string): ArrayBuffer {
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, worksheet, sheetName)
  return XLSX.write(workbook, { bookType: "xlsx", type: "array" }) as ArrayBuffer
}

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

  const groupsByPlate = new Map<string, { folderName: string; rows: TransbordoPlacaExportRow[] }>()

  for (const row of rows) {
    const rawPlate = (row.placa || "").trim() || SEM_PLACA_FOLDER
    const plateKey = rawPlate.toLocaleUpperCase("pt-BR")
    if (!groupsByPlate.has(plateKey)) {
      groupsByPlate.set(plateKey, { folderName: sanitizeFolderName(rawPlate), rows: [] })
    }
    groupsByPlate.get(plateKey)!.rows.push(row)
  }

  // Garante nomes de pasta únicos mesmo após sanitização de caracteres inválidos
  const usedFolderNames = new Set<string>()
  const groups = Array.from(groupsByPlate.values())
    .sort((a, b) => {
      if (a.folderName === SEM_PLACA_FOLDER) return 1
      if (b.folderName === SEM_PLACA_FOLDER) return -1
      return compareFolderSequence(a.folderName, b.folderName)
    })
    .map((group) => {
      let folderName = group.folderName
      let suffix = 2
      while (usedFolderNames.has(folderName.toLocaleUpperCase("pt-BR"))) {
        folderName = `${group.folderName} (${suffix++})`
      }
      usedFolderNames.add(folderName.toLocaleUpperCase("pt-BR"))
      return { ...group, folderName }
    })

  const zip = new JSZip()

  for (const group of groups) {
    const noteSheet = buildNoteSheet(group.rows)
    const buffer = workbookToArrayBuffer(noteSheet, "Notas")
    zip.folder(group.folderName)?.file(`${group.folderName}.xlsx`, buffer)
  }

  const summarySheet = buildSummarySheet(groups)
  zip.file("resumo_geral.xlsx", workbookToArrayBuffer(summarySheet, "Resumo"))

  const blob = await zip.generateAsync({
    type: "blob",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  })

  const fileName = `notas_por_transbordo_${formatTimestamp(new Date())}.zip`
  triggerDownload(blob, fileName)

  return { fileName, folders: groups.length, notes: rows.length }
}
