// 词法扫描：逐规则自动机在同一词首求最长接受位置，再按优先次序竞争。
//
// 规则（严格按题面语义）：
//   1. 固定从作者声明的初态开始。
//   2. 每个词法单元：在当前模式下，所有规则分别从当前码点位置起求
//      「能消费的最长前缀」——即记录最后接受位置，遇到失败或该规则自动机
//      已无活跃状态时停下；某候选继续读取后失败，只回到最后接受点，绝不
//      把下一个词的字符连同吞掉。
//   3. 只在「至少消费 1 个码点」的候选里竞争；更长者胜，等长时按模式内
//      先后（规则数组顺序）胜。这与“规则顺序也是等长优先顺序”一致。
//   4. 跳过规则同样参与竞争与模式转换；它只影响是否计入可见 token。
//   5. 模式只在整条词法单元确认后改变。
//   6. 没有规则能消费当前字符 -> 停在原位置报错（停在原位置，不自动丢字）。
//   7. 文件结束时若不在初态 -> 报“未闭模式”，位置为 EOF。
//
// 指标：逐规则方式对“公共前缀”会重复读取（每条规则各读一遍），
// 故累计读取码点次数 totalReads 会高于源码码点数；这是选择的成本，
// 作为对比也给出“统一表”理论所需的码点数 (= 源码码点数) 供参照。

import type {
  CompiledLexer,
  CompiledMode,
  CompiledRule,
  LexCandidate,
  LexRuntimeError,
  LexScanResult,
  Lexeme,
} from './types';
import { isSurrogate, toCodePoints } from '../engine/utf';
import type { CodePoint } from '../engine/utf';

/** 一次从起点出发求某条规则的最长接受位置。返回 -1 表示没有接受。 */
function longestAccept(rule: CompiledRule, points: CodePoint[], start: number): { end: number; reads: number } {
  const nfa = rule.nfa;
  // 活跃状态集合 + 是否有某条消费边在本步成功。
  let active = epsilonClosure(nfa.states, nfa.start);
  const accept = nfa.accept;

  if (active.has(accept)) {
    // 可空规则已在编译期拒绝；这里仅为健壮性，理论上不会命中。
    return { end: start, reads: 0 };
  }

  let lastAccept = -1;
  let reads = 0;
  let pos = start;
  while (pos < points.length) {
    const point = points[pos];
    const next = new Set<number>();
    for (const s of active) {
      for (const edge of nfa.states[s].transitions) {
        if (edge.guard === null) continue;
        if (point.lone || isSurrogate(point.cp) || !edge.guard.test(point.cp)) continue;
        next.add(edge.to);
      }
    }
    // 无论是否有可移动的边，本步都要读一次当前码点（判定各字符边）。
    reads += 1;
    if (next.size === 0) break;
    pos += 1;
    active = epsilonClosure(nfa.states, next);
    if (active.has(accept)) lastAccept = pos;
  }
  return { end: lastAccept, reads };
}

/** ε 闭包（复用 nfaSim 的语义，但不发事件，纯计算）。 */
function epsilonClosure(states: import('../engine/types').NfaState[], seeds: number | Set<number>): Set<number> {
  const closure = new Set<number>();
  const stack: number[] = [];
  const push = (s: number) => {
    if (s < 0 || closure.has(s)) return;
    closure.add(s);
    stack.push(s);
  };
  if (typeof seeds === 'number') push(seeds);
  else for (const s of seeds) push(s);
  while (stack.length > 0) {
    const s = stack.pop()!;
    for (const edge of states[s].transitions) {
      if (edge.guard !== null) continue;
      push(edge.to);
    }
  }
  return closure;
}

export interface ScanOptions {
  /** 扫描次数上限（防止异常规则集卡死）；默认不设限。 */
  maxSteps?: number;
}

