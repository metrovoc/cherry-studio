import '@testing-library/jest-dom/vitest'
import { Blob as NodeBlob } from 'node:buffer'

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { VoiceTargetRegistration } from '@renderer/services/voice'
import { AutoReadService } from '@renderer/services/voice/AutoReadService'
import type { ExecutionFinishEvent } from '@renderer/types/message'
import type { ActiveExecution } from '@shared/ai/transport'
import type { CherryMessagePart, CherryUIMessage } from '@shared/data/types/message'
import { readCherryMeta } from '@shared/data/types/uiParts'

type TestModel = {
  id: `${string}::${string}`
  modelId: string
  name: string
  providerId: string
  group: string
}

const state = vi.hoisted(() => ({
  quickAssistantId: '',
  saveConversations: false,
  assistants: [{ id: 'assistant-1', name: 'Assistant' }],
  haveAssistantsLoaded: true,
  streamStatus: undefined as 'done' | 'error' | 'streaming' | undefined,
  defaultModel: {
    id: 'cherryai::qwen',
    modelId: 'qwen',
    name: 'Qwen',
    providerId: 'cherryai',
    group: 'CherryAI'
  },
  quickModel: {
    id: 'anthropic::claude-sonnet',
    modelId: 'claude-sonnet',
    name: 'Claude Sonnet',
    providerId: 'anthropic',
    group: 'Anthropic'
  } as TestModel | undefined,
  messages: [] as CherryUIMessage[],
  persistedMessages: [] as CherryUIMessage[],
  persistedHistoryStale: false,
  activeExecutions: [] as ActiveExecution[],
  isPending: false,
  liveAssistants: [] as never[],
  sendMessage: vi.fn(),
  stopChat: vi.fn(),
  setMessages: vi.fn(),
  resetExecutionMessages: vi.fn(),
  clearExecutionMessages: vi.fn(),
  resetTemporaryTopic: vi.fn(),
  temporaryTopicId: 'temp-topic',
  bindVoiceTarget: vi.fn(),
  unbindVoiceTarget: vi.fn(),
  voiceTargetRegistration: null as VoiceTargetRegistration | null,
  overlayOnUpdate: null as
    | ((executionId: string, event: Pick<ExecutionFinishEvent, 'attemptId' | 'message'> & { type: 'snapshot' }) => void)
    | null,
  autoReadUpdate: vi.fn(),
  overlayOnFinish: null as ((executionId: string, event: ExecutionFinishEvent) => void) | null,
  autoReadEnabled: false,
  autoReadConsume: vi.fn(),
  readMessageAloud: vi.fn(),
  isMac: false,
  theme: 'light',
  windowStyle: 'default',
  persistTemporaryTopic: vi.fn(),
  setQuickAssistantId: vi.fn(),
  setSaveConversations: vi.fn(),
  ipcRequest: vi.fn(),
  ipcListeners: new Map<string, () => void>(),
  historyTopics: [] as Array<{ id: string; name: string }>,
  dispatchListener: undefined as
    | ((
        result:
          | { ok: true; topicId: string; ack: { mode: 'started'; reservedMessages?: CherryUIMessage[] } }
          | { ok: false; topicId: string; error: Error }
      ) => void)
    | undefined
}))

import QuickAssistantView, { finalizeLiveMessages } from '@renderer/components/quickAssistant/home/QuickAssistantView'

import HomeWindow from '../HomeWindow'

vi.mock('@renderer/ipc', () => ({
  ipcApi: {
    request: state.ipcRequest,
    on: (event: string, handler: () => void) => {
      state.ipcListeners.set(event, handler)
      return () => {
        state.ipcListeners.delete(event)
      }
    }
  }
}))

vi.mock('@renderer/hooks/useStreamCommands', () => ({
  useStreamCommands: () => ({
    messages: state.messages,
    sendMessage: state.sendMessage,
    stop: state.stopChat,
    setMessages: state.setMessages
  })
}))

vi.mock('@renderer/services/aiTransport', () => ({
  ipcChatTransport: {},
  streamDispatchService: {
    subscribe: vi.fn((_topicId: string, listener: typeof state.dispatchListener) => {
      state.dispatchListener = listener
      return () => {
        if (state.dispatchListener === listener) state.dispatchListener = undefined
      }
    })
  }
}))

vi.mock('@data/hooks/usePreference', () => ({
  usePreference: (key: string) => {
    const values: Record<string, unknown> = {
      'feature.quick_assistant.read_clipboard_at_startup': false,
      'feature.quick_assistant.assistant_id': state.quickAssistantId,
      'feature.voice.auto_read.enabled': state.autoReadEnabled,
      'feature.quick_assistant.save_conversations': state.saveConversations,
      'app.language': 'en-US',
      'ui.window_style': state.windowStyle
    }
    const setters: Record<string, unknown> = {
      'feature.quick_assistant.assistant_id': state.setQuickAssistantId,
      'feature.quick_assistant.save_conversations': state.setSaveConversations
    }
    return [values[key], setters[key] ?? vi.fn()]
  }
}))

vi.mock('@renderer/hooks/useTheme', () => ({
  useTheme: () => ({ theme: state.theme })
}))

vi.mock('@renderer/utils/platform', () => ({
  get isMac() {
    return state.isMac
  }
}))

vi.mock('@renderer/hooks/useAssistant', () => ({
  useAssistant: (assistantId: string) => ({
    assistant: assistantId ? { id: assistantId, name: 'Assistant' } : undefined,
    model: undefined
  }),
  useAssistants: () => ({ assistants: state.assistants, hasLoaded: state.haveAssistantsLoaded })
}))

