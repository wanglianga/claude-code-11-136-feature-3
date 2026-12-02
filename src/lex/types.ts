// 词法规则编排：类型定义。
//
// 设计取舍（见 README「实现取舍」一节）：本实现为「逐规则自动机竞争」——
// 每条规则用现有的 Thompson NFA 构造单独编译，在同一个起点分别求
// “最长接受位置”，再按（更长优先，等长按模式内先后）竞争出赢家。
// 好处是：局部改一条规则只重编该规则；代价是同一词首的多条规则会
// 反复读取公共前缀（由扫描指标显式给出）。

import type { Nfa } from '../engine/types';

/** 一条词法规则。作者可编辑；数组顺序即「模式内等长优先顺序」。 */
export interface LexRule {
  /** 规则名（同一模式内唯一，用于展示与导出）。 */
  name: string;
  /** 基础表达式（沿用本实验台的受限正则语法，不使用捕获）。 */
  pattern: string;
  /** 所属模式：该规则只在此模式内参与竞争。 */
  mode: string;
  /** 是否跳过：跳过的词法单元不计入可见 token，仍必须执行模式转换。 */
  skip: boolean;
  /** 命中后模式：整条词法单元确认后才会切换。 */
  nextMode: string;
}

/** 作者声明的整套词法规则集。 */
export interface LexerSpec {
  /** 起始模式（初态），固定从此处开始。 */
  initialMode: string;
  rules: LexRule[];
}

/** 编译期错误（发布前拒绝）。 */
export interface LexCompileError {
  message: string;
  code:
    | 'no-rules'
    | 'no-initial-mode'
    | 'invalid-field'
    | 'bad-pattern'
    | 'empty-match'
    | 'unknown-mode'
    | 'duplicate-name';
  /** 出问题的规则在全局数组中的下标（若有）。 */
  ruleIndex?: number;
  /** bad-pattern 时，错误在表达式源码中的 UTF-16 位置。 */
  pos?: number;
}

/** 单条规则复制出的自动机及其规模统计。 */
export interface CompiledNfa {
  pattern: string;
  nfa: Nfa;
  states: number;
  transitions: number;
}

/** 编译后的单条规则（含稳定身份与模式内优先序号）。 */
export interface CompiledRule {
  /** 模式内优先序号，0 起；越小越优先（等长时先到先得）。 */
  index: number;
  rule: LexRule;
  /** 该规则使用的自动机。 */
  nfa: Nfa;
  /** 自动机规模（本次构建或复用）。 */
  states: number;
  transitions: number;
  /** 本条自动机是否复用了上一次编译的产物（仅改了元数据/未改表达式）。 */
  reused: boolean;
}

export interface CompiledMode {
  name: string;
  rules: CompiledRule[];
}

/** 本次编译新增/复用的统计，用于让编排者看到“工作落在哪”。 */
export interface CompileDelta {
  rebuiltRules: string[];
  reusedRules: string[];
  /** 本次真正新建的状态数（仅新建的规则自动机贡献）。 */
  newStates: number;
  /** 本次真正新建的转移数。 */
  newTransitions: number;
}

/** 编译成功产物。 */
export interface CompiledLexer {
  spec: LexerSpec;
  initialMode: string;
  modes: Map<string, CompiledMode>;
  /** 以表达式源码为键的自动机缓存，供下次增量编译复用。 */
  nfaCache: Map<string, CompiledNfa>;
  totals: {
    states: number;
    transitions: number;
    rules: number;
    modes: number;
  };
  delta: CompileDelta;
  compiledAt: number;
  /** 每次编译的唯一标识（时间戳可能在同一毫秒内重复，用它做稳定绑定）。 */
  compileId: string;
}

export interface LexCompileResult {
  ok: boolean;
  compiled?: CompiledLexer;
  errors: LexCompileError[];
}

/** 一次竞争中的单条候选结果。 */
export interface LexCandidate {
  mode: string;
  ruleName: string;
  /** 模式内优先序号。 */
  ruleIndex: number;
  /** 是否至少消费 1 个码点。 */
  matched: boolean;
  /** 最长接受位置（独占码点下标）——即“最后接受位置”。 */
  endCp: number;
  /** 消费的码点数（endCp - 起点，失败为 0）。 */
  length: number;
  /** 该规则本次竞争读取的码点次数。 */
  reads: number;
}

/** 一个已确认的词法单元（含被跳过的）。 */
export interface Lexeme {
  index: number;
  ruleName: string;
  ruleIndex: number;
  modeBefore: string;
  modeAfter: string;
  skip: boolean;
  /** 码点区间 [startCp, endCp)。 */
  startCp: number;
  endCp: number;
  /** UTF-16 区间 [startUtf16, endUtf16)，用于精确高亮原文。 */
  startUtf16: number;
  endUtf16: number;
  /** 原文切片。 */
  text: string;
  /** 赢家本次读取的码点数。 */
  reads: number;
  /** 本次竞争的完整候选列表（可暂停查看）。 */
  candidates: LexCandidate[];
}

/** 扫描期错误：停在原位置，不自动丢字。 */
export interface LexRuntimeError {
  kind: 'no-rule' | 'unclosed-mode';
  /** 出错所在的码点位置（unclosed-mode 为 EOF 位置）。 */
  posCp: number;
  /** 出错所在的 UTF-16 位置。 */
  posUtf16: number;
  /** 出错时所在模式。 */
  mode: string;
  message: string;
  /** no-rule 时该起点的竞争候选（全部失败）。 */
  candidates?: LexCandidate[];
}

/** 扫描结果。 */
export interface LexScanResult {
  tokens: Lexeme[];
  /** 本次扫描所有规则竞争累计读取的码点次数（逐规则方式的重复读取成本）。 */
  totalReads: number;
  /** 源码码点数。 */
  codepoints: number;
  initialMode: string;
  /** 扫描结束（或被错误打断）时所在模式。 */
  finalMode: string;
  /** 绑定到产出它的编译产物标识；用于判定旧词列表是否已过期。 */
  compileId: string;
  error?: LexRuntimeError;
}
