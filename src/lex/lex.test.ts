import { describe, expect, it } from 'vitest';
import { compileLexer, acceptsEmptyString, nfaSize } from './compiler';
import { scan } from './scanner';
import { buildNfa } from '../engine/nfa';
import { parse } from '../engine/parser';
import { LEX_PRESETS, scanMatchesCompiled } from './index';
import type { LexerSpec } from './types';

const preset = (name: string) => {
  const p = LEX_PRESETS.find((x) => x.name === name)!;
  return p;
};

describe('词法编译：发布前校验', () => {
  it('空规则集被拒绝', () => {
    const r = compileLexer({ initialMode: 'A', rules: [] });
    expect(r.ok).toBe(false);
    expect(r.errors[0].code).toBe('no-rules');
  });

  it('初态未被声明 / 未知目标模式均被拒绝', () => {
    const r = compileLexer({ initialMode: 'NOPE', rules: [{ name: 'x', pattern: 'a', mode: 'A', skip: false, nextMode: 'A' }] });
    expect(r.ok).toBe(false);
    expect(r.errors.map((e) => e.code)).toContain('no-initial-mode');

    const r2 = compileLexer({ initialMode: 'A', rules: [{ name: 'x', pattern: 'a', mode: 'A', skip: false, nextMode: 'B' }] });
    expect(r2.ok).toBe(false);
    expect(r2.errors.map((e) => e.code)).toContain('unknown-mode');
  });

  it('可接受空串的规则被拒绝（a*、a?、空表达式、(a|)）', () => {
    for (const pattern of ['a*', 'a?', '(a|)', '', '(ab)*', 'a*b*']) {
      const c = parse(pattern);
      expect(c.ok, `parse ${pattern}`).toBe(true);
      expect(acceptsEmptyString(buildNfa(c.ast!)), `nfa ${pattern}`).toBe(true);
      const r = compileLexer({ initialMode: 'A', rules: [{ name: 'r', pattern, mode: 'A', skip: false, nextMode: 'A' }] });
      expect(r.ok, `compile ${pattern}`).toBe(false);
      expect(r.errors[0].code).toBe('empty-match');
    }
  });

  it('必须消费的表达式不会被误判为空串', () => {
    for (const pattern of ['a', 'a+', '[a-z]+', 'if', '(a|b)c']) {
      const c = parse(pattern);
      expect(acceptsEmptyString(buildNfa(c.ast!))).toBe(false);
    }
  });

  it('基础表达式语法错误定位到规则', () => {
    const r = compileLexer({ initialMode: 'A', rules: [{ name: 'bad', pattern: 'a**', mode: 'A', skip: false, nextMode: 'A' }] });
    expect(r.ok).toBe(false);
    expect(r.errors[0].code).toBe('bad-pattern');
    expect(r.errors[0].ruleIndex).toBe(0);
    expect(typeof r.errors[0].pos).toBe('number');
  });

  it('模式内重名被拒绝', () => {
    const r = compileLexer({
      initialMode: 'A',
      rules: [
        { name: 'dup', pattern: 'a', mode: 'A', skip: false, nextMode: 'A' },
        { name: 'dup', pattern: 'b', mode: 'A', skip: false, nextMode: 'A' },
      ],
    });
    expect(r.ok).toBe(false);
    expect(r.errors.map((e) => e.code)).toContain('duplicate-name');
  });

  it('合法规则集给出状态/转移规模统计', () => {
    const r = compileLexer(preset('关键字 / 标识符 / 空格').spec);
    expect(r.ok).toBe(true);
    expect(r.compiled!.totals.rules).toBe(6);
    expect(r.compiled!.totals.modes).toBe(1);
    expect(r.compiled!.totals.states).toBeGreaterThan(0);
    expect(r.compiled!.totals.transitions).toBeGreaterThan(0);
  });
});

