import { open } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync } from 'node:fs'
import { createZstdDecompress } from 'node:zlib'
import { createInterface } from 'node:readline'

// 规则版本用于标记分类结果和调用端缓存。
export const VERSION = '2026-10-26.1'
export const LABELS = { feature: '✨ 功能', design: '🎨 设计', fix: '🐛 修复', optimize: '⚡ 优化', release: '🚀 发布', explore: '🔍 探索', docs: '📝 文档', research: '🔬 研究' }
// 识别半角分隔符与历史“生图”前缀，新标题使用八类标签。
export const PREFIX = /^(?:✨ 功能|🎨 设计|🐛 修复|⚡ 优化|🚀 发布|🔍 探索|📝 文档|🔬 研究|🔬 生图)\s*[｜|]\s*/u
// 摘要用于比对，主题提取移除已有花式前缀。
export const hash = value => createHash('sha256').update(value).digest('hex')
export const themeOf = value => String(value || '').replace(PREFIX, '').trim()
// 本机可选的人工复核按会话和主题匹配，新安装缺少文件时使用空表。
let reviewed = {}
try { reviewed = JSON.parse(readFileSync(new URL('./reviewed-classifications.json', import.meta.url), 'utf8')).entries || {} } catch (e) { if (e.code !== 'ENOENT') throw e }

