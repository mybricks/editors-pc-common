import React, { CSSProperties, ReactNode, useCallback, useEffect, useMemo, useState } from 'react'

import { PlusOutlined, MinusOutlined, QuestionCircleOutlined } from '../Icon'
import { Dropdown } from '../DropDown'

import css from './index.less'
import { useDarkMode } from '../../../../hooks/useDarkMode'

interface AddOption {
  label: string;
  value: string;
  disabled?: boolean;
  icon?: ReactNode;
}

interface PanelProps {
  title: string
  /** 标题右侧问号图标的 tip 内容，格式同 data-mybricks-tip */
  titleTip?: string
  children: ReactNode
  showReset?: boolean
  showTitle?: boolean;
  showDelete?: boolean
  deleteNode?: ReactNode
  onDelete?: () => void
  rightColumn?: ReactNode | ((actions: { showDelete: boolean; onDelete: () => void }) => ReactNode)
  deleteRef?: React.MutableRefObject<(() => void) | null>
  resetFunction?: () => void
  isActive?: boolean
  collapse?: boolean | 'inherited'
  /** 仅在折叠态点击 + 展开时触发，不在展开态渲染额外新增按钮 */
  onExpand?: () => void
  onAdd?: () => void
  addTip?: string
  addOptions?: AddOption[]
  onAddOption?: (value: string) => void
  /** 展开态标题栏右侧的自定义内容 */
  headerRight?: ReactNode
  /** 隐藏与上一个 Panel 之间的顶部分割线（如布局与尺寸合并视觉分组） */
  hideTopBorder?: boolean
  /** 即使内容可见也保留上边框（如尺寸默认展示宽高，并非点 + 展开） */
  keepTopBorder?: boolean
}
interface ContentProps {
  style?: CSSProperties
  children: ReactNode
  className?: string
}
interface ItemProps {
  /** 约束行的占位项不渲染内容 */
  children?: ReactNode
  style?: CSSProperties
  onClick?: () => void
  className?: string
  activeWhenBlur?: boolean
}

function isEmptyChildren(children: ReactNode): boolean {
  if (children == null || children === false) return true
  if (Array.isArray(children)) return children.length === 0 || children.every(isEmptyChildren)
  return false
}

export function Panel ({title, titleTip, children, showReset = false, showTitle = true, showDelete, deleteNode, onDelete, rightColumn, deleteRef, resetFunction = () => {}, isActive = false, collapse = false, onExpand, onAdd, addTip, addOptions, onAddOption, headerRight, hideTopBorder = false, keepTopBorder = false}: PanelProps) {
  const isDark = useDarkMode()
  const isInherited = collapse === 'inherited'
  // 手动添加但尚未配置样式时，也允许用减号收起。
  const [panelState, setPanelState] = useState<'collapsed' | 'expanded' | 'added'>(collapse === true ? 'collapsed' : 'expanded')
  const collapsed = panelState === 'collapsed'
  const isEmpty = useMemo(() => !collapsed && isEmptyChildren(children), [collapsed, children])

  const handleDelete = useCallback(() => {
    resetFunction()
    setPanelState('collapsed')
  }, [resetFunction])

  const handleAddOptionCollapsed = useCallback((val: string) => {
    setPanelState('expanded');
    onAddOption?.(val);
  }, [onAddOption]);

  const handleAddOptionExpanded = useCallback((val: string) => {
    onAddOption?.(val);
  }, [onAddOption]);

  useEffect(() => {
    if (deleteRef) deleteRef.current = handleDelete
  }, [deleteRef, handleDelete])

  useEffect(() => {
    setPanelState(collapse === true ? 'collapsed' : 'expanded')
  }, [collapse])
  // 例：<Panel collapse="inherited" showDelete={true} /> 表示业务已允许清除，应显示减号；
  // 普通面板未传 showDelete 时沿用可删除；inherited 面板必须由业务明确允许。
  const canDelete = isInherited ? showDelete === true : showDelete !== false || panelState === 'added'
  const handleDeleteClick = showDelete !== false ? handleDelete : () => setPanelState('collapsed')
  const renderedRightColumn = typeof rightColumn === 'function'
    ? rightColumn({ showDelete: canDelete, onDelete: handleDeleteClick })
    : rightColumn
  return (
    <div className={`${css.panel} ${isDark ? css.dark : ''} ${collapsed ? css.collapsed : ''} ${isEmpty ? css.empty : ''} ${hideTopBorder ? css.hideTopBorder : ''} ${keepTopBorder ? css.keepTopBorder : ''}`}>
      <div className={css.header}>
        {showTitle && (
          <div className={css.title} {...(titleTip ? { 'data-mybricks-tip': titleTip } : {})}>
            {title}
            {titleTip ? (
              <span className={css.titleTip}>
                <QuestionCircleOutlined />
              </span>
            ) : null}
          </div>
        )}
        {
          collapsed ? (
            addOptions && addOptions.length > 0 ? (
              <Dropdown
                value={null}
                options={addOptions}
                onClick={handleAddOptionCollapsed}
                className={css.right}
              >
                <PlusOutlined />
              </Dropdown>
            ) : (
              <div className={css.right} onClick={() => { setPanelState('added'); onExpand?.(); onAdd?.(); }}>
                <PlusOutlined />
              </div>
            )
          ) : headerRight ? (
            <div className={css.headerRight}>{headerRight}</div>
          ) : addOptions && addOptions.length > 0 ? (
            <Dropdown
              value={null}
              options={addOptions}
              onClick={handleAddOptionExpanded}
              className={css.addBtn}
            >
              <PlusOutlined />
            </Dropdown>
          ) : onAdd ? (
            <div className={css.addBtn} onClick={onAdd} {...(addTip ? { 'data-mybricks-tip': addTip } : {})}>
              <PlusOutlined />
            </div>
          ) : null
        }
      </div>
      {
        collapsed ? null : (
          <div className={css.wrapContainer}>
            <div className={css.wrap}>
              {children}
            </div>
            {renderedRightColumn ? renderedRightColumn : deleteNode ? (
              <div className={css.deleteBtn} onClick={onDelete}>{deleteNode}</div>
            ) : !canDelete ? (
              <div style={{ width: 22, flexShrink: 0 }} />
            ) : (
              <div className={css.deleteBtn} onClick={handleDeleteClick}>
                <MinusOutlined />
              </div>
            )}
          </div>
        )
      }
    </div>
  )
}

function Content ({style = {}, children, className}: ContentProps) {
  return (
    <div className={`${css.panelContent}${className ? ` ${className}` : ''}`} style={style}>
      {children}
    </div>
  )
}

function Item ({
  children,
  style = {},
  onClick = () => {},
  className,
  activeWhenBlur = true,
}: ItemProps) {
  const [active, setActive] = useState(false);

  // const onFocusCapture = useCallback((e) => {
  //   setActive(true);
  //   e.stopPropagation();
  // }, []);

  const onFocus = useCallback((e: React.FocusEvent<HTMLDivElement>) => {
    setActive(true);
    e.stopPropagation();
  }, [])

  return (
    <div className={`${css.panelItem}${className ? ` ${className}` : ''} ${activeWhenBlur && active ? css.active : ''}`} style={style} onClick={onClick} 
    // onFocusCapture={onFocusCapture} 
    onFocus={onFocus}
    onBlur={() => setActive(false)}>
      {children}
    </div>
  )
}

Panel.Content = Content
Panel.Item = Item
