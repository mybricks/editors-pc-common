// @ts-ignore
import { compare } from 'specificity'

import {
  isComponentScopedSelector,
  getLibraryTagScope,
  isPageScopedSelector,
  resolveCssomSourceSelector,
} from './build-zone-selectors-from-cssom'
import { elMatchesSelectorTail } from './css-modules-match'
import { mergeObjectKeys, parseToStyleData, toLine } from './css-code-codec'
import { cssPropertyName, getStyleResolution, resolveEffectiveStyleSource } from './style-property'
import { getShorthandFamily, stylePropertyKey } from './style-shorthand-groups'
import { createCascadeResolver } from './cascade-winner'
import { getDocument } from './dom'
import { calculateSafeSpecificity, splitTopLevelSelectors } from './selector-utils'
import { isStatePreviewStyleSheet } from './state-preview-tag'
import lang from '../index.i18n'
import type { getEffectedCssPropertyAndOptions } from './get-effected-css'

export type ZoneSourceRule = {
  rule: CSSStyleRule
  /** CSSOM 中的运行时 selector，用于 matches 和特指度计算。 */
  selectorPart: string
  /** 剥除平台作用域并还原 CSS Modules 后的 selector，用于 Less 写回。 */
  sourceSelector: string
  sourceOrder: number
  target: Element
  /** 是否来自 data-desn-page 页面源码作用域（AI 页面 Less）。 */
  isPageStyle: boolean
  /** 是否带当前组件作用域；部分业务 Less 只有组件前缀，没有 data-desn-page。 */
  isComponentStyle?: boolean
  /** 标记当前组件 Less 样式表里的条件规则。外部样式也可能带有相同的组件前缀，仅凭 isComponentStyle 无法确认来源。 */
  isCompiledLess?: boolean
  /** 补收的第三方状态：可以读取和预览，不能直接改写或删除原规则。 */
  isRuntimeStyle?: boolean
  /** 联动规则的运行时触发祖先，保留 Hover 的原始位置。 */
  ancestorStateSelector?: string
}

export type EffectiveStyleValue = {
  value?: unknown
  computedValue?: string
  /**
   * 浏览器标准化后的常规态 CSS 声明值，保留了 currentColor、var() 等声明语义。
   * 例如 .btn { color: red; border: 1px solid currentColor; } 的边框显示为红色，
   * borderTopColor.defaultDeclaration 仍为 "currentcolor"，表示边框色会随文字色变化。
   */
  defaultDeclaration?: string
  type: 'inline' | 'stylesheet' | 'computed'
  sourceSelector?: string
  selectorPart?: string
  sourceOrder?: number
  important?: boolean
}

export type ZoneTab = {
  selector: string
  /** 合并前参与当前状态 Tab 的基础 selector，用于影响区域统计。 */
  affectedSelectors?: string[]
  baseSelector: string
  pseudo: string | null
  sourceRules: ZoneSourceRule[]
  baseRules: ZoneSourceRule[]
  target?: Element
  label?: string
  effectiveStyle?: Record<string, EffectiveStyleValue>
  /** 与 effectiveStyle 同次求解的完整 CSS 值及面板来源，供默认配置直接复用。 */
  effectedCssResult?: ReturnType<typeof getEffectedCssPropertyAndOptions>
  /** 是否由右侧新增状态按钮临时添加。 */
  isAdded?: boolean
  /** 本次联动新增属性的默认源码规则；不改变展示 Tab 的 selector。 */
  linkedSelector?: string
  ancestorStateLink?: { ancestorDepth: number; selector: string; pseudo: AncestorLinkPseudo }
  linkedRules?: ZoneSourceRule[]
  /** 批量回显忽略当前元素的单独规则，供 CSSOM 重编译后继续过滤。 */
  excludedSourceSelectors?: readonly string[]
  excludedRules?: readonly CSSStyleRule[]
  excludedStyleKeys?: readonly string[]
}

/** 合并这些来源的声明字段及简写相关字段，供规则删除和回显排除共用。 */
export function collectZoneSourceStyleKeys(sources: readonly ZoneSourceRule[]): string[] {
  return Array.from(new Set(sources.flatMap(source =>
    mergeObjectKeys(
      parseToStyleData(source.rule.style.cssText || '', 'element'),
      Array.from({ length: source.rule.style.length }, (_, index) =>
        stylePropertyKey(source.rule.style.item(index))
      )
    ).flatMap(key => getShorthandFamily(cssPropertyName(key)).map(stylePropertyKey))
  )))
}

/** 批量面板只读取公共规则；单独规则依然留在 CSSOM 中作用于当前节点。 */
export function excludeSoloSources(tab: ZoneTab, soloSelectors: readonly string[]): ZoneTab {
  if (!soloSelectors.length) return tab
  const excluded = new Set(soloSelectors)
  const sourceRules = tab.sourceRules.filter(source => !excluded.has(source.sourceSelector))
  const baseRules = tab.baseRules.filter(source => !excluded.has(source.sourceSelector))
  if (sourceRules.length === tab.sourceRules.length && baseRules.length === tab.baseRules.length) return tab
  const removed = [...tab.sourceRules, ...tab.baseRules].filter(source => excluded.has(source.sourceSelector))
  const excludedRules = Array.from(new Set(removed.map(source => source.rule)))
  const excludedStyleKeys = collectZoneSourceStyleKeys(removed)
  // 来源改变后不能沿用原求解缓存，否则初始化会把旧缓存与空回显一起使用。
  return { ...tab, sourceRules, baseRules, effectiveStyle: {}, effectedCssResult: undefined,
    excludedSourceSelectors: soloSelectors, excludedRules, excludedStyleKeys }
}

