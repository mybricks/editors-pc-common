// @ts-ignore
import { compare } from 'specificity'
import { collectSubjectClassSelectors, isZoneTabNoiseClass } from './build-zone-selectors-from-cssom'
import { calculateSafeSpecificity } from './selector-utils'
import { cssPropertyName, getStyleResolution, resolveEffectiveStyleSource } from './style-property'
import type { StyleResolution, StyleSourceCandidate } from './style-property'
import { resolveZoneFallbackSelector, splitZoneSelectorState, subjectClassNames } from './zone-tab'
import { STYLE_SHORTHANDS, stylePropertyKey } from './style-shorthand-groups'
import { BORDER_KEYS, BORDER_DETAIL_KEYS } from './shorthand-normalizer'
import type { ZoneSourceRule, ZoneTab } from './zone-tab'

export type StyleWriteCandidate = {
  selector: string
  runtimeSelector?: string
  specificity: NonNullable<ReturnType<typeof calculateSafeSpecificity>>
  sourceOrder: number
}

/** 已在文件沙箱源码中确认的 Less :global 声明地址。 */
export type LessWriteSource = {
  selector: string
  lessFile: string
  lessSelector: string
  sourceProperty: string
}

export type StyleWriteTarget = {
  selector: string | null
  source: 'property-winner' | 'inline' | 'computed-highest-selector' | 'classname-fallback'
    | 'current-rule' | 'host-fallback' | 'scoped-state-fallback' | 'unsupported'
  candidates: StyleWriteCandidate[]
  reason: string
}

