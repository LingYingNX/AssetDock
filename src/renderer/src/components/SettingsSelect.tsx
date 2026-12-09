import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icons'
import { useMenuFocus } from './useMenuFocus'

export interface SettingsSelectOption {
  value: string
  label: string
  disabled?: boolean
}

interface SettingsSelectProps {
  id: string
  value: string
  options: SettingsSelectOption[]
  disabled?: boolean
  compact?: boolean
  dialogOpen?: boolean
  ariaLabel?: string
  ariaLabelledBy?: string
  onChange: (value: string) => void
}

/**
 * 设置页下拉。原生 <select> 在 Windows 深色主题下由系统画弹层，
 * 文字会跟应用主题脱节；这里统一走 portal 菜单，颜色完全由 tokens 控制。
 */
export function SettingsSelect({
  id,
  value,
  options,
  disabled = false,
  compact = false,
  dialogOpen = true,
  ariaLabel,
  ariaLabelledBy,
  onChange
}: SettingsSelectProps): React.JSX.Element {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({ left: 0, top: 0, width: 160 })
  const selected = options.find((option) => option.value === value)

  const close = (): void => setOpen(false)
  useMenuFocus(open, menuRef, close, 'menu', () => triggerRef.current)

  useEffect(() => {
    if (dialogOpen === false || disabled) close()
  }, [dialogOpen, disabled])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return
      close()
    }
    const onViewportChange = (): void => close()
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('resize', onViewportChange)
      window.removeEventListener('scroll', onViewportChange, true)
    }
  }, [open])

  useLayoutEffect(() => {
    if (!open) return
    const trigger = triggerRef.current
    const menu = menuRef.current
    if (!trigger || !menu) return
    const rect = trigger.getBoundingClientRect()
    const width = Math.max(rect.width, compact ? 190 : 0)
    const below = window.innerHeight - rect.bottom - 12
    const above = rect.top - 12
    const openUp = below < 120 && above > below
    const maxHeight = Math.min(280, Math.max(96, openUp ? above - 6 : below - 6))
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
    setMenuStyle({
      left,
      width,
      maxHeight,
      top: openUp ? undefined : rect.bottom + 6,
      bottom: openUp ? window.innerHeight - rect.top + 6 : undefined
    })
  }, [open, options.length, compact])

  const pick = (option: SettingsSelectOption): void => {
    if (option.disabled) return
    onChange(option.value)
    close()
    triggerRef.current?.focus()
  }

  const openAndFocus = (fromEnd: boolean): void => {
    setOpen(true)
    requestAnimationFrame(() => {
      const items = menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])')
      if (!items || items.length === 0) return
      items[fromEnd ? items.length - 1 : 0].focus()
    })
  }

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        className={`pref-select-trigger${compact ? ' compact' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${id}-listbox` : undefined}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={(event) => {
          if (open || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
          event.preventDefault()
          openAndFocus(event.key === 'ArrowUp')
        }}
      >
        <span className="pref-select-label">{selected?.label ?? value}</span>
        <Icon name="chev-d" />
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          id={`${id}-listbox`}
          className="model-picker-menu"
          role="listbox"
          aria-label={ariaLabel ?? '选项'}
          aria-labelledby={ariaLabelledBy}
          style={menuStyle}
        >
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={option.value === value}
              disabled={option.disabled}
              className={`model-picker-option${option.value === value ? ' on' : ''}`}
              onClick={() => pick(option)}
            >
              <span className="model-picker-label">{option.label}</span>
              {option.value === value ? <Icon name="check" /> : null}
            </button>
          ))}
        </div>,
        document.body
      )}
    </>
  )
}
