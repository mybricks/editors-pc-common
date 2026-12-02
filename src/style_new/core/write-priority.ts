// @ts-ignore
import { compare } from 'specificity'
import { isPageScopedSelector } from './build-zone-selectors-from-cssom'
import { cssPropertyName, resolveEffectiveStyleSource } from './style-property'
import type { StyleResolution } from './style-property'
import { getShorthandFamily } from './style-shorthand-groups'
import type { StyleWriteTarget } from './style-write-target'

// 不从 apply-style-change 复用常量：该模块会 import 本文件，反向引入会形成循环依赖。
const IMPORTANT_SUFFIX = /\s*!important\s*$/i
const INLINE_SELECTOR = 'inline'

/**
 * 该属性当前生效的声明是否带 !important。
 * 口径与写入选址一致：只统计当前状态的候选（常规态 / 伪类 Tab 各自判断）；
 * 简写按成员展开，写 border 时任一 border-color 重要即整条重要。
 * 内联 !important 无法被样式表覆盖，不跟着提升，避免写出无用的优先级。
 */
export function hasEffectiveImportant(
  resolution: Pick<StyleResolution, 'get'>,
  key: string
): boolean {
  const important = (name: string) => {
    const { candidates } = resolution.get(name)
    const winner = resolveEffectiveStyleSource(candidates.filter(candidate => candidate.currentState))
    return !!winner?.important && !winner.inline
  }
  return getShorthandFamily(cssPropertyName(key)).some(important)
}

/**
 * 写入前保持已有 important；三方库特指度更高时，提升本次业务规则的写入值。
 * 三种情况原样返回：空值、已带 !important、落点无法承载优先级
 * （JSX inline 写不了 !important；host-fallback 可能是 inline，本次不支持）。
 */
export function preserveWriteImportant(
  resolution: Pick<StyleResolution, 'get'>,
  key: string,
  value: unknown,
  target: (Pick<StyleWriteTarget, 'selector' | 'source'> & { candidates?: StyleWriteTarget['candidates'] }) | null | undefined
): unknown {
  if (value == null) return value
  // 与 preserveCascadePriority 一致：只处理可拼接的 CSS 值，其余类型原样交给后续链路。
  if (typeof value !== 'string' && typeof value !== 'number') return value
  if (IMPORTANT_SUFFIX.test(String(value))) return value
  if (!target?.selector || target.selector === INLINE_SELECTOR) return value
  if (target.source === 'host-fallback') return value
  
  if (hasEffectiveImportant(resolution, key)) return `${value} !important`

  // 修复「写入地址已经正确，但新颜色仍被库的默认颜色压住」的问题。
  // 例如输入 key = 'backgroundColor'、value = '#52c41aff'、target.selector = '.refreshButton'：
  //   当前生效：.kwaid-btn-secondary:not(.kwaid-btn-disabled) { background-color: transparent; }
  //   写入目标：:where(.u_ViDAQ) .pages_ScenePage_index__module__less--refreshButton { background: #fff; }
  // 库规则的权重是 (0,2,0)，业务规则是 (0,1,0)：:not() 中的类计入权重，:where() 不计。
  // 如果直接返回 '#52c41aff'，即使写入 .refreshButton，按钮也仍然透明。
  // 此例返回 '#52c41aff !important'，后续写入 .refreshButton { background: #52c41aff !important; }
  // （background 原本是纯色简写，后续执行器会保持这个写法；原本是长写时仍写 background-color。）
  // 这会提升该属性在其他状态下的优先级，例如常规态背景可能覆盖库的 hover / disabled 背景。

  // 使用选址阶段已算好的运行时权重；只拿到 { selector } 的专用规划器、没有匹配规则的
  // class 兜底都不进入本次比较，仍按上方已有的 important 逻辑处理。
  const writeRule = target.candidates?.find(candidate => candidate.selector === target.selector)
  if (!writeRule?.runtimeSelector) return value
  const librarySpecificities = getShorthandFamily(cssPropertyName(key)).flatMap(property => {
    const winner = resolveEffectiveStyleSource(resolution.get(property).candidates.filter(candidate => candidate.currentState))
    const source = winner?.source
    // 只收集当前生效的库规则；普通节点、业务规则和无来源的属性不参与后面的权重比较。
    return source && winner?.specificity &&
      source.target.getAttribute('data-library-source') && source.target.getAttribute('data-zone-selector') &&
      !source.isPageStyle && !source.isComponentStyle && source.sourceSelector === source.selectorPart
      ? [winner.specificity] : []
  })
  // 只处理「库规则生效 → 写入业务规则」：业务地址带页面作用域，或由组件作用域 / CSS Modules 还原。
  if (!librarySpecificities.length || (writeRule.selector === writeRule.runtimeSelector && !isPageScopedSelector(writeRule.runtimeSelector))) return value
  const overriddenByLibrary = librarySpecificities.some(specificity => compare(specificity, writeRule.specificity) > 0)
  return overriddenByLibrary ? `${value} !important` : value
}