describe('词法扫描：if / ifx 区分', () => {
  const spec = preset('关键字 / 标识符 / 空格').spec;
  const compiled = () => {
    const c = compileLexer(spec);
    expect(c.ok).toBe(true);
    return c.compiled!;
  };

  it('if 与 ifx：关键字 if 与完整标识符 ifx', () => {
    const s = scan(compiled(), 'if ifx');
    const visible = s.tokens.filter((t) => !t.skip);
    expect(visible.map((t) => t.ruleName)).toEqual(['KW_if', 'IDENT']);
    expect(visible.map((t) => t.text)).toEqual(['if', 'ifx']);
    // 空白被跳过但仍占位，说明跳过规则执行了模式转换。
    expect(s.tokens.filter((t) => t.skip).length).toBe(1);
    expect(s.error).toBeUndefined();
  });

  it('最长接受优先：ifx 不能被切成 if + x', () => {
    const s = scan(compiled(), 'ifx');
    expect(s.tokens.map((t) => [t.ruleName, t.text])).toEqual([['IDENT', 'ifx']]);
  });

  it('foreach / format / for：更长关键字优先于更短关键字', () => {
    const s = scan(compiled(), 'foreach format for if');
    expect(s.tokens.filter((t) => !t.skip).map((t) => t.ruleName)).toEqual([
      'KW_foreach',
      'KW_format',
      'KW_for',
      'KW_if',
    ]);
  });

  it('记录前后模式与原文 UTF-16 区间', () => {
    const s = scan(compiled(), 'if ifx');
    const t0 = s.tokens[0];
    expect(t0.modeBefore).toBe('INIT');
    expect(t0.modeAfter).toBe('INIT');
    expect([t0.startUtf16, t0.endUtf16]).toEqual([0, 2]);
    // 每个 token 都保留完整候选列表，可暂停查看竞争。
    expect(t0.candidates.length).toBe(6);
    expect(t0.candidates.every((c) => c.mode === 'INIT')).toBe(true);
  });

  it('等长冲突：最长位置相同则按模式内先后（规则顺序）', () => {
    // 构造两条等长规则：A 在前消费 'a'，B 在后也消费 'a'。
    const s = scan(
      compileLexer({
        initialMode: 'A',
        rules: [
          { name: 'FIRST', pattern: 'a', mode: 'A', skip: false, nextMode: 'A' },
          { name: 'SECOND', pattern: '[ab]', mode: 'A', skip: false, nextMode: 'A' },
        ],
      }).compiled!,
      'a',
    );
    expect(s.tokens[0].ruleName).toBe('FIRST');
    expect(s.tokens[0].ruleIndex).toBe(0);
  });

  it('扫描指标：逐规则方式对公共前缀重复读取，totalReads 高于源码码点数', () => {
    const s = scan(compiled(), 'if ifx');
    expect(s.totalReads).toBeGreaterThan(s.codepoints);
    // 源码 6 个码点（if + 空格 + ifx）。
    expect(s.codepoints).toBe(6);
  });

  it('长源码反复扫描得到稳定词流（关键字修改只重编该条）', () => {
    const c1 = compileLexer(spec);
    expect(c1.ok).toBe(true);
    const s1 = scan(c1.compiled!, 'if ifx for foreach format '.repeat(4));
    // 修改 KW_if 的名称但保留表达式：增量编译应复用自动机、不新建状态。
    const modified: LexerSpec = {
      initialMode: spec.initialMode,
      rules: spec.rules.map((r, i) => (i === 0 ? { ...r, name: 'KW_IF_RENAMED' } : r)),
    };
    const c2 = compileLexer(modified, c1.compiled);
    expect(c2.ok).toBe(true);
    expect(c2.compiled!.delta.newStates).toBe(0);
    expect(c2.compiled!.delta.reusedRules.length).toBeGreaterThan(0);
    const s2 = scan(c2.compiled!, 'if ifx for foreach format '.repeat(4));
    // 仅名称变化，词流结构（位置/长度）完全一致，只是首规则名称更新。
    expect(s2.tokens.length).toBe(s1.tokens.length);
    expect(s2.tokens.map((t) => [t.startCp, t.endCp])).toEqual(s1.tokens.map((t) => [t.startCp, t.endCp]));
    expect(s2.tokens.filter((t) => t.ruleName === 'KW_IF_RENAMED').length).toBe(4);
  });

  it('修改关键字表达式只重编一条规则', () => {
    const c1 = compileLexer(spec);
    const modified: LexerSpec = {
      initialMode: spec.initialMode,
      rules: spec.rules.map((r, i) => (i === 0 ? { ...r, pattern: 'iff' } : r)),
    };
    const c2 = compileLexer(modified, c1.compiled);
    expect(c2.ok).toBe(true);
    expect(c2.compiled!.delta.rebuiltRules).toEqual(['KW_if']);
  });
});

