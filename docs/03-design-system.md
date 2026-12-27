# Дизайн-система

## Принципы

1. **Trust-first.** Privacy-инструмент должен выглядеть стабильным, надёжным, не пугающим. Без агрессивных красных «ALARM» fonts.
2. **Reporting-driven.** Главная поверхность — dashboard. Charts должны быть читаемыми, sender table — scannable.
3. **One-glance status.** В popup за 1 секунду понятно: «всё чисто» (зелёный glow) или «3 tracker'а за сегодня».
4. **Dark mode first-class.** Privacy-aware пользователи часто dark mode.
5. **Не пугать без причины.** Toasts не алармовские. Только важные события через notifications.

## Палитра

### Light mode

| Token               | Hex       | Использование                                             |
| ------------------- | --------- | --------------------------------------------------------- |
| `--bg-primary`      | `#FFFFFF` | основной фон                                              |
| `--bg-secondary`    | `#F6F7F9` | inset зоны, cards                                         |
| `--bg-elevated`     | `#FFFFFF` | модалы, dropdowns                                         |
| `--bg-empty-good`   | `#F0FDF4` | «all clear» state                                         |
| `--border-subtle`   | `#E4E6EB` | лёгкие границы                                            |
| `--border-strong`   | `#C7CAD1` | inputs, кнопки                                            |
| `--text-primary`    | `#0F1115` | заголовки, главный текст                                  |
| `--text-secondary`  | `#566071` | подписи, helper                                           |
| `--text-tertiary`   | `#8B95A8` | плейсхолдеры, timestamps                                  |
| `--accent`          | `#7C3AED` | primary CTA (privacy-purple, отличие от Kliplet/Tabwell)  |
| `--accent-hover`    | `#6D28D9` | hover                                                     |
| `--shield-active`   | `#10B981` | «защищено» — зелёный                                      |
| `--shield-detected` | `#F59E0B` | «трекер detected» — янтарный (не красный, чтоб не пугать) |
| `--shield-blocked`  | `#DC2626` | «трекер blocked» — красный (важный signal)                |
| `--chart-1`         | `#7C3AED` | основной цвет линий/баров                                 |
| `--chart-2`         | `#06B6D4` | secondary серия                                           |
| `--chart-3`         | `#F59E0B` | tertiary                                                  |
| `--chart-4`         | `#EC4899` | дополнительный                                            |

### Dark mode

| Token               | Hex       |
| ------------------- | --------- |
| `--bg-primary`      | `#0E1014` |
| `--bg-secondary`    | `#171A1F` |
| `--bg-elevated`     | `#1C2026` |
| `--bg-empty-good`   | `#062E17` |
| `--border-subtle`   | `#23262E` |
| `--border-strong`   | `#363B45` |
| `--text-primary`    | `#F0F2F6` |
| `--text-secondary`  | `#9BA3AF` |
| `--text-tertiary`   | `#6B7280` |
| `--accent`          | `#A78BFA` |
| `--accent-hover`    | `#C4B5FD` |
| `--shield-active`   | `#34D399` |
| `--shield-detected` | `#FBBF24` |
| `--shield-blocked`  | `#F87171` |
| `--chart-1`         | `#A78BFA` |
| `--chart-2`         | `#22D3EE` |
| `--chart-3`         | `#FBBF24` |
| `--chart-4`         | `#F472B6` |

## Типографика

- **Шрифт:** `-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", "Roboto", sans-serif`
- **Размеры:**
  - `xs` 11px — timestamps, fine print
  - `sm` 13px — body, sender names в таблице
  - `base` 14px — основной текст
  - `md` 16px — section headers
  - `lg` 20px — KPI numbers
  - `xl` 28px — Hero counters (popup TODAY)
  - `xxl` 40px — Onboarding hero
- **Веса:** 400 / 500 / 600 / 700 (700 для hero чисел).
- **Tabular numbers** (`font-variant-numeric: tabular-nums`) для всех счётчиков — выравнивание ширины колонок цифр.

## Скругления, тени, easing

