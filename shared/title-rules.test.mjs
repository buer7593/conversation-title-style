import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classify, cleanRequest, proposedTitle, collectRequests } from './title-rules.mjs'

// 表驱动用例覆盖八类意图，以及主题相同、任务动作不同的场景。
const cases = [
  ['生成标准圆形贴图', 'design'], ['生成四方连续墙面剥落贴图', 'design'], ['创建鹈鹕骑车SVG动画','design'],
  ['细化UV贴图原画风格','design'], ['优化画面风格','design'], ['设计登录界面','design'],
  ['诊断雕刻问题','fix'], ['排查中文乱码问题','fix'], ['修复Max优化三角面插件','fix'],
  ['开发贴图映射插件','feature'], ['安装 rea 技能','feature'], ['生成脚本代码','feature'],
  ['生成周报','docs'], ['生成agents.md','docs'], ['制作大学生审美PPT','docs'],
  ['对比两个生图模型','research'], ['分析Shader性能','research'], ['研究生图网站','research'],
  ['优化Shader编译性能','optimize'], ['部署新版网站','release'],
  ['解释生图模型中的taiji','explore'], ['识别这个AI生图网站','explore'],
  ['查看Codex版本','explore'], ['查询有多少未部署任务','explore'],
]
for (const [name,type] of cases) test(name,()=>assert.equal(classify({name}).type,type))
// 单独验证实际请求、旧前缀纠正、脱敏与长度边界。
test('重新判断已有标题的错误前缀',()=>assert.equal(proposedTitle('🔍 探索｜生成标准圆形贴图').title,'🎨 设计｜生成标准圆形贴图'))
test('实际请求补足含糊主题的意图',()=>assert.equal(classify({name:'我的小项目',requests:['帮我开发一个自动重命名插件']}).type,'feature'))
test('附件与宿主注入不参与分类',()=>{
  assert.equal(cleanRequest('# AGENTS.md instructions\n修复部署性能'), '')
  assert.equal(cleanRequest('<turn_aborted>The user interrupted the previous turn on purpose.</turn_aborted>'), '')
  assert.equal(cleanRequest('Here is a list of plugins that are available but not installed. repair design'), '')
  assert.equal(cleanRequest('# Files mentioned by the user:\n## 修复部署.md\n## My request for Codex:\n生成一张贴图'), '生成一张贴图')
})
test('敏感片段先脱敏再进入分类',()=>assert.ok(!cleanRequest('密码：test-secret password="another-secret"').includes('secret')))
test('保留主题并按 Unicode 码点截断',()=>{const r=proposedTitle('🔍 探索｜'+'画'.repeat(100));assert.equal([...r.title.split('｜')[1]].length,64)})
test('压缩日志与普通日志提取相同的用户请求',async()=>{
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
  const { zstdCompressSync } = await import('node:zlib')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  // 使用合成日志，临时文件与仓库和安装目录中的审计数据隔离。
  const dir = await mkdtemp(join(tmpdir(), 'conversation-title-style-test-'))
  try {
    const line=JSON.stringify({type:'event_msg',payload:{type:'user_message',message:'帮我生成一张圆形贴图'}})+'\n'
    await writeFile(join(dir,'plain.jsonl'),line,'utf8');await writeFile(join(dir,'packed.jsonl.zst'),zstdCompressSync(Buffer.from(line)))
    assert.deepEqual((await collectRequests(join(dir,'plain.jsonl'))).requests,(await collectRequests(join(dir,'packed.jsonl'))).requests)
  } finally { await rm(dir,{recursive:true}) }
})
