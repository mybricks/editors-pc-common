// @ts-ignore
import { compare } from 'specificity'
import { toLine } from './css-code-codec'
import { calculateSafeSpecificity } from './selector-utils'
import { readAuthoredBackgroundDeclarations, readAuthoredStyleDeclarations } from './get-values-background'
import {
  BATCH_CLEAR_SHORTHANDS, getShorthandFamily, STYLE_SHORTHANDS, stylePropertyKey,
} from './style-shorthand-groups'
import type { ZoneSourceRule, ZoneTab } from './zone-tab'
import { expandBorderShorthand, expandFourShorthand, expandTwoShorthand } from './shorthand-normalizer'
import { createStyleWriteTargetResolver } from './style-write-target'
import type { FullSelector } from './style-write-target'
import { preserveWriteImportant } from './write-priority'
import { findCascadeWinnerDetail } from './cascade-winner'
import { normalizeBackgroundLonghandValue } from '../StyleEditor/helper/background-longhand'
import { getRuntimeSelector } from './build-solo-selector'

export const cssPropertyName = (key: string) => key.startsWith('--')
  ? key
  : toLine(key).replace(/^webkit-/, '-webkit-')

export type StyleSourceCandidate = {
  property: string
  value: string
  important: boolean
  label: string
  source?: ZoneSourceRule
  specificity?: any
  sourceOrder: number
  inline: boolean
  currentState: boolean
}

export type StyleClearPlan = {
  /**
   * 例：库 color 被改写为 .perspective { color: unset !important } 时为 true，
   * 分组和单独编辑据此保留业务地址/优先级。普通 .box 的 color 删除计划不带此标记，仍走原分支。
   * 标记属于本次生成的计划，不修改 resolution 中缓存的原 clearPlan，也不是跨操作的开关。
   */
  overridesLibrary?: true
  key: string
  winner: StyleSourceCandidate | null
  candidates: StyleSourceCandidate[]
} & (
  | { action: 'delete' | 'write-unset'; selector: string; value: null | 'unset' | 'unset !important' }
  | { action: 'noop' | 'unsupported'; reason: string }
)

/** 样式写在元素上、且来源标为 inline 时，按 JSX style 处理；这不代表已找到源码位置。 */
export function isSourceInline(candidate: StyleSourceCandidate | null): boolean {
  return !!candidate?.inline && candidate.label === 'inline'
}

/**
 * 输入当前 Tab 和 <button data-library-source="@kwai-design/web-react" data-zone-selector='[".perspective"]'>，返回 true。
 * 缺少 Tab、选中节点或任一标记时返回 false；普通 <div class="box"> 仍走原清空路径。
 * 统一三方清空的入口判断，并确认 Tab 已存在；是否纯清空和有可写业务规则，仍由后续判断决定。
 */
export function isLibraryStyleTarget(target: Element | null, tab: ZoneTab | null | undefined): tab is ZoneTab {
  return !!(tab && target?.getAttribute('data-library-source') && target.getAttribute('data-zone-selector'))
}

export type StyleProperty = {
  winner: StyleSourceCandidate | null
  /** 例如 .btn 的 !important 压住 .btn:hover 时，悬浮态仍单独记录自己的生效声明。 */
  stateWinner?: StyleSourceCandidate
  candidates: StyleSourceCandidate[]
  clearPlan: StyleClearPlan
}

/** 删除 winner 后是否还有其他来源会接管当前属性。 */
export function hasFallbackStyleCandidate(
  property: Pick<StyleProperty, 'winner' | 'candidates'>
): boolean {
  const winner = property.winner
  if (!winner) return false
  return property.candidates.some(candidate =>
    candidate !== winner && (
      candidate.label !== winner.label ||
      candidate.inline !== winner.inline ||
      candidate.source !== winner.source
    )
  )
}

export function readInlineStyleProperties(target: HTMLElement | null): Set<string> {
  try {
    return new Set(Object.keys(JSON.parse(target?.dataset?.styleInfo || '{}'))
      .filter(Boolean)
      .map(key => cssPropertyName(key[0].toLowerCase() + key.slice(1))))
  } catch { return new Set() }
}

export function readStaticInlineStyleInfo(target: HTMLElement | null, key: string, deletion = false): boolean {
  try {
    const info = JSON.parse(target?.dataset?.styleInfo || '{}')
    return [key, key[0]?.toLowerCase() + key.slice(1), key[0]?.toUpperCase() + key.slice(1)].some(alias => {
      const entry = info[alias]
      return entry?.kind === 'static' && !entry.hasSpread && !entry.duplicate &&
        (deletion
          ? typeof entry.propertyStart === 'number' && typeof entry.propertyEnd === 'number'
          : typeof entry.valueStart === 'number' && typeof entry.valueEnd === 'number')
    })
  } catch { return false }
}

export function resolveEffectiveStyleSource(candidates: StyleSourceCandidate[]): StyleSourceCandidate | null {
  return candidates.reduce<StyleSourceCandidate | null>((winner, candidate) => {
    if (!winner) return candidate
    if (candidate.important !== winner.important) return candidate.important ? candidate : winner
    if (candidate.inline !== winner.inline) return candidate.inline ? candidate : winner
    if (candidate.specificity && winner.specificity) {
      const order = compare(candidate.specificity, winner.specificity)
      if (order) return order > 0 ? candidate : winner
    }
    return candidate.sourceOrder >= winner.sourceOrder ? candidate : winner
  }, null)
}

// 只提取当前组件 Less 中已命中的单层 @media 条件，沿用收集规则时的 matchMedia 判断。
// 例如 @media (hover: hover) { .btn { opacity: .7 } } 返回 "(hover: hover)"。
// 宽度断点已编译为 @container，仍按画布宽度生效。它和嵌套条件、第三方运行时样式
// 都不提供媒体写入地址，编辑器无需再维护一份媒体条件列表。
export function getInteractionMediaCondition(source: ZoneSourceRule): string | undefined {
  if (!source.isCompiledLess || source.isRuntimeStyle) return
  const parent = source.rule.parentRule
  if (parent?.type !== CSSRule.MEDIA_RULE || parent.parentRule) return
  return (parent as CSSMediaRule).conditionText
}