/** CSSOM 更新后，同步批量视图的规则与排除元数据，避免保留旧 CSSRule 引用。 */
export function refreshZoneTabSources(tab: ZoneTab, current: ZoneTab): void {
  const refreshed = tab.excludedSourceSelectors
    ? excludeSoloSources(current, tab.excludedSourceSelectors)
    : current
  tab.sourceRules = refreshed.sourceRules
  tab.baseRules = refreshed.baseRules
  if (tab.excludedSourceSelectors) {
    tab.excludedRules = refreshed.excludedRules ?? []
    // 规则已从 CSSOM 删除后不能再从旧 CSSRule 反推字段，保留原排除结果。
    tab.excludedStyleKeys = Array.from(new Set([
      ...(tab.excludedStyleKeys ?? []), ...(refreshed.excludedStyleKeys ?? []),
    ]))
  }
}

export type ZoneDeletionTarget = {
  selector: string
  /** 传给删除 side-channel 的样式 key；gap 简写时为 gap。 */
  property: string
}

/**
 * 返回与 ZoneTab 回显一致的来源规则顺序。
 *
 * 伪类 tab 需要把基础态和状态态规则合在一起；普通 tab 只使用自己的
 * sourceRules。这里保留 selectorPart 而不是只返回 CSSStyleRule，供回显侧
 * 按运行时完整 selector 计算特指度；Less 写回使用单独的 sourceSelector。
 */
export function getOrderedZoneSourceRules(tab: ZoneTab): ZoneSourceRule[] {
  const candidates = tab.pseudo
    ? [...tab.baseRules, ...tab.sourceRules]
    : tab.sourceRules

  return candidates
    .filter((item, index, all) => all.findIndex((candidate) =>
      candidate.rule === item.rule && candidate.selectorPart === item.selectorPart
    ) === index)
    .sort((a, b) => {
      const aImportant = a.rule.style.cssText.includes('!important') ? 1 : 0
      const bImportant = b.rule.style.cssText.includes('!important') ? 1 : 0
      if (aImportant !== bImportant) return aImportant - bImportant

      const aSpec = calculateSafeSpecificity(a.selectorPart, a.target as HTMLElement)
      const bSpec = calculateSafeSpecificity(b.selectorPart, b.target as HTMLElement)
      if (aSpec && bSpec) {
        const bySpec = compare(aSpec, bSpec)
        if (bySpec !== 0) return bySpec
      }
      return a.sourceOrder - b.sourceOrder
    })
}

function readStyleProperty(source: ZoneSourceRule, property: string): string {
  try {
    return source.rule.style.getPropertyValue(property).trim()
  } catch {
    return ''
  }
}

/**
 * 从规则列表中找出某个 CSS 属性真正的「级联赢家」规则。
 *
 * 判断优先级的顺序：!important > 选择器特指度 > 规则在样式表中的出现顺序（越靠后越优先）。
 *
 * 关键：!important 必须按属性维度判断，而不能看整条规则的 cssText。
 *
 * 反例（会出错的写法）：
 *   .ccOtherPropImportant { color: #1570ef; background: #eff8ff !important; }
 *   .ccScope .ccColorSpecificWinner { color: #067647; }  ← 特指度更高
 *
 *   如果用 cssText.includes('!important') 判断，.ccOtherPropImportant 整条规则
 *   会被当成 important 而排在最后，color 的 winner 就会错误指向它。
 *   但实际上只有 background 有 !important，color 没有，
 *   color 的 winner 应该是特指度更高的 .ccScope .ccColorSpecificWinner。
 *
 *   正确做法是用 rule.style.getPropertyPriority('color') 单独判断 color 是否 important。
 */
function findCascadeWinner(
  candidates: ZoneSourceRule[],
  properties: string[]
): ZoneSourceRule | undefined {
  const declaring = candidates.filter((source) =>
    properties.some((prop) => readStyleProperty(source, prop))
  )
  if (!declaring.length) return undefined

  return declaring.reduce((winner, current) => {
    const winImportant = properties.some(
      (prop) => winner.rule.style.getPropertyPriority(prop) === 'important'
    )
    const curImportant = properties.some(
      (prop) => current.rule.style.getPropertyPriority(prop) === 'important'
    )
    if (winImportant !== curImportant) return curImportant ? current : winner

    const winSpec = calculateSafeSpecificity(winner.selectorPart, winner.target as HTMLElement)
    const curSpec = calculateSafeSpecificity(current.selectorPart, current.target as HTMLElement)
    if (winSpec && curSpec) {
      const bySpec = compare(winSpec, curSpec)
      if (bySpec !== 0) return bySpec > 0 ? winner : current
    }
    return current.sourceOrder >= winner.sourceOrder ? current : winner
  })
}

function findStyleSource(tab: ZoneTab, styleKey: string): ZoneSourceRule | undefined {
  const property = toLine(styleKey)
  const fallbackProperties = PROPERTY_FALLBACKS[styleKey] || []
  // getOrderedZoneSourceRules 负责去重；cascade 排序由 findCascadeWinner 按属性级重算
  const deduped = getOrderedZoneSourceRules(tab)
  return findCascadeWinner(deduped, [property]) ?? findCascadeWinner(deduped, fallbackProperties)
}

/**
 * 当属性值为 unset 时，浏览器会将其 computedValue 还原为 initial，
 * 对于 flex 等不可继承属性会得到 "0 1 auto" 这样的初始值，容易产生误导。
 * 白名单中的属性若值为 unset，跳过 computedValue 的计算。
 */
const SKIP_COMPUTED_VALUE_WHEN_UNSET = new Set(['flex'])