export function scan(compiled: CompiledLexer, input: string): LexScanResult {
  const points = toCodePoints(input);
  const tokens: Lexeme[] = [];
  let totalReads = 0;
  let mode = compiled.initialMode;
  let pos = 0;

  const mkError = (kind: LexRuntimeError['kind'], atCp: number, message: string, candidates?: LexCandidate[]): LexRuntimeError => {
    const utf16 = atCp >= points.length ? input.length : points[atCp].utf16Start;
    return { kind, posCp: atCp, posUtf16: utf16, mode, message, candidates };
  };

  while (pos < points.length) {
    const modeObj: CompiledMode | undefined = compiled.modes.get(mode);
    if (!modeObj) {
      // 结构上不会发生（目标模式已校验），防御性报错。
      return finalize(tokens, totalReads, points.length, compiled.initialMode, mode, compiled.compileId, mkError('no-rule', pos, `模式「${mode}」没有编译产物`));
    }

    // 所有规则在同一起点竞争最长接受位置。
    const candidates: LexCandidate[] = modeObj.rules.map((rule) => {
      const r = longestAccept(rule, points, pos);
      totalReads += r.reads;
      return {
        mode,
        ruleName: rule.rule.name,
        ruleIndex: rule.index,
        matched: r.end >= 0,
        endCp: r.end >= 0 ? r.end : pos,
        length: r.end >= 0 ? r.end - pos : 0,
        reads: r.reads,
      };
    });

    // 只保留实际消费 ≥1 码点的候选；按（更长优先，等长按模式内先后）选赢家。
    let winner: LexCandidate | null = null;
    for (const c of candidates) {
      if (!c.matched || c.length <= 0) continue;
      if (winner === null || betterCandidate(c, winner)) winner = c;
    }

    if (winner === null) {
      // 没有规则能消费当前字符：停在原位置报错，不自动丢字。
      return finalize(tokens, totalReads, points.length, compiled.initialMode, mode, compiled.compileId, mkError('no-rule', pos, `在模式「${mode}」中没有规则能消费当前位置的字符`, candidates));
    }

    const ruleObj = modeObj.rules.find((r) => r.rule.name === winner!.ruleName)!;
    const rule = ruleObj.rule;
    const startCp = pos;
    const endCp = winner.endCp;
    const startUtf16 = points[startCp].utf16Start;
    const endUtf16 = endCp >= points.length ? input.length : points[endCp].utf16Start;

    const modeBefore = mode;
    // 模式只在整条词法单元确认后改变。
    const modeAfter = rule.nextMode;
    const lexeme: Lexeme = {
      index: tokens.length,
      ruleName: rule.name,
      ruleIndex: winner.ruleIndex,
      modeBefore,
      modeAfter,
      skip: rule.skip,
      startCp,
      endCp,
      startUtf16,
      endUtf16,
      text: input.slice(startUtf16, endUtf16),
      reads: winner.reads,
      candidates,
    };
    tokens.push(lexeme);
    mode = modeAfter;
    pos = endCp;
  }

  if (mode !== compiled.initialMode) {
    return finalize(tokens, totalReads, points.length, compiled.initialMode, mode, compiled.compileId, mkError('unclosed-mode', points.length, `文件结束时仍停留在模式「${mode}」，未回到初态「${compiled.initialMode}」`));
  }
  return finalize(tokens, totalReads, points.length, compiled.initialMode, mode, compiled.compileId);
}

function betterCandidate(a: LexCandidate, b: LexCandidate): boolean {
  if (a.length !== b.length) return a.length > b.length; // 更长优先
  return a.ruleIndex < b.ruleIndex; // 等长按模式内先后
}

function finalize(
  tokens: Lexeme[],
  totalReads: number,
  codepoints: number,
  initialMode: string,
  finalMode: string,
  compileId: string,
  error?: LexRuntimeError,
): LexScanResult {
  return { tokens, totalReads, codepoints, initialMode, finalMode, compileId, error };
}