vi.mock('@renderer/hooks/useModel', () => ({
  useDefaultModel: () => ({ defaultModel: state.defaultModel, quickModel: state.quickModel })
}))

vi.mock('@renderer/hooks/useTemporaryTopic', () => ({
  useTemporaryTopic: () => ({
    topicId: state.temporaryTopicId,
    ready: Boolean(state.temporaryTopicId),
    reset: state.resetTemporaryTopic,
    persist: state.persistTemporaryTopic
  })
}))

vi.mock('@renderer/hooks/useTopicStreamStatus', () => ({
  useTopicStreamStatus: () => ({
    status: state.streamStatus,
    activeExecutions: state.activeExecutions,
    isPending: state.isPending || state.streamStatus === 'streaming'
  })
}))

vi.mock('@renderer/hooks/useTopicSpeech', () => ({
  useTopicSpeech: (_topic: string, _executions: unknown[], _enabled: boolean, update: typeof state.overlayOnUpdate) => {
    state.overlayOnUpdate = update
  }
}))
vi.mock('@renderer/hooks/useTopicCompletion', () => ({
  useTopicCompletion: (_topic: string, _executions: unknown[], finish: typeof state.overlayOnFinish) => {
    state.overlayOnFinish = finish
  }
}))
vi.mock('@renderer/utils/message/projectedReplies', () => ({
  projectedReplies: () =>
    state.liveAssistants.map((message, index) => ({ execution: { attemptId: index + 1, status: 'active' }, message }))
}))

vi.mock('@renderer/services/voice', () => ({
  autoReadService: {
    update: state.autoReadUpdate,
    consume: state.autoReadConsume
  },
  readMessageAloud: state.readMessageAloud,
  voiceTargetManager: {
    bind: state.bindVoiceTarget
  }
}))

vi.mock('@renderer/hooks/useTopicMessages', () => ({
  useTopicMessages: () => ({
    uiMessages: state.persistedMessages,
    activeNodeId: null,
    isLoading: state.persistedHistoryStale,
    isStale: state.persistedHistoryStale
  })
}))

vi.mock('@renderer/components/quickAssistant/home/hooks/useQuickAssistantHistory', () => ({
  useQuickAssistantHistory: () => ({
    topics: state.historyTopics,
    isLoading: false,
    isRefreshing: false,
    hasNext: false,
    loadNext: vi.fn()
  })
}))

vi.mock('@renderer/i18n/resolver', () => ({
  default: { changeLanguage: vi.fn() }
}))

// Stub the message-list projection helper so this lightweight window (which only projects
// messages) doesn't pull the whole message-rendering package into the test.
vi.mock('@renderer/components/chat/messages/utils/messageListItem', () => ({
  toMessageListItem: (message: unknown) => message
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string>) =>
      key === 'quickAssistant.input.placeholder.empty' ? `Ask ${options?.model ?? ''}` : key
  })
}))

vi.mock('@renderer/components/quickAssistant/home/components/InputBar', () => ({
  default: ({
    text,
    placeholder,
    assistant,
    onAssistantChange,
    actions,
    handleChange,
    handleKeyDown,
    inputRef,
    dictationTargetId,
    ref
  }: {
    text: string
    placeholder: string
    assistant?: { id: string; name: string }
    onAssistantChange?: (assistantId: string) => void
    actions?: React.ReactNode
    handleChange: (event: React.ChangeEvent<HTMLInputElement>) => void
    handleKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void
    inputRef?: React.RefObject<HTMLInputElement | null>
    dictationTargetId?: string
    ref?: React.RefObject<HTMLDivElement | null>
  }) => (
    <div ref={ref}>
      {assistant && onAssistantChange && (
        <button type="button" onClick={() => onAssistantChange('assistant-2')}>
          Change assistant
        </button>
      )}
      <input
        ref={inputRef}
        data-dictation-target={dictationTargetId}
        data-testid="quick-input"
        value={text}
        placeholder={placeholder}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
      />
      {actions}
    </div>
  )
}))

vi.mock('@renderer/components/quickAssistant/home/components/Footer', () => ({
  default: ({
    loading,
    onEsc,
    onReadAloud,
    setIsPinned
  }: {
    setIsPinned: (value: boolean) => void
    loading?: boolean
    onEsc: () => void
    onReadAloud?: () => void
  }) => (
    <div data-testid="footer">
      <button type="button" onClick={() => setIsPinned(true)}>
        Pin
      </button>
      <button type="button" onClick={onEsc}>
        Escape
      </button>
      {!loading && onReadAloud && (
        <button type="button" onClick={onReadAloud}>
          Read result aloud
        </button>
      )}
    </div>
  )
}))

vi.mock('@renderer/components/quickAssistant/home/components/ClipboardPreview', () => ({
  default: ({ clipboardText }: { clipboardText: string }) =>
    clipboardText ? <div data-testid="clipboard-preview">{clipboardText}</div> : null
}))

vi.mock('@renderer/components/quickAssistant/chat/ChatWindow', () => ({
  default: ({
    messages,
    sendMessage
  }: {
    messages: CherryUIMessage[]
    sendMessage: (text: string) => Promise<boolean>
  }) => (
    <div data-testid="chat-window">
      <button type="button" onClick={() => void sendMessage('Continue')}>
        Inline action
      </button>
      {messages.map((message) => (
        <div key={message.id} data-message-id={message.id}>
          {message.parts
            .filter((part) => part.type === 'text')
            .map((part) => part.text)
            .join('')}
        </div>
      ))}
    </div>
  )
}))

