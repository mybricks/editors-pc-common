import React, { useRef, useState, useEffect, ReactNode, useCallback, useImperativeHandle, CSSProperties } from "react";
import { createPortal } from "react-dom";

import { CheckOutlined, SketchCloseIcon } from "../";
import { ClearButton } from "../ClearButton";
import { question as QuestionIcon } from "../../../icon/question";
import { Search } from "../../icons/Search";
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

// 例如 search={{ placeholder: '搜索单位', emptyText: '未找到单位' }} 开启搜索；不传时保留原列表。
export interface DropdownSearch {
  placeholder: string;
  emptyText: string;
  /** 多选排序列表中，匹配项均已选中时的提示，例如“匹配的字体已在上方选中”。 */
  selectedEmptyText?: string;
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
  /** 搜索 label/value，例如“百分比”与实际值 % 均可命中同一个选项。 */
  search?: DropdownSearch;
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
  search,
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
      if (!multipleRef.current) {
        setOpen(false);
        // 单字体选中 Arial 后收起搜索列表，将键盘焦点交回字体字段。
        if (search) positionRef.current?.focus();
      }
    }
  }, [onClick, onAction, search]);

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

  // <Select search={{ placeholder: '搜索单位', emptyText: '未找到单位' }} /> 可用 Enter 打开。
  // 不传 search 的字号、单位下拉沿用原有触发方式。
  return (
    <>
      <div
        ref={positionRef}
        className={`${css.dropDown}${className ? ` ${className}` : ""}`}
        onClick={handleDropDownClick}
        tabIndex={search && !disabled ? 0 : undefined}
        role={search ? 'button' : undefined}
        aria-expanded={search ? open : undefined}
        onKeyDown={search ? (event) => {
          // 字段内清除按钮按 Enter 仍执行清除，只有字段自身聚焦时才打开搜索。
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
            event.preventDefault();
            event.stopPropagation();
            handleDropDownClick();
          }
        } : undefined}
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
            search={search}
            onClose={() => setOpen(false)}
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
  search?: DropdownSearch;
  onClose: () => void;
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
    search,
    onClose,
  } = props;
  const ref = useRef<HTMLDivElement>(null);
  const dragValueRef = useRef<any>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const activeItemRef = useRef<HTMLDivElement>(null);
  const [keyword, setKeyword] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);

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

      // 三项单位列表打开后按实际内容定尺寸，筛选为一项时保持尺寸，避免输入中弹层跳动。
      if (search) {
        menusContainer.style.width = Math.max(positionElementBct.width, menusContainerBct.width) + "px";
        menusContainer.style.height = menusContainerBct.height + "px";
      }

      menusContainer.style.visibility = "visible";
    } else {
      menusContainer.style.visibility = "hidden";
      if (search) menusContainer.style.height = '';
    }
  }, [open, ref.current, matchTriggerWidth]);

  // 输入 Arial 后关闭再打开 → 空关键词、完整列表；单/多字体切换不重置关键词。
  useEffect(() => {
    if (!search) return;
    setKeyword('');
    setActiveIndex(-1);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    if (open) searchRef.current?.focus();
    // Font 重渲染时会传入新 search 对象；只在开关变化时重置，避免选字体后丢失关键词。
  }, [open, !!search]);

  // "san" 改为 "rob" 后从结果顶部重新导航，避免原列表的滚动位置藏住 Roboto。
  useEffect(() => {
    if (!search) return;
    setActiveIndex(-1);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    if (open) searchRef.current?.focus();
  }, [keyword, multiple, currentValue]);

  useEffect(() => {
    if (search) activeItemRef.current?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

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

  // " SAN " 命中 Noto Sans；{ label: "品牌黑", value: "BrandSans" } 也能用 brand 找到。
  // 已选 [Arial, Roboto] 搜索 san 时仍完整保留，过滤只作用于待选列表且不改变顺序。
  const query = keyword.trim().toLowerCase();
  const matchesKeyword = (option: DropdownOption) =>
    String(option.label).toLowerCase().includes(query) || String(option.value).toLowerCase().includes(query);
  let visibleItems = canReorder ? uncheckedItems : options;
  if (search && query) {
    // [常用标题, px, 分隔线, 相对标题, %, 恢复默认] 搜索 % → [相对标题, %, 恢复默认]。
    // 标题和分隔线只随实际留下的内容展示，操作项始终可点，不参与关键词匹配。
    const filteredItems: DropdownOption[] = [];
    let header: DropdownOption | undefined;
    let divider: DropdownOption | undefined;
    visibleItems.forEach(option => {
      if (option.type === 'header') {
        header = option;
        return;
      }
      if (option.type === 'divider') {
        divider = option;
        header = undefined;
        return;
      }
      if (option.type !== 'action' && !matchesKeyword(option)) return;
      if (divider && filteredItems.length) filteredItems.push(divider);
      if (header) filteredItems.push(header);
      filteredItems.push(option);
      header = undefined;
      divider = undefined;
    });
    visibleItems = filteredItems;
  }
  // 禁用的 em 仍可被搜索到，但 ↑/↓/Enter 只选择普通可用选项，不触发标题、分隔线或恢复默认。
  const selectableItems = search ? visibleItems.filter(option => !option.type && !option.disabled) : [];

  // 清空 "rob" → 恢复完整候选并继续输入，已配置的 font-family: Arial 不变。
  const clearSearch = () => {
    setKeyword('');
    searchRef.current?.focus();
  };
  // ↓ 定位候选后 Enter 才提交；中文输入法的 Enter 只确认文字，不选择字体。
  const searchBar = search && (
    <div className={css.searchBar}>
      <Search />
      <input
        ref={searchRef}
        value={keyword}
        placeholder={search.placeholder}
        aria-label={search.placeholder}
        onChange={(event) => setKeyword(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!selectableItems.length) return;
            setActiveIndex(index => index < 0
              ? (event.key === 'ArrowDown' ? 0 : selectableItems.length - 1)
              : Math.max(0, Math.min(selectableItems.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1))));
          } else if (event.key === 'Enter') {
            event.preventDefault();
            const option = selectableItems[Math.max(0, activeIndex)];
            if (option) onClick(option.value);
          }
        }}
      />
      {/* 输入“33”后显示与字重输入框相同的圆形清空按钮；点击恢复全部候选并继续输入。 */}
      {keyword && (
        <ClearButton visible onClick={clearSearch} />
      )}
    </div>
  );
  // 搜索 Roboto 且它已在上方选中 → 提示已选；搜不存在的名称 → 提示无匹配，并可清空搜索。
  const emptySearch = search && !visibleItems.some(option => !option.type) && (
    <div className={css.emptySearch} role="status">
      <span>{query && checkedItems.some(matchesKeyword)
        ? search.selectedEmptyText ?? search.emptyText
        : search.emptyText}</span>
      {keyword && <button type="button" onClick={clearSearch}>{lang.clearSearch}</button>}
    </div>
  );

  const handleSearchKeyDown = (event: React.KeyboardEvent) => {
    // 搜索框内的 Ctrl+A、空格等只编辑关键词，不传给画布快捷键；Esc 退出且不修改字体。
    event.stopPropagation();
    if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      onClose();
      positionElement.focus();
    }
  };

  const renderItem = (
    opt: typeof options[number],
    key: string | number,
    orderIndex?: number,
  ) => {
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
    // 搜索 "san" 时 Noto Sans 只强调 Sans 中的 San，字体预览样式与勾选状态保持原样。
    const labelText = String(label);
    const matchIndex = search && query && !type ? labelText.toLowerCase().indexOf(query) : -1;
    const isActive = search && opt === selectableItems[activeIndex];
    return (
      <div
        key={key}
        ref={isActive ? activeItemRef : undefined}
        className={`${css.item}${isDraggable ? ` ${css.itemDraggable}` : ''}${itemDisabled ? ` ${css.itemDisabled}` : ''}${isIconOnly ? ` ${css.itemIconOnly}` : ''}${isActive ? ` ${css.itemActive}` : ''}`}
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
            {matchIndex < 0 ? label : (
              <>
                {labelText.slice(0, matchIndex)}
                <mark className={css.searchMatch}>{labelText.slice(matchIndex, matchIndex + query.length)}</mark>
                {labelText.slice(matchIndex + query.length)}
              </>
            )}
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
            {/* 例如悬停 serif 行时，叉号与拖动手柄垂直居中，不受面板字体基线影响。 */}
            {SketchCloseIcon}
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
        className={`${css.items}${search ? ` ${css.searchItems}` : ''}`}
        data-dropdown-portal="true"
        style={menuStyle}
        onDragOver={(e) => e.preventDefault()}
        onKeyDown={search ? handleSearchKeyDown : undefined}
      >
        {searchBar}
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
        <div ref={scrollRef} className={`${css.scrollBody}${emptySearch ? ` ${css.emptySearchBody}` : ''}`}>
          {visibleItems.length > 0 && (
            <>
              <div className={css.sectionHeader}>{lang.moreFonts}</div>
              {visibleItems.map((opt, index) => renderItem(opt, opt.type === 'divider' ? `divider-${index}` : opt.value))}
            </>
          )}
          {emptySearch}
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
      className={`${css.items}${search ? ` ${css.searchItems}` : ''}`}
      data-dropdown-portal="true"
      style={menuStyle}
      onKeyDown={search ? handleSearchKeyDown : undefined}
    >
      {searchBar}
      <div ref={scrollRef} className={`${css.scrollBody}${emptySearch ? ` ${css.emptySearchBody}` : ''}`}>
        {emptySearch}
        {visibleItems.map((opt, index) => renderItem(opt, opt.type === 'divider' ? `divider-${index}` : opt.value))}
      </div>
      {footer && <div className={css.fixedFooter}>{footer}</div>}
    </div>
  );
});
