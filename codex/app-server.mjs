import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
// 在独立的 Codex app-server 进程里以逐行 JSON 发送请求。
export function connect() {
  const bin = process.env.CODEX_BIN || 'codex'
  const child = spawn(bin, ['app-server'], { env: process.env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
  // 用请求 ID 匹配响应，处理跨缓冲切分的 UTF-8 字符和 JSON 行。
  const decoder = new StringDecoder('utf8'), pending = new Map()
  let buffer = '', next = 0
  const fail = error => { for (const p of pending.values()) { clearTimeout(p.timer); p.reject(error) }; pending.clear() }
  child.stdin.on('error', fail)
  child.on('error', fail); child.on('exit', () => fail(new Error('app-server exited')))
  child.stdout.on('data', chunk => {
    buffer += decoder.write(chunk)
    let at
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at); buffer = buffer.slice(at + 1)
      let message; try { message = JSON.parse(line) } catch { continue }
      const p = pending.get(message.id); if (!p) continue
      pending.delete(message.id); clearTimeout(p.timer)
      message.error ? p.reject(new Error(JSON.stringify(message.error))) : p.resolve(message.result)
    }
  })
  return {
    rpc(method, params) {
      return new Promise((resolve, reject) => {
        const id = ++next
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout: ${method}`)) }, 8000)
        pending.set(id, { resolve, reject, timer })
        child.stdin.write(JSON.stringify({ id, method, params }) + '\n')
      })
    },
    // 关闭本次创建的子进程，给标准输入正常结束留出时间。
    close() { child.stdin.end(); setTimeout(() => child.kill(), 300).unref() }
  }
}