// 从用户消息提取实际任务，清除附件前缀、宿主注入、代码块和敏感片段。
export function cleanRequest(value) {
  let text = String(value || '').trim()
  if (/^# AGENTS\.md instructions|^<environment_context>|^<external_codex_apps_open_page>|^Here is a list of plugins|^The user interrupted|^This block is automatically supplied|^<tools>|^<recommended_plugins>/u.test(text)) return ''
  const marker = /## My request(?: for Codex)?:\s*/u.exec(text)
  if (marker) text = text.slice(marker.index + marker[0].length)
  if (/^<send_user_message_question_reply>/u.test(text)) {
    try { text = JSON.parse(text.replace(/<\/?send_user_message_question_reply>/gu, '').trim()).map(x => x.answer || '').join('；') } catch { return '' }
  }
  text = text.replace(/<(?:INSTRUCTIONS|user_instructions|environment_context|skills_instructions|external_codex_apps_open_page|image)\b[^>]*>[\s\S]*?<\/(?:INSTRUCTIONS|user_instructions|environment_context|skills_instructions|external_codex_apps_open_page|image)>/giu, '')
    .replace(/```[\s\S]*?```/gu, '')
    .replace(/https?:\/\/\S+|[A-Z]:[\\/]\S+/giu, '')
    .replace(/(?:sk-[A-Za-z0-9_-]{12,}|Bearer\s+\S+|(?:api[_-]?key|password|token|secret|用户名|密码|密钥|秘钥)["']?\s*[:：=]\s*["']?\S+)/giu, '[已脱敏]')
    .replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ').trim()
  if (/^Here is a list of plugins|^The user interrupted|^This block is automatically supplied|^You are (?:Codex|an AI)|^The user has specified|^This conversation is being/u.test(text)) return ''
  if (/^(?:继续(?:呢)?|好的?|可以|执行|开始|确认|是的?|嗯|收到|同意|ok|yes|1|2|3|\/)[。！.!\s]*$/iu.test(text)) return ''
  return text.slice(0, 1600)
}

// 两种 Codex 用户消息记录共用这一入口，工具和助手消息不参与分类。
function userText(record) {
  const p = record?.payload
  if (record.type === 'event_msg' && p?.type === 'user_message') return p.message || ''
  if (record.type === 'response_item' && p?.type === 'message' && p.role === 'user') {
    return (p.content || []).filter(c => ['input_text', 'text'].includes(c.type)).map(c => c.text || '').join('\n')
  }
  return ''
}

// 提取开头和近期的脱敏请求，无有效请求时使用预览，available 标记日志可读性。
export async function collectRequests(path, preview = '') {
  const requests = []
  let available = false
  if (path) {
    let file
    try {
      file = await open(path, 'r')
      const size = (await file.stat()).size
      // 大文件仅读取首尾限定范围，截断产生的非完整 JSON 行会被跳过。
      const ranges = size <= 1280 * 1024 ? [[0, size]] : [[0, 256 * 1024], [size - 1024 * 1024, 1024 * 1024]]
      for (const [position, length] of ranges) {
        const buffer = Buffer.alloc(length)
        const { bytesRead } = await file.read(buffer, 0, length, position)
        for (const line of buffer.subarray(0, bytesRead).toString('utf8').split('\n')) {
          try { const text = cleanRequest(userText(JSON.parse(line))); if (text && requests.at(-1) !== text) requests.push(text) } catch {}
        }
      }
      available = true
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      // 以流式方式读取 .zst 旧日志，保留少量请求，原日志保持原样。
      const source = createReadStream(path + '.zst')
      const decoder = createZstdDecompress()
      source.on('error', error => decoder.destroy(error))
      const lines = createInterface({ input: source.pipe(decoder), crlfDelay: Infinity })
      try {
        for await (const line of lines) {
          try {
            const text = cleanRequest(userText(JSON.parse(line)))
            if (text && requests.at(-1) !== text) {
              requests.push(text)
              if (requests.length > 8) requests.splice(2, 1)
            }
          } catch {}
        }
        available = true
      } catch (compressedError) { if (compressedError.code !== 'ENOENT') throw compressedError }
      finally { lines.close(); source.destroy(); decoder.destroy() }
    }
    finally { await file?.close() }
  }
  const fallback = cleanRequest(preview)
  if (!requests.length && fallback) requests.push(fallback)
  return { requests: [...new Set([...requests.slice(0, 2), ...requests.slice(-4)])], available }
}

// 按请求的动作匹配类别。“分析风格”“生成贴图”“开发贴图插件”分别属于研究、设计和功能。
function intent(text) {
  const t = cleanRequest(text)
  if (!t) return null
  if (/^(?:解释|识别|查询|查看|统计|选择|有没有|看一下这是|查找|查明|了解|估算|计算)/u.test(t) && !/(?:修复|报错|故障|诊断|异常|失效|问题|失败)/u.test(t)) return ['explore', '咨询或只读查询意图']
  if (/(?:修复|报错|故障|崩溃|闪退|乱码|失效|无法|不能|失败|有问题|不生效|未生效|没生效|没有应用|没反应|丢失|全部没了|被卡住|异常|诊断|排错|debug|\b(?:fix|bug|error|repair)\b)/iu.test(t)) return ['fix', '故障或修复意图']
  if (/(?:排查|定位).{0,24}(?:问题|原因|错误|卡顿|慢|失败|断开|阻塞|网关)|(?:为什么|为啥|怎么).{0,24}(?:不对|错误|卡|慢|不了|不起来|没显示)/u.test(t)) return ['fix', '排查具体故障']
  if (/优化.{0,8}(?:画面|风格|造型|构图)/u.test(t)) return ['design', '视觉效果优化']
  if (/(?:优化|性能|提速|帧率|FPS|卡顿|benchmark|optimi[sz]\w*)/iu.test(t) && !/(?:比较|对比|分析|研究).{0,12}(?:性能|优化)/u.test(t)) return ['optimize', '优化或性能意图']
  if (/(?:部署|上线|发布版本|发布到|发版|\b(?:release|deploy|publish)\b)/iu.test(t)) return ['release', '部署或发布意图']
  if (/(?:周报|日报|月报|交接|README|更新日志|说明书|使用说明|说明文档|操作手册|个人使用画像|总结|演示文稿|PPT|汇报演示视频|(?:生成|更新|修改).{0,8}(?:agents|agnets)\.md|写.{0,5}文档|整理.{0,8}(?:报告|文档|记录)|生成.{0,8}(?:报告|文档)|写.{0,4}(?:剧本|小说|章节)|续写)/iu.test(t)) return ['docs', '文档或文字交付']
  if (/(?:开发|实现|新增|安装|配置|搭建|接入|集成|升级|编写|注册|更新插件|更新技能|做.{0,5}(?:插件|工具)|制作.{0,8}(?:插件|工具)|创建.{0,8}(?:插件|工具)|生成.{0,8}(?:脚本|代码)|\b(?:implement|install|configure|feature)\b)/iu.test(t)) return ['feature', '开发、安装或配置意图']
  if (/(?:分析|研究|调研|调查|对比|比较|评估|评价|审查|审计|审核|核验|验证|审稿|检查|拆解|排查|梳理|\b(?:research|investigat\w*|review|analy[sz]\w*)\b)/iu.test(t)) return ['research', '研究、比较或审查意图']
  const visual = /(?:图片|图像|贴图|纹理|原画|风格|画风|立绘|海报|封面|图标|界面|UI|UX|网页|页面|动画|SVG|三视图|全景|生图|视觉|配色|构图|模型|建模|椰树|场景|摄像机|反射球|金属质感)/iu.test(t)
  if (/(?:设计|美化|重绘|绘制|画一|画个|\bdesign\b)/iu.test(t) || (visual && /(?:生成|制作|创建|修改|细化|调整|构思|改成|保持|还原|参考图|帮我做|给我做|提示词)/u.test(t))) return ['design', '视觉创作或设计意图']
  if (/(?:制作|创建|生成|清理|整理|改名|重命名|同步|迁移|下载|卸载|删除|启用|关闭|修改|更新|\b(?:create|add)\b)/iu.test(t)) return ['feature', '实际操作或产物创建']
  return null
}

// 优先使用适用于当前主题的人工复核，再根据主题和实际请求判断。
export function classify({ name = '', requests = [], threadId } = {}) {
  const theme = themeOf(name)
  const review = reviewed[threadId]
  if (review?.theme === theme) return { type: review.type, label: LABELS[review.type], reason: review.reason, version: VERSION, reviewed: true }
  const titleIntent = intent(theme)
  const evidence = requests.map(cleanRequest).filter(Boolean)
  // 用当前主题稳定长会话分类，用实际请求补足含糊主题。询问安装命令属于探索。
  const informative = evidence.filter(t => t.length >= 5)
  const latest = informative.at(-1) || ''
  const question = /(?:是什么|什么意思|吗[？?]?$|怎么获取|在哪里看|如何查看|哪个.{0,8}(?:好|合适)|推荐|^(?:解释|识别|查询|查看|统计|选择|有没有|看一下这是))/u
  let chosen = titleIntent
  let basis = '当前主题'
  if (!chosen) {
    // 工具实现主题可涵盖末尾几轮的测试失败或周报讨论，分类仍随主要任务。
    if (/(?:插件|工具|Shader|笔刷|命名器|系统|平台|底座|接口|导出器|检测器|生成流程|Skill)/iu.test(theme)) chosen = ['feature', '工具或系统实现主题']
    const candidates = informative
    const found = candidates.map(text => ({ text, result: intent(text) })).find(x => x.result && !question.test(x.text))
    if (found && !chosen) { chosen = found.result; basis = '用户请求' }
  }
  // 标题、插件等主题出现视觉词时，最近明确的故障请求可将分类纠正为修复。
  if (titleIntent?.[0] === 'design' && intent(latest)?.[0] === 'fix' && /(?:Codex|标题|脚本|插件|工具|报错|故障)/iu.test(theme)) {
    chosen = intent(latest); basis = '用户故障请求'
  }
  if (question.test(theme) && !/(?:修复|报错|故障|诊断|排查|对比|研究|分析)/u.test(theme)) { chosen = null; basis = '咨询或查询' }
  const type = chosen?.[0] || 'explore'
  return { type, label: LABELS[type], reason: `${basis}：${chosen?.[1] || '未发现明确操作意图'}`, version: VERSION }
}

// 保留主题，按 Unicode 码点限制到 64 字，并组装标签和全角分隔符。
export function proposedTitle(name, requests = [], threadId) {
  const theme = [...themeOf(name).replace(/\s+/gu, ' ')].slice(0, 64).join('')
  if (!theme) return null
  const result = classify({ name, requests, threadId })
  return { ...result, title: `${result.label}｜${theme}` }
}