function readInheritedColorWithoutHover(target: HTMLElement): string | undefined {
  let ancestor = target.parentElement
  while (ancestor) {
    const resolver = createCascadeResolver(ancestor)
    const defaultWinner = resolver('color', 'default')
    const hoverWinner = resolver('color', 'hover')
    if (hoverWinner && !defaultWinner) {
      ancestor = ancestor.parentElement
      continue
    }
    return defaultWinner?.value || window.getComputedStyle(ancestor).getPropertyValue('color').trim() || undefined
  }
  return undefined
}

/** 状态面板只展示该状态的声明；基础态和内联仍留在解析器中供写入、清空判断。 */
export function buildZoneStateStyle(
  tab: ZoneTab,
  keys: string[],
  target: HTMLElement | null,
): Record<string, EffectiveStyleValue> {
  const resolution = getStyleResolution(tab, target)
  const result: Record<string, EffectiveStyleValue> = {}
  keys.forEach(key => {
    const candidate = resolveEffectiveStyleSource(
      resolution.get(key).candidates.filter(source => source.currentState)
    )
    if (!candidate) return
    result[key] = {
      value: candidate.value,
      type: 'stylesheet',
      sourceSelector: candidate.label,
      selectorPart: candidate.source?.selectorPart,
      sourceOrder: candidate.sourceOrder,
      important: candidate.important,
    }
  })
  return result
}

/** 常规态保留生效值回显；伪类/伪元素仅回显当前状态配置。 */
export function buildZoneEffectiveStyle(
  tab: ZoneTab,
  styleValues: Record<string, unknown>,
  target?: Element | null,
): Record<string, EffectiveStyleValue> {
  if (tab.pseudo) {
    return buildZoneStateStyle(tab, Object.keys(styleValues), target instanceof HTMLElement ? target : null)
  }
  const result: Record<string, EffectiveStyleValue> = {}
  const computedStyle = target ? window.getComputedStyle(target) : null
  // 复用属性索引，后面用它补齐浏览器读不到的边框分项及来源。
  const resolution = getStyleResolution(tab, target instanceof HTMLElement ? target : null)
  const cascadeResolver = target instanceof HTMLElement && !tab.pseudo
    ? createCascadeResolver(target)
    : null
  Object.entries(styleValues).forEach(([styleKey, value]) => {
    if (value == null || String(value).trim() === '') return
    let effectiveValue: unknown = value
    let hasEffectiveValue = true
    const source = findStyleSource(tab, styleKey)
    const cssProperty = toLine(styleKey)
    // SVGElement 与 HTMLElement 都有 style
    const inlineStyle = target instanceof HTMLElement || target instanceof SVGElement ? target.style : null
    const inlineValue = inlineStyle?.getPropertyValue(cssProperty).trim()
    const stylesheetImportant = !!source && source.rule.style.getPropertyPriority(cssProperty) === 'important'
    const inlineWins = !!inlineValue && !stylesheetImportant
    const skipComputedValue = SKIP_COMPUTED_VALUE_WHEN_UNSET.has(cssProperty) && String(value).trim() === 'unset'
    let computedValue = skipComputedValue
      ? undefined
      : (computedStyle?.getPropertyValue(cssProperty).trim() || undefined)
    // !cascadeResolver('color', 'default')用于判断这个元素自己有没有常规态颜色声明
    if (!skipComputedValue && cascadeResolver && !inlineValue && cssProperty === 'color' && !source &&
      !cascadeResolver('color', 'default')) {
      // 例如 th 的颜色规则没归到 Tab，但元素自身仍有常规态 color 声明。
      // 新增扫描确认也没有自身声明时才读父级，避免覆盖浏览器已算对的颜色。
      const inheritedColor = readInheritedColorWithoutHover(target as HTMLElement)
      if (inheritedColor) {
        hasEffectiveValue = false
        computedValue = inheritedColor
      }
    }
    // 后面组装属性结果时还要用这条声明。没有命中常规规则时保持 undefined，避免把计算色当成声明。
    let defaultWinnerValue: string | undefined
    if (!skipComputedValue && cascadeResolver && !inlineValue) {
      const defaultWinner = cascadeResolver(cssProperty, 'default')
      // 例如 .btn 只写了 border-color: currentColor，没有 :hover 规则也要记下 currentColor。
      defaultWinnerValue = defaultWinner?.value
      const hoverWinner = cascadeResolver(cssProperty, 'hover')
      if (hoverWinner) {
        // 点击元素时 getComputedStyle 可能仍混入 :hover；默认态只使用常规级联结果。
        if (!defaultWinner && !source) {
          hasEffectiveValue = false
          if (cssProperty !== 'color') computedValue = undefined
        } else {
          // 默认规则含 CSS 变量时，规则原文可能是 `rgb(var(--primary-default))`。
          // 浏览器已经算出具体颜色就保留该结果，避免 hover 防污染逻辑把它覆盖回原文。
          if (defaultWinnerValue?.includes('var(')) {
            const resolvedComputedValue = computedStyle?.getPropertyValue(cssProperty).trim()
            computedValue = resolvedComputedValue && !resolvedComputedValue.includes('var(')
              ? resolvedComputedValue
              : defaultWinnerValue
          } else {
            computedValue = defaultWinnerValue
          }
          // 例如常规态写 background: var(--bg)，hover 写红色渐变；点击时红色可能被读进面板。
          // 常规态这条来源规则的背景图已确定是 none，就把面板实际使用的值也改回 none，底色不动。
          // 若 none 来自其他规则，不覆盖当前规则自己的图片或渐变，保持原有回显。
          if (cssProperty === 'background-image' && defaultWinner?.value === 'none' &&
            defaultWinner.rule === source?.rule) {
            effectiveValue = defaultWinner.value
          }
        }
      }
    }
    // 边框分项和圆角读不到时，从属性索引取简写拆出的原值和来源。
    // 例如 border-radius: var(--radius-large) 的四角声明为空，不能把它们标成计算值，
    // 否则单独编辑会只显示变量字符串，并隐藏清除按钮。
    const resolvedBorder = /^border-(?:(?:top|right|bottom|left)-(?:width|style|color)|(?:top|bottom)-(?:left|right)-radius)$/.test(cssProperty)
      ? resolution.get(styleKey).winner
      : null
    let borderWinner: typeof resolvedBorder = null
    // 2. 确认值来自简写，且原规则或内联样式确实读不到该分项，才采用补值。
    if (resolvedBorder && resolvedBorder.property !== cssProperty) {
      const declaration = resolvedBorder.inline ? inlineStyle : resolvedBorder.source?.rule.style
      if (!declaration?.getPropertyValue(cssProperty)) borderWinner = resolvedBorder
    }
    // 3. 补值保留原声明值和来源，计算值仅供预览；不需要补值的属性沿用原回显逻辑。
    result[styleKey] = borderWinner ? {
      value: borderWinner.value,
      computedValue,
      type: borderWinner.inline ? 'inline' : 'stylesheet',
      sourceSelector: borderWinner.inline ? undefined : borderWinner.label,
      selectorPart: borderWinner.inline ? 'inline' : borderWinner.source?.selectorPart,
      sourceOrder: borderWinner.inline ? undefined : borderWinner.sourceOrder,
      important: borderWinner.important || undefined,
    } : {
      ...(hasEffectiveValue ? { value: effectiveValue } : {}),
      computedValue,
      // 把这次级联已查到的声明一起传给面板，避免面板重扫样式表，也保留原有的 value 和 computedValue。
      defaultDeclaration: defaultWinnerValue,
      type: source ? (inlineWins ? 'inline' : 'stylesheet') : (inlineValue ? 'inline' : 'computed'),
      sourceSelector: inlineWins ? undefined : source?.sourceSelector,
      selectorPart: inlineWins ? 'inline' : source?.selectorPart,
      sourceOrder: inlineWins ? undefined : source?.sourceOrder,
      important: inlineWins
        ? inlineStyle?.getPropertyPriority(cssProperty) === 'important'
        : stylesheetImportant || undefined,
    }
  })
  return result
}

