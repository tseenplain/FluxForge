import type { Data, Step } from './model.ts'
import { defaults, validSettings, strategies, type Settings } from './groups.ts'

export type GroupItem = { name: string; option: string; group: Settings }
export function validItem(item: GroupItem) {
  return (
    item &&
    typeof item.name === 'string' &&
    strategies.some((o) => o === item.option) &&
    validSettings(item.group)
  )
}
export function itemData({ name, option, group }: GroupItem): GroupItem {
  const { scope, keywords, protocol, interval, origin, picks, inputIds } = group
  return {
    name,
    option,
    group: {
      scope,
      keywords,
      protocol,
      interval,
      ...(typeof origin === 'string' ? { origin } : {}),
      ...(inputIds ? { inputIds: [...inputIds] } : {}),
      ...(picks ? { picks: [...picks] } : {}),
    },
  }
}
// The first row retains the original node fields so single-group drafts still work.
export function groupItems(data: Data): GroupItem[] {
  if (data.kind !== 'group' || data.emptyGroupList) return []
  return [{ name: data.name, option: data.option, group: data.group! }, ...(data.moreGroups ?? [])]
}
export function groupPatch([first, ...rest]: GroupItem[]) {
  if (!first) {
    // Empty lists remain useful connection/move targets; do not retain a hidden removed row.
    return {
      name: '代理组',
      option: strategies[0],
      group: { ...defaults },
      moreGroups: undefined,
      emptyGroupList: true,
    }
  }
  return { ...first, moreGroups: rest.length ? rest : undefined }
}
export const rowId = (nodeId: string, i: number) => (i === 0 ? nodeId : JSON.stringify([nodeId, i]))
export type GroupFocus = { id: string; index: number }

// 预览按订阅顺序展示，编辑时以计算结果的行标识回到所属列表。
export function findGroupRow(nodes: Step[], target: string): GroupFocus | undefined {
  for (const { id, data } of nodes) {
    if (data.kind !== 'group') continue
    const index = groupItems(data).findIndex((_, i) => rowId(id, i) === target)
    if (index !== -1) return { id, index }
  }
}
export function stepName(data: Data) {
  return data.kind === 'group' ? (data.listName ?? '代理组列表') : data.name
}

// Keep the two ports level with ordinary steps as the list grows to five rows.
export const listOffset = (count: number) => Math.min(178, count * 35) / 2
