// 词法规则集的编译：校验 + 逐规则 NFA 构造 + 增量复用。
//
// 校验（发布前拒绝，全部定位到具体规则）：
//   - 至少一条规则；起始模式必须被某条规则声明为所属模式。
//   - 规则名非空、模式内唯一；所属模式、命中后模式不得为空。
//   - 基础表达式必须能通过受限正则解析（bad-pattern）。
//   - 「可接受空串」的规则拒绝：用 ε 闭包是否覆盖接受态判定，与输入无关（empty-match）。
//   - 命中后模式必须存在（unknown-mode）。
//
// 增量编译：以表达式源码为键缓存已构建的 NFA；只改名称/目标模式/跳过标记时
// 不重建自动机，改表达式则只重编该规则——这正是「逐规则方式」的取舍优点。

import { buildNfa } from '../engine/nfa';
import { parse } from '../engine/parser';
import type { Nfa } from '../engine/types';
import type {
  CompileDelta,
  CompiledLexer,
  CompiledMode,
  CompiledNfa,
  CompiledRule,
  LexCompileError,
  LexCompileResult,
  LexerSpec,
  LexRule,
  LexScanResult,
} from './types';

/** 判断自动机是否接受空串：从起点沿 ε 边求闭包，只要到达接受态即接受 ε。 */
export function acceptsEmptyString(nfa: Nfa): boolean {
  const seen = new Set<number>([nfa.start]);
  const stack = [nfa.start];
  while (stack.length > 0) {
    const s = stack.pop()!;
    if (s === nfa.accept) return true;
    for (const edge of nfa.states[s].transitions) {
      if (edge.guard !== null) continue;
      if (!seen.has(edge.to)) {
        seen.add(edge.to);
        stack.push(edge.to);
      }
    }
  }
  return false;
}

/** 统计自动机规模：状态数、转移数（含 ε 边）。 */
export function nfaSize(nfa: Nfa): { states: number; transitions: number } {
  let transitions = 0;
  for (const s of nfa.states) transitions += s.transitions.length;
  return { states: nfa.states.length, transitions };
}

