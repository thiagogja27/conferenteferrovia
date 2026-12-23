'use client'

import React, { useState, useCallback, useRef, useEffect, useMemo } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import { parseNFE, verifyChaveCNPJ, extractCfopFromNote, type NFEData } from '@/lib/nfe-parser'
import { extractPdfTextWithPdfJs, parsePdfClientSide } from '@/lib/client-pdf-parser'
import { getDclTransbordoInfo } from '@/lib/dcl-transbordo-parser'
import { normalizeNfeRecipient, prioritizeSavedRecipient } from '@/lib/pdf-recipient-resolution'
import { deduplicateNfesByAccessKey } from '@/lib/nfe-deduplication'
import { generatePDF } from '@/lib/pdf-generator'
import { Dashboard, getNoteDetails } from '@/components/dashboard'
import { ChaveDestinatarioDashboard } from '@/components/chave-destinatario-dashboard'
import { isCarrierCnpj } from '@/lib/destinatario-utils'
import { SearchPanel } from '@/components/search-panel'
import { MapPanel } from '@/components/map-panel'
import { ExcelReconciliationTab } from '@/components/excel-reconciliation-tab'
import { ConferenceToolsTab } from '@/components/conference-tools-tab'
import { MDFExcelComparator } from '@/components/mdf-excel-comparator'
import { DocumentationPanel } from '@/components/documentation-panel'
import { RealtimeMonitor } from '@/components/realtime-monitor'
import { RumoConverterTab } from '@/components/rumo-converter-tab'
import { VliConverterTab } from '@/components/vli-converter-tab'
import { MrsConverterTab } from '@/components/mrs-converter-tab'
import { UserProfileHeader } from '@/components/user-profile-header'
import { LoginScreen } from '@/components/login-screen'
import { useAuth } from '@/context/auth-context'
import { logRealtimeActivity, updatePresence, logInputedFiles } from '@/lib/firebase-realtime'
import {
  getDestinatarioContractByCnpj,
  getDestinatarioNomenclatureByCnpj,
  getRemetenteNomenclatureByCnpj,
  resolveDestinatarioCadastro,
} from '@/lib/cadastros-logisticos-service'
import {
  buildConferenceDashboardSnapshot,
  publishConferenceDashboard,
  resetActiveConferenceSnapshotId,
  deleteLiveConferenceDashboard,
  clearConferenceDashboardHistory,
} from '@/lib/conference-dashboard-sync'
import { purgeInputFiles } from '@/lib/database-optimization-service'
import {
  FileText,
  Upload,
  Download,
  AlertCircle,
  CheckCircle2,
  X,
  FileArchive,
  Loader2,
  ChevronDown,
  ChevronUp,
  BarChart3,
  Search,
  MapPin,
  Truck,
  Package,
  FileSpreadsheet,
  Map as MapIcon,
  Sparkles,
  FileCode,
  Folder,
  AlertTriangle,
  Volume2,
  VolumeX,
  Volume1,
  BookOpen,
  Bot,
  Filter,
  Layers,
  TrainTrack,
  Scale,
  Copy,
  Check,
  CheckCheck,
  Eye,
  EyeOff,
  Radio,
  User,
  Lock,
  Wrench,
} from 'lucide-react'
import JSZip from 'jszip'
import * as XLSX from 'xlsx'
import {
  conferirQuantidadesNotasPdfComIA,
  obterQuantidadeConferidaIA,
  type WeightAuditItemResult,
} from '@/lib/weight-ai-auditor'

export interface ProcessedFile {
  fileName: string
  originalPath: string
  xmlContent: string
  nfeData: NFEData | null
  error: string | null
  fileType?: 'pdf' | 'xml'
  isPdf?: boolean
  parsedData?: any
  rawSnippet?: string
}

type ConverterMode =
  | 'xml-to-pdf'
  | 'pdf-to-xml'
  | 'mdf-x-excel'
  | 'mrs-guided'
  | 'conversor-resumo-rumo'
  | 'conversor-resumo-vli'
  | 'conversor-resumo-mrs'
  | 'conference-tools'
  | 'documentation'
  | 'realtime-monitor'

type Ferrovia = 'RUMO' | 'VLI' | 'MRS'

function getInitialConverterMode(): ConverterMode {
  const requestedMode = new URLSearchParams(window.location.search).get('module')
  if (
    requestedMode === 'conference-tools' ||
    requestedMode === 'documentation' ||
    requestedMode === 'realtime-monitor'
  ) {
    return requestedMode
  }
  return 'conversor-resumo-rumo'
}

