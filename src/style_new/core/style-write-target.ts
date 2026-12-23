// @ts-ignore
import { compare } from 'specificity'
import { collectSubjectClassSelectors, isZoneTabNoiseClass } from './build-zone-selectors-from-cssom'
import { calculateSafeSpecificity } from './selector-utils'
import { getRuntimeSelector } from './build-solo-selector'
import { cssPropertyName, getStyleResolution, resolveEffectiveStyleSource } from './style-property'
import type { StyleResolution } from './style-property'
import { resolveZoneFallbackSelector, selectorSubjectStart, splitZoneSelectorState, subjectClassNames } from './zone-tab'
import { STYLE_SHORTHANDS } from './style-shorthand-groups'
import { BORDER_KEYS, BORDER_DETAIL_KEYS } from './shorthand-normalizer'
import type { ZoneSourceRule, ZoneTab } from './zone-tab'

export type StyleWriteCandidate = {
  selector: string
  runtimeSelector?: string
  specificity: NonNullable<ReturnType<typeof calculateSafeSpecificity>>
  sourceOrder: number
}

// 普通 .btn 仍传字符串。只有需要区分外层条件时，才把完整地址放到宿主的 selector 字段。
// 例如 { selector: '.btn', atRules: [{ name: 'media', condition: '(hover: hover)' }] }。
export type FullSelector = {
  selector: string
  atRules: { name: string; condition: string }[]
}

