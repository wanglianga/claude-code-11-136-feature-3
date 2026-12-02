import { useEffect, useMemo, useRef } from 'react';
import { RuleSetEditor } from './RuleSetEditor';
import { TokenStream } from './TokenStream';
import { compileLexer, scan, buildLexSetExport, getLexPresets } from '../lex/index';
import type { CompiledLexer, LexerSpec } from '../lex/types';

interface Props {
  spec: LexerSpec;
  onSpecChange: (spec: LexerSpec, note?: string) => void;
  input: string;
  onInputChange: (input: string) => void;
  cursor: number;
  onCursorChange: (c: number) => void;
  playing: boolean;
  onPlayingChange: (p: boolean) => void;
  onToast: (msg: string) => void;
}

export function LexerView({
  spec,
  onSpecChange,
  input,
  onInputChange,
  cursor,
  onCursorChange,
  playing,
  onPlayingChange,
  onToast,
}: Props) {
  const presets = useMemo(() => getLexPresets(), []);
  const fileRef = useRef<HTMLInputElement>(null);
  // 上一次编译产物：用于增量复用（只重编改过的规则）。
  const previousRef = useRef<CompiledLexer | null>(null);

  // 编译只依赖规则集；复用上一次产物做增量（只重编改过的规则）。
  const compiledResult = useMemo(() => {
    const r = compileLexer(spec, previousRef.current);
    if (r.compiled) previousRef.current = r.compiled;
    return r;
  }, [spec]);

  const compiledNow = compiledResult.compiled ?? null;

  // 扫描依赖编译产物 + 输入；扫描结果绑定到 compiledAt，旧词流不会被新规则冒充。
  const scanResult = useMemo(() => {
    if (!compiledNow) return null;
    return scan(compiledNow, input);
  }, [compiledNow, input]);

  const tokens = scanResult?.tokens ?? [];
  const cursorClamped = Math.min(Math.max(0, cursor), Math.max(0, tokens.length - 1));
  const activeToken = tokens[cursorClamped] ?? null;

  // 自动播放：到达最后一个 token 时自动停止（避免越过 EOF 空转）。
  useEffect(() => {
    if (!playing) return;
    if (tokens.length === 0 || cursorClamped >= tokens.length - 1) {
      onPlayingChange(false);
      return;
    }
    const t = setTimeout(() => onCursorChange(cursorClamped + 1), 420);
    return () => clearTimeout(t);
  }, [playing, cursorClamped, tokens.length, onCursorChange, onPlayingChange]);

  const exportSet = () => {
    if (!compiledNow || !scanResult) {
      onToast('当前规则集未通过编译或尚未扫描，无法导出');
      return;
    }
    const file = buildLexSetExport(compiledNow, scanResult);
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'lexset.json';
    a.click();
    URL.revokeObjectURL(url);
    onToast('已导出规则集与实际词流（重开后按相同优先次序复算）');
  };

  const importFile = async (file: File) => {
    try {
      const text = await file.text();
      const data = JSON.parse(text) as Partial<ReturnType<typeof buildLexSetExport>>;
      if (!data || data.format !== 'regex-lab-lexset' || data.version !== 1) {
        onToast('不是本实验台导出的规则集文件');
        return;
      }
      if (typeof data.initialMode !== 'string' || !Array.isArray(data.rules)) {
        onToast('规则集文件缺少 initialMode / rules');
        return;
      }
      const rules = data.rules.map((r) => ({
        name: String(r.name ?? ''),
        pattern: String(r.pattern ?? ''),
        mode: String(r.mode ?? ''),
        skip: Boolean(r.skip),
        nextMode: String(r.nextMode ?? ''),
      }));
      onSpecChange({ initialMode: data.initialMode, rules }, '规则集已导入，将按相同优先次序重新编译并复算词流');
    } catch (e) {
      onToast('导入失败：' + String(e));
    }
  };

  return (
    <div className="lexer-view">
      <div className="lexer-toolbar">
        <div>
          <h2>词法规则编排实验台</h2>
          <p className="hint-text">
            作者给每条规则指定名称、基础表达式、所属模式、是否跳过与命中后模式；规则顺序即等长优先顺序。本实现采用「逐规则自动机竞争」：
            同一词首各规则分别求最长接受位置，再按（更长优先，等长按先后）决出赢家。
          </p>
        </div>
        <div className="preset-row">
          {presets.map((p) => (
            <button
              key={p.name}
              className={`chip ${spec.initialMode === p.spec.initialMode ? '' : ''}`}
              title={p.description}
              onClick={() => onSpecChange(p.spec, `已载入预设：${p.name}`)}
            >
              {p.name}
            </button>
          ))}
        </div>
      </div>

      <section className="panel">
        <h2>1. 规则集</h2>
        <RuleSetEditor spec={spec} onChange={(s) => onSpecChange(s, '规则已修改：将重新编译并从头解释')} errors={compiledResult.errors} />
      </section>

      {compiledResult.ok && compiledNow && (
        <>
          <section className="panel">
            <h2>2. 源码输入与词流（按词展示原文区间、规则及前后模式）</h2>
            <textarea
              className="input-editor"
              value={input}
              spellCheck={false}
              onChange={(e) => onInputChange(e.target.value)}
              aria-label="待分词源码"
              rows={4}
            />
            {scanResult && (
              <>
                <div className="step-controls">
                  <button disabled={tokens.length === 0 || cursorClamped === 0} onClick={() => onCursorChange(0)}>
                    ⏮ 起点
                  </button>
                  <button disabled={tokens.length === 0 || cursorClamped === 0} onClick={() => onCursorChange(cursorClamped - 1)}>
                    ◀ 上一个
                  </button>
                  <button
                    disabled={tokens.length === 0 || (playing === false && cursorClamped >= tokens.length - 1)}
                    onClick={() => onPlayingChange(!playing)}
                  >
                    {playing ? '⏸ 暂停查看' : '▶ 逐个播放'}
                  </button>
                  <button
                    disabled={tokens.length === 0 || cursorClamped >= tokens.length - 1}
                    onClick={() => onCursorChange(cursorClamped + 1)}
                  >
                    下一个 ▶
                  </button>
                  <button disabled={tokens.length === 0} onClick={() => onCursorChange(tokens.length - 1)}>
                    终点 ⏭
                  </button>
                  {activeToken && (
                    <span className="current-token-pill">
                      当前：{activeToken.ruleName} · {activeToken.modeBefore}→{activeToken.modeAfter}
                    </span>
                  )}
                </div>
                {tokens.length > 0 && (
                  <input
                    className="step-slider"
                    type="range"
                    min={0}
                    max={tokens.length - 1}
                    value={cursorClamped}
                    onChange={(e) => onCursorChange(Number(e.target.value))}
                    aria-label="词流游标"
                  />
                )}
                <TokenStream input={input} scan={scanResult} cursor={cursorClamped} />
              </>
            )}
          </section>

          <section className="panel">
            <h2>3. 本次编译规模（工作落在哪）</h2>
            <div className="scan-metrics compile-metrics">
              <div><span>规则数</span><b>{compiledNow.totals.rules}</b></div>
              <div><span>模式数</span><b>{compiledNow.totals.modes}</b></div>
              <div><span>自动机状态</span><b>{compiledNow.totals.states}</b></div>
              <div><span>自动机转移</span><b>{compiledNow.totals.transitions}</b></div>
              <div><span>本次新建状态</span><b>{compiledNow.delta.newStates}</b></div>
              <div><span>本次新建转移</span><b>{compiledNow.delta.newTransitions}</b></div>
            </div>
            <p className="hint-text">
              复用：{[...compiledNow.delta.reusedRules].join('、') || '（无）'}；重编：{[...compiledNow.delta.rebuiltRules].join('、') || '（无）'}。
              逐规则方式下，改一条规则的表达式只重编该条；但扫描时公共前缀会被多条规则重复读取（读取码点次数见第 2 节）。
            </p>
          </section>

          <section className="panel">
            <h2>4. 导出 / 导入规则集</h2>
            <div className="step-controls wrap">
              <button onClick={exportSet}>导出规则集及实际词流</button>
              <button onClick={() => fileRef.current?.click()}>导入规则集 JSON</button>
              <input
                ref={fileRef}
                type="file"
                accept="application/json,.json"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) importFile(f);
                  e.target.value = '';
                }}
              />
            </div>
            <p className="hint-text">重开后按相同优先次序重新编译并复算词流；旧词列表不会拿新规则名称冒充已验证结果。</p>
          </section>
        </>
      )}

      {!compiledResult.ok && (
        <section className="panel">
          <h2>2. 源码输入与词流</h2>
          <div className="placeholder">
            <p className="error-text">规则集未通过发布前校验，未产生编译产物，也不扫描任何源码。</p>
            <p className="hint-text">请修正上方标红的规则后重试；旧词流不会以新规则名义继续展示。</p>
          </div>
        </section>
      )}
    </div>
  );
}
