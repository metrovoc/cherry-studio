import { describe, expect, it } from 'vitest'

import { WindowType } from '../types'
import { WINDOW_TYPE_REGISTRY } from '../windowRegistry'

// On macOS, `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })` without
// `skipTransformProcessType: true` runs TransformProcessType(UIElement) inside Electron,
// deactivating the whole app (all windows drop behind the frontmost app) and removing
// the Dock icon. applyWindowBehavior executes the registry declaration on every window
// creation, so every entry opting into visibleOnFullScreen must skip the transform.
describe('WINDOW_TYPE_REGISTRY behavior invariants', () => {
  it('every visibleOnFullScreen declaration skips the macOS process transform', () => {
    for (const entry of Object.values(WINDOW_TYPE_REGISTRY)) {
      if (!entry) continue
      const declaration = entry.behavior?.visibleOnAllWorkspaces
      if (declaration?.visibleOnFullScreen) {
        expect(declaration.skipTransformProcessType, `WindowType '${entry.type}'`).toBe(true)
      }
    }
  })

  it('SelectionToolbar and QuickAssistant declare the flag (regression: enabling selection assistant hid the app)', () => {
    for (const type of [WindowType.SelectionToolbar, WindowType.QuickAssistant]) {
      expect(
        WINDOW_TYPE_REGISTRY[type]?.behavior?.visibleOnAllWorkspaces?.skipTransformProcessType,
        `WindowType '${type}'`
      ).toBe(true)
    }
  })

  it('keeps screenshot overlays on their capture Space while allowing fullscreen coverage', () => {
    expect(WINDOW_TYPE_REGISTRY[WindowType.Screenshot]?.behavior?.visibleOnAllWorkspaces).toEqual({
      enabled: false,
      visibleOnFullScreen: true,
      skipTransformProcessType: true
    })
  })

  it.each([WindowType.QuickAssistant, WindowType.SelectionAction])(
    'keeps %s transient and nonactivating on the foreground Space',
    (type) => {
      expect(WINDOW_TYPE_REGISTRY[type]?.quirks?.macAttachAuxiliaryPanels).toBe(true)
      expect(WINDOW_TYPE_REGISTRY[type]?.windowOptions.platformOverrides?.mac).toMatchObject({
        type: 'panel',
        hiddenInMissionControl: true
      })
    }
  )

  it('keeps the selection toolbar from taking keyboard focus', () => {
    expect(WINDOW_TYPE_REGISTRY[WindowType.SelectionToolbar]?.windowOptions.platformOverrides?.mac).toMatchObject({
      type: 'panel',
      focusable: false
    })
  })

  it('keeps selection results auxiliary when their source window is fullscreen', () => {
    expect(WINDOW_TYPE_REGISTRY[WindowType.SelectionAction]?.windowOptions.platformOverrides?.mac).toMatchObject({
      type: 'panel',
      fullscreenable: false,
      hiddenInMissionControl: true
    })
    expect(WINDOW_TYPE_REGISTRY[WindowType.SelectionAction]?.behavior?.visibleOnAllWorkspaces).toMatchObject({
      enabled: true,
      visibleOnFullScreen: true
    })
  })
})

describe('WINDOW_TYPE_REGISTRY preload invariants', () => {
  it('isolates the database upgrade panel from the shared preload', () => {
    const panel = WINDOW_TYPE_REGISTRY[WindowType.DatabaseUpgrade]
    expect(panel?.preload).toBe('databaseUpgrade.js')
    expect(panel?.windowOptions.webPreferences?.sandbox).toBe(true)
  })

  it('every window using the shared preload disables the sandbox', () => {
    for (const entry of Object.values(WINDOW_TYPE_REGISTRY)) {
      if (!entry) continue
      if ((entry.preload ?? 'preload.js') !== 'preload.js') continue
      expect(entry.windowOptions.webPreferences?.sandbox, `WindowType '${entry.type}'`).toBe(false)
    }
  })
})
