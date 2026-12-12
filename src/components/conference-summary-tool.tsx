import { useMemo, useRef, useState } from 'react'
import { Download, FileSpreadsheet, Upload } from 'lucide-react'
import * as XLSX from 'xlsx'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  ConferenceSummary,
  ConferenceSummaryFormat,
  ConferenceSummaryRow,
  SummaryGroup,
  createConferenceSummary,
  getConferenceProducts,
} from '@/lib/conference-summary'

const formatNumber = new Intl.NumberFormat('pt-BR')
const formatWeight = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: 3,
  maximumFractionDigits: 3,
})
const ALL_PRODUCTS = '__all_products__'

interface ModalSummaryGroup {
  name: string
  roadWeight: number
  railWeight: number
  roadVehicles: Set<string>
  railVehicles: Set<string>
  wagonCounts: WagonCounts
}

interface ModalSummary {
  rows: ModalSummaryGroup[]
  roadWeight: number
  railWeight: number
  roadVehicles: Set<string>
  railVehicles: Set<string>
  wagonCounts: WagonCounts
}

type RailCompany = 'RUMO' | 'VLI' | 'MRS' | 'OUTRAS'

interface WagonCounts {
  bl: Set<string>
  be: Set<string>
  byRailCompany: Record<RailCompany, Set<string>>
}

function createWagonCounts(): WagonCounts {
  return {
    bl: new Set<string>(),
    be: new Set<string>(),
    byRailCompany: {
      RUMO: new Set<string>(),
      VLI: new Set<string>(),
      MRS: new Set<string>(),
      OUTRAS: new Set<string>(),
    },
  }
}

function getRailCompany(transporter: string): RailCompany {
  const normalized = transporter
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')

  if (normalized.includes('RUMO')) return 'RUMO'
  if (normalized.includes('VLI')) return 'VLI'
  if (normalized.includes('MRS')) return 'MRS'
  return 'OUTRAS'
}

