import { describe, expect, it } from 'vitest';
import { buildExport, parseImport, ImportValidationError } from './persistence';
import { compile, runMatch } from './engine/index';

const base = {
  name: '实验A',
  pattern: '(a|aa)*b',
  input: 'aaaab',
  engine: 'nfa' as const,
  budget: { maxEvents: 1234, maxExpansions: 5678 },
};

describe('工程导入导出', () => {
  it('导出文件含原文、输入与执行设置，不含任何执行结果', () => {
    const file = buildExport(base);
    expect(file.format).toBe('regex-lab-experiment');
    expect(file.version).toBe(2);
    expect(file.experiment.pattern).toBe('(a|aa)*b');
    expect(file.experiment.input).toBe('aaaab');
    expect(file.experiment.engine).toBe('nfa');
    expect(file.experiment.budget).toEqual({ maxEvents: 1234, maxExpansions: 5678 });
    expect(JSON.stringify(file)).not.toContain('verdict');
    expect(JSON.stringify(file)).not.toContain('events');
  });

  it('导入后按同一语义重新计算，结论与原始设置一致', () => {
    const file = buildExport(base);
    const exp = parseImport(JSON.stringify(file));
    const c = compile(exp.pattern);
    expect(c.ok).toBe(true);
    const r = runMatch(c.compiled!, exp.input, exp.engine, exp.budget);
    // aaaab 可被 (a|aa)* 消费四个 a 后由 b 收尾 => 匹配
    expect(r.verdict).toBe('match');
    expect(exp.engine).toBe('nfa');
    expect(exp.budget).toEqual({ maxEvents: 1234, maxExpansions: 5678 });
  });

  it('非法 JSON / 错误标识 / 字段类型错误均被拒绝', () => {
    expect(() => parseImport('not-json{')).toThrow(ImportValidationError);
    expect(() => parseImport(JSON.stringify({ format: 'other' }))).toThrow(ImportValidationError);
    expect(() => parseImport(JSON.stringify({ format: 'regex-lab-experiment', version: 9 }))).toThrow(
      ImportValidationError,
    );
    expect(() =>
      parseImport(
        JSON.stringify({ format: 'regex-lab-experiment', version: 1, experiment: { pattern: 1, input: '', engine: 'nfa' } }),
      ),
    ).toThrow(ImportValidationError);
    expect(() =>
      parseImport(
        JSON.stringify({
          format: 'regex-lab-experiment',
          version: 1,
          experiment: { pattern: '', input: '', engine: 'regexp' },
        }),
      ),
    ).toThrow(ImportValidationError);
  });

  it('预算字段缺失或非法时回退默认值而非崩溃', () => {
    const exp = parseImport(
      JSON.stringify({
        format: 'regex-lab-experiment',
        version: 1,
        experiment: { name: 'x', pattern: 'a', input: 'a', engine: 'backtrack' },
      }),
    );
    expect(exp.budget.maxEvents).toBeGreaterThan(0);
    expect(exp.budget.maxExpansions).toBeGreaterThan(0);
  });

  it('空表达式（空串语言）也能完整往返', () => {
    const file = buildExport({ ...base, pattern: '', input: '', engine: 'backtrack' });
    const exp = parseImport(JSON.stringify(file));
    const c = compile(exp.pattern);
    expect(c.ok).toBe(true);
    expect(runMatch(c.compiled!, '', 'backtrack').verdict).toBe('match');
    expect(runMatch(c.compiled!, 'x', 'backtrack').verdict).toBe('reject');
  });

  it('词法规则集随工程往返：只存规则与源码，导入后按相同优先次序复算', () => {
    const spec = {
      initialMode: 'INIT',
      rules: [
        { name: 'KW_if', pattern: 'if', mode: 'INIT', skip: false, nextMode: 'INIT' },
        { name: 'IDENT', pattern: '[a-z]+', mode: 'INIT', skip: false, nextMode: 'INIT' },
        { name: 'SPACE', pattern: ' ', mode: 'INIT', skip: true, nextMode: 'INIT' },
      ],
    };
    const file = buildExport({ ...base, lexSpec: spec, lexInput: 'if ifx for foreach format if ifx\n' });
    expect(file.experiment.lex).toBeDefined();
    expect(file.experiment.lex!.initialMode).toBe('INIT');
    expect(file.experiment.lex!.rules).toHaveLength(3);
    expect(JSON.stringify(file)).not.toContain('tokens');
    const exp = parseImport(JSON.stringify(file));
    expect(exp.lexSpec).toEqual(spec);
    expect(exp.lexInput).toBe('if ifx for foreach format if ifx\n');
  });

  it('旧版 v1 工程仍可导入（无 lex 字段）', () => {
    const v1 = {
      format: 'regex-lab-experiment',
      version: 1,
      exportedAt: 'x',
      experiment: { name: 'v1', pattern: 'a*', input: 'aaa', engine: 'nfa', budget: { maxEvents: 10, maxExpansions: 10 } },
    };
    const exp = parseImport(JSON.stringify(v1));
    expect(exp.pattern).toBe('a*');
    expect(exp.lexSpec).toBeUndefined();
    expect(exp.lexInput).toBeUndefined();
  });

  it('非法 lex 结构被拒绝', () => {
    expect(() =>
      parseImport(
        JSON.stringify({
          format: 'regex-lab-experiment',
          version: 2,
          experiment: { pattern: '', input: '', engine: 'nfa', lex: { initialMode: 'A', rules: 'x', input: '' } },
        }),
      ),
    ).toThrow(ImportValidationError);
  });
});