/** 如 .card .ant-card-body，只在源码确有 .card :global(.ant-card-body) 及原属性时返回地址。 */
export function resolveGlobalSource(target: HTMLElement | null, winner: StyleSourceCandidate | null): LessWriteSource | undefined {
  const source = winner?.source
  if (!target || !source || source.isRuntimeStyle || !winner?.currentState || winner.inline || source.rule.parentRule ||
    target.getAttribute('data-zone-selector') || target.hasAttribute('data-drag-insert')) return
  const classes = /^(\.[\w-]+) (\.[\w-]+)$/.exec(source.sourceSelector)
  const runtime = /(?:^|\s)\.([\w-]+__less--[\w-]+) (\.[\w-]+)$/.exec(source.selectorPart)
  if (!classes || !runtime || classes[2] !== runtime[2]) return
  const owner = target.parentElement?.closest('.' + runtime[1])
  const loc = owner?.closest('[data-loc]')?.getAttribute('data-loc')
  if (!loc) return
  let lessFile: string | undefined
  try { lessFile = JSON.parse(loc)?.files?.less } catch { return }
  // 用打标中的真实路径核对模块类，文件名自带的下划线不能反推为目录。
  if (!lessFile || runtime[1] !== lessFile.replace(/\./g, '__').replace(/\//g, '_') + '--' + classes[1].slice(1)) return
  // 复用组件库已有沙箱：getFiles() 返回 [{ fileName: 'pages/task.module.less', source: 编码后的源码 }]。
  const file = (window as any).__mybricksProjectConfig?.()?.getFiles?.()
    ?.find((file: { fileName: string; source: string }) => file.fileName === lessFile)
  if (!file) return
  const lessSelector = classes[1] + ' :global(' + classes[2] + ')'
  const sourceProperty = stylePropertyKey(winner.property)
  let confirmed = false
  // .card { :global(.ant-card-body) { padding: 24px; } } 或其平铺写法可确认；普通 .card .ant-card-body 不可确认。
  ;(window as any).less?.parse(decodeURIComponent(file.source), { processImports: false }, (error: unknown, root: any) => {
    if (error) return
    const matches = (rule: any, selector: string) => rule.selectors?.some((item: any) => item.toCSS({}).trim() === selector)
    const rules = (root.rules as any[]).flatMap(rule => {
      if (matches(rule, lessSelector)) return [rule]
      if (matches(rule, classes[1])) return rule.rules.filter((child: any) => matches(child, ':global(' + classes[2] + ')'))
      return []
    })
    confirmed = rules.length === 1 && rules[0].rules.some((declaration: any) =>
      declaration.type === 'Declaration' && (typeof declaration.name === 'string'
        ? declaration.name : declaration.name.map((part: any) => part.value).join('')) === cssPropertyName(sourceProperty)
    )
  })
  if (!confirmed) return
  return {
    selector: source.sourceSelector, sourceProperty,
    lessFile, lessSelector,
  }
}

/** 相同特指度按样式表顺序选择；完全相同则保留原顺序。其他属性的 important 不参与。 */
function compareWriteCandidates(a: StyleWriteCandidate, b: StyleWriteCandidate): number {
  return compare(b.specificity, a.specificity) || b.sourceOrder - a.sourceOrder
}

/** 仅供原选址失败后的 Ant 兜底使用，信任源码打标中的 class 顺序。 */
export function collectSourceAntClassNames(target: Element): string[] {
  return (target.getAttribute('data-zone-classnames') || '').split(/[\s,]+/)
    .filter(name => /^ant-[\w-]+$/.test(name))
}

function collectRuleCandidates(
  sources: ZoneSourceRule[], target: HTMLElement, pseudo: string | null, appendState = false,
  sourceAntClasses?: string[]
): StyleWriteCandidate[] {
  const candidates: StyleWriteCandidate[] = []
  sources.forEach(source => {
    // isRuntimeStyle用于判断跳过第三方库自带样式规则
    if (!source.sourceSelector || source.isRuntimeStyle) return
    const state = splitZoneSelectorState(source.selectorPart)
    if (state.pseudo !== (appendState ? null : pseudo)) return
    try {
      // 状态 Tab 不要求鼠标真的 hover；祖先路径和结构条件仍必须匹配。
      if (!target.matches(state.matchSelector)) return
    } catch { return }
    const ownClasses = subjectClassNames(state.subject, target)
    if (sourceAntClasses) {
      // Ant 兜底只接受页面源码规则，主体不能混入未声明的运行时 class。
      if (!source.isPageStyle || !ownClasses.length || !ownClasses.every(name => sourceAntClasses.includes(name))) return
    } else if (!ownClasses.some(name => target.classList.contains(name) && !isZoneTabNoiseClass(name))) return

    // 保留完整源码路径。把 .parent .title 缩成 .title 会改变落盘规则和权重。
    const selector = source.sourceSelector + (appendState ? pseudo || '' : '')
    const runtimeSelector = source.selectorPart + (appendState ? pseudo || '' : '')
    const specificity = calculateSafeSpecificity(runtimeSelector)
    if (!specificity) return
    candidates.push({ selector, runtimeSelector, specificity, sourceOrder: source.sourceOrder })
  })
  return candidates.sort(compareWriteCandidates)
}

/**
 * 从当前元素的匹配规则选默认写入目标。复用 Tab 收集的 CSSOM，不在各面板重新扫描样式表。
 * 现有状态规则优先；新增状态从基础规则选址后追加状态；无匹配规则才使用自身源码 class。
 */
function resolveDefaultWriteTarget(tab: ZoneTab, target: HTMLElement | null, sourceAntClasses?: string[]): StyleWriteTarget {
  // 已有属性先按原来源修改；没有可写声明时才默认新增到祖先联动。
  if (tab.linkedSelector) {
    return { selector: tab.linkedSelector, source: 'current-rule', candidates: [], reason: 'ancestor-state-link-fallback' }
  }
  if (!target) {
    return { selector: null, source: 'unsupported', candidates: [], reason: 'target-unavailable' }
  }
  if (!target.classList?.length && tab.pseudo && !tab.sourceRules.length && tab.baseRules.length &&
    !target.hasAttribute?.('data-drag-insert') && target.getAttribute('data-zone-selector')) {
    // 无自身 class 的结构选择器仍需保留基础规则的源码作用域。
    return {
      selector: resolveZoneFallbackSelector(tab), source: 'scoped-state-fallback',
      candidates: [], reason: 'classless-state-from-base-source-rule',
    }
  }
  if (!target.classList?.length || target.hasAttribute?.('data-drag-insert') ||
    !target.getAttribute('data-zone-selector')) {
    // 无 class/拖入节点继续交给宿主的 JSX inline 或预览路径，不构造新的 Less class。
    return {
      selector: tab.selector || null, source: 'host-fallback', candidates: [],
      reason: 'host-inline-or-preview',
    }
  }

  let candidates = collectRuleCandidates(tab.sourceRules, target, tab.pseudo, false, sourceAntClasses)
  if (!candidates.length && tab.pseudo) {
    candidates = collectRuleCandidates(tab.baseRules, target, tab.pseudo, true, sourceAntClasses)
  }
  if (candidates.length) {
    return {
      selector: candidates[0].selector, source: 'computed-highest-selector', candidates,
      reason: 'specificity-then-source-order',
    }
  }

  const classSelectors = sourceAntClasses?.map(name => `.${name}`) || collectSubjectClassSelectors(target)
  candidates = classSelectors.flatMap(classSelector => {
    const selector = classSelector + (tab.pseudo || '')
    const specificity = calculateSafeSpecificity(selector)
    return specificity ? [{ selector, specificity, sourceOrder: -1 }] : []
  })
  if (candidates.length) {
    return {
      selector: candidates[0].selector, source: 'classname-fallback', candidates,
      reason: 'no-matching-rule-use-first-source-class',
    }
  }
  // 普通规则和普通 class 均不可写时，带源码 Ant class 复用同一套选址，仅重试一次。
  if (!sourceAntClasses) {
    const antClasses = collectSourceAntClassNames(target)
    if (antClasses.length) return resolveDefaultWriteTarget(tab, target, antClasses)
  }
  return {
    selector: null, source: 'unsupported', candidates: [], reason: 'no-writable-classname',
  }
}

/**
 * 写入执行器在提交时创建解析器，同一批属性的默认目标惰性计算一次；winner 每次实时读取，
 * 因此 record() 后的连续编辑和清空无需等待 CSSOM 重编译。
 */
export function createStyleWriteTargetResolver(
  tab: ZoneTab,
  target: HTMLElement | null = tab.target as HTMLElement || null,
  resolution: StyleResolution = getStyleResolution(tab, target)
) {
  let defaultTarget: StyleWriteTarget | undefined
  const getDefaultTarget = () => defaultTarget || (defaultTarget = resolveDefaultWriteTarget(tab, target))
  return (key: string, mode?: 'current-rule'): StyleWriteTarget => {
    if (mode === 'current-rule') {
      // 统一间距要求所有方向落在一个规则；合并 Tab 后这个规则也由权重决定。
      const current = getDefaultTarget()
      return {
        ...current, source: current.selector ? 'current-rule' : current.source,
        reason: `explicit-current-rule:${current.reason}`,
      }
    }
    // unset 与数值混用时 CSSOM 无法合成 inline 简写；先看单边来源，
    // 避免把 class 中的后备简写误当成统一配置的写入目标。
    if (key === 'borderRadius' || key === 'margin' || key === 'padding' || BORDER_KEYS.includes(key)) {
      const relatedKeys = BORDER_KEYS.includes(key) ? BORDER_DETAIL_KEYS : STYLE_SHORTHANDS[cssPropertyName(key)]
      const sides = relatedKeys
        .map(property => resolution.get(property).winner)
        .filter(candidate => candidate?.currentState)
      // 当前状态至少有一项，且这些项都写在元素上、来源标记也相同，才共用这个修改目标。
      // 预览用记录的选择器，JSX style 仍用 inline；来源不同就继续往下判断。
      if (sides.length && sides.every(candidate => candidate!.inline && candidate!.label === sides[0]!.label)) {
        return { selector: sides[0]!.label, source: 'inline', candidates: [], reason: 'existing-inline-sides' }
      }
    }
    const property = resolution.get(key)
    // 基础态 inline 可能遮住已有状态声明，仍应更新该状态原有的来源。
    const winner = tab.pseudo
      ? resolveEffectiveStyleSource(property.candidates.filter(candidate => candidate.currentState))
      : property.winner
    // 这里如果判定为第三方组件自身样式，找到该组件对应的classname去进行样式修改，而不是找Antd的样式规则
    if (winner?.source?.isRuntimeStyle) return getDefaultTarget()
    if (winner?.currentState && !winner.inline && winner.source?.isPageStyle === false) {
      const fallback = getDefaultTarget()
      // 仅修复已有属性来源被丢弃、退化为 class 兜底的情况。
      if (fallback.source !== 'classname-fallback') {
        return fallback
      }
    }
    if (winner?.currentState && winner.label) {
      return {
        selector: winner.label, source: winner.inline ? 'inline' : 'property-winner',
        candidates: [], reason: 'existing-property-declaration',
      }
    }
    if (winner?.currentState) {
      return { selector: null, source: 'unsupported', candidates: [], reason: 'winner-selector-unavailable' }
    }
    return getDefaultTarget()
  }
}
