import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isValidAntigravityContextId, readAppendOnlyJsonlDelta, readImmutableJsonlFile } from './content.ts';

export interface Delegation {
  type: string;
  role: string;
  prompt: string;
  childId?: string;
  admittedAt: number;
  lastActivity?: number;
  logSize?: number;
  pendingImage?: string;
  result?: ChildResult;
}
export interface ChildResult {
  status: 'completed' | 'failed' | 'unknown';
  text: string;
  image?: string;
}

export function delegationInput(name: string, input?: Record<string, unknown>): Delegation | undefined {
  if (name !== 'Run invoke_subagent' && name !== 'invoke_subagent') return;
  if (typeof input?.TypeName !== 'string' || !input.TypeName || typeof input.Prompt !== 'string') return;
  return { type: input.TypeName, role: typeof input.Role === 'string' ? input.Role : input.TypeName,
    prompt: input.Prompt, admittedAt: Date.now() };
}

function logPath(brain: string, id: string) {
  return path.join(brain, id, '.system_generated', 'logs', 'transcript_full.jsonl');
}

// Never follow a log URI supplied by a tool, or a link to a different session.
function localFile(root: string, file: string) {
  const relative = path.relative(root, file);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return;
  const st = fs.lstatSync(file);
  if (st.isFile() && st.nlink === 1 && fs.realpathSync(file) === path.join(fs.realpathSync(root), relative)) return st;
}

function imagePath(content: string): string | undefined {
  const saved = /^Generated image is saved at (.{1,8192}?\.(?:png|jpe?g|webp))\.?\s*$/im.exec(content)?.[1];
  if (!saved) return;
  const file = saved.startsWith('file:') ? fileURLToPath(saved) : saved;
  if (!path.isAbsolute(file) || /[\0\r\n]/.test(file) || file.split(/[\\/]/).some(p => ['.user_uploaded', '.system_generated', '..'].includes(p))) return;
  return file;
}

/** The ACP receipt is for dispatch, not for the child. Match the native step,
 * descriptor and exact arguments, scoped to bytes appended after admission. */
export class AntigravityChildren {
  readonly calls = new Map<string, Delegation>();
  private readonly brain: string;
  private readonly parent: string;
  private readonly cwd: string;
  private readonly offset: number;
  constructor(root: string, parent: string, cwd: string) {
    this.brain = path.join(root, 'home', '.gemini', 'antigravity-cli', 'brain');
    this.parent = parent;
    this.cwd = cwd;
    if (!isValidAntigravityContextId(parent)) throw new Error('agent_context_invalid');
    try { this.offset = localFile(this.brain, logPath(this.brain, parent))?.size ?? -1; }
    catch (error: any) { this.offset = error?.code === 'ENOENT' ? 0 : -1; }
  }

  private link(call: Delegation): string | undefined {
    const file = logPath(this.brain, this.parent);
    if (this.offset < 0 || !localFile(this.brain, file)) return;
    const rows = readAppendOnlyJsonlDelta(file, this.offset)?.rows ?? [];
    const candidates: string[] = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row?.type !== 'PLANNER_RESPONSE' || row.source !== 'MODEL' || !Array.isArray(row.tool_calls) || row.tool_calls.length > 128) continue;
      for (const [index, tool] of row.tool_calls.entries()) {
        if (tool?.name !== 'invoke_subagent' || tool.args?.TypeName !== call.type || tool.args?.Prompt !== call.prompt ||
          (tool.args.Role !== undefined && tool.args.Role !== call.role)) continue;
        const receipt = rows[i + 1 + index];
        if (receipt?.type !== 'GENERIC' || receipt.source !== 'MODEL' || receipt.status !== 'DONE' || !Number.isSafeInteger(row.step_index) || receipt.step_index !== row.step_index + index + 1) continue;
        const id = /(?:^|\n)Created the following subagent:\s*\{\s*"conversationId"\s*:\s*"([a-z\d_-]+)"/i.exec(receipt.content)?.[1];
        if (!id || !isValidAntigravityContextId(id) || id === this.parent || [...this.calls.values()].some(other => other.childId === id)) continue;
        const link = path.join(this.brain, this.parent, '.system_generated', 'subagents', `${id}.json`);
        const st = localFile(this.brain, link);
        if (!st || st.size > 65536) continue;
        const fd = fs.openSync(link, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
        let meta;
        try {
          const opened = fs.fstatSync(fd);
          if (st.dev !== opened.dev || st.ino !== opened.ino || st.size !== opened.size) continue;
          meta = JSON.parse(fs.readFileSync(fd, 'utf8'));
        } finally { fs.closeSync(fd); }
        // agy records the end of the whole parallel batch, not the individual receipt.
        if (meta.conversationId === id && meta.spawnStepIndex === row.step_index + row.tool_calls.length &&
          meta.subagentDescriptor?.typeName === call.type && (meta.subagentDescriptor.role ?? call.type) === call.role) candidates.push(id);
      }
    }
    return candidates.length === 1 ? candidates[0] : undefined;
  }

