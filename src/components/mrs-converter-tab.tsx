import React, { useMemo, useRef, useState } from 'react'
import { AlertCircle, CheckSquare, Download, FileSpreadsheet, Scale, Search, Square, TrainTrack, Trash2, Upload } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { MrsExtractionResult, MrsRowData, parseMrsExcelData, exportMrsExcelFile } from '@/lib/mrs-excel-parser'
import { extractResumoItemsFromMrs } from '@/lib/confronto-sobre-rodas-service'
import { mapMrsToDigitacaoRows } from '@/lib/planilha-digitacao-export'
import { ConfrontoSobreRodasView } from './confronto-sobre-rodas-view'
import { PlanilhaDigitacaoModal } from './planilha-digitacao-modal'

interface MrsConverterTabProps {
  onNotify?: (message: string, type?: 'success' | 'warning' | 'error') => void
  loadedFiles?: any[]
  splitLayout?: boolean
}

const MrsDesmembreTableRow = React.memo(({
  row,
  rowColor,
}: {
  row: MrsRowData
  rowColor: string
}) => {
  const [isCompleted, setIsCompleted] = React.useState(false)

  React.useEffect(() => {
    setIsCompleted(false)
  }, [row])

  return (
    <tr className={`border-b ${isCompleted ? 'bg-emerald-100 dark:bg-emerald-950/70' : rowColor} hover:brightness-95 dark:hover:brightness-125`}>
      <td className="p-2">
        <button
          type="button"
          aria-label={`${isCompleted ? 'Desmarcar' : 'Marcar'} vagão ${row.vagao} como conferido`}
          aria-pressed={isCompleted}
          onClick={() => setIsCompleted((current) => !current)}
        >
          {isCompleted ? <CheckSquare className="h-4 w-4 text-emerald-600" /> : <Square className="h-4 w-4" />}
        </button>
      </td>
      <td className="p-2 font-semibold">{row.vagao}</td>
      <td className="p-2">{row.bruto}</td>
      <td className="p-2">{row.pesoNotaVagao}</td>
      <td className="p-2">{row.dataEmissao}</td>
      <td className="p-2">{row.cnpjDestFormatted || row.cnpjDest || '-'}</td>
    </tr>
  )
})

