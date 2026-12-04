import React, { useRef, useState, useEffect, ReactNode, useCallback, useImperativeHandle, CSSProperties } from "react";
import { createPortal } from "react-dom";

import { CheckOutlined } from "../";
import { question as QuestionIcon } from "../../../icon/question";
import lang from "../../../index.i18n";

import css from "./index.less";

interface DropdownOption {
  label: string | number;
  value: any;
  /** 下拉项右侧辅助文案，如字重数值 */
  suffix?: string | number;
  type?: 'action' | 'divider' | 'header';
  checked?: boolean;
  icon?: ReactNode;
  iconSize?: 'sm' | 'md';
  /** 置灰不可点（如 Effects 中已占用的模糊类型） */
  disabled?: boolean;
  /** 列表项样式（如字体预览的 fontFamily） */
  style?: CSSProperties;
  /** hover 提示（data-mybricks-tip） */
  tip?: string;
}

interface DropdownProps {
  value: any;
  options: Array<DropdownOption>;
  children: ReactNode;
  multiple?: boolean;
  disabled?: boolean;
  onClick: (value: any) => void;
  onAction?: (value: any) => void;
  onReorder?: (newOrder: any[]) => void;
  className?: string;
  footer?: ReactNode;
  /** 覆盖菜单容器样式，如 maxHeight: 'none' 全展开、maxWidth 限制过长文案 */
  menuStyle?: CSSProperties;
  /** 例：触发区宽 100px，但“标准 400”及操作项需要 150px 时，菜单按内容撑到 150px。 */
  matchTriggerWidth?: boolean;
}

function DragHandleIcon() {
  return (
    <svg width="8" height="12" viewBox="0 0 8 12" fill="currentColor">
      <circle cx="2" cy="2" r="1.2" />
      <circle cx="6" cy="2" r="1.2" />
      <circle cx="2" cy="6" r="1.2" />
      <circle cx="6" cy="6" r="1.2" />
      <circle cx="2" cy="10" r="1.2" />
      <circle cx="6" cy="10" r="1.2" />
    </svg>
  );
}

