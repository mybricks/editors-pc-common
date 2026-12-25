import { classMatchesShortName } from './css-modules-match'
import { splitTopLevelSelectors, calculateSafeSpecificity } from './selector-utils'
import { collectSubjectClassSelectors, getLibraryTagScope } from './build-zone-selectors-from-cssom'
// @ts-ignore
import { compare } from 'specificity'
import { stylePropertyKey } from './style-shorthand-groups'
import { isLibraryStyleTarget } from './style-property'
import { selectorSubjectStart, splitAncestorState, splitZoneSelectorState, subjectClassNames } from './zone-tab'
import type { ZoneSourceRule, ZoneTab } from './zone-tab'

export function getSoloSourceRules(tab: ZoneTab): ZoneSourceRule[] {
  return Array.from(new Set([...tab.baseRules, ...tab.sourceRules]))
}

// 常规面板的 .dataTable .ant-table-tbody > tr > td 返回 .dataTable，供定位、写入和恢复共用。
// 父级联动及其不带 tab 的递归调用仍生成 .area:hover td，不附加单格行列号。
export function getLibrarySoloScope(tab?: ZoneTab | null) {
  if (tab?.target && !tab.linkedSelector) return getLibraryTagScope(tab.target, tab.selector)
}

function getChildIndex(element: Element): number {
  const parent = element.parentElement
  if (!parent) return 1
  return Array.from(parent.children).indexOf(element) + 1
}

function isOnlyChild(element: Element): boolean {
  return element.parentElement?.children.length === 1
}

export function appendNthChild(selector: string, index: number): string {
  const pseudoMatch = selector.match(/(:{1,2}[a-zA-Z\-]+(?:\([^)]*\))?\s*)$/)
  if (pseudoMatch) {
    const insertAt = selector.lastIndexOf(pseudoMatch[1])
    return `${selector.slice(0, insertAt)}:nth-child(${index})${selector.slice(insertAt)}`
  }
  return `${selector}:nth-child(${index})`
}

function omitTopLevelFirstChild(segments: string[]): string[] {
  // 顶层运行时常混入编辑器容器等非源码兄弟节点；顶层的第一个节点无需参与页面内定位。
  return segments[0]?.includes(':nth-child(1)') ? segments.slice(1) : segments
}

function getSourceZoneClassName(element: Element): string | null {
  const classNames = (element.getAttribute('data-zone-classnames') || '')
    .split(/[\s,]+/)
    .filter(Boolean)
  return classNames[0] || null
}

/**
 * 单独编辑规则会写回源码，因此只使用 data-zone-classnames 提供的源码类名。
 * 只取第一个类，避免把 visible 等运行时状态类写入稳定定位路径。
 */
function getZoneClassSelector(element: Element): string | null {
  const className = getSourceZoneClassName(element)
  return className && getRuntimeZoneClassSelector(element) ? `.${className}` : null
}

/** 将源码类名映射到当前 DOM 上经过 CSS Modules 编译的运行时类名。 */
function getRuntimeZoneClassSelector(element: Element): string | null {
  const sourceClassName = getSourceZoneClassName(element)
  if (!sourceClassName) return null
  const runtimeClass = Array.from(element.classList).find(
    (className) => classMatchesShortName(className, sourceClassName) || className === sourceClassName
  )
  return runtimeClass ? `.${runtimeClass}` : null
}

// 例：DOM class="components_Button_index__module__less--perspective"，输入 .perspective，
// 输出 .components_Button_index__module__less--perspective，供单独清除比较实际 CSS 权重。
// 这里只开放已有转换函数；函数体和原调用方不变，不新增或删除 :nth-child 等定位条件。
export function getRuntimeSelector(element: Element, sourceSelector: string): string {
  const runtimeClasses = Array.from(element.classList)
  return sourceSelector.replace(/\.([a-zA-Z_][a-zA-Z0-9_-]*)/g, (classToken, className) => {
    const runtimeClass = runtimeClasses.find((candidate) => classMatchesShortName(candidate, className))
    return runtimeClass ? `.${runtimeClass}` : classToken
  })
}

function getCssModulePrefix(element: Element): string | null {
  const runtimeClass = Array.from(element.classList).find((className) => {
    const separator = className.lastIndexOf('--')
    return separator > 0 && className.slice(0, separator).includes('_')
  })
  if (!runtimeClass) return null
  return runtimeClass.slice(0, runtimeClass.lastIndexOf('--'))
}

