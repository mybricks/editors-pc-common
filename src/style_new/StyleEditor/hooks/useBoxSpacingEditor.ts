import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { useEffectiveStyleValue, useStyleChange, useStyleClear, useStyleEditorContext } from '../context'
import type { ChangeEvent, StyleChangeItem } from '../type'
import { allEqual as allValuesEqual } from '../utils'
import {
  BOX_SPACING_KEYS, createSpacingWritePlans, getUnifiedSpacingValue, normalizeBoxSpacingChange, readBoxSpacingValue,
} from '../../core/box-spacing'
import type { BoxSpacingProperty } from '../../core/box-spacing'
import { useLengthInputDrag } from './useLengthInputDrag'

type Options = {
  property: BoxSpacingProperty
  value: CSSProperties
  onChange: ChangeEvent
}

/** Margin/Padding 共用回显、拖动、单边重置、整组清空和统一配置。 */
export function useBoxSpacingEditor({ property, value, onChange: fallbackOnChange }: Options) {
  const context = useStyleEditorContext()
  const effectiveValue = useEffectiveStyleValue()
  const onChange = useStyleChange(fallbackOnChange)
  const keys: readonly string[] = BOX_SPACING_KEYS[property]
  const groupClear = useStyleClear(keys)
  const externalValue = context?.effectiveStyle ? effectiveValue : value
  const incoming = readBoxSpacingValue(property, externalValue, context?.effectiveStyle)
  // winner已经做了简写的四边拆分，直接拿key去取对应的winner值
  keys.forEach(key => {
    const winner = context?.getStyleProperty?.(key).winner
    if (winner?.currentState) {
      // unset 就清空输入值，不是unset就直接用winner的值
      if (/^unset$/i.test(winner.value.trim())) {
        delete incoming[key]
      } else {
        incoming[key] = winner.value
      }
    }
  })
  // 给输入框的值去掉 !important，例如 16px !important 只显示和编辑 16px；源码需要的 !important 仍由写入逻辑保留。
  // 否则输入框会把 px !important 当成未知单位，退回“默认”，把修改误当成清除。
  // 之前 margin-bottom: 16px !important 修改后会变成 margin-bottom: unset !important
  keys.forEach(key => {
    if (typeof incoming[key] === 'string') {
      incoming[key] = incoming[key].replace(/\s*!important\s*$/i, '')
    }
  })
  const editorOptions = context?.editConfig.options
  if (editorOptions && 'zoneTab' in editorOptions && editorOptions.zoneTab?.pseudo) {
    // 状态写入的即时回显会保留简写压缩后的 0；输入框以 default 为兜底单位，
    // 0px -> 0 会被误判为切换到“默认”并再次清空。仅在间距回显中补齐零的单位。
    keys.forEach(key => {
      if (incoming[key] != null && /^[-+]?0+(?:\.0+)?$/.test(String(incoming[key]).trim())) {
        incoming[key] = '0px'
      }
    })
  }
  const allEqual = (values: Record<string, any>) => keys.every(key => values[key] === values[keys[0]])
  const hasConfiguredSide = keys.some(key => incoming[key] != null)
  const inheritedValues = Object.fromEntries(keys.map(key => [
    key,
    context?.effectiveStyle?.[key]?.computedValue?.trim(),
  ]))
  // 第三方库样式预览
  const computedPreviews = Object.fromEntries(keys.map(key => {
    const item = context?.effectiveStyle?.[key]
    let raw = item?.value
    // 清除后的快照可能仍含旧变量，批量预览读取当前计算值。
    if (item?.type === 'computed' && context?.getStyleProperty) {
      raw = context.getStylePreview?.(key, true)
    }
    const preview = item && item.type === 'computed'
      ? String(raw ?? '').trim()
      : undefined
    return [key, preview && preview !== '0px' && preview !== '0' ? preview : undefined]
  }))
  const unifiedComputedPreview = keys.every(key => computedPreviews[key] !== undefined) &&
    keys.every(key => computedPreviews[key] === computedPreviews[keys[0]])
    ? computedPreviews[keys[0]]
    : undefined
  const hasCompleteInheritedValues = keys.every(key => inheritedValues[key] != null && inheritedValues[key] !== '')
  // 伪类没有自己的 margin/padding 声明时，输入仍保持“未配置”；但编辑器形态需要反映
  // 基础态带来的真实四边值，否则不同的计算值会被空对象误判成统一配置。
  const incomingToggle = !hasConfiguredSide && hasCompleteInheritedValues
    ? allEqual(inheritedValues)
    : allEqual(incoming)
  const [spacingValue, setSpacingValue] = useState(incoming)
  const valueRef = useRef(incoming)
  const [toggle, setToggle] = useState(incomingToggle)
  const [previewValues, setPreviewValues] = useState<Record<string, string | undefined>>({})
  const [forceRenderKey, setForceRenderKey] = useState(0)
  // 批量声明可先于 effectiveStyle 更新，四边值变化也要同步到输入框。
  const standaloneSignature = context?.effectiveStyle && !context.getStyleProperty ? '' : JSON.stringify(incoming)
  useLayoutEffect(() => {
    valueRef.current = incoming
    setSpacingValue(incoming)
    setPreviewValues({})
    setToggle(incomingToggle)
  }, [property, context?.targetDom, context?.effectiveStyle, standaloneSignature, incomingToggle])

  const getConfiguredWinners = useCallback(() => keys
    .map(key => context?.getStyleProperty?.(key).winner)
    .filter(winner => winner?.currentState), [keys, context?.getStyleProperty])

  const commit = useCallback((changes: Record<string, any>, unified = false) => {
    let target: 'current-rule' | undefined = 'current-rule'
    if (unified) {
      const winners = getConfiguredWinners()
      if (winners.length && winners.every(winner => winner!.inline)) target = undefined
    }
    const items: StyleChangeItem[] = unified
      ? [{ key: property, value: changes[keys[0]], target }]
      : Object.entries(changes).map(([key, next]) => ({ key, value: next }))
    const result = onChange(items)
    if (result?.clearUnsupported || (result && !result.applied)) return result
    const next = { ...valueRef.current, ...changes }
    // unset 保留在源码，输入框直接显示未配置，与后续 effectiveStyle 回显一致。
    Object.keys(changes).forEach(key => {
      if (next[key] === 'unset') delete next[key]
    })
    valueRef.current = next
    setSpacingValue(next)
    const previews = Object.fromEntries(Object.entries(changes).map(([key, next]) => [
      key, next == null ? context?.getStylePreview?.(key, true) || undefined : undefined,
    ]))
    setPreviewValues(previous => ({ ...previous, ...previews }))
    return result
  }, [onChange, property, keys, context?.getStylePreview, getConfiguredWinners])

  const handleChange = useCallback((changes: Record<string, any>) => {
    const normalized: Record<string, any> = {}
    let reset = false
    Object.entries(changes).forEach(([key, next]) => {
      const isReset = next == null || String(next).trim() === 'default'
      normalized[key] = normalizeBoxSpacingChange(next)
      reset ||= isReset
    })
    const result = commit(normalized)
    // 原来就是 0/未配置时外部值可能不变，重挂载以清掉 InputNumber 的“默认”草稿。
    if (reset && !result?.clearUnsupported) setForceRenderKey(key => key + 1)
    return result
  }, [commit])

  const refresh = useCallback(() => {
    const result = onChange(keys.map(key => ({ key, value: null })))
    if (result?.clearUnsupported) return result
    valueRef.current = {}
    setSpacingValue({})
    setPreviewValues(Object.fromEntries(keys.map(key => [key, context?.getStylePreview?.(key, true) || undefined])))
    setToggle(true)
    setForceRenderKey(key => key + 1)
    return result
  }, [onChange, keys, context?.getStylePreview])

  const handleUnifiedChange = useCallback((next: string | null) => {
    if (next == null || next === 'default') return refresh()
    return commit(Object.fromEntries(keys.map(key => [key, next])), true)
  }, [commit, keys, refresh])

  // 例如 padding: 4px 4px 4px 3px，拖左侧经过 4px 时面板会合并。按下时记住方向，
  // 继续拖到 7px 仍只提交 paddingLeft。只有从统一图标开始拖动才同时修改四边。
  const dragKey = useRef<string>()
  const getLengthDragProps = useLengthInputDrag(
    undefined,
    next => {
      const key = dragKey.current
      if (key) handleChange({ [key]: next })
      else handleUnifiedChange(next)
    },
    // 例如从 4px 向左拖 12px，外边距可到 -8px，内边距停在 0px。
    { min: property === 'margin' ? -Infinity : 0 }
  )

  // 例如组件库预览的 padding-bottom: 2px 右拖 12px，直接提交 14px，避免失焦被视为只查看预览。
  // 各图标传入自己的单位，3% 右拖 4px 得到 7%，无配置时从输入框显示的数字开始按 px 拖动。
  const getDragProps = (tip: string, key?: string) => {
    const value = spacingValue[key ?? keys[0]]
    const length = /(?:px|%)$/.test(value) ? value : undefined
    const { onMouseDown, ...rest } = getLengthDragProps(length, tip)
    return {
      ...rest,
      onMouseDownCapture: (e: React.MouseEvent) => {
        // padding: 4px 4px 4px 3px，左侧输入 4 后失焦会合并四边。先在图标消失前记住左侧和起点 4，
        // 再在捕获阶段让输入框失焦，避免右拖 4px 立即松手时，迟交的 4px 把 8px 覆盖掉。
        dragKey.current = key
        onMouseDown(e)
        // 上边输入 50 后直接拖左边，也要在鼠标移动前提交上边的 50px。
        if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur()
      }
    }
  }

  const handleExpand = useCallback(() => {
    if (!hasConfiguredSide) {
      const next = Object.fromEntries(keys.map(key => [key, '0px']))
      valueRef.current = next
      setSpacingValue(next)
    }
    setToggle(true)
  }, [hasConfiguredSide, keys])

  const handleSwitchToUnified = useCallback(() => {
    const winners = getConfiguredWinners()
    const configured = context?.getStyleProperty
      ? winners.map(winner => winner!.value)
      : keys.map(key => valueRef.current[key])
    const firstValue = configured.find(next => next != null && String(next).trim() !== '' &&
      !/^(initial|inherit|revert|revert-layer)$/i.test(String(next).trim()))
    // 例如 padding: 6% 拆开再合并只收起输入框，避免把 6% 写成固定像素。
    // 只有 padding-left: 6px 时仍需统一四边，内联的 unset 也算显式配置。
    const alreadyUnified = configured.length === keys.length && allValuesEqual(configured)
    if (firstValue == null || alreadyUnified) {
      setToggle(true)
      return
    }
    let next: string | null = String(firstValue)
    if (!winners.length || !winners.every(winner => winner!.inline)) {
      next = getUnifiedSpacingValue(property, valueRef.current, key =>
        context?.getStylePreview?.(key, true) || context?.effectiveStyle?.[key]?.computedValue
      )
    }
    if (next == null) return
    const result = handleUnifiedChange(next)
    if (result?.clearUnsupported || (result && !result.applied)) return
    setToggle(true)
  }, [property, keys, context?.getStyleProperty, context?.getStylePreview, context?.effectiveStyle, getConfiguredWinners, handleUnifiedChange])

  const canResetSide = (key: string) => {
    if (spacingValue[key] == null) return false
    if (!context?.getStyleProperty) return true
    // 与执行器共用预检；整组可删不代表 JSX 简写能安全拆成三条新长写。
    const plans = createSpacingWritePlans(
      [{ key, value: null }], { get: context.getStyleProperty }, '', context.targetDom || null
    )
    return plans.length > 0 && plans.every(plan => !plan.unsupported)
  }
  const unifiedCanClear = !!groupClear.clear || (!groupClear.disabledReason && keys.some(key => spacingValue[key] != null))
  return {
    spacingValue, toggle, setToggle, previewValues, computedPreviews, unifiedComputedPreview, forceRenderKey,
    handleChange, handleUnifiedChange, getDragProps, handleExpand, handleSwitchToUnified, refresh,
    canResetSide, unifiedCanClear, canReset: unifiedCanClear,
  }
}
