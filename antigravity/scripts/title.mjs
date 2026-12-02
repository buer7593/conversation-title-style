import { appendFile, mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
// 待处理标记属于当前用户的插件数据，与插件代码分开存放。
const stateDirectory = path.join(process.env.PLUGIN_DATA || path.join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'conversation-title-style'), 'pending');
const noChange = {};

function scriptPath() {
  return path.resolve(import.meta.dirname, 'title.mjs').replaceAll('\\', '/');
}

// 认证由 Antigravity 注入。只连接本机回环地址，所有请求限时且拒绝重定向。
function host() {
  const address = process.env.ANTIGRAVITY_LS_ADDRESS;
  const token = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!address || !token || !/^(?:localhost|127\.0\.0\.1|\[::1\]):\d{1,5}$/i.test(address)) return null;
  return async (method, body) => {
    const response = await fetch(`http://${address}/product.v1.ConversationService/${method}`, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'x-antigravity-csrf-token': token },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) throw Error('conversation_api_' + response.status);
    const result = await response.json();
    return result.conversation ?? result;
  };
}

async function loadRules() {
  // 显式覆盖优先。覆盖文件加载失败时由入口处理该错误。
  const override = process.env.CONVERSATION_TITLE_RULES_FILE;
  if (override) return import(pathToFileURL(path.resolve(override)).href);
  // 部署版随插件带规则，开发版复用仓库规则，最后检查用户目录。
  const candidates = [
    path.resolve(import.meta.dirname, '../shared/title-rules.mjs'),
    path.resolve(import.meta.dirname, '../../shared/title-rules.mjs'),
    path.join(process.env.CODEX_HOME || path.join(homedir(), '.codex'), 'conversation-title-style', 'title-rules.mjs'),
  ];
  for (const file of candidates) {
    const info = await stat(file).catch(error => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    });
    if (info?.isFile()) return import(pathToFileURL(file).href);
  }
  throw Error('title_rules_not_found');
}

// 先沿用已有中文主题，再从脱敏后的中文请求首句提取主题。
async function formatTitle(existingTitle, summary, firstRequest, lastRequest) {
  const { cleanRequest, proposedTitle, themeOf } = await loadRules();
  const requests = [firstRequest, lastRequest, summary, existingTitle].map(cleanRequest).filter(Boolean);
  const existingTheme = themeOf(cleanRequest(existingTitle));
  const chineseRequest = requests.find(request => /\p{Script=Han}/u.test(request));
  const theme = /\p{Script=Han}/u.test(existingTheme) ? existingTheme
    : chineseRequest?.replace(/^(?:请|帮我|给我|能不能)+/u, '').split(/[。！？，,\r\n]/u)[0].trim() || existingTheme || requests[0];
  return proposedTitle(theme, requests)?.title;
}