const PSEUDO_TAIL_RE = /(:{1,2}[a-zA-Z\-]+(?:\([^)]*\))?)$/

function shortenClassLabel(rawLabel: string): string {
  const classes = rawLabel.split('.')
  const hashedClasses = classes.filter((cls) => cls.includes('--'))
  return hashedClasses.length > 0
    ? hashedClasses.map((cls) => cls.slice(cls.lastIndexOf('--') + 2)).join('.')
    : rawLabel
}

function getPseudoLabel(pseudo: string): string {
  const pseudoLabels: Record<string, string> = {
    ':hover': lang.hoverState,
    ':active': lang.activeState,
    ':focus': lang.focusState,
    ':focus-visible': lang.focusVisibleState,
    ':focus-within': lang.focusWithinState,
    ':disabled': lang.disabledState,
    '::before': lang.beforePseudo,
    '::after': lang.afterPseudo,
    '::placeholder': lang.placeholderPseudo,
  }
  const pseudoLabel = pseudoLabels[pseudo] || pseudo
  return pseudoLabel
}

function getZoneTabLabel(selector: string): string {
  const parts = selector.trim().split(/\s+/)
  const lastPart = parts[parts.length - 1] || ''
  const pseudoMatch = lastPart.match(PSEUDO_TAIL_RE)
  if (pseudoMatch) return getPseudoLabel(pseudoMatch[1])
  return lang.commonTab
}

function getDisambiguatedBaseLabel(selector: string): string {
  const parts = selector.trim().split(/\s+/)
  const lastPart = parts[parts.length - 1] || ''
  const self = getZoneTabLabel(lastPart)
  if (parts.length < 2) return self
  const parent = shortenClassLabel(parts[parts.length - 2].replace(/^\./, ''))
  return parent ? `${parent} ${self}` : self
}

function isPseudoSelector(selector: string): boolean {
  const lastPart = selector.trim().split(/\s+/).pop() || ''
  return PSEUDO_TAIL_RE.test(lastPart)
}

/** 生成与 zoneTabs 顺序一致的展示名称。 */
export function getZoneTabLabels(selectors: string[]): string[] {
  const labels = selectors.map(getZoneTabLabel)
  const counts = new Map<string, number>()
  labels.forEach((label) => counts.set(label, (counts.get(label) ?? 0) + 1))

  return selectors.map((selector, index) => {
    if (isPseudoSelector(selector)) return labels[index]
    if (!isPseudoSelector(selector) && (counts.get(labels[index]) ?? 0) > 1) {
      return getDisambiguatedBaseLabel(selector)
    }
    return labels[index]
  })
}