function isOutsideSoloModule(element: Element, targetDom: Element): boolean {
  const targetPrefix = getCssModulePrefix(targetDom)
  const currentPrefix = getCssModulePrefix(element)
  return !!targetPrefix && !!currentPrefix && currentPrefix !== targetPrefix
}

function normalizeSelector(selector: string): string {
  return selector.replace(/\s+/g, ' ').trim()
}

function isRelevantSoloSelector(expectedSelector: string, candidateSelector: string): boolean {
  if (
    candidateSelector === expectedSelector ||
    candidateSelector.endsWith(` ${expectedSelector}`)
  ) {
    return true
  }

  if (!candidateSelector.includes(':nth-child(')) return false

  const expectedSegments = expectedSelector.split(' ')
  const tailSegments = expectedSegments.slice(-2)
  const targetTail = expectedSegments[expectedSegments.length - 1]

  // 短规则必须包含当前选中元素本身：父级单独的 nth-child 规则不能让子元素进入单独编辑。
  return candidateSelector === targetTail || candidateSelector === tailSegments.join(' ')
}

type MatchedSoloRule = {
  rule: CSSStyleRule
  selector: string
}

export type SavedSoloRule = {
  body: string
  selector: string
  declarationKeys: string[]
}

export type SavedSoloStyle = SavedSoloRule & {
  rules: SavedSoloRule[]
}

function findMatchingSoloRules(root: Document | ShadowRoot, selector: string): MatchedSoloRule[] {
  const expectedSelector = normalizeSelector(selector)
  const matches: MatchedSoloRule[] = []
  const inspectRules = (rules: CSSRuleList | CSSRule[] | undefined | null): void => {
    if (!rules) return
    for (const rule of Array.from(rules)) {
      // CSSMediaRule 等分组规则也可能包含用户写入的单独样式。
      const nestedRules = (rule as any).cssRules as CSSRuleList | undefined
      if (nestedRules) inspectRules(nestedRules)

      const selectorText = (rule as CSSStyleRule).selectorText
      if (!selectorText) continue
      const matchedSelector = splitTopLevelSelectors(selectorText).find((part) => {
        const normalized = normalizeSelector(part)
        return isRelevantSoloSelector(expectedSelector, normalized)
      })
      if (matchedSelector) {
        matches.push({ rule: rule as CSSStyleRule, selector: normalizeSelector(matchedSelector) })
      }
    }
  }

  for (const sheet of Array.from(root.styleSheets)) {
    try {
      inspectRules(sheet.cssRules || sheet.rules)
    } catch {
      // 跨域样式表无法读取，跳过即可。
    }
  }
  return matches
}

function resolveSourceSelector(
  sourceSelector: string,
  runtimeSelector: string,
  matchedRuntimeSelector: string,
): string {
  const normalizedRuntimeSelector = normalizeSelector(runtimeSelector)
  const runtimeSegments = normalizedRuntimeSelector.split(' ')
  const matchedSegments = matchedRuntimeSelector.split(' ')
  const sourceSegments = normalizeSelector(sourceSelector).split(' ')
  const lastRelevantStart = runtimeSegments.length - matchedSegments.length
  let matchedStartIndex = -1

  for (let start = Math.max(0, runtimeSegments.length - 2); start <= lastRelevantStart; start += 1) {
    if (runtimeSegments.slice(start, start + matchedSegments.length).join(' ') === matchedRuntimeSelector) {
      matchedStartIndex = start
      break
    }
  }

  if (matchedStartIndex < 0) {
    return sourceSelector
  }

  return sourceSegments.slice(matchedStartIndex, matchedStartIndex + matchedSegments.length).join(' ')
}

function findTargetTailNthRules(
  root: Document | ShadowRoot,
  targetDom: Element,
  baseSelector: string,
): MatchedSoloRule[] {
  const baseTail = baseSelector.trim().split(/\s+/).pop() || baseSelector
  const matches: MatchedSoloRule[] = []
  const inspectRules = (rules: CSSRuleList | CSSRule[] | undefined | null): void => {
    if (!rules) return
    for (const rule of Array.from(rules)) {
      const nestedRules = (rule as any).cssRules as CSSRuleList | undefined
      if (nestedRules) inspectRules(nestedRules)

      const selectorText = (rule as CSSStyleRule).selectorText
      if (!selectorText) continue
      const matchedSelector = splitTopLevelSelectors(selectorText).find((part) => {
        const lastSegment = part.trim().split(/\s+/).pop() || ''
        if (!lastSegment.includes(':nth-child(')) return false
        try {
          return targetDom.matches(part)
        } catch {
          return false
        }
      })
      if (matchedSelector) {
        matches.push({
          rule: rule as CSSStyleRule,
          selector: appendNthChild(baseTail, getChildIndex(targetDom)),
        })
      }
    }
  }

  for (const sheet of Array.from(root.styleSheets)) {
    try {
      inspectRules(sheet.cssRules || sheet.rules)
    } catch {
      // 跨域样式表无法读取，跳过即可。
    }
  }
  return matches
}