function planClear(key: string, candidates: StyleSourceCandidate[], target: HTMLElement | null): StyleClearPlan {
  const winner = resolveEffectiveStyleSource(candidates)
  const base = { key, candidates, winner }
  if (!winner || !winner.currentState) return { ...base, action: 'noop', reason: 'no-local-declaration' }
  // 当前只是在看 Antd 自带的默认状态，没有属于页面源码的声明可以清空，所以不做任何操作
  if (winner.source?.isRuntimeStyle) return { ...base, action: 'noop', reason: 'runtime-style-not-writable' }
  if (/^unset$/i.test(winner.value.trim())) return { ...base, action: 'noop', reason: 'already-neutralized' }
  const selector = winner.label
  if (!selector) return { ...base, action: 'unsupported', reason: 'winner-selector-unavailable' }
  const action = candidates.length === 1 && winner.property === cssPropertyName(key) ? 'delete' : 'write-unset'
  // 清除 JSX 中的 style 要先找到源码位置；清除预览则用记录的选择器。
  const sourceInline = isSourceInline(winner)
  // JSX 只写了 margin、padding 或 border-radius 简写时，找到整条简写的可删除位置，也能拆开清除单边。
  const canSplitInlineShorthand = sourceInline && ['border-radius', 'margin', 'padding'].includes(winner.property) &&
    readStaticInlineStyleInfo(target, stylePropertyKey(winner.property), true)
  // 单项找不到可修改的源码，简写也不能拆，就保留原来的限制，不允许清除。
  if (sourceInline && !readStaticInlineStyleInfo(target, key) && !canSplitInlineShorthand) {
    return { ...base, action: 'unsupported', reason: 'dynamic-or-untracked-inline-style' }
  }
  // 直接删除 JSX 属性时，还要知道整段该删到哪里。
  if (sourceInline && action === 'delete' && !readStaticInlineStyleInfo(target, key, true)) {
    return { ...base, action: 'unsupported', reason: 'inline-delete-range-unavailable' }
  }
  // JSX style 不能写带 !important 的 unset，仍按原来的规则拦住；预览不受这个限制。
  if (sourceInline && action === 'write-unset' && winner.important) {
    return { ...base, action: 'unsupported', reason: 'inline-important-cannot-be-written-by-jsx-style' }
  }
  return { ...base, action, selector, value: action === 'delete' ? null : winner.important ? 'unset !important' : 'unset' }
}