export type StyleWriteTarget = {
  selector: string | null
  /** 只在提交时区分同名规则，原有修改计划仍用上面的字符串 selector 分组。 */
  fullSelector?: FullSelector
  source: 'property-winner' | 'inline' | 'computed-highest-selector' | 'classname-fallback'
    | 'current-rule' | 'host-fallback' | 'scoped-state-fallback' | 'unsupported'
  candidates: StyleWriteCandidate[]
  baseSelector?: string
  reason: string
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

  /**
     todo: 当只有库规则，没有业务规则时，要支持直接往业务规则写如下样式：
      .parent :global {
        .kwaid-btn-secondary:not(.kwaid-btn-disabled) {}
      }
  **/
  if (target.getAttribute('data-library-source') && target.getAttribute('data-zone-selector')) {
    // 修复「应用至全部」把库内部类选成写入地址的问题。
    // 例如源码：<Button className={styles.refreshButton}>刷新</Button>
    // 渲染后：<button class="kwaid-btn-secondary pages_ScenePage_index__module__less--refreshButton"
    //               data-library-source="@kwai-design/web-react" data-zone-selector='[".refreshButton"]'>
    // 输入 candidates 同时包含：
    //   库规则：.kwaid-btn-secondary:not(.kwaid-btn-disabled) { background-color: transparent; }
    //   业务规则：:where(.u_ViDAQ) .pages_ScenePage_index__module__less--refreshButton { background: #fff; }
    // 之前直接按权重排序，会选中库规则；这里先保留业务候选，再沿用原排序。
    // 输出候选的 selector 是源码地址 .refreshButton，runtimeSelector 保留编译后的完整地址。
    // 后续据此写回 .refreshButton，而不是尝试改写 .kwaid-btn-secondary:not(...)。
    // 这里只筛选写入候选，sources 中的库规则仍保留，供面板读取当前生效样式。

    // isPageStyle / isComponentStyle 确认业务作用域；最后一项保留没有作用域前缀的 CSS Modules：
    // selectorPart = .pages_ScenePage_index__module__less--refreshButton，sourceSelector = .refreshButton。
    const businessRules = sources.filter(source => source.isPageStyle || source.isComponentStyle ||
      source.sourceSelector !== source.selectorPart)
    // 从已经通过 DOM 匹配的 candidates 中筛选，不能把 sources 中未命中的业务规则加回来。
    // appendState 时两边同样追加状态：.refreshButton 的基础规则可作为新增 :hover 的写入地址。
    const businessCandidates = candidates.filter(candidate => businessRules.some(source =>
      candidate.runtimeSelector === source.selectorPart + (appendState ? pseudo || '' : '')))
    // 只处理已有业务候选的场景；没有业务候选时，继续下方原逻辑。
    if (businessCandidates.length) return businessCandidates.sort(compareWriteCandidates)
  }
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

// 常规态选中 .ant-select-selector 时返回所属的 Select，:hover 和业务插槽沿用原选址。
function getEditableLibraryOwner(target: HTMLElement | null, tab: ZoneTab) {
  const owner = target?.closest?.('[data-zone-selector]')
  if (target && owner !== target && owner?.getAttribute('data-library-source')) {
    const canWriteClass = target.classList.length && !target.hasAttribute('data-drag-insert')
    if (canWriteClass && !tab.linkedSelector && !tab.pseudo) return owner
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
  const resolveOriginal = (key: string, mode?: 'current-rule' | { selector: string }): StyleWriteTarget => {
    // 仅显式传入 { selector } 时进入。例：{ selector: '.perspective' } 返回该源码地址，
    // candidates 保留 CSS Modules 的完整运行时地址和权重，供清除值判断是否需要 important。
    // 原调用传 undefined 或 'current-rule'，都跳过此块，默认选址及其惰性计算顺序保持原样。

    //这种情况会走这里  resolveWriteTarget('border', { selector: '.perspective' }) 
    if (typeof mode === 'object') {
      const source = tab.sourceRules.find(source => source.sourceSelector === mode.selector)
      let runtimeSelector = source?.selectorPart || mode.selector.replace(/:global\((\.[\w.-]+)\)/g, '$1')
      if (!source) {
        // 例：首次写 .row:nth-child(2) .perspective 尚无 CSSOM 规则，沿 DOM 还原两段运行时类名。
        // 已存在的规则直接使用上面的 selectorPart，保留原作用域，不重新拼接或缩短选择器。
        for (let element: Element | null = target; element; element = element.parentElement) {
          runtimeSelector = getRuntimeSelector(element, runtimeSelector)
        }
      }
      // 单独规则可能只有 .perspective，也可能带 :nth-child。源码类名要先映射成
      // CSS Modules 运行时地址，再比较权重；“单独编辑”不等于优先级一定够高。
      return {
        selector: mode.selector, source: 'current-rule', reason: 'explicit-selector',
        candidates: [{ selector: mode.selector, runtimeSelector,
          specificity: calculateSafeSpecificity(runtimeSelector)!, sourceOrder: source?.sourceOrder ?? -1 }],
      }
    }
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
    // .btn 的 .9 !important 盖住 @media 中 .btn:hover 的 .7 时，保留选中的 .7 供媒体写入和连续拖动复用。
    if (tab.pseudo && winner && winner !== property.winner) property.stateWinner = winner
    // 这里如果判定为第三方组件自身样式，找到该组件对应的classname去进行样式修改，而不是找Antd的样式规则
    if (winner?.source?.isRuntimeStyle) return getDefaultTarget()
    if (winner?.currentState && !winner.inline && winner.source?.isPageStyle === false) {
      const fallback = getDefaultTarget()
      if (fallback.source === 'host-fallback') {
        // Ant 内部节点没有源码标记，但生效规则属于当前组件时，保留完整业务地址。
        // 例如 .card .ant-card-body 不能退回面板的 .ant-card-body，否则间距会从 Ant 基础规则补值。
        const keepComponentSource = winner.source.isComponentStyle && winner.label !== fallback.selector &&
          !!target?.classList.length && !target.hasAttribute('data-drag-insert')
        if (!keepComponentSource) return fallback
      } else if (fallback.source !== 'classname-fallback') {
        // 其余场景保留默认选址；原有 classname-fallback 仍沿用下方 winner。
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

  // <Select className={styles.filterSelect} /> 内的 .ant-select-selector 只选 .filterSelect 下的规则，
  // 跳过全页共享的 .ant-select .ant-select-selector，避免改到其他 Select。
  const collectLibraryChildCandidates = (owner: Element) => {
    const pathClasses = new Set(owner.getAttribute('data-zone-selector')!.match(/\.[\w-]+/g))
    const ownerClasses = collectSubjectClassSelectors(owner).filter(name => pathClasses.has(name))
    // 同时有 .filterSelect 和 .compact 时沿用原选址，避免改到其他复用 .compact 的组件。
    if (ownerClasses.length !== 1) return []

    const ownerClass = ownerClasses[0].slice(1)
    const candidates: StyleWriteCandidate[] = []
    for (const source of tab.sourceRules) {
      const { sourceSelector: selector, selectorPart: runtimeSelector, sourceOrder } = source
      if (source.target !== target || source.isRuntimeStyle || !selector) continue
      const ancestors = selector.slice(0, selectorSubjectStart(selector))
      const ancestorClasses = subjectClassNames(ancestors, owner)
      if (!ancestorClasses.includes(ownerClass)) continue
      // .filterSelect.ant-select-focused 只在聚焦时匹配，常规 padding 写进去会在失焦后消失。
      if (ancestorClasses.some(name => name.endsWith('-focused'))) continue
      const specificity = calculateSafeSpecificity(runtimeSelector)
      if (specificity) candidates.push({ selector, runtimeSelector, specificity, sourceOrder })
    }
    return candidates.sort(compareWriteCandidates)
  }

  return (key: string, mode?: 'current-rule' | { selector: string }): StyleWriteTarget => {
    const destination = resolveOriginal(key, mode)
    // 统一已有 padding 为 11px 或单改上边时选局部规则，首次添加未声明的属性仍用原地址。
    const owner = getEditableLibraryOwner(target, tab)
    const useDefaultRule = mode === 'current-rule' || destination.source === 'host-fallback'
    if (owner && useDefaultRule && resolution.get(key).winner?.currentState) {
      const candidates = collectLibraryChildCandidates(owner)
      if (candidates.length) {
        return {
          selector: candidates[0].selector, source: 'computed-highest-selector', candidates,
          reason: 'specificity-then-source-order',
        }
      }
    }

    // 第三方组件有源码标记，且原选址落到 class 规则时，才检查是否需要补足权重。
    // 显式指定地址、祖先状态联动、inline 和宿主兜底不进入这里，保留原选址结果。
    if (typeof mode !== 'object' && !tab.linkedSelector && target &&
      target.getAttribute('data-library-source') && target.getAttribute('data-zone-selector') &&
      destination.source !== 'inline' && destination.source !== 'host-fallback' && destination.selector) {
      return resolveLibraryBusinessWriteTarget(destination as StyleWriteTarget & { selector: string }, key, tab, target, resolution)
    } else {
      // .btn:active { transition-duration: 90ms; transform: scale(.97); }
      // @media (prefers-reduced-motion: reduce) { .btn:active { transform: none; } }
      // 开启减少动态效果时，只给 transform 补完整地址。复制目标，避免同批的时长也写进媒体块。
      // 关闭时两项都返回原目标。显式指定的 selector 和上方已选定的第三方组件地址维持原样。
      if (destination.selector && typeof mode !== 'object') {
        const fullSelector = resolution.getFullSelector(key, destination.selector)
        if (fullSelector) return { ...destination, fullSelector }
      }
      // 其他操作直接保留原选址结果。
      return destination
    }
  }
}

/**
 * 原业务规则压不住库的 important 样式时，先补元素上的库类，再按需补业务祖先。
 * 这里只返回写入地址；属性值、important 和源码提交仍由原流程处理。
 */
function resolveLibraryBusinessWriteTarget(
  destination: StyleWriteTarget & { selector: string },
  key: string,
  tab: ZoneTab,
  target: HTMLElement,
  resolution: StyleResolution
): StyleWriteTarget {
  // 1. 间距、圆角和边框检查整组，其他简写按已有关系展开，普通属性只检查自身。
  const property = cssPropertyName(key)
  const group = ['margin', 'padding', 'border-radius', 'border'].find(name =>
    property === name || STYLE_SHORTHANDS[name].includes(property) ||
    (name === 'border' && BORDER_KEYS.some(key => cssPropertyName(key) === property)))
  const properties = STYLE_SHORTHANDS[group || property] || [property]
  // 2. 确认原地址来自已有业务规则，例如 .sideMenuItem；找不到就不凭空生成覆盖地址。
  const base = tab.sourceRules.find(source => source.sourceSelector === destination.selector &&
    (source.isPageStyle || source.isComponentStyle || source.sourceSelector !== source.selectorPart))
  if (!base) return destination
  // 3. 找出这些属性参与竞争的库 important 声明；普通库声明仍交给原 important 逻辑。
  // padding 检查四边，避免改完左边后，右边又选回较弱的规则；color 只检查自身。
  const competitors = properties.flatMap(name => resolution.get(name).candidates.filter(candidate => {
    const source = candidate.source
    return candidate.currentState && candidate.important && !candidate.inline && candidate.specificity && source &&
      !source.isPageStyle && !source.isComponentStyle && source.sourceSelector === source.selectorPart
  }))
  if (!competitors.length) return destination
  // 4. 先比较权重，同权重再比较顺序；已有 030 业务规则能赢过库的 030 时，直接复用。
  const covers = (candidate: StyleWriteCandidate) => competitors.every(competitor => {
    const order = compare(candidate.specificity, competitor.specificity)
    return order > 0 || (order === 0 && candidate.sourceOrder > competitor.sourceOrder)
  })
  const original = destination.candidates.find(candidate => candidate.selector === destination.selector) || {
    selector: destination.selector, runtimeSelector: base.selectorPart,
    specificity: calculateSafeSpecificity(base.selectorPart)!, sourceOrder: base.sourceOrder,
  }
  if (covers(original)) return destination

  // 5. 原地址不够强才补当前元素上的库类，例如 .sideMenuItem → .sideMenuItem:global(.ant-menu-item)。
  // selector 用于写 Less，库类保留 global；runtimeSelector 用编译后的类名算实际权重。
  let selector = destination.selector
  let runtimeSelector = original.runtimeSelector || base.selectorPart
  const librarySubject = splitZoneSelectorState(competitors[0].source!.selectorPart).subject
  const libraryClasses = subjectClassNames(librarySubject, target)
    .filter(name => target.classList.contains(name) && !name.startsWith('css-') && !/^u_/.test(name))
  const currentClasses = subjectClassNames(splitZoneSelectorState(runtimeSelector).subject, target)
  const missingClasses = libraryClasses.filter(name => !currentClasses.includes(name))
  if (libraryClasses.length) {
    const state = splitZoneSelectorState(selector)
    // 原地址已有 .ant-menu-item 时只改成 global，不重复添加；缺少的库类才补上。
    let subjectSelector = state.matchSelector
    libraryClasses.filter(name => currentClasses.includes(name)).forEach(name => {
      subjectSelector = subjectSelector.replace(new RegExp(`\\.${name}(?![\\w-])`, 'g'), `:global(.${name})`)
    })
    selector = `${subjectSelector}${missingClasses.map(name => `:global(.${name})`).join('')}${state.pseudo || ''}`
    const runtimeState = splitZoneSelectorState(runtimeSelector)
    runtimeSelector = `${runtimeState.matchSelector}${missingClasses.map(name => `.${name}`).join('')}${runtimeState.pseudo || ''}`
  }
  // 6. 每次补条件后重新计算权重，够用就停止，不固定补几层。
  // 只从同一文件、同一 CSS Modules 范围找业务祖先，防止跨到其他组件；无业务类的包装层跳过。
  const candidate = () => ({ selector, runtimeSelector,
    specificity: calculateSafeSpecificity(runtimeSelector)!, sourceOrder: base.sourceOrder })
  const sourceFile = target.dataset.loc && JSON.parse(target.dataset.loc).files?.less
  const modulePrefix = Array.from(target.classList).find(name => name.includes('__module__less--'))?.split('--')[0]
  for (let ancestor = target.parentElement; !covers(candidate()) && ancestor; ancestor = ancestor.parentElement) {
    const ancestorLoc = ancestor.getAttribute('data-loc')
    const ancestorFile = ancestorLoc && JSON.parse(ancestorLoc).files?.less
    if (sourceFile && ancestorFile && sourceFile !== ancestorFile) break
    const ancestorModules = Array.from(ancestor.classList).filter(name => name.includes('__module__less--'))
    if (modulePrefix && ancestorModules.length && !ancestorModules.some(name => name.startsWith(modulePrefix + '--'))) break
    const parentSelector = collectSubjectClassSelectors(ancestor)[0]
    if (!parentSelector) continue
    const parentRuntime = getRuntimeSelector(ancestor, parentSelector)
    const ancestorClasses: string[] = runtimeSelector.slice(0, runtimeSelector.length - splitZoneSelectorState(runtimeSelector).subject.length)
      .match(/\.[a-zA-Z_][a-zA-Z0-9_-]*/g) || []
    if (!ancestorClasses.includes(parentRuntime)) {
      // 地址还没有这个祖先：补 .sideMenu，020 → 030，足够覆盖时不再往上找。
      selector = `${parentSelector} ${selector}`
      runtimeSelector = `${parentRuntime} ${runtimeSelector}`
    } else {
      // 已有 .sideMenu 但仍不够：尝试补该祖先上实际匹配的库类，不重复业务类凑权重。
      // 例如同为 030 且库排在后面，补成 .sideMenu:global(.ant-menu-inline) ...，变为 040。
      const libraryPath = competitors[0].source!.selectorPart
      const ancestorPath = libraryPath.slice(0, libraryPath.length - librarySubject.length).trim()
      const parentClasses = subjectClassNames(splitZoneSelectorState(ancestorPath).subject, ancestor)
        .filter(name => ancestor.classList.contains(name) && !ancestorClasses.includes(`.${name}`))
      if (parentClasses.length) {
        selector = selector.replace(parentSelector, parentSelector + parentClasses.map(name => `:global(.${name})`).join(''))
        runtimeSelector = runtimeSelector.replace(parentRuntime, parentRuntime + parentClasses.map(name => `.${name}`).join(''))
      }
    }
  }
  // 7. 仍不够就保留原地址；够用则返回新地址及原业务地址，供后续写入和清除使用。
  // 例如 selector 为 .sideMenu .sideMenuItem:global(.ant-menu-item)，baseSelector 为 .sideMenuItem。
  if (!covers(candidate())) return destination
  return { ...destination, selector, baseSelector: destination.selector,
    candidates: [candidate()], reason: 'library-important-business-scope' }
}