export function Dropdown({
  value,
  options,
  children,
  onClick,
  onAction,
  onReorder,
  className,
  multiple,
  disabled = false,
  footer,
  menuStyle,
  matchTriggerWidth = false,
}: DropdownProps) {
  const positionRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [show, setShow] = useState(false);
  const [open, setOpen] = useState(false);

  // 用 ref 保持最新的 multiple 值，避免 handleClick 闭包读到旧值（模式切换时 multiple 会变）
  const multipleRef = useRef(multiple);
  multipleRef.current = multiple;

  const handleDropDownClick = useCallback(() => {
    if (disabled) return;
    setShow(true);
    setOpen((open) => !open);
  }, [disabled]);

  const handleItemClick = useCallback((value: any, isAction?: boolean) => {
    if (isAction) {
      onAction?.(value);
      setOpen(false);
    } else {
      onClick(value);
      if (!multipleRef.current) setOpen(false);
    }
  }, [onClick, onAction]);

  const handleClick = useCallback((event: MouseEvent) => {
    const target = event.target as Node | null;
    // 选项列表与触发器内部的点击各自维护开合状态，交给对应的 onClick 处理
    if (target && (listRef.current?.contains(target) || positionRef.current?.contains(target))) {
      return;
    }
    setOpen(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    // 捕获阶段监听：弹层（如字体的截断弹层）常在自身根节点 stopPropagation，
    // 冒泡阶段拿不到点击事件，下拉就只能靠点选项才能收起
    const timer = setTimeout(() => {
      document.addEventListener("click", handleClick, true);
    });
    return () => {
      clearTimeout(timer);
      document.removeEventListener("click", handleClick, true);
    };
  }, [open, handleClick]);

  return (
    <>
      <div
        ref={positionRef}
        className={`${css.dropDown}${className ? ` ${className}` : ""}`}
        onClick={handleDropDownClick}
      >
        {children}
      </div>
      {show &&
        // createPortal 与仓库内 React 类型版本不一致，与 SketchPopup 一样做断言
        (createPortal(
          <Items
            ref={listRef}
            value={value}
            options={options}
            positionElement={positionRef.current!}
            open={open}
            onClick={handleItemClick}
            multiple={multiple}
            onReorder={onReorder}
            footer={footer}
            menuStyle={menuStyle}
            matchTriggerWidth={matchTriggerWidth}
          />,
          document.body
        ) as unknown as React.ReactElement)}
    </>
  );
}

interface ItemsProps {
  value: any;
  options: Array<DropdownOption>;
  onClick: (value: any, isAction?: boolean) => void;
  open: boolean;
  positionElement: HTMLDivElement;
  multiple?: boolean;
  onReorder?: (newOrder: any[]) => void;
  footer?: ReactNode;
  menuStyle?: CSSProperties;
  matchTriggerWidth?: boolean;
}

const Items = React.forwardRef<HTMLDivElement, ItemsProps>((props, forwardRef) => {
  const {
    open,
    options,
    positionElement,
    onClick,
    value: currentValue,
    multiple,
    onReorder,
    footer,
    menuStyle,
    matchTriggerWidth,
  } = props;
  const ref = useRef<HTMLDivElement>(null);
  const dragValueRef = useRef<any>(null);

  useImperativeHandle(forwardRef, () => ref.current!);

  useEffect(() => {
    const menusContainer = ref.current!;
    if (open && menusContainer) {
      const positionElementBct = positionElement.getBoundingClientRect();
      // 例：触发区从 220px 缩到 100px，“标准 400”和“应用变量...”需要 150px 时，菜单收窄到 150px。
      // 用内容宽度避免截字；超过视口的长字体名只在此模式下换行，不改变普通菜单的样式。
      if (matchTriggerWidth) {
        menusContainer.style.width = "max-content";
        menusContainer.style.minWidth = Math.min(
          positionElementBct.width,
          window.innerWidth - 8
        ) + "px";
        menusContainer.style.maxWidth = window.innerWidth - 8 + "px";
        menusContainer.querySelectorAll<HTMLElement>(`.${css.itemLabel}`).forEach((label) => {
          label.style.whiteSpace = "normal";
          label.style.overflowWrap = "anywhere";
          label.parentElement!.style.height = "auto";
          label.parentElement!.style.minHeight = "25px";
        });
      }
      const menusContainerBct = ref.current!.getBoundingClientRect();
      const totalHeight = window.innerHeight || document.documentElement.clientHeight;
      const top = positionElementBct.top + positionElementBct.height;
      const right = positionElementBct.left + positionElementBct.width;
      const left = right - positionElementBct.width;
      const bottom = top + menusContainerBct.height;

      if (bottom > totalHeight) {
        // 向上翻转后仍可能顶出可视区（如全展开的字号列表），至少贴住顶部
        menusContainer.style.top = Math.max(4, positionElementBct.top - menusContainerBct.height) + "px";
      } else {
        menusContainer.style.top = top + "px";
      }

      if (matchTriggerWidth) {
        menusContainer.style.left = Math.max(
          4,
          Math.min(left, window.innerWidth - menusContainerBct.width - 4)
        ) + "px";
      } else if (menusContainerBct.width > positionElementBct.width) {
        menusContainer.style.left = left - menusContainerBct.width + positionElementBct.width + "px";
      } else {
        menusContainer.style.width = positionElementBct.width + "px";
        menusContainer.style.left = left + "px";
      }

      menusContainer.style.visibility = "visible";
    } else {
      menusContainer.style.visibility = "hidden";
    }
  }, [open, ref.current, matchTriggerWidth]);

  const hasAnyIcon = options.some(o => o.icon);
  const canReorder = multiple && !!onReorder;

  const checkedValues = canReorder && Array.isArray(currentValue)
    ? (currentValue as any[]).filter((v) => v !== 'inherit')
    : [];
  const checkedItems = checkedValues
    .map((v) => options.find((o) => o.value === v))
    .filter(Boolean) as typeof options;
  const uncheckedItems = canReorder
    ? options.filter((o) => o.type !== 'action' && !checkedValues.includes(o.value))
    : [];
  const actionItems = options.filter((o) => o.type === 'action');

  const renderItem = (opt: typeof options[number], key: string | number, orderIndex?: number) => {
    const { label, value, suffix, type, checked, icon, iconSize, disabled: itemDisabled, style: itemStyle, tip } = opt;
    if (type === 'divider') {
      return <div key={key} className={css.divider} />;
    }
    if (type === 'header') {
      return <div key={key} className={css.sectionHeader}>{label}</div>;
    }
    const isAction = type === 'action';
    // 只给图标不给文案的 action：不留勾选位与文案位，图标整行居中
    const isIconOnly = isAction && !!icon && (label === '' || label == null);
    const isChecked = !isAction
      ? value === currentValue || (Array.isArray(currentValue) && currentValue.includes(value))
      : !!checked;
    const isDraggable = canReorder && isChecked && !isAction && !itemDisabled;
    // 多选模式下已选字体显示序号，普通模式显示 ✓
    const order = orderIndex !== undefined ? orderIndex : (
      isDraggable ? checkedValues.indexOf(value) + 1 : null
    );
    return (
      <div
        key={key}
        className={`${css.item}${isDraggable ? ` ${css.itemDraggable}` : ''}${itemDisabled ? ` ${css.itemDisabled}` : ''}${isIconOnly ? ` ${css.itemIconOnly}` : ''}`}
        {...(tip ? { 'data-mybricks-tip': tip } : {})}
        onClick={(e) => {
          e.stopPropagation();
          if (itemDisabled) return;
          onClick(value, isAction);
        }}
        draggable={isDraggable}
        onDragStart={isDraggable ? (e) => {
          dragValueRef.current = value;
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', String(value));
        } : undefined}
        onDragEnd={isDraggable ? () => {
          dragValueRef.current = null;
        } : undefined}
        onDrop={isDraggable ? (e) => {
          e.preventDefault();
          e.stopPropagation();
          const from = dragValueRef.current;
          const to = value;
          if (!from || from === to) return;
          const arr = Array.isArray(currentValue) ? [...currentValue] : [];
          const fromIdx = arr.indexOf(from);
          const toIdx = arr.indexOf(to);
          if (fromIdx === -1 || toIdx === -1) return;
          arr.splice(fromIdx, 1);
          arr.splice(toIdx, 0, from);
          onReorder!(arr);
          dragValueRef.current = null;
        } : undefined}
      >
        {!isIconOnly && (
          <span className={css.itemCheck}>
            {isDraggable && order !== null
              ? <span className={css.itemOrder}>{order}</span>
              : isChecked ? <CheckOutlined /> : null}
          </span>
        )}
        {icon ? (
          <span className={iconSize === 'sm' ? css.itemIconSm : css.itemIcon}>
            {icon}
          </span>
        ) : (hasAnyIcon ? <span style={{ paddingLeft: 5 }} /> : null)}
        {!isIconOnly && (
          <span className={css.itemLabel} style={itemStyle}>
            {label}
            {suffix != null && suffix !== '' && (
              <span className={css.itemSuffix}>{suffix}</span>
            )}
          </span>
        )}
        {multiple && isChecked && !isAction && (
          <span
            className={css.itemRemove}
            data-mybricks-tip={lang.removeFontTip}
            onClick={(e) => {
              e.stopPropagation();
              onClick(value, isAction);
            }}
          >
            ×
          </span>
        )}
        {isDraggable && (
          <span
            className={css.itemDragHandle}
            data-mybricks-tip={lang.dragReorderTip}
            onClick={(e) => e.stopPropagation()}
          >
            <DragHandleIcon />
          </span>
        )}
      </div>
    );
  };

  if (canReorder) {
    return (
      <div
        ref={ref}
        className={css.items}
        data-dropdown-portal="true"
        style={menuStyle}
        onDragOver={(e) => e.preventDefault()}
      >
        {/* 已选字体区块：固定在顶部，不参与滚动 */}
        {checkedItems.length > 0 && (
          <div className={css.selectedArea}>
            <div className={css.sectionHeader}>
              {lang.selectedFonts}
              <span className={css.sectionHeaderTip} data-mybricks-tip={lang.fontPriorityTip}>
                <QuestionIcon />
              </span>
            </div>
            <div className={css.selectedSection}>
              {checkedItems.map((opt, i) => renderItem(opt, opt.value, i + 1))}
            </div>
            <div className={css.divider} />
          </div>
        )}
        {/* 更多字体：可滚动 */}
        <div className={css.scrollBody}>
          {uncheckedItems.length > 0 && (
            <>
              <div className={css.sectionHeader}>{lang.moreFonts}</div>
              {uncheckedItems.map((opt, index) => renderItem(opt, opt.value))}
            </>
          )}
          {actionItems.length > 0 && (
            <>
              <div className={css.divider} />
              {actionItems.map((opt, index) => renderItem(opt, `action-${index}`))}
            </>
          )}
        </div>
        {footer && <div className={css.fixedFooter}>{footer}</div>}
      </div>
    );
  }

  return (
    <div
      ref={ref}
      className={css.items}
      data-dropdown-portal="true"
      style={menuStyle}
    >
      <div className={css.scrollBody}>
        {options.map((opt, index) => renderItem(opt, opt.type === 'divider' ? `divider-${index}` : opt.value))}
      </div>
      {footer && <div className={css.fixedFooter}>{footer}</div>}
    </div>
  );
});