/**
 * 用当前节点 classList 构造单独编辑选择器。
 *
 * 不使用编辑器注入的匿名 div：它们不会存在于写回后的页面源码中。
 * 例如：.section:nth-child(8) .cardGrid:nth-child(2)
 *       .testCard:nth-child(3) .testCardExpect:nth-child(2)
 */
export const buildSoloSelector = (
  targetDom: Element,
  baseSelector: string,
  componentRoot?: Element | null,
  options?: { keepTopLevelFirstChild?: boolean; stateAncestor?: Element; linkedSelector?: string; sourceRules?: readonly ZoneSourceRule[]; tab?: ZoneTab | null },
): string => {
  // 单行表头只加 th:nth-child(3)，多行表体用 tr:nth-child(2) > td:nth-child(4) 避免改到整列。
  if (getLibrarySoloScope(options?.tab)) {
    const segments = baseSelector.split(' > ')
    let node = targetDom
    for (let i = segments.length - 1; i >= 0; i--) {
      if (node === targetDom || !node.matches(':only-of-type')) {
        segments[i] = appendNthChild(segments[i], getChildIndex(node))
      }
      node = node.parentElement!
    }
    return segments.join(' > ')
  }
  // 只适配有源码标记的第三方组件；其他单独定位及祖先状态联动继续使用原生成过程。
  if (options?.sourceRules && !options.linkedSelector && isLibraryStyleTarget(targetDom, options.tab)) {
    return buildLibrarySoloSelector(targetDom, baseSelector, componentRoot, options.sourceRules)
  }

  // 有联动变体情况下，生成带有nth-child的选择器，例如：.statItem:nth-child(2):hover .statValue:nth-child(1)
  if (options?.stateAncestor && options.linkedSelector) {
    const pseudo = splitAncestorState(options.linkedSelector)!.pseudo
    // 单独编辑需区分当前祖先实例；已有祖先 solo 范围保持固定。
    let ancestorSelector = options.linkedSelector.slice(0, selectorSubjectStart(options.linkedSelector)).trim()
    if (!ancestorSelector.includes(':nth-child(')) {
      const ancestorBase = ancestorSelector.slice(0, -pseudo.length)
      ancestorSelector = `${buildSoloSelector(options.stateAncestor, ancestorBase, componentRoot, {
        keepTopLevelFirstChild: true,
      })}${pseudo}`
    }
    // 祖先以内是源码定位范围，首节点也必须保留，不能按编辑器顶层节点省略。
    const descendantSelector = buildSoloSelector(targetDom, baseSelector, options.stateAncestor, {
      keepTopLevelFirstChild: true,
    })
    return `${ancestorSelector} ${descendantSelector}`
  }
  const baseTail = baseSelector.trim().split(/\s+/).pop() || baseSelector
  const segments: string[] = []
  let hasTargetSegment = false
  let current: Element | null = targetDom

  while (current && current !== componentRoot) {
    if (isOutsideSoloModule(current, targetDom)) break
    const zoneClassSelector = getZoneClassSelector(current)
    if (zoneClassSelector) {
      const selector = current === targetDom ? baseTail : zoneClassSelector
      if (current === targetDom && isOnlyChild(current)) {
        // 末级仍需保留基础 selector；唯一子节点不需要 nth-child(1) 区分。
        segments.unshift(selector)
      } else if (!isOnlyChild(current)) {
        segments.unshift(appendNthChild(selector, getChildIndex(current)))
      }
      if (current === targetDom) hasTargetSegment = true
    }
    current = current.parentElement
  }

  // 目标自身没有 data-zone-classnames 时，上面的循环拼不出它这一段；
  // 末尾补上目标自己的类名 + nth-child，保证 selector 命中目标nth元素而不是父级。
  if (!hasTargetSegment && segments.length) {
    segments.push(isOnlyChild(targetDom)
      ? baseTail
      : appendNthChild(baseTail, getChildIndex(targetDom)))
  }

  // 未标记区域沿用原 selector，保证第三方元素等既有场景不退化。
  const filteredSegments = options?.keepTopLevelFirstChild ? segments : omitTopLevelFirstChild(segments)
  return filteredSegments.length ? filteredSegments.join(' ') : baseTail
}

