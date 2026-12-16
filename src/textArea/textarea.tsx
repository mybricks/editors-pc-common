import React, {useMemo, useCallback, useEffect, useLayoutEffect, useRef, useState} from "react";
import {world} from './icons'
import {Input} from "antd";
import {debounce} from "../util/lodash";
import {EditorProps} from "../interface";
import {useObservable} from "@mybricks/rxui";
import {getOptionsFromEditor, isValid} from "../utils";
import {restoreInlineLineBreaks} from "./restoreInlineLineBreaks";

import css from "./index.less";

export default function ({editConfig}: EditorProps): JSX.Element {
  const { value, options = {}, locales } = editConfig
  const val = value.get()

  const {
    readonly = false,
    style = { height: 100 },
    onEnterSet,
    hCenter,
    vCenter,
    dom,
    width,
    height,
    focusNow,
    selectContent,
    locale = false,
  } = getOptionsFromEditor(options)

  const [useLocale, setUseLocale] = useState(false)
  const [curText, setCurText] = useState(() => {
    // 仅在双击编辑初始化时恢复换行，避免重渲染时用画布旧值覆盖正在输入的内容。
    if (vCenter && typeof val === 'string') {
      return restoreInlineLineBreaks(val, dom)
    }
    return val
  })
  const initialInlineText = useRef<string>()

  const localeEnable = !!locales && !!locale

  const styles = useMemo(() => {
    const textStyle: React.CSSProperties = {}
    if (vCenter && dom) {
      // 双击编辑沿用原文字的排版，避免字体和字间距变化导致回显折行。
      const computedStyle = getComputedStyle(dom)
      textStyle.fontSize = computedStyle.fontSize
      textStyle.fontFamily = computedStyle.fontFamily
      textStyle.fontWeight = computedStyle.fontWeight
      textStyle.fontStyle = computedStyle.fontStyle
      textStyle.letterSpacing = computedStyle.letterSpacing
      textStyle.lineHeight = computedStyle.lineHeight

      // 原文字不自动换行时，编辑框也不折行，但仍保留 Enter 输入的换行。
      if (computedStyle.whiteSpace === 'nowrap') {
      textStyle.whiteSpace = 'pre'
      }
    }
    return Object.assign({}, style, textStyle, {
      height: height || style.height || 100
    })
  }, [])

  const updateVal = useCallback((evt: React.ChangeEvent<HTMLTextAreaElement>) => {
    const text = evt.target.value
    if (vCenter && typeof val === 'string') {
      // <p>甲<br/>乙</p> 回显为「甲\n乙」。没改或改回原文时，回传引擎原值「甲乙」以退出编辑，不记变更。
      if (text === initialInlineText.current) {
        value.set(val)
        return
      }

      // 删光换行后「甲乙」恰好等于引擎原值。仅画布文案用 String 对象通过 !== 比较，
      // 组件库 updateText 会用 String(content) 还原成普通字符串，写入 <p>甲乙</p>。
      if (text === val && initialInlineText.current?.includes('\n') && dom?.dataset.zoneTextEditable) {
        value.set(new String(text))
        return
      }
    }
    value.set(text)
  }, [])

  const openLocale = useCallback(() => {
    if (!locales?.edit) {
      console.error(`未找到 locales.edit`)
      return
    }
    locales.edit({
      value: {
        get() {
          return {
            val,
            curText
          }
        },
        set(item) {
          if (item) {
            setUseLocale(true)

            setCurText(item.getContent('zh'))

            value.set({
              id: item.id
            })
          } else {
            setUseLocale(false)

            setCurText('')
            value.set('')
          }
        }
      }
    })
  }, [curText])

  useEffect(() => {
    if (localeEnable && val && typeof val === 'object' && val.id) {
      setUseLocale(true)

      const item = locales.searchById(val.id)
      if (item) {
        setCurText(item.getContent('zh'))
      } else {
        setCurText(`<未找到文案>`)
      }
    }
  }, [])

  const handleTextareaRef = useCallback((el: HTMLTextAreaElement | null) => {
    if (el) {
      // 浏览器会把「甲\r\n乙」显示为「甲\n乙」，以输入框实际初值判断失焦时是否改过。
      if (vCenter) {
        initialInlineText.current = el.value
      }

      if (focusNow) {
        el.focus();

        if (selectContent) {
          el.select();
        } else {
          const cursorPosition = el.value.length;
          el.setSelectionRange(cursorPosition, cursorPosition);
        }
      }
    }
  }, [])

  const stopPropagation = useCallback((e: React.MouseEvent<HTMLElement>) => {
    e.stopPropagation();
  }, [])

  // 引擎双击编辑文案链路：Enter 使用原生换行，失焦时保存。
  if (vCenter) {
    const nowWidth = width + 10
    const nowHeight = Math.max(styles.height, 26)
    const editorStyle = { ...styles, width: nowWidth, height: nowHeight }

    // 双击编辑框背景跟随主题，避免传入的白底覆盖暗色背景。
    delete editorStyle.background
    delete editorStyle.backgroundColor
    editorStyle.background = 'var(--mybricks-bg-color-main, #FFF)'

    return (
      <div
        className={`${css.textArea} ${css.vCenter}`}
        onMouseDown={stopPropagation}
      >
        <textarea
          ref={handleTextareaRef}
          style={editorStyle}
          onPointerDown={(evt) => {
            if (evt.button === 0) {
              // 保持原生拖选目标，避免缩放后移过外层手柄时选区坐标错位；松开时自动释放。
              evt.currentTarget.setPointerCapture(evt.pointerId);
            }
          }}
          onDoubleClick={stopPropagation}
          onChange={(evt) => {
            setCurText(evt.target.value);
          }}
          onBlur={(evt) => {
            updateVal(evt);
          }}
          disabled={readonly || useLocale}
          value={curText}
        />
        {localeEnable ? (
          <span
            className={`${useLocale ? css.useLocale : ""} ${css.icon}`}
            onClick={openLocale}
            data-mybricks-tip={`多语言`}
          >
            {world}
          </span>
        ) : null}
      </div>
    );
  } else {
    return (
      <div
        className={`${css.textArea}`}
        style={{
          width,
          height,
        }}
      >
        <Input.TextArea
          ref={handleTextareaRef}
          style={styles}
          onDoubleClick={stopPropagation}
          onChange={(evt) => {
            setCurText(evt.target.value);
          }}
          onKeyPress={(evt) => {
            if (onEnterSet) {
              if (evt.shiftKey || evt.key !== "Enter") return;
              updateVal(evt as unknown as React.ChangeEvent<HTMLTextAreaElement>);
            }
          }}
          onBlur={(evt) => {
            updateVal(evt as unknown as React.ChangeEvent<HTMLTextAreaElement>);
          }}
          disabled={readonly || useLocale}
          defaultValue={val}
          value={curText}
        />
        {localeEnable ? (
          <span
            className={`${useLocale ? css.useLocale : ""} ${css.icon}`}
            onClick={openLocale}
            data-mybricks-tip={`多语言`}
          >
            {world}
          </span>
        ) : null}
      </div>
    );
  }
}
