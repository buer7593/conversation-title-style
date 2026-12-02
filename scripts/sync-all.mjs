import { mkdir, mkdtemp, lstat, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const installRoot = process.env.CODEX_HOME || join(homedir(), '.codex');

// 显式列出允许同步的文件。枚举目录会把宿主生成的个人状态带进同步范围。
const targets = [
  {
    client: 'Antigravity',
    root: process.env.CONVERSATION_TITLE_ANTIGRAVITY_DIR ||
      join(homedir(), '.gemini', 'config', 'plugins', 'conversation-title-style'),
    files: [
      ...['plugin.json', 'hooks.json', 'scripts/title.mjs', 'skills/format-existing-titles/SKILL.md',
        'skills/format-all-titles/SKILL.md'].map(file => [join('antigravity', file), file]),
      ['shared/title-rules.mjs', 'shared/title-rules.mjs'],
    ],
  },
  {
    client: 'Codex',
    root: process.env.CONVERSATION_TITLE_CODEX_DIR || join(installRoot, 'conversation-title-style'),
    files: [
      ['shared/title-rules.mjs', 'title-rules.mjs'],
      ['shared/title-rules.test.mjs', 'title-rules.test.mjs'],
    ],
  },
  {
    client: 'DSH',
    root: process.env.CONVERSATION_TITLE_DSH_SKILLS_DIR ||
      join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'data', 'skills'),
    files: [
      ['dsh/skills/conversation-title-style/SKILL.md', 'conversation-title-style/SKILL.md'],
    ],
  },
];

async function readTarget(file) {
  // 仅覆盖普通文件。缺失用于判断新增，与访问权限或类型错误区分。
  const entry = await lstat(file).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!entry) return null;
  if (!entry.isFile()) throw Object.assign(new Error('目标应为普通文件'), { code: 'NOT_REGULAR_FILE' });
  return { bytes: await readFile(file), mode: entry.mode };
}

async function replaceTarget(file, bytes, before) {
  const parent = dirname(file);
  await mkdir(parent, { recursive: true });
  // 同目录临时文件完成写入后再替换，避免目标规则被读取到一半。
  const staged = join(parent, '.conversation-title-style-' + randomUUID() + '.tmp');
  let owned = false;
  try {
    const handle = await open(staged, 'wx', before?.mode);
    owned = true;
    try { await handle.writeFile(bytes); }
    finally { await handle.close(); }
    // 备份后可能有其他进程改过目标，应用差异前再比较一次。
    const current = await readTarget(file);
    if (before ? !current?.bytes.equals(before.bytes) : current !== null) {
      throw Object.assign(new Error('同步期间目标发生变化'), { code: 'TARGET_CHANGED' });
    }
    await rename(staged, file);
    owned = false;
    const after = await readTarget(file);
    if (!after?.bytes.equals(bytes)) {
      throw Object.assign(new Error('写入内容与源文件不同'), { code: 'VERIFY_FAILED' });
    }
  } finally {
    if (owned) await unlink(staged);
  }
}

async function run(dryRun) {
  const results = [];
  const summary = { '相同': 0, '待新增': 0, '待覆盖': 0, '已新增': 0, '已更新': 0, '失败': 0 };
  let backupRoot;
  for (const { client, root, files } of targets) {
    for (const [source, relative] of files) {
      const destination = resolve(root, relative);
      const result = { client, source, destination };
      try {
        const bytes = await readFile(resolve(repo, source));
        const before = await readTarget(destination);
        if (before?.bytes.equals(bytes)) {
          result.status = '相同';
        } else if (dryRun) {
          result.status = before ? '待覆盖' : '待新增';
        } else {
          // 覆盖前保存原字节。备份在仓库忽略目录，未覆盖的文件无需复制。
          if (before) {
            if (!backupRoot) {
              const tempRoot = join(repo, '.tmp');
              await mkdir(tempRoot, { recursive: true });
              backupRoot = await mkdtemp(join(tempRoot, 'sync-backup-'));
            }
            const backup = join(backupRoot, client, relative);
            await mkdir(dirname(backup), { recursive: true });
            await writeFile(backup, before.bytes, { flag: 'wx' });
            result.backup = backup;
          }
          await replaceTarget(destination, bytes, before);
          result.status = before ? '已更新' : '已新增';
        }
      } catch (error) {
        // 单个目标失败时仍检查其他白名单文件。返回系统错误码并设置非零退出状态。
        result.status = '失败';
        result.error = error.code || error.name;
      }
      summary[result.status]++;
      results.push(result);
    }
  }
  console.log(JSON.stringify({ mode: dryRun ? '预览' : '同步', summary, results }, null, 2));
  if (summary['失败']) process.exitCode = 1;
}

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--dry-run')) {
  console.error('用法：node scripts/sync-all.mjs [--dry-run]');
  process.exitCode = 2;
} else {
  await run(args.length === 1);
}
