import '@renderer/assets/styles/index.css'
import '@renderer/assets/styles/tailwind.css'
import { createRoot } from 'react-dom/client'

import '@cherrystudio/ui/components/composites/markdown/styles.css'

import { prepareWindow } from '@renderer/windows/prepareWindow'

import QuickAssistantApp from './QuickAssistantApp'

await prepareWindow({
  preference: [
    'app.language',
    'ui.custom_css',
    'ui.theme_mode',
    'ui.theme_user.color_primary',
    'ui.window_style',
    'feature.quick_assistant.assistant_id',
    'feature.quick_assistant.model_id',
    'chat.default_model_id',
    'feature.quick_assistant.read_clipboard_at_startup',
    'feature.voice.recognition.model_id',
    'feature.quick_assistant.screen_context',
    'feature.voice.dictation.hold_shortcut',
    'feature.voice.dictation.mouse_hold_enabled',
    'feature.voice.dictation.toggle_shortcut',
    'feature.quick_assistant.save_conversations',
    'chat.message.navigation_mode'
  ]
})

const root = createRoot(document.getElementById('root') as HTMLElement)
root.render(<QuickAssistantApp />)