async function getAllFilesFromDataTransfer(
  dataTransfer: DataTransfer,
  processFileType: 'all' | 'xml' | 'pdf' = 'all'
): Promise<File[]> {
  const files: File[] = []

  const isAcceptedType = (cleanName: string) => {
    if (cleanName.endsWith('.zip')) return true
    if (processFileType === 'xml') return cleanName.endsWith('.xml')
    if (processFileType === 'pdf') return cleanName.endsWith('.pdf')
    return cleanName.endsWith('.pdf') || cleanName.endsWith('.xml')
  }

  if (dataTransfer.items && dataTransfer.items.length > 0) {
    const traverseEntry = async (entry: any): Promise<void> => {
      if (!entry) return
      if (entry.isFile) {
        const entryName = (entry.name || entry.fullPath || '').toLowerCase()
        const cleanName = entryName.split('/').pop() || entryName
        if (
          cleanName.startsWith('.') ||
          cleanName.includes('__macosx') ||
          cleanName.endsWith('.ds_store') ||
          cleanName.endsWith('thumbs.db') ||
          cleanName.endsWith('.tmp')
        ) {
          return
        }
        if (!isAcceptedType(cleanName)) {
          return
        }

        await new Promise<void>((resolve) => {
          entry.file(
            (file: File) => {
              if (entry.fullPath) {
                const cleanFullPath = entry.fullPath.replace(/^\//, '')
                try {
                  Object.defineProperty(file, 'webkitRelativePath', {
                    value: cleanFullPath,
                    writable: true,
                  })
                } catch (e) {}
                ;(file as any).originalPath = cleanFullPath
                ;(file as any).filePath = cleanFullPath
              }
              files.push(file)
              resolve()
            },
            (err: any) => {
              console.warn('Erro ao ler entrada de arquivo:', err)
              resolve()
            }
          )
        })
      } else if (entry.isDirectory) {
        const dirReader = entry.createReader()
        const readBatch = (): Promise<any[]> => {
          return new Promise((resolve) => {
            dirReader.readEntries(
              (entries: any[]) => resolve(entries || []),
              () => resolve([])
            )
          })
        }

        let batch: any[]
        do {
          batch = await readBatch()
          for (const childEntry of batch) {
            await traverseEntry(childEntry)
          }
        } while (batch.length > 0)
      }
    }

    const promises: Promise<void>[] = []
    for (let i = 0; i < dataTransfer.items.length; i++) {
      const item = dataTransfer.items[i]
      if (item.kind === 'file') {
        const entry = item.webkitGetAsEntry ? item.webkitGetAsEntry() : null
        if (entry) {
          promises.push(traverseEntry(entry))
        } else {
          const file = item.getAsFile()
          if (file) {
            const lower = file.name.toLowerCase()
            if (isAcceptedType(lower)) {
              files.push(file)
            }
          }
        }
      }
    }
    await Promise.all(promises)
  }

  if (files.length === 0 && dataTransfer.files && dataTransfer.files.length > 0) {
    return Array.from(dataTransfer.files).filter((file) => {
      const lower = file.name.toLowerCase()
      return isAcceptedType(lower)
    })
  }

  return files
}

export function XMLConverter() {
  const { user, isSupervisor, loading: authLoading } = useAuth()
  const isRealtimeAdmin = isSupervisor

  const [files, setFiles] = useState<ProcessedFile[]>([])
  const [otherZipFiles, setOtherZipFiles] = useState<{ path: string; content: Blob }[]>([])
  const [pendingCompositionUpload, setPendingCompositionUpload] = useState<{
    files: File[]
    typeFilter: 'all' | 'xml' | 'pdf'
  } | null>(null)
  const [compositionName, setCompositionName] = useState('')
  const [selectedRailway, setSelectedRailway] = useState<Ferrovia | ''>('')
  const [activeCompositionName, setActiveCompositionName] = useState('')
  const [isCompositionDialogOpen, setIsCompositionDialogOpen] = useState(false)
  const [isDragOver, setIsDragOver] = useState(false)
  const [isProcessing, setIsProcessing] = useState(false)
  const [activeTab, setActiveTab] = useState<string>('dashboard')
  const [visitedConferenceTabs, setVisitedConferenceTabs] = useState<Set<string>>(
    () => new Set(['dashboard'])
  )
  const [isConferenceWorkspaceOpen, setIsConferenceWorkspaceOpen] = useState(true)
  const [isOpeningConferenceWorkspace, setIsOpeningConferenceWorkspace] = useState(false)
  const [converterMode, setConverterMode] = useState<ConverterMode>(getInitialConverterMode)
  const [activeModule, setActiveModule] = useState<'rumo' | 'vli' | 'mrs'>('rumo')
  const [mrsGuidedStep, setMrsGuidedStep] = useState<1 | 2 | 3>(1)
  const [mrsGuidedExcelFile, setMrsGuidedExcelFile] = useState<File | null>(null)
  const [mrsGuidedMdfReady, setMrsGuidedMdfReady] = useState(false)
  const [processFileType, setProcessFileType] = useState<'all' | 'xml' | 'pdf'>('all')
  const fileInputRef = useRef<HTMLInputElement>(null)
  const folderInputRef = useRef<HTMLInputElement>(null)
  const activeProcessSessionRef = useRef<number>(0)
  const isCancelledRef = useRef<boolean>(false)

  const [showWorkflowGuide, setShowWorkflowGuide] = useState(true)
  const [selectedXmlModal, setSelectedXmlModal] = useState<{ fileName: string; content: string } | null>(null)
  const [copiedXml, setCopiedXml] = useState(false)
  const [aiAuditMap, setAiAuditMap] = useState<Record<string, WeightAuditItemResult>>({})
  const [isExportingExcelWithAI, setIsExportingExcelWithAI] = useState(false)
  const [isExportingCCT, setIsExportingCCT] = useState(false)

  const handleConferenceTabChange = (tab: string) => {
    setActiveTab(tab)
    setVisitedConferenceTabs((visitedTabs) => {
      if (visitedTabs.has(tab)) return visitedTabs
      return new Set(visitedTabs).add(tab)
    })
  }

  const chaveDivergencesCount = useMemo(() => {
    if (isProcessing) return 0

    return files.filter((f) => {
      const n = f.nfeData
      const chave = (n?.chaveAcesso || f.parsedData?.chave || '').replace(/\D/g, '')
      const emit = (n?.emitente?.cnpj || f.parsedData?.emitCNPJ || '').replace(/\D/g, '')
      let dest = (n?.destinatario?.cpfCnpj || f.parsedData?.destCNPJ || '').replace(/\D/g, '')
      if (isCarrierCnpj(dest)) dest = ''
      if (!dest && emit) dest = emit
      if (!chave || chave.length !== 44 || !dest) return false
      return verifyChaveCNPJ(chave, emit, dest).confrontoChaveXDest === 'DIVERGENTES'
    }).length
  }, [files, isProcessing])

  // Proteção de rota interna para o Monitor Realtime (exclusivo para supervisores)
  useEffect(() => {
    if (authLoading) return
    if (converterMode === 'realtime-monitor' && !isRealtimeAdmin) {
      setConverterMode('conversor-resumo-mrs')
    }
  }, [converterMode, isRealtimeAdmin, authLoading])

  useEffect(() => {
    if (authLoading) return

    const requestedMode = new URLSearchParams(window.location.search).get('module')
    if (requestedMode !== converterMode) return
    if (requestedMode === 'conference-tools') {
      updatePresence('Ferramentas de Conferência')
    } else if (requestedMode === 'documentation') {
      updatePresence('Guia de Uso & Regras')
    } else if (requestedMode === 'realtime-monitor' && isRealtimeAdmin) {
      updatePresence('Monitoramento em Tempo Real')
    }
  }, [converterMode, isRealtimeAdmin, authLoading])

  const openModuleInNewTab = (module: 'conference-tools' | 'documentation' | 'realtime-monitor') => {
    const url = new URL(window.location.href)
    url.searchParams.set('module', module)
    window.open(url.toString(), '_blank', 'noopener,noreferrer')
  }

  const handleCopyXml = (content: string) => {
    navigator.clipboard.writeText(content)
    setCopiedXml(true)
    setTimeout(() => setCopiedXml(false), 2000)
  }

  const handleDownloadXML = (file: ProcessedFile) => {
    if (!file.xmlContent) {
      alert('Conteúdo XML não disponível para este arquivo.')
      return
    }
    const blob = new Blob([file.xmlContent], { type: 'application/xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    const baseName = file.fileName.replace(/\.(pdf|xml)$/i, '')
    a.download = `${baseName}.xml`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleDownloadAllXMLs = async () => {
    const successfulFiles = files.filter((f) => f.xmlContent && f.xmlContent.trim().length > 0)
    if (successfulFiles.length === 0) {
      alert('Nenhum conteúdo XML válido disponível para download.')
      return
    }

    try {
      setIsDownloading(true)
      const zip = new JSZip()
      successfulFiles.forEach((file) => {
        const baseName = file.fileName.replace(/\.(pdf|xml)$/i, '')
        zip.file(`${baseName}.xml`, file.xmlContent)
      })

      const content = await zip.generateAsync({ type: 'blob' })
      const url = URL.createObjectURL(content)
      const a = document.createElement('a')
      a.href = url
      a.download = `notas_fiscais_xmls_${Date.now()}.zip`
      a.click()
      URL.revokeObjectURL(url)
      logRealtimeActivity(
        'export_zip',
        'Download de Lote de XMLs (ZIP)',
        `Exportou pacote compactado ZIP com ${successfulFiles.length} arquivos XML de NF-e.`,
        { filesCount: successfulFiles.length }
      )
    } catch (err) {
      console.error('Erro ao gerar ZIP de XMLs:', err)
      alert('Erro ao gerar arquivo ZIP com os XMLs.')
    } finally {
      setIsDownloading(false)
    }
  }

  // Estados e funções para Alerta por Voz (Web Speech API)
  const [voiceAlertEnabled, setVoiceAlertEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('nfe_voice_alert_enabled')
      return saved !== null ? saved === 'true' : true
    }
    return true
  })

  const speakText = useCallback((text: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return
    try {
      window.speechSynthesis.cancel()
      const utterance = new SpeechSynthesisUtterance(text)
      utterance.lang = 'pt-BR'
      utterance.rate = 1.0
      utterance.pitch = 1.0

      const voices = window.speechSynthesis.getVoices()
      const ptVoice = voices.find((v) => v.lang.startsWith('pt'))
      if (ptVoice) {
        utterance.voice = ptVoice
      }

      window.speechSynthesis.speak(utterance)
    } catch (err) {
      console.warn('Erro na síntese de voz:', err)
    }
  }, [])

  const toggleVoiceAlert = (enabled: boolean) => {
    setVoiceAlertEnabled(enabled)
    if (typeof window !== 'undefined') {
      localStorage.setItem('nfe_voice_alert_enabled', String(enabled))
    }
    if (enabled) {
      speakText('Alerta por voz ativado para o Painel de Conferência de Notas.')
    } else {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel()
      }
    }
  }

  const checkAndSpeakDivergencesXML = useCallback(
    (itemsList: ProcessedFile[]) => {
      if (!voiceAlertEnabled) return

      const divergentItems = itemsList.filter((f) => {
        if (!f.nfeData) return false
        const vCNPJ = f.nfeData.verificacaoCNPJ || verifyChaveCNPJ(
          f.nfeData.chaveAcesso,
          f.nfeData.emitente.cnpj,
          f.nfeData.destinatario.cpfCnpj
        )
        return vCNPJ.confrontoChaveXDest === 'DIVERGENTES'
      })

      if (divergentItems.length === 1) {
        const item = divergentItems[0]
        const docNum = item.nfeData?.numero
          ? `nota fiscal número ${item.nfeData.numero}`
          : `arquivo ${item.fileName}`
        speakText(
          `Atenção! CNPJ da Chave de Acesso é divergente do Destinatário na ${docNum}.`
        )
      } else if (divergentItems.length > 1) {
        speakText(
          `Atenção! Foram encontradas ${divergentItems.length} notas fiscais com CNPJ da Chave de Acesso divergente do Destinatário.`
        )
      }
    },
    [voiceAlertEnabled, speakText]
  )

  const processXMLContent = async (
    fileName: string,
    originalPath: string,
    content: string
  ): Promise<ProcessedFile> => {
    try {
      const data = normalizeNfeRecipient(parseNFE(content))
      return {
        fileName,
        originalPath,
        xmlContent: content,
        nfeData: data,
        error: null,
        fileType: 'xml',
        isPdf: false,
      }
    } catch (err) {
      console.error(`Erro ao processar ${fileName}:`, err)
      return {
        fileName,
        originalPath,
        xmlContent: content,
        nfeData: null,
        error: 'Erro ao processar arquivo XML',
        fileType: 'xml',
        isPdf: false,
      }
    }
  }

  const fileToBase64 = (file: File | Blob): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => {
        const result = reader.result as string
        const base64 = result.split(',')[1] || result
        resolve(base64)
      }
      reader.onerror = (error) => reject(error)
      reader.readAsDataURL(file)
    })
  }

  const convertPDFToXMLAndParse = async (
    fileName: string,
    originalPath: string,
    fileOrBlob: File | Blob,
    railway: Ferrovia
  ): Promise<ProcessedFile[]> => {
    const dclTransbordoPromise = railway === 'RUMO'
      ? fileOrBlob.arrayBuffer()
          .then(extractPdfTextWithPdfJs)
          .then(({ text }) => getDclTransbordoInfo(text))
          .catch((err) => {
            console.warn(`Não foi possível extrair o DCL de ${fileName}:`, err)
            return null
          })
      : null
    const applyDclTransbordo = async (processedFiles: ProcessedFile[]) => {
      if (!dclTransbordoPromise) return processedFiles
      const dclInfo = await dclTransbordoPromise
      if (!dclInfo?.hasDcl) return processedFiles

      return processedFiles.map((processedFile) => processedFile.nfeData
        ? {
            ...processedFile,
            nfeData: {
              ...processedFile.nfeData,
              transbordo: dclInfo.transbordo,
              transbordoCnpj: dclInfo.transbordoCnpj,
              transbordoFromDcl: true,
            },
          }
        : processedFile
      )
    }

    let apiSuccess = false
    let data: any = null

    try {
      const base64Data = await fileToBase64(fileOrBlob)
      const response = await fetch('/api/pdf-to-xml', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileBase64: base64Data, fileName }),
      })

      if (response.ok) {
        const responseText = await response.text()
        try {
          data = JSON.parse(responseText)
          if (data && (data.xml || (data.items && data.items.length > 0))) {
            apiSuccess = true
          }
        } catch (parseErr) {
          try {
            const cleanedText = responseText.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
            data = JSON.parse(cleanedText)
            if (data && (data.xml || (data.items && data.items.length > 0))) {
              apiSuccess = true
            }
          } catch (retryErr) {
            // Ignora falha de parse do servidor e usa fallback do cliente
          }
        }
      }
    } catch (apiErr) {
      // Servidor inacessível, cai no processamento direto no navegador
    }

    if (apiSuccess && data) {
      if (data.items && Array.isArray(data.items) && data.items.length > 0) {
        const processedFiles = await Promise.all(data.items.map(async (it: any) => {
          const resolved = await prioritizeSavedRecipient({
            xml: it.xml,
            parsedData: it.parsedData || data.parsedData,
          })
          const nfeData = resolved.xml ? normalizeNfeRecipient(parseNFE(resolved.xml)) : null
          return {
            fileName: it.fileName || fileName,
            originalPath,
            xmlContent: resolved.xml,
            nfeData,
            error: nfeData ? null : 'Não foi possível interpretar os dados do PDF.',
            fileType: 'pdf' as const,
            isPdf: true,
            parsedData: resolved.parsedData,
            rawSnippet: resolved.parsedData?.rawSnippet || '',
          }
        }))
        return applyDclTransbordo(processedFiles)
      }

      if (data.xml) {
        const resolved = await prioritizeSavedRecipient({ xml: data.xml, parsedData: data.parsedData })
        const nfeData = resolved.xml ? normalizeNfeRecipient(parseNFE(resolved.xml)) : null
        return applyDclTransbordo([{
          fileName,
          originalPath,
          xmlContent: resolved.xml,
          nfeData,
          error: nfeData ? null : 'Não foi possível interpretar os dados do PDF.',
          fileType: 'pdf' as const,
          isPdf: true,
          parsedData: resolved.parsedData,
          rawSnippet: resolved.parsedData?.rawSnippet || '',
        }])
      }
    }

    // Fallback 100% no navegador (Client-Side) com pdfjs-dist
    try {
      const fileToParse = fileOrBlob instanceof File ? fileOrBlob : new File([fileOrBlob], fileName, { type: 'application/pdf' })
      const clientResult = await parsePdfClientSide(fileToParse, fileName)

      if (clientResult.items && clientResult.items.length > 0) {
        const processedFiles = await Promise.all(clientResult.items.map(async (it: any) => {
          const resolved = await prioritizeSavedRecipient({ xml: it.xml, parsedData: it.parsedData })
          return {
            fileName: it.fileName || fileName,
            originalPath,
            xmlContent: resolved.xml,
            nfeData: resolved.xml
              ? normalizeNfeRecipient(parseNFE(resolved.xml))
              : it.nfeData
                ? normalizeNfeRecipient(it.nfeData)
                : null,
            error: resolved.xml ? null : 'Não foi possível interpretar os dados do PDF.',
            fileType: 'pdf' as const,
            isPdf: true,
            parsedData: resolved.parsedData,
            rawSnippet: resolved.parsedData?.rawSnippet || '',
          }
        }))
        return applyDclTransbordo(processedFiles)
      }

      const resolved = await prioritizeSavedRecipient({
        xml: clientResult.xml,
        parsedData: clientResult.parsedData,
      })
      return applyDclTransbordo([{
        fileName,
        originalPath,
        xmlContent: resolved.xml || '',
        nfeData: resolved.xml
          ? normalizeNfeRecipient(parseNFE(resolved.xml))
          : clientResult.nfeData
            ? normalizeNfeRecipient(clientResult.nfeData)
            : null,
        error: resolved.xml ? null : 'Não foi possível interpretar os dados do PDF.',
        fileType: 'pdf' as const,
        isPdf: true,
        parsedData: resolved.parsedData,
        rawSnippet: resolved.parsedData?.rawSnippet || '',
      }])
    } catch (clientErr: any) {
      return applyDclTransbordo([{
        fileName,
        originalPath,
        xmlContent: '',
        nfeData: null,
        error: clientErr.message || 'Erro ao processar PDF.',
        fileType: 'pdf' as const,
        isPdf: true,
      }])
    }
  }

  const handleAnalyzeGeneratedXML = async (fileName: string, xmlContent: string) => {
    setIsProcessing(true)
    const result = await processXMLContent(fileName, fileName, xmlContent)
    setFiles([result])
    setIsProcessing(false)
    setConverterMode('xml-to-pdf')
    setActiveTab('dashboard')
    checkAndSpeakDivergencesXML([result])

    if (result.nfeData) {
      const termUpper = result.nfeData.terminalEntrega?.toUpperCase() || ''
      const hasTes = termUpper.includes('TES')
      const hasTeg = termUpper.includes('TEG')
      const hasTeag = termUpper.includes('TEAG')
      const hasUltrafertil = termUpper.includes('ULTRAFERTIL')
      const identifiedTerms = []
      if (hasUltrafertil) identifiedTerms.push('ULTRAFERTIL')
      if (hasTes) identifiedTerms.push('TES')
      if (hasTeag) identifiedTerms.push('TEAG')
      else if (hasTeg) identifiedTerms.push('TEG')
      if (identifiedTerms.length > 0) {
        console.log(`[Terminal Identificado]: ${identifiedTerms.join(', ')}`)
      }
    }
  }

  interface ZipFileData {
    files: ProcessedFile[]
    otherFiles: { path: string; content: Blob }[]
  }

  const cancelAndClearProcessing = useCallback((clearResults = true) => {
    // 1. Invalida imediatamente a sessão de processamento em andamento
    activeProcessSessionRef.current += 1
    isCancelledRef.current = true
    setIsProcessing(false)

    // 2. Limpa o valor físico dos inputs para que possam disparar onChange novamente
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
    if (folderInputRef.current) {
      folderInputRef.current.value = ''
    }

    // 3. Cancela qualquer sintetizador de voz que esteja alertando em paralelo
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel()
    }

    // 4. Limpa a lista de arquivos da interface e remove os espelhos e arquivos correspondentes do banco
    if (clearResults) {
      setFiles([])
      setOtherZipFiles([])
      setActiveCompositionName('')
      resetActiveConferenceSnapshotId()
      deleteLiveConferenceDashboard().catch(() => {})
      clearConferenceDashboardHistory().catch(() => {})
      purgeInputFiles(0).catch(() => {})
    }
  }, [])

  const processZipFile = async (
    zipFile: File,
    typeFilter: 'all' | 'xml' | 'pdf' = processFileType,
    sessionId: number | undefined,
    railway: Ferrovia
  ): Promise<ZipFileData> => {
    const isAborted = () =>
      isCancelledRef.current || (sessionId !== undefined && activeProcessSessionRef.current !== sessionId)

    if (isAborted()) return { files: [], otherFiles: [] }

    const zip = new JSZip()
    const contents = await zip.loadAsync(zipFile)
    if (isAborted()) return { files: [], otherFiles: [] }

    const results: ProcessedFile[] = []
    const otherFiles: { path: string; content: Blob }[] = []

    const allFiles = Object.keys(contents.files).filter(
      (name) => !contents.files[name].dir
    )

    const pdfQueue: { fileName: string; filePath: string; pdfBlob: Blob }[] = []

    for (const filePath of allFiles) {
      if (isAborted()) break
      const fileName = filePath.split('/').pop() || filePath
      const lowerPath = filePath.toLowerCase()
      
      if (lowerPath.endsWith('.xml')) {
        if (typeFilter === 'pdf') continue // Ignora XML se o filtro for apenas PDF
        const fileContent = await contents.files[filePath].async('string')
        if (isAborted()) break
        const result = await processXMLContent(fileName, filePath, fileContent)
        if (isAborted()) break
        results.push(result)
      } else if (lowerPath.endsWith('.pdf')) {
        if (typeFilter === 'xml') continue // Ignora PDF se o filtro for apenas XML
        const pdfBlob = await contents.files[filePath].async('blob')
        if (isAborted()) break
        pdfQueue.push({ fileName, filePath, pdfBlob })
      } else {
        const content = await contents.files[filePath].async('blob')
        if (isAborted()) break
        otherFiles.push({ path: filePath, content })
      }
    }

    if (pdfQueue.length > 0 && !isAborted()) {
      const CONCURRENCY_LIMIT = 6
      const pdfWorker = async () => {
        while (pdfQueue.length > 0) {
          if (isAborted()) {
            pdfQueue.length = 0
            break
          }
          const item = pdfQueue.shift()
          if (!item) break
          const pdfResults = await convertPDFToXMLAndParse(item.fileName, item.filePath, item.pdfBlob, railway)
          if (isAborted()) break
          results.push(...pdfResults)
        }
      }
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY_LIMIT, pdfQueue.length) }, pdfWorker))
    }

    if (isAborted()) {
      return { files: [], otherFiles: [] }
    }

    return { files: results, otherFiles }
  }

  const processFiles = useCallback(async (
    selectedFiles: FileList | File[],
    overrideFileType: 'all' | 'xml' | 'pdf',
    compositionName: string,
    railway: Ferrovia
  ) => {
    // Registra nova sessão de processamento e cancela qualquer anterior
    const currentSession = ++activeProcessSessionRef.current
    isCancelledRef.current = false
    const isAborted = () => isCancelledRef.current || activeProcessSessionRef.current !== currentSession

    const typeFilter = overrideFileType || processFileType
    resetActiveConferenceSnapshotId()
    setVisitedConferenceTabs(new Set([activeTab]))
    setIsProcessing(true)
    setFiles([])
    setOtherZipFiles([])

    interface WorkItem {
      fileName: string
      filePath: string
      type: 'xml' | 'pdf' | 'unsupported'
      contentOrBlob: string | File | Blob
    }

    const workItems: WorkItem[] = []
    const allOtherFiles: { path: string; content: Blob }[] = []
    const directResults: ProcessedFile[] = []

    for (const file of Array.from(selectedFiles)) {
      if (isAborted()) return
      const fileName = file.name.toLowerCase()

      if (fileName.endsWith('.zip')) {
        try {
          const zipData = await processZipFile(file, typeFilter, currentSession, railway)
          if (isAborted()) return
          directResults.push(...zipData.files)
          allOtherFiles.push(...zipData.otherFiles)
        } catch (err) {
          console.error(`[v0] Erro ao processar o arquivo ZIP '${file.name}':`, err)
        }
      } else if (fileName.endsWith('.xml')) {
        if (typeFilter === 'pdf') continue // Filtro apenas PDF ativo
        const content = await file.text()
        if (isAborted()) return
        const origPath = (file as any).originalPath || (file as any).filePath || file.webkitRelativePath || file.name
        workItems.push({
          fileName: file.name,
          filePath: origPath,
          type: 'xml',
          contentOrBlob: content,
        })
      } else if (fileName.endsWith('.pdf')) {
        if (typeFilter === 'xml') continue // Filtro apenas XML ativo
        const origPath = (file as any).originalPath || (file as any).filePath || file.webkitRelativePath || file.name
        workItems.push({
          fileName: file.name,
          filePath: origPath,
          type: 'pdf',
          contentOrBlob: file,
        })
      }
    }

    if (isAborted()) return

    if (workItems.length === 0 && directResults.length === 0) {
      setIsProcessing(false)
      if (typeFilter === 'xml') {
        alert("Nenhum arquivo XML (.xml) encontrado na seleção. O filtro 'Processar apenas XML' está ativo.")
      } else if (typeFilter === 'pdf') {
        alert("Nenhum arquivo PDF (.pdf) encontrado na seleção. O filtro 'Processar apenas PDFs' está ativo.")
      } else {
        alert("Nenhum arquivo de nota fiscal (XML, PDF ou ZIP) válido foi encontrado na seleção.")
      }
      return
    }

    let results = deduplicateNfesByAccessKey(directResults)
    const CONCURRENCY_LIMIT = 6
    const pdfQueue = workItems.filter(w => w.type === 'pdf')

    // Process XMLs and unsupported immediately
    for (const item of workItems) {
      if (isAborted()) return
      if (item.type === 'xml') {
        const res = await processXMLContent(item.fileName, item.filePath, item.contentOrBlob as string)
        if (isAborted()) return
        results = deduplicateNfesByAccessKey([...results, res])
      } else if (item.type === 'unsupported') {
        results.push({
          fileName: item.fileName,
          originalPath: item.filePath,
          xmlContent: '',
          nfeData: null,
          error: 'Formato não suportado. Use XML, PDF ou ZIP.',
        })
      }
    }

    if (isAborted()) return
    setFiles([...results])

    // Process PDFs concurrently in batches of 6 with live updates
    if (pdfQueue.length > 0) {
      const worker = async () => {
        while (pdfQueue.length > 0) {
          if (isAborted()) {
            pdfQueue.length = 0
            break
          }
          const item = pdfQueue.shift()
          if (!item) break
          const pdfResults = await convertPDFToXMLAndParse(item.fileName, item.filePath, item.contentOrBlob as File | Blob, railway)
          if (isAborted()) break
          results = deduplicateNfesByAccessKey([...results, ...pdfResults])
          setFiles([...results])
        }
      }
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY_LIMIT, pdfQueue.length) }, worker))
    }

    if (isAborted()) return

    setOtherZipFiles(allOtherFiles)
    setIsProcessing(false)
    checkAndSpeakDivergencesXML(results)

    if (results.some(r => r.nfeData)) {
      const hasTes = results.some(r => r.nfeData?.terminalEntrega?.toUpperCase().includes('TES'))
      const hasTeg = results.some(r => r.nfeData?.terminalEntrega?.toUpperCase().includes('TEG'))
      const hasTeag = results.some(r => r.nfeData?.terminalEntrega?.toUpperCase().includes('TEAG'))
      const hasUltrafertil = results.some(r => r.nfeData?.terminalEntrega?.toUpperCase().includes('ULTRAFERTIL'))
      const identifiedTerms = []
      if (hasUltrafertil) identifiedTerms.push('ULTRAFERTIL')
      if (hasTes) identifiedTerms.push('TES')
      if (hasTeag) identifiedTerms.push('TEAG')
      else if (hasTeg) identifiedTerms.push('TEG')
      if (identifiedTerms.length > 0) {
        console.log(`[Terminais Identificados no Lote]: ${identifiedTerms.join(', ')}`)
      }
    }

    if (results.length > 0) {
      const validNotes = results.filter((r) => r.nfeData !== null)
      const totalVal = validNotes.reduce((acc, f) => acc + (f.nfeData?.impostos?.valorTotal || 0), 0)
      const totalDiv = validNotes.filter((f) => {
        const n = f.nfeData
        if (!n?.chaveAcesso || !n.emitente?.cnpj || !n.destinatario?.cpfCnpj) return false
        return verifyChaveCNPJ(n.chaveAcesso, n.emitente.cnpj, n.destinatario.cpfCnpj).confrontoChaveXDest === 'DIVERGENTES'
      }).length

      logRealtimeActivity(
        'upload_nfe',
        `Composição ${compositionName}: ${results.length} ${results.length === 1 ? 'nota processada' : 'notas processadas'}`,
        `Composição: ${compositionName}. Processou ${results.length} arquivo(s) (${validNotes.length} válido(s), total de R$ ${totalVal.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}). ${totalDiv > 0 ? `Detectadas ${totalDiv} divergência(s) Chave x CNPJ.` : 'Nenhuma divergência.'}`,
        {
          filesCount: results.length,
          totalValor: totalVal,
          divergentCount: totalDiv,
        }
      )

      if (totalDiv > 0) {
        logRealtimeActivity(
          'divergence_found',
          `Alerta: ${totalDiv} Divergência(s) Chave x Destinatário`,
          `O lote atual contém ${totalDiv} nota(s) fiscal(is) com divergência de CNPJ na Chave de Acesso.`,
          { divergentCount: totalDiv }
        )
      }

      // Registra os arquivos na telemetria de auditoria
      const filesToRecord = results.map((r) => {
        const isXml = r.fileName.toLowerCase().endsWith('.xml')
        const n = r.nfeData
        const hasDiv = Boolean(n?.chaveAcesso && n?.emitente?.cnpj && n?.destinatario?.cpfCnpj && verifyChaveCNPJ(n.chaveAcesso, n.emitente.cnpj, n.destinatario.cpfCnpj).confrontoChaveXDest === 'DIVERGENTES')
        const fileType: 'XML_NFE' | 'PDF_DANFE' = isXml ? 'XML_NFE' : 'PDF_DANFE'
        const status: 'COM_DIVERGENCIA' | 'CONFERIDO' = (hasDiv || r.error) ? 'COM_DIVERGENCIA' : 'CONFERIDO'
        return {
          fileName: r.fileName,
          fileType,
          itemsCount: 1,
          totalValor: n?.impostos?.valorTotal || 0,
          divergencesCount: hasDiv ? 1 : 0,
          status,
        }
      })
      logInputedFiles(filesToRecord)

      // Transmite espelho do dashboard da conferência para o Monitor Realtime (uma única publicação na nuvem)
      try {
        const snap = buildConferenceDashboardSnapshot(
          results,
          user?.displayName || undefined,
          undefined,
          user?.email || undefined
        )
        publishConferenceDashboard(snap, true)
      } catch (err) {
        console.warn('Erro ao transmitir snapshot do dashboard para realtime:', err)
      }
    }
  }, [activeTab, checkAndSpeakDivergencesXML, processFileType, user])

  const requestCompositionName = useCallback((
    filesToProcess: FileList | File[],
    typeFilter: 'all' | 'xml' | 'pdf' = processFileType
  ) => {
    const selectedFiles = Array.from(filesToProcess)
    if (selectedFiles.length === 0) return

    setPendingCompositionUpload({ files: selectedFiles, typeFilter })
    setCompositionName('')
    setSelectedRailway('')
    setIsCompositionDialogOpen(true)
  }, [processFileType])

  const handleCompositionSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const name = compositionName.trim()
    if (!pendingCompositionUpload || !name || !selectedRailway) return

    const { files: selectedFiles, typeFilter } = pendingCompositionUpload
    setActiveCompositionName(name)
    setIsCompositionDialogOpen(false)
    setPendingCompositionUpload(null)
    void processFiles(selectedFiles, typeFilter, name, selectedRailway)
  }

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = e.target.files
    if (selectedFiles && selectedFiles.length > 0) {
      requestCompositionName(selectedFiles, processFileType)
    }
    // Limpar o valor do input imediatamente para permitir selecionar novamente os mesmos arquivos
    e.target.value = ''
  }

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault()
      setIsDragOver(false)
      if (e.dataTransfer) {
        const extractedFiles = await getAllFilesFromDataTransfer(e.dataTransfer, processFileType)
        if (extractedFiles.length > 0) {
          requestCompositionName(extractedFiles, processFileType)
        }
      }
    },
    [requestCompositionName, processFileType]
  )

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setIsDragOver(true)
  }, [])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setIsDragOver(false)
  }, [])

  const handleDownloadPDF = async (processedFile: ProcessedFile) => {
    if (!processedFile.nfeData) return;

    const doc = generatePDF(processedFile.nfeData);
    const baseName = processedFile.fileName.replace(/\.xml$/i, '');
    const fileName = `NF_${processedFile.nfeData.numero || baseName}_${Date.now()}.pdf`;
    doc.save(fileName);
  }

  const [isDownloading, setIsDownloading] = useState(false)

  const handleDownloadAllPDFs = async () => {
    const successfulFiles = files.filter((f) => f.nfeData !== null);
    if (successfulFiles.length === 0) return;

    if (successfulFiles.length === 1 && otherZipFiles.length === 0) {
      handleDownloadPDF(successfulFiles[0]);
      return;
    }

    setIsDownloading(true);

    try {
      const zip = new JSZip();

      for (const file of files) {
        const normalizedPath = file.originalPath.replace(/\\/g, "/");
        const lastSlashIndex = normalizedPath.lastIndexOf('/');
        const folderPath = lastSlashIndex > -1 ? normalizedPath.substring(0, lastSlashIndex + 1) : '';

        if (file.xmlContent) {
          zip.file(normalizedPath, file.xmlContent);
        }

        if (file.nfeData) {
          try {
            const doc = generatePDF(file.nfeData);
            const pdfBlob = doc.output("blob");
            const baseName = file.fileName.replace(/\.xml$/i, '');
            const pdfFileName = `${file.nfeData.numero || baseName}.pdf`;
            const fullPdfPath = `${folderPath}${pdfFileName}`;
            zip.file(fullPdfPath, pdfBlob);
          } catch (pdfErr) {
            console.error(`[v0] Erro ao gerar PDF para: ${file.fileName}`, pdfErr);
          }
        }
      }

      for (const otherFile of otherZipFiles) {
        const normalizedPath = otherFile.path.replace(/\\/g, "/");
        zip.file(normalizedPath, otherFile.content);
      }

      const zipBlob = await zip.generateAsync({ type: 'blob' });
      
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `notas_fiscais_convertidas_${Date.now()}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      logRealtimeActivity(
        'export_zip',
        'Download de Lote de PDFs (ZIP)',
        `Gerou e baixou arquivo compactado ZIP contendo ${successfulFiles.length} DANFEs convertidas.`,
        { filesCount: successfulFiles.length }
      );
    } catch (err) {
      console.error('[v0] Erro ao gerar ZIP:', err);
      alert('Erro ao gerar o arquivo ZIP. Verifique o console para mais detalhes.');
    } finally {
      setIsDownloading(false);
    }
  };

  /**
   * Extrai o peso fiscal real da nota fiscal (idêntico à lógica do Exportar CCT).
   * Prioriza a quantidade do produto da DANFE (prodQCom / itens), convertendo toneladas para kg se necessário.
   */
  const extrairPesoFiscalDaNota = (file: {
    nfeData?: NFEData | null
    parsedData?: any
    isPdf?: boolean
    fileType?: string
    fileName?: string
    xmlContent?: string
  }): number => {
    const nfe = file.nfeData;
    const parsed = file.parsedData;

    const pesoLiquido = nfe?.transportador?.pesoLiquido
      ? Number(nfe.transportador.pesoLiquido)
      : parsed?.pesoLiquido
      ? Number(parsed.pesoLiquido)
      : 0;

    const parsedProductQuantity = Number(parsed?.prodQCom) || 0;
    const parsedProductUnit = String(parsed?.prodUCom || '').trim().toUpperCase();
    const itemQuantity =
      nfe?.itens?.reduce((acc, item) => acc + (Number(item.quantidade) || 0), 0) ??
      parsed?.itens?.reduce((acc: number, item: any) => acc + (Number(item.quantidade) || 0), 0) ??
      0;
    const itemUnit = String(nfe?.itens?.[0]?.unidade || parsed?.itens?.[0]?.unidade || '')
      .trim()
      .toUpperCase();
    const productQuantity = parsedProductQuantity > 0 ? parsedProductQuantity : itemQuantity;
    const productUnit = parsedProductQuantity > 0 ? parsedProductUnit : itemUnit;
    const isTonnes = /^(TON|TONELADA|TONELADAS|TO|T)$/.test(productUnit);

    // Peso fiscal vem da quantidade da mercadoria na DANFE (convertendo toneladas para kg).
    const pesoFiscal =
      productQuantity > 0
        ? productQuantity * (isTonnes ? 1000 : 1)
        : pesoLiquido ||
          Number(nfe?.transportador?.quantidade) ||
          Number(parsed?.quantidade) ||
          Number(parsed?.peso) ||
          0;

    return Number(pesoFiscal) || 0;
  };

  const handleDownloadExcel = async () => {
    const successfulFiles = files.filter((f) => f.nfeData !== null);
    if (successfulFiles.length === 0) return;

    setIsExportingExcelWithAI(true);
    let currentAuditMap: Record<string, WeightAuditItemResult> = { ...aiAuditMap };

    try {
      // 1. Identificar todas as notas que foram processadas a partir de PDF
      const pdfFiles = successfulFiles.filter(
        (f) => f.isPdf || f.fileType === 'pdf' || f.fileName.toLowerCase().endsWith('.pdf') || !f.xmlContent?.startsWith('<?xml')
      );

      // 2. Se houver notas de PDF, garantir a conferência da IA para 100% delas alimentando com o peso fiscal
      if (pdfFiles.length > 0) {
        const itemsToAudit = pdfFiles.map((f) => {
          const pesoFiscal = extrairPesoFiscalDaNota(f);

          return {
            id: f.nfeData?.chaveAcesso || f.fileName,
            fileName: f.fileName,
            chave: f.nfeData?.chaveAcesso,
            numero: f.nfeData?.numero,
            serie: f.nfeData?.serie,
            pesoLido: pesoFiscal,
            snippet: f.rawSnippet || f.parsedData?.rawSnippet || '',
            xmlContent: f.xmlContent,
            isPdf: true,
          };
        });

        currentAuditMap = await conferirQuantidadesNotasPdfComIA(itemsToAudit, currentAuditMap);
        setAiAuditMap(currentAuditMap);
      }

      // 3. Montar dados para exportação com Peso Fiscal idêntico à CCT
      const dataToExport = [];
      const divergentDataToExport: any[][] = [];
      const aiAuditReportRows: any[][] = [];

      const headers = [
        "Arquivo",
        "Tipo Arquivo",
        "Chave de Acesso",
        "CNPJ na Chave",
        "Destinatário CNPJ",
        "Destinatário Razão Social",
        "Nomenclatura",
        "Nomenclatura Remetente",
        "Contrato",
        "Validação CNPJ (Chave x Destinatário)",
        "Confronto Chave vs Destinatário",
        "Comprovação da Divergência / Detalhes",
        "Emitente CNPJ",
        "Emitente Razão Social",
        "Numero NFe",
        "Série",
        "Data Emissão",
        "CFOP",
        "Peso Fiscal",
        "Quantidade",
        "Quantidade (Conferida por IA)",
        "Status Conferência IA",
        "Origem / Detalhes IA",
        "Quantidade Original (Sistema)",
        "Valor Total (R$)",
        "Terminal de Entrega",
        "Transbordo",
        "CNPJ Transbordo",
        "Retirada",
        "Tipo Produto"
      ];

      const divergentHeaders = [
        "Arquivo",
        "Tipo Arquivo",
        "Chave de Acesso",
        "CNPJ na Chave",
        "Destinatário CNPJ",
        "Destinatário Razão Social",
        "Nomenclatura",
        "Nomenclatura Remetente",
        "Contrato",
        "Validação CNPJ (Chave x Destinatário)",
        "Confronto Chave vs Destinatário",
        "Comprovação da Divergência / Detalhes",
        "Emitente CNPJ",
        "Emitente Razão Social",
        "Numero NFe",
        "Série",
        "Data Emissão",
        "CFOP",
        "Peso Fiscal",
        "Quantidade (Conferida)",
        "Status Conferência IA",
        "Valor Total (R$)",
        "Terminal de Entrega",
        "Transbordo",
        "CNPJ Transbordo"
      ];

      const aiReportHeaders = [
        "Arquivo",
        "Número NF",
        "Chave de Acesso",
        "Quantidade Inicial (Sistema)",
        "Quantidade Real (Conferida pela IA)",
        "Status da Auditoria IA",
        "Veredito da IA",
        "Explicação / Origem do Valor",
        "Confiança",
        "Modo Utilizado"
      ];

      for (const file of successfulFiles) {
        if (file.nfeData) {
          const isPdf = file.isPdf || file.fileType === 'pdf' || file.fileName.toLowerCase().endsWith('.pdf') || !file.xmlContent?.startsWith('<?xml');
          const key = file.nfeData.chaveAcesso;
          const mainId = key || file.fileName;

          const vCNPJ = file.nfeData.verificacaoCNPJ || verifyChaveCNPJ(
            key,
            file.nfeData.emitente.cnpj,
            file.nfeData.destinatario.cpfCnpj
          );

          // Extrair peso fiscal exato da nota (mesma lógica do Exportar CCT)
          const pesoFiscal = extrairPesoFiscalDaNota(file);

          let quantidadeFinal = pesoFiscal;
          let quantidadeIaExport: any = isPdf ? pesoFiscal : 'N/A (XML Original)';
          let statusIaExport = isPdf ? 'Peso Fiscal DANFE' : 'XML Original';
          let detalhesIaExport = isPdf ? 'Peso fiscal obtido da quantidade do produto na DANFE' : '';

          if (isPdf) {
            const conf = obterQuantidadeConferidaIA(mainId, pesoFiscal, currentAuditMap, undefined, file.fileName);
            if (conf?.explicacao) {
              detalhesIaExport = conf.explicacao;
            }

            const itemAudit = currentAuditMap[mainId] || currentAuditMap[file.fileName];
            aiAuditReportRows.push([
              file.fileName,
              file.nfeData.numero,
              key,
              pesoFiscal,
              pesoFiscal,
              'OK',
              itemAudit?.veredito || 'Peso fiscal apurado da DANFE',
              detalhesIaExport,
              itemAudit?.confianca || 'ALTA',
              itemAudit?.modoUtilizado || 'DANFE_PESO_FISCAL'
            ]);
          }

          const details = getNoteDetails(file);

          const emitCNPJ = details.emitCNPJ || file.nfeData.emitente?.cnpj || vCNPJ.emitenteCnpjRaw || "N/I";
          const emitNome = details.emitNome && details.emitNome !== "Não informado" ? details.emitNome : (file.nfeData.emitente?.nome || "N/I");
          
          let destCNPJ = details.destCNPJ || file.nfeData.destinatario?.cpfCnpj || vCNPJ.destinatarioCnpjRaw || "";
          if (destCNPJ === "NÃO INFORMADO") destCNPJ = "";

          let finalDestNome = (details.destNome && details.destNome !== "Não informado" && details.destNome !== "DESTINATÁRIO NÃO IDENTIFICADO")
            ? details.destNome
            : (file.nfeData.destinatario?.nome && file.nfeData.destinatario.nome !== "DESTINATÁRIO NÃO IDENTIFICADO" && file.nfeData.destinatario.nome !== "NÃO INFORMADO")
            ? file.nfeData.destinatario.nome
            : (file.parsedData?.destNome && file.parsedData.destNome !== "DESTINATÁRIO NÃO IDENTIFICADO" && file.parsedData.destNome !== "Não informado")
            ? file.parsedData.destNome
            : "";

          if ((!finalDestNome || finalDestNome === "Não informado" || finalDestNome === "DESTINATÁRIO NÃO IDENTIFICADO") && destCNPJ) {
            const cad = resolveDestinatarioCadastro(undefined, destCNPJ);
            if (cad?.nome) finalDestNome = cad.nome;
          }

          if ((!finalDestNome || finalDestNome === "Não informado" || finalDestNome === "DESTINATÁRIO NÃO IDENTIFICADO") && emitNome && emitNome !== "N/I" && emitNome !== "Não informado") {
            finalDestNome = emitNome.toUpperCase();
          }

          const destNome = finalDestNome && finalDestNome !== "Não informado" ? finalDestNome : "NÃO INFORMADO";
          const finalDestCnpjFormatted = destCNPJ || "NÃO INFORMADO";

          const terminalEntrega = details.terminal && details.terminal !== "Não Informado" ? details.terminal : (file.nfeData.terminalEntrega || "Não Informado");
          const transbordo = details.transbordo || "Não Informado";
          const transbordoCnpj = details.transbordoCnpj || "-";
          const retirada = details.retirada || file.nfeData.retirada || "-";
          const tipoProduto = details.produto || file.nfeData.tipoProduto || "-";
          const cfop = details.cfop && details.cfop !== "-" ? details.cfop : extractCfopFromNote(file);

          const rowData = [
            file.fileName,
            isPdf ? 'PDF' : 'XML',
            key,
            vCNPJ.chaveCnpj || "N/I",
            finalDestCnpjFormatted,
            destNome,
            getDestinatarioNomenclatureByCnpj(destCNPJ) || '-',
            getRemetenteNomenclatureByCnpj(emitCNPJ) || '-',
            getDestinatarioContractByCnpj(destCNPJ) || '-',
            vCNPJ.statusLabel,
            vCNPJ.confrontoChaveXDest,
            vCNPJ.details,
            emitCNPJ,
            emitNome,
            file.nfeData.numero,
            file.nfeData.serie || "",
            file.nfeData.dataEmissao,
            cfop,
            pesoFiscal, // Peso Fiscal (idêntico ao Exportar CCT)
            pesoFiscal, // Quantidade
            quantidadeIaExport,
            statusIaExport,
            detalhesIaExport,
            pesoFiscal, // Quantidade Original (Sistema)
            file.nfeData.impostos.valorTotal,
            terminalEntrega,
            transbordo,
            transbordoCnpj,
            retirada,
            tipoProduto
          ];

          dataToExport.push(rowData);

          if (vCNPJ.confrontoChaveXDest === 'DIVERGENTES' || !vCNPJ.isValid) {
            divergentDataToExport.push([
              file.fileName,
              isPdf ? 'PDF' : 'XML',
              key,
              vCNPJ.chaveCnpj || "N/I",
              finalDestCnpjFormatted,
              destNome,
              getDestinatarioNomenclatureByCnpj(destCNPJ) || '-',
              getRemetenteNomenclatureByCnpj(emitCNPJ) || '-',
              getDestinatarioContractByCnpj(destCNPJ) || '-',
              vCNPJ.statusLabel,
              vCNPJ.confrontoChaveXDest,
              vCNPJ.details,
              emitCNPJ,
              emitNome,
              file.nfeData.numero,
              file.nfeData.serie || "",
              file.nfeData.dataEmissao,
              cfop,
              pesoFiscal, // Peso Fiscal
              pesoFiscal, // Quantidade (Conferida)
              statusIaExport,
              file.nfeData.impostos.valorTotal,
              terminalEntrega,
              transbordo,
              transbordoCnpj
            ]);
          }
        }
      }

      const autoFitCols = (rows: any[][]) => {
        const maxLen = rows.reduce((w: number[], r: any[]) => {
          r.forEach((val: any, idx: number) => {
            const valStr = String(val ?? '');
            w[idx] = Math.max(w[idx] || 0, valStr.length);
          });
          return w;
        }, []);
        return maxLen.map((len: number) => ({ wch: Math.min(Math.max(len + 3, 12), 70) }));
      };

      const worksheet = XLSX.utils.aoa_to_sheet([headers, ...dataToExport]);
      worksheet['!cols'] = autoFitCols([headers, ...dataToExport]);

      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, "Notas Fiscais");

      if (divergentDataToExport.length > 0) {
        const divergentWorksheet = XLSX.utils.aoa_to_sheet([divergentHeaders, ...divergentDataToExport]);
        divergentWorksheet['!cols'] = autoFitCols([divergentHeaders, ...divergentDataToExport]);
        XLSX.utils.book_append_sheet(workbook, divergentWorksheet, "Divergências de CNPJ");
      }

      // Aba detalhada da auditoria da IA quando houver notas de PDF
      if (aiAuditReportRows.length > 0) {
        const aiWorksheet = XLSX.utils.aoa_to_sheet([aiReportHeaders, ...aiAuditReportRows]);
        aiWorksheet['!cols'] = autoFitCols([aiReportHeaders, ...aiAuditReportRows]);
        XLSX.utils.book_append_sheet(workbook, aiWorksheet, "Conferência IA (PDFs)");
      }

      const itemsDataToExport: any[][] = [];
      const itemHeaders = ["Chave de Acesso", "Numero NFe", "Código Produto", "Descrição", "NCM", "CFOP", "Quantidade", "Unidade", "Valor Unitário", "Valor Total", "Origem Quantidade"];

      for (const file of successfulFiles) {
        if (file.nfeData && file.nfeData.itens) {
          const isPdf = file.isPdf || file.fileType === 'pdf' || file.fileName.toLowerCase().endsWith('.pdf') || !file.xmlContent?.startsWith('<?xml');
          const pesoFiscal = extrairPesoFiscalDaNota(file);

          file.nfeData.itens.forEach((item) => {
            const parsedProductQuantity = Number(file.parsedData?.prodQCom) || 0;
            const parsedProductUnit = String(file.parsedData?.prodUCom || item.unidade || '').trim().toUpperCase();
            const isTonnes = /^(TON|TONELADA|TONELADAS|TO|T)$/.test(parsedProductUnit);

            let itemQtd = Number(item.quantidade) || 0;
            if (isPdf) {
              if (parsedProductQuantity > 0) {
                itemQtd = parsedProductQuantity * (isTonnes ? 1000 : 1);
              } else if (pesoFiscal > 0 && file.nfeData!.itens.length === 1) {
                itemQtd = pesoFiscal;
              }
            } else if (isTonnes && itemQtd > 0 && itemQtd < 500) {
              itemQtd = itemQtd * 1000;
            }

            itemsDataToExport.push([
              file.nfeData!.chaveAcesso,
              file.nfeData!.numero,
              item.codigo,
              item.descricao,
              item.ncm,
              item.cfop,
              itemQtd,
              item.unidade,
              item.valorUnitario,
              item.valorTotal,
              isPdf ? 'DANFE (Peso Fiscal)' : 'Original XML'
            ]);
          });
        }
      }

      if (itemsDataToExport.length > 0) {
        const itemsWorksheet = XLSX.utils.aoa_to_sheet([itemHeaders, ...itemsDataToExport]);
        itemsWorksheet['!cols'] = autoFitCols([itemHeaders, ...itemsDataToExport]);
        XLSX.utils.book_append_sheet(workbook, itemsWorksheet, "Itens das Notas");
      }

      XLSX.writeFile(workbook, `relatorio_nfe_${Date.now()}.xlsx`);
      logRealtimeActivity(
        'export_excel',
        'Exportação de Relatório em Excel com IA',
        `Exportou relatório analítico contendo ${successfulFiles.length} notas (${pdfFiles.length} conferidas pela IA) em planilha Excel (.xlsx).`,
        { filesCount: successfulFiles.length, pdfCount: pdfFiles.length }
      );
    } catch (err: any) {
      console.error('Erro na exportação para Excel com IA:', err);
      alert('Ocorreu um erro ao exportar para Excel: ' + (err.message || 'Falha ao processar'));
    } finally {
      setIsExportingExcelWithAI(false);
    }
  };

  const handleDownloadCCT = async () => {
    const successfulFiles = files.filter((f) => f.nfeData !== null || f.parsedData !== null);
    if (successfulFiles.length === 0) {
      alert("Nenhuma nota processada com sucesso para exportar CCT.");
      return;
    }

    const cctFiles = successfulFiles.filter((file) => {
      const issuerName = [file.nfeData?.emitente?.nome, file.parsedData?.emitNome]
        .filter((value): value is string => typeof value === 'string')
        .join(' ');
      const issuerCnpj = [file.nfeData?.emitente?.cnpj, file.parsedData?.emitCNPJ]
        .filter((value): value is string => typeof value === 'string')
        .join(' ')
        .replace(/\D/g, '');

      return !/CARGILL/i.test(issuerName) && !issuerCnpj.startsWith('60498706');
    });

    if (cctFiles.length === 0) {
      alert("As notas processadas são da Cargill e não serão incluídas na exportação CCT.");
      return;
    }

    setIsExportingCCT(true);
    try {
      let currentAuditMap = { ...aiAuditMap };
      const pdfFiles = cctFiles.filter(
        (f) => f.isPdf || f.fileType === 'pdf' || f.fileName.toLowerCase().endsWith('.pdf') || !f.xmlContent?.startsWith('<?xml')
      );

      // Se houver notas de PDF, garantir a conferência da IA para apuração exata do peso
      if (pdfFiles.length > 0) {
        const itemsToAudit = pdfFiles.map((f) => {
          const pesoLiquido = f.nfeData?.transportador?.pesoLiquido ? Number(f.nfeData.transportador.pesoLiquido) : 0;
          const sumItensQtd = f.nfeData?.itens?.reduce((acc, i) => acc + (Number(i.quantidade) || 0), 0);
          const initialQtd = (pesoLiquido && pesoLiquido > 0)
            ? pesoLiquido
            : (sumItensQtd && sumItensQtd > 0 ? sumItensQtd : (Number(f.nfeData?.transportador?.quantidade) || 0));

          return {
            id: f.nfeData?.chaveAcesso || f.fileName,
            fileName: f.fileName,
            chave: f.nfeData?.chaveAcesso,
            numero: f.nfeData?.numero,
            serie: f.nfeData?.serie,
            pesoLido: initialQtd,
            snippet: f.rawSnippet || f.parsedData?.rawSnippet || '',
            xmlContent: f.xmlContent,
            isPdf: true,
          };
        });

        currentAuditMap = await conferirQuantidadesNotasPdfComIA(itemsToAudit, currentAuditMap);
        setAiAuditMap(currentAuditMap);
      }

      // Deduplicação sem duplicatas baseada na Chave de Acesso
      const uniqueCctMap = new Map<string, { chave: string; dataEmissao: string; pesoFiscal: number }>();

      for (const file of cctFiles) {
        const nfe = file.nfeData;
        const parsed = file.parsedData;
        if (!nfe && !parsed) continue;

        // Chave de acesso limpa (apenas dígitos)
        const rawDigits = (nfe?.chaveAcesso || parsed?.chave || '').replace(/\D/g, '').trim();
        const cleanKey = rawDigits.length === 44 ? rawDigits : (nfe?.chaveAcesso || parsed?.chave || '').trim();

        // Identificador único para deduplicação (se tiver 44 dígitos usa a chave; senão usa numero+serie ou fileName)
        const dedupKey = (cleanKey && cleanKey.length === 44)
          ? cleanKey
          : (nfe?.numero ? `${nfe.numero}_${nfe.serie || '0'}` : file.fileName);

        // Data de emissão
        const rawDate = nfe?.dataEmissao || parsed?.dhEmi || parsed?.dataEmissao || '';
        let dataEmissao = rawDate ? String(rawDate).trim() : '';
        if (/^\d{4}-\d{2}-\d{2}/.test(dataEmissao)) {
          const [y, m, d] = dataEmissao.substring(0, 10).split('-');
          dataEmissao = `${d}/${m}/${y}`;
        } else if (/^\d{2}\/\d{2}\/\d{4}/.test(dataEmissao)) {
          dataEmissao = dataEmissao.substring(0, 10);
        }
        if (!dataEmissao && cleanKey.length === 44) {
          const aamm = cleanKey.substring(2, 6);
          dataEmissao = `01/${aamm.substring(2, 4)}/20${aamm.substring(0, 2)}`;
        }

        // Valores fracionários estão em toneladas e devem ser convertidos para kg; inteiros já estão em kg.
        const pesoFiscalExtraido = extrairPesoFiscalDaNota(file);
        const pesoFiscal = Number.isInteger(pesoFiscalExtraido)
          ? pesoFiscalExtraido
          : Math.round(pesoFiscalExtraido * 1000);

        // Garantir inclusão sem duplicatas (prioriza a entrada com peso > 0)
        if (!uniqueCctMap.has(dedupKey)) {
          uniqueCctMap.set(dedupKey, {
            chave: cleanKey || 'SEM CHAVE',
            dataEmissao: dataEmissao || '-',
            pesoFiscal: Number(pesoFiscal) || 0,
          });
        } else if (pesoFiscal > 0 && uniqueCctMap.get(dedupKey)?.pesoFiscal === 0) {
          uniqueCctMap.set(dedupKey, {
            chave: cleanKey || uniqueCctMap.get(dedupKey)!.chave,
            dataEmissao: dataEmissao || uniqueCctMap.get(dedupKey)!.dataEmissao,
            pesoFiscal: Number(pesoFiscal),
          });
        }
      }

      // Monta as linhas da planilha CCT com as colunas Chave, Data de Emissão e Peso Fiscal
      const headers = ["Chave", "Data de Emissão", "Peso Fiscal"];
      const cctRows: any[][] = [headers];

      for (const item of uniqueCctMap.values()) {
        cctRows.push([
          item.chave,
          item.dataEmissao,
          item.pesoFiscal,
        ]);
      }

      const worksheet = XLSX.utils.aoa_to_sheet(cctRows);

      // Forçar células de Chave e Data como texto explícito ('s') para nunca virar notação científica no Excel
      const range = XLSX.utils.decode_range(worksheet['!ref'] || 'A1:C1');
      for (let R = 1; R <= range.e.r; ++R) {
        const cellChave = XLSX.utils.encode_cell({ r: R, c: 0 });
        if (worksheet[cellChave]) {
          worksheet[cellChave].t = 's';
          worksheet[cellChave].z = '@';
        }
        const cellData = XLSX.utils.encode_cell({ r: R, c: 1 });
        if (worksheet[cellData]) {
          worksheet[cellData].t = 's';
          worksheet[cellData].z = '@';
        }
        const cellPeso = XLSX.utils.encode_cell({ r: R, c: 2 });
        if (worksheet[cellPeso] && typeof worksheet[cellPeso].v === 'number') {
          worksheet[cellPeso].t = 'n';
        }
      }

      // Largura confortável das colunas
      worksheet['!cols'] = [
        { wch: 50 }, // Chave
        { wch: 18 }, // Data de Emissão
        { wch: 18 }, // Peso Fiscal
      ];

      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, "CCT");

      const todayStr = new Date().toISOString().slice(0, 10);
      XLSX.writeFile(workbook, `cct_notas_${todayStr}.xlsx`);

      logRealtimeActivity(
        'export_excel',
        'Exportação de Planilha CCT',
        `Exportou planilha CCT contendo ${uniqueCctMap.size} nota(s) consolidada(s) sem duplicatas.`,
        { uniqueCount: uniqueCctMap.size, totalFiles: cctFiles.length }
      );
    } catch (err: any) {
      console.error('Erro na exportação para CCT:', err);
      alert('Ocorreu um erro ao exportar CCT: ' + (err.message || 'Falha ao processar'));
    } finally {
      setIsExportingCCT(false);
    }
  };

  const handleClear = async () => {
    cancelAndClearProcessing(true)
    resetActiveConferenceSnapshotId()
    try {
      await deleteLiveConferenceDashboard()
      await clearConferenceDashboardHistory()
      await purgeInputFiles(0)
    } catch (err) {
      console.warn('Erro ao limpar espelhos e arquivos do banco:', err)
    }
  }

  const formatCurrency = (value: number) => {
    return value.toLocaleString('pt-BR', {
      style: 'currency',
      currency: 'BRL',
    })
  }

  const successCount = useMemo(() => files.filter((f) => f.nfeData !== null).length, [files])
  const errorCount = useMemo(() => files.filter((f) => f.error !== null).length, [files])

  const divergentCount = useMemo(() => {
    if (isProcessing) return 0

    return files.filter((f) => {
      if (!f.nfeData) return false
      const v = f.nfeData.verificacaoCNPJ || verifyChaveCNPJ(
        f.nfeData.chaveAcesso,
        f.nfeData.emitente.cnpj,
        f.nfeData.destinatario.cpfCnpj
      )
      return v.confrontoChaveXDest === 'DIVERGENTES'
    }).length
  }, [files, isProcessing])
  const isSummaryModule = [
    'conversor-resumo-rumo',
    'conversor-resumo-vli',
    'conversor-resumo-mrs',
  ].includes(converterMode)
  const requestedModule = new URLSearchParams(window.location.search).get('module')

  if (requestedModule === 'conference-tools') {
    return (
      <main className="min-h-screen bg-background p-3 sm:p-4 lg:p-6">
        <div className="mx-auto w-full max-w-7xl">
          <ConferenceToolsTab />
        </div>
      </main>
    )
  }

  if (requestedModule === 'documentation') {
    return (
      <main className="min-h-screen bg-background p-3 sm:p-4 lg:p-6">
        <div className="mx-auto w-full max-w-7xl">
          <DocumentationPanel />
        </div>
      </main>
    )
  }

  if (requestedModule === 'realtime-monitor' && isRealtimeAdmin) {
    return (
      <main className="min-h-screen bg-background p-3 sm:p-4 lg:p-6">
        <div className="mx-auto w-full max-w-none">
          <RealtimeMonitor />
        </div>
      </main>
    )
  }

  return (
    <div className='min-h-screen bg-background p-3 sm:p-4 lg:p-6'>
      <Dialog
        open={isCompositionDialogOpen}
        onOpenChange={(open) => {
          setIsCompositionDialogOpen(open)
          if (!open) setPendingCompositionUpload(null)
        }}
      >
        <DialogContent>
          <form onSubmit={handleCompositionSubmit} className="space-y-5">
            <DialogHeader>
              <DialogTitle>Nome da composição</DialogTitle>
              <DialogDescription>
                Informe a composição e selecione a ferrovia deste lote. O nome e a quantidade de notas processadas aparecerão na linha do tempo do Monitor Realtime.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <label htmlFor="composition-name" className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                Composição
              </label>
              <Input
                id="composition-name"
                value={compositionName}
                onChange={(event) => setCompositionName(event.target.value)}
                placeholder="Ex.: Trem Expresso 123"
                maxLength={60}
                autoFocus
                required
              />
              {pendingCompositionUpload && (
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  {pendingCompositionUpload.files.length} arquivo(s) selecionado(s) para processamento.
                </p>
              )}
            </div>
            <div className="space-y-2">
              <label htmlFor="composition-railway" className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                Ferrovia
              </label>
              <select
                id="composition-railway"
                value={selectedRailway}
                onChange={(event) => {
                  const value = event.target.value
                  setSelectedRailway(value === 'RUMO' || value === 'VLI' || value === 'MRS' ? value : '')
                }}
                required
                className="flex h-10 w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
              >
                <option value="">Selecione a ferrovia</option>
                <option value="RUMO">RUMO</option>
                <option value="VLI">VLI</option>
                <option value="MRS">MRS</option>
              </select>
            </div>
            <DialogFooter className="gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setIsCompositionDialogOpen(false)
                  setPendingCompositionUpload(null)
                }}
              >
                Cancelar
              </Button>
              <Button type="submit" disabled={!compositionName.trim() || !selectedRailway}>
                Processar notas
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <div className='mx-auto w-full max-w-none transition-all'>
        {/* Header Principal com Perfil do Operador Firebase */}
        <div className='mb-6 flex flex-col sm:flex-row items-center justify-between gap-4 pb-4 border-b border-zinc-200/80 dark:border-zinc-800'>
          <div className='flex items-center gap-3 text-center sm:text-left'>
            <div className='inline-flex items-center justify-center rounded-2xl bg-indigo-600/10 dark:bg-indigo-500/20 p-2.5 text-indigo-600 dark:text-indigo-400 shadow-xs shrink-0'>
              <FileText className='h-7 w-7' />
            </div>
            <div>
              <h1 className='text-xl sm:text-2xl font-extrabold tracking-tight text-foreground flex items-center justify-center sm:justify-start gap-2'>
                Sistema de Conferência Fiscal
              </h1>
            </div>
          </div>

          <div className='flex items-center gap-2'>
            {files.length > 0 && !isProcessing && !isConferenceWorkspaceOpen && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isOpeningConferenceWorkspace}
                aria-busy={isOpeningConferenceWorkspace}
                onClick={() => {
                  setIsOpeningConferenceWorkspace(true)
                  window.setTimeout(() => {
                    setIsConferenceWorkspaceOpen(true)
                    setIsOpeningConferenceWorkspace(false)
                  }, 120)
                }}
                className="module-attention gap-1.5 border-rose-300 bg-rose-100 text-rose-900 hover:bg-rose-200 dark:border-rose-700 dark:bg-rose-950 dark:text-rose-100"
                title={isOpeningConferenceWorkspace ? "Abrindo módulos de conferência" : "Reabrir módulos de conferência"}
              >
                {isOpeningConferenceWorkspace
                  ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  : <Eye className="h-3.5 w-3.5" />}
                <span className="hidden sm:inline">
                  {isOpeningConferenceWorkspace ? "Abrindo módulos..." : "Ver módulos"}
                </span>
              </Button>
            )}
            <button
              type="button"
              onClick={() => openModuleInNewTab('conference-tools')}
              className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-bold transition-colors cursor-pointer ${
                converterMode === 'conference-tools'
                  ? 'border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300'
                  : 'border-zinc-200/80 bg-white text-indigo-600 hover:bg-indigo-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-indigo-300 dark:hover:bg-indigo-950/40'
              }`}
              title="Abrir Ferramentas de Conferência"
            >
              <Wrench className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">Ferramentas</span>
            </button>
            {isRealtimeAdmin && (
              <button
                type="button"
                onClick={() => openModuleInNewTab('realtime-monitor')}
                className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-bold transition-colors cursor-pointer ${
                  converterMode === 'realtime-monitor'
                    ? 'border-purple-300 bg-purple-50 text-purple-700 dark:border-purple-700 dark:bg-purple-950/50 dark:text-purple-300'
                    : 'border-zinc-200/80 bg-white text-purple-600 hover:bg-purple-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-purple-300 dark:hover:bg-purple-950/40'
                }`}
                title="Abrir Monitor Realtime"
              >
                <Radio className="h-3.5 w-3.5 shrink-0" />
                <span className="hidden sm:inline">Monitor Realtime</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => openModuleInNewTab('documentation')}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-zinc-200/80 bg-white px-2.5 text-xs font-bold text-indigo-600 transition-colors hover:bg-indigo-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-indigo-300 dark:hover:bg-indigo-950/40"
              title="Abrir Manual e Guia de Instruções do Sistema"
            >
              <BookOpen className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">Guia de Uso</span>
            </button>
            <UserProfileHeader />
          </div>
        </div>

        <div className="mb-2 grid grid-cols-1 gap-2 sm:grid-cols-3" role="tablist" aria-label="Módulos principais">
          {([
            { id: 'rumo', label: 'Resumo Rumo', mode: 'conversor-resumo-rumo', activeStyle: 'border-teal-400 bg-white text-zinc-900 shadow-xs ring-1 ring-teal-400/30 dark:border-teal-500 dark:bg-zinc-800 dark:text-zinc-50', presence: 'Conversor Resumo Rumo' },
            { id: 'vli', label: 'Resumo VLI', mode: 'conversor-resumo-vli', activeStyle: 'border-sky-400 bg-white text-zinc-900 shadow-xs ring-1 ring-sky-400/30 dark:border-sky-500 dark:bg-zinc-800 dark:text-zinc-50', presence: 'Desmembre Resumo VLI' },
            { id: 'mrs', label: 'Resumo MRS', mode: 'conversor-resumo-mrs', activeStyle: 'border-emerald-400 bg-white text-zinc-900 shadow-xs ring-1 ring-emerald-400/30 dark:border-emerald-500 dark:bg-zinc-800 dark:text-zinc-50', presence: 'Resumo MRS' },
          ] as const).map((module) => (
            <button
              key={module.id}
              type="button"
              role="tab"
              aria-selected={activeModule === module.id}
              onClick={() => {
                setActiveModule(module.id)
                setConverterMode(module.mode)
                updatePresence(module.presence)
              }}
              className={`rounded-xl border px-4 py-3 text-left text-sm font-bold transition-colors cursor-pointer ${
                activeModule === module.id
                  ? module.activeStyle
                  : 'border-zinc-200 bg-white/60 text-zinc-600 hover:bg-white dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-400 dark:hover:bg-zinc-800'
              }`}
            >
              {module.label}
            </button>
          ))}
        </div>

        {activeModule === 'mrs' && (
          <div className="mb-6 flex flex-wrap gap-2" role="tablist" aria-label="Recursos do Resumo MRS">
            {([
              { mode: 'conversor-resumo-mrs', label: 'Resumo MRS', icon: FileSpreadsheet, presence: 'Resumo MRS' },
              { mode: 'mrs-guided', label: 'Fluxo guiado', icon: TrainTrack, presence: 'Fluxo Guiado MRS' },
              { mode: 'mdf-x-excel', label: 'MDF x Vagões', icon: TrainTrack, presence: 'MDF x EXCEL (Vagões)' },
            ] as const).map((section) => {
              const Icon = section.icon
              const isSelected = converterMode === section.mode
              return (
                <button
                  key={section.mode}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => {
                    setConverterMode(section.mode)
                    if (section.mode === 'mrs-guided') {
                      setMrsGuidedStep(1)
                    }
                    updatePresence(section.presence)
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                    isSelected
                      ? 'border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300'
                      : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {section.label}
                </button>
              )
            })}
          </div>
        )}

        {/* Seletor de Módulos (Menu Principal Intuitivo e Unificado) */}
        <div className="hidden">
          <div className={`grid grid-cols-1 sm:grid-cols-2 ${isRealtimeAdmin ? 'lg:grid-cols-8' : 'lg:grid-cols-7'} gap-2.5 bg-zinc-100/80 dark:bg-zinc-900 p-1.5 rounded-2xl border border-zinc-200/80 dark:border-zinc-800`}>
            <button
              onClick={() => {
                setConverterMode('xml-to-pdf')
                updatePresence('Painel de Conferência (NF-e)')
              }}
              className={`flex flex-col items-start p-3 rounded-xl transition-all text-left cursor-pointer border ${
                converterMode === 'xml-to-pdf'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-50 border-indigo-300 dark:border-indigo-600 shadow-xs'
                  : 'bg-transparent border-transparent text-zinc-600 dark:text-zinc-400 hover:bg-white/50 dark:hover:bg-zinc-800/50'
              }`}
            >
              <div className="flex items-center gap-2 mb-1 w-full">
                <div className={`p-1.5 rounded-lg ${converterMode === 'xml-to-pdf' ? 'bg-indigo-100 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-300' : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-500'}`}>
                  <FileCode className="h-4 w-4" />
                </div>
                <span className="text-xs font-bold truncate">Painel Conferência</span>
              </div>
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-1">
                NF-e, DANFE, Chaves
              </span>
            </button>

            <button
              onClick={() => {
                setConverterMode('mrs-guided')
                setMrsGuidedStep(1)
                updatePresence('Fluxo Guiado MRS')
              }}
              className={`flex flex-col items-start p-3 rounded-xl transition-all text-left cursor-pointer border ${
                converterMode === 'mrs-guided'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-50 border-indigo-300 dark:border-indigo-600 shadow-xs'
                  : 'bg-transparent border-transparent text-zinc-600 dark:text-zinc-400 hover:bg-white/50 dark:hover:bg-zinc-800/50'
              }`}
            >
              <div className="flex items-center gap-2 mb-1 w-full">
                <div className={`p-1.5 rounded-lg ${converterMode === 'mrs-guided' ? 'bg-indigo-100 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-300' : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-500'}`}>
                  <TrainTrack className="h-4 w-4" />
                </div>
                <span className="text-xs font-bold truncate">Fluxo guiado MRS</span>
              </div>
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-1">
                Conferência em etapas
              </span>
            </button>

            <button
              onClick={() => {
                setConverterMode('conversor-resumo-rumo')
                updatePresence('Conversor Resumo Rumo')
              }}
              className={`flex flex-col items-start p-3 rounded-xl transition-all text-left cursor-pointer border ${
                converterMode === 'conversor-resumo-rumo'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-50 border-teal-400 dark:border-teal-500 shadow-xs ring-1 ring-teal-400/30'
                  : 'bg-transparent border-transparent text-zinc-600 dark:text-zinc-400 hover:bg-white/50 dark:hover:bg-zinc-800/50'
              }`}
            >
              <div className="flex items-center gap-2 mb-1 w-full">
                <div className={`p-1.5 rounded-lg ${converterMode === 'conversor-resumo-rumo' ? 'bg-teal-100 text-teal-700 dark:bg-teal-950 dark:text-teal-300' : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-500'}`}>
                  <FileSpreadsheet className="h-4 w-4" />
                </div>
                <span className="text-xs font-bold truncate">Resumo Rumo</span>
              </div>
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-1">
                PDF p/ Excel & Desmembres
              </span>
            </button>

            <button
              onClick={() => {
                setConverterMode('conversor-resumo-vli')
                updatePresence('Desmembre Resumo VLI')
              }}
              className={`flex flex-col items-start p-3 rounded-xl transition-all text-left cursor-pointer border ${
                converterMode === 'conversor-resumo-vli'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-50 border-sky-400 dark:border-sky-500 shadow-xs ring-1 ring-sky-400/30'
                  : 'bg-transparent border-transparent text-zinc-600 dark:text-zinc-400 hover:bg-white/50 dark:hover:bg-zinc-800/50'
              }`}
            >
              <div className="flex items-center gap-2 mb-1 w-full">
                <div className={`p-1.5 rounded-lg ${converterMode === 'conversor-resumo-vli' ? 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300' : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-500'}`}>
                  <FileSpreadsheet className="h-4 w-4" />
                </div>
                <span className="text-xs font-bold truncate">Resumo VLI</span>
              </div>
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-1">
                Desmembre CNPJ Dest.
              </span>
            </button>

            <button
              onClick={() => {
                setConverterMode('conversor-resumo-mrs')
                updatePresence('Resumo MRS')
              }}
              className={`flex flex-col items-start p-3 rounded-xl transition-all text-left cursor-pointer border ${
                converterMode === 'conversor-resumo-mrs'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-50 border-emerald-400 dark:border-emerald-500 shadow-xs ring-1 ring-emerald-400/30'
                  : 'bg-transparent border-transparent text-zinc-600 dark:text-zinc-400 hover:bg-white/50 dark:hover:bg-zinc-800/50'
              }`}
            >
              <div className="flex items-center gap-2 mb-1 w-full">
                <div className={`p-1.5 rounded-lg ${converterMode === 'conversor-resumo-mrs' ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-500'}`}>
                  <FileSpreadsheet className="h-4 w-4" />
                </div>
                <span className="text-xs font-bold truncate">Resumo MRS</span>
              </div>
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-1">
                Excel & Desmembres
              </span>
            </button>

            <button
              onClick={() => {
                setConverterMode('mdf-x-excel')
                updatePresence('MDF x EXCEL (Vagões)')
              }}
              className={`flex flex-col items-start p-3 rounded-xl transition-all text-left cursor-pointer border ${
                converterMode === 'mdf-x-excel'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-50 border-amber-300 dark:border-amber-600 shadow-xs'
                  : 'bg-transparent border-transparent text-zinc-600 dark:text-zinc-400 hover:bg-white/50 dark:hover:bg-zinc-800/50'
              }`}
            >
              <div className="flex items-center gap-2 mb-1 w-full">
                <div className={`p-1.5 rounded-lg ${converterMode === 'mdf-x-excel' ? 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300' : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-500'}`}>
                  <TrainTrack className="h-4 w-4" />
                </div>
                <span className="text-xs font-bold truncate">MDF x Vagões</span>
              </div>
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-1">
                Conciliação Manifesto
              </span>
            </button>

            <button
              onClick={() => openModuleInNewTab('conference-tools')}
              className={`flex flex-col items-start p-3 rounded-xl transition-all text-left cursor-pointer border ${
                converterMode === 'conference-tools'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-50 border-indigo-300 dark:border-indigo-600 shadow-xs'
                  : 'bg-transparent border-transparent text-zinc-600 dark:text-zinc-400 hover:bg-white/50 dark:hover:bg-zinc-800/50'
              }`}
            >
              <div className="flex items-center gap-2 mb-1 w-full">
                <div className={`p-1.5 rounded-lg ${converterMode === 'conference-tools' ? 'bg-indigo-100 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-300' : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-500'}`}>
                  <Wrench className="h-4 w-4" />
                </div>
                <span className="text-xs font-bold truncate">Ferramentas de Conferência</span>
              </div>
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-1">
                Comparar e validar chaves
              </span>
            </button>

            {isRealtimeAdmin && (
              <button
                onClick={() => openModuleInNewTab('realtime-monitor')}
                className={`flex flex-col items-start p-3 rounded-xl transition-all text-left cursor-pointer border ${
                  converterMode === 'realtime-monitor'
                    ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-50 border-purple-400 dark:border-purple-600 shadow-xs ring-1 ring-purple-400/30'
                    : 'bg-transparent border-transparent text-zinc-600 dark:text-zinc-400 hover:bg-white/50 dark:hover:bg-zinc-800/50'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1 w-full">
                  <div className="flex items-center gap-1.5 truncate">
                    <div className={`p-1.5 rounded-lg shrink-0 ${converterMode === 'realtime-monitor' ? 'bg-purple-100 text-purple-600 dark:bg-purple-950 dark:text-purple-300' : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-500'}`}>
                      <Radio className="h-4 w-4" />
                    </div>
                    <span className="text-xs font-bold truncate">Monitor Realtime</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <span className="relative flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
                    </span>
                    <span className="text-[9px] font-bold text-emerald-600 dark:text-emerald-400">Ao Vivo</span>
                  </div>
                </div>
                <span className="text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-1">
                  Presença e Auditoria
                </span>
              </button>
            )}

          </div>
        </div>

        {/* Módulos do Sistema Preservados em Memória */}
        {converterMode === 'mrs-guided' && (
          <Card className="mb-6 border-indigo-200 dark:border-indigo-900">
            <CardContent className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-sm font-bold text-indigo-900 dark:text-indigo-200">
                  Fluxo guiado MRS — etapa {mrsGuidedStep} de 3
                </p>
                <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
                  {mrsGuidedStep === 1 && 'Carregue as notas e confira o painel, o dashboard e as divergências.'}
                  {mrsGuidedStep === 2 && 'Carregue os MDF-e e a planilha mensal para confrontar MDF x vagões.'}
                  {mrsGuidedStep === 3 && 'Confira as notas com a mesma planilha e carregue os CT-e necessários.'}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                {mrsGuidedStep > 1 && (
                  <Button variant="outline" size="sm" onClick={() => setMrsGuidedStep((step) => (step - 1) as 1 | 2 | 3)}>
                    Voltar
                  </Button>
                )}
                {mrsGuidedStep < 3 && (
                  <Button
                    size="sm"
                    disabled={mrsGuidedStep === 1 && files.length === 0}
                    onClick={() => setMrsGuidedStep((step) => (step + 1) as 1 | 2 | 3)}
                  >
                    {mrsGuidedStep === 1 ? 'Avançar para MDF x vagões' : 'Avançar para notas x Excel'}
                  </Button>
                )}
                {mrsGuidedStep === 3 && (
                  <Button size="sm" variant="outline" onClick={() => setMrsGuidedStep(1)}>
                    Ir para notas
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        )}

        <div className={converterMode === 'mrs-guided' && mrsGuidedStep > 1 ? 'hidden' : 'block'}>
          <div className={`grid items-start gap-6 ${isSummaryModule ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1'}`}>
            <div className="min-w-0">
          {/* Upload Area */}
          <Card className='mb-6 shadow-xs border-zinc-200 dark:border-zinc-800'>
              <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-3">
                <div>
                  <CardTitle className='text-lg font-bold flex items-center gap-2'>
                    <Upload className="h-5 w-5 text-indigo-500" />
                    Carregar Notas Fiscais
                  </CardTitle>
                  <CardDescription>
                    Arraste arquivos XML, PDFs de DANFE, arquivos ZIP ou pastas inteiras contendo notas fiscais
                  </CardDescription>
                </div>

                {/* Controles de Alerta de Voz no Painel de Conferência */}
                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  <button
                    type="button"
                    onClick={() => toggleVoiceAlert(!voiceAlertEnabled)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all border cursor-pointer ${
                      voiceAlertEnabled
                        ? 'bg-amber-50 text-amber-900 border-amber-300 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-800 hover:bg-amber-100'
                        : 'bg-zinc-100 text-zinc-600 border-zinc-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700 hover:bg-zinc-200'
                    }`}
                    title={voiceAlertEnabled ? 'Clique para desativar a notificação por voz' : 'Clique para ativar a notificação por voz'}
                  >
                    {voiceAlertEnabled ? (
                      <>
                        <Volume2 className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 animate-pulse shrink-0" />
                        <span>Voz de Alerta: <strong className="font-extrabold text-amber-700 dark:text-amber-300">ATIVADA</strong></span>
                      </>
                    ) : (
                      <>
                        <VolumeX className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
                        <span>Voz de Alerta: <strong className="font-bold text-zinc-500">DESATIVADA</strong></span>
                      </>
                    )}
                  </button>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => speakText('Teste da função de áudio e voz no Painel de Conferência. O sistema emitirá este aviso sonoro sempre que o CNPJ da Chave for divergente do Destinatário.')}
                    className="text-xs h-7 px-2.5 gap-1 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                    title="Testar sintetizador de voz"
                  >
                    <Volume1 className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                    Testar Voz
                  </Button>

                </div>
              </CardHeader>

          <CardContent className="space-y-4">
            {/* Opções de Seleção de Tipo de Arquivo a Processar */}
            <div className="p-3.5 bg-zinc-50 dark:bg-zinc-900/70 border border-zinc-200/80 dark:border-zinc-800 rounded-xl">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Filter className="h-4 w-4 text-indigo-500 shrink-0" />
                  <div>
                    <span className="text-xs font-bold text-zinc-800 dark:text-zinc-200 uppercase tracking-wide block">
                      Filtro de Leitura de Arquivos
                    </span>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      Selecione qual formato o sistema deve ler para otimizar o tempo de conferência
                    </p>
                  </div>
                </div>

                <div className="inline-flex bg-zinc-200/70 dark:bg-zinc-800 p-1 rounded-lg text-xs font-medium self-start md:self-auto flex-wrap sm:flex-nowrap gap-1">
                  <button
                    type="button"
                    onClick={() => setProcessFileType('all')}
                    className={`px-3 py-1.5 rounded-md transition-all flex items-center gap-1.5 cursor-pointer ${
                      processFileType === 'all'
                        ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-900 dark:text-zinc-50 font-bold'
                        : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                    }`}
                  >
                    <Layers className="h-3.5 w-3.5 text-indigo-500" />
                    Processar Todos (XML e PDF)
                  </button>

                  <button
                    type="button"
                    onClick={() => setProcessFileType('xml')}
                    className={`px-3 py-1.5 rounded-md transition-all flex items-center gap-1.5 cursor-pointer ${
                      processFileType === 'xml'
                        ? 'bg-emerald-600 text-white shadow-xs font-bold'
                        : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                    }`}
                  >
                    <FileCode className="h-3.5 w-3.5 text-emerald-300" />
                    Processar apenas XML
                  </button>

                  <button
                    type="button"
                    onClick={() => setProcessFileType('pdf')}
                    className={`px-3 py-1.5 rounded-md transition-all flex items-center gap-1.5 cursor-pointer ${
                      processFileType === 'pdf'
                        ? 'bg-indigo-600 text-white shadow-xs font-bold'
                        : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                    }`}
                  >
                    <FileText className="h-3.5 w-3.5 text-indigo-200" />
                    Processar apenas PDFs
                  </button>
                </div>
              </div>
            </div>

            <div
              onDrop={handleDrop}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              className={`relative flex min-h-[190px] flex-col items-center justify-center rounded-2xl border-2 border-dashed transition-all p-6 text-center ${
                isProcessing
                  ? 'border-indigo-400 bg-indigo-50/40 dark:bg-indigo-950/20'
                  : isDragOver
                  ? 'border-indigo-500 bg-indigo-500/10 scale-[1.01] cursor-pointer'
                  : 'border-zinc-300 dark:border-zinc-700 bg-zinc-50/50 dark:bg-zinc-900/30 hover:border-indigo-400 hover:bg-zinc-50 dark:hover:bg-zinc-900/60 cursor-pointer'
              }`}
            >
              {!isProcessing && (
                <input
                  ref={fileInputRef}
                  type='file'
                  accept={
                    processFileType === 'xml'
                      ? '.xml,.zip'
                      : processFileType === 'pdf'
                      ? '.pdf,.zip'
                      : '.xml,.pdf,.zip'
                  }
                  multiple
                  onChange={handleFileChange}
                  className='absolute inset-0 cursor-pointer opacity-0'
                />
              )}
              {isProcessing ? (
                <div className="flex flex-col items-center justify-center text-center z-30 pointer-events-auto">
                  <Loader2 className='mb-3 h-10 w-10 animate-spin text-indigo-600 dark:text-indigo-400' />
                  <p className='text-sm font-bold text-foreground'>Processando e conferindo arquivos...</p>
                  <p className='text-xs text-muted-foreground mt-1 mb-4'>Auditando Chaves de Acesso, Terminais e Transbordos</p>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    onClick={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      cancelAndClearProcessing(true)
                    }}
                    className="cursor-pointer gap-1.5 shadow-sm font-bold text-xs"
                  >
                    <X className="h-4 w-4" />
                    Parar e Limpar Processamento
                  </Button>
                </div>
              ) : (
                <>
                  <div className='mb-3 flex items-center gap-2'>
                    <div className="p-2.5 rounded-xl bg-indigo-100 dark:bg-indigo-950/80 text-indigo-600 dark:text-indigo-400">
                      <Upload className="h-6 w-6" />
                    </div>
                    <div className="p-2.5 rounded-xl bg-emerald-100 dark:bg-emerald-950/80 text-emerald-600 dark:text-emerald-400">
                      <FileCode className="h-6 w-6" />
                    </div>
                    <div className="p-2.5 rounded-xl bg-amber-100 dark:bg-amber-950/80 text-amber-600 dark:text-amber-400">
                      <Folder className="h-6 w-6" />
                    </div>
                  </div>
                  <p className='text-sm font-bold text-foreground'>
                    {isDragOver
                      ? 'Solte os arquivos ou pastas aqui!'
                      : 'Arraste seus arquivos XML, PDFs, pacotes ZIP ou pastas de vagões aqui'}
                  </p>
                  <p className='text-xs text-muted-foreground mt-1 max-w-md'>
                    Ou utilize os botões abaixo para selecionar arquivos ou pastas com subpastas do seu computador
                  </p>

                  <div className="mt-3.5 flex items-center gap-2.5 z-20" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="file"
                      id="xml-folder-upload"
                      ref={folderInputRef}
                      className="hidden"
                      onChange={handleFileChange}
                      {...({ webkitdirectory: "", directory: "", multiple: true } as any)}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => folderInputRef.current?.click()}
                      className="cursor-pointer bg-white dark:bg-zinc-800 border-amber-300 dark:border-amber-700/60 hover:bg-amber-50 dark:hover:bg-amber-950/40 text-amber-800 dark:text-amber-300 font-bold shadow-xs text-xs"
                    >
                      <Folder className="mr-1.5 h-4 w-4 text-amber-600 dark:text-amber-400" />
                      Selecionar Pasta(s) de Vagões
                    </Button>
                  </div>

                  <div className="mt-3 flex items-center gap-2 flex-wrap justify-center pointer-events-none">
                    <span className="text-[11px] px-2 py-0.5 rounded-md bg-zinc-200/80 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 font-medium">
                      .XML (NF-e)
                    </span>
                    <span className="text-[11px] px-2 py-0.5 rounded-md bg-zinc-200/80 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 font-medium">
                      .PDF (DANFE)
                    </span>
                    <span className="text-[11px] px-2 py-0.5 rounded-md bg-zinc-200/80 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 font-medium">
                      .ZIP
                    </span>
                    <span className="text-[11px] px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-bold border border-amber-300 dark:border-amber-800">
                      Pastas c/ Nome de Vagão
                    </span>
                  </div>
                </>
              )}
            </div>

            {/* Barra de Ações Rápidas quando há arquivos */}
            {(files.length > 0 || isProcessing) && (
              <div className='mt-4 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 p-3 rounded-xl bg-zinc-100/70 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800'>
                <div className='flex items-center gap-3 text-xs font-semibold flex-wrap'>
                  {isProcessing && (
                    <span className='flex items-center gap-1.5 text-indigo-700 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/60 px-2.5 py-1 rounded-lg border border-indigo-200 dark:border-indigo-800 animate-pulse'>
                      <Loader2 className='h-3.5 w-3.5 animate-spin' />
                      Processando...
                    </span>
                  )}
                  {successCount > 0 && (
                    <span className='flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/60 px-2.5 py-1 rounded-lg border border-emerald-200 dark:border-emerald-800'>
                      <CheckCircle2 className='h-3.5 w-3.5' />
                      {successCount} nota{successCount > 1 ? 's' : ''} carregada{successCount > 1 ? 's' : ''}
                    </span>
                  )}
                  {divergentCount > 0 && (
                    <span className='flex items-center gap-1.5 text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/60 px-2.5 py-1 rounded-lg border border-rose-200 dark:border-rose-800'>
                      <AlertTriangle className='h-3.5 w-3.5 animate-pulse' />
                      {divergentCount} divergência{divergentCount > 1 ? 's' : ''} de CNPJ
                    </span>
                  )}
                  {errorCount > 0 && (
                    <span className='flex items-center gap-1.5 text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/60 px-2.5 py-1 rounded-lg border border-rose-200 dark:border-rose-800'>
                      <AlertCircle className='h-3.5 w-3.5' />
                      {errorCount} erro{errorCount > 1 ? 's' : ''}
                    </span>
                  )}
                </div>

                <div className='flex items-center gap-2 flex-wrap'>
                  {isProcessing && (
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      onClick={() => cancelAndClearProcessing(true)}
                      className="gap-1.5 font-bold cursor-pointer"
                    >
                      <X className="h-4 w-4" />
                      Parar Processamento
                    </Button>
                  )}
                  {successCount > 0 && !isProcessing && (
                    <>
                      <Button
                        onClick={handleDownloadExcel}
                        size='sm'
                        disabled={isExportingExcelWithAI || isExportingCCT}
                        className='gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer shadow-xs'
                        title="Exporta planilha Excel consolidada. Para notas em PDF, a quantidade é sempre validada e corrigida pela conferência da IA."
                      >
                        {isExportingExcelWithAI ? (
                          <>
                            <Loader2 className='h-4 w-4 animate-spin text-white' />
                            <span>Conferindo IA e Gerando Excel...</span>
                          </>
                        ) : (
                          <>
                            <FileSpreadsheet className='h-4 w-4' />
                            <span>Exportar Excel (.xlsx)</span>
                          </>
                        )}
                      </Button>
                      <Button
                        onClick={handleDownloadCCT}
                        size='sm'
                        disabled={isExportingCCT || isExportingExcelWithAI}
                        className='gap-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold cursor-pointer shadow-xs'
                        title="Exporta planilha CCT (Chave, Data de Emissão e Peso Fiscal sem duplicatas)."
                      >
                        {isExportingCCT ? (
                          <>
                            <Loader2 className='h-4 w-4 animate-spin text-white' />
                            <span>Gerando CCT...</span>
                          </>
                        ) : (
                          <>
                            <Truck className='h-4 w-4' />
                            <span>Exportar CCT</span>
                          </>
                        )}
                      </Button>
                      <Button onClick={handleDownloadAllPDFs} size='sm' variant="outline" className='gap-1.5 cursor-pointer' disabled={isDownloading}>
                        {isDownloading ? (
                          <>
                            <Loader2 className='h-4 w-4 animate-spin' />
                            Gerando PDFs...
                          </>
                        ) : (
                          <>
                            <Download className='h-4 w-4 text-indigo-500' />
                            {successCount > 1 ? `Baixar PDFs (${successCount})` : 'Baixar PDF'}
                          </>
                        )}
                      </Button>
                      <Button onClick={handleDownloadAllXMLs} size='sm' variant="outline" className='gap-1.5 font-semibold cursor-pointer' disabled={isDownloading}>
                        <FileCode className='h-4 w-4 text-indigo-600' />
                        Baixar XMLs (.zip)
                      </Button>
                    </>
                  )}
                  <Button onClick={handleClear} variant='outline' size='sm' className="text-zinc-600 dark:text-zinc-400 hover:text-destructive cursor-pointer" title="Limpar todos os arquivos carregados">
                    <X className='h-4 w-4 mr-1' />
                    Limpar
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
            </div>

            <div className={isSummaryModule ? 'contents' : 'hidden'}>
              <div className={converterMode === 'conversor-resumo-rumo' ? 'contents' : 'hidden'}>
                <RumoConverterTab loadedFiles={files} splitLayout />
              </div>
              <div className={converterMode === 'conversor-resumo-vli' ? 'contents' : 'hidden'}>
                <VliConverterTab loadedFiles={files} splitLayout />
              </div>
              <div className={converterMode === 'conversor-resumo-mrs' ? 'contents' : 'hidden'}>
                <MrsConverterTab loadedFiles={files} splitLayout />
              </div>
            </div>
          </div>

        {isProcessing && files.length > 0 && (
          <div
            aria-live="polite"
            className="mb-6 rounded-xl border border-indigo-200 bg-indigo-50/60 p-4 dark:border-indigo-900 dark:bg-indigo-950/20"
          >
            <div className="mb-3 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-indigo-900 dark:text-indigo-200">
                  Notas processadas
                </h2>
                <p className="text-xs text-indigo-700 dark:text-indigo-300">
                  {successCount} concluída(s), {errorCount} com erro. O processamento continua.
                </p>
              </div>
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-600 dark:text-indigo-400" />
            </div>
            <ul className="space-y-1.5">
              {files.slice(-8).map((file, index) => (
                <li
                  key={`${file.originalPath}-${file.fileName}-${index}`}
                  className="flex items-center justify-between gap-3 rounded-lg bg-white/80 px-3 py-2 text-xs dark:bg-zinc-900/80"
                >
                  <span className="min-w-0 truncate text-zinc-700 dark:text-zinc-300">
                    {file.fileName}
                  </span>
                  <span className={file.nfeData
                    ? 'shrink-0 font-semibold text-emerald-700 dark:text-emerald-400'
                    : 'shrink-0 font-semibold text-rose-700 dark:text-rose-400'}>
                    {file.nfeData ? 'Concluída' : 'Erro'}
                  </span>
                </li>
              ))}
            </ul>
            {files.length > 8 && (
              <p className="mt-2 text-right text-[11px] text-indigo-700 dark:text-indigo-300">
                Exibindo as 8 mais recentes de {files.length} notas.
              </p>
            )}
          </div>
        )}

        {/* Painel de Indicadores Gerais (KPIs) quando há arquivos carregados */}
        {files.length > 0 && !isProcessing && (
          <div className="grid grid-cols-2 gap-3 mb-6">
            <div className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 shadow-xs">
              <span className="text-[11px] font-bold text-zinc-500 dark:text-zinc-400 uppercase block mb-1">
                Total de Notas
              </span>
              <div className="flex items-baseline gap-1">
                <span className="text-2xl font-extrabold text-foreground">{files.length}</span>
                <span className="text-xs text-zinc-500">docs</span>
              </div>
            </div>

            <div className={`p-3.5 rounded-2xl border shadow-xs ${
              divergentCount > 0
                ? 'bg-rose-50/70 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800'
                : 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800'
            }`}>
              <span className="text-[11px] font-bold uppercase block mb-1 text-zinc-600 dark:text-zinc-400">
                Chave vs Destinatário
              </span>
              <div className="flex items-center gap-1.5">
                {divergentCount > 0 ? (
                  <>
                    <AlertTriangle className="h-5 w-5 text-rose-600 dark:text-rose-400 shrink-0 animate-pulse" />
                    <span className="text-sm font-extrabold text-rose-700 dark:text-rose-300">
                      {divergentCount} divergente{divergentCount > 1 ? 's' : ''}
                    </span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span className="text-sm font-extrabold text-emerald-700 dark:text-emerald-300">
                      100% Conforme
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Results Area with Lateral Vertical Navigation */}
        {files.length > 0 && !isProcessing && (
          <Dialog open={isConferenceWorkspaceOpen} onOpenChange={setIsConferenceWorkspaceOpen}>
            <DialogContent className="w-[calc(100vw-2rem)] max-w-[1600px] h-[calc(100vh-2rem)] max-h-[95vh] flex flex-col overflow-hidden p-4 sm:p-6">
              <DialogHeader className="shrink-0 border-b border-zinc-200 pb-3 pr-8 text-left dark:border-zinc-800">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <DialogTitle className="text-base font-bold">Módulos de Conferência</DialogTitle>
                    <DialogDescription className="mt-1">
                      Acesse os dashboards e ferramentas das {files.length} {files.length === 1 ? 'nota carregada' : 'notas carregadas'}.
                    </DialogDescription>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setIsConferenceWorkspaceOpen(false)}
                    className="shrink-0 gap-1.5 text-zinc-600 dark:text-zinc-300"
                  >
                    <EyeOff className="h-3.5 w-3.5" />
                    Ocultar
                  </Button>
                </div>
              </DialogHeader>
              <Tabs value={activeTab} onValueChange={handleConferenceTabChange} className='min-h-0 w-full flex-1 overflow-y-auto'>
            <div className="flex flex-col lg:flex-row items-start gap-6 w-full">
              {/* Menu Lateral com opç��es empilhadas verticalmente */}
              <aside className="w-full lg:w-64 xl:w-72 shrink-0 lg:sticky lg:top-4 z-10">
                <div className="p-3 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl shadow-xs space-y-1">
                  <div className="px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-zinc-400 dark:text-zinc-500 border-b border-zinc-100 dark:border-zinc-800/80 mb-2 flex items-center justify-between">
                    <span>Módulos de Conferência</span>
                    <span className="text-[10px] font-semibold bg-zinc-100 dark:bg-zinc-800 px-1.5 py-0.5 rounded text-zinc-600 dark:text-zinc-400">
                      {files.length} {files.length === 1 ? 'nota' : 'notas'}
                    </span>
                  </div>

                  <TabsList className='flex flex-col w-full h-auto bg-transparent p-0 gap-1.5'>
                    <TabsTrigger
                      value='reconciliation'
                      className={`w-full justify-between text-left px-3.5 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                        activeTab === 'reconciliation'
                          ? 'bg-indigo-600 text-white shadow-xs dark:bg-indigo-600 dark:text-white font-extrabold'
                          : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/80'
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <Scale className={`h-4 w-4 shrink-0 ${activeTab === 'reconciliation' ? 'text-white' : 'text-emerald-600 dark:text-emerald-400'}`} />
                        <span>Conferência c/ Excel</span>
                      </div>
                      <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                        activeTab === 'reconciliation' ? 'bg-white/20 text-white' : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 border border-emerald-200/60 dark:border-emerald-800/40'
                      }`}>
                        Pesagem
                      </span>
                    </TabsTrigger>

                    <TabsTrigger
                      value='dashboard'
                      className={`w-full justify-between text-left px-3.5 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                        activeTab === 'dashboard'
                          ? 'bg-indigo-600 text-white shadow-xs dark:bg-indigo-600 dark:text-white font-extrabold'
                          : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/80'
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <BarChart3 className={`h-4 w-4 shrink-0 ${activeTab === 'dashboard' ? 'text-white' : 'text-blue-600 dark:text-blue-400'}`} />
                        <span>Dashboard</span>
                      </div>
                      <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                        activeTab === 'dashboard' ? 'bg-white/20 text-white' : 'bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 border border-blue-200/60 dark:border-blue-800/40'
                      }`}>
                        Gráficos
                      </span>
                    </TabsTrigger>

                    <TabsTrigger
                      value='chave-destinatario'
                      className={`w-full justify-between text-left px-3.5 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                        activeTab === 'chave-destinatario'
                          ? 'bg-indigo-600 text-white shadow-xs dark:bg-indigo-600 dark:text-white font-extrabold'
                          : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/80'
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <Scale className={`h-4 w-4 shrink-0 ${activeTab === 'chave-destinatario' ? 'text-white' : 'text-rose-600 dark:text-rose-400'}`} />
                        <span>Chave vs Destinatário</span>
                      </div>
                      {chaveDivergencesCount > 0 ? (
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-rose-500 text-white shadow-2xs">
                          {chaveDivergencesCount} div.
                        </span>
                      ) : (
                        <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                          activeTab === 'chave-destinatario' ? 'bg-white/20 text-white' : 'bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 border border-rose-200/60 dark:border-rose-800/40'
                        }`}>
                          Auditoria
                        </span>
                      )}
                    </TabsTrigger>

                    <TabsTrigger
                      value='search'
                      className={`w-full justify-between text-left px-3.5 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                        activeTab === 'search'
                          ? 'bg-indigo-600 text-white shadow-xs dark:bg-indigo-600 dark:text-white font-extrabold'
                          : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/80'
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <Search className={`h-4 w-4 shrink-0 ${activeTab === 'search' ? 'text-white' : 'text-amber-600 dark:text-amber-400'}`} />
                        <span>Busca Avançada</span>
                      </div>
                      <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                        activeTab === 'search' ? 'bg-white/20 text-white' : 'bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 border border-amber-200/60 dark:border-amber-800/40'
                      }`}>
                        Filtros
                      </span>
                    </TabsTrigger>

                    <TabsTrigger
                      value='map'
                      className={`w-full justify-between text-left px-3.5 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                        activeTab === 'map'
                          ? 'bg-indigo-600 text-white shadow-xs dark:bg-indigo-600 dark:text-white font-extrabold'
                          : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/80'
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <MapIcon className={`h-4 w-4 shrink-0 ${activeTab === 'map' ? 'text-white' : 'text-purple-600 dark:text-purple-400'}`} />
                        <span>Mapa Logístico</span>
                      </div>
                      <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                        activeTab === 'map' ? 'bg-white/20 text-white' : 'bg-purple-50 dark:bg-purple-950/50 text-purple-600 dark:text-purple-400 border border-purple-200/60 dark:border-purple-800/40'
                      }`}>
                        Rotas
                      </span>
                    </TabsTrigger>

                  </TabsList>
                </div>
              </aside>

              {/* Área Principal de Conteúdo das Abas */}
              <div className="flex-1 min-w-0 w-full space-y-4">
            {visitedConferenceTabs.has('reconciliation') && (
              <TabsContent value='reconciliation'>
                <ExcelReconciliationTab
                  files={files}
                  speakText={speakText}
                  externalAuditMap={aiAuditMap}
                  onUpdateAuditMap={setAiAuditMap}
                />
              </TabsContent>
            )}

            {visitedConferenceTabs.has('tools') && (
              <TabsContent value='tools'>
                <ConferenceToolsTab />
              </TabsContent>
            )}

            {visitedConferenceTabs.has('dashboard') && (
              <TabsContent value='dashboard'>
                <Dashboard files={files} compositionName={activeCompositionName} />
              </TabsContent>
            )}

            {visitedConferenceTabs.has('chave-destinatario') && (
              <TabsContent value='chave-destinatario'>
                <ChaveDestinatarioDashboard
                  files={files}
                  compositionName={activeCompositionName}
                />
              </TabsContent>
            )}

            {visitedConferenceTabs.has('search') && (
              <TabsContent value='search'>
                <SearchPanel files={files} />
              </TabsContent>
            )}

            {visitedConferenceTabs.has('map') && (
              <TabsContent value='map'>
                <MapPanel files={files} />
              </TabsContent>
            )}

              </div>
              </div>
              </Tabs>
            </DialogContent>
          </Dialog>
        )}
        </div>

        {/* Módulo Ferramentas de Conferência Preservado em Memória */}
        <div className={converterMode === 'conference-tools' ? 'block' : 'hidden'}>
          <ConferenceToolsTab />
        </div>

        {/* Módulo MDF-e x EXCEL (Vagões) Preservado */}
        <div className={converterMode === 'mdf-x-excel' || (converterMode === 'mrs-guided' && mrsGuidedStep === 2) ? 'block' : 'hidden'}>
          {converterMode === 'mrs-guided' && (
            <Card className="mb-4 border-amber-200 dark:border-amber-900">
              <CardContent className="p-4 text-xs text-zinc-700 dark:text-zinc-300">
                Selecione os arquivos MDF-e e a planilha deste mês. A mesma planilha será carregada automaticamente na próxima etapa.
              </CardContent>
            </Card>
          )}
          <MDFExcelComparator
            onOpenDoc={() => openModuleInNewTab('documentation')}
            onExcelSelected={setMrsGuidedExcelFile}
            onComparisonReady={setMrsGuidedMdfReady}
            guidedFileUpload={converterMode === 'mrs-guided' && mrsGuidedStep === 2}
          />
        </div>

        {converterMode === 'mrs-guided' && mrsGuidedStep === 3 && (
          <div className="space-y-4">
            <Card className="border-emerald-200 dark:border-emerald-900">
              <CardContent className="p-4 text-xs text-zinc-700 dark:text-zinc-300">
                A planilha {mrsGuidedExcelFile ? <strong>{mrsGuidedExcelFile.name}</strong> : 'ainda não foi selecionada'} está compartilhada com esta conferência. Carregue abaixo os CT-e (XML ou PDF) para preencher os dados de transbordo/CCT.
              </CardContent>
            </Card>
            <ExcelReconciliationTab
              files={files}
              speakText={speakText}
              externalAuditMap={aiAuditMap}
              onUpdateAuditMap={setAiAuditMap}
              sharedExcelFile={mrsGuidedExcelFile}
            />
          </div>
        )}

        {/* Módulo de Monitoramento em Tempo Real (Firebase Realtime Database) - Apenas para thiago_gja27@hotmail.com */}
        {isRealtimeAdmin && (
          <div className={converterMode === 'realtime-monitor' ? 'block' : 'hidden'}>
            <RealtimeMonitor />
          </div>
        )}
      </div>

      {/* Modal de Visualização de XML */}
      {selectedXmlModal && (
        <Dialog open={!!selectedXmlModal} onOpenChange={(open) => { if (!open) setSelectedXmlModal(null) }}>
          <DialogContent className="max-w-3xl max-h-[85vh] flex flex-col p-6">
            <DialogHeader className="pb-3 border-b border-zinc-200 dark:border-zinc-800">
              <div className="flex items-center justify-between gap-3 pr-6">
                <div>
                  <DialogTitle className="text-base font-bold flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
                    <FileCode className="h-5 w-5 text-emerald-600" />
                    Código XML - {selectedXmlModal.fileName}
                  </DialogTitle>
                  <DialogDescription className="text-xs text-zinc-500 mt-0.5">
                    Estrutura original/gerada da NF-e no padrão nacional SEFAZ.
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>

            <div className="my-4 flex-1 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-4 font-mono text-xs text-zinc-100">
              <pre className="whitespace-pre-wrap break-all leading-relaxed">
                {selectedXmlModal.content}
              </pre>
            </div>

            <DialogFooter className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-3 border-t border-zinc-200 dark:border-zinc-800">
              <span className="text-xs text-zinc-500">
                {selectedXmlModal.content.length.toLocaleString('pt-BR')} caracteres
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => handleCopyXml(selectedXmlModal.content)}
                  className="gap-1.5 text-xs font-semibold cursor-pointer"
                >
                  {copiedXml ? <Check className="h-4 w-4 text-green-600" /> : <Copy className="h-4 w-4" />}
                  {copiedXml ? 'Copiado!' : 'Copiar XML'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    const blob = new Blob([selectedXmlModal.content], { type: 'application/xml;charset=utf-8' })
                    const url = URL.createObjectURL(blob)
                    const a = document.createElement('a')
                    a.href = url
                    const baseName = selectedXmlModal.fileName.replace(/\.(pdf|xml)$/i, '')
                    a.download = `${baseName}.xml`
                    a.click()
                    URL.revokeObjectURL(url)
                  }}
                  className="gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                >
                  <Download className="h-4 w-4" />
                  Baixar XML
                </Button>
              </div>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

    </div>
  )
}
