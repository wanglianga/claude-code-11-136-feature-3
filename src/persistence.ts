// 工程导入导出：导出 JSON 含原文（表达式）、输入与执行设置；
// 导入只做结构校验，加载后由匹配引擎按同一语义重新计算，不携带任何旧结果。
// 词法规则集同样只随工程保存规则与源码，导入后按相同优先次序重新编译。

import type { EngineKind, MatchBudget } from './engine/types';
import { DEFAULT_BUDGET } from './engine/types';
import type { LexerSpec, LexRule } from './lex/types';
import { newId, type SavedExperiment } from './db';

export interface ExportFile {
  format: 'regex-lab-experiment';
  /** 1：仅正则实验；2：附带词法规则集。两者均可导入。 */
  version: 1 | 2;
  exportedAt: string;
  experiment: {
    name: string;
    pattern: string;
    input: string;
    engine: EngineKind;
    budget: MatchBudget;
    /** 词法规则集（可选）：只含规则与源码，不含旧词流。 */
    lex?: { initialMode: string; rules: LexRule[]; input: string };
  };
}

export function buildExport(exp: Omit<SavedExperiment, 'id' | 'createdAt' | 'updatedAt'>): ExportFile {
  return {
    format: 'regex-lab-experiment',
    version: 2,
    exportedAt: new Date().toISOString(),
    experiment: {
      name: exp.name,
      pattern: exp.pattern,
      input: exp.input,
      engine: exp.engine,
      budget: exp.budget,
      ...(exp.lexSpec && exp.lexInput !== undefined
        ? { lex: { initialMode: exp.lexSpec.initialMode, rules: exp.lexSpec.rules, input: exp.lexInput } }
        : {}),
    },
  };
}

export class ImportValidationError extends Error {}

function validateLexRule(r: unknown, i: number): LexRule {
  const o = r as Partial<LexRule> | null;
  if (!o || typeof o !== 'object') throw new ImportValidationError(`lex.rules[${i}] 不是对象`);
  if (typeof o.name !== 'string' || o.name.trim() === '') throw new ImportValidationError(`lex.rules[${i}] 缺少 name`);
  if (typeof o.pattern !== 'string') throw new ImportValidationError(`lex.rules[${i}] 缺少 pattern`);
  if (typeof o.mode !== 'string' || o.mode.trim() === '') throw new ImportValidationError(`lex.rules[${i}] 缺少 mode`);
  if (typeof o.nextMode !== 'string' || o.nextMode.trim() === '') throw new ImportValidationError(`lex.rules[${i}] 缺少 nextMode`);
  return { name: o.name, pattern: o.pattern, mode: o.mode, skip: Boolean(o.skip), nextMode: o.nextMode };
}

export function parseImport(text: string): SavedExperiment {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ImportValidationError('文件不是合法 JSON，无法导入');
  }
  const obj = data as Partial<ExportFile>;
  if (!obj || obj.format !== 'regex-lab-experiment' || (obj.version !== 1 && obj.version !== 2)) {
    throw new ImportValidationError('缺少 format/version 标识，不是本实验台导出的工程文件');
  }
  const e = obj.experiment as ExportFile['experiment'] | undefined;
  if (!e || typeof e !== 'object') throw new ImportValidationError('缺少 experiment 字段');
  if (typeof e.pattern !== 'string' || typeof e.input !== 'string') {
    throw new ImportValidationError('pattern 与 input 必须是字符串');
  }
  if (e.engine !== 'backtrack' && e.engine !== 'nfa') {
    throw new ImportValidationError('engine 只能是 backtrack 或 nfa');
  }
  const budget: MatchBudget =
    e.budget && Number.isFinite(e.budget.maxEvents) && Number.isFinite(e.budget.maxExpansions)
      ? { maxEvents: Math.max(1, e.budget.maxEvents), maxExpansions: Math.max(1, e.budget.maxExpansions) }
      : { ...DEFAULT_BUDGET };

  let lexSpec: LexerSpec | undefined;
  let lexInput: string | undefined;
  if (e.lex !== undefined) {
    const lx = e.lex as Partial<{ initialMode: string; rules: unknown[]; input: string }>;
    if (!lx || typeof lx !== 'object') throw new ImportValidationError('lex 字段结构非法');
    if (typeof lx.initialMode !== 'string') throw new ImportValidationError('lex.initialMode 必须是字符串');
    if (!Array.isArray(lx.rules)) throw new ImportValidationError('lex.rules 必须是数组');
    if (typeof lx.input !== 'string') throw new ImportValidationError('lex.input 必须是字符串');
    lexSpec = { initialMode: lx.initialMode, rules: lx.rules.map(validateLexRule) };
    lexInput = lx.input;
  }

  const now = Date.now();
  return {
    id: newId(),
    name: typeof e.name === 'string' && e.name.trim() ? e.name : '导入的实验',
    pattern: e.pattern,
    input: e.input,
    engine: e.engine,
    budget,
    createdAt: now,
    updatedAt: now,
    ...(lexSpec ? { lexSpec, lexInput } : {}),
  };
}

export function downloadJson(file: ExportFile): void {
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${file.experiment.name || 'regex-experiment'}.regex-lab.json`;
  a.click();
  URL.revokeObjectURL(url);
}
