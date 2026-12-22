import QuickAssistantView from '@renderer/components/quickAssistant/home/QuickAssistantView'
import { ipcApi } from '@renderer/ipc'

const windowControls = {
  setPinned: (isPinned: boolean) => {
    void ipcApi.request('quick_assistant.set_pin', { isPinned })
  },
  hide: () => {
    void ipcApi.request('quick_assistant.hide')
  },
  subscribeShown: (handler: () => void) => ipcApi.on('quick_assistant.shown', handler),
  subscribeDismiss: (handler: () => void) => ipcApi.on('quick_assistant.dismiss', handler),
  takeScreenContext: () => ipcApi.request('quick_assistant.take_screen_context'),
  openConversation: (conversationId: string, title: string) => {
    void ipcApi.request('navigation.focus_or_open_conversation', {
      target: { conversationType: 'assistant', conversationId },
      title
    })
  }
}

export default function HomeWindow() {
  return <QuickAssistantView windowControls={windowControls} />
}
