import type { CSSProperties } from 'react'

import { deepCopy } from '../../utils'
import { DEFAULT_OPTIONS } from '../StyleEditor'
import {
  getSuggestOptionsByElement,
  splitCSSProperties,
} from '../StyleEditor/helper'
import {
  isPaintStackPropIrrelevantToBorder,
  isPaintStackPropOwnedByTextFill,
  refineEffectedPanel,
} from '../StyleEditor/helper/paint-stack'
import type { GetDefaultConfigurationProps } from '../type'
import type { Options } from '../StyleEditor/type'
import { mapEffectedPanels, normalizeEffectOptions } from './effects-alias'
import { getEffectedCssPropertyAndOptions } from './get-effected-css'
import { buildZoneEffectiveStyle } from './zone-tab'
import { getStyleResolution } from './style-property'
import type { EffectiveStyleValue, ZoneTab } from './zone-tab'
import { toElementArray } from './dom'
import { hasCssVarReference } from './css-var'
import { expandFourShorthand } from './shorthand-normalizer'
import {
  getDefaultValueFunctionMap,
  getDefaultValueFunctionMap2,
  PANEL_MAP,
} from './panel-defaults'
import {
  CSS_TRIVIAL_VALUES,
  hasAuthoredBoxModelDeclaration,
  isBorderPanelMeaningfullyUsed,
  isMeaninglessStylePropForPanel,
} from './panel-effected'

export type SuggestOptionItem = { type: string, config?: any }
export type SuggestOptionsCache = WeakMap<HTMLElement, { options: SuggestOptionItem[], timestamp: number }>

const SUGGEST_OPTIONS_CACHE_TTL = 1500

export function getSuggestOptionsWithCache(realTargetDom: HTMLElement, cache?: SuggestOptionsCache) {
  if (!cache) {
    return getSuggestOptionsByElement(realTargetDom)
  }

  const now = Date.now()
  const cacheItem = cache.get(realTargetDom)
  if (cacheItem && (now - cacheItem.timestamp) < SUGGEST_OPTIONS_CACHE_TTL) {
    return cacheItem.options
  }

  const suggestOptions = getSuggestOptionsByElement(realTargetDom)
  if (suggestOptions) {
    cache.set(realTargetDom, { options: suggestOptions as SuggestOptionItem[], timestamp: now })
  }
  return suggestOptions
}

export function getDefaultConfiguration2 ({value, options}: GetDefaultConfigurationProps) {
  let finalOpen = false
  let finalDisabledSwitch = false
  let finalSelector

  if (!options) {

  } else if (Array.isArray(options)) {

  } else {
    const { plugins, selector, targetDom, defaultOpen = false, disabledSwitch = false } = options
    finalSelector = selector
    finalOpen = defaultOpen
    if (disabledSwitch) {
      // 禁用开关，默认打开
      finalOpen = true
    }
    finalDisabledSwitch = disabledSwitch
  }

  return {
    finalOpen,
    finalSelector,
    finalDisabledSwitch
  } as {
    finalOpen: boolean,
    finalSelector: string,
    finalDisabledSwitch: boolean,
  }
}

/**
 * 为 StyleEditor 组装一次完整的初始化配置。
 *
 * 这个方法同时处理两类输入：
 * 1. 没有真实 DOM（例如只编辑伪类）时，用面板的空白默认值初始化；
 * 2. 有真实 DOM 时，从 CSSOM、样式规则和 value.get() 汇总当前样式。
 *
 * 返回值里的几个字段来源不同，不能混用：
 * - `defaultValue`：面板展示和 CSS 编辑器使用的当前样式快照；
 * - `setValue`：业务 value 中保存的源码样式，主要用于判断用户是否配置过；
 * - `collapsedOptions`：没有自身生效样式的面板；
 * - `readonlyExpandedOptions`：只有继承/UA 值的面板，展开回显但不能当作可删除的自身样式；
 * - `authoredStyle`：规则源码中明确写入的属性，供 Margin、Font 等插件区分源码值和 computed 值。
 */
