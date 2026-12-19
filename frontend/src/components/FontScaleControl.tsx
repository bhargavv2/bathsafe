import { useEffect, useState } from 'react';

export type FontScale = 'normal' | 'large' | 'xl' | 'xxl';

const STORAGE_KEY = 'bathsafe_font_scale';

const SCALES: Array<{ id: FontScale; label: string; title: string }> = [
  { id: 'normal', label: 'M', title: 'Medium text (100% default)' },
  { id: 'large', label: 'L', title: 'Large text (115%)' },
  { id: 'xl', label: 'XL', title: 'Extra Large text (130%)' },
  { id: 'xxl', label: 'XXL', title: 'Maximum Elder text (145%)' },
];

export function applyFontScale(scale: FontScale): void {
  document.documentElement.dataset.fontScale = scale;
  localStorage.setItem(STORAGE_KEY, scale);
}

export function getInitialFontScale(): FontScale {
  const saved = localStorage.getItem(STORAGE_KEY) as FontScale | null;
  if (saved && SCALES.some((s) => s.id === saved)) return saved;
  return 'normal';
}

export function FontScaleControl({
  scale,
  onChange,
  label = 'Font size',
}: {
  scale: FontScale;
  onChange: (next: FontScale) => void;
  label?: string;
}) {
  return (
    <div className="font-scale-wrap">
      <span className="font-scale-label">{label}</span>
      <div className="font-scale-group" role="group" aria-label="Font size: M, L, XL, XXL">
        {SCALES.map((s) => (
          <button
            key={s.id}
            type="button"
            title={s.title}
            aria-pressed={scale === s.id}
            className={`font-scale-btn ${scale === s.id ? 'active' : ''}`}
            onClick={() => {
              applyFontScale(s.id);
              onChange(s.id);
            }}
          >
            {s.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function useFontScale() {
  const [fontScale, setFontScale] = useState<FontScale>(() => getInitialFontScale());
  useEffect(() => {
    applyFontScale(fontScale);
  }, [fontScale]);
  return [fontScale, setFontScale] as const;
}