export function mergeZoneTabsByState(tabs: ZoneTab[]): ZoneTab[] {
  const merged = new Map<string, ZoneTab>()
  const mergeRules = (target: ZoneSourceRule[], incoming: ZoneSourceRule[]) => {
    incoming.forEach((rule) => {
      if (!target.some((item) => item.rule === rule.rule && item.selectorPart === rule.selectorPart)) {
        target.push(rule)
      }
    })
  }

  tabs.forEach((tab) => {
    const stateKey = tab.pseudo || '__base__'
    const existing = merged.get(stateKey)
    if (!existing) {
      merged.set(stateKey, {
        ...tab,
        affectedSelectors: Array.from(new Set(tab.affectedSelectors ?? [tab.selector])),
        sourceRules: tab.sourceRules.slice(),
        baseRules: tab.baseRules.slice(),
        effectiveStyle: {},
      })
      return
    }

    mergeRules(existing.sourceRules, tab.sourceRules)
    mergeRules(existing.baseRules, tab.baseRules)
    existing.affectedSelectors = Array.from(new Set([
      ...(existing.affectedSelectors ?? [existing.selector]),
      ...(tab.affectedSelectors ?? [tab.selector]),
    ]))
  })

  return Array.from(merged.values())
}

const PROPERTY_FALLBACKS: Record<string, string[]> = {
  backgroundColor: ['background'],
  backgroundImage: ['background'],
  fontSize: ['font'],
  borderRadius: [
    'border-top-left-radius',
    'border-top-right-radius',
    'border-bottom-right-radius',
    'border-bottom-left-radius',
  ],
}

/** 兼容旧调用点，实际来源只由公共解析器决定。 */
export function resolveZonePropertySource(tab: ZoneTab, key: string): ZoneSourceRule | undefined {
  return getStyleResolution(tab).get(key).winner?.source
}

export function resolveZonePropertySelector(tab: ZoneTab, key: string): string | undefined {
  const winner = getStyleResolution(tab).get(key).winner
  return winner?.currentState ? winner.label || undefined : undefined
}

export function resolveZoneDeletionTarget(tab: ZoneTab, key: string): ZoneDeletionTarget | undefined {
  const winner = getStyleResolution(tab).get(key).winner
  if (!winner?.currentState || !winner.label || winner.source?.isRuntimeStyle) return undefined
  return { selector: winner.label, property: winner.property === 'gap' ? 'gap' : key }
}

export function resolveZoneFallbackSelector(tab: ZoneTab): string {
  // 新增伪类 Tab 尚无状态规则时，沿用基础规则的完整源码选择器和作用域。
  if (tab.pseudo && tab.baseRules.length) {
    const lastBase = tab.baseRules[tab.baseRules.length - 1]
    if (lastBase?.sourceSelector) return `${lastBase.sourceSelector}${tab.pseudo}`
  }
  return tab.selector
}

/**
 * 这些伪类用于限制选择器匹配范围，本身不生成独立的编辑状态 Tab。
 * 其他顶层单冒号 token 都按伪类拆出，避免新增结构伪类时再次混入常规态。
 */
const MATCH_ONLY_PSEUDO_CLASSES = new Set([
  'not', 'is', 'where',
  'host', 'host-context', 'slotted', 'scope',
  'nth-child', 'nth-last-child', 'nth-of-type', 'nth-last-of-type',
  'first-child', 'last-child', 'only-child',
  'first-of-type', 'last-of-type', 'only-of-type', 'empty',
])

/**
 * 这些伪类既要参与目标元素匹配，也要作为可编辑状态展示。
 * :has(...) 的关系条件不能从 matchSelector 中移除，否则会把不满足
 * :has(...) 的元素也误认为命中了这条状态规则。
 */
const DUAL_ROLE_PSEUDO_CLASSES = new Set(['has'])

const LEGACY_PSEUDO_ELEMENTS = new Set([
  'before', 'after', 'first-line', 'first-letter',
])

/** 只在括号、属性和引号之外分段，避免 :not(...) / :where(...) 内的空格变成祖先路径。 */
export function selectorSubjectStart(selector: string): number {
  let depth = 0
  let quote = ''
  let start = 0
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]
    if (ch === '\\') { i++; continue }
    if (quote) { if (ch === quote) quote = ''; continue }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth--
    else if (depth === 0 && /[\s>+~]/.test(ch)) start = i + 1
  }
  return start
}

function balancedEnd(text: string, start: number): number {
  const close = text[start] === '(' ? ')' : ']'
  let depth = 1
  let quote = ''
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\') { i++; continue }
    if (quote) { if (ch === quote) quote = ''; continue }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === text[start]) depth++
    else if (ch === close && --depth === 0) return i + 1
  }
  return text.length
}

/**
 * 拆出当前主体的伪类状态；匹配条件仍保留给 matches 校验。
 * :has(...) 同时写入 pseudo 和 matchSelector，因此既能生成 Tab，
 * 又不会丢失它本身的关系匹配条件。
 */
export function splitZoneSelectorState(selector: string) {
  const start = selectorSubjectStart(selector)
  const subject = selector.slice(start)
  let matchSubject = ''
  let pseudo = ''
  for (let i = 0; i < subject.length;) {
    if (subject[i] === '[') {
      const end = balancedEnd(subject, i)
      matchSubject += subject.slice(i, end); i = end; continue
    }
    const token = subject.slice(i).match(/^(:{1,2})([\w-]+)/)
    if (!token) { matchSubject += subject[i++]; continue }
    let end = i + token[0].length
    if (subject[end] === '(') end = balancedEnd(subject, end)
    const name = token[2].toLowerCase()
    const isElement = token[1] === '::' || LEGACY_PSEUDO_ELEMENTS.has(name)
    const isMatchOnlyPseudoClass = token[1] === ':' && MATCH_ONLY_PSEUDO_CLASSES.has(name)
    const isDualRolePseudoClass = token[1] === ':' && DUAL_ROLE_PSEUDO_CLASSES.has(name)
    const tokenText = isElement
      ? '::' + subject.slice(i + token[1].length, end)
      : subject.slice(i, end)

    if (isElement || !isMatchOnlyPseudoClass || isDualRolePseudoClass) {
      pseudo += tokenText
    }
    if (!isElement && (isMatchOnlyPseudoClass || isDualRolePseudoClass)) {
      matchSubject += subject.slice(i, end)
    }
    i = end
  }
  return {
    pseudo: pseudo || null,
    matchSelector: selector.slice(0, start) + (matchSubject || '*'),
    subject: matchSubject,
  }
}

