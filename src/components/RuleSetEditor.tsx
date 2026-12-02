import type { LexCompileError, LexRule, LexerSpec } from '../lex/types';

interface Props {
  spec: LexerSpec;
  onChange: (spec: LexerSpec) => void;
  errors: LexCompileError[];
}

/** 规则集编辑器：每条规则可改名称、基础表达式、所属模式、跳过、命中后模式；顺序即等长优先顺序。 */
export function RuleSetEditor({ spec, onChange, errors }: Props) {
  const errorFor = (index: number) => errors.find((e) => e.ruleIndex === index);

  const updateRule = (index: number, patch: Partial<LexRule>) => {
    onChange({
      ...spec,
      rules: spec.rules.map((r, i) => (i === index ? { ...r, ...patch } : r)),
    });
  };
  const removeRule = (index: number) => {
    onChange({ ...spec, rules: spec.rules.filter((_, i) => i !== index) });
  };
  const addRule = () => {
    const mode = spec.rules[0]?.mode ?? spec.initialMode;
    onChange({
      ...spec,
      rules: [
        ...spec.rules,
        { name: `rule${spec.rules.length + 1}`, pattern: '[a-z]+', mode, skip: false, nextMode: mode },
      ],
    });
  };
  const moveRule = (index: number, dir: -1 | 1) => {
    const j = index + dir;
    if (j < 0 || j >= spec.rules.length) return;
    const rules = spec.rules.slice();
    [rules[index], rules[j]] = [rules[j], rules[index]];
    onChange({ ...spec, rules });
  };

  return (
    <div className="ruleset-editor">
      <div className="settings-row">
        <label>
          起始模式（初态）
          <input
            className="mono-input"
            value={spec.initialMode}
            spellCheck={false}
            onChange={(e) => onChange({ ...spec, initialMode: e.target.value })}
            aria-label="起始模式"
          />
        </label>
        <button onClick={addRule}>+ 添加规则</button>
      </div>

      <div className="rules-table-wrap">
        <table className="rules-table">
          <thead>
            <tr>
              <th>#</th>
              <th>规则名</th>
              <th>基础表达式</th>
              <th>所属模式</th>
              <th>跳过</th>
              <th>命中后模式</th>
              <th>顺序</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {spec.rules.map((r, i) => {
              const err = errorFor(i);
              const rowCls = err ? 'rule-row has-error' : 'rule-row';
              return (
                <tr key={i} className={rowCls}>
                  <td className="rule-index">{i}</td>
                  <td>
                    <input
                      className="mono-input"
                      value={r.name}
                      spellCheck={false}
                      onChange={(e) => updateRule(i, { name: e.target.value })}
                      aria-label={`规则${i}名称`}
                    />
                  </td>
                  <td>
                    <input
                      className="mono-input pattern-cell"
                      value={r.pattern}
                      spellCheck={false}
                      onChange={(e) => updateRule(i, { pattern: e.target.value })}
                      aria-label={`规则${i}基础表达式`}
                    />
                    {err && <span className="rule-error">{err.message}</span>}
                  </td>
                  <td>
                    <input
                      className="mono-input mode-input"
                      value={r.mode}
                      spellCheck={false}
                      onChange={(e) => updateRule(i, { mode: e.target.value })}
                      aria-label={`规则${i}所属模式`}
                    />
                  </td>
                  <td className="center">
                    <input
                      type="checkbox"
                      checked={r.skip}
                      onChange={(e) => updateRule(i, { skip: e.target.checked })}
                      aria-label={`规则${i}是否跳过`}
                    />
                  </td>
                  <td>
                    <input
                      className="mono-input mode-input"
                      value={r.nextMode}
                      spellCheck={false}
                      onChange={(e) => updateRule(i, { nextMode: e.target.value })}
                      aria-label={`规则${i}命中后模式`}
                    />
                  </td>
                  <td className="order-cell">
                    <button className="mini" disabled={i === 0} onClick={() => moveRule(i, -1)} aria-label="上移">
                      ↑
                    </button>
                    <button
                      className="mini"
                      disabled={i === spec.rules.length - 1}
                      onClick={() => moveRule(i, 1)}
                      aria-label="下移"
                    >
                      ↓
                    </button>
                  </td>
                  <td>
                    <button className="mini danger" onClick={() => removeRule(i)} aria-label="删除规则">
                      ✕
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {errors.length > 0 && !errors.some((e) => e.ruleIndex !== undefined) && (
        <p className="error-text">✕ {errors.map((e) => e.message).join('；')}</p>
      )}
      <p className="hint-text">
        同一模式内，先按「最长接受」决出胜负；只有等长时才看这里的先后顺序（越靠上越优先）。跳过的规则不计入可见 token，但必须执行模式转换。
      </p>
    </div>
  );
}
