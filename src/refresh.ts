import { Invalid, parseSource, type Profile, type RowEdit } from './codec.ts'
import { sortNames } from './groups.ts'
import { restoreRows, type RowChanges, type Source } from './simulate.ts'

export const editFields = ['name', 'server', 'port', 'dialer'] as const

// 每轮只接受双方唯一的匹配，避免订阅重排后按位置套用另一台服务器的修改。
function matchProfiles(before: Profile[], after: Profile[]) {
  const matches = new Map<number, number>()
  const taken = new Set<number>()
  function pass(key: (p: Profile) => unknown[] | undefined) {
    function index(rows: Profile[], used: Map<number, number> | Set<number>) {
      const ids = new Map<string, number>()
      rows.forEach((p, i) => {
        if (used.has(i)) return
        const parts = key(p)
        if (!parts) return
        const k = JSON.stringify(parts)
        ids.set(k, ids.has(k) ? -1 : i)
      })
      return ids
    }
    const candidates = index(after, taken)
    for (const [k, i] of index(before, matches)) {
      const j = candidates.get(k)
      if (i < 0 || j === undefined || j < 0) continue
      matches.set(i, j)
      taken.add(j)
    }
  }
  const base = (p: Profile) => [p.type, p.server.toLowerCase(), p.port]
  const connection = (p: Profile) => [
    ...base(p),
    p.username,
    p.credential,
    p.tuic?.uuid,
    p.path,
    p.sni,
    p.host,
  ]
  pass((p) => [p])
  pass((p) => [...connection(p), p.name])
  pass((p) => (p.type === 'direct' ? undefined : connection(p)))
  pass((p) => [...base(p), p.name])
  pass((p) => (p.type === 'direct' ? undefined : base(p)))
  pass((p) => [p.type, p.name])
  pass((p) => (p.credential ? [p.type, p.server.toLowerCase(), p.username, p.credential] : undefined))
  return { matches, taken }
}

type Snapshot = Partial<RowChanges> & { text: string; edits: [number, RowEdit][] }

export function refreshRows(old: Source, saved: Snapshot, fresh: Source, text: string) {
  const before = parseSource(saved.text)
  const after = parseSource(text)
  const { matches, taken } = matchProfiles(before, after)
  const positions = new Map((saved.kept ?? before.map((_, i) => i)).map((i, pos) => [i, pos]))
  const edits = new Map(saved.edits)
  const changes: RowChanges & { sortNames: string[] } = {
    kept: [],
    edits: [],
    added: saved.added,
    sortNames: [],
  }
  const renames = new Map<string, string>()
  const linked: [number, RowEdit][] = []
  const rawTargets = new Map<string, string>()
  const names = new Set<string>()
  let retained = 0
  function keep(i: number, previous?: number) {
    const pos = changes.kept.length
    changes.kept.push(i)
    const incoming = fresh.rows![i]
    if (previous === undefined) {
      changes.sortNames.push(incoming.name)
      if (incoming.dialer)
        linked.push([
          pos,
          {
            name: incoming.name,
            server: incoming.server,
            port: incoming.port,
            dialer: incoming.dialer,
            fields: [],
          },
        ])
      return
    }
    const index = positions.get(previous)!
    const row = old.rows![index]
    changes.sortNames.push(sortNames.get(row) ?? row.name)
    const edit = edits.get(index)
    const fields =
      edit?.fields ?? editFields.filter((field) => (row[field] ?? '') !== (before[previous][field] ?? ''))
    const patch: RowEdit = {
      name: fields.includes('name') ? row.name : incoming.name,
      server: fields.includes('server') ? row.server : incoming.server,
      port: fields.includes('port') ? row.port : incoming.port,
      dialer: fields.includes('dialer') ? (row.dialer ?? '') : (incoming.dialer ?? ''),
      fields: [...fields],
    }
    if (names.has(row.name)) renames.delete(row.name)
    else renames.set(row.name, patch.name)
    names.add(row.name)
    if (fields.length) retained++
    rawTargets.set(incoming.name, patch.name)
    linked.push([pos, patch])
  }
  for (let i = 0; i < before.length; i++) {
    const j = matches.get(i)
    if (
      j === undefined &&
      after.some(
        (p, k) =>
          !taken.has(k) &&
          p.type === before[i].type &&
          (p.name === before[i].name || (p.server === before[i].server && p.port === before[i].port)),
      )
    )
      throw new Invalid('存在无法唯一匹配的同名或同地址节点')
  }
  // kept 的迭代顺序对应上一次已接受的结果，不能使用上游文件的原始行号排序。
  for (const i of positions.keys()) {
    const j = matches.get(i)
    if (j !== undefined) keep(j, i)
  }
  const existing = changes.kept.length
  after.forEach((_, j) => {
    if (!taken.has(j)) keep(j)
  })
  // 手动追加的节点不参与订阅匹配，始终置于订阅数据之后。
  const added = saved.added ? parseSource(saved.added) : []
  added.forEach((_, i) => {
    const row = old.rows![positions.size + i]
    changes.sortNames.push(sortNames.get(row) ?? row.name)
    linked.push([
      changes.kept.length + i,
      {
        name: row.name,
        server: row.server,
        port: row.port,
        dialer: row.dialer ?? '',
        fields: [...editFields],
      },
    ])
  })
  if (changes.kept.length + added.length > 1000) throw new Invalid('合并后超过 1000 条上限')
  for (const [index, patch] of linked) {
    const target = patch.dialer
    if (target && target !== 'DIRECT') {
      const mapping = patch.fields?.includes('dialer') ? renames : rawTargets
      patch.dialer = mapping.get(target) ?? target
    }
    if (patch.fields?.length || patch.dialer !== target) changes.edits.push([index, patch])
  }
  return {
    renames,
    // 订阅刷新只更新节点，不用远端新内容覆盖用户选择保留的原始 DNS。
    source: restoreRows({ ...fresh, importedDns:old.importedDns }, changes),
    changes,
    summary:
      '匹配 ' +
      existing +
      '，保留修改 ' +
      retained +
      '，新增 ' +
      (after.length - taken.size) +
      '，移除 ' +
      (positions.size - existing),
  }
}