export function compileLexer(spec: LexerSpec, previous?: CompiledLexer | null): LexCompileResult {
  const errors: LexCompileError[] = [];
  const delta: CompileDelta = { rebuiltRules: [], reusedRules: [], newStates: 0, newTransitions: 0 };
  const rules = spec.rules ?? [];

  if (rules.length === 0) {
    errors.push({ message: '至少需要一条词法规则', code: 'no-rules' });
    return { ok: false, errors };
  }

  // —— 结构校验：字段类型、名称唯一、模式声明 —— //
  // 只有“某条规则所属的模式”才算被作者声明；初态必须在其列，否则无人可达。
  const declaredModes = new Set<string>();
  const namesByMode = new Map<string, Set<string>>();

  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    const shapeOk =
      typeof r.name === 'string' &&
      r.name.trim() !== '' &&
      typeof r.mode === 'string' &&
      r.mode.trim() !== '' &&
      typeof r.pattern === 'string' &&
      typeof r.nextMode === 'string' &&
      r.nextMode.trim() !== '';
    if (!shapeOk) {
      const which =
        typeof r.name !== 'string' || r.name.trim() === ''
          ? '名称'
          : typeof r.mode !== 'string' || r.mode.trim() === ''
            ? '所属模式'
            : typeof r.pattern !== 'string'
              ? '基础表达式'
              : '命中后模式';
      errors.push({ message: `第 ${i + 1} 条规则缺少有效的「${which}」`, code: 'invalid-field', ruleIndex: i });
      continue;
    }
    declaredModes.add(r.mode);
    const names = namesByMode.get(r.mode) ?? new Set<string>();
    if (names.has(r.name)) {
      errors.push({
        message: `模式「${r.mode}」内规则名「${r.name}」重复：等长优先顺序需要唯一名称`,
        code: 'duplicate-name',
        ruleIndex: i,
      });
    }
    names.add(r.name);
    namesByMode.set(r.mode, names);
  }

  if (!declaredModes.has(spec.initialMode)) {
    errors.push({
      message: `起始模式「${spec.initialMode}」没有被任何规则声明`,
      code: 'no-initial-mode',
    });
  }

  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    if (typeof r.nextMode === 'string' && r.nextMode.length > 0 && !declaredModes.has(r.nextMode)) {
      errors.push({
        message: `规则「${r.name}」的命中后模式「${r.nextMode}」未知`,
        code: 'unknown-mode',
        ruleIndex: i,
      });
    }
  }

  // —— 自动机构建（每个表达式只建一次），并检测可空 —— //
  const cache = new Map<string, CompiledNfa>(previous ? previous.nfaCache : []);
  const newPatterns = new Set<string>(); // 本次真正新建的表达式
  const built = new Map<string, Nfa>(); // 本次编译中所有出现过的表达式 -> 自动机
  const ruleAutomaton = new Map<number, Nfa>(); // 全局下标 -> 自动机（含共享）

  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    if (typeof r.name !== 'string' || typeof r.pattern !== 'string' || typeof r.mode !== 'string') continue;
    if (typeof r.nextMode !== 'string' || r.nextMode.trim() === '') continue;

    const existing = built.get(r.pattern);
    if (existing) {
      ruleAutomaton.set(i, existing);
      continue;
    }

    const cachedEntry = cache.get(r.pattern);
    if (cachedEntry) {
      built.set(r.pattern, cachedEntry.nfa);
      ruleAutomaton.set(i, cachedEntry.nfa);
      delta.reusedRules.push(r.name);
      continue;
    }

    const parsed = parse(r.pattern);
    if (!parsed.ok || !parsed.ast) {
      errors.push({
        message: `规则「${r.name}」基础表达式解析失败：${parsed.error?.message ?? '未知错误'}`,
        code: 'bad-pattern',
        ruleIndex: i,
        pos: parsed.error?.pos,
      });
      continue;
    }
    const nfa = buildNfa(parsed.ast);
    if (acceptsEmptyString(nfa)) {
      errors.push({
        message: `规则「${r.name}」的基础表达式可接受空串：词法单元必须至少消费 1 个码点`,
        code: 'empty-match',
        ruleIndex: i,
      });
      continue;
    }
    const size = nfaSize(nfa);
    cache.set(r.pattern, { pattern: r.pattern, nfa, states: size.states, transitions: size.transitions });
    built.set(r.pattern, nfa);
    newPatterns.add(r.pattern);
    ruleAutomaton.set(i, nfa);
    delta.rebuiltRules.push(r.name);
    delta.newStates += size.states;
    delta.newTransitions += size.transitions;
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  // —— 按模式分组；模式内顺序 = 全局数组顺序 —— //
  const modes = new Map<string, CompiledMode>();
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    const mode = modes.get(r.mode) ?? { name: r.mode, rules: [] };
    const nfa = ruleAutomaton.get(i);
    if (!nfa) continue; // 理论上 errors 已排除
    const size = nfaSize(nfa);
    const reused = !newPatterns.has(r.pattern);
    const cr: CompiledRule = {
      index: mode.rules.length,
      rule: { ...r },
      nfa,
      states: size.states,
      transitions: size.transitions,
      reused,
    };
    mode.rules.push(cr);
    modes.set(r.mode, mode);
  }

  let totalStates = 0;
  let totalTransitions = 0;
  let totalRules = 0;
  for (const mode of modes.values()) {
    for (const cr of mode.rules) {
      totalStates += cr.states;
      totalTransitions += cr.transitions;
      totalRules += 1;
    }
  }

  const compiled: CompiledLexer = {
    spec: { initialMode: spec.initialMode, rules: rules.map((r) => ({ ...r })) },
    initialMode: spec.initialMode,
    modes,
    nfaCache: cache,
    totals: { states: totalStates, transitions: totalTransitions, rules: totalRules, modes: modes.size },
    delta,
    compiledAt: Date.now(),
    compileId: newCompileId(),
  };
  return { ok: true, compiled, errors: [] };
}

let compileSeq = 0;
function newCompileId(): string {
  compileSeq += 1;
  return `lex-${Date.now().toString(36)}-${compileSeq}`;
}

/** 规则集 + 实际词流的导出快照：重开后按相同优先次序复算。 */
export interface ExportedLexSet {
  format: 'regex-lab-lexset';
  version: 1;
  exportedAt: string;
  initialMode: string;
  rules: LexRule[];
  tokens: {
    index: number;
    ruleName: string;
    ruleIndex: number;
    modeBefore: string;
    modeAfter: string;
    skip: boolean;
    text: string;
    startCp: number;
    endCp: number;
  }[];
}

export function buildLexSetExport(compiled: CompiledLexer, scan: LexScanResult): ExportedLexSet {
  return {
    format: 'regex-lab-lexset',
    version: 1,
    exportedAt: new Date().toISOString(),
    initialMode: compiled.initialMode,
    rules: compiled.spec.rules,
    tokens: scan.tokens.map((t) => ({
      index: t.index,
      ruleName: t.ruleName,
      ruleIndex: t.ruleIndex,
      modeBefore: t.modeBefore,
      modeAfter: t.modeAfter,
      skip: t.skip,
      text: t.text,
      startCp: t.startCp,
      endCp: t.endCp,
    })),
  };
}
