import ExcelJS from 'exceljs'

const GROUP_COLORS = [
  'FFFDE68A',
  'FFBAE6FD',
  'FFBBF7D0',
  'FFFBCFE8',
  'FFC7D2FE',
  'FFFED7AA',
  'FFA7F3D0',
  'FFF5D0FE',
  'FFBFDBFE',
  'FFFECDD3',
  'FFD9F99D',
  'FFFECACA',
  'FFCFFAFE',
  'FFDDD6FE',
  'FFFFE4B5',
  'FFE9D5FF',
]

export function applyDesmembreGroupColors(sheet: ExcelJS.Worksheet): void {
  const colorByWagon = new Map<string, string>()

  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber)
    const wagon = String(row.getCell(1).value ?? '').trim()
    if (!wagon) continue

    let color = colorByWagon.get(wagon)
    if (!color) {
      color = GROUP_COLORS[colorByWagon.size % GROUP_COLORS.length]
      colorByWagon.set(wagon, color)
    }

    for (let columnNumber = 1; columnNumber <= sheet.columnCount; columnNumber += 1) {
      row.getCell(columnNumber).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: color },
      }
    }
  }
}

export async function workbookToBase64(workbook: ExcelJS.Workbook): Promise<string> {
  const buffer = await workbook.xlsx.writeBuffer()
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunkSize = 0x8000

  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }

  return btoa(binary)
}

export async function downloadExcelWorkbook(workbook: ExcelJS.Workbook, fileName: string): Promise<void> {
  const base64 = await workbookToBase64(workbook)
  const link = document.createElement('a')
  link.href = `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${base64}`
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
}