/** 一个 Tab 共用一份稀疏索引。控件查询不扫描 CSSOM。 */
export function createStyleResolution(tab: ZoneTab, target: HTMLElement | null = tab.target as HTMLElement || null) {
  // 读取预览属性对应的选择器；元素上的样式没有预览记录时，仍按 JSX 中的 style 处理。
  const previewSources: Record<string, string> = JSON.parse(target?.dataset?.mybricksStylePreviewSources || '{}')
  const index = new Map<string, StyleSourceCandidate[]>()
  const cache = new Map<string, StyleProperty>()
  // 源码/CSSOM 更新晚于连续编辑，不能把已清除的 background 再从旧文本恢复回来。
  const recordedBackgroundSources = new Set<string>()
  const addStyle = (style: CSSStyleDeclaration, source?: ZoneSourceRule) => {
    const declared = Array.from({ length: style.length }, (_, i) => style.item(i))
    const expanded = new Set(declared)
    // 浏览器可能只枚举位置的 x/y 分项；完整位置可读时仍收录，避免删除背景时漏掉。
    if (style.getPropertyValue('background-position')) expanded.add('background-position')
    const shorthandNames = Object.keys(STYLE_SHORTHANDS).filter(name => !!style.getPropertyValue(name))
    shorthandNames.forEach(name => {
      // CSSOM 枚举通常只有 longhand，简写本身也必须进入索引。
      expanded.add(name)
      STYLE_SHORTHANDS[name].forEach(key => expanded.add(key))
    })
    const inlineProperties = !source ? readInlineStyleProperties(target) : undefined
    // 某个 longhand 的 unset/important 可能使整个简写无法序列化，但源码中的
    // border 仍可能存在。四边贡献完整时继续保守标记，防止只删 border-width
    // 后原 border 的宽度重新露出。JSX 则可以用源码元数据精确判断原始写法。
    const possibleShorthands = Object.keys(STYLE_SHORTHANDS).filter(name =>
      shorthandNames.includes(name) || STYLE_SHORTHANDS[name].every(key => !!style.getPropertyValue(key))
    )
    const contributingShorthands = inlineProperties?.size
      ? possibleShorthands.filter(name => inlineProperties.has(name))
      : possibleShorthands
    // background 无法序列化时可能只枚举 position-x/y，补齐已确认可读的背景成员。
    if (contributingShorthands.includes('background')) {
      STYLE_SHORTHANDS.background.forEach(key => expanded.add(key))
    }
    // 含 var() 的边框简写能读到整条值，但宽度、线型、颜色可能读不到；先拆出缺失值，再连同原声明来源存入索引。
    // 例如   border-bottom: 1px solid var(--color-border);
    const borderFallbacks = new Map<string, { value: string; property: string }>()
    // 1. 遍历当前规则或内联样式中的简写，尝试拆出边框的宽度、线型和颜色。
    contributingShorthands.forEach(property => {
      // 读取简写原值并拆成分项，例如 border-bottom 拆成底边宽度、线型、颜色，保留 var()。
      const border = expandBorderShorthand(stylePropertyKey(property), style.getPropertyValue(property))
      if (!border) return
      Object.entries(border).forEach(([key, value]) => {
        const longhand = cssPropertyName(key)
        // 分项能直接读到就不补；读不到时保存拆出的值，以及它来自哪条简写。
        if (!style.getPropertyValue(longhand)) borderFallbacks.set(longhand, { value, property })
      })
    })
    // 之前margin: var(...)会导致读不到margin-left这些单侧值
    // 现在从整条简写拆出单侧值，并记住来自哪条简写，这样就知道清除哪条边，单侧就能展示default选项
    ;['margin', 'padding', 'border-radius'].forEach(property => {
      const raw = style.getPropertyValue(property)
      if (!raw.includes('var(')) return
      const values = expandFourShorthand(raw)
      if (!values) return
      STYLE_SHORTHANDS[property].forEach((longhand, index) => {
        if (!style.getPropertyValue(longhand)) {
          borderFallbacks.set(longhand, { value: values[index], property })
        }
      })
    })
    // gap: var(--spacing-sm); column-gap: 34px 会使 CSSOM 的 gap 和 row-gap 都为空；需要从原始 CSS 补回缺失值。
    // 仅在 gap 读不到，且行或列间距已声明但读不到值时，从源码补值。
    if (source && !style.getPropertyValue('gap') && STYLE_SHORTHANDS.gap.some(key =>
      declared.includes(key) && !style.getPropertyValue(key)
    )) {
      // 读取原始声明，只保留含 gap 的规则，排除 base 中只有定位、字体的同名规则。
      const declarations = readAuthoredStyleDeclarations(source.rule).filter(declaration => declaration.gap)
      // 只有一条规则含 gap 时才取值，避免混用多条同名规则的间距。
      const gap = declarations.length === 1 ? declarations[0].gap : undefined
      // 将含变量的 gap 拆成行、列两个值，保留 var()；只有一个值时两轴共用。
      const values = typeof gap === 'string' && gap.includes('var(') ? expandTwoShorthand(gap) : null
      // 按 row-gap、column-gap 的顺序，将拆出的值对应到各轴。
      if (values) STYLE_SHORTHANDS.gap.forEach((key, position) => {
        // 只补已声明但读不到的轴，保留可直接读到的覆盖值，例如 column-gap: 34px。
        if (declared.includes(key) && !style.getPropertyValue(key)) {
          // 去掉值末尾的 !important 并记录来源为 gap，优先级由下方单独读取。
          borderFallbacks.set(key, { value: values[position].replace(/\s*!important\s*$/i, ''), property: 'gap' })
        }
      })
    }
    const specificity = source && calculateSafeSpecificity(source.selectorPart, target)
    // 2. 将属性值和来源存入索引；优先直接读取，简写分项为空时才用上面拆出的值。
    expanded.forEach(key => {
      const fallback = borderFallbacks.get(key)
      let value = style.getPropertyValue(key).trim() || fallback?.value
      // 例如 background: linear-gradient(red, blue), #fff，Chromium 可能读不到完整 position，
      // 并把 image 读成 linear-gradient(red, blue), initial。缺项会让删除计划隐藏「−」，
      // 直接写回 initial 列表又会丢失剩余背景；这里先补齐/转换值，仍沿用下方的来源索引和删除流程。
      if (shorthandNames.includes('background')) {
        value = normalizeBackgroundLonghandValue(style, key, value)
      }
      if (!value) return
      // 记住分项来自哪条简写，供后续编辑和清空判断；不要把补值当成独立声明。
      let shorthand = fallback?.property || contributingShorthands.find(name => STYLE_SHORTHANDS[name].includes(key))
      // 没有样式表规则来源，说明正在读元素的 style；只在这里查预览记录，不改变样式表的解析。
      if (!source) {
        // 简写既要有预览记录，也要包含当前属性；例如上边宽度应找到 border-top，而不是已删掉的 border。
        const previewShorthand = contributingShorthands.find(name =>
          previewSources[name] && STYLE_SHORTHANDS[name].includes(key)
        )
        // 属性自己有记录就用自己，否则用有记录的简写；都没有就保留原来的判断。
        if (previewSources[key]) shorthand = undefined
        else if (previewShorthand) shorthand = previewShorthand
      }
      // 预览继续用原选择器，避免再次编辑时被误当成 JSX 中的 style。
      const previewSelector = !source && (previewSources[key] || previewSources[shorthand || ''])
      const candidate: StyleSourceCandidate = {
        property: shorthand || key,
        value,
        // gap 整体不可读时，两轴仍保留自己的 !important；其他简写沿用原来的取法。
        important: style.getPropertyPriority(fallback?.property === 'gap' ? key : fallback?.property || key) === 'important',
        label: previewSelector || source?.sourceSelector || (source ? '' : 'inline'),
        source,
        specificity,
        sourceOrder: source?.sourceOrder ?? Number.MAX_SAFE_INTEGER,
        inline: !source,
        currentState: source ? tab.sourceRules.some(item => item.rule === source.rule && item.selectorPart === source.selectorPart) : !tab.pseudo,
      }
      const list = index.get(key) || []
      list.push(candidate)
      index.set(key, list)
    })
  }
  const sources = tab.pseudo ? [...tab.baseRules, ...tab.sourceRules] : tab.sourceRules
  const uniqueSources = sources.filter((source, i) =>
    sources.findIndex(item => item.rule === source.rule && item.selectorPart === source.selectorPart) === i
  )
  uniqueSources.forEach(source => addStyle(source.rule.style, source))
  if (target?.style && !tab.pseudo?.startsWith('::')) addStyle(target.style)

  const recoverMissingBackgroundColorCandidates = () => {
    const existing = index.get('background-color') || []
    const additions: StyleSourceCandidate[] = []
    uniqueSources.forEach(source => {
      if (recordedBackgroundSources.has(source.sourceSelector)) return
      if (existing.some(candidate => candidate.source === source)) return
      const declarations = readAuthoredBackgroundDeclarations(source.rule)
      let authoredValue = ''
      let authoredProperty = ''
      declarations.forEach(declaration => {
        const direct = declaration['background-color']?.trim()
        const shorthand = declaration.background?.trim()
        if (direct) {
          authoredValue = direct
          authoredProperty = 'background-color'
        } else if (shorthand && /^var\s*\(/i.test(shorthand)) {
          // Chromium 可能把 background: var(...) 及其 longhand 都序列化为空；
          // 但它仍是 background-color 的后备声明，清空 inline 时必须参与级联计划。
          authoredValue = shorthand
          authoredProperty = 'background'
        }
      })
      if (!authoredValue || !authoredProperty) return
      additions.push({
        property: authoredProperty,
        value: authoredValue,
        important: source.rule.style.getPropertyPriority(authoredProperty) === 'important',
        label: source.sourceSelector,
        source,
        specificity: calculateSafeSpecificity(source.selectorPart, target),
        sourceOrder: source.sourceOrder,
        inline: false,
        currentState: tab.sourceRules.some(item =>
          item.rule === source.rule && item.selectorPart === source.selectorPart
        ),
      })
    })
    if (additions.length) index.set('background-color', [...existing, ...additions])
  }

  // 只有 @media (hover: hover) { .btn { opacity: .7 } } 时，常规态新增 width 仍要记在普通 .btn 上。
  // 如果唯一的 .btn:hover 在媒体块里，新增悬浮样式直接跟随它。伪类有多条同名规则时才需要区分来源。
  // 没有 media 规则 --> false
  // 常规态存在 media 规则 --> true
  // 伪类只有一条 media 规则 --> false
  // 伪类存在多条同名规则，其中包含 media --> true
  function shouldTrackMediaSource(selector: string): boolean {
    if (!target?.dataset?.zoneSelector || tab.ancestorStateLink || selector === 'inline') return false
    const mediaRule = tab.sourceRules.find(rule =>
      rule.sourceSelector === selector && getInteractionMediaCondition(rule)
    )
    if (!mediaRule) return false
    if (!tab.pseudo) return true
    return tab.sourceRules.some(rule => rule !== mediaRule && rule.sourceSelector === selector)
  }

  return {
    get(key: string): StyleProperty {
      const property = cssPropertyName(key)
      if (!cache.has(property)) {
        if (property === 'background-color') recoverMissingBackgroundColorCandidates()
        const candidates = index.get(property) || []
        const wireKey = stylePropertyKey(property)
        const clearPlan = planClear(wireKey, candidates, target)
        cache.set(property, { candidates, winner: clearPlan.winner, clearPlan })
      }
      return cache.get(property)!
    },
    // .btn { opacity: .9 !important } 和 @media (hover: hover) { .btn:hover { opacity: .7 } }
    // 共存时，常规态沿用 .9。编辑悬浮态时，选址、读取媒体条件和 record 共用 .7 的来源。
    // record 更新后会清掉该属性的缓存，下一次拖动再按新值选址。
    getWriteWinner(key: string, selector: string) {
      const { stateWinner, winner } = this.get(key)
      const candidate = stateWinner ?? winner
      if (candidate?.currentState && candidate.label === selector) return candidate
    },
    // 只有 @media (hover: hover) { .btn { opacity: .7 } } 时，改 opacity 带上媒体条件，
    // 常规态新增 width 仍写普通 .btn。若唯一的 .btn:hover 位于媒体块，新增悬浮填充
    // 则跟随该规则。内联样式和祖先联动（如 .card:hover .btn）沿用原地址。
    getFullSelector(key: string, selector: string): FullSelector | undefined {
      if (!target?.dataset?.zoneSelector || tab.ancestorStateLink || selector === 'inline') return
      let source = this.getWriteWinner(key, selector)?.source
      if (!source && tab.pseudo) {
        const rules = tab.sourceRules.filter(rule => rule.sourceSelector === selector)
        if (rules.length === 1) source = rules[0]
      }
      const condition = source && getInteractionMediaCondition(source)
      if (condition) return { selector, atRules: [{ name: 'media', condition }] }
    },
    /**
     * 每次提交后更新属性来源。连续拖动滑块时，下一次输入可能早于 Less 重新编译，
     * 此时浏览器的样式表还是旧的，编辑器需要从内存中读到刚写入的值和对应的规则。
     *
     * .btn { width: 100px; opacity: 0.9; }
     * @media (hover: hover) { .btn { opacity: 0.7; } }
     *
     * 媒体条件命中时，连续把不透明度从 70% 拖到 60%，再拖到 50%。
     * 第一次只把 index 中媒体规则的 0.7 更新为 0.6，保留普通规则的 0.9，并清除旧的优先级计算结果。
     * 第二次就能用更新后的两条记录重新判断，继续把 0.5 写回同一个 @media。
     * 如果只按 ".btn" 取第一条并移除所有同名记录，就可能丢失媒体来源，第二次误改普通规则。
     *
     * authoredProperty 记录长写属性来自哪条声明，例如 margin-left 来自 margin 简写。
     */
    record(key: string, value: any, selector: string, authoredProperty = cssPropertyName(key)) {
      const property = cssPropertyName(key)
      if (property === 'background' || property === 'background-color') recordedBackgroundSources.add(selector)
      const candidates = index.get(property) || []
      let previous: StyleSourceCandidate | null | undefined
      let remaining: StyleSourceCandidate[]
      let source: ZoneSourceRule | undefined
      if (shouldTrackMediaSource(selector)) {
        // 即使只拖动普通 width，也要记住它来自普通 .btn，避免下次拖动时误写到排在前面的媒体规则。
        previous = this.getWriteWinner(key, selector)
        remaining = candidates.filter(c => c !== previous)
        if (value != null) {
          source = previous?.source ?? tab.sourceRules.find(s =>
            s.sourceSelector === selector && !getInteractionMediaCondition(s)
          )
        }
      } else {
        // 例如只有 .btn 命中 @media，修改 .title 的字号仍按原逻辑用 selector 更新缓存。
        previous = candidates.find(c => c.label === selector)
        remaining = candidates.filter(c => c.label !== selector)
        if (value != null) {
          source = tab.sourceRules.find(s => s.sourceSelector === selector)
        }
      }

      if (value != null) {
        // 新覆盖规则尚未编译时，仍记录实际权重，否则连续清除又会把库值当成赢家。
        let runtimeSelector = selector.replace(/:global\((\.[\w.-]+)\)/g, '$1')
        if (!source && selector !== 'inline') {
          for (let element: Element | null = target; element; element = element.parentElement) {
            runtimeSelector = getRuntimeSelector(element, runtimeSelector)
          }
        }
        remaining.push({
          property: authoredProperty,
          value: String(value).replace(/\s*!important\s*$/i, '').trim(),
          important: /!important\s*$/i.test(String(value)),
          label: selector,
          source: previous?.source || source,
          specificity: previous?.specificity || (source && calculateSafeSpecificity(source.selectorPart, target)) ||
            calculateSafeSpecificity(runtimeSelector, target),
          sourceOrder: previous?.sourceOrder ?? source?.sourceOrder ?? Number.MAX_SAFE_INTEGER,
          inline: selector === 'inline',
          currentState: true,
        })
      }
      index.set(property, remaining)
      cache.delete(property)

      // 写入简写后立即刷新长写来源，连续输入/重置不等待 CSSOM 重编译。
      const border = value != null ? expandBorderShorthand(stylePropertyKey(property), value) : null
      const parsedShorthand = value != null && (property === 'flex' || property === 'border-radius')
        ? target?.ownerDocument?.createElement('div').style : undefined
      if (parsedShorthand) parsedShorthand.setProperty(property, String(value).replace(/\s*!important\s*$/i, '').trim())
      if (value != null && (parsedShorthand || property === 'margin' || property === 'padding' || property === 'overflow' || (border && STYLE_SHORTHANDS[property]))) {
        let expanded: string[] | null
        if (parsedShorthand) {
          expanded = STYLE_SHORTHANDS[property].map(key => parsedShorthand.getPropertyValue(key))
        } else if (border) {
          expanded = STYLE_SHORTHANDS[property].map(key => border[stylePropertyKey(key)])
        } else if (property === 'overflow') {
          expanded = expandTwoShorthand(value)
        } else {
          expanded = expandFourShorthand(value)
        }
        const shorthand = remaining[remaining.length - 1]
        if (expanded && shorthand) STYLE_SHORTHANDS[property].forEach((longhand, position) => {
          const others = (index.get(longhand) || []).filter(candidate => candidate.label !== selector)
          // var() 等不透明简写可能无法展开，移除旧值即可，不能缓存空值作为 winner。
          if (expanded[position]) others.push({
            ...shorthand,
            value: expanded[position].replace(/\s*!important\s*$/i, '').trim(),
          })
          index.set(longhand, others)
          cache.delete(longhand)
        })
      }

      // 删除 shorthand 时同步移除它在 longhand 索引中的贡献，避免源码/CSSOM
      // 尚未完成重编译时，后续查询仍把已经删除的简写当作生效来源。
      if (value == null) {
        ;(STYLE_SHORTHANDS[property] || []).forEach(longhand => {
          const longhandCandidates = index.get(longhand) || []
          index.set(
            longhand,
            longhandCandidates.filter(candidate =>
              candidate.label !== selector || candidate.property !== property
            )
          )
          cache.delete(longhand)
        })
      }

      // 写一个 longhand 后，CSSOM 尚未刷新，旧的合成简写已经不能再作为来源。
      const affected = STYLE_SHORTHANDS[property] || [property]
      Object.entries(STYLE_SHORTHANDS).forEach(([name, longhands]) => {
        if (name === property || name === authoredProperty || !longhands.some(key => affected.includes(key))) return
        index.set(name, (index.get(name) || []).filter(candidate => candidate.label !== selector))
        cache.delete(name)
      })
    },
  }
}

export type StyleResolution = ReturnType<typeof createStyleResolution>

/**
 * 为批量 clear-effective-style 请求生成 StyleClearPlan[]，处理简写展开、整组清空及旧声明的删除。
 * 普通属性使用 resolution 中的原计划；三方库分支调用 createStyleClearPlan 计算业务覆盖计划。
 * 返回的是逐条 action / selector / value 列表；groups 的汇总和整次操作能否提交由调用方处理。
 * 除 clear-effective-style 入口外，createStyleRemovalPlan 也会调用本方法，但只接收三方库覆盖结果。
 * 下面演示本方法的“单项合并为整组”：带源码标记的三方按钮，
 * 库 .kwaid-btn:not(.disabled) { border: 1px solid gray; }，业务 .perspective { padding: 8px; }。
 * 输入：keys = ['border']，explicitShorthands = ['border']，其余参数为该按钮及对应的 resolution、tab。
 * 先展开为 borderTopWidth / borderTopStyle / borderTopColor 等十二项，逐项生成业务 unset 计划；
 * 确认四边可一起覆盖后，合并成 border。输出如下（省略 winner、candidates 来源信息）：
 * [{
 *   key: 'border',
 *   action: 'write-unset',
 *   selector: '.perspective',
 *   value: 'unset !important',
 *   overridesLibrary: true
 * }]
 * 本例没有旧业务边框，因此没有额外的 delete 计划；返回一条 border 计划，而非十二条单项计划。
 *
 * 整组恢复默认时，无后备来源才删除 winning source 内的整个属性族。
 * 有后备来源时用 unset 阻止低优先级样式重新生效；同源且同优先级的 Margin 四边可合并为简写。
 * CSSOM 会合成/拆开简写，不能用 item() 判断源码究竟写了 margin 还是四条长写，
 * 因此同时清理该组所有写法；部分清空仍保留 unset，避免删除未选中的配置。
 * 原三参数调用不生成库覆盖计划，仍使用原 BATCH_CLEAR_SHORTHANDS 合并范围。
 * 整组取消传 explicitShorthands:['border'] 才合并为 border；传 [] 则保留逐项写法，
 * 例如只列出 borderTopWidth 等长写时仍输出这些长写，避免改变原取消配置入口的写入形状。
 */
export function createBatchStyleClearPlans(
  keys: readonly string[],
  resolution: StyleResolution,
  target: HTMLElement | null,
  tab?: ZoneTab,
  explicitShorthands?: readonly string[]
): StyleClearPlan[] {
  // 例：普通 .box 清除 margin 时，不准备库覆盖计划，并保持原合并范围、读取顺序。
  // 只有带源码标记的三方组件才进入新增分支；具体属性仍由 overridesLibrary 确认。
  const isLibraryClear = isLibraryStyleTarget(target, tab)
  const shorthands = isLibraryClear ? explicitShorthands ?? BATCH_CLEAR_SHORTHANDS : BATCH_CLEAR_SHORTHANDS
  let plannedKeys = Array.from(new Set(keys.flatMap(key => {
    const property = cssPropertyName(key)
    return shorthands.includes(property)
      ? STYLE_SHORTHANDS[property].map(stylePropertyKey)
      : [stylePropertyKey(property)]
  })))
  let clearPlans: Map<string, StyleClearPlan> | undefined
  if (isLibraryClear) {
    // 例：库 paddingLeft 同时参与整组检查和最终逐项输出，共用本轮生成的计划。
    // Map 只用于本次三方库清除；普通节点不创建 Map，继续在原位置读取 resolution。
    clearPlans = new Map(plannedKeys.map(key => [key,
      createStyleClearPlan(target, [], tab!, key, { resolution }),
    ] as const))
  }
  const deletes: StyleClearPlan[] = []

  // 例：取消 ['border'] 可检查整个 border；explicitShorthands:[] 不把十二条长写合成 border。
  // 未传该参数的原批量入口仍按 BATCH_CLEAR_SHORTHANDS 的原顺序检查。
  shorthands.forEach(property => {
    const longhands = STYLE_SHORTHANDS[property].map(stylePropertyKey)
    if (!longhands.every(longhand => plannedKeys.includes(longhand))) return

    if (isLibraryClear) {
      const overrides = longhands.map(key => {
        const plan = clearPlans!.get(key)!
        return plan.overridesLibrary && plan.action === 'write-unset' ? plan : null
      })
      // 例：库提供 margin-left 时，这组才有覆盖计划；普通 .box { margin: 8px } 没有该标记，
      // 直接继续下方原来的后备来源判断、整组删除及 JSX 拆分，不进入新增合并分支。
      if (overrides.some(Boolean)) {
        // 例：显式取消 margin，某一边已有 !important，则整个 margin 的 unset 保留 important。
        // 逐项清除时，四边必须写到同一选择器且值/优先级一致才合并；不同来源或优先级仍逐项输出。
        const mergedPlan = explicitShorthands && tab
          ? createStyleClearPlan(target, [], tab, property, { resolution }) : overrides[0]
        if (mergedPlan?.overridesLibrary && mergedPlan.action === 'write-unset' && overrides.every(plan =>
          plan?.selector === mergedPlan.selector && (explicitShorthands !== undefined || plan.value === mergedPlan.value)
        )) {
          // 输入四边的业务覆盖计划，合并为 .perspective { border: unset !important; }。
          // 同规则旧 border-top/right/bottom/left 必须先删，否则同优先级的旧声明仍可能覆盖新 border。
          // 只清一边时不会进入整个 border 的分支，也不会删除另外三边或 border-radius。
          // 旧声明还须命中当前状态和 mergedPlan.selector；删除只提交到该业务选择器，不向其他选择器写删除操作。
          getShorthandFamily(property).filter(name => name !== property).forEach(name => {
            const current = resolution.get(name)
            if (current.candidates.some(candidate => candidate.currentState && candidate.label === mergedPlan.selector)) {
              deletes.push({ ...mergedPlan, key: stylePropertyKey(name), action: 'delete', value: null })
            }
          })
          deletes.push({ ...mergedPlan, key: stylePropertyKey(property) })
          plannedKeys = plannedKeys.filter(key => !longhands.includes(key))
        }
        // 目标/优先级不同或只覆盖部分成员时保留逐项计划，不用原整组删除逻辑改写库来源。
        return
      }
    }

    const longhandProperties = longhands.map(longhand => resolution.get(longhand))
    const hasFallbackSource = longhandProperties.some(hasFallbackStyleCandidate)

    if (property === 'margin' || property === 'padding') {
      // 间距整组清空支持稀疏长写和各方向不同来源。
      const winners = longhandProperties.map(item => item.winner).filter((item): item is StyleSourceCandidate =>
        !!item?.currentState && !item.source?.isRuntimeStyle
      )
      if (hasFallbackSource) {
        // 例如元素同时使用这两个 class：
        // .payLeft { margin: 12px; }
        // .test { margin-left: 20px; }
        // 点「−」会把这两处间距一起删除，12px、20px 都清掉，canDeleteTogether 为 true。
        // 如果前面还有 .base { margin: 8px; }，且元素也使用它：
        // 删掉上面两处后，.base 的 8px 又会生效，所以 canDeleteTogether 为 false，继续用 unset 屏蔽它。
        const canDeleteTogether = longhandProperties.every(({ candidates }) =>
          candidates.every(({ source }) => source && winners.some(winner => winner.source === source))
        )
        if (!canDeleteTogether) {
          const winner = winners[0]
          // 例如元素同时命中两条规则：
          // .payLeft { margin: 22px; }
          // .test { margin: 12px; }
          // 四个方向当前都由 .test 生效，但删除 .test 后 .payLeft 的 22px 会重新出现。
          // 因此整组清空的结果应是：
          // .payLeft { margin: 22px; }
          // .test { margin: unset; }
          // 这里只处理这种完整的 Margin 简写；单边清除、混合来源和 JSX 仍沿用原计划。
          if (property === 'margin' && winner && !winner.inline && longhandProperties.every(item =>
            item.clearPlan.action === 'write-unset' && hasFallbackStyleCandidate(item) &&
            item.winner?.source === winner.source && item.winner?.label === winner.label &&
            item.winner?.important === winner.important
          )) {
            // CSSOM 可能把上面的 margin 展开成四条长写。先删除旧的
            // margin-top/right/bottom/left，再写入 margin: unset，避免清理旧声明时
            // 把这次新写入的 unset 一起删掉。
            longhands.forEach(key => deletes.push({
              key, winner, candidates: resolution.get(key).candidates,
              action: 'delete', selector: winner.label, value: null,
            }))
            deletes.push({
              key: property, winner, candidates: resolution.get(property).candidates,
              action: 'write-unset', selector: winner.label, value: winner.important ? 'unset !important' : 'unset',
            })
            plannedKeys = plannedKeys.filter(key => !longhands.includes(key))
          }
          return
        }
      }
      const sources = winners.filter((item, index) => winners.findIndex(other =>
        other.label === item.label && other.inline === item.inline
      ) === index)
      const groupPlans: StyleClearPlan[] = []
      const family = getShorthandFamily(property)
      for (const source of sources) {
        if (!source.label) return
        // JSX 中的 style 只删除源码里写过的属性；预览可以清除这一整组属性。
        const properties = isSourceInline(source)
          ? family.filter(name => readInlineStyleProperties(target).has(name)) : family
        // JSX 中找不到要删的属性，或其中一项没有可删除的源码位置，就放弃这次整组删除。
        if (isSourceInline(source) && (!properties.length || properties.some(name =>
          !readStaticInlineStyleInfo(target, stylePropertyKey(name), true)
        ))) return
        properties.forEach(name => groupPlans.push({
          key: stylePropertyKey(name), winner: source,
          candidates: resolution.get(name).candidates,
          action: 'delete', selector: source.label, value: null,
        }))
      }
      if (groupPlans.length) {
        plannedKeys = plannedKeys.filter(key => !longhands.includes(key))
        deletes.push(...groupPlans)
      }
      return
    }
    if (hasFallbackSource) return
    // background: var(...) 在 CSSOM 中可能无法展开；允许未声明的长写为空。
    const winner = property === 'background'
      ? longhandProperties.find(item => item.winner)?.winner
      : longhandProperties[0]?.winner
    if (!winner || winner.source?.isRuntimeStyle) return
    const family = getShorthandFamily(property)
    const sameSource = longhandProperties.every(({ winner: current }) =>
      (property === 'background' && !current) || !!current &&
      current.currentState &&
      family.includes(current.property) &&
      current.label === winner.label &&
      current.inline === winner.inline &&
      current.source === winner.source
    )
    if (!sameSource || !winner.label) return

    let deleteProperties = family
    if (isSourceInline(winner)) {
      // 源码可能只写了一条 border-radius，不会给四个角分别记录位置，所以只检查实际写过的属性。
      // 仍按原来的限制处理：有属性不能安全删除，或不能覆盖整组时，就不做整组删除。
      const inlineProperties = readInlineStyleProperties(target)
      deleteProperties = family.filter(name => inlineProperties.has(name))
      if (
        deleteProperties.some(name => !readStaticInlineStyleInfo(target, stylePropertyKey(name), true)) ||
        !STYLE_SHORTHANDS[property].every(longhand => deleteProperties.some(name =>
          name === longhand || STYLE_SHORTHANDS[name]?.includes(longhand)
        ))
      ) return
    }

    plannedKeys = plannedKeys.filter(key => !longhands.includes(key))
    deleteProperties.forEach(name => {
      const current = resolution.get(name)
      deletes.push({
        key: stylePropertyKey(name),
        winner,
        candidates: current.candidates,
        action: 'delete',
        selector: winner.label,
        value: null,
      })
    })
  })

  if (isLibraryClear) {
    return [...plannedKeys.map(key => clearPlans!.get(key)!), ...deletes]
  }
  // 普通节点沿用原返回路径：在整组处理结束后查询剩余项，不提前生成或替换它们的计划。
  return [
    ...plannedKeys.map(key => resolution.get(key).clearPlan),
    ...deletes,
  ]
}

const resolutions = new WeakMap<ZoneTab, StyleResolution>()
export function getStyleResolution(tab: ZoneTab, target?: HTMLElement | null): StyleResolution {
  let result = resolutions.get(tab)
  if (!result) {
    result = createStyleResolution(tab, target)
    resolutions.set(tab, result)
  }
  return result
}
export function invalidateStyleResolution(tab: ZoneTab) { resolutions.delete(tab) }

// 兼容现有日志及清空入口；都查询同一份属性结果。
export function collectStyleSourceCandidates(target: HTMLElement | null, tabs: ZoneTab[], tab: ZoneTab | null, key: string) {
  const current = tab || tabs.find(item => !item.pseudo)
  return current ? getStyleResolution(current, target).get(key).candidates : []
}

/**
 * 决定一个属性如何清空：返回 delete / write-unset / noop / unsupported 计划，不执行写入。
 * 示例：带源码标记的三方按钮，库 .kwaid-btn:not(.disabled) { border: 1px solid gray; }，
 * 业务 .perspective { padding: 8px; }。批量方法展开 border 后，本次查询其中的左边宽度。
 * 输入：key = 'borderLeftWidth'，target 为按钮，tab 收集上述规则，tabs = []，writeContext = { resolution }。
 * 输出如下（省略 winner、candidates 来源信息）：
 * {
 *   key: 'borderLeftWidth',
 *   action: 'write-unset',
 *   selector: '.perspective',
 *   value: 'unset !important',
 *   overridesLibrary: true
 * }
 * 含义：应在业务 .perspective 写 border-left-width: unset !important，不能去删除库里的边框。
 * 此处只决定这一项；其它边的计划及整组 border 的合并由 createBatchStyleClearPlans 处理。
 * 普通节点或未传 writeContext 时仍返回原清空计划；不统一写 unset，也不统一加 important。
 */
export function createStyleClearPlan(
  target: HTMLElement | null, 
  tabs: ZoneTab[], 
  tab: ZoneTab | null, 
  key: string,
  writeContext?: { resolution: StyleResolution; soloSelector?: string }
): StyleClearPlan {
  const current = tab || tabs.find(item => !item.pseudo)
  // 例：普通 <div className={styles.box} /> 清除 color，直接执行原查询分支。
  // 原读取调用、混合 set/null 不传 writeContext；缺少 Tab 或任一标记也沿用原计划。
  if (!writeContext || !isLibraryStyleTarget(target, current)) {
    return current ? getStyleResolution(current, target).get(key).clearPlan : planClear(key, [], target)
  }
  const { resolution, soloSelector } = writeContext
  const plan = resolution.get(key).clearPlan
  const property = cssPropertyName(key)
  const inlineProperties = readInlineStyleProperties(target)
  // 例：<Button style={{ border: '1px solid red' }} /> 清除 border，仍返回原 JSX 计划，
  // 由原源码范围校验和内联删除/拆分处理，不把这条 JSX style 改成 class 中的 unset !important。
  if (getShorthandFamily(property).some(name => inlineProperties.has(name))) return plan

  // 1. 沿用正常修改样式的选址，只接受已有业务规则，例如源码中的 .perspective。
  // 只有 .kwaid-btn 库规则或选址结果是 host-fallback 时，返回原计划，不新造业务 class 或改变宿主路径。
  const resolveWriteTarget = createStyleWriteTargetResolver(current, target, resolution)
  const writeTarget = resolveWriteTarget(key)
  const hasBusinessTarget = current.sourceRules.some(source =>
    (source.sourceSelector === writeTarget.selector || source.sourceSelector === writeTarget.baseSelector) &&
    (source.isPageStyle || source.isComponentStyle || source.sourceSelector !== source.selectorPart))
  if (writeTarget.source === 'host-fallback' || !hasBusinessTarget) return plan

  // 例：业务 .sideMenu 只有 display:flex，库 .ant-menu-inline 提供 padding:8px 0。
  // 清除 paddingTop 时只为本次清除补读库声明，再由下方原计划向 .sideMenu 写 unset。
  // 不放入公共 sourceRules；已有 JSX/业务声明和 Hover 仍使用原来源、回显及写入优先级。
  let clearResolution: Pick<StyleResolution, 'get'> = resolution
  if (!current.pseudo && !plan.winner) {
    const libraryRule = findCascadeWinnerDetail(target!, property)?.rule
    if (libraryRule) {
      const libraryResolution = createStyleResolution(
        {
          ...current,
          sourceRules: [{
            rule: libraryRule,
            selectorPart: libraryRule.selectorText,
            sourceSelector: libraryRule.selectorText,
            sourceOrder: 0,
            target: target!,
            isPageStyle: false,
            isRuntimeStyle: true,
          }],
        },
        target
      )
      clearResolution = {
        get: name => resolution.get(name).winner ? resolution.get(name) : libraryResolution.get(name),
      }
    }
  }

  // 2. 每个成员都能清除、都有库默认值、且写到同一业务规则，才可以一起覆盖。
  // 例如只剩 border-left 需要清除时，不能写整个 border: unset，抹掉另外三边。
  const members = STYLE_SHORTHANDS[property] || [property]
  for (const name of members) {
    const { winner, candidates, clearPlan } = clearResolution.get(name)
    // 例：.perspective 已是 border-left-width:unset，或 JSX 属性原本为 unsupported，继续返回原计划。
    // 没有当前状态声明也不补写，因此重复清除、原不可写项、常规态与 Hover 的边界仍保留。
    if (!winner?.currentState || clearPlan.action === 'unsupported' || /^unset$/i.test(winner.value.trim())) return plan
    // 例：业务 border-color:red !important 当前赢过库 gray，删除业务值后库仍会接管，需查全部候选。
    // 仅业务 .perspective { color:red }、库没有 color 时，本项没有库候选，下面返回原删除计划。
    const hasLibraryDefault = candidates.some(candidate => {
      const source = candidate.source
      return candidate.currentState && source && !source.isPageStyle && !source.isComponentStyle &&
        source.sourceSelector === source.selectorPart
    })
    // 例：margin-left 写到 .left、margin-right 写到 .right，不能合成一次业务 margin 覆盖；
    // 返回原计划，让外层继续按各成员生成计划，避免把原本不同的写入地址强行合并。
    if (!hasLibraryDefault || resolveWriteTarget(stylePropertyKey(name)).selector !== writeTarget.selector) return plan
  }

  // 3. 单独编辑只换写入地址；unset 的优先级仍由正常写入方法计算。
  const destination = soloSelector ? resolveWriteTarget(key, { selector: soloSelector }) : writeTarget
  // JSX：<Button className={styles.perspective} />；库 CSS：.kwaid-btn:not(.disabled) { border: 1px solid gray; }
  // 输入清除 border，输出 .perspective { border: unset !important; }，用业务规则屏蔽库默认值。
  // 地址与 important 复用正常修改样式的实现；整组的旧声明删除、分组和提交仍由原规划器完成。
  // 单独规则权重已足够且没有原 important 时仍输出 unset；不统一加 important，也不改动普通 set 的处理。
  return {
    ...clearResolution.get(key).clearPlan, key: stylePropertyKey(property), action: 'write-unset', overridesLibrary: true, selector: destination.selector!,
    value: preserveWriteImportant(clearResolution, key, 'unset', destination) as 'unset' | 'unset !important',
  }
}