export function getDefaultConfiguration ({value, options}: GetDefaultConfigurationProps, suggestOptionsCache?: SuggestOptionsCache) {
  // 第一阶段：先准备所有中间结果。后续会根据是否有真实 DOM，选择
  // 「从 CSSOM 取生效值」或「从面板默认值生成空白配置」两条路径。
  let finalOpen = false
  let finalOptions
  /** 自动收起没有生效的 CSS 插件 */
  let autoCollapseWhenUnusedProperty = true;
  let defaultValue: CSSProperties = {}
  let effectiveStyle: Record<string, EffectiveStyleValue> = {}
  let finalSelector
  // value.get() 是业务侧保存的源码样式；先复制，避免本次计算修改外部对象。
  let setValue: Record<string, any> = deepCopy(value?.get?.() || {})

  let getDefaultValue = true
  let dom;
  let effctedOptions: string[] | null = null;
  let effectedFromRulesOnly: string[] = [];
  let effectedFromAncestorsOnly: string[] = [];
  let ownAuthoredStyle: Record<string, any> = {};
  let finnalExcludeOptions: string[] | null = null;

  if (!options) {
    // 没有options，普通编辑器配置使用，直接使用默认的配置，展示全部
    finalOptions = DEFAULT_OPTIONS
  } else if (Array.isArray(options)) {
    // options是一个数组，直接使用
    finalOptions = options
  } else {
    // 对象形式的 options 是带上下文的高级配置：插件列表决定可见面板，
    // targetDom/selector 决定从哪个元素或 CSS 规则读取实际生效样式。
    const { plugins, selector, targetDom, defaultOpen = false, autoOptions = false, exclude, comId } = options
    const zoneTab = options.zoneTab
    dom = targetDom
    finalSelector = selector
    finalOpen = defaultOpen
    // 这里还要再处理一下 
    finalOptions = plugins || DEFAULT_OPTIONS

    // 黑名单
    if (exclude) {
      finnalExcludeOptions = exclude
    }

    let realTargetDom: HTMLElement | undefined

    realTargetDom = toElementArray(targetDom)[0] as HTMLElement | undefined

    /** 用户是否配置options */
    const userNoConfig = finalOptions === DEFAULT_OPTIONS
    
    // 未配置插件列表时，或者调用方显式要求 autoOptions 时，允许按实际生效值折叠面板。
    if (userNoConfig || autoOptions) {
      autoCollapseWhenUnusedProperty = true
    }
    // 只有拿到真实元素时才能计算建议面板；伪类等没有 DOM 的场景保留原始插件列表。
    if ((userNoConfig || autoOptions) && !!realTargetDom) {
      finalOptions = getSuggestOptionsWithCache(realTargetDom, suggestOptionsCache) ?? finalOptions
    }


    
    // 引擎可能把多状态选择器编码成 [data-zone-selector='[".a", ".b"]']。
    // realSelectors 用于逐个查规则，realSelector 则作为单值传给伪类/源码读取逻辑。
    const rawSelector = Array.isArray(selector) ? selector[0] : selector;
    const zoneArrayMatch = rawSelector?.match(/\[data-zone-selector=['"]?(\[[^\]]*\])['"]?\]/);

    // realSelectors：完整数组，用于多类名场景（如 [".actionBtn", ".primary"]）覆盖所有规则
    // realSelector：最后一个，用于伪类判断等需要单值的场景
    let realSelectors: string[] = rawSelector ? [rawSelector] : [];
    let realSelector: string | undefined = rawSelector;

    if (zoneArrayMatch) {
      try {
        const selectors: string[] = JSON.parse(zoneArrayMatch[1]);
        realSelectors = selectors;
        realSelector = selectors[selectors.length - 1];
      } catch {}
    }

    const isPseudoSelector = typeof realSelector === 'string' && /:(:)?[a-zA-Z0-9\-\_]+/.test(realSelector);
    const realDom = !!realTargetDom ? realTargetDom : null;

    // 带上选中上下文再取一次 value.get：AI 组件可从 Less 读到原始 flex:1，
    // 而不是 CSSOM 序列化后的 1 1 0%。源码值会覆盖第一次无上下文读取的同名字段。
    try {
      const authored = (value.get as any)?.({
        selector: realSelector,
        focusArea: realDom
          ? { ele: realDom, dataset: (realDom as any).dataset }
          : undefined,
        targetDom: realDom,
      })
      if (authored && typeof authored === 'object') {
        setValue = deepCopy({ ...setValue, ...authored })
      }
    } catch {}

    if (realDom || isPseudoSelector) {
      // 第二阶段 A：有元素或伪类选择器时，读取真正生效的 CSS。
      // getEffectedCssPropertyAndOptions 同时返回：当前样式值、自己规则命中的面板、
      // 祖先继承命中的面板，以及源码中明确声明的 authoredStyle。
      getDefaultValue = false;
      // 当前 Tab 已携带完整求解；目标/selector 不同或来源被排除时走原计算。
      const sharedResult = zoneTab?.selector === realSelector ? zoneTab?.effectedCssResult : undefined
      const [styleValues, options, ownRulesPanels, ancestorPanels, authoredStyle] = sharedResult ?? getEffectedCssPropertyAndOptions(
        realDom,
        realSelectors.length > 1 ? realSelectors : (realSelector ?? ''),
        comId,
        zoneTab,
      );

      if (zoneTab?.excludedStyleKeys?.length) {
        const resolution = getStyleResolution(zoneTab, realDom)
        zoneTab.excludedStyleKeys.forEach(key => {
          // 当前字段只存在于单独规则时，不用该元素的 computed 值冒充公共样式。
          if (!resolution.get(key).winner) delete (styleValues as Record<string, unknown>)[key]
        })
      }
      if (zoneTab) {
        effectiveStyle = sharedResult ? { ...zoneTab.effectiveStyle } : buildZoneEffectiveStyle(
          zoneTab as ZoneTab,
          styleValues as Record<string, unknown>,
          realDom,
        )
      }
      const panelStyleValues = Object.entries(effectiveStyle).reduce<Record<string, unknown>>(
        (result, [key, item]) => {
          result[key] = item.value
          return result
        },
        {},
      )
      const valuesForPanels = zoneTab ? panelStyleValues : styleValues

      effctedOptions = options == null ? options : mapEffectedPanels(options as string[]);
      effectedFromRulesOnly = mapEffectedPanels(ownRulesPanels as string[]);
      effectedFromAncestorsOnly = mapEffectedPanels(ancestorPanels as string[]);
      ownAuthoredStyle = authoredStyle || {};
      // 宿主 value.get() 可能仍返回常规态；伪类的配置和展开状态只来自自己的规则。
      if (zoneTab?.pseudo) setValue = deepCopy(ownAuthoredStyle)
      finalOptions = normalizeEffectOptions(finalOptions)
      // 每个面板只负责生成自己拥有的默认字段；Object.assign 的顺序遵循插件列表顺序。
      finalOptions.forEach((option) => {
        let type, config;
        if (typeof option === 'string') {
          type = option.toLowerCase();
          config = {};
        } else {
          type = option.type.toLowerCase();
          config = option.config || {};
        }
        // @ts-ignore
        if (DEFAULT_OPTIONS.includes(type)) {
          // @ts-ignore TODO: 类型补全
          Object.assign(defaultValue, getDefaultValueFunctionMap[type](valuesForPanels, config));
        }
      });
      // 无 class 的纯标签节点（如 <div>找达人</div>， editconfig不会传入selector，这种情况下会导致 effectiveStyle 始终为 {}，样式面板无法回显。
      // 这种情况下直接用getcomputedValue读取dom获取样式
      if (!zoneTab && realDom && Object.keys(effectiveStyle).length === 0) {
        const computedStyle = window.getComputedStyle(realDom)
        Object.keys(defaultValue).forEach(styleKey => {
          const cssProperty = styleKey.replace(/([A-Z])/g, (m) => `-${m.toLowerCase()}`)
          const computedValue = computedStyle.getPropertyValue(cssProperty).trim() || undefined
          if (!computedValue) return
          effectiveStyle[styleKey] = {
            value: computedValue,
            computedValue,
            type: 'computed',
          }
        })
      }
    }
  }

  // 第二阶段 B：无 DOM/伪类上下文时，仍要把选项统一成标准面板对象，
  // 并用各面板的空白默认值初始化，保证编辑器可以正常挂载。
  finalOptions = normalizeEffectOptions(finalOptions)

  if (getDefaultValue) {
    finalOptions.forEach((option) => {
      let type, config

      if (typeof option === 'string') {
        type = option.toLowerCase()
        config = {}
      } else {
        type = option.type.toLowerCase()
        config = option.config || {}
      }

      // @ts-ignore
      if (DEFAULT_OPTIONS.includes(type)) {
        // @ts-ignore TODO: 类型补全
        Object.assign(defaultValue, getDefaultValueFunctionMap2[type]())
      }
    })
  }

  // 将业务侧保存的简写属性拆成长写，便于后续按属性判断面板是否有自身配置，
  // 也便于和 computedStyle 的字段合并。原始 setValue 仍保留在上面用于判断 shorthand 声明。
  const splitedSetValue = splitCSSProperties(setValue)

  // 历史 CSS 曾将 box-shadow 的四长度格式用于 text-shadow。
  // 浏览器会将该无效声明的计算值回落为 none，但原始声明仍可由 Effects
  // 兼容解析（忽略第四个扩散值），避免已有文字阴影在面板中丢失。
  if (
    !getDefaultValue &&
    splitedSetValue.textShadow &&
    splitedSetValue.textShadow !== 'none' &&
    (!defaultValue.textShadow || defaultValue.textShadow === 'none')
  ) {
    defaultValue.textShadow = splitedSetValue.textShadow
  }

  // 第三阶段：从源码样式反推「用户自己配置过哪些面板」。
  // 这里不能只看拆分后的 0px：padding/margin 的 shorthand 可能在拆分时丢失“明确声明”的语义。
  const setValueEffectedPanels = new Set<string>();
  // splitCSSProperties 会把 margin/padding shorthand 展开成四个 computed 长写，
  // 先基于原始 setValue 记录用户是否明确写入了 box-model 声明，避免 0px 信息丢失。
  (['padding', 'margin'] as const).forEach((panel) => {
    if (hasAuthoredBoxModelDeclaration(setValue, panel)) {
      setValueEffectedPanels.add(panel)
    }
  })
  const setValueBag = splitedSetValue as Record<string, any>
  Object.keys(splitedSetValue).forEach(property => {
    const mapped = PANEL_MAP[property]
    if (
      isMeaninglessStylePropForPanel(
        property,
        setValueBag[property],
        mapped,
        setValueBag,
        setValue
      )
    ) {
      return
    }
    const panel = refineEffectedPanel(property, mapped, setValueBag)
    if (panel) {
      if (panel === 'border' && !isBorderPanelMeaningfullyUsed(setValueBag)) {
        return
      }
      setValueEffectedPanels.add(panel)
    }
  })

  // 只有既没有 CSS 规则生效、也没有源码配置、也不是祖先继承的面板才自动折叠。
  let collapsedOptions: any = [];
  if (effctedOptions) {
    collapsedOptions = finalOptions.map(t => {
      return typeof t === 'string' ? t.toLowerCase() : t?.type.toLowerCase()
    }).filter(t => !effctedOptions.includes(t) && !setValueEffectedPanels.has(t) && !effectedFromAncestorsOnly.includes(t))
  }

  const ownEffectedSet = new Set([...effectedFromRulesOnly, ...Array.from(setValueEffectedPanels)]);
  
  // 祖先继承值需要展开回显，但不能和自身样式混在一起，否则面板会出现可删除标记。
  let readonlyExpandedOptions = Array.from(new Set(effectedFromAncestorsOnly.filter(p => !ownEffectedSet.has(p))));

  // 检测被折叠的面板中是否有 UA/computedStyle 默认值（即 defaultValue 里的属性值与空白默认值不同）。
  // 若直接折叠，用户展开后会看到有值却显示 - 号（可误删），因此将它们移入 readonlyExpandedOptions，
  // 渲染为 collapse='inherited'，展开且无 - 号，与父级继承样式的处理方式保持一致。
  if (collapsedOptions.length > 0) {
    // 折叠前再检查一次 UA/computedStyle 值：例如浏览器给元素补的默认值，
    // 虽然不是用户配置，却应该让面板保持可见并以 inherited/只读方式展示。
    const uaFilledPanels: string[] = [];
    collapsedOptions = collapsedOptions.filter((panelKey: string) => {
      // @ts-ignore
      const emptyValues: Record<string, any> = getDefaultValueFunctionMap2[panelKey]?.() ?? {};
      const diffProps: Array<{prop: string, empty: any, current: any}> = [];
      const hasUAValue = Object.keys(emptyValues).some(prop => {
        const styleBag = defaultValue as Record<string, any>
        // 文字渐变占用的 backgroundImage/clip 等不应让边框/背景面板被当成「有值」而展开
        if (isPaintStackPropOwnedByTextFill(prop, styleBag)) {
          return false
        }
        // 普通背景渐变写在 backgroundImage 上：边框面板空白基准也含该字段，需排除
        if (
          panelKey === 'border' &&
          isPaintStackPropIrrelevantToBorder(prop, styleBag)
        ) {
          return false
        }
        const emptyVal = emptyValues[prop];
        // @ts-ignore
        const currentVal = defaultValue[prop];
        // CSS "无值"关键字，与空字符串视为等价，避免 UA 默认值（如 boxShadow:'none'）被误判为有效值
        const CSS_NONE_KEYWORDS = CSS_TRIVIAL_VALUES
        const normalize = (v: any) => {
          if (v === '' || CSS_NONE_KEYWORDS.has(v)) return null
          // rgba(0,0,0,0) 是 transparent 的 computedStyle 等价形式，统一视为无语义值
          if (v === 'rgba(0, 0, 0, 0)') return null
          return v
        }
        // 空白基准为 '' 的属性（如 borderTopColor）：
        // 其 computedStyle 初始值依赖 currentColor（随 color 属性变化），
        // 无法与"无配置"状态区分，直接跳过，避免误判为有 UA 值。
        // 注：backgroundColor 不属于此类（不继承，初始值固定为 transparent），
        // 已改为 'rgba(0,0,0,0)' 作为空白基准，可正常参与 diff。
        if (emptyVal === '') return false
        // 当前值存在且与空白默认值不同，说明有 UA 或 computed 值填充
        const isDiff = currentVal !== undefined && normalize(currentVal) !== normalize(emptyVal);
        if (isDiff) diffProps.push({ prop, empty: emptyVal, current: currentVal });
        return isDiff;
      });
      if (hasUAValue) {
        uaFilledPanels.push(panelKey);
        return false;
      }
      return true;
    });
    // 将有 UA 值的面板加入 readonlyExpandedOptions（去重，且不能与 ownEffectedSet 重叠）
    const newReadonly = uaFilledPanels.filter(p => !ownEffectedSet.has(p) && !readonlyExpandedOptions.includes(p));
    readonlyExpandedOptions = [...readonlyExpandedOptions, ...newReadonly];
  }

  // cursor: default 是控件节点常见的浏览器/组件默认值，不代表当前元素配置了光标。
  // 这类值不应触发只读展开，否则面板会展开但没有可回显值和删除按钮。
  if (
    String(defaultValue.cursor ?? '').trim().toLowerCase() === 'default' &&
    !ownEffectedSet.has('cursor')
  ) {
    readonlyExpandedOptions = readonlyExpandedOptions.filter(panel => panel !== 'cursor');
    if (finalOptions.some(option => (typeof option === 'string' ? option : option.type).toLowerCase() === 'cursor')) {
      collapsedOptions = Array.from(new Set([...collapsedOptions, 'cursor']));
    }
  }

  // 已有 margin 声明全被 unset 清空时，不再由原始声明或被覆盖的规则撑开面板。
  const marginDeclarations = ['marginTop', 'marginRight', 'marginBottom', 'marginLeft']
    .map(key => effectiveStyle[key])
    .filter(item => item && item.type !== 'computed')
    
  // 如果margin全部都是unset，则margin面板应该折叠
  if (marginDeclarations.length > 0 && marginDeclarations.every(item => item.value === 'unset')) {
    collapsedOptions = Array.from(new Set([...collapsedOptions, 'margin']))
  }

  // CSSOM 会把 flex:1 / 长写都序列化成 flex: 1 11 0%，无法区分简写与单独配置。
  // Less/value.get 有源码简写时以其为准；只有部分长写时仍保留规则中其余字段的贡献。
  // 第四阶段：合并当前源码样式和 CSSOM/规则样式。
  // 有 DOM 时 computed/规则值优先，再用源码值补充；无 DOM 时源码值覆盖空白默认值。
  // flex 单独处理，因为 CSSOM 会把 flex:1 序列化成长写，反过来会改变面板语义。
  const mergeDefaultValue = (): CSSProperties => {
    const merged: Record<string, any> = getDefaultValue
      ? Object.assign(defaultValue, splitedSetValue)
      : Object.assign({}, splitedSetValue, defaultValue)

    // CSSOM 只能提供变量解析后的结果，源码中的 var() 才是后续复用所需的信息。
    // 优先收集 splitCSSProperties 已保留下来的 longhand，再用当前 ZoneTab 的
    // authoredStyle 补齐规则中的 padding/margin shorthand，避免被 computed 值覆盖。
    const authoredVariableValues: Record<string, any> = {}
    const collectAuthoredVariables = (source: Record<string, any>) => {
      ;[
        ['padding', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'],
        ['margin', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft'],
      ].forEach(([shorthand, top, right, bottom, left]) => {
        const rawShorthand = source[shorthand]
        const expanded = hasCssVarReference(rawShorthand)
          ? expandFourShorthand(rawShorthand)
          : null
        if (expanded) {
          ;[top, right, bottom, left].forEach((key, index) => {
            authoredVariableValues[key] = expanded[index]
          })
        }
        ;[top, right, bottom, left].forEach((key) => {
          if (hasCssVarReference(source[key])) {
            authoredVariableValues[key] = source[key]
          }
        })
      })
    }
    collectAuthoredVariables(splitedSetValue)
    collectAuthoredVariables(ownAuthoredStyle)
    Object.assign(merged, authoredVariableValues)

    const flexKeys = ['flex', 'flexGrow', 'flexShrink', 'flexBasis'] as const
    const isPresent = (v: unknown) => v != null && String(v).trim() !== ''
    const hasAuthoredFlex = flexKeys.some((k) => isPresent(splitedSetValue[k]))
    if (hasAuthoredFlex) {
      // 源码简写定义全部三项，清掉 CSSOM 展开项，保持 flex:N 的比例模式。
      // 源码只有部分长写时不能清整组，否则规则里的 flex:0 0 33.3333%
      // 会因为一个 flexGrow:0 而丢失 shrink/basis。
      const hasAuthoredShorthand = isPresent(splitedSetValue.flex)
      flexKeys.forEach((k) => {
        if (isPresent(splitedSetValue[k])) {
          merged[k] = splitedSetValue[k]
        } else if (hasAuthoredShorthand) {
          delete merged[k]
        }
      })
    }
    return merged as CSSProperties
  }

  const finalDefaultValue = mergeDefaultValue()
  return {
    options: finalOptions,
    collapsedOptions,
    readonlyExpandedOptions,
    autoCollapseWhenUnusedProperty,
    defaultValue: finalDefaultValue,
    setValue: Object.assign({}, splitedSetValue),
    authoredStyle: Object.assign({}, ownAuthoredStyle),
    finalOpen,
    finalSelector,
    finnalExcludeOptions,
    targetDom: dom,
    effectiveStyle,
  } as {
    options: Options,
    collapsedOptions: string[]
    readonlyExpandedOptions: string[]
    autoCollapseWhenUnusedProperty: boolean,
    defaultValue: CSSProperties,
    setValue: CSSProperties & Record<string, any>,
    authoredStyle: CSSProperties & Record<string, any>,
    finalOpen: boolean,
    finalSelector: string,
    finnalExcludeOptions: any,
    targetDom: any,
    effectiveStyle: Record<string, EffectiveStyleValue>,
  }
}
