import React, { CSSProperties, useCallback, useLayoutEffect, useMemo, useState } from 'react';

import {Panel, Select} from '../../components';
import { OverflowHorizontal } from '../../icons/OverflowHorizontal';
import { OverflowVertical } from '../../icons/OverflowVertical';
import { Eye } from '../../icons/Eye';
import { useEffectiveStyleValue, useStyleChange, useStyleClear, useStyleEditorContext } from '../../context';
import { OVERFLOW_AXIS_KEYS } from '../../../core/overflow';

import type {ChangeEvent, PanelBaseProps} from '../../type';
import css from './index.less'
import lang from '../../../index.i18n'

type OverFlowValueType = Partial<{
  overflowX: CSSProperties['overflowX'];
  overflowY: CSSProperties['overflowY'];
  scrollbarWidth: string;
}>;

export interface OverFlowProps extends PanelBaseProps {
  value: OverFlowValueType;
  onChange: ChangeEvent;
}

const OVERFLOW_KEYS = ['overflow', 'overflowX', 'overflowY'] as const
const SCROLLBAR_KEYS = ['scrollbarWidth']

export const OverFlow = ({ value: fallbackValue, onChange: fallbackOnChange, showTitle, collapse }: OverFlowProps) => {
  const VALUE_OPTIONS = useMemo(() => [
    // {label: '默认', value: 'unset'},
    { label: lang.overflowAuto, value: 'auto' },
    { label: lang.overflowScroll, value: 'scroll' },
    { label: lang.overflowHidden, value: 'hidden' },
    { label: lang.overflowVisible, value: 'visible' }
  ], []);
  const editorContext = useStyleEditorContext()
  const effectiveValue = useEffectiveStyleValue() as OverFlowValueType
  const readValue = (key: keyof OverFlowValueType) => {
    if (editorContext?.getStyleProperty) {
      const winner = editorContext.getStyleProperty(key).winner
      if (!winner?.currentState || winner.value === 'unset') return undefined
      return winner.value.replace(/\s*!important\s*$/i, '') as CSSProperties['overflowX']
    }
    return (editorContext?.effectiveStyle ? effectiveValue : fallbackValue)[key]
  }
  const value = {
    overflowX: readValue('overflowX'),
    overflowY: readValue('overflowY'),
    scrollbarWidth: readValue('scrollbarWidth'),
  }
  const onChange = useStyleChange(fallbackOnChange)
  const { clear } = useStyleClear(OVERFLOW_KEYS, { mode: 'remove-declaration', fallbackOnChange })
  const { clear: clearScrollbar } = useStyleClear(SCROLLBAR_KEYS, { mode: 'remove-declaration', fallbackOnChange })
  const [overflowValue, setOverflowValue] = useState<OverFlowValueType>(value)
  const [forceRenderKey, setForceRenderKey] = useState<number>(Math.random())

  // unset 会在回显层转换成 computedValue（通常是 visible），但它本身只是
  // 清空后用于屏蔽低优先级来源的中和值，不应因此把内容溢出面板展开。
  const overflowSources = OVERFLOW_KEYS.map((key) => editorContext?.effectiveStyle?.[key])
  const hasUnsetSource = overflowSources.some((item) =>
    typeof item?.value === 'string' && /^unset$/i.test(item.value.trim())
  )
  const hasConfiguredSource = overflowSources.some((item) =>
    item && item.type !== 'computed' && !(
      typeof item.value === 'string' && /^unset$/i.test(item.value.trim())
    )
  )
  const effectiveCollapse = collapse !== 'inherited' && hasUnsetSource && !hasConfiguredSource
    ? true
    : collapse

  useLayoutEffect(() => {
    setOverflowValue(value)
  }, [value.overflowX, value.overflowY, value.scrollbarWidth, editorContext?.targetDom])

  const handleAxisChange = (key: keyof OverFlowValueType, next: CSSProperties['overflowX']) => {
    const result = onChange([{ key, value: next }])
    if (result && (result.clearUnsupported || !result.applied)) return
    setOverflowValue(current => ({ ...current, [key]: next }))
  }

  const hideScrollbar = overflowValue.scrollbarWidth === 'none'

  const handleScrollbarChange = (next: string) => {
    if (next === 'visible') {
      const result = clearScrollbar?.()
      if (result?.clearUnsupported || (result && !result.applied)) return
      setOverflowValue(current => ({
        ...current,
        scrollbarWidth: undefined,
      }))
      return
    }
    const result = onChange({ key: 'scrollbarWidth', value: 'none' })
    if (result && (result.clearUnsupported || !result.applied)) return
    setOverflowValue(current => ({
      ...current,
      scrollbarWidth: 'none',
    }))
  }

  const showScrollbarConfig = overflowValue.overflowX === 'auto' || overflowValue.overflowX === 'scroll' ||
    overflowValue.overflowY === 'auto' || overflowValue.overflowY === 'scroll'

  const refresh = useCallback(() => {
    const result = clear?.()
    const scrollbarResult = clearScrollbar?.()
    if (result?.clearUnsupported || (result && !result.applied) ||
      scrollbarResult?.clearUnsupported || (scrollbarResult && !scrollbarResult.applied)) return
    const next = {
      overflowX: editorContext?.getStyleProperty?.('overflowX').winner?.value as CSSProperties['overflowX'],
      overflowY: editorContext?.getStyleProperty?.('overflowY').winner?.value as CSSProperties['overflowY'],
      scrollbarWidth: undefined,
    }
    setOverflowValue(next)
    setForceRenderKey(prev => prev + 1)
  }, [clear, editorContext?.getStyleProperty])

  return (
    <Panel title={lang.overflowPanelTitle} showTitle={showTitle} showReset={true} showDelete={!!clear}
      resetFunction={refresh} collapse={effectiveCollapse}>
      <React.Fragment key={forceRenderKey}>
        {/* 例：横向/纵向菜单跟随各自的半行输入框，显示/隐藏菜单跟随整行输入框，窄视口下自动收窄。 */}
        <Panel.Content>
          {OVERFLOW_AXIS_KEYS.map((key, index) => (
            <Select
              key={key}
              style={{ flex: 1, minWidth: 0, padding: '0 8px' }}
              matchTriggerWidth
              prefix={
                <span className={css.tip}>
                  {index === 0 ? <OverflowHorizontal /> : <OverflowVertical />}
                </span>
              }
              value={overflowValue[key]}
              labelClassName={css.leftLabel}
              labelStyle={overflowValue[key] == null ? { color: '#333333', opacity: 1 } : undefined}
              options={VALUE_OPTIONS}
              onChange={(val) => handleAxisChange(key, val)}
            />
          ))}
        </Panel.Content>
        {showScrollbarConfig && <Panel.Content>
          <Select
            key={`scrollbar-${hideScrollbar}`}
            style={{ flex: 1, minWidth: 0, padding: '0 8px' }}
            matchTriggerWidth
            prefix={<span className={css.tip}><Eye /></span>}
            value={hideScrollbar ? 'hidden' : 'visible'}
            labelClassName={css.leftLabel}
            tip={lang.overflowScrollbarTip}
            options={[
              { label: lang.overflowShowScrollbar, value: 'visible' },
              { label: lang.overflowHideScrollbar, value: 'hidden' },
            ]}
            onChange={handleScrollbarChange}
          />
        </Panel.Content>}
      </React.Fragment>
    </Panel>
  )
}