describe('词法扫描：模式切换与字符串跨行', () => {
  const spec = preset('字符串跨行（开/闭引号换模式）').spec;
  const compiled = () => {
    const c = compileLexer(spec);
    expect(c.ok).toBe(true);
    return c.compiled!;
  };

  it('引号入字符串模式，闭引号回初态', () => {
    const s = scan(compiled(), '"ab"');
    // 开引号/闭引号被跳过；a、b 各成一个 STR token。
    expect(s.tokens.filter((t) => !t.skip).map((t) => t.text)).toEqual(['a', 'b']);
    const open = s.tokens[0];
    expect([open.ruleName, open.skip, open.modeBefore, open.modeAfter]).toEqual(['OPEN_QUOTE', true, 'INIT', 'STR']);
    const close = s.tokens[s.tokens.length - 1];
    expect([close.ruleName, close.skip, close.modeBefore, close.modeAfter]).toEqual(['CLOSE_QUOTE', true, 'STR', 'INIT']);
    expect(s.error).toBeUndefined();
    expect(s.finalMode).toBe('INIT');
  });

  it('片段跨行仍按当前模式处理', () => {
    const s = scan(compiled(), '"line1\nline2"');
    const strTokens = s.tokens.filter((t) => !t.skip);
    expect(strTokens.every((t) => t.modeBefore === 'STR' && t.modeAfter === 'STR')).toBe(true);
    // 换行也作为 STR_TEXT 被消费。
    expect(strTokens.map((t) => t.text).join('')).toBe('line1\nline2');
    expect(s.error).toBeUndefined();
  });

  it('文件结束未回初态：报未闭模式，位置为 EOF', () => {
    const s = scan(compiled(), '"unterminated');
    expect(s.error?.kind).toBe('unclosed-mode');
    expect(s.error?.posCp).toBe(s.codepoints);
    expect(s.error?.posUtf16).toBe('"unterminated'.length);
    expect(s.finalMode).toBe('STR');
    expect(s.error?.mode).toBe('STR');
  });

  it('跳过后换模式：跳过规则也执行模式转换', () => {
    const s = scan(compiled(), '"x"');
    const open = s.tokens[0];
    expect(open.skip).toBe(true);
    // 紧随其后的可见 token 已在 STR 模式。
    expect(s.tokens[1].modeBefore).toBe('STR');
  });
});

