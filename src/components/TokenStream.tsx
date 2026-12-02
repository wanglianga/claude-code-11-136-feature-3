import { useMemo, useState } from 'react';
import type { LexScanResult, Lexeme } from '../lex/types';
import { toCodePoints } from '../engine/utf';

interface Props {
  input: string;
  scan: LexScanResult;
  cursor: number;
}

/** 词流视图：每个 token 展示原文区间、规则及前后模式；可暂停查看每次竞争的候选。 */
export function TokenStream({ input, scan, cursor }: Props) {
  const tokens = scan.tokens;
  const active = cursor >= 0 && cursor < tokens.length ? tokens[cursor] : null;
  const points = useMemo(() => toCodePoints(input), [input]);

  // 源码 spotlight：把原文按码点渲染成片段，每个 token 一色，错误点标红。
  const errorCp = scan.error ? scan.error.posCp : -1;

  return (
    <div className="token-stream-wrap">
      <div className="source-spotlight" aria-label="原文按词划分">
        {points.length === 0 && <span className="hint-text">（空源码）</span>}
        <SourcePieces input={input} tokens={tokens} activeIndex={cursor} errorCp={errorCp} />
        {scan.error && (
          <span className="spot-error" title={scan.error.message}>
            {' '}
            ⚠
          </span>
        )}
      </div>

      <div className="token-list">
        <div className="token-row token-head">
          <span>#</span>
          <span>规则</span>
          <span>原文区间</span>
          <span>片段</span>
          <span>模式 前→后</span>
          <span>跳过</span>
        </div>
        {tokens.length === 0 && <p className="hint-text">尚未产生任何词法单元。</p>}
        {tokens.map((t, i) => (
          <TokenRow key={t.index} token={t} selected={i === cursor} />
        ))}
      </div>

      {active && (
        <div className="candidate-panel" aria-label="竞争候选">
          <div className="candidate-head">
            <b>Token #{active.index}</b> 在模式 <code>{active.modeBefore}</code> 中竞争：
            <span className="hint-text">（候选按规则内先后；赢家为最长接受，等长按先后）</span>
          </div>
          <table className="candidate-table">
            <thead>
              <tr>
                <th>规则</th>
                <th>读取码点</th>
                <th>接受长度</th>
                <th>最后接受位置</th>
                <th>结果</th>
              </tr>
            </thead>
            <tbody>
              {active.candidates.map((c) => {
                const isWinner = c.ruleName === active.ruleName && c.endCp === active.endCp;
                return (
                  <tr key={c.ruleName} className={isWinner ? 'candidate-win' : c.matched ? '' : 'candidate-fail'}>
                    <td className="mono">{c.ruleName}</td>
                    <td className="num">{c.reads}</td>
                    <td className="num">{c.matched ? c.length : 0}</td>
                    <td className="num">{c.matched ? c.endCp : '—'}</td>
                    <td>{isWinner ? '✓ 赢家' : c.matched ? '匹配但更短/更后' : '无接受'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {scan.error && (
        <div className="scan-error" role="alert">
          <b>{scan.error.kind === 'unclosed-mode' ? '未闭模式' : '无法分词'}</b>
          ：{scan.error.message}（码点位置 {scan.error.posCp} / UTF-16 位置 {scan.error.posUtf16}，模式「{scan.error.mode}」）
        </div>
      )}

      <div className="scan-metrics">
        <div><span>词法单元</span><b>{tokens.length}</b></div>
        <div><span>可见 token</span><b>{tokens.filter((t) => !t.skip).length}</b></div>
        <div><span>跳过单元</span><b>{tokens.filter((t) => t.skip).length}</b></div>
        <div><span>源码码点</span><b>{scan.codepoints}</b></div>
        <div><span>读取码点（逐规则）</span><b>{scan.totalReads}</b></div>
        <div><span>重复读取比</span><b>{scan.codepoints === 0 ? '—' : (scan.totalReads / scan.codepoints).toFixed(2) + '×'}</b></div>
      </div>
    </div>
  );
}

function SourcePieces({ input, tokens, activeIndex, errorCp }: { input: string; tokens: Lexeme[]; activeIndex: number; errorCp: number }) {
  const points = useMemo(() => toCodePoints(input), [input]);
  const pieces = useMemo(() => {
    // 以 UTF-16 下标切分原文，每个 token 一片；未被任何 token 覆盖的原文单独成片。
    const marks: { start: number; end: number; token: Lexeme | null; idx: number }[] = [];
    let cur = 0;
    tokens.forEach((t, i) => {
      if (t.startUtf16 > cur) marks.push({ start: cur, end: t.startUtf16, token: null, idx: -1 });
      marks.push({ start: t.startUtf16, end: t.endUtf16, token: t, idx: i });
      cur = t.endUtf16;
    });
    if (cur < input.length) marks.push({ start: cur, end: input.length, token: null, idx: -1 });
    return marks;
  }, [input, tokens]);

  const errorUtf16 = errorCp >= 0 ? (errorCp >= points.length ? input.length : points[errorCp].utf16Start) : -1;

  return (
    <>
      {pieces.map((p, i) => {
        const isActive = p.token !== null && p.idx === activeIndex;
        const cls = `spot-piece ${p.token ? 'is-token' : 'is-gap'} ${p.token?.skip ? 'is-skip' : ''} ${isActive ? 'is-active' : ''}`;
        const attr = p.token
          ? `规则 ${p.token.ruleName} · [${p.token.startCp},${p.token.endCp}) · ${p.token.modeBefore}→${p.token.modeAfter}${p.token.skip ? ' · 跳过' : ''}`
          : '未形成 token 的原文';
        return (
          <span
            key={i}
            className={cls}
            data-rule={p.token?.ruleName}
            title={attr}
            onMouseDown={() => undefined}
          >
            {input.slice(p.start, p.end)}
          </span>
        );
      })}
      {errorUtf16 >= 0 && errorUtf16 < input.length && (
        <span className="spot-piece is-error" title="错误位置">
          {input.slice(errorUtf16, points[errorCp]?.utf16End ?? errorUtf16 + 1)}
        </span>
      )}
    </>
  );
}

function TokenRow({ token, selected }: { token: Lexeme; selected: boolean }) {
  const [showCandidates, setShowCandidates] = useState(false);
  return (
    <>
      <div className={`token-row ${selected ? 'selected' : ''} ${token.skip ? 'is-skip' : ''}`}>
        <span className="mono">{token.index}</span>
        <span className="mono strong">{token.ruleName}</span>
        <span className="mono">[{token.startCp},{token.endCp})</span>
        <span className="mono token-text">{JSON.stringify(token.text)}</span>
        <span className="mono mode-pill">
          {token.modeBefore}→{token.modeAfter}
        </span>
        <span>{token.skip ? '是' : '否'}</span>
        {token.candidates.length > 1 && (
          <button className="mini ghost" onClick={() => setShowCandidates((v) => !v)}>
            {showCandidates ? '收起候选' : `候选 ${token.candidates.length}`}
          </button>
        )}
      </div>
      {showCandidates && (
        <div className="inline-candidates">
          {token.candidates.map((c) => (
            <span key={c.ruleName} className={`chip-cand ${c.ruleName === token.ruleName ? 'win' : c.matched ? '' : 'fail'}`}>
              {c.ruleName}：读 {c.reads}，接受 {c.matched ? c.length : '无'}
            </span>
          ))}
        </div>
      )}
    </>
  );
}
