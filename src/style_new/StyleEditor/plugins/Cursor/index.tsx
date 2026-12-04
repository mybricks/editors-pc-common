import React, { CSSProperties, useCallback, useEffect, useMemo, useState } from 'react'

import { Panel, Select } from '../../components'
import { CursorIcon } from '../../icons/CursorIcon'
import { useEffectiveStyleValue, useStyleChange, useStyleEditorContext } from '../../context'

import type { ChangeEvent, PanelBaseProps } from '../../type'
import lang from '../../../index.i18n'
import css from './index.less'

interface CursorProps extends PanelBaseProps {
  value: CSSProperties
  onChange: ChangeEvent
}

// tooltip 内容过长时做截断，避免超长 dataURI 把浮层撑爆
const MAX_TIP_LENGTH = 300

export function Cursor ({onChange: fallbackOnChange, config, showTitle, collapse}: CursorProps) {
  const [forceRenderKey, setForceRenderKey] = useState<number>(Math.random())
  const [isReset, setIsReset] = useState(false)
  const context = useStyleEditorContext()
  const value = useEffectiveStyleValue() as CSSProperties
  const onChange = useStyleChange(fallbackOnChange)
  const CURSOR_OPTIONS = useMemo(() => [
    {label: lang.cursorHelp, value: 'help'},
    {label: lang.cursorPointer, value: 'pointer'},
    {label: lang.cursorText, value: 'text'},
    {label: lang.cursorNotAllowed, value: 'not-allowed'},
    {label: lang.cursorDefault, value: 'default'},
  ], [])

  const cursorSource = context?.effectiveStyle?.cursor
  // 未配置时的 inherit 兜底和 unset 后的计算值不作为已选光标回显。
  const hasConfiguredCursor = !!cursorSource && cursorSource.type !== 'computed' && !(
    typeof cursorSource.value === 'string' && /^unset$/i.test(cursorSource.value.trim())
  )
  // 已有 inherit 声明保留原样，但下拉框留空，也不追加“自定义”选项。
  const cursorValue = hasConfiguredCursor && !/^inherit$/i.test(String(value?.cursor).trim())
    ? value?.cursor
    : undefined
  const [selectedCursorValue, setSelectedCursorValue] = useState<CSSProperties['cursor'] | undefined>(cursorValue)
  // 自定义光标（如 cursor: url("data:image/svg+xml;base64,...") ...）不在预置选项中，
  // 若直接把这段超长原始字符串丢给 Select 展示，会被截断成一堆看似乱码的字符。
  // 这里临时补一个"自定义"选项，让 Select 能匹配到，展示为友好文案，完整值通过 tip 提示。
  const isCustomCursor = typeof cursorValue === 'string'
    && cursorValue.length > 0
    && !CURSOR_OPTIONS.some(({value}) => value === cursorValue)
  const options = isCustomCursor
    ? [{label: lang.cursorCustom, value: cursorValue}, ...CURSOR_OPTIONS]
    : CURSOR_OPTIONS
  const normalizedCursorValue = typeof selectedCursorValue === 'string'
    ? selectedCursorValue.replace(/\s*!important\s*$/i, '').trim().toLowerCase()
    : ''
  const selectedCursorType = CURSOR_OPTIONS.some(({ value }) => value === normalizedCursorValue)
    ? normalizedCursorValue as 'help' | 'pointer' | 'text' | 'not-allowed' | 'default'
    : 'default'
  const tip = isCustomCursor
    ? `{content:'${lang.cursorCustom}: ${
        cursorValue.length > MAX_TIP_LENGTH ? `${cursorValue.slice(0, MAX_TIP_LENGTH)}...` : cursorValue
      }',position:'top'}`
    : undefined

  useEffect(() => {
    setSelectedCursorValue(cursorValue)
    if (isReset && cursorValue != null) {
      setIsReset(false)
    }
  }, [cursorValue, isReset])

  const refresh = useCallback(() => {
    onChange({ key: 'cursor', value: null })
    setSelectedCursorValue(undefined)
    setIsReset(true)
    setForceRenderKey(prev => prev + 1)
  }, [onChange])

  return (
    <Panel title={lang.cursorPanelTitle} showTitle={showTitle} showReset={true} resetFunction={refresh} collapse={collapse}>
      <Panel.Content>
        <React.Fragment key={forceRenderKey}>
          {/* 例：光标输入框宽 220px 时菜单同宽；视口只有 200px 时，菜单收窄至 192px。 */}
          <Select
            style={{padding: '0 8px', paddingRight: 12 }}
            matchTriggerWidth
            value={isReset ? undefined : cursorValue}
            prefix={selectedCursorValue ? <span className={css.cursorPrefix}><CursorIcon type={selectedCursorType} /></span> : undefined}
            labelClassName={`${css.leftLabel}${selectedCursorType === 'help' ? ` ${css.helpLabel}` : ''}`}
            options={options}
            tip={tip}
            onChange={(value) => {
              setSelectedCursorValue(value)
              onChange({key: 'cursor', value})
            }}
          />
        </React.Fragment>
      </Panel.Content>
    </Panel>
  )
}