function createModalSummary(
  rows: ConferenceSummaryRow[],
  getName: (row: ConferenceSummaryRow) => string
): ModalSummary {
  const groups = new Map<string, ModalSummaryGroup>()
  const totals: Omit<ModalSummary, 'rows'> = {
    roadWeight: 0,
    railWeight: 0,
    roadVehicles: new Set<string>(),
    railVehicles: new Set<string>(),
    wagonCounts: createWagonCounts(),
  }

  for (const row of rows) {
    const name = getName(row)
    const group = groups.get(name) ?? {
      name,
      roadWeight: 0,
      railWeight: 0,
      roadVehicles: new Set<string>(),
      railVehicles: new Set<string>(),
      wagonCounts: createWagonCounts(),
    }
    const vehicleKey = row.weighingNumber || row.plate || `linha-${row.sourceRow}`
    const weight = Math.max(0, row.receivedWeight)

    if (row.isWagon) {
      const railCompany = getRailCompany(row.transporter)
      group.railWeight += weight
      group.railVehicles.add(vehicleKey)
      totals.railWeight += weight
      totals.railVehicles.add(vehicleKey)
      group.wagonCounts.byRailCompany[railCompany].add(vehicleKey)
      totals.wagonCounts.byRailCompany[railCompany].add(vehicleKey)

      if (railCompany === 'VLI') {
        group.wagonCounts.be.add(vehicleKey)
        totals.wagonCounts.be.add(vehicleKey)
      } else if (railCompany === 'RUMO' || railCompany === 'MRS') {
        group.wagonCounts.bl.add(vehicleKey)
        totals.wagonCounts.bl.add(vehicleKey)
      }
    } else {
      group.roadWeight += weight
      group.roadVehicles.add(vehicleKey)
      totals.roadWeight += weight
      totals.roadVehicles.add(vehicleKey)
    }

    groups.set(name, group)
  }

  return {
    ...totals,
    rows: [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
  }
}

function ModalSummaryTable({
  title,
  description,
  rowHeading,
  weightHeading,
  summary,
  showRailBreakdown = false,
}: {
  title: string
  description: string
  rowHeading: string
  weightHeading: string
  summary: ModalSummary
  showRailBreakdown?: boolean
}) {
  const totalWeight = summary.roadWeight + summary.railWeight
  const totalQuantity = summary.roadVehicles.size + summary.railVehicles.size

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
          <table className={`w-full ${showRailBreakdown ? 'min-w-[1360px]' : 'min-w-[760px]'} text-left text-sm`}>
            <thead className="bg-zinc-50 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-300">
              <tr>
                <th rowSpan={2} className="px-3 py-2 font-semibold">{rowHeading}</th>
                <th colSpan={3} className="border-l border-zinc-200 px-3 py-2 text-center font-semibold dark:border-zinc-700">
                  {weightHeading}
                </th>
                <th colSpan={3} className="border-l border-zinc-200 px-3 py-2 text-center font-semibold dark:border-zinc-700">
                  Quantidade
                </th>
                {showRailBreakdown && (
                  <>
                    <th colSpan={2} className="border-l border-zinc-200 px-3 py-2 text-center font-semibold dark:border-zinc-700">
                      Vagões
                    </th>
                    <th colSpan={4} className="border-l border-zinc-200 px-3 py-2 text-center font-semibold dark:border-zinc-700">
                      Ferrovia
                    </th>
                  </>
                )}
              </tr>
              <tr className="border-t border-zinc-200 dark:border-zinc-700">
                <th className="border-l border-zinc-200 px-3 py-2 text-right font-medium dark:border-zinc-700">Rodoviário</th>
                <th className="px-3 py-2 text-right font-medium">Ferroviário</th>
                <th className="bg-emerald-50 px-3 py-2 text-right font-semibold text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">Total</th>
                <th className="border-l border-zinc-200 px-3 py-2 text-right font-medium dark:border-zinc-700">Rodoviário</th>
                <th className="px-3 py-2 text-right font-medium">Ferroviário</th>
                <th className="bg-emerald-50 px-3 py-2 text-right font-semibold text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">Total</th>
                {showRailBreakdown && (
                  <>
                    <th className="border-l border-zinc-200 px-3 py-2 text-right font-medium dark:border-zinc-700">BL</th>
                    <th className="px-3 py-2 text-right font-medium">BE</th>
                    <th className="border-l border-zinc-200 px-3 py-2 text-right font-medium dark:border-zinc-700">Rumo</th>
                    <th className="px-3 py-2 text-right font-medium">VLI</th>
                    <th className="px-3 py-2 text-right font-medium">MRS</th>
                    <th className="px-3 py-2 text-right font-medium">Outras</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {summary.rows.map((row) => {
                const rowTotalWeight = row.roadWeight + row.railWeight
                const rowTotalQuantity = row.roadVehicles.size + row.railVehicles.size
                return (
                  <tr key={row.name} className="text-zinc-700 even:bg-zinc-50/70 dark:text-zinc-300 dark:even:bg-zinc-900/50">
                    <th scope="row" className="px-3 py-2 font-medium">{row.name}</th>
                    <td className="border-l border-zinc-100 px-3 py-2 text-right tabular-nums dark:border-zinc-800">{formatWeight.format(row.roadWeight)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatWeight.format(row.railWeight)}</td>
                    <td className="bg-emerald-50/60 px-3 py-2 text-right font-semibold tabular-nums dark:bg-emerald-950/20">{formatWeight.format(rowTotalWeight)}</td>
                    <td className="border-l border-zinc-100 px-3 py-2 text-right tabular-nums dark:border-zinc-800">{formatNumber.format(row.roadVehicles.size)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatNumber.format(row.railVehicles.size)}</td>
                    <td className="bg-emerald-50/60 px-3 py-2 text-right font-semibold tabular-nums dark:bg-emerald-950/20">{formatNumber.format(rowTotalQuantity)}</td>
                    {showRailBreakdown && (
                      <>
                        <td className="border-l border-zinc-100 px-3 py-2 text-right tabular-nums dark:border-zinc-800">{formatNumber.format(row.wagonCounts.bl.size)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{formatNumber.format(row.wagonCounts.be.size)}</td>
                        <td className="border-l border-zinc-100 px-3 py-2 text-right tabular-nums dark:border-zinc-800">{formatNumber.format(row.wagonCounts.byRailCompany.RUMO.size)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{formatNumber.format(row.wagonCounts.byRailCompany.VLI.size)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{formatNumber.format(row.wagonCounts.byRailCompany.MRS.size)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{formatNumber.format(row.wagonCounts.byRailCompany.OUTRAS.size)}</td>
                      </>
                    )}
                  </tr>
                )
              })}
              <tr className="bg-zinc-100 font-semibold text-zinc-800 dark:bg-zinc-800 dark:text-zinc-100">
                <th scope="row" className="px-3 py-2">Total por modal</th>
                <td className="border-l border-zinc-200 px-3 py-2 text-right tabular-nums dark:border-zinc-700">{formatWeight.format(summary.roadWeight)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{formatWeight.format(summary.railWeight)}</td>
                <td className="px-3 py-2 text-right">—</td>
                <td className="border-l border-zinc-200 px-3 py-2 text-right tabular-nums dark:border-zinc-700">{formatNumber.format(summary.roadVehicles.size)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{formatNumber.format(summary.railVehicles.size)}</td>
                <td className="px-3 py-2 text-right">—</td>
                {showRailBreakdown && (
                  <>
                    <td className="border-l border-zinc-200 px-3 py-2 text-right dark:border-zinc-700">—</td>
                    <td className="px-3 py-2 text-right">—</td>
                    <td className="border-l border-zinc-200 px-3 py-2 text-right dark:border-zinc-700">—</td>
                    <td className="px-3 py-2 text-right">—</td>
                    <td className="px-3 py-2 text-right">—</td>
                    <td className="px-3 py-2 text-right">—</td>
                  </>
                )}
              </tr>
              <tr className="bg-emerald-100 font-bold text-emerald-950 dark:bg-emerald-950/60 dark:text-emerald-100">
                <th scope="row" className="px-3 py-2">Total geral</th>
                <td colSpan={2} className="border-l border-emerald-200 px-3 py-2 text-center text-xs font-medium text-emerald-800 dark:border-emerald-900 dark:text-emerald-300">
                  Soma dos modais
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{formatWeight.format(totalWeight)}</td>
                <td colSpan={2} className="border-l border-emerald-200 px-3 py-2 text-center text-xs font-medium text-emerald-800 dark:border-emerald-900 dark:text-emerald-300">
                  Soma dos modais
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{formatNumber.format(totalQuantity)}</td>
                {showRailBreakdown && (
                  <>
                    <td className="border-l border-emerald-200 px-3 py-2 text-right tabular-nums dark:border-emerald-900">{formatNumber.format(summary.wagonCounts.bl.size)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatNumber.format(summary.wagonCounts.be.size)}</td>
                    <td className="border-l border-emerald-200 px-3 py-2 text-right tabular-nums dark:border-emerald-900">{formatNumber.format(summary.wagonCounts.byRailCompany.RUMO.size)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatNumber.format(summary.wagonCounts.byRailCompany.VLI.size)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatNumber.format(summary.wagonCounts.byRailCompany.MRS.size)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatNumber.format(summary.wagonCounts.byRailCompany.OUTRAS.size)}</td>
                  </>
                )}
              </tr>
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  )
}

function exportSummary(summary: ConferenceSummary, format: ConferenceSummaryFormat): void {
  const workbook = XLSX.utils.book_new()
  const addSummarySheet = (
    name: string,
    rows: SummaryGroup[],
    columns: Array<{ key: 'count' | 'weight'; title: string }>
  ) => {
    const sheetRows = [
      ['Produto', 'Agrupamento', ...columns.map((column) => column.title)],
      ...rows.map((row) => [row.product, row.name, ...columns.map((column) => row[column.key] ?? 0)]),
      [
        'Total',
        '',
        ...columns.map((column) =>
          rows.reduce((total, row) => total + (row[column.key] ?? 0), 0)
        ),
      ],
    ]
    const worksheet = XLSX.utils.aoa_to_sheet(sheetRows)
    worksheet['!cols'] = [{ wch: 28 }, { wch: 36 }, ...columns.map(() => ({ wch: 22 }))]
    XLSX.utils.book_append_sheet(workbook, worksheet, name)
  }

  addSummarySheet('Vagoes transportador', summary.wagonsByTransporter, [
    { key: 'count', title: 'Quantidade de vagões' },
  ])

  const wagonDetailsWorksheet = XLSX.utils.aoa_to_sheet([
    [
      'Número Pesagem',
      'Placa',
      'Transportador',
      'Dono Mercadoria',
      'Produto',
      'Peso Recebido Positivo',
    ],
    ...summary.wagonsDetail.map((row) => [
      row.weighingNumber,
      row.plate,
      row.transporter,
      row.goodsOwner,
      row.product,
      row.receivedWeight,
    ]),
  ])
  wagonDetailsWorksheet['!cols'] = [
    { wch: 18 },
    { wch: 16 },
    { wch: 38 },
    { wch: 28 },
    { wch: 28 },
    { wch: 24 },
  ]
  XLSX.utils.book_append_sheet(workbook, wagonDetailsWorksheet, 'Vagões detalhados')

  const transporterOwnerWorksheet = XLSX.utils.aoa_to_sheet([
    ['Produto', 'Transportador', 'Dono Mercadoria', 'Quantidade de Vagões', 'Peso Recebido Positivo'],
    ...summary.wagonsByTransporterOwner.map((row) => [
      row.product,
      row.transporter,
      row.goodsOwner,
      row.count,
      row.receivedWeight,
    ]),
  ])
  transporterOwnerWorksheet['!cols'] = [
    { wch: 28 },
    { wch: 38 },
    { wch: 28 },
    { wch: 22 },
    { wch: 24 },
  ]
  XLSX.utils.book_append_sheet(workbook, transporterOwnerWorksheet, 'Vagões por dono')

  addSummarySheet('Peso vagões por dono', summary.wagonWeightByOwner, [
    { key: 'weight', title: 'Peso recebido positivo' },
  ])
  addSummarySheet('Caminhoes por dono', summary.trucksByOwner, [
    { key: 'count', title: 'Quantidade de caminhões' },
    { key: 'weight', title: 'Peso recebido positivo' },
  ])
  addSummarySheet('Peso por armazenagem', summary.weightByStorage, [
    { key: 'weight', title: 'Peso recebido positivo' },
  ])

  const negativeWorksheet = XLSX.utils.aoa_to_sheet([
    [
      'Número Pesagem',
      'Placa',
      'Tipo Veículo',
      'Transportador',
      'Dono Mercadoria',
      'Local Armazenagem',
      'Produto',
      'Peso Recebido',
    ],
    ...summary.negativeRows.map((row) => [
      row.weighingNumber,
      row.plate,
      row.vehicleType,
      row.transporter,
      row.goodsOwner,
      row.storageLocation,
      row.product,
      row.receivedWeight,
    ]),
  ])
  negativeWorksheet['!cols'] = [
    { wch: 18 },
    { wch: 16 },
    { wch: 28 },
    { wch: 38 },
    { wch: 28 },
    { wch: 24 },
    { wch: 28 },
    { wch: 18 },
  ]
  XLSX.utils.book_append_sheet(workbook, negativeWorksheet, 'Pesos negativos')

  const filePrefix = format === 'corporate' ? 'resumo_corporate' : 'resumo_conferencia'
  XLSX.writeFile(workbook, `${filePrefix}_${new Date().toISOString().slice(0, 10)}.xlsx`)
}

export function ConferenceSummaryTool({
  format = 'weighing',
}: {
  format?: ConferenceSummaryFormat
}) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [sheetRows, setSheetRows] = useState<unknown[][] | null>(null)
  const [products, setProducts] = useState<string[]>([])
  const [selectedProduct, setSelectedProduct] = useState(ALL_PRODUCTS)
  const [fileName, setFileName] = useState('')
  const [notice, setNotice] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const summary = useMemo(
    () => sheetRows
      ? createConferenceSummary(
        sheetRows,
        format,
        selectedProduct === ALL_PRODUCTS ? undefined : selectedProduct
      )
      : null,
    [sheetRows, format, selectedProduct]
  )
  const summaryByOwner = useMemo(
    () => summary ? createModalSummary(summary.rows, (row) => row.goodsOwner) : null,
    [summary]
  )
  const summaryByStorage = useMemo(
    () => summary ? createModalSummary(summary.rows, (row) => row.storageLocation) : null,
    [summary]
  )
  const handleFile = async (file?: File) => {
    if (!file) return

    setIsLoading(true)
    setNotice('')
    try {
      const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true })
      let result: ConferenceSummary | undefined
      let parsedRows: unknown[][] | undefined
      let lastError: unknown
      for (const sheetName of workbook.SheetNames) {
        const worksheet = workbook.Sheets[sheetName]
        if (!worksheet) continue
        try {
          const sheetRows = XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
            header: 1,
            raw: true,
            defval: '',
            blankrows: false,
          })
          result = createConferenceSummary(sheetRows, format)
          parsedRows = sheetRows
          break
        } catch (error) {
          lastError = error
        }
      }
      if (!result) {
        if (lastError instanceof Error) throw lastError
        throw new Error('A planilha não contém nenhuma aba com dados.')
      }
      if (!parsedRows) throw new Error('Não foi possível ler os dados da planilha.')
      setSheetRows(parsedRows)
      setProducts(getConferenceProducts(parsedRows, format))
      setSelectedProduct(ALL_PRODUCTS)
      setFileName(file.name)
      setNotice(`Resumo calculado com ${formatNumber.format(result.rows.length)} registro(s).`)
    } catch (error) {
      console.error('Não foi possível gerar o resumo da planilha:', error)
      setSheetRows(null)
      setProducts([])
      setFileName('')
      setNotice(error instanceof Error ? error.message : 'Não foi possível ler a planilha selecionada.')
    } finally {
      setIsLoading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const handleExport = () => {
    if (!summary) return
    try {
      exportSummary(summary, format)
      setNotice('Resumo exportado para Excel.')
    } catch (error) {
      console.error('Não foi possível exportar o resumo:', error)
      setNotice('Não foi possível exportar o arquivo Excel.')
    }
  }

  return (
    <div className="space-y-5">
      <Card className="overflow-hidden border-emerald-200 dark:border-emerald-900">
        <CardHeader className="bg-gradient-to-r from-emerald-50 to-white dark:from-emerald-950/40 dark:to-zinc-950">
          <div className="flex items-start gap-3">
            <div className="rounded-xl bg-emerald-100 p-2.5 text-emerald-700 dark:bg-emerald-900/60 dark:text-emerald-300">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <div>
              <CardTitle>{format === 'corporate' ? 'Resumo Corporate' : 'Resumo da planilha de pesagem'}</CardTitle>
              <CardDescription className="mt-2">
                {format === 'corporate'
                  ? 'Usa Contrato, Depósito e Peso Líquido da planilha. O resultado separa os totais por contrato, célula e modal.'
                  : 'Usa Dono Mercadoria, Local Armazenagem e Peso Recebido da planilha. O resultado separa os totais por dono da mercadoria, local e modal.'}
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3 pt-5">
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xls,.xlsm,.csv"
            className="hidden"
            onChange={(event) => void handleFile(event.target.files?.[0])}
          />
          <Button onClick={() => fileInputRef.current?.click()} disabled={isLoading}>
            <Upload className="h-4 w-4" />
            {isLoading ? 'Lendo planilha...' : 'Selecionar planilha'}
          </Button>
          <span className="text-sm text-zinc-500 dark:text-zinc-400">
            {fileName || (format === 'corporate'
              ? 'Planilha Corporate: Contrato, Depósito, Peso Líquido e Produto'
              : 'Planilha de pesagem: Dono Mercadoria, Local Armazenagem, Peso Recebido e Produto')}
          </span>
          {products.length > 0 && (
            <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
              Produto
              <select
                value={selectedProduct}
                onChange={(event) => setSelectedProduct(event.target.value)}
                className="h-9 rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-800 outline-none focus:border-indigo-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
              >
                <option value={ALL_PRODUCTS}>Todos os produtos</option>
                {products.map((product) => <option key={product} value={product}>{product}</option>)}
              </select>
            </label>
          )}
          {summary && (
            <Button variant="outline" className="ml-auto" onClick={handleExport}>
              <Download className="h-4 w-4" /> Exportar resumo Excel
            </Button>
          )}
          {notice && <p role="status" className="w-full text-sm text-zinc-600 dark:text-zinc-300">{notice}</p>}
        </CardContent>
      </Card>

      {summary && (
        <div className="space-y-5">
          {summaryByOwner && summaryByStorage && (
            <>
              <ModalSummaryTable
                title={format === 'corporate' ? 'Totais por contrato' : 'Totais por dono da mercadoria'}
                description={format === 'corporate'
                  ? 'Peso líquido e quantidade separados por modal. Vagões BL: Rumo/MRS; BE: VLI. Outras identifica transportadoras fora desse mapeamento.'
                  : 'Peso recebido e quantidade separados por modal. Vagões BL: Rumo/MRS; BE: VLI. Outras identifica transportadoras fora desse mapeamento.'}
                rowHeading={format === 'corporate' ? 'Contrato' : 'Dono da mercadoria'}
                weightHeading={format === 'corporate' ? 'Peso líquido' : 'Peso recebido'}
                summary={summaryByOwner}
                showRailBreakdown
              />
              <ModalSummaryTable
                title={format === 'corporate' ? 'Totais por célula' : 'Totais por local de armazenagem'}
                description={format === 'corporate'
                  ? 'Peso líquido e quantidade separados por modal. O filtro de produto define os registros; pesos negativos são desconsiderados.'
                  : 'Peso recebido e quantidade separados por modal. O filtro de produto define os registros; pesos negativos são desconsiderados.'}
                rowHeading={format === 'corporate' ? 'Célula' : 'Local de armazenagem'}
                weightHeading={format === 'corporate' ? 'Peso líquido' : 'Peso recebido'}
                summary={summaryByStorage}
              />
            </>
          )}

        </div>
      )}
    </div>
  )
}