// 例如 <Card className={styles.tagsCard}> 生成两个 section，各有一个 .ant-card-body。
// 选中第二个时返回 .tagsCard > section:nth-child(2) > .ant-card-body，避免两个区域共用坐标。
export function buildInnerFreedomSelector(
  target: HTMLElement,
  owner: HTMLElement,
  baseSelector: string,
  componentRoot: Element,
) {
  const ownerClass = getZoneClassSelector(owner)
  if (!ownerClass) return null
  const scope = buildSoloSelector(owner, ownerClass, componentRoot, { keepTopLevelFirstChild: true })
  const subject = baseSelector.slice(selectorSubjectStart(baseSelector))
  if (owner.querySelectorAll(subject).length === 1) return `${scope} ${subject}`

  const segments = []
  for (let node = target; node !== owner; node = node.parentElement!) {
    const segment = node === target ? subject : node.localName
    segments.unshift(isOnlyChild(node) ? segment : appendNthChild(segment, getChildIndex(node)))
  }
  return [scope, ...segments].join(' > ')
}

/** 单独编辑先绑定自身业务类，再按需补足共享 important 规则的权重，始终保留元素序号。 */
function buildLibrarySoloSelector(
  target: Element, baseSelector: string, componentRoot: Element | null | undefined,
  sources: readonly ZoneSourceRule[]
): string {
  // 1. 找出选中元素自己的业务类（如 .sideMenuItem）；没有业务类时保留原定位方式。
  const businessSelectors = collectSubjectClassSelectors(target)
  const sourceSelector = getZoneClassSelector(target)
  const businessSelector = businessSelectors.find(selector => selector === sourceSelector) || businessSelectors[0]
  if (!businessSelector) return buildSoloSelector(target, baseSelector, componentRoot)
  // 2. 用业务类和当前状态生成带祖先路径的单独地址，保留元素序号以区分相邻项。
  const state = splitZoneSelectorState(baseSelector)
  let selector = buildSoloSelector(target, businessSelector + (state.pseudo || ''), componentRoot, { keepTopLevelFirstChild: true })
  // 唯一子节点也保留序号，让宿主始终按单独规则写入，不回退到公共 class。
  if (isOnlyChild(target)) selector = appendNthChild(selector, getChildIndex(target))
  // 3. 把源码类名换成 DOM 上实际的 CSS Modules 类名，只用于后续权重比较。
  let runtimeSelector = selector
  for (let element: Element | null = target; element; element = element.parentElement) {
    runtimeSelector = getRuntimeSelector(element, runtimeSelector)
  }
  // 4. 收集当前状态下的 important 竞争规则，每条规则的权重、主体和祖先路径只算一次。
  // 手写 nth-child 规则也会覆盖当前元素，不能仅凭序号把它排除。
  const competitors = sources.flatMap(source => {
    const parsed = splitZoneSelectorState(source.selectorPart)
    if ((parsed.pseudo && parsed.pseudo !== state.pseudo) || !source.rule.style.cssText.includes('!important')) return []
    return [{ source, specificity: calculateSafeSpecificity(source.selectorPart)!,
      subject: parsed.subject,
      ancestorPath: source.selectorPart.slice(0, selectorSubjectStart(source.selectorPart)),
    }]
  })
  // 5. 比较当前地址与竞争规则的权重；已经足够时直接返回，不再补类或祖先。
  const covers = () => {
    const specificity = calculateSafeSpecificity(runtimeSelector)!
    // 重新生成到已保存的完整地址时，不再与自身竞争，避免连续编辑把地址越加越长。
    return competitors.every(candidate => candidate.source.sourceSelector === selector ||
      compare(specificity, candidate.specificity) > 0)
  }
  if (covers()) return selector
  // 6. 权重不够时，先补选中元素实际拥有的库类；源码中保留 global，避免被 module.less 局部化。
  const businessClasses = businessSelectors.map(name => getRuntimeSelector(target, name).slice(1))
  const libraryClasses = Array.from(new Set(competitors.flatMap(candidate =>
    subjectClassNames(candidate.subject, target))))
    .filter(name => target.classList.contains(name) && !businessClasses.includes(name) &&
      !name.startsWith('css-') && !/^u_/.test(name))
  const subject = splitZoneSelectorState(selector)
  const runtimeSubject = splitZoneSelectorState(runtimeSelector)
  selector = subject.matchSelector + libraryClasses.map(name => `:global(.${name})`).join('') + (subject.pseudo || '')
  runtimeSelector = runtimeSubject.matchSelector + libraryClasses.map(name => `.${name}`).join('') + (runtimeSubject.pseudo || '')
  // 7. 仍不够时向上补真实祖先；地址中已有的祖先只在原段补类，避免把同一祖先重复写成两层。
  for (let ancestor = target.parentElement; !covers() && ancestor && ancestor !== componentRoot; ancestor = ancestor.parentElement) {
    if (isOutsideSoloModule(ancestor, target)) break
    const parentSelector = getZoneClassSelector(ancestor)
    const parentRuntimeClass = parentSelector ? getRuntimeSelector(ancestor, parentSelector).slice(1) : ''
    const parentClasses = Array.from(new Set(competitors.flatMap(candidate =>
      subjectClassNames(candidate.ancestorPath, ancestor))))
      .filter(name => ancestor.classList.contains(name) && !name.startsWith('css-') && !/^u_/.test(name) &&
        name !== parentRuntimeClass)
    if (!parentSelector && !parentClasses.length) continue
    const path = runtimeSelector.slice(0, selectorSubjectStart(runtimeSelector))
    const existing = subjectClassNames(path, ancestor)
    const additions = parentClasses.filter(name => !existing.includes(name))
    if (parentSelector && existing.includes(parentRuntimeClass)) {
      const end = selectorSubjectStart(selector)
      const prefix = selector.slice(0, end).replace(parentSelector,
        parentSelector + additions.map(name => `:global(.${name})`).join(''))
      selector = prefix + selector.slice(end)
      const runtimeEnd = selectorSubjectStart(runtimeSelector)
      const runtimePrefix = runtimeSelector.slice(0, runtimeEnd).replace(`.${parentRuntimeClass}`,
        `.${parentRuntimeClass}` + additions.map(name => `.${name}`).join(''))
      runtimeSelector = runtimePrefix + runtimeSelector.slice(runtimeEnd)
      continue
    }
    let parentScope = parentSelector || ''
    parentScope += additions.map(name => `:global(.${name})`).join('')
    if (!parentScope) continue
    if (!isOnlyChild(ancestor)) parentScope = appendNthChild(parentScope, getChildIndex(ancestor))
    selector = `${parentScope} ${selector}`
    const parentRuntime = getRuntimeSelector(ancestor, parentScope.replace(/:global\((\.[\w.-]+)\)/g, '$1'))
    runtimeSelector = `${parentRuntime} ${runtimeSelector}`
  }
  // 8. 真实 class 和祖先仍不足以超过竞争规则时，最后补目标标签名，不重复 class 凑权重。
  if (!covers()) {
    const sourceStart = selectorSubjectStart(selector)
    const runtimeStart = selectorSubjectStart(runtimeSelector)
    selector = selector.slice(0, sourceStart) + target.localName + selector.slice(sourceStart)
    runtimeSelector = runtimeSelector.slice(0, runtimeStart) + target.localName + runtimeSelector.slice(runtimeStart)
  }
  return selector
}