describe('词法扫描：错误与边界', () => {
  it('没有规则能消费当前字符：停在原位置报错，不自动丢字', () => {
    const spec = preset('关键字 / 标识符 / 空格').spec;
    const c = compileLexer(spec);
    expect(c.ok).toBe(true);
    const s = scan(c.compiled!, 'if#x');
    expect(s.error?.kind).toBe('no-rule');
    expect(s.error?.posCp).toBe(2); // '#' 位置
    expect(s.error?.posUtf16).toBe(2);
    // 已确认的 "if" 仍保留，但不会跳过 '#'。
    expect(s.tokens.map((t) => t.text)).toEqual(['if']);
    // 错误点保留失败的竞争候选。
    expect(s.error?.candidates?.length).toBe(6);
  });

  it('表情错误位置：不被任何字符边接受，停在该码点且 UTF-16 位置正确', () => {
    const spec = preset('关键字 / 标识符 / 空格').spec;
    const c = compileLexer(spec);
    const input = 'if😀';
    const s = scan(c.compiled!, input);
    expect(s.error?.kind).toBe('no-rule');
    expect(s.error?.posCp).toBe(2); // 一个表情是一个码点
    expect(s.error?.posUtf16).toBe(2); // 但占 2 个 UTF-16 码元
  });

  it('末尾半个词 / 半词前缀：只回到最后接受点，不吞下个词字符', () => {
    // 规则集：只有 "abc" 与 "abx"，输入 "abcz"：abc 接受于 3，z 不被吞。
    const c = compileLexer({
      initialMode: 'A',
      rules: [
        { name: 'ABC', pattern: 'abc', mode: 'A', skip: false, nextMode: 'A' },
        { name: 'ABX', pattern: 'abx', mode: 'A', skip: false, nextMode: 'A' },
      ],
    });
    expect(c.ok).toBe(true);
    const s = scan(c.compiled!, 'abcz');
    expect(s.tokens.map((t) => t.text)).toEqual(['abc']);
    expect(s.error?.kind).toBe('no-rule');
    expect(s.error?.posCp).toBe(3); // 停在 z，而不是吞掉
    // 两个候选各自读取了共同的 "ab" 前缀（逐规则重复读取）。
    const tok = s.tokens[0];
    expect(tok.candidates.find((x) => x.ruleName === 'ABX')!.reads).toBeGreaterThan(0);
  });

  it('候选继续读取后失败只回到最后接受位置', () => {
    // "a" 与 "ab" 都接受；输入 "abc"，在 c 处都不行——
    // "ab" 候选在 c 处失败，但最后接受位置是 2，token 只到 "ab"。
    const c = compileLexer({
      initialMode: 'A',
      rules: [
        { name: 'A1', pattern: 'a', mode: 'A', skip: false, nextMode: 'A' },
        { name: 'AB', pattern: 'ab', mode: 'A', skip: false, nextMode: 'A' },
      ],
    });
    expect(c.ok).toBe(true);
    const s = scan(c.compiled!, 'abc');
    // 赢家是 AB（更长），token 只到 "ab"；c 处报错。
    expect(s.tokens[0].ruleName).toBe('AB');
    expect(s.tokens[0].text).toBe('ab');
    expect(s.tokens[0].endCp).toBe(2);
    expect(s.error?.posCp).toBe(2);
  });

  it('空输入直接结束，且最终模式为初态', () => {
    const c = compileLexer(preset('关键字 / 标识符 / 空格').spec);
    const s = scan(c.compiled!, '');
    expect(s.tokens).toEqual([]);
    expect(s.error).toBeUndefined();
    expect(s.finalMode).toBe('INIT');
    expect(s.codepoints).toBe(0);
  });
});

describe('扫描结果与编译产物绑定', () => {
  it('旧扫描不对应新编译产物时被判为失效', () => {
    const c1 = compileLexer(preset('关键字 / 标识符 / 空格').spec);
    const s1 = scan(c1.compiled!, 'if');
    // 再编译一次（新编译唯一标识），旧扫描应对新产物失效。
    const c2 = compileLexer(preset('关键字 / 标识符 / 空格').spec);
    expect(scanMatchesCompiled(s1, c1.compiled!)).toBe(true);
    expect(scanMatchesCompiled(s1, c2.compiled!)).toBe(false);
    expect(c1.compiled!.compileId).not.toBe(c2.compiled!.compileId);
  });
});

describe('规模统计与导出', () => {
  it('nfaSize 统计与逐规则编译一致', () => {
    const c = parse('[a-z]+');
    const nfa = buildNfa(c.ast!);
    const size = nfaSize(nfa);
    expect(size.states).toBe(nfa.states.length);
    expect(size.transitions).toBe(nfa.states.reduce((a, s) => a + s.transitions.length, 0));
  });
});