export const MrsConverterTab: React.FC<MrsConverterTabProps> = ({ onNotify, loadedFiles = [], splitLayout = false }) => {
  const [isProcessing, setIsProcessing] = useState(false)
  const [isDragOver, setIsDragOver] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)
  const [activeResult, setActiveResult] = useState<MrsExtractionResult | null>(null)
  const [activeFileName, setActiveFileName] = useState('')
  const [viewFilter, setViewFilter] = useState<'desmembres' | 'todos'>('desmembres')
  const [searchQuery, setSearchQuery] = useState('')
  const [activeViewMode, setActiveViewMode] = useState<'desmembres' | 'confronto'>('desmembres')
  const [isDigitacaoModalOpen, setIsDigitacaoModalOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const handleFileUpload = async (file: File) => {
    if (!/\.xlsx?$/.test(file.name.toLowerCase())) {
      setErrorMessage('Selecione uma planilha Excel (.xlsx ou .xls) do resumo MRS.')
      return
    }

    setIsProcessing(true)
    setErrorMessage(null)
    setSuccessMessage(null)
    setActiveResult(null)
    setActiveFileName('')
    setActiveViewMode('desmembres')

    try {
      const result = parseMrsExcelData(await file.arrayBuffer(), file.name)
      if (!result.allRows.length) throw new Error('Não foram encontrados registros de vagões válidos nesta planilha.')

      setActiveResult(result)
      setActiveFileName(file.name)

      const link = document.createElement('a')
      link.href = `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${result.excelBase64}`
      link.download = result.outputFileName
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)

      setSuccessMessage(`Planilha processada: ${result.totalUniqueWagons} vagões e ${result.desmembreCount} desmembre(s).`)
      onNotify?.(`Resumo MRS processado: ${result.desmembreCount} desmembre(s) detectados!`, 'success')
    } catch (error: any) {
      const message = error?.message || 'Erro inesperado ao processar a planilha MRS.'
      setErrorMessage(message)
      onNotify?.(`Erro ao processar MRS: ${message}`, 'error')
    } finally {
      setIsProcessing(false)
    }
  }

  const displayedRows = useMemo(() => {
    if (!activeResult) return []
    const rows = viewFilter === 'desmembres' ? activeResult.desmembreRows : activeResult.allRows
    const query = searchQuery.trim().toLowerCase()
    if (!query) return rows
    return rows.filter((row) => [row.vagao, row.bruto, row.pesoNotaVagao, row.dataEmissao, row.cnpjDest, row.cnpjDestFormatted]
      .some((value) => value.toLowerCase().includes(query)))
  }, [activeResult, viewFilter, searchQuery])

  const mrsResumoItems = useMemo(
    () => (activeResult ? extractResumoItemsFromMrs(activeResult) : []),
    [activeResult]
  )

  const downloadCurrent = () => {
    if (activeResult) exportMrsExcelFile(activeResult)
  }

  const handleClearSummary = () => {
    setActiveResult(null)
    setActiveFileName('')
    setErrorMessage(null)
    setSuccessMessage(null)
    setSearchQuery('')
    setViewFilter('desmembres')
    setActiveViewMode('desmembres')
  }

  let previousWagon: string | null = null
  let groupColorIndex = 0
  const desmembreRowColors = [
    'bg-amber-100 dark:bg-amber-950/70',
    'bg-sky-100 dark:bg-sky-950/70',
  ]

  return (
    <div className={splitLayout ? 'contents' : 'space-y-5'}>
      <div className={splitLayout ? 'min-w-0 space-y-5' : 'contents'}>
      <Card className="border-emerald-200 dark:border-emerald-900">
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><TrainTrack className="h-5 w-5 text-emerald-600" />Resumo MRS - Excel</CardTitle>
          <CardDescription>Carregue o resumo MRS em Excel para identificar vagões com CNPJs de destinatário diferentes.</CardDescription>
        </CardHeader>
        <CardContent>
          {activeResult && (
            <div className="mb-3 flex justify-end">
              <Button type="button" size="sm" variant="outline" onClick={handleClearSummary} disabled={isProcessing} className="gap-1.5 text-zinc-600 hover:text-destructive">
                <Trash2 className="h-3.5 w-3.5" />Limpar resumo
              </Button>
            </div>
          )}
          <div
            className={`rounded-xl border-2 border-dashed p-8 text-center transition ${isDragOver ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/20' : 'border-zinc-300 dark:border-zinc-700'}`}
            onDragOver={(event) => { event.preventDefault(); setIsDragOver(true) }}
            onDragLeave={() => setIsDragOver(false)}
            onDrop={(event) => { event.preventDefault(); setIsDragOver(false); const file = event.dataTransfer.files[0]; if (file) void handleFileUpload(file) }}
          >
            <input ref={fileInputRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void handleFileUpload(file); event.currentTarget.value = '' }} />
            <FileSpreadsheet className="mx-auto h-10 w-10 text-emerald-600" />
            <p className="mt-3 text-sm font-semibold">Arraste o arquivo Excel MRS ou clique para selecionar</p>
            <Button type="button" variant="outline" className="mt-4" onClick={() => fileInputRef.current?.click()} disabled={isProcessing}>
              <Upload className="mr-2 h-4 w-4" />{isProcessing ? 'Processando...' : 'Selecionar Excel'}
            </Button>
          </div>
        </CardContent>
      </Card>
      </div>

      {(errorMessage || successMessage || activeResult) && (
      <div className={splitLayout ? 'col-span-full space-y-5' : 'contents'}>
      {errorMessage && <div className="flex items-center gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/30 dark:text-red-300"><AlertCircle className="h-4 w-4" />{errorMessage}</div>}
      {successMessage && <div className="flex items-center gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300"><CheckSquare className="h-4 w-4" />{successMessage}</div>}
      {activeResult && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Card><CardContent className="p-4"><p className="text-xs text-zinc-500">Arquivo</p><p className="mt-1 truncate text-sm font-semibold">{activeFileName}</p></CardContent></Card>
            <Card><CardContent className="p-4"><p className="text-xs text-zinc-500">Vagões únicos</p><p className="mt-1 text-xl font-bold text-emerald-700">{activeResult.totalUniqueWagons}</p></CardContent></Card>
            <Card><CardContent className="p-4"><p className="text-xs text-zinc-500">Desmembres</p><p className="mt-1 text-xl font-bold text-amber-700">{activeResult.desmembreCount}</p></CardContent></Card>
          </div>

          <div className="flex items-center justify-between gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
            <div className="flex items-center gap-1 rounded-xl bg-zinc-100 p-1 dark:bg-zinc-800/80">
              <Button size="sm" variant={activeViewMode === 'desmembres' ? 'default' : 'ghost'} onClick={() => setActiveViewMode('desmembres')}>
                Desmembres MRS
              </Button>
              <Button size="sm" variant={activeViewMode === 'confronto' ? 'default' : 'ghost'} onClick={() => setActiveViewMode('confronto')}>
                <Scale className="mr-2 h-4 w-4" />Confronto Sobre Rodas
              </Button>
            </div>
            <Button size="sm" className="bg-emerald-600 text-white hover:bg-emerald-700" onClick={() => setIsDigitacaoModalOpen(true)}>
              <FileSpreadsheet className="mr-2 h-4 w-4" />Planilha de Digitação
            </Button>
          </div>

          {activeViewMode === 'confronto' ? (
            <ConfrontoSobreRodasView
              resumoItems={mrsResumoItems}
              sourceLabel="Resumo MRS"
              trainName={activeFileName.replace(/\.[^.]+$/, '')}
              prefixo="MRS"
              outputFileName={activeResult.outputFileName}
              onNotify={onNotify}
            />
          ) : (
          <Card>
            <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div><CardTitle className="text-base">{viewFilter === 'desmembres' ? 'Vagões em desmembre' : 'Todos os registros'}</CardTitle><CardDescription>{displayedRows.length} registro(s)</CardDescription></div>
              <div className="flex flex-wrap gap-2">
                <div className="relative"><Search className="absolute left-3 top-2.5 h-4 w-4 text-zinc-400" /><input value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="Buscar vagão ou CNPJ" className="h-9 rounded-lg border pl-9 pr-3 text-sm dark:border-zinc-700 dark:bg-zinc-900" /></div>
                <Button size="sm" variant={viewFilter === 'desmembres' ? 'default' : 'outline'} onClick={() => setViewFilter('desmembres')}>Desmembres</Button>
                <Button size="sm" variant={viewFilter === 'todos' ? 'default' : 'outline'} onClick={() => setViewFilter('todos')}>Todos</Button>
                <Button size="sm" variant="outline" onClick={downloadCurrent}><Download className="mr-2 h-4 w-4" />Excel</Button>
              </div>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              {displayedRows.length ? (
                <table className="w-full text-xs">
                  <thead><tr className="border-b text-left"><th className="p-2"></th><th className="p-2">Vagão</th><th className="p-2">Bruto</th><th className="p-2">Peso Nota Vagão</th><th className="p-2">Data Emissão</th><th className="p-2">CNPJ Destinatário</th></tr></thead>
                  <tbody>{displayedRows.map((row) => {
                    if (previousWagon !== row.vagao) {
                      if (previousWagon !== null) groupColorIndex = 1 - groupColorIndex
                      previousWagon = row.vagao
                    }

                    return (
                      <MrsDesmembreTableRow
                        key={`${row.originalRowIndex}-${row.vagao}`}
                        row={row}
                        rowColor={desmembreRowColors[groupColorIndex]}
                      />
                    )
                  })}</tbody>
                </table>
              ) : <p className="p-6 text-center text-sm text-zinc-500">Nenhum registro encontrado.</p>}
            </CardContent>
          </Card>
          )}

          <PlanilhaDigitacaoModal
            open={isDigitacaoModalOpen}
            onClose={() => setIsDigitacaoModalOpen(false)}
            rows={mapMrsToDigitacaoRows(activeResult, loadedFiles)}
            baseFileName={activeFileName.replace(/\.[^.]+$/, '') || activeResult.outputFileName}
            sourceLabel="Resumo MRS"
            loadedNotes={loadedFiles}
            onNotify={onNotify}
          />
        </>
      )}
      </div>
      )}
    </div>
  )
}
