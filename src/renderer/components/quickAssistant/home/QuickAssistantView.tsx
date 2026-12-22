import { Paperclip } from 'lucide-react'
import type { FC } from 'react'
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button, Separator } from '@cherrystudio/ui'
import { usePreference } from '@data/hooks/usePreference'
import { loggerService } from '@logger'
import { toMessageListItem } from '@renderer/components/chat/messages/utils/messageListItem'
import { useAssistant, useAssistants } from '@renderer/hooks/useAssistant'
import { useDefaultModel } from '@renderer/hooks/useModel'
import { useStreamCommands } from '@renderer/hooks/useStreamCommands'
import { useTemporaryTopic } from '@renderer/hooks/useTemporaryTopic'
import { useTheme } from '@renderer/hooks/useTheme'
import { useTopicCompletion } from '@renderer/hooks/useTopicCompletion'
import { useTopicMessages } from '@renderer/hooks/useTopicMessages'
import { useTopicSpeech } from '@renderer/hooks/useTopicSpeech'
import { useTopicStreamStatus } from '@renderer/hooks/useTopicStreamStatus'
import { streamDispatchService } from '@renderer/services/aiTransport'
import { toast } from '@renderer/services/toast'
import { autoReadService, readMessageAloud, voiceTargetManager } from '@renderer/services/voice'
import type { ExecutionFinishEvent } from '@renderer/types/message'
import { buildFilePartsForAttachments } from '@renderer/utils/file/buildFileParts'
import { dataUrlToBlob } from '@renderer/utils/image'
import type { ComposerAttachment } from '@renderer/utils/message/composerAttachment'
import { mergeMessagesById } from '@renderer/utils/message/mergeMessagesById'
import { getTextFromParts } from '@renderer/utils/message/partsHelpers'
import { projectedReplies } from '@renderer/utils/message/projectedReplies'
import { isMac } from '@renderer/utils/platform'
import { cn } from '@renderer/utils/style'
import { ThemeMode } from '@shared/data/preference/preferenceTypes'
import type { CherryMessagePart, CherryUIMessage } from '@shared/data/types/message'
import { type CherryReasoningMeta, readCherryMeta, withCherryMeta } from '@shared/data/types/uiParts'

import ClipboardPreview from './components/ClipboardPreview'
import ConversationNavigationBar from './components/ConversationNavigationBar'
import Footer from './components/Footer'
import ImageAttachments from './components/ImageAttachments'
import InputBar from './components/InputBar'
import { useImageAttachments } from './hooks/useImageAttachments'
import { useQuickAssistantHistory } from './hooks/useQuickAssistantHistory'

// The chat branch carries the heavy message rendering chain (ChatMarkdown,
// CodeMirror, katex, mermaid), so keep it out of the initial home render.
const ChatWindow = React.lazy(() => import('../chat/ChatWindow'))

// Size-stable fallback: the shell (input bar / footer) renders synchronously
// around it, so the brief local-chunk load must not collapse the layout.
const LazyBranchFallback = () => <div className="flex-1" />

const logger = loggerService.withContext('QuickAssistantView')

type MiniRoute = 'home' | 'chat'

const supportsVoicePlayback = (route: MiniRoute) => route === 'chat'

/**
 * Finalize a list of live assistant messages: turn any still-streaming text
 * or reasoning part into `state: 'done'`, deriving `thinkingMs` for reasoning
 * from `startedAt` if the upstream hasn't set it yet. Called when the
 * execution transitions from active to inactive.
 */
export const finalizeLiveMessages = (messages: CherryUIMessage[]): CherryUIMessage[] => {
  return messages.map((msg) => {
    if (!msg.parts) return msg
    let changed = false
    const newParts = msg.parts.map((part) => {
      if ((part.type !== 'text' && part.type !== 'reasoning') || part.state !== 'streaming') return part

      changed = true
      if (part.type === 'text') return { ...part, state: 'done' as const }

      const cherry = readCherryMeta(part)
      const startedAt = cherry?.startedAt
      const thinkingMs = cherry?.thinkingMs

      let patch: Partial<CherryReasoningMeta> = {}
      if (typeof startedAt === 'number' && Number.isFinite(startedAt) && typeof thinkingMs !== 'number') {
        patch = { thinkingMs: Math.round(Math.max(0, Date.now() - startedAt)) }
      }

      return withCherryMeta({ ...part, state: 'done' }, patch)
    })
    return changed ? { ...msg, parts: newParts } : msg
  })
}

interface WindowControls {
  setPinned: (pinned: boolean) => void
  hide: () => void
  subscribeShown: (handler: () => void) => () => void
  subscribeDismiss: (handler: () => void) => () => void
  takeScreenContext: () => Promise<{ image: string | null; failed: boolean } | null>
  openConversation: (topicId: string, title: string) => void
}