export const ANCESTOR_LINK_PSEUDOS = [':hover', ':focus', ':active', ':disabled'] as const
export type AncestorLinkPseudo = typeof ANCESTOR_LINK_PSEUDOS[number]
// 判断是否存在于联动变体白名单
export function isAncestorLinkPseudo(pseudo: string): pseudo is AncestorLinkPseudo {
  return ANCESTOR_LINK_PSEUDOS.some(state => state === pseudo)
}

// 常规态用它排除祖先状态的写入来源；includeAncestorState 开启时仍用于父子联动。
// 拆分状态：:hover 和 用于匹配结构的 selector：.statItem .statValue
export function splitAncestorState(selector: string) {
  const state = splitZoneSelectorState(selector)
  if (state.pseudo) return null
  const start = selectorSubjectStart(selector)
  const prefix = selector.slice(0, start)
  let stateAt = -1
  let pseudo: AncestorLinkPseudo | null = null
  let depth = 0
  let quote = ''
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]
    if (ch === '\\') { i++; continue }
    if (quote) { if (ch === quote) quote = ''; continue }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth--
    else if (depth === 0 && ch === ':') {
      const token = selector.slice(i).match(/^:(hover|focus|active|disabled)(?![\w-(])/)
      if (!token) continue
      // 只收单个正向祖先状态，不扩展祖先与主体的联合状态。
      if (stateAt >= 0 || i >= start) return null
      stateAt = i
      pseudo = token[0] as AncestorLinkPseudo
    }
  }
  if (stateAt < 0 || !pseudo || /[+~]/.test(prefix.slice(stateAt))) return null
  const ancestorEnd = stateAt + pseudo.length
  const ancestorStateSelector = prefix.slice(0, stateAt) + prefix.slice(ancestorEnd).split(/[\s>]/)[0]
  return { ...state, pseudo,
    matchSelector: selector.slice(0, stateAt) + selector.slice(ancestorEnd),
    ancestorStateSelector: ancestorStateSelector.trim() }
}
/** 主体的正向 class，不把祖先、:not(.selected)、:has(.child) 当作自身 class。 */
export function subjectClassNames(subject: string, el: Element): string[] {
  const result = new Set<string>()
  for (let i = 0; i < subject.length;) {
    if (subject[i] === '[') { i = balancedEnd(subject, i); continue }
    const fn = subject.slice(i).match(/^:([\w-]+)\(/)
    if (fn) {
      const open = i + fn[0].length - 1
      const end = balancedEnd(subject, open)
      if (fn[1] === 'is' || fn[1] === 'where') {
        for (const part of splitTopLevelSelectors(subject.slice(open + 1, end - 1))) {
          try {
            if (el.matches(part)) {
              subjectClassNames(part.slice(selectorSubjectStart(part)), el).forEach(c => result.add(c))
            }
          } catch {}
        }
      }
      i = end; continue
    }
    const cls = subject.slice(i).match(/^\.([a-zA-Z_][a-zA-Z0-9_-]*)/)
    if (cls) { result.add(cls[1]); i += cls[0].length } else { i++ }
  }
  return Array.from(result)
}

/** 一次扫描共用于 tab 和回显；只递归可在当前环境验证的条件规则。 */
export function collectZoneStyleRules(root: Document | ShadowRoot = getDocument()): Array<{ rule: CSSStyleRule; sourceOrder: number }> {
  const result: Array<{ rule: CSSStyleRule; sourceOrder: number }> = []
  const sheets = new Set<CSSStyleSheet>()
  const styleNodes = Array.from(root.querySelectorAll('style, link[rel="stylesheet"]'))
  styleNodes.forEach((node) => {
    const sheet = (node as HTMLStyleElement).sheet
    if (sheet) sheets.add(sheet as CSSStyleSheet)
  })
  const adoptedStyleSheets = Array.from((root as any).adoptedStyleSheets || []) as CSSStyleSheet[]
  adoptedStyleSheets.forEach(sheet => {
    // 预览样式表不是真实样式，跳过
    if (!isStatePreviewStyleSheet(sheet)) sheets.add(sheet)
  })
  const sheetsToScan = Array.from(sheets)
  const visit = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if ((rule as CSSStyleRule).selectorText) {
        result.push({ rule: rule as CSSStyleRule, sourceOrder: result.length })
      } else if (rule.type === CSSRule.MEDIA_RULE) {
        const media = rule as CSSMediaRule
        if (window.matchMedia(media.conditionText).matches) visit(media.cssRules)
      } else if (rule.type === CSSRule.SUPPORTS_RULE) {
        const supports = rule as CSSSupportsRule
        if (CSS.supports(supports.conditionText)) visit(supports.cssRules)
      }
    }
  }
  for (const sheet of sheetsToScan) {
    try {
      const mediaText = sheet.media?.mediaText || ''
      const mediaMatches = !mediaText || window.matchMedia(mediaText).matches
      if (sheet.disabled || !mediaMatches) {
        continue
      }
      visit(sheet.cssRules)
    } catch { /* 跨域样式表不可读取。 */ }
  }
  return result
}

function classTokens(selector: string): string[] {
  return (selector.match(/\.([a-zA-Z_][a-zA-Z0-9_-]*)/g) || []).map((token) => token.slice(1))
}