  poll(call: Delegation, now = Date.now()): ChildResult | undefined {
    try {
      call.childId ??= this.link(call);
      if (call.childId) {
        const file = logPath(this.brain, call.childId);
        const stat = localFile(this.brain, file);
        if (stat) {
          if (stat.mtimeMs !== call.lastActivity || stat.size !== call.logSize) {
            call.pendingImage = undefined;
            const rows = readImmutableJsonlFile(file);
            if (!rows?.length) throw new Error('incomplete_child_log');
            const result = this.result(call, rows);
            if (result) return result;
            call.lastActivity = stat.mtimeMs;
            call.logSize = stat.size;
          }
          // The file can become visible after the final log write. Only recheck
          // the declared path; do not rescan the transcript or search for images.
          const image = call.pendingImage;
          if (image) {
            const root = image.startsWith(this.brain + path.sep) ? path.join(this.brain, call.childId) : this.cwd;
            const output = localFile(root, image);
            if (output && output.size > 0 && output.mtimeMs >= call.admittedAt - 1000) {
              return {status:'completed',text:`已生成图片：${image}`,image};
            }
          }
        }
      }
    } catch { /* The two native files may become visible on different ticks. */ }
    if (now - (call.lastActivity ?? call.admittedAt) > (call.childId ? 15 * 60_000 : 15_000)) {
      return { status:'unknown', text:'Antigravity 子任务缺少可核实的结果，未自动重发。' };
    }
  }

  private result(call: Delegation, rows: any[]): ChildResult | undefined {
    const last = rows.at(-1);
    if (call.type === 'image-generator') {
      const index = rows.findLastIndex(row => row?.type === 'PLANNER_RESPONSE' && row.source === 'MODEL' &&
        row.tool_calls?.some((t:any) => t.name === 'generate_image'));
      if (index < 0) return;
      const plan = rows[index];
      const tools = plan.tool_calls;
      if (!Number.isSafeInteger(plan.step_index) || tools.filter((t:any) => t.name === 'generate_image').length !== 1) return;
      const offset = 1 + tools.findIndex((t:any) => t.name === 'generate_image');
      const receipt = rows[index + offset];
      if (receipt?.source !== 'MODEL' || receipt.type !== 'GENERIC' || receipt.step_index !== plan.step_index + offset) return;
      if (receipt.status === 'ERROR') {
        const capacity = typeof receipt.error === 'string' && receipt.error.includes('MODEL_CAPACITY_EXHAUSTED');
        return {status:'failed',text: capacity ? '制图失败：模型服务当前容量不足（MODEL_CAPACITY_EXHAUSTED）。' : '制图失败：原生生成工具返回错误。'};
      }
      if (receipt.status !== 'DONE' || typeof receipt.content !== 'string') return;
      call.pendingImage = imagePath(receipt.content);
      return;
    }
    if (last?.source === 'MODEL' && last.type === 'PLANNER_RESPONSE' && !last.tool_calls?.length) {
      if (last.status === 'ERROR') return {status:'failed',text:'原生子任务执行失败。'};
      if (last.status === 'DONE' && typeof last.content === 'string' && last.content.trim()) {
        return {status:'completed',text:last.content.slice(0,4000)};
      }
    }
  }
}
