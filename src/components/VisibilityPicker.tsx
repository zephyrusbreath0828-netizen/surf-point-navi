import { useId } from 'react';
import type { Visibility } from '../lib/cloud.ts';

const choices: { value: Visibility; label: string; description: string }[] = [
  { value: 'private', label: '自分のみ', description: 'ログイン中の自分だけが閲覧できます。' },
  { value: 'friends', label: '友人のみ', description: '承認済みの友人と自分が閲覧できます。' },
  { value: 'public', label: '全体公開', description: 'ログインしていない人も閲覧できます。' },
];

export function VisibilityPicker({ value, onChange, disabled = false }: {
  value: Visibility;
  onChange: (value: Visibility) => void;
  disabled?: boolean;
}) {
  const id = useId();

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-2 disabled:opacity-60">
      <legend className="mb-2 text-xs font-bold text-ocean-800">公開範囲</legend>
      <div className="grid grid-cols-3 gap-2">
        {choices.map((choice) => (
          <label
            key={choice.value}
            className={`flex min-h-12 cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-1.5 py-3 text-xs font-bold transition-colors focus-within:ring-2 focus-within:ring-lagoon-500 focus-within:ring-offset-2 ${
              value === choice.value
                ? 'border-ocean-900 bg-ocean-900 text-white'
                : 'border-sand-300 bg-sand-50 text-ocean-800'
            } ${disabled ? 'cursor-not-allowed' : ''}`}
          >
            <input
              type="radio"
              name={`visibility-${id}`}
              value={choice.value}
              checked={value === choice.value}
              onChange={() => onChange(choice.value)}
              aria-describedby={`${id}-description`}
              className="h-3.5 w-3.5 shrink-0 accent-lagoon-500"
            />
            {choice.label}
          </label>
        ))}
      </div>
      <p id={`${id}-description`} className="text-xs leading-relaxed text-neutral-600">
        {choices.find((choice) => choice.value === value)?.description}
      </p>
    </fieldset>
  );
}