/**
 * 将 CSSOM 中真正命中的规则挂到已经筛选出的 tab 上。
 * tab 仍使用简化 selector 展示，但 sourceRules 保留原始分支，供回显和写回使用。
 */
export function collectZoneTabs(
  elements: Element[],
  baseSelectors: string[],
  comId?: string,
  options: { baseOnly?: boolean; includeAncestorState?: boolean; cssomRules?: ReturnType<typeof collectZoneStyleRules> } = {}
): ZoneTab[] {
  const tabs = new Map<string, ZoneTab>()
  for (const baseSelector of baseSelectors) {
    tabs.set(baseSelector, {
      selector: baseSelector,
      baseSelector,
      pseudo: null,
      sourceRules: [],
      baseRules: [],
      target: elements[0],
      effectiveStyle: {},
    })
  }
  if (!elements.length || !baseSelectors.length) return Array.from(tabs.values())
  // 每个基础 selector 的 class token 在本次调用中不变，提前解析一次，
  // 避免原 belongsToBase 在每条规则、每个候选基础 selector 上重复执行正则。
  // map 保留 baseSelectors 的顺序，后续 find 仍选择第一个命中的 Tab，不改变归属优先级。
  const bases = baseSelectors.map(selector => ({ selector, classes: classTokens(selector) }))
  // 三方组件内部的 .dataTable .ant-table-thead > tr > th 以标签结尾，不能按主体 class 归属。
  const innerPaths = baseSelectors.filter(selector => getLibraryTagScope(elements[0], selector))
  // 仅常规模式提前按类名过滤，且要求每条基础选择器都带 class。
  // 没有 class 也可能影响元素，如 div span；这种情况不能因缺少类名丢掉有效规则，仍走原匹配。
  const canPrefilter = !!options.baseOnly && bases.every(base => base.classes.length > 0)
  const baseClassNames = canPrefilter ? Array.from(new Set(bases.flatMap(base => base.classes))) : []
  // key 是实际传给 matches 的 selector，value 是首个命中元素的下标；-1 表示全部未命中。
  // 缓存只活在本次同步调用内：下一次调用会重新匹配，避免 DOM / CSSOM 更新后读到旧结果。
  const targetIndices = new Map<string, number>()
  // 沿用原 CSSOM 收集流程及 sourceOrder；调用方可传入同次同步刷新读取的列表，下一次仍重新读取。
  const cssomRules = options.cssomRules ?? collectZoneStyleRules()

  for (const { rule, sourceOrder } of cssomRules) {
    // 不能要求 selectorText 必须包含 comId：组件样式编译后可能只保留
    // CSS Modules class（如 .siderContent___hash .ant-menu-item:hover）。
    // 后面的 Element.matches(state.matchSelector) 已经用当前目标 DOM 做了
    // 完整祖先路径校验，可以同时避免把不适用于当前元素的规则收进来。
    if (canPrefilter) {
      // 规则里连一个基础类名都没有，就不可能通过后面的类名归属判断，提前跳过，省掉拆分和解析。
      // 包含类名不代表一定匹配，留下的规则仍要经过后面的完整判断。
      const containsBaseClass = baseClassNames.some(name => rule.selectorText.includes(name))
      if (!containsBaseClass) continue
    }
    for (const part of splitTopLevelSelectors(rule.selectorText)) {
      // 沿用原归属规则：截取最后的主体段，再提取 class token，避免拿祖先段的 class 归属 Tab。
      // 每个分支只提取一次，所有基础 selector 共用结果，不在 find 的每次比较里重新解析。
      const sourceClasses = classTokens(part.slice(selectorSubjectStart(part)))
      // 先用 class token 廉价判断归属，再做状态解析和 DOM 匹配；无 class 的基础 selector
      // 仍按原逻辑允许兜底，不能因为提前筛选而丢掉 span 等纯标签配置。
      let tab = bases.find(({ classes }) => !classes.length || classes.some(base =>
        // 保留精确类名和 - / _ 后缀匹配，兼容原有 CSS Modules 运行时类名，不收紧匹配范围。
        sourceClasses.some(source => source === base || source.endsWith(`-${base}`) || source.endsWith(`_${base}`))
      // 返回首个命中的基础 selector；不把一条规则改成同时归属多个 Tab。
      ))?.selector || ''
      // 例如 th 和 th:nth-child(3) 同属表头，后者保留为单独来源，重选后仍能找到公共规则。
      if (!tab && innerPaths.length && !sourceClasses.length && comId && isComponentScopedSelector(part, comId)) {
        const path = resolveCssomSourceSelector(part, elements[0], comId).replace(/:nth-child\(\d+\)/g, '')
        if (innerPaths.includes(path)) tab = path
      }
      // 1. 原逻辑找不到归属时，只补第三方状态；页面、组件和常规规则不放宽。
      const isRuntimeStyle = !tab
      // 常规模式不补第三方状态，无基础归属时直接跳过。
      if (isRuntimeStyle && (options.baseOnly || !sourceClasses.length || !part.includes(':') ||
        isPageScopedSelector(part) || isComponentScopedSelector(part, comId || ''))) continue
      const ancestorState = options.includeAncestorState && !options.baseOnly
        ? splitAncestorState(part) : null
      const state = ancestorState || splitZoneSelectorState(part)
      // 保留条件伪类和祖先条件，只跳过原解析器识别出的主体状态。
      if (options.baseOnly && state.pseudo) continue
      if (isRuntimeStyle && !state.pseudo) continue
      // 保留已有的伪元素过滤：这类规则不生成 Tab，也不进入后面的 DOM 匹配。
      if (state.pseudo?.includes('::')) continue
      // 2. 规则要作用于这个元素，元素也要对应基础 Tab；不满足就继续找下一个。
      let targetIndex: number | undefined
      if (isRuntimeStyle) {
        targetIndex = elements.findIndex(el => {
          try {
            if (!el.matches(state.matchSelector)) return false
          } catch {
            return false
          }
          if (!subjectClassNames(state.subject, el).some(name => el.classList.contains(name))) return false
          tab = bases.find(({ selector }) => elMatchesSelectorTail(el, selector))?.selector || ''
          return !!tab
        })
        if (!tab) continue
      }
      // 按实际 matchSelector 查缓存：例如 .card 和 .card:hover 都可能匹配 .card，
      // 不同 CSSRule 或不同状态共享这次 DOM 校验，但后续仍分别保留各自的规则身份和状态。
      if (!isRuntimeStyle) targetIndex = targetIndices.get(state.matchSelector)
      // 必须判断 undefined，不能判断真假：下标 0 是有效命中，-1 是需要复用的未命中结果。
      if (targetIndex === undefined) {
        // 缓存不存在时才遍历 elements；findIndex 保持原行为，只选择第一个匹配的目标元素。
        targetIndex = elements.findIndex((el) => {
          // 仍用完整匹配条件验证祖先作用域；无效 selector 抛错时只跳过该元素，不中断收集。
          try { return el.matches(state.matchSelector) } catch { return false }
        })
        // 命中和未命中都缓存，避免相同 selector 在多条规则或多个状态中重复遍历目标元素。
        targetIndices.set(state.matchSelector, targetIndex)
      }
      // 缓存只省略重复校验，不放宽命中条件；所有目标都不匹配时仍不收集这条规则。
      if (targetIndex < 0) continue
      // 使用原先找到的首个目标，保证 source.target 和后续源码 selector 还原仍基于同一元素。
      const target = elements[targetIndex]
      const entry = tabs.get(tab)
      if (!entry) continue
      const sourceSelector = resolveCssomSourceSelector(part, target, comId || '')
      const source: ZoneSourceRule = {
        rule,
        selectorPart: part,
        sourceSelector,
        sourceOrder,
        target,
        isPageStyle: isPageScopedSelector(part),
        isComponentStyle: isComponentScopedSelector(part, comId || ''),
        ...(ancestorState ? { ancestorStateSelector: ancestorState.ancestorStateSelector } : {}),
        ...(isRuntimeStyle ? { isRuntimeStyle: true } : {}),
      }
      // 例如组件 u_demo 注入的 <style id="u_demo_index__less"> 中，@media 下的 .btn 和
      // .btn:focus 都要标记，所以放在伪类分支之前。外部样式表里的同名规则仍按原逻辑参与回显，
      // 但不提供媒体写入地址。标记只说明来源，是否为可写的媒体规则由 getInteractionMediaCondition 判断。
      if (comId && rule.parentRule) {
        const node = rule.parentStyleSheet?.ownerNode as Element | null
        if (node?.nodeName === 'STYLE' && node.id.startsWith(`${comId}_`) && node.id.endsWith('__less')) {
          source.isCompiledLess = true
        }
      }
      if (state.pseudo) {
        const pseudoSelector = `${tab}${state.pseudo}`
        const pseudoKey = `${tab}\u0000${state.pseudo}`
        let pseudoTab = tabs.get(pseudoKey)
        if (!pseudoTab) {
          pseudoTab = {
            selector: pseudoSelector,
            baseSelector: tab,
            pseudo: state.pseudo,
            sourceRules: [],
            baseRules: [],
            target,
            effectiveStyle: {},
          }
          tabs.set(pseudoKey, pseudoTab)
        }
        if (!pseudoTab.sourceRules.some((item) => item.rule === rule && item.selectorPart === part)) {
          pseudoTab.sourceRules.push(source)
        }
      } else if (!entry.baseRules.some((item) => item.rule === rule && item.selectorPart === part)) {
        entry.baseRules.push(source)
        // 处理“父元素的状态改变子元素样式”：选中右箭头 button，编辑它的常规态。
        // CSS 同时存在：
        // .pagination .ant-pagination-next .ant-pagination-item-link { border: 1px solid blue; }
        // .pagination .ant-pagination-next:hover .ant-pagination-item-link { border: 3px solid red; }
        // 鼠标在 button 上时两条都命中；第二条的 :hover 在父级，button 自身没有状态，
        // 原来两条都会加入常规态 sourceRules，第二条权重更高，编辑/减号就会选错到 hover。
        // 这里让第一条继续进入 sourceRules；第二条只保留在 baseRules，不作为常规态写入目标。
        // 浏览器中的 CSS 不变，真实 hover 仍显示红边框；常规态编辑/清除指向第一条蓝边框规则。
        // 影响范围：解析器识别的单个正向祖先 :hover/:focus/:active/:disabled，不限定 Antd 或 global 写法。
        // 无祖先状态的规则照常加入；button 自身 :hover 和显式父子联动仍走上面的状态分支；
        // :not(:hover)、多个祖先联合状态等复杂组合沿用原解析结果，本判断不扩展其识别能力。
        if (!splitAncestorState(part)) entry.sourceRules.push(source)
      }
    }
  }

  // 伪类 tab 需要同时包含基础规则，才能读取完整的 base + state 覆盖结果。
  for (const tab of tabs.values()) {
    if (!tab.pseudo) continue
    const base = tabs.get(tab.baseSelector)
    if (base) tab.baseRules = base.baseRules.slice()
  }

  return Array.from(tabs.values())
    .filter((tab) => !tab.pseudo || tab.sourceRules.length > 0)
}
