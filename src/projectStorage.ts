// 大体积输入与画布分开存放。每个工程一次事务，保存完成后才报告成功。
let db: IDBDatabase | undefined
const storeName = 'inputs'

export async function openInputs<T>(): Promise<T[][]> {
  db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('fluxforge.projects', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  db.onversionchange = () => db?.close()
  return new Promise((resolve, reject) => {
    const request = db!.transaction(storeName).objectStore(storeName).getAll()
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export function writeInputs(workspace: string, entries: unknown[]) {
  return new Promise<void>((resolve, reject) => {
    if (!db) return reject(new Error('无法访问工程数据库'))
    const transaction = db.transaction(storeName, 'readwrite')
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error)
    const store = transaction.objectStore(storeName)
    if (entries.length) store.put(entries, workspace)
    else store.delete(workspace)
  })
}