const QuickAssistantView: FC<{ windowControls?: WindowControls }> = ({ windowControls }) => {
  const viewRef = useRef<HTMLDivElement>(null)
  const draggable = Boolean(windowControls)
  const [screenContextEnabled] = usePreference('feature.quick_assistant.screen_context')
  const [readClipboardAtStartup] = usePreference('feature.quick_assistant.read_clipboard_at_startup')
  const [quickAssistantId, setQuickAssistantId] = usePreference('feature.quick_assistant.assistant_id')
  const [autoReadEnabled] = usePreference('feature.voice.auto_read.enabled')
  const [saveConversations, setSaveConversations] = usePreference('feature.quick_assistant.save_conversations')
  const [windowStyle] = usePreference('ui.window_style')
  const { theme } = useTheme()
  const { t } = useTranslation()

  const { attachments, setAttachments, addImages } = useImageAttachments()
  const imageInputRef = useRef<HTMLInputElement>(null)
  const scratchAttachmentsRef = useRef<ComposerAttachment[]>([])
  const screenAttachmentIdRef = useRef<string | null>(null)
  const [route, setRoute] = useState<MiniRoute>('home')
  const [isFirstMessage, setIsFirstMessage] = useState(true)
  const [userInputText, setUserInputText] = useState('')
  const [clipboardText, setClipboardText] = useState('')
  const [isPinned, setIsPinnedState] = useState(false)
  const [selectedTopicId, setSelectedTopicId] = useState<string | null>(null)
  const [hasRetainedScratch, setHasRetainedScratch] = useState(true)
  const [pendingOlderTopicId, setPendingOlderTopicId] = useState<string | null>(null)

  const setIsPinned = useCallback(
    (next: boolean) => {
      windowControls?.setPinned(next)
      setIsPinnedState(next)
    },
    [windowControls]
  )

  const lastClipboardImageRef = useRef<string | null>(null)
  const lastClipboardTextRef = useRef<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const latestRequestTextRef = useRef('')
  const initialRequestTextRef = useRef('')
  const persistingTopicIdRef = useRef<string | null>(null)
  const persistedTopicIdRef = useRef<string | null>(null)
  const inputBarRef = useRef<HTMLDivElement>(null)
  const scratchInputRef = useRef('')
  const scratchRouteRef = useRef<MiniRoute>('home')
  const scratchIsFirstMessageRef = useRef(true)

  useEffect(() => {
    if (screenContextEnabled) return
    const id = screenAttachmentIdRef.current
    setAttachments((current) => current.filter((item) => item.fileTokenSourceId !== id))
    screenAttachmentIdRef.current = null
  }, [screenContextEnabled, setAttachments])

  const { quickModel: quickApiModel } = useDefaultModel()
  const { assistants, hasLoaded: haveAssistantsLoaded } = useAssistants()
  const selectedAssistant = assistants.find((assistant) => assistant.id === quickAssistantId)
  const firstAssistantId = assistants[0]?.id
  const configuredAssistantId = !haveAssistantsLoaded || selectedAssistant ? (quickAssistantId ?? '') : ''
  const effectiveAssistantId = saveConversations
    ? haveAssistantsLoaded
      ? (selectedAssistant?.id ?? firstAssistantId ?? '')
      : configuredAssistantId
    : configuredAssistantId
  const isResolvingSavedAssistant = saveConversations && !effectiveAssistantId
  const { assistant: chosenAssistant, model: chosenApiModel } = useAssistant(effectiveAssistantId)
  const isAssistantMode = Boolean(effectiveAssistantId)
  const chosenAssistantId = chosenAssistant?.id
  const currentAssistant = chosenAssistant
  const currentModel = isResolvingSavedAssistant ? undefined : isAssistantMode ? chosenApiModel : quickApiModel

  useEffect(() => {
    if (!windowControls || !haveAssistantsLoaded || selectedAssistant) return
    if (saveConversations && firstAssistantId) {
      void setQuickAssistantId(firstAssistantId)
    } else if (saveConversations) {
      void setSaveConversations(false)
    } else if (quickAssistantId) {
      void setQuickAssistantId('')
    }
  }, [
    windowControls,
    firstAssistantId,
    haveAssistantsLoaded,
    quickAssistantId,
    saveConversations,
    selectedAssistant,
    setQuickAssistantId,
    setSaveConversations
  ])

  // Lease a temporary topic for the quick-assistant conversation.
  // Lifecycle is tied to this component; resetting the conversation drops and leases a new one.
  const {
    topicId: temporaryTopicId,
    ready: isTopicReady,
    reset: resetTemporaryTopic,
    persist: persistTemporaryTopic
  } = useTemporaryTopic({ enabled: !isAssistantMode || !!chosenAssistantId, assistantId: chosenAssistantId })

  const showHistory = saveConversations && isAssistantMode && Boolean(chosenAssistantId)
  const historyEnabled = showHistory && Boolean(windowControls)
  const history = useQuickAssistantHistory(chosenAssistantId, historyEnabled)
  const activeTopicId = selectedTopicId ?? temporaryTopicId
  const selectedTopic = history.topics.find((topic) => topic.id === selectedTopicId)
  const {
    uiMessages: loadedMessages,
    activeNodeId,
    isLoading: isLoadingPersistedMessages,
    isStale: isPersistedHistoryStale
  } = useTopicMessages(selectedTopicId ?? '', { enabled: Boolean(selectedTopicId) })
  const persistedMessages = useMemo(
    () => (selectedTopicId && !isPersistedHistoryStale ? loadedMessages : []),
    [isPersistedHistoryStale, loadedMessages, selectedTopicId]
  )

  const requestText = useMemo(() => {
    const trimmedUserInput = userInputText.trim()
    if (!isFirstMessage || !clipboardText) return trimmedUserInput
    if (!trimmedUserInput || clipboardText === trimmedUserInput) return clipboardText
    return `${clipboardText}\n\n${trimmedUserInput}`
  }, [clipboardText, isFirstMessage, userInputText])

  const [isPreparing, setIsPreparing] = useState(false)
  const [isPersisting, setIsPersisting] = useState(false)
  const [flowError, setFlowError] = useState<string | null>(null)
  const [failedPersistenceTopicId, setFailedPersistenceTopicId] = useState<string | null>(null)

  const {
    projection,
    sendMessage,
    stop: stopChat
  } = useStreamCommands(activeTopicId ?? '', (err) => {
    setIsPreparing(false)
    setFlowError(err.message)
  })

  const [chatMessages, setMessages] = useState<CherryUIMessage[]>([])
  useEffect(
    () =>
      streamDispatchService.subscribe(activeTopicId ?? 'pending-topic', (result) => {
        if (!result.ok || result.ack.mode === 'blocked') return
        const acknowledgedUser = result.ack.reservedMessages?.find((message) => message.role === 'user')
        if (!acknowledgedUser) return

        setMessages((current) => {
          const optimisticIndex = current.findLastIndex((message) => message.role === 'user')
          if (optimisticIndex < 0 || current[optimisticIndex].id === acknowledgedUser.id) return current
          const next = [...current]
          next[optimisticIndex] = acknowledgedUser
          return next
        })
      }),
    [activeTopicId, setMessages]
  )

  // Local inputs and projected assistant messages share the existing message list.
  const { status: streamStatus, activeExecutions, isPending } = useTopicStreamStatus(activeTopicId ?? 'pending-topic')
  const [lastCompletedVoiceMessage, setLastCompletedVoiceMessage] = useState<CherryUIMessage | null>(null)
  const voiceScopeGenerationRef = useRef(0)
  const voiceScopeTopicRef = useRef(activeTopicId)
  const voiceExecutionContextsRef = useRef(
    new Map<string, { topicId: string; generation: number; eligible: boolean }>()
  )

  useEffect(() => {
    if (voiceScopeTopicRef.current === activeTopicId) return
    voiceScopeTopicRef.current = activeTopicId
    voiceScopeGenerationRef.current += 1
    voiceExecutionContextsRef.current.clear()
    setLastCompletedVoiceMessage(null)
  }, [activeTopicId])

  useEffect(() => {
    if (!activeTopicId || voiceScopeTopicRef.current !== activeTopicId) return
    for (const execution of activeExecutions) {
      const key = `${execution.executionId}:${execution.attemptId}`
      if (voiceExecutionContextsRef.current.has(key)) continue
      voiceExecutionContextsRef.current.set(key, {
        topicId: activeTopicId,
        generation: voiceScopeGenerationRef.current,
        eligible: supportsVoicePlayback(route)
      })
    }
  }, [activeExecutions, route, activeTopicId])

  const handleExecutionFinish = useCallback(
    (executionId: string, { attemptId, message, isAbort, isError }: ExecutionFinishEvent) => {
      const key = `${executionId}:${attemptId}`
      const context = voiceExecutionContextsRef.current.get(key)
      if (!context) return
      voiceExecutionContextsRef.current.delete(key)
      if (context.topicId !== activeTopicId || context.generation !== voiceScopeGenerationRef.current) {
        return
      }

      void autoReadService.consume({
        enabled: autoReadEnabled,
        message,
        attemptId,
        isAbort,
        isError,
        eligible: context.eligible
      })

      if (
        context.eligible &&
        message.role === 'assistant' &&
        !isAbort &&
        !isError &&
        getTextFromParts(message.parts ?? []).trim()
      ) {
        setLastCompletedVoiceMessage(message)
      }
    },
    [autoReadEnabled, activeTopicId]
  )
  const topicId = activeTopicId ?? ''
  const [transcript, setTranscript] = useState<{
    topicId: string
    replies: Map<string, { attemptId: number; message: CherryUIMessage }>
  }>()
  const [clearedThrough, setClearedThrough] = useState(0)
  const latestAttempt = useRef(0)
  for (const execution of activeExecutions) latestAttempt.current = Math.max(latestAttempt.current, execution.attemptId)
  for (const execution of projection?.executions ?? [])
    latestAttempt.current = Math.max(latestAttempt.current, execution.attemptId)
  useTopicSpeech(topicId, activeExecutions, autoReadEnabled, (executionId, event) => {
    const context = voiceExecutionContextsRef.current.get(`${executionId}:${event.attemptId}`)
    if (
      !context ||
      context.topicId !== activeTopicId ||
      context.generation !== voiceScopeGenerationRef.current ||
      event.attemptId <= clearedThrough
    )
      return
    autoReadService.update({ ...event, enabled: autoReadEnabled, eligible: context.eligible, scope: topicId })
  })
  useTopicCompletion(topicId, activeExecutions, (executionId, event) => {
    if (event.attemptId <= clearedThrough) return
    latestAttempt.current = Math.max(latestAttempt.current, event.attemptId)
    setTranscript((previous) => {
      const saved = previous?.topicId === topicId ? previous.replies : undefined
      if ((saved?.get(event.message.id)?.attemptId ?? 0) >= event.attemptId) return previous
      const replies = new Map(saved)
      replies.set(event.message.id, { attemptId: event.attemptId, message: finalizeLiveMessages([event.message])[0] })
      return { topicId, replies }
    })
    handleExecutionFinish(executionId, event)
  })

  const { allAssistants } = useMemo(() => {
    const replies = new Map(transcript?.topicId === topicId ? transcript.replies : undefined)
    let activeMessageId: string | undefined
    for (const { execution, message } of projectedReplies(projection, activeExecutions)) {
      if (execution.attemptId <= clearedThrough || (replies.get(message.id)?.attemptId ?? 0) >= execution.attemptId)
        continue
      replies.set(message.id, { attemptId: execution.attemptId, message })
      if (execution.status === 'active') activeMessageId = message.id
    }
    return { allAssistants: Array.from(replies.values(), ({ message }) => message), activeMessageId }
  }, [transcript, topicId, projection, activeExecutions, clearedThrough])

  const clearExecutionMessages = useCallback(() => {
    setClearedThrough(latestAttempt.current)
    setTranscript(undefined)
  }, [])
  const liveAssistants = allAssistants

  const persistConversation = useCallback(async () => {
    const topicId = temporaryTopicId
    if (
      !historyEnabled ||
      !topicId ||
      persistingTopicIdRef.current === topicId ||
      persistedTopicIdRef.current === topicId
    ) {
      return
    }

    persistingTopicIdRef.current = topicId
    setIsPersisting(true)
    try {
      await persistTemporaryTopic(initialRequestTextRef.current)
      persistedTopicIdRef.current = topicId
      setSelectedTopicId(topicId)
      setHasRetainedScratch(false)
      setFailedPersistenceTopicId((failedId) => (failedId === topicId ? null : failedId))
    } catch (persistError) {
      setFailedPersistenceTopicId(topicId)
      logger.error('Failed to save quick assistant conversation', persistError as Error)
    } finally {
      if (persistingTopicIdRef.current === topicId) {
        persistingTopicIdRef.current = null
        setIsPersisting(false)
      }
    }
  }, [historyEnabled, persistTemporaryTopic, temporaryTopicId])

  useEffect(() => {
    if (!historyEnabled) setFailedPersistenceTopicId(null)
  }, [historyEnabled])

  useEffect(() => {
    if (!historyEnabled || selectedTopicId || streamStatus !== 'done') return
    if (!initialRequestTextRef.current) initialRequestTextRef.current = latestRequestTextRef.current
    void persistConversation()
  }, [historyEnabled, persistConversation, selectedTopicId, streamStatus])

  useEffect(() => {
    if (isPending) setIsPreparing(false)
  }, [isPending])

  // Interleave user messages (from state.messages) with assistant turns
  // (accumulated completed + live). The assumption: users and assistants
  // alternate strictly — user[i] precedes assistant[i]. Temporary topics
  // are always a clean linear chat, no branches.
  const temporaryDisplayMessages = useMemo<CherryUIMessage[]>(() => {
    const users = chatMessages.filter((m) => m.role === 'user')
    const latestAssistantId = liveAssistants[liveAssistants.length - 1]?.id
    const out: CherryUIMessage[] = []
    const turns = Math.max(users.length, allAssistants.length)
    for (let i = 0; i < turns; i++) {
      const u = users[i]
      if (u) {
        out.push(u)
      }
      const a = allAssistants[i]
      if (a) {
        out.push({
          ...a,
          metadata: {
            ...a.metadata,
            status: a.id === latestAssistantId && isPending ? 'pending' : 'success'
          }
        })
      }
    }
    return out
  }, [chatMessages, allAssistants, liveAssistants, isPending])

  const displayMessages = useMemo(
    () =>
      selectedTopicId
        ? mergeMessagesById(persistedMessages, temporaryDisplayMessages, liveAssistants)
        : temporaryDisplayMessages,
    [liveAssistants, persistedMessages, selectedTopicId, temporaryDisplayMessages]
  )

  const partsByMessageId = useMemo<Record<string, CherryMessagePart[]>>(() => {
    const next: Record<string, CherryMessagePart[]> = {}
    for (const message of displayMessages) {
      next[message.id] = message.parts ?? []
    }
    return next
  }, [displayMessages])

  const messageItems = useMemo(
    () =>
      displayMessages.map((message) =>
        toMessageListItem(message, {
          assistantId: currentAssistant?.id,
          topicId: activeTopicId ?? ''
        })
      ),
    [activeTopicId, currentAssistant?.id, displayMessages]
  )

  const latestAssistantUIMsg = useMemo(
    () => displayMessages.findLast((message) => message.role === 'assistant'),
    [displayMessages]
  )

  const content = useMemo(
    () => (latestAssistantUIMsg ? getTextFromParts(latestAssistantUIMsg.parts as CherryMessagePart[]) : ''),
    [latestAssistantUIMsg]
  )

  const isStreaming = isPending

  const clear = useCallback(() => {
    void stopChat()
    setMessages([])
    clearExecutionMessages()
    setFlowError(null)
    setFailedPersistenceTopicId(null)
    setIsPreparing(false)
  }, [stopChat, setMessages, clearExecutionMessages])

  const isLoading = isPreparing || isStreaming || isPersisting || isLoadingPersistedMessages
  const isOutputted = messageItems.some((message) => message.role === 'assistant')
  const dictationTargetId =
    activeTopicId && (route === 'home' || route === 'chat') ? `quick-assistant-input:${activeTopicId}` : undefined

  useEffect(() => {
    if (!activeTopicId || !dictationTargetId) return

    return voiceTargetManager.bind({
      targetId: dictationTargetId,
      owner: window,
      sourceEntityId: activeTopicId,
      captureReplaceRange: () => {
        const input = inputRef.current
        if (!input || input.selectionStart === null || input.selectionEnd === null) return null
        return { from: input.selectionStart, to: input.selectionEnd }
      },
      replaceRange: ({ from, to }, text) => {
        const input = inputRef.current
        if (!input || from < 0 || to < from || to > input.value.length) return false
        const next = `${input.value.slice(0, from)}${text}${input.value.slice(to)}`
        const caret = from + text.length
        setUserInputText(next)
        queueMicrotask(() => inputRef.current?.setSelectionRange(caret, caret))
        return true
      }
    })
  }, [dictationTargetId, activeTopicId])

  useEffect(() => {
    if (route === 'home') {
      setIsFirstMessage(true)
      setFlowError(null)
      clear()
    }
  }, [route, clear])

  const focusInput = useCallback(() => {
    inputRef.current?.focus()
  }, [])

  const readClipboard = useCallback(async () => {
    if (!readClipboardAtStartup || !document.hasFocus() || !isFirstMessage || selectedTopicId) return

    try {
      const items = await navigator.clipboard.read()
      for (const item of items) {
        const type = item.types.find((type) => type.startsWith('image/'))
        if (!type) continue
        const blob = await item.getType(type)
        const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
        const signature = Array.from(new Uint8Array(digest)).join(',')
        if (signature !== lastClipboardImageRef.current) {
          lastClipboardImageRef.current = signature
          addImages([blob])
        }
        return
      }
      const text = await navigator.clipboard.readText()
      if (text && text !== lastClipboardTextRef.current) {
        lastClipboardTextRef.current = text
        setClipboardText(text.trim())
      }
    } catch (clipboardError) {
      logger.warn('Failed to read clipboard:', clipboardError as Error)
    }
  }, [addImages, isFirstMessage, readClipboardAtStartup, selectedTopicId])

  const clearClipboard = useCallback(async () => {
    setClipboardText('')
    lastClipboardTextRef.current = null
    focusInput()
  }, [focusInput])

  const acceptsScreenRef = useRef(false)
  acceptsScreenRef.current = isFirstMessage && !selectedTopicId
  const readScreenContext = useCallback(async () => {
    const context = await windowControls?.takeScreenContext()
    if (!context || !acceptsScreenRef.current) return
    const previousId = screenAttachmentIdRef.current
    setAttachments((current) => current.filter((item) => item.fileTokenSourceId !== previousId))
    screenAttachmentIdRef.current = null
    if (context.failed) {
      toast.error(t('quickAssistant.images.capture_failed'))
    } else if (context.image) {
      const blob = dataUrlToBlob(context.image)
      if (!acceptsScreenRef.current) return
      const id = crypto.randomUUID()
      screenAttachmentIdRef.current = id
      setAttachments((current) => [
        ...current,
        {
          fileTokenSourceId: id,
          blob,
          name: 'screen.png',
          origin_name: t('quickAssistant.images.screen'),
          ext: '.png',
          size: blob.size,
          type: 'image'
        }
      ])
    }
  }, [windowControls, setAttachments, t])

  const onWindowShow = useCallback(async () => {
    await Promise.all([readClipboard(), readScreenContext()])
    focusInput()
  }, [readClipboard, readScreenContext, focusInput])

  useEffect(() => windowControls?.subscribeShown(onWindowShow), [windowControls, onWindowShow])

  useEffect(() => {
    if (!windowControls) return
    void readClipboard()
    void readScreenContext()
  }, [readClipboard, readScreenContext, windowControls])

  const handleCloseWindow = windowControls?.hide

  const handleSendMessage = useCallback(
    async (inlineText?: string) => {
      const text = inlineText ?? requestText
      const images = inlineText === undefined ? attachments : []
      if (!text && images.length === 0) return false
      if (!activeTopicId || (!selectedTopicId && !isTopicReady)) return false

      try {
        setFlowError(null)
        setIsPreparing(true)
        const files = images.length ? await buildFilePartsForAttachments(images) : undefined
        if (inlineText === undefined) {
          setAttachments([])
          screenAttachmentIdRef.current = null
          setUserInputText('')
        }
        latestRequestTextRef.current = text || images[0]?.origin_name || ''
        setIsFirstMessage(false)
        const parentAnchorId = selectedTopicId ? (activeNodeId ?? latestAssistantUIMsg?.id) : latestAssistantUIMsg?.id
        // Temporary topics are linear, while persisted topics need the current branch tip.
        // Main ignores the anchor until this topic is promoted to persistent history.
        const input: CherryUIMessage = {
          id: crypto.randomUUID(),
          role: 'user',
          parts: [{ type: 'text', text }, ...(files ?? [])]
        }
        setMessages((current) => [...current, input])
        await sendMessage(
          { text, ...(files && { files }) },
          {
            body: {
              ...(files && {
                userMessageParts: [
                  withCherryMeta(
                    { type: 'text', text },
                    {
                      composer: {
                        version: 1,
                        tokens: images.map((attachment, index) => ({
                          id: `file:${attachment.fileTokenSourceId}`,
                          kind: 'file' as const,
                          label: attachment.origin_name,
                          index,
                          textOffset: text.length,
                          payload: {
                            type: attachment.type,
                            name: attachment.name,
                            origin_name: attachment.origin_name,
                            ext: attachment.ext,
                            size: attachment.size
                          }
                        }))
                      }
                    }
                  ),
                  ...files
                ]
              }),
              ...(parentAnchorId && { parentAnchorId }),
              ...(!isAssistantMode && currentModel && { mentionedModels: [currentModel.id] })
            }
          }
        )
        return true
      } catch (streamError) {
        const resolvedError = streamError instanceof Error ? streamError : new Error('An error occurred')
        setIsPreparing(false)
        setFlowError(resolvedError.message)
        logger.error('Error fetching result:', resolvedError)
        return false
      }
    },
    [
      attachments,
      setAttachments,
      activeNodeId,
      activeTopicId,
      currentModel,
      isAssistantMode,
      isTopicReady,
      latestAssistantUIMsg,
      requestText,
      selectedTopicId,
      sendMessage
    ]
  )

  const handlePause = useCallback(() => {
    void stopChat()
  }, [stopChat])

  const resetConversation = useCallback(() => {
    // Drop the current temporary topic and let useTemporaryTopic lease a fresh one.
    voiceScopeGenerationRef.current += 1
    voiceScopeTopicRef.current = null
    voiceExecutionContextsRef.current.clear()
    setLastCompletedVoiceMessage(null)
    setAttachments([])
    scratchAttachmentsRef.current = []
    screenAttachmentIdRef.current = null
    latestRequestTextRef.current = ''
    initialRequestTextRef.current = ''
    resetTemporaryTopic()
    clear()
    setSelectedTopicId(null)
    setHasRetainedScratch(true)
    setPendingOlderTopicId(null)
  }, [clear, resetTemporaryTopic, setAttachments])

  useEffect(() => {
    if (!saveConversations && selectedTopicId) {
      resetConversation()
      setRoute('home')
      setUserInputText('')
    }
  }, [resetConversation, saveConversations, selectedTopicId])

  const selectHistoryTopic = useCallback(
    (topicId: string | null) => {
      voiceScopeGenerationRef.current += 1
      voiceScopeTopicRef.current = null
      voiceExecutionContextsRef.current.clear()
      setLastCompletedVoiceMessage(null)
      void stopChat()
      setMessages([])
      clearExecutionMessages()
      setFlowError(null)
      setFailedPersistenceTopicId(null)
      setIsPreparing(false)

      if (selectedTopicId === null && topicId) {
        scratchAttachmentsRef.current = attachments
        scratchInputRef.current = userInputText
        scratchRouteRef.current = route
        scratchIsFirstMessageRef.current = isFirstMessage
      }
      setSelectedTopicId(topicId)
      if (topicId) {
        setAttachments([])
        setUserInputText('')
        setIsFirstMessage(false)
        setRoute('chat')
      } else {
        setAttachments(scratchAttachmentsRef.current)
        setUserInputText(scratchInputRef.current)
        setIsFirstMessage(scratchIsFirstMessageRef.current)
        setRoute(scratchRouteRef.current)
      }
      requestAnimationFrame(focusInput)
    },
    [
      attachments,
      setAttachments,
      clearExecutionMessages,
      focusInput,
      isFirstMessage,
      route,
      selectedTopicId,
      setMessages,
      stopChat,
      userInputText
    ]
  )

  const goToOlderConversation = useCallback(() => {
    if (!historyEnabled || isLoading || failedPersistenceTopicId === temporaryTopicId) return
    if (!selectedTopicId) {
      const latest = history.topics[0]
      if (latest) selectHistoryTopic(latest.id)
      return
    }

    const index = history.topics.findIndex((topic) => topic.id === selectedTopicId)
    const older = history.topics[index + 1]
    if (older) {
      selectHistoryTopic(older.id)
    } else if (index >= 0 && history.hasNext) {
      setPendingOlderTopicId(selectedTopicId)
      history.loadNext()
    }
  }, [
    failedPersistenceTopicId,
    history,
    historyEnabled,
    isLoading,
    selectHistoryTopic,
    selectedTopicId,
    temporaryTopicId
  ])

  useEffect(() => {
    if (!pendingOlderTopicId) return
    const index = history.topics.findIndex((topic) => topic.id === pendingOlderTopicId)
    const older = history.topics[index + 1]
    if (older) {
      setPendingOlderTopicId(null)
      selectHistoryTopic(older.id)
    } else if (!history.hasNext && !history.isRefreshing) {
      setPendingOlderTopicId(null)
    }
  }, [history.hasNext, history.isRefreshing, history.topics, pendingOlderTopicId, selectHistoryTopic])

  const goToNewerConversation = useCallback(() => {
    if (!historyEnabled || isLoading || !selectedTopicId || failedPersistenceTopicId === temporaryTopicId) return
    const index = history.topics.findIndex((topic) => topic.id === selectedTopicId)
    if (index > 0) {
      selectHistoryTopic(history.topics[index - 1].id)
    } else if (index === 0 && hasRetainedScratch) {
      selectHistoryTopic(null)
    }
  }, [
    failedPersistenceTopicId,
    hasRetainedScratch,
    history.topics,
    historyEnabled,
    isLoading,
    selectHistoryTopic,
    selectedTopicId,
    temporaryTopicId
  ])

  const openCurrentConversation = useCallback(() => {
    if (!selectedTopicId || isLoading) return
    windowControls?.hide()
    windowControls?.openConversation(selectedTopicId, selectedTopic?.name ?? initialRequestTextRef.current)
  }, [windowControls, isLoading, selectedTopic?.name, selectedTopicId])

  useEffect(() => {
    if (!historyEnabled) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey)) return
      if (event.code === 'BracketLeft') {
        event.preventDefault()
        goToOlderConversation()
      } else if (event.code === 'BracketRight') {
        event.preventDefault()
        goToNewerConversation()
      } else if (event.code === 'KeyJ') {
        event.preventDefault()
        openCurrentConversation()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [goToNewerConversation, goToOlderConversation, historyEnabled, openCurrentConversation])

  const handleEsc = useCallback(() => {
    if (isLoading) {
      handlePause()
      return
    }

    if (route === 'home') {
      handleCloseWindow?.()
      return
    }

    resetConversation()
    setFlowError(null)
    setRoute('home')
    setUserInputText('')
  }, [handleCloseWindow, handlePause, isLoading, resetConversation, route])

  useEffect(
    () =>
      windowControls?.subscribeDismiss(() => {
        void stopChat().then(() => {
          resetConversation()
          setFlowError(null)
          setRoute('home')
          setUserInputText('')
        })
        windowControls.hide()
      }),
    [windowControls, stopChat, resetConversation]
  )

  const handleCopy = useCallback(() => {
    if (!content) return
    void navigator.clipboard.writeText(content)
    toast.success(t('message.copy.success'))
  }, [content, t])

  const handleReadAloud = useCallback(() => {
    if (isLoading || !lastCompletedVoiceMessage?.parts) return
    void readMessageAloud({
      messageId: lastCompletedVoiceMessage.id,
      parts: lastCompletedVoiceMessage.parts,
      focusOnClose: focusInput
    })
  }, [focusInput, isLoading, lastCompletedVoiceMessage])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.key === 'Process') {
      return
    }

    switch (e.code) {
      case 'Enter':
      case 'NumpadEnter':
        if (isLoading || isResolvingSavedAssistant) return
        e.preventDefault()
        if (requestText || attachments.length > 0) {
          setRoute('chat')
          void handleSendMessage()
          focusInput()
        }
        break
      case 'Backspace':
        if (userInputText.length === 0) {
          void clearClipboard()
        }
        break
      case 'Escape':
        if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) handleEsc()
        break
    }
  }

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setUserInputText(e.target.value)
  }

  const handleAssistantChange = useCallback(
    (assistantId: string) => {
      if (assistantId === quickAssistantId) return
      if (route !== 'home') {
        resetConversation()
        setRoute('home')
        setUserInputText('')
      }
      void setQuickAssistantId(assistantId)
      requestAnimationFrame(focusInput)
    },
    [focusInput, quickAssistantId, resetConversation, route, setQuickAssistantId]
  )

  const backgroundColor = useMemo(() => {
    if (!isMac) {
      return 'var(--popover)'
    }
    if (isMac && windowStyle === 'transparent' && theme === ThemeMode.light) {
      return 'transparent'
    }
    return 'var(--background)'
  }, [windowStyle, theme])

  const inputPlaceholder = useMemo(() => {
    if (clipboardText && route === 'home') {
      return t('quickAssistant.input.placeholder.title')
    }
    return t('quickAssistant.input.placeholder.empty', {
      model: isAssistantMode ? (currentAssistant?.name ?? '') : (currentModel?.name ?? '')
    })
  }, [clipboardText, route, t, isAssistantMode, currentAssistant, currentModel])

  const handleSwitchAssistant = useCallback(() => {
    inputBarRef.current?.querySelector<HTMLButtonElement>('[data-assistant-switcher-trigger]')?.click()
  }, [])

  const baseFooterProps = useMemo(
    () => ({
      route,
      loading: isLoading,
      onEsc: handleEsc,
      canSwitchAssistant: Boolean(currentAssistant) && !isLoading,
      onSwitchAssistant: handleSwitchAssistant,
      shortcutScopeRef: windowControls ? undefined : viewRef,
      setIsPinned,
      isPinned
    }),
    [route, isLoading, handleEsc, currentAssistant, handleSwitchAssistant, setIsPinned, isPinned, windowControls]
  )

  const currentHistoryIndex = selectedTopicId ? history.topics.findIndex((topic) => topic.id === selectedTopicId) : -1
  const hasFailedScratchSave = failedPersistenceTopicId === temporaryTopicId
  const conversationNavigation = showHistory ? (
    <ConversationNavigationBar
      title={selectedTopic?.name ?? t('quickAssistant.history.new_conversation')}
      disabled={
        !historyEnabled ||
        isLoading ||
        history.isLoading ||
        history.isRefreshing ||
        Boolean(pendingOlderTopicId) ||
        hasFailedScratchSave
      }
      canGoOlder={
        selectedTopicId
          ? currentHistoryIndex >= 0 && (currentHistoryIndex < history.topics.length - 1 || history.hasNext)
          : history.topics.length > 0
      }
      canGoNewer={Boolean(
        selectedTopicId && (currentHistoryIndex > 0 || (currentHistoryIndex === 0 && hasRetainedScratch))
      )}
      canOpen={Boolean(selectedTopicId)}
      onGoOlder={goToOlderConversation}
      onGoNewer={goToNewerConversation}
      onOpen={openCurrentConversation}
    />
  ) : null

  const imageControls = (
    <>
      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        hidden
        aria-label={t('quickAssistant.images.add')}
        onChange={(event) => {
          addImages(Array.from(event.target.files ?? []))
          event.target.value = ''
        }}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={isLoading}
        aria-label={t('quickAssistant.images.add')}
        onClick={() => imageInputRef.current?.click()}>
        <Paperclip className="size-4" />
      </Button>
      {conversationNavigation}
    </>
  )
  const imagePreview = attachments.length > 0 && (
    <ImageAttachments
      attachments={attachments}
      onRemove={(id) => setAttachments((current) => current.filter((item) => item.fileTokenSourceId !== id))}
    />
  )
  const imageEvents = {
    onPaste: (event: React.ClipboardEvent<HTMLDivElement>) => {
      if (isLoading) return
      const files = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith('image/'))
      if (files.length) {
        event.preventDefault()
        addImages(files)
      }
    },
    onDragOver: (event: React.DragEvent<HTMLDivElement>) => {
      if (event.dataTransfer.types.includes('Files')) event.preventDefault()
    },
    onDrop: (event: React.DragEvent<HTMLDivElement>) => {
      event.preventDefault()
      if (!isLoading) addImages(Array.from(event.dataTransfer.files))
    }
  }

  switch (route) {
    case 'chat':
      return (
        <div
          {...imageEvents}
          ref={viewRef}
          data-ui="quick-assistant.view"
          className={containerClassName(draggable)}
          style={{ backgroundColor }}>
          {(currentAssistant || currentModel) && (
            <>
              <InputBar
                text={userInputText}
                model={currentModel}
                assistant={currentAssistant}
                placeholder={inputPlaceholder}
                loading={isLoading}
                inputRef={inputRef}
                ref={inputBarRef}
                dictationTargetId={dictationTargetId}
                onAssistantChange={handleAssistantChange}
                assistantSelectionDisabled={isLoading}
                actions={imageControls}
                handleKeyDown={handleKeyDown}
                handleChange={handleChange}
              />
              {imagePreview}
              <Separator className="my-2.5" />
            </>
          )}
          <Suspense fallback={<LazyBranchFallback />}>
            <ChatWindow
              route={route}
              sendMessage={handleSendMessage}
              conversationKey={activeTopicId ?? 'pending-topic'}
              initialPosition={selectedTopicId ? 'start' : 'end'}
              isLoadingMessages={isLoadingPersistedMessages}
              isOutputted={isOutputted}
              messages={messageItems}
              partsByMessageId={partsByMessageId}
            />
          </Suspense>
          {flowError && (
            <div className="mb-3 rounded border border-error-border bg-error-subtle px-3 py-2 text-[13px] break-all text-error-subtle-foreground">
              {flowError}
            </div>
          )}
          {historyEnabled && failedPersistenceTopicId === temporaryTopicId && (
            <div className="mb-3 flex items-center gap-2 rounded border border-error-border bg-error-subtle px-3 py-2 text-[13px] text-error-subtle-foreground">
              <span className="min-w-0 flex-1">{t('quickAssistant.errors.save_conversation_failed')}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 shrink-0"
                loading={isPersisting}
                disabled={isPreparing || isStreaming}
                onClick={() => void persistConversation()}>
                {t('common.retry')}
              </Button>
            </div>
          )}

          <Separator className="my-2.5" />
          <Footer
            key="footer"
            {...baseFooterProps}
            onCopy={handleCopy}
            onReadAloud={lastCompletedVoiceMessage ? handleReadAloud : undefined}
          />
        </div>
      )

    default:
      return (
        <div
          {...imageEvents}
          ref={viewRef}
          data-ui="quick-assistant.view"
          className={containerClassName(draggable)}
          style={{ backgroundColor }}>
          {(currentAssistant || currentModel) && (
            <InputBar
              text={userInputText}
              model={currentModel}
              assistant={currentAssistant}
              placeholder={inputPlaceholder}
              loading={isLoading}
              inputRef={inputRef}
              ref={inputBarRef}
              dictationTargetId={dictationTargetId}
              onAssistantChange={handleAssistantChange}
              assistantSelectionDisabled={isLoading}
              actions={imageControls}
              handleKeyDown={handleKeyDown}
              handleChange={handleChange}
            />
          )}
          <Separator className="my-2.5" />
          {imagePreview}
          <ClipboardPreview clipboardText={clipboardText} clearClipboard={clearClipboard} t={t} />
          <main className="flex-1" />
          <Separator className="my-2.5" />
          <Footer
            key="footer"
            {...baseFooterProps}
            canUseBackspace={userInputText.length > 0 || clipboardText.length === 0}
            clearClipboard={clearClipboard}
          />
        </div>
      )
  }
}

const containerClassName = (draggable: boolean) =>
  cn(
    'flex h-full w-full flex-1 flex-col px-2.5 py-2',
    draggable ? '[-webkit-app-region:drag]' : '[-webkit-app-region:no-drag]'
  )

export default QuickAssistantView
