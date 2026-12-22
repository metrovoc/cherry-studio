import { setupTestDatabase } from '@test-helpers/db'
import { and, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'

import { preferenceTable } from '@data/db/schemas/preference'
import { seeders } from '@data/db/seeding/seederRegistry'
import { SeedRunner } from '@data/db/seeding/SeedRunner'
import type { SelectionActionItem } from '@shared/data/preference/preferenceTypes'

const ACTION_ITEMS_KEY = 'feature.selection.action_items'
const ACTION_ITEM_SEEDERS = seeders.filter(
  ({ name }) => name === 'selectionActionItemsUpgrade' || name === 'preference'
)

const ASK_AGENT_DISABLED: SelectionActionItem = {
  id: 'ask-agent',
  name: 'selection.action.builtin.ask_agent',
  enabled: false,
  isBuiltIn: true,
  icon: 'bot'
}

describe('SelectionActionItemsUpgradeSeeder', () => {
  const dbh = setupTestDatabase()

  const readActionItems = () =>
    dbh.db
      .select({ value: preferenceTable.value })
      .from(preferenceTable)
      .where(and(eq(preferenceTable.scope, 'default'), eq(preferenceTable.key, ACTION_ITEMS_KEY)))
      .get()?.value as SelectionActionItem[] | undefined

  const writeActionItems = (value: unknown[]) => {
    dbh.db.insert(preferenceTable).values({ scope: 'default', key: ACTION_ITEMS_KEY, value }).run()
  }

  it('seeds an editable Phrase followed by Explain and Translate without losing other actions', () => {
    new SeedRunner(dbh.db).runAll(ACTION_ITEM_SEEDERS)
    const items = readActionItems()!
    expect(items.filter((item) => item.enabled).map((item) => item.id)).toEqual(['phrase', 'explain', 'translate'])
    expect(items[0]).toMatchObject({
      isBuiltIn: false,
      icon: 'lightbulb',
      runner: 'default',
      prompt: 'Selected text: {{text}}',
      systemPrompt: expect.stringContaining('Respond in {{language}}')
    })
    expect(items[0].assistantId).toBeUndefined()
    expect(items.map((item) => item.id).sort()).toEqual([
      'ask-agent',
      'copy',
      'explain',
      'phrase',
      'quote',
      'refine',
      'search',
      'summary',
      'translate'
    ])
    const prefs = Object.fromEntries(
      dbh.db
        .select()
        .from(preferenceTable)
        .all()
        .map((row) => [row.key, row.value])
    )
    expect(prefs).toMatchObject({
      'feature.selection.compact': true,
      'feature.selection.show_toolbar_logo': false,
      'feature.selection.remember_win_size': true
    })
  })

  it('preserves personal Phrase and Explain bindings, order and appearance across upgrades', () => {
    const existing = ['Explain', 'Phrase'].map((name) => ({
      id: 'user-' + name,
      name,
      enabled: true,
      isBuiltIn: false,
      runner: 'assistant',
      assistantId: 'custom-' + name,
      prompt: name + ' {{text}}'
    }))
    writeActionItems([...existing, ASK_AGENT_DISABLED])
    const prefs = {
      'feature.selection.compact': false,
      'feature.selection.show_toolbar_logo': true,
      'feature.selection.remember_win_size': false
    }
    for (const [key, value] of Object.entries(prefs))
      dbh.db.insert(preferenceTable).values({ scope: 'default', key, value }).run()
    new SeedRunner(dbh.db).runAll(ACTION_ITEM_SEEDERS)
    expect(readActionItems()).toEqual([...existing, ASK_AGENT_DISABLED])
    expect(
      Object.fromEntries(
        dbh.db
          .select()
          .from(preferenceTable)
          .all()
          .map((row) => [row.key, row.value])
      )
    ).toMatchObject(prefs)
  })

  it('appends Ask Agent disabled once and keeps existing items in order', () => {
    const existing: SelectionActionItem[] = [
      { id: 'search', name: 'selection.action.builtin.search', enabled: true, isBuiltIn: true, icon: 'search' },
      { id: 'translate', name: 'selection.action.builtin.translate', enabled: false, isBuiltIn: true }
    ]
    writeActionItems(existing)

    new SeedRunner(dbh.db).runAll(ACTION_ITEM_SEEDERS)
    new SeedRunner(dbh.db).runAll(ACTION_ITEM_SEEDERS)

    expect(readActionItems()).toEqual([...existing, ASK_AGENT_DISABLED])
  })

  it('gives legacy custom actions the runner their assistant id implied', () => {
    writeActionItems([
      { id: 'user-1', name: 'Vocabulary', enabled: true, isBuiltIn: false, prompt: 'Add {{text}}', assistantId: 'a-1' },
      { id: 'user-2', name: 'Polish', enabled: true, isBuiltIn: false, assistantId: '' },
      { id: 'user-3', name: 'Research', enabled: false, isBuiltIn: false }
    ])

    new SeedRunner(dbh.db).runAll(ACTION_ITEM_SEEDERS)

    expect(readActionItems()?.map(({ id, runner }) => ({ id, runner }))).toEqual([
      { id: 'user-1', runner: 'assistant' },
      { id: 'user-2', runner: 'default' },
      { id: 'user-3', runner: 'default' },
      { id: 'ask-agent', runner: undefined }
    ])
  })

  it('drops a null entry instead of failing startup', () => {
    writeActionItems([null, { id: 'user-1', name: 'Polish', enabled: true, isBuiltIn: false, assistantId: 'a-1' }])

    new SeedRunner(dbh.db).runAll(ACTION_ITEM_SEEDERS)

    expect(readActionItems()?.map(({ id, runner }) => ({ id, runner }))).toEqual([
      { id: 'user-1', runner: 'assistant' },
      { id: 'ask-agent', runner: undefined }
    ])
  })

  it('leaves an already upgraded action list unchanged', () => {
    const upgraded: SelectionActionItem[] = [
      {
        id: 'ask-agent',
        name: 'selection.action.builtin.ask_agent',
        enabled: true,
        isBuiltIn: true,
        agentId: 'agent-1'
      },
      { id: 'user-1', name: 'Research', enabled: true, isBuiltIn: false, runner: 'agent', assistantId: 'a-1' }
    ]
    writeActionItems(upgraded)

    new SeedRunner(dbh.db).runAll(ACTION_ITEM_SEEDERS)

    expect(readActionItems()).toEqual(upgraded)
  })
})