describe('finalizeLiveMessages', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('finalizes streaming content parts without replacing unchanged messages', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1500)
    const liveMessage = {
      id: 'live-message',
      role: 'assistant',
      parts: [
        { type: 'text', text: 'answer', state: 'streaming' },
        {
          type: 'reasoning',
          text: 'thinking',
          state: 'streaming',
          providerMetadata: { cherry: { startedAt: 1000 } }
        }
      ]
    } as CherryUIMessage
    const unchangedMessage = {
      id: 'done-message',
      role: 'assistant',
      parts: [{ type: 'text', text: 'done', state: 'done' }]
    } as CherryUIMessage

    const result = finalizeLiveMessages([liveMessage, unchangedMessage])

    expect(result[0].parts[0]).toMatchObject({ type: 'text', state: 'done' })
    expect(result[0].parts[1]).toMatchObject({ type: 'reasoning', state: 'done' })
    expect(readCherryMeta(result[0].parts[1] as CherryMessagePart)).toMatchObject({
      startedAt: 1000,
      thinkingMs: 500
    })
    expect(result[1]).toBe(unchangedMessage)
  })
})

describe('HomeWindow', () => {
  beforeEach(() => {
    state.persistedHistoryStale = false
    state.quickAssistantId = ''
    state.quickModel = {
      id: 'anthropic::claude-sonnet',
      modelId: 'claude-sonnet',
      name: 'Claude Sonnet',
      providerId: 'anthropic',
      group: 'Anthropic'
    }
    state.saveConversations = false
    state.assistants = [{ id: 'assistant-1', name: 'Assistant' }]
    state.haveAssistantsLoaded = true
    state.streamStatus = undefined
    state.messages = []
    state.persistedMessages = []
    state.activeExecutions = []
    state.liveAssistants = []
    state.sendMessage.mockClear()
    state.stopChat.mockClear()
    state.setMessages.mockClear()
    state.setMessages.mockImplementation((next) => {
      state.messages = typeof next === 'function' ? next(state.messages) : next
    })
    state.resetExecutionMessages.mockReset().mockImplementation(() => {
      state.liveAssistants = []
    })
    state.clearExecutionMessages.mockClear()
    state.resetTemporaryTopic.mockClear()
    state.temporaryTopicId = 'temp-topic'
    state.activeExecutions = []
    state.liveAssistants = []
    state.messages = []
    state.isPending = false
    state.bindVoiceTarget.mockReset()
    state.unbindVoiceTarget.mockReset()
    state.voiceTargetRegistration = null
    state.bindVoiceTarget.mockImplementation((registration: VoiceTargetRegistration) => {
      state.voiceTargetRegistration = registration
      return state.unbindVoiceTarget
    })
    state.overlayOnFinish = null
    state.autoReadEnabled = false
    state.autoReadUpdate.mockReset()
    state.autoReadConsume.mockReset()
    state.readMessageAloud.mockReset()
    state.isMac = false
    state.theme = 'light'
    state.windowStyle = 'default'
    state.persistTemporaryTopic.mockReset().mockResolvedValue(undefined)
    state.setQuickAssistantId.mockClear()
    state.setSaveConversations.mockClear()
    state.ipcRequest.mockClear()
    state.historyTopics = []
    state.dispatchListener = undefined
  })

  it('pins and hides the standalone window from its controls', () => {
    render(<HomeWindow />)
    fireEvent.click(screen.getByRole('button', { name: 'Pin' }))
    expect(state.ipcRequest).toHaveBeenCalledWith('quick_assistant.set_pin', { isPinned: true })
    fireEvent.click(screen.getByRole('button', { name: 'Escape' }))
    expect(state.ipcRequest).toHaveBeenCalledWith('quick_assistant.hide')
  })

  it('sends an image-only message through managed storage and allows removing a pasted image', async () => {
    state.ipcRequest.mockImplementation(async (route: string) => {
      if (route === 'file.create_internal_entry') return { id: 'image-entry' }
      if (route === 'file.get_physical_path') return '/managed/image.png'
      return route === 'file.get_metadata' ? { kind: 'file', mime: 'image/png' } : null
    })
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview')
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    try {
      render(<HomeWindow />)
      const image = new NodeBlob(['image bytes'], { type: 'image/png' })
      fireEvent.paste(screen.getByTestId('quick-input'), { clipboardData: { files: [image] } })
      expect(await screen.findByRole('img', { name: 'image.png' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'quickAssistant.images.remove' }))
      expect(screen.queryByRole('img', { name: 'image.png' })).not.toBeInTheDocument()
      fireEvent.paste(screen.getByTestId('quick-input'), { clipboardData: { files: [image] } })
      fireEvent.keyDown(screen.getByTestId('quick-input'), { code: 'Enter' })
      await waitFor(() =>
        expect(state.sendMessage).toHaveBeenCalledWith(
          {
            text: '',
            files: [
              expect.objectContaining({
                type: 'file',
                mediaType: 'image/png',
                url: 'file:///managed/image.png',
                providerMetadata: { cherry: expect.objectContaining({ fileEntryId: 'image-entry' }) }
              })
            ]
          },
          expect.anything()
        )
      )
      const parts: CherryMessagePart[] = state.sendMessage.mock.calls.at(-1)![1].body.userMessageParts
      const file = parts.find((part: CherryMessagePart) => part.type === 'file')
      const text = parts.find((part: CherryMessagePart) => part.type === 'text')
      if (file?.type !== 'file' || text?.type !== 'text') throw new Error('Missing composed attachment')
      const sourceId = readCherryMeta(file)?.fileTokenSourceId
      expect(readCherryMeta(text)?.composer?.tokens).toEqual([
        expect.objectContaining({ id: `file:${sourceId}`, kind: 'file' })
      ])
      expect(screen.queryByRole('img', { name: 'image.png' })).not.toBeInTheDocument()
    } finally {
      state.ipcRequest.mockReset()
      createUrl.mockRestore()
      revokeUrl.mockRestore()
    }
  })

  it('persists an assistant selected from the quick assistant home view', async () => {
    const user = userEvent.setup()
    state.quickAssistantId = 'assistant-1'

    render(<HomeWindow />)
    await user.click(screen.getByRole('button', { name: 'Change assistant' }))

    expect(state.setQuickAssistantId).toHaveBeenCalledWith('assistant-2')
    await waitFor(() => expect(screen.getByTestId('quick-input')).toHaveFocus())
  })

  it('starts a fresh home conversation when the assistant changes after a response', async () => {
    const user = userEvent.setup()
    state.quickAssistantId = 'assistant-1'

    render(<HomeWindow />)
    await user.type(screen.getByTestId('quick-input'), 'hello')
    await user.keyboard('{Enter}')
    expect(await screen.findByTestId('chat-window')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Change assistant' }))

    expect(screen.getByTestId('quick-input')).toBeInTheDocument()
    expect(state.resetTemporaryTopic).toHaveBeenCalledOnce()
    expect(state.setQuickAssistantId).toHaveBeenCalledWith('assistant-2')
    await waitFor(() => expect(screen.getByTestId('quick-input')).toHaveFocus())
  })

  it('uses an opaque floating surface for the Windows dark-mode first render', () => {
    state.theme = 'dark'

    const { container } = render(<HomeWindow />)

    // Windows needs the opaque floating-surface token because its native window is not transparent.
    expect(container.querySelector<HTMLElement>('[data-ui~="quick-assistant.view"]')?.style.backgroundColor).toBe(
      'var(--popover)'
    )
  })

  it('uses the configured quick model in model-only mode', () => {
    const quickModelId = state.quickModel!.id
    render(<HomeWindow />)

    const input = screen.getByTestId('quick-input')
    expect(input).toHaveAttribute('placeholder', 'Ask Claude Sonnet')

    fireEvent.change(input, { target: { value: 'hello' } })
    fireEvent.keyDown(input, { code: 'Enter', key: 'Enter' })

    expect(state.sendMessage).toHaveBeenCalledWith({ text: 'hello' }, { body: { mentionedModels: [quickModelId] } })
  })

  it('does not fall back to the default model while the quick model is unresolved', () => {
    state.quickModel = undefined

    render(<HomeWindow />)

    expect(screen.queryByTestId('quick-input')).not.toBeInTheDocument()
    expect(state.sendMessage).not.toHaveBeenCalled()
  })

  it('continues from the latest assistant after the topic is saved', async () => {
    const user = userEvent.setup()
    state.quickAssistantId = 'assistant-1'
    state.saveConversations = true
    const { rerender } = render(<HomeWindow />)

    await user.type(screen.getByTestId('quick-input'), 'My dog is Jack')
    await user.keyboard('{Enter}')
    state.streamStatus = 'streaming'
    state.activeExecutions = [{ executionId: 'provider::model', attemptId: 1 }]
    rerender(<HomeWindow />)
    state.streamStatus = 'done'
    state.activeExecutions = []
    state.liveAssistants = [{ id: 'assistant-turn-1', role: 'assistant', parts: [] }] as never[]
    rerender(<HomeWindow />)
    await waitFor(() => expect(state.persistTemporaryTopic).toHaveBeenCalledWith('My dog is Jack'))
    await waitFor(() => expect(screen.getByTestId('quick-input')).not.toBeDisabled())

    await user.type(screen.getByTestId('quick-input'), 'What is my dog called?')
    await user.keyboard('{Enter}')

    expect(state.sendMessage).toHaveBeenLastCalledWith(
      { text: 'What is my dog called?' },
      { body: { parentAnchorId: 'assistant-turn-1' } }
    )
  })

  it('keeps the response mounted through completion and saved-history loading', async () => {
    const user = userEvent.setup()
    state.quickAssistantId = 'assistant-1'
    state.saveConversations = true
    const { rerender } = render(<HomeWindow />)
    await user.type(screen.getByTestId('quick-input'), 'Explain scrolling')
    await user.keyboard('{Enter}')
    state.messages = [{ id: 'user-1', role: 'user', parts: [{ type: 'text', text: 'Explain scrolling' }] }]
    act(() =>
      state.dispatchListener?.({
        ok: true,
        topicId: 'temp-topic',
        ack: { mode: 'started', reservedMessages: state.messages }
      })
    )
    state.streamStatus = 'streaming'
    state.activeExecutions = [{ executionId: 'provider::model', attemptId: 1 }]
    state.liveAssistants = [
      {
        id: 'answer-1',
        role: 'assistant',
        parts: [{ type: 'text', text: 'A long response', state: 'streaming' }]
      }
    ] as never[]
    rerender(<HomeWindow />)
    const response = await screen.findByText('A long response')

    act(() =>
      state.overlayOnFinish?.('provider::model', {
        attemptId: 1,
        userMessageId: 'user-1',
        message: state.liveAssistants[0],
        isAbort: false,
        isError: false
      })
    )
    state.persistedMessages = [
      { id: 'older-question', role: 'user', parts: [{ type: 'text', text: 'A different conversation' }] }
    ]
    state.persistedHistoryStale = true
    state.streamStatus = 'done'
    state.activeExecutions = []
    await act(async () => rerender(<HomeWindow />))
    expect(screen.getByText('A long response')).toBe(response)
    expect(screen.queryByText('A different conversation')).not.toBeInTheDocument()

    state.persistedHistoryStale = false
    state.persistedMessages = [
      ...state.messages,
      {
        id: 'answer-1',
        role: 'assistant',
        parts: [{ type: 'text', text: 'A long response', state: 'done' }]
      }
    ]
    rerender(<HomeWindow />)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'quickAssistant.history.open_in_main' })).toBeEnabled()
    )
    expect(screen.getByText('A long response')).toBe(response)

    await user.type(screen.getByTestId('quick-input'), 'Continue')
    await user.keyboard('{Enter}')
    state.messages = [...state.messages, { id: 'user-2', role: 'user', parts: [{ type: 'text', text: 'Continue' }] }]
    state.streamStatus = 'streaming'
    state.activeExecutions = [{ executionId: 'provider::model', attemptId: 2 }]
    state.liveAssistants = [
      {
        id: 'answer-2',
        role: 'assistant',
        parts: [{ type: 'text', text: 'The next response', state: 'streaming' }]
      }
    ] as never[]
    rerender(<HomeWindow />)
    const nextResponse = screen.getByText('The next response')

    state.streamStatus = 'done'
    state.activeExecutions = []
    rerender(<HomeWindow />)
    expect(screen.getByText('The next response')).toBe(nextResponse)
    expect(screen.getByText('A long response')).toBe(response)
    expect(screen.getByTestId('chat-window')).toHaveTextContent(
      'Explain scrollingA long responseContinueThe next response'
    )

    state.historyTopics = [
      { id: 'temp-topic', name: 'Current' },
      { id: 'older-topic', name: 'Older' }
    ]
    state.persistedMessages = []
    rerender(<HomeWindow />)
    await user.click(screen.getByRole('button', { name: 'quickAssistant.history.older' }))
    expect(screen.queryByText('A long response')).not.toBeInTheDocument()
    expect(screen.queryByText('The next response')).not.toBeInTheDocument()
  })

  it('keeps typed input out of the clipboard preview', () => {
    render(<HomeWindow />)

    fireEvent.change(screen.getByTestId('quick-input'), { target: { value: 'hello' } })

    expect(screen.getByTestId('quick-input')).toHaveValue('hello')
    expect(screen.queryByTestId('clipboard-preview')).not.toBeInTheDocument()
  })

  it('binds dictation to the temporary topic and replaces the live input selection without sending', async () => {
    render(<HomeWindow />)
    await waitFor(() => expect(state.voiceTargetRegistration).not.toBeNull())

    const input = screen.getByTestId<HTMLInputElement>('quick-input')
    fireEvent.change(input, { target: { value: 'hello world' } })
    input.setSelectionRange(6, 11)

    expect(state.voiceTargetRegistration).toMatchObject({
      targetId: 'quick-assistant-input:temp-topic',
      sourceEntityId: 'temp-topic',
      owner: window
    })
    expect(state.voiceTargetRegistration?.captureReplaceRange()).toEqual({ from: 6, to: 11 })

    act(() => {
      expect(state.voiceTargetRegistration?.replaceRange({ from: 6, to: 11 }, 'voice')).toBe(true)
    })

    expect(input).toHaveValue('hello voice')
    expect(input.selectionStart).toBe(11)
    expect(input.selectionEnd).toBe(11)
    expect(state.sendMessage).not.toHaveBeenCalled()
  })

  it('unbinds the old input target and binds a distinct target when the temporary topic changes', async () => {
    const { rerender, unmount } = render(<HomeWindow />)
    await waitFor(() => expect(state.bindVoiceTarget).toHaveBeenCalledOnce())

    state.temporaryTopicId = 'temp-topic-next'
    rerender(<HomeWindow />)

    await waitFor(() => expect(state.bindVoiceTarget).toHaveBeenCalledTimes(2))
    expect(state.unbindVoiceTarget).toHaveBeenCalledOnce()
    expect(state.bindVoiceTarget.mock.calls[1][0]).toMatchObject({
      targetId: 'quick-assistant-input:temp-topic-next',
      sourceEntityId: 'temp-topic-next'
    })

    unmount()
    expect(state.unbindVoiceTarget).toHaveBeenCalledTimes(2)
  })

  it('reads eligible live text before completion through the incremental coordinator', async () => {
    state.autoReadEnabled = true
    const spoken: string[] = []
    const coordinator = new AutoReadService({
      supportsStreaming: async () => true,
      playback: {
        start: async (input) => {
          spoken.push(input.text)
          return { status: 'started' }
        },
        stopAutoRead: async () => true
      }
    })
    state.autoReadUpdate.mockImplementation((input) => coordinator.update(input))
    const view = render(<HomeWindow />)
    fireEvent.change(screen.getByTestId('quick-input'), { target: { value: 'Read this aloud' } })
    fireEvent.keyDown(screen.getByTestId('quick-input'), { code: 'Enter' })
    state.activeExecutions = [{ executionId: 'provider::model', attemptId: 7 }]
    view.rerender(<HomeWindow />)
    await act(async () => {
      state.overlayOnUpdate?.('provider::model', {
        type: 'snapshot',
        attemptId: 7,
        message: {
          id: 'active-assistant',
          role: 'assistant',
          parts: [
            { type: 'reasoning', text: 'Private.' },
            { type: 'text', text: 'Live answer. ' }
          ]
        }
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(spoken).toEqual(['Live answer.'])
    await coordinator.setEnabled(true)
    await coordinator.setEnabled(false)
  })

  it('forwards a tracked chat finish to auto-read and exposes that exact result for manual playback', async () => {
    state.autoReadEnabled = true
    const view = render(<HomeWindow />)
    const prompt = screen.getByTestId('quick-input')
    fireEvent.change(prompt, { target: { value: 'Question' } })
    fireEvent.keyDown(prompt, { key: 'Enter', code: 'Enter' })
    state.isPending = true
    view.rerender(<HomeWindow />)
    state.isPending = false
    view.rerender(<HomeWindow />)
    state.activeExecutions = [{ executionId: 'provider::model', attemptId: 7 }]
    view.rerender(<HomeWindow />)
    const message = {
      id: 'quick-result-7',
      role: 'assistant',
      parts: [{ type: 'text', text: 'spoken result', state: 'done' }]
    } as CherryUIMessage

    const finishEvent = {
      attemptId: 7,
      message,
      isAbort: false,
      isError: false
    }
    act(() => {
      state.overlayOnFinish?.('provider::model', finishEvent)
      state.overlayOnFinish?.('provider::model', finishEvent)
    })

    expect(state.autoReadConsume).toHaveBeenCalledOnce()
    expect(state.autoReadConsume).toHaveBeenCalledWith({
      enabled: true,
      message,
      attemptId: 7,
      isAbort: false,
      isError: false,
      eligible: true
    })
    fireEvent.click(screen.getByRole('button', { name: 'Read result aloud' }))
    expect(state.readMessageAloud).toHaveBeenCalledWith({
      messageId: 'quick-result-7',
      parts: message.parts,
      focusOnClose: expect.any(Function)
    })

    const input = screen.getByTestId('quick-input')
    input.blur()
    const focusOnClose = state.readMessageAloud.mock.calls[0][0].focusOnClose as () => void
    act(() => focusOnClose())
    expect(input).toHaveFocus()

    state.isPending = true
    view.rerender(<HomeWindow />)
    expect(screen.queryByRole('button', { name: 'Read result aloud' })).not.toBeInTheDocument()
  })

  it('does not infer auto-read from an execution disappearing without a finish event', () => {
    state.autoReadEnabled = true
    const view = render(<HomeWindow />)
    const prompt = screen.getByTestId('quick-input')
    fireEvent.change(prompt, { target: { value: 'Question' } })
    fireEvent.keyDown(prompt, { key: 'Enter', code: 'Enter' })
    state.isPending = true
    view.rerender(<HomeWindow />)
    state.isPending = false
    view.rerender(<HomeWindow />)
    state.activeExecutions = [{ executionId: 'provider::model', attemptId: 8 }]
    view.rerender(<HomeWindow />)

    state.activeExecutions = []
    view.rerender(<HomeWindow />)

    expect(state.autoReadConsume).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Read result aloud' })).not.toBeInTheDocument()
  })

  it('marks home finishes ineligible and never offers manual playback', () => {
    state.autoReadEnabled = true
    const view = render(<HomeWindow />)
    state.activeExecutions = [{ executionId: 'provider::model', attemptId: 9 }]
    view.rerender(<HomeWindow />)
    const message = {
      id: 'home-result',
      role: 'assistant',
      parts: [{ type: 'text', text: 'background result', state: 'done' }]
    } as CherryUIMessage

    act(() => {
      state.overlayOnFinish?.('provider::model', {
        attemptId: 9,
        message,
        isAbort: false,
        isError: false
      })
    })

    expect(state.autoReadConsume).toHaveBeenCalledWith(expect.objectContaining({ message, eligible: false }))
    expect(screen.queryByRole('button', { name: 'Read result aloud' })).not.toBeInTheDocument()
    expect(state.readMessageAloud).not.toHaveBeenCalled()
  })

  it('rejects a stale completion after the temporary topic is reset', () => {
    state.autoReadEnabled = true
    const view = render(<HomeWindow />)
    const prompt = screen.getByTestId('quick-input')
    fireEvent.change(prompt, { target: { value: 'Question' } })
    fireEvent.keyDown(prompt, { key: 'Enter', code: 'Enter' })
    state.isPending = true
    view.rerender(<HomeWindow />)
    state.isPending = false
    view.rerender(<HomeWindow />)
    state.activeExecutions = [{ executionId: 'provider::model', attemptId: 10 }]
    view.rerender(<HomeWindow />)

    fireEvent.click(screen.getByRole('button', { name: 'Escape' }))
    act(() => {
      state.overlayOnFinish?.('provider::model', {
        attemptId: 10,
        message: {
          id: 'stale-result-before-rebind',
          role: 'assistant',
          parts: [{ type: 'text', text: 'must stay silent', state: 'done' }]
        },
        isAbort: false,
        isError: false
      })
    })
    state.temporaryTopicId = 'temp-topic-next'
    state.activeExecutions = []
    view.rerender(<HomeWindow />)

    act(() => {
      state.overlayOnFinish?.('provider::model', {
        attemptId: 10,
        message: {
          id: 'stale-result',
          role: 'assistant',
          parts: [{ type: 'text', text: 'must stay silent', state: 'done' }]
        },
        isAbort: false,
        isError: false
      })
    })

    expect(state.autoReadConsume).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Read result aloud' })).not.toBeInTheDocument()
  })

  it('names a saved conversation from the first successful request', async () => {
    const user = userEvent.setup()
    state.quickAssistantId = 'assistant-1'
    state.saveConversations = true
    const { rerender } = render(<HomeWindow />)

    await user.type(screen.getByTestId('quick-input'), 'Failed question')
    await user.keyboard('{Enter}')

    state.streamStatus = 'streaming'
    rerender(<HomeWindow />)
    state.streamStatus = 'error'
    rerender(<HomeWindow />)
    expect(state.persistTemporaryTopic).not.toHaveBeenCalled()

    await user.type(screen.getByTestId('quick-input'), 'Successful question')
    await user.keyboard('{Enter}')

    state.streamStatus = 'done'
    rerender(<HomeWindow />)

    await waitFor(() => {
      expect(state.persistTemporaryTopic).toHaveBeenCalledWith('Successful question')
    })
  })

  it('keeps a failed conversation save visible and retryable', async () => {
    const user = userEvent.setup()
    state.quickAssistantId = 'assistant-1'
    state.saveConversations = true
    state.persistTemporaryTopic.mockRejectedValueOnce(new Error('disk full')).mockResolvedValueOnce(undefined)
    const { rerender } = render(<HomeWindow />)

    await user.type(screen.getByTestId('quick-input'), 'Important question')
    await user.keyboard('{Enter}')
    state.streamStatus = 'streaming'
    rerender(<HomeWindow />)
    state.streamStatus = 'done'
    rerender(<HomeWindow />)

    expect(await screen.findByText('quickAssistant.errors.save_conversation_failed')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'common.retry' }))

    await waitFor(() => {
      expect(screen.queryByText('quickAssistant.errors.save_conversation_failed')).not.toBeInTheDocument()
    })
    expect(state.persistTemporaryTopic).toHaveBeenCalledTimes(2)
  })

  it('prevents retrying a conversation save while a response is streaming', async () => {
    const user = userEvent.setup()
    state.quickAssistantId = 'assistant-1'
    state.saveConversations = true
    state.persistTemporaryTopic.mockRejectedValueOnce(new Error('disk full'))
    const { rerender } = render(<HomeWindow />)

    await user.type(screen.getByTestId('quick-input'), 'Important question')
    await user.keyboard('{Enter}')
    state.streamStatus = 'streaming'
    rerender(<HomeWindow />)
    state.streamStatus = 'done'
    rerender(<HomeWindow />)

    const retry = await screen.findByRole('button', { name: 'common.retry' })

    await user.type(screen.getByTestId('quick-input'), 'Retry question')
    await user.keyboard('{Enter}')
    expect(retry).toBeDisabled()

    state.streamStatus = 'streaming'
    rerender(<HomeWindow />)

    expect(retry).toBeDisabled()
    await user.click(retry)
    expect(state.persistTemporaryTopic).toHaveBeenCalledTimes(1)
  })

  it('selects the first assistant before allowing a first-run Saved send', () => {
    state.saveConversations = true
    state.quickAssistantId = ''

    render(<HomeWindow />)

    expect(state.setQuickAssistantId).toHaveBeenCalledWith('assistant-1')
    expect(screen.getByTestId('quick-input')).toHaveAttribute('placeholder', 'Ask Assistant')
    fireEvent.change(screen.getByTestId('quick-input'), { target: { value: 'Saved question' } })
    fireEvent.keyDown(screen.getByTestId('quick-input'), { code: 'Enter', key: 'Enter' })
    expect(state.sendMessage).toHaveBeenCalledWith({ text: 'Saved question' }, { body: {} })
  })

  it('falls back to Temporary model mode when Saved has no assistant', () => {
    state.saveConversations = true
    state.quickAssistantId = ''
    state.assistants = []
    const { rerender } = render(<HomeWindow />)

    expect(state.setSaveConversations).toHaveBeenCalledWith(false)
    expect(screen.queryByTestId('quick-input')).not.toBeInTheDocument()

    state.saveConversations = false
    rerender(<HomeWindow />)
    expect(screen.getByTestId('quick-input')).toHaveAttribute('placeholder', 'Ask Claude Sonnet')
  })

  it('navigates saved assistant history and opens the exact topic in the main app', async () => {
    state.quickAssistantId = 'assistant-1'
    state.saveConversations = true
    state.historyTopics = [{ id: 'saved-topic', name: 'Saved topic' }]

    render(<HomeWindow />)
    fireEvent.keyDown(window, { code: 'BracketLeft', metaKey: true })

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'quickAssistant.history.open_in_main' })).toBeEnabled()
    )
    expect(screen.queryByText('Saved topic')).not.toBeInTheDocument()
    fireEvent.keyDown(window, { code: 'KeyJ', metaKey: true })

    expect(state.ipcRequest).toHaveBeenCalledWith('quick_assistant.hide')
    expect(state.ipcRequest).toHaveBeenCalledWith('navigation.focus_or_open_conversation', {
      target: { conversationType: 'assistant', conversationId: 'saved-topic' },
      title: 'Saved topic'
    })
  })

  it('does not expose conversation navigation in Temporary mode', () => {
    state.quickAssistantId = 'assistant-1'
    state.saveConversations = false
    state.historyTopics = [{ id: 'saved-topic', name: 'Saved topic' }]

    render(<HomeWindow />)
    fireEvent.keyDown(window, { code: 'BracketLeft', metaKey: true })

    expect(screen.queryByRole('button', { name: 'quickAssistant.history.older' })).not.toBeInTheDocument()
    expect(screen.queryByText('Saved topic')).not.toBeInTheDocument()
  })

  it('does not register history shortcuts in the settings preview', () => {
    state.quickAssistantId = 'assistant-1'
    state.saveConversations = true
    state.historyTopics = [{ id: 'saved-topic', name: 'Saved topic' }]

    render(<QuickAssistantView />)
    expect(screen.getByRole('button', { name: 'quickAssistant.history.older' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'quickAssistant.images.add' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Change assistant' })).toBeInTheDocument()
    fireEvent.keyDown(window, { code: 'BracketLeft', metaKey: true })

    expect(screen.queryByText('Saved topic')).not.toBeInTheDocument()
  })

  it('reconciles each optimistic user id with its authoritative reserved id', async () => {
    const user = userEvent.setup()
    const view = render(<HomeWindow />)
    for (const id of ['authoritative-first', 'authoritative-second']) {
      await user.type(screen.getByTestId('quick-input'), 'same')
      await user.keyboard('{Enter}')
      act(() =>
        state.dispatchListener?.({
          ok: true,
          topicId: 'temp-topic',
          ack: { mode: 'started', reservedMessages: [{ id, role: 'user', parts: [{ type: 'text', text: 'same' }] }] }
        })
      )
      state.streamStatus = 'streaming'
      view.rerender(<HomeWindow />)
      state.streamStatus = 'done'
      view.rerender(<HomeWindow />)
    }
    expect(screen.getAllByText('same').map((element) => element.dataset.messageId)).toEqual([
      'authoritative-first',
      'authoritative-second'
    ])
  })

  it('resets a selected saved topic when Saved mode is turned off', async () => {
    state.quickAssistantId = 'assistant-1'
    state.saveConversations = true
    state.historyTopics = [{ id: 'saved-topic', name: 'Saved topic' }]
    const { rerender } = render(<HomeWindow />)
    fireEvent.keyDown(window, { code: 'BracketLeft', metaKey: true })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'quickAssistant.history.open_in_main' })).toBeEnabled()
    )

    state.saveConversations = false
    rerender(<HomeWindow />)

    await waitFor(() => expect(state.resetTemporaryTopic).toHaveBeenCalledOnce())
    expect(screen.queryByRole('button', { name: 'quickAssistant.history.open_in_main' })).not.toBeInTheDocument()
  })

  it('blocks history navigation while the current scratch save has failed', async () => {
    const user = userEvent.setup()
    state.quickAssistantId = 'assistant-1'
    state.saveConversations = true
    state.historyTopics = [{ id: 'saved-topic', name: 'Saved topic' }]
    state.persistTemporaryTopic.mockRejectedValueOnce(new Error('disk full'))
    const { rerender } = render(<HomeWindow />)

    await user.type(screen.getByTestId('quick-input'), 'Important question')
    await user.keyboard('{Enter}')
    state.streamStatus = 'done'
    rerender(<HomeWindow />)
    await screen.findByText('quickAssistant.errors.save_conversation_failed')
    fireEvent.keyDown(window, { code: 'BracketLeft', metaKey: true })

    expect(screen.queryByText('Saved topic')).not.toBeInTheDocument()
  })

  it('clears a failed-save retry without discarding the conversation when switching to Temporary', async () => {
    const user = userEvent.setup()
    state.quickAssistantId = 'assistant-1'
    state.saveConversations = true
    state.persistTemporaryTopic.mockRejectedValueOnce(new Error('disk full'))
    const { rerender } = render(<HomeWindow />)

    await user.type(screen.getByTestId('quick-input'), 'Keep this conversation')
    await user.keyboard('{Enter}')
    state.streamStatus = 'done'
    rerender(<HomeWindow />)
    await screen.findByText('quickAssistant.errors.save_conversation_failed')

    state.saveConversations = false
    rerender(<HomeWindow />)

    await waitFor(() => {
      expect(screen.queryByText('quickAssistant.errors.save_conversation_failed')).not.toBeInTheDocument()
    })
    expect(screen.getByTestId('chat-window')).toBeInTheDocument()
    expect(state.resetTemporaryTopic).not.toHaveBeenCalled()
    expect(state.persistTemporaryTopic).toHaveBeenCalledTimes(1)
  })

  it('hides immediately and reopens at home with an empty draft after stopping', async () => {
    state.stopChat.mockResolvedValue(undefined)
    const user = userEvent.setup()
    render(<HomeWindow />)
    const input = screen.getByRole('textbox')
    await user.type(input, 'Explain this')
    await user.keyboard('{Enter}')
    state.ipcRequest.mockClear()
    await act(async () => state.ipcListeners.get('quick_assistant.dismiss')!())
    expect(state.ipcRequest).toHaveBeenCalledWith('quick_assistant.hide')
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''))
    expect(state.resetTemporaryTopic).toHaveBeenCalled()
    expect(state.stopChat).toHaveBeenCalled()
  })

  it('uses the quick model for an inline action without sending the draft', async () => {
    const user = userEvent.setup()
    render(<QuickAssistantView />)
    await user.type(screen.getByRole('textbox'), 'Hello{Enter}')
    await screen.findByTestId('chat-window')
    await user.type(screen.getByRole('textbox'), 'Draft')
    await user.click(screen.getByRole('button', { name: 'Inline action' }))
    expect(state.sendMessage).toHaveBeenLastCalledWith(
      { text: 'Continue' },
      { body: { mentionedModels: ['anthropic::claude-sonnet'] } }
    )
    expect(screen.getByRole('textbox')).toHaveValue('Draft')
  })

  it('keeps preview controls local and never consumes native window events or screen context', () => {
    render(<QuickAssistantView />)
    fireEvent.click(screen.getByRole('button', { name: 'Pin' }))
    fireEvent.click(screen.getByRole('button', { name: 'Escape' }))
    expect(state.ipcListeners.has('quick_assistant.dismiss')).toBe(false)
    expect(state.ipcListeners.has('quick_assistant.shown')).toBe(false)
    expect(state.ipcRequest).not.toHaveBeenCalledWith('quick_assistant.take_screen_context')
    expect(state.ipcRequest).not.toHaveBeenCalledWith('quick_assistant.set_pin', expect.anything())
    expect(state.ipcRequest).not.toHaveBeenCalledWith('quick_assistant.hide')
  })

  it('keeps preview replies temporary when the floating window saves conversations', async () => {
    state.quickAssistantId = 'assistant-1'
    state.saveConversations = true
    const view = render(<QuickAssistantView />)
    await userEvent.setup().type(screen.getByRole('textbox'), 'Preview{Enter}')
    expect(state.sendMessage).toHaveBeenCalledOnce()
    state.streamStatus = 'done'
    view.rerender(<QuickAssistantView />)
    await screen.findByTestId('chat-window')
    expect(state.persistTemporaryTopic).not.toHaveBeenCalled()
  })
})