// SessionStart 只登记一次。没有接口时，指引模型通过宿主工具执行 current。
async function start(marker, input) {
  const { cleanRequest } = await loadRules();
  await mkdir(stateDirectory, { recursive: true });
  try {
    await writeFile(marker, JSON.stringify({ started: Date.now(), request: cleanRequest(input.lastUserInput), reminded: false }), { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return noChange;
  }
  if (host()) return noChange;
  return {
    injectSteps: [{
      systemMessage: {
        systemMessage:
          '花式会话标题插件已为当前新对话登记。完成首次用户任务、准备给最终回复前，如果工具允许，请一次性运行 node "' +
          scriptPath() + '" current，让插件通过当前会话的本机接口设置标题。命令使用宿主环境，不要读取凭据。无需更改任务正文，也无需因标题命令失败而重试或阻止回复。',
      },
    }],
  };
}

// 仅处理已登记的新主会话。普通标题可作为主题，已有分类前缀或归档会话跳过。
async function update(conversationId, marker, input, mode) {
  let pending;
  try { pending = JSON.parse(await readFile(marker, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return 'not_pending';
    throw error;
  }
  const call = host();
  if (!call) return 'host_environment_unavailable';
  const { PREFIX } = await loadRules();
  const request = { conversationId };
  const conversation = await call('GetConversation', request);
  if (conversation.id !== conversationId) return 'unexpected_conversation';
  const created = Date.parse(conversation.metadata?.createTime);
  if (!Number.isFinite(created) || Math.abs(created - pending.started) > 300000 ||
      (conversation.metadata?.parentConversationId && conversation.metadata.parentConversationId !== conversationId) ||
      conversation.annotations?.archived) {
    await unlink(marker).catch(error => { if (error.code !== 'ENOENT') throw error; });
    return 'existing_or_manually_named';
  }
  if (PREFIX.test((conversation.annotations?.title ?? '').trim())) {
    await unlink(marker).catch(error => { if (error.code !== 'ENOENT') throw error; });
    return 'already_formatted';
  }
  const title = await formatTitle(conversation.annotations?.title, conversation.state?.summary, pending.request, input.lastUserInput);
  if (!title || (mode === 'current' && !pending.request && !conversation.state?.summary && !conversation.annotations?.title?.trim())) {
    return 'waiting_for_topic';
  }
  // 写入前重查状态，写入后回读，对确认成功的会话清除待处理标记。
  const checked = await call('GetConversation', request);
  if (checked.id !== conversationId || checked.annotations?.archived || PREFIX.test((checked.annotations?.title ?? '').trim())) {
    return 'title_changed';
  }
  await call('UpdateConversation', { ...request, annotations: { title } });
  const verified = await call('GetConversation', request);
  if (verified.id !== conversationId || verified.annotations?.title !== title) return 'write_not_verified';
  await unlink(marker).catch(error => { if (error.code !== 'ENOENT') throw error; });
  return 'title_verified';
}

// Stop 仅响应完全空闲时的正常结束。无接口时最多提醒一次。
async function handleStop(id, marker, input) {
  if ((input.terminationReason !== 'NO_TOOL_CALL' && input.terminationReason !== 'model_stop') || input.fullyIdle !== true) {
    return noChange;
  }
  if (host()) {
    const status = await update(id, marker, input, 'stop');
    if (status === 'title_verified' || status === 'write_not_verified') {
      process.stderr.write('conversation-title-style: ' + status + '\n');
    }
    return noChange;
  }
  let pending;
  try { pending = JSON.parse(await readFile(marker, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return noChange;
    throw error;
  }
  if (!Number.isFinite(pending.started) || Date.now() - pending.started >= 600000 ||
      pending.reminded || input.continuationActive === true) {
    return noChange;
  }
  await writeFile(marker, JSON.stringify({ ...pending, reminded: true }));
  return {
    decision: 'continue',
    reason: '花式会话标题尚未写入。请一次性运行 node "' + scriptPath() + '" current 设置当前对话的花式标题，然后简短结束回复（无需重复正文，失败也不要重试）。',
  };
}

// 钩子从标准输入读取事件，current 读取宿主会话 ID，批处理走独立入口。
async function main(mode) {
  if (mode === 'existing' || mode === 'existing-all') return formatExisting(mode === 'existing-all');
  let input = {};
  if (mode !== 'current') {
    let raw = '';
    for await (const chunk of process.stdin.setEncoding('utf8')) {
      raw += chunk;
      if (raw.length > 1048576) return noChange;
    }
    input = JSON.parse(raw);
  }
  const ambientId = process.env.ANTIGRAVITY_CONVERSATION_ID;
  const id = mode === 'current' ? ambientId : input.conversationId;
  if (!uuid.test(id || '') || (ambientId && ambientId !== id)) return noChange;
  const marker = path.join(stateDirectory, id.toLowerCase() + '.json');
  if (mode === 'start' || mode === 'suggest') return start(marker, input);
  if (mode === 'stop') return handleStop(id, marker, input);
  if (mode !== 'current') return noChange;
  return { status: await update(id, marker, input, mode) };
}

// 批处理只接受空闲、未归档、未加前缀的主会话，且须有已有标题或自动摘要。
function existingSkipReason(conversation, expectedId, includeNamed, PREFIX) {
  if (conversation?.id !== expectedId) return 'unexpected_id';
  if (conversation.metadata?.parentConversationId && conversation.metadata.parentConversationId !== expectedId) {
    return 'child_conversation';
  }
  if (conversation.annotations?.archived) return 'archived';
  const title = conversation.annotations?.title;
  if (title != null && typeof title !== 'string') return 'unknown_title';
  if (title?.trim() && PREFIX.test(title.trim())) return 'already_formatted';
  const runState = conversation.state?.runState;
  if (!runState || runState === 'RUN_STATE_UNSPECIFIED') return 'run_state_unavailable';
  if (runState !== 'RUN_STATE_IDLE') return 'not_idle';
  if (!title?.trim() && (typeof conversation.state.summary !== 'string' || !conversation.state.summary.trim())) {
    return 'no_auto_summary';
  }
  return null;
}

// 两个批处理入口共用扫描和回读逻辑，includeNamed 随结果返回。
async function formatExisting(includeNamed) {
  const call = host();
  if (!call) return { status: 'host_environment_unavailable' };
  const { PREFIX } = await loadRules();
  const ids = new Set();
  const targets = new Map();
  const skipped = [];
  const cursors = new Set();
  let cursor;
  do {
    const page = await call('ListConversations', {
      pageSize: 100,
      includeArchived: false,
      parentConversationId: '',
      ...(cursor ? { pageToken: cursor } : {}),
    });
    if (!Array.isArray(page.conversations) || (page.nextPageToken && typeof page.nextPageToken !== 'string')) {
      throw Error('unexpected_conversation_list');
    }
    for (const row of page.conversations) {
      if (uuid.test(row?.id || '')) ids.add(row.id);
      else skipped.push({ reason: 'invalid_list_id' });
    }
    cursor = page.nextPageToken;
    if (cursor && cursors.has(cursor)) throw Error('repeated_conversation_cursor');
    if (cursor) cursors.add(cursor);
  } while (cursor);

  for (const conversationId of ids) {
    let details;
    try {
      details = await call('GetConversation', { conversationId });
    } catch {
      skipped.push({ conversationId, reason: 'details_unavailable' });
      continue;
    }
    const reason = existingSkipReason(details, conversationId, includeNamed, PREFIX);
    if (reason) {
      skipped.push({ conversationId, reason });
      continue;
    }
    const previousTitle = details.annotations?.title ?? '';
    const original = previousTitle.trim() ? previousTitle : details.state.summary;
    const title = await formatTitle(previousTitle, details.state?.summary, '', '');
    if (title && title !== previousTitle) targets.set(conversationId, { conversationId, original, previousTitle, title });
    else skipped.push({ conversationId, reason: 'empty_theme' });
  }

  const result = {
    status: 'complete', includeNamed,
    inspected: ids.size + skipped.filter(row => row.reason === 'invalid_list_id').length,
    candidates: targets.size, updated: 0, changed: 0, failed: 0,
    skipped: skipped.map(({ conversationId, reason }) => ({ id: conversationId?.slice(-8), reason })),
  };
  // 用本机迁移日志保存原名和计划，逐条更新前再确认标题未被修改。
  const journalDir = path.join(path.dirname(stateDirectory), 'title-migrations');
  await mkdir(journalDir, { recursive: true });
  const journal = path.join(journalDir, randomUUID() + '.jsonl');
  await writeFile(journal, JSON.stringify({ plannedAt: new Date().toISOString(), entries: [...targets.values()], skipped }) + '\n', { flag: 'wx' });
  for (const entry of targets.values()) {
    const { conversationId, original, previousTitle, title } = entry;
    let outcome;
    try {
      const before = await call('GetConversation', { conversationId });
      if (existingSkipReason(before, conversationId, includeNamed, PREFIX) ||
          (before.annotations?.title ?? '') !== previousTitle ||
          (!previousTitle.trim() && before.state?.summary !== original)) {
        outcome = 'changed';
      } else {
        await call('UpdateConversation', { conversationId, annotations: { title } });
        const after = await call('GetConversation', { conversationId });
        outcome = after.id === conversationId && after.annotations?.title === title ? 'updated' : 'failed';
      }
    } catch {
      outcome = 'failed';
    }
    result[outcome]++;
    await appendFile(journal, JSON.stringify({ conversationId, outcome }) + '\n');
  }
  if (result.failed || skipped.some(row => row.reason === 'details_unavailable')) result.status = 'partial';
  await appendFile(journal, JSON.stringify({ summary: result }) + '\n');
  return result;
}

// 标准输出保留 JSON，错误使用固定标记以免输出宿主响应或凭据。
try {
  process.stdout.write(JSON.stringify(await main(process.argv[2])) + '\n');
} catch (error) {
  const status = /^conversation_api_\d{3}$/.test(error.message) ? error.message : 'local_error';
  process.stderr.write('conversation-title-style: ' + status + '\n');
  process.stdout.write(['existing', 'existing-all'].includes(process.argv[2]) ? '{"status":"failed"}\n' : '{}\n');
}