- `--radius-sm` 4px — chips, badges
- `--radius-md` 8px — inputs, buttons, cards
- `--radius-lg` 12px — sections, modals
- `--radius-xl` 16px — popup root
- `--shadow-soft` `0 1px 3px rgba(0,0,0,0.05), 0 4px 14px rgba(0,0,0,0.05)`
- `--shadow-elevated` `0 12px 32px rgba(0,0,0,0.16)`
- `--ease` `cubic-bezier(0.4, 0, 0.2, 1)`
- `--dur-fast` 120ms, `--dur-base` 200ms, `--dur-slow` 320ms

## Иконография

- **Источник:** Lucide (MIT open source). Стандартный шит этих расширений.
- Sizes: 14 / 16 / 18 / 20 / 24.
- `currentColor`.

### Ключевые ikon'и (semantic):

- 🛡 Shield (Lucide `Shield`, `ShieldCheck`) — главный brand icon
- ◉ Eye (Lucide `Eye`, `EyeOff`) — tracker indicator
- ⚡ Zap (Lucide `Zap`) — link tracker action
- 📊 BarChart — dashboard
- 🔒 Lock — privacy / Pro

## Компоненты

### KPI Card

```
.kpi-card {
  padding: 16px;
  border-radius: var(--radius-md);
  background: var(--bg-secondary);
  border: 1px solid var(--border-subtle);
}
.kpi-card .number { font-size: 28px; font-weight: 700; font-variant-numeric: tabular-nums; }
.kpi-card .label  { font-size: 11px; text-transform: uppercase; color: var(--text-secondary); }
```

### SenderRow (в таблице)

```
.sender-row {
  display: grid; grid-template-columns: 1fr auto 100px 80px;
  padding: 8px 12px; gap: 12px;
  align-items: center;
  border-bottom: 1px solid var(--border-subtle);
}
.sender-row:hover { background: var(--bg-secondary); }
```

### Eye Icon (in-page indicator)

```
.mailshade-eye {
  display: inline-flex; align-items: center; justify-content: center;
  width: 14px; height: 14px;
  margin-right: 6px;
  color: var(--shield-blocked);
  cursor: pointer;
  vertical-align: middle;
}
.mailshade-eye:hover { transform: scale(1.15); }
```

Critical: используем `mailshade-` namespace для всех className, чтобы не конфликтовать с DOM Gmail / Outlook / Superhuman.

### Charts (Recharts)

```ts
// общая theme для всех Recharts components
export const chartTheme = {
  grid: 'var(--border-subtle)',
  text: 'var(--text-secondary)',
  primary: 'var(--chart-1)',
  series: ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)'],
};
```

### Toast

```
.mailshade-toast {
  position: fixed; bottom: 24px; right: 24px;
  padding: 12px 16px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-elevated);
  font-size: 13px;
  z-index: 2147483647; /* выше всех Gmail/Outlook layers */
}
```

### Popup root

```
.popup-root {
  width: 360px;
  min-height: 360px;
  max-height: 540px;
  padding: 16px;
  background: var(--bg-primary);
  color: var(--text-primary);
}
```

## Логотип

Концепт: защищённый email-конверт под "shade"-силуэтом + заблокированный tracker-pixel.
Основной тон — тёмный доверительный teal/navy, акцент — coral для заблокированного
пикселя. В маленьком размере должны читаться три вещи: конверт, защита, блокировка.

```svg
src/public/icon.svg
```

PNG-иконки генерируются из `src/public/icon.svg`:

- extension manifest: `src/public/icons/{16,32,48,128}.png`
- Chrome Web Store / Edge / Discord: `marketing/store/icon-{44,128,150,300,512}.png`

## Что мы НЕ копируем

- ❌ Агрессивные «ALARM RED!» предупреждения PixelBlock — пугают, не информируют.
- ❌ Confusing visual индикаторы Email Tracker + Pixelblock (mixed signals «блокируем + сами трекаем»).
- ❌ «Wireframe-mode UI» Ugly Email — устарело, не вызывает доверия.
- ❌ Generic dashboard look Gblock — без identity.

## Inspirations

- **1Password** — trust-first design, dashboard density.
- **Bitwarden** — dark mode tones, privacy-purple branding.
- **Linear** — палитра, list density.
- **Apple Privacy Report** (Safari) — KPI cards и activity over time как референс.
