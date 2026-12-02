// 词法实验台门面：编译、扫描、预设规则集与“沿用/已修改”状态判定。

import { compileLexer, buildLexSetExport, acceptsEmptyString, nfaSize } from './compiler';
import { scan } from './scanner';
import type { CompiledLexer, LexCompileResult, LexScanResult, LexerSpec } from './types';

export * from './types';
export { compileLexer, scan, buildLexSetExport, acceptsEmptyString, nfaSize };

/** 预设规则集。 */
export interface LexPreset {
  name: string;
  description: string;
  spec: LexerSpec;
  sampleInput: string;
}

export const LEX_PRESETS: LexPreset[] = [
  {
    name: '关键字 / 标识符 / 空格',
    description:
      'if、for、foreach、format 共享前缀，与 [a-z]+ 标识符竞争。最长接受先生效：ifx 会被完整识别为标识符；等长冲突（如 rule 顺序）才看规则先后。',
    spec: {
      initialMode: 'INIT',
      rules: [
        { name: 'KW_if', pattern: 'if', mode: 'INIT', skip: false, nextMode: 'INIT' },
        { name: 'KW_for', pattern: 'for', mode: 'INIT', skip: false, nextMode: 'INIT' },
        { name: 'KW_foreach', pattern: 'foreach', mode: 'INIT', skip: false, nextMode: 'INIT' },
        { name: 'KW_format', pattern: 'format', mode: 'INIT', skip: false, nextMode: 'INIT' },
        { name: 'IDENT', pattern: '[a-z]+', mode: 'INIT', skip: false, nextMode: 'INIT' },
        { name: 'SPACE', pattern: ' ', mode: 'INIT', skip: true, nextMode: 'INIT' },
      ],
    },
    sampleInput: 'if ifx for foreach format if ifx\n',
  },
  {
    name: '字符串跨行（开/闭引号换模式）',
    description:
      'INIT 用 " 进入 STR（跳过开引号）；STR 内每个非引号码点单独成一个 token（含跨行），" 回到 INIT（跳过闭引号）。缺闭引号会报“未闭模式”。',
    spec: {
      initialMode: 'INIT',
      rules: [
        { name: 'OPEN_QUOTE', pattern: '"', mode: 'INIT', skip: true, nextMode: 'STR' },
        // 等长冲突示范：闭引号与“任意码点”在 " 处都只消费 1 个码点，
        // 靠模式内先后，把 CLOSE_QUOTE 排在 STR_TEXT 前面，闭引号才胜出。
        { name: 'CLOSE_QUOTE', pattern: '"', mode: 'STR', skip: true, nextMode: 'INIT' },
        // 受限语法不支持取反集合 [^"]，用点号 .（含换行）逐码点推进非引号文本。
        { name: 'STR_TEXT', pattern: '.', mode: 'STR', skip: false, nextMode: 'STR' },
      ],
    },
    sampleInput: 'x = "hello\nworld"; if',
  },
];

export function getLexPresets(): LexPreset[] {
  return LEX_PRESETS.slice();
}

/** 判断一份扫描结果是否仍对应当前编译产物（以编译唯一标识绑定，防止旧词列表冒充新结果）。 */
export function scanMatchesCompiled(scan: LexScanResult | null, compiled: CompiledLexer | null): boolean {
  if (!scan || !compiled) return false;
  return scan.compileId === compiled.compileId;
}

/** 给 UI 用的编译 + 扫描便捷入口。 */
export function compileAndScan(
  spec: LexerSpec,
  input: string,
  previous?: CompiledLexer | null,
): { compile: LexCompileResult; scan: LexScanResult | null } {
  const compile = compileLexer(spec, previous);
  const result = compile.compiled ? scan(compile.compiled, input) : null;
  return { compile, scan: result };
}
