import { readFile, writeFile, mkdir, rename, unlink, appendFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { connect } from './app-server.mjs'
import { collectRequests, proposedTitle, hash, VERSION } from '../shared/title-rules.mjs'
// 默认把会话运行状态放到用户自己的 Codex 数据目录，也支持显式指定。
const root = resolve(process.env.CODEX_TITLE_STATE_DIR || join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'conversation-title-style', '状态'))

// Stop 钩子从标准输入接收事件，按会话加锁避免同时写入。
async function run() {
  let raw = ''; process.stdin.setEncoding('utf8'); for await (const chunk of process.stdin) raw += chunk
  const event = JSON.parse(raw || '{}')
  const id = event.session_id || event.thread_id || event.threadId
  if (!/^[a-f0-9-]{30,40}$/iu.test(id || '')) return
  await mkdir(root, { recursive: true })
  const statePath = join(root, id + '.json'), lock = join(root, id + '.lock')
  try { await writeFile(lock, String(process.pid), { flag: 'wx', encoding: 'utf8' }) } catch (error) { if (error.code === 'EEXIST') return; throw error }
  let rpc
  try {
    let state; try { state = JSON.parse(await readFile(statePath, 'utf8')) } catch (e) { if (e.code !== 'ENOENT') throw e }
    rpc = connect()
    await rpc.rpc('initialize', { clientInfo: { name: 'codex-unified-titles', version: VERSION } })
    const thread = await loadThread(rpc, id)
    const sourceText = typeof thread.source === 'string' ? thread.source : JSON.stringify(thread.source || '')
    if (/subagent|guardian/iu.test(`${thread.threadSource || ''} ${sourceText}`)) return
    const current = thread.name || ''
    if (!current) return // 等待宿主生成主题。
    if (state && current !== state.lastTitle) return // 保留工具首次改名后的人工命名。
    const { requests } = await collectRequests(event.transcript_path || thread.path, thread.preview)
    const result = proposedTitle(current, requests, id)
    if (!result) return
    const digest = hash(JSON.stringify({ current, requests, version: VERSION }))
    if (state?.digest === digest) return
    if (result.title !== current) {
      // 写入前检查读取期间是否发生了改名。
      const check = await rpc.rpc('thread/read', { threadId: id })
      if (check.thread.name !== current) return
      await rpc.rpc('thread/name/set', { threadId: id, name: result.title })
      const after = await rpc.rpc('thread/read', { threadId: id })
      if (after.thread.name !== result.title) throw new Error('title readback mismatch')
    }
    // 回读确认后，原子更新本机状态。
    const temp = `${statePath}.${process.pid}.tmp`
    await writeFile(temp, JSON.stringify({ lastTitle: result.title, version: VERSION, digest, updatedAt: new Date().toISOString() }), 'utf8')
    await rename(temp, statePath)
  } finally { rpc?.close(); await unlink(lock) }
}

async function loadThread(rpc, id) {
  try {
    const result = await rpc.rpc('thread/read', { threadId: id })
    return result?.thread ?? result
  } catch (error) {
    // 新 app-server 进程可能尚未加载会话，此时改用列表查询。
    if (!/thread not loaded/iu.test(error.message || '')) throw error
    let lastError = error
    // Stop 可能早于索引更新，按有限次数重查列表。
    for (const waitMs of [0, 250, 750, 1500, 2500]) {
      if (waitMs) await new Promise(resolve => setTimeout(resolve, waitMs))
      try {
        for (const archived of [false, true]) {
          let cursor
          const seen = new Set()
          do {
            const page = await rpc.rpc('thread/list', { archived, limit: 100, sourceKinds: [], ...(cursor ? { cursor } : {}) })
            const found = (page?.data || []).find(row => row.id === id)
            if (found) return found
            cursor = page?.nextCursor
            if (cursor && seen.has(cursor)) throw new Error('repeated thread/list cursor')
            if (cursor) seen.add(cursor)
          } while (cursor)
        }
      } catch (retryError) { lastError = retryError }
    }
    throw lastError
  }
}
try { await run() } catch {
  // 错误日志只记录固定标记，避免保留宿主错误正文或请求数据。
  await appendFile(join(root, 'hook-errors.jsonl'), JSON.stringify({ at: new Date().toISOString(), error: 'title_hook_failed' }) + '\n', 'utf8').catch(() => {})
}
process.stdout.write('{"continue":true}\n')
