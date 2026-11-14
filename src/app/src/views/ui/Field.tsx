import { useId, type ReactNode } from 'react';
import type { IconName } from '../../lib/icons.ts';
import { Icon } from './Icon.tsx';

/** Form controls with their label, hint and error tied for screen readers */

interface Base {
  label: string;
  hint?: string;
  error?: string | null;
  className?: string;
  required?: boolean;
}

function Described({ id, hint, error }: { id: string; hint?: string; error?: string | null }) {
  return (
    <>
      {hint && !error && (
        <span id={`${id}-hint`} className="field-hint">
          {hint}
        </span>
      )}
      {error && (
        <span id={`${id}-error`} className="field-error" role="alert">
          <Icon name="error" />
          {error}
        </span>
      )}
    </>
  );
}

const describedBy = (id: string, hint?: string, error?: string | null): string | undefined => (error ? `${id}-error` : hint ? `${id}-hint` : undefined);

interface TextProps extends Base {
  value: string;
  onChange: (v: string) => void;
  type?: 'text' | 'password' | 'date' | 'time' | 'datetime-local' | 'number' | 'url' | 'search' | 'email' | 'tel';
  placeholder?: string;
  maxLength?: number;
  autoComplete?: string;
  autoFocus?: boolean;
  inputMode?: React.HTMLAttributes<HTMLInputElement>['inputMode'];
  min?: string | number;
  max?: string | number;
  step?: string | number;
  icon?: IconName;
  trailing?: ReactNode;
  disabled?: boolean;
  readOnly?: boolean;
  spellCheck?: boolean;
  name?: string;
  pattern?: string;
  onBlur?: () => void;
  list?: string;
  /** v0.8.3: a fixed id for the input (an editor focuses the first field with an error by it) */
  id?: string;
}

export function TextField({ label, hint, error, className = '', required, value, onChange, type = 'text', icon, trailing, autoFocus, id: fixedId, ...rest }: TextProps) {
  const own = useId();
  const id = fixedId ?? own;
  return (
    <div className={`field ${error ? 'field-invalid' : ''} ${className}`}>
      <label htmlFor={id} className="field-label">
        {label}
        {required && <span aria-hidden="true"> *</span>}
      </label>
      <div className="field-box">
        {icon && <Icon name={icon} className="field-icon" />}
        <input
          id={id}
          type={type}
          value={value}
          required={required}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(id, hint, error)}
          data-autofocus={autoFocus ? '' : undefined}
          onChange={(e) => onChange(e.target.value)}
          {...rest}
        />
        {trailing}
      </div>
      <Described id={id} hint={hint} error={error} />
    </div>
  );
}

interface AreaProps extends Base {
  disabled?: boolean;
  value: string;
  onChange: (v: string) => void;
  rows?: number;
  maxLength?: number;
  placeholder?: string;
  /** Lists of addresses or codes: no spelling marks nor capitals */
  spellCheck?: boolean;
  autoCapitalize?: string;
}

export function TextArea({ label, hint, error, className = '', required, value, onChange, rows = 3, ...rest }: AreaProps) {
  const id = useId();
  return (
    <div className={`field ${error ? 'field-invalid' : ''} ${className}`}>
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      <div className="field-box">
        <textarea id={id} rows={rows} value={value} required={required} aria-invalid={error ? true : undefined} aria-describedby={describedBy(id, hint, error)} onChange={(e) => onChange(e.target.value)} {...rest} />
      </div>
      <Described id={id} hint={hint} error={error} />
    </div>
  );
}

interface SelectProps<T extends string> extends Base {
  value: T;
  onChange: (v: T) => void;
  options: ReadonlyArray<{ value: T; label: string; disabled?: boolean }>;
  disabled?: boolean;
}

export function SelectField<T extends string>({ label, hint, error, className = '', value, onChange, options, disabled }: SelectProps<T>) {
  const id = useId();
  return (
    <div className={`field ${error ? 'field-invalid' : ''} ${className}`}>
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      <div className="field-box field-select">
        <select id={id} value={value} disabled={disabled} aria-describedby={describedBy(id, hint, error)} onChange={(e) => onChange(e.target.value as T)}>
          {options.map((o) => (
            <option key={o.value} value={o.value} disabled={o.disabled}>
              {o.label}
            </option>
          ))}
        </select>
        <Icon name="expandMore" className="field-chevron" />
      </div>
      <Described id={id} hint={hint} error={error} />
    </div>
  );
}

export function Switch({ label, checked, onChange, hint, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="switch-row">
      <div className="flex-1 min-w-0">
        <label htmlFor={id} className="switch-label">
          {label}
        </label>
        {hint && (
          <p id={`${id}-hint`} className="field-hint">
            {hint}
          </p>
        )}
      </div>
      <button id={id} type="button" role="switch" aria-checked={checked} aria-describedby={hint ? `${id}-hint` : undefined} disabled={disabled} className="switch" onClick={() => onChange(!checked)}>
        <span className="switch-thumb" />
      </button>
    </div>
  );
}

interface SegProps<T extends string> {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: ReadonlyArray<{ value: T; label: string; icon?: IconName }>;
  className?: string;
  /** Labels hidden (icons only) */
  iconsOnly?: boolean;
}

/** Segmented buttons (one choice) */
export function Segmented<T extends string>({ label, value, onChange, options, className = '', iconsOnly }: SegProps<T>) {
  return (
    <div className={`seg ${className}`} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} title={iconsOnly ? o.label : undefined} aria-label={iconsOnly ? o.label : undefined} onClick={() => onChange(o.value)}>
          {o.icon && <Icon name={o.icon} />}
          {!iconsOnly && <span>{o.label}</span>}
        </button>
      ))}
    </div>
  );
}

/** A group of form fields with a heading */
export function Section({ title, children, icon, id }: { title: string; children: ReactNode; icon?: IconName; id?: string }) {
  return (
    <section className="form-section" aria-labelledby={id}>
      <h3 id={id} className="form-section-title">
        {icon && <Icon name={icon} />}
        {title}
      </h3>
      <div className="form-section-body">{children}</div>
    </section>
  );
}