/**
 * 已保存的单独规则在运行时会经过 CSS Modules 编译；优先匹配完整路径。
 * 短规则直接通过 DOM 匹配 CSSOM，只接受末级带 nth-child 的规则。
 */
function getRuntimeSoloSelector(
  targetDom: Element,
  baseSelector: string,
  componentRoot?: Element | null,
): string | null {
  const baseTail = baseSelector.trim().split(/\s+/).pop() || baseSelector
  const segments: string[] = []
  let hasTargetSegment = false
  let current: Element | null = targetDom

  while (current && current !== componentRoot) {
    if (isOutsideSoloModule(current, targetDom)) break
    const zoneClassSelector = getRuntimeZoneClassSelector(current)
    if (zoneClassSelector) {
      const selector = current === targetDom
        ? getRuntimeSelector(current, baseTail)
        : zoneClassSelector
      if (current === targetDom && isOnlyChild(current)) {
        segments.unshift(selector)
      } else if (!isOnlyChild(current)) {
        segments.unshift(appendNthChild(selector, getChildIndex(current)))
      }
      if (current === targetDom) hasTargetSegment = true
    }
    current = current.parentElement
  }

  // 同上：目标没有 data-zone-classnames 时，末尾补上运行时类名 + nth-child。
  if (!hasTargetSegment && segments.length) {
    const runtimeTarget = getRuntimeSelector(targetDom, baseTail)
    segments.push(isOnlyChild(targetDom)
      ? runtimeTarget
      : appendNthChild(runtimeTarget, getChildIndex(targetDom)))
  }

  const filteredSegments = omitTopLevelFirstChild(segments)
  return filteredSegments.length
    ? filteredSegments.join(' ')
    : getRuntimeSelector(targetDom, baseTail)
}

// 保存和恢复单独编辑模式下的样式
export const getSavedSoloStyle = (
  targetDom: Element,
  baseSelector: string,
  componentRoot?: Element | null,
  root: Document | ShadowRoot = document,
  stateAncestor?: Element,
  linkedSelector?: string,
  sourceRules?: readonly ZoneSourceRule[],
  tab?: ZoneTab | null,
): SavedSoloStyle | null => {
  // 先生成同一份源码 selector，再把 class 映射成 CSS Modules 运行时 class 去找规则
  const sourceSelector = buildSoloSelector(targetDom, baseSelector, componentRoot, { stateAncestor, linkedSelector, sourceRules, tab })
  let runtimeSelector: string | null
  // .dataTable ... th:nth-child(3) 的 dataTable 在祖先上，切回批量时要还原其模块类才能删除单独规则。
  if ((stateAncestor && linkedSelector) || (sourceRules && !linkedSelector && isLibraryStyleTarget(targetDom, tab)) ||
    getLibrarySoloScope(tab)) {
    // 写入和恢复共用同一份定位，只将源码 class 映射为运行时 class。
    runtimeSelector = sourceSelector.replace(/:global\((\.[\w.-]+)\)/g, '$1')
    let current: Element | null = targetDom
    while (current) {
      runtimeSelector = getRuntimeSelector(current, runtimeSelector)
      current = current.parentElement
    }
  } else {
    runtimeSelector = getRuntimeSoloSelector(targetDom, baseSelector, componentRoot)
  }
  const baseTail = baseSelector.trim().split(/\s+/).pop() || baseSelector
  // 唯一子节点等场景可能只生成基础类名；普通类规则不能被认作已保存的单独规则。
  const hasSoloScope = linkedSelector
    ? sourceSelector !== linkedSelector
    : sourceSelector !== baseSelector && sourceSelector !== baseTail
  const matchedRules = runtimeSelector && hasSoloScope ? findMatchingSoloRules(root, runtimeSelector)
    .filter(({ selector }) => !stateAncestor || selector === normalizeSelector(runtimeSelector!) ||
      selector.endsWith(` ${normalizeSelector(runtimeSelector!)}`)) : []
  const targetTailRules = matchedRules.length || stateAncestor
    ? []
    : findTargetTailNthRules(root, targetDom, baseSelector)
  const rawSavedRules = (matchedRules.length ? matchedRules : targetTailRules)
    .filter(({ rule }) => rule.style.length > 0)
    .map(({ rule, selector }): SavedSoloRule => ({
      body: rule.style.cssText,
      // cssText 会合并 flex/flex-flow 等简写，删除时仍需保留实际枚举的长写字段。
      declarationKeys: Array.from({ length: rule.style.length }, (_, index) =>
        stylePropertyKey(rule.style.item(index))
      ),
      selector: matchedRules.length
        ? resolveSourceSelector(sourceSelector, runtimeSelector!, selector)
        : selector,
    }))
  const savedRulesBySelector = new Map<string, SavedSoloRule>()
  rawSavedRules.forEach((savedRule) => {
    const existingRule = savedRulesBySelector.get(savedRule.selector)
    if (existingRule) {
      existingRule.body = `${existingRule.body};${savedRule.body}`
      existingRule.declarationKeys = Array.from(new Set([...existingRule.declarationKeys, ...savedRule.declarationKeys]))
    } else {
      savedRulesBySelector.set(savedRule.selector, { ...savedRule })
    }
  })
  const savedRules = Array.from(savedRulesBySelector.values())
  const primaryRule = savedRules[0]
  if (!primaryRule) return null
  return {
    ...primaryRule,
    rules: savedRules,
  }
}
