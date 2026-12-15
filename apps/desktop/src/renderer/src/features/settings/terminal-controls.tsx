import {ChevronDownIcon} from 'lucide-react';
import {type ReactElement, useState} from 'react';

import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
} from '@/components/settings-group';
import {SettingsSelect} from '@/components/settings-select';
import {Switch} from '@/components/ui/switch';
import {
  hasAdvancedTerminalOverrides,
  setTerminalSettings,
  type TerminalSettings,
  useTerminalSettings,
} from '@/lib/terminal-settings';
import {cn} from '@/lib/utils';

type KeysOfType<T> = {
  [K in keyof TerminalSettings]: TerminalSettings[K] extends T ? K : never;
}[keyof TerminalSettings];

function Toggle({
  name,
  title,
  description,
}: {
  name: KeysOfType<boolean>;
  title: string;
  description?: string;
}) {
  const settings = useTerminalSettings();

  return (
    <SettingsRow title={title} description={description}>
      <Switch
        aria-label={title}
        checked={settings[name]}
        onCheckedChange={checked => setTerminalSettings({[name]: checked})}
      />
    </SettingsRow>
  );
}

function NumberChoice({
  name,
  title,
  values,
  unit = '',
  automatic,
  labels,
}: {
  name: KeysOfType<number | null>;
  title: string;
  values: number[];
  unit?: string;
  automatic?: string;
  labels?: Record<number, string>;
}) {
  const current = useTerminalSettings()[name];
  const format = (n: number) => labels?.[n] ?? `${n}${unit}`;

  // Include custom/imported numeric values so they appear checked in the menu.
  const merged =
    current !== null && !values.includes(current)
      ? [...values, current].sort((a, b) => a - b)
      : values;

  const options = merged.map(n => ({value: String(n), label: format(n)}));
  if (automatic) options.unshift({value: 'auto', label: automatic});

  return (
    <SettingsSelect
      aria-label={title}
      label={current === null ? automatic : format(current)}
      value={current === null ? 'auto' : String(current)}
      options={options}
      onValueChange={value =>
        setTerminalSettings({[name]: value === 'auto' ? null : Number(value)})
      }
    />
  );
}

const WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900];
const PADDING = [0, 4, 8, 12, 16, 20, 24, 32, 40];

/** Common clipboard/behavior toggles shown directly in the Behavior section. */
export function TerminalClipboardEssentials(): ReactElement {
  return (
    <>
      <Toggle name="copyOnSelect" title="Copy on selection" />
      <Toggle
        name="rightClickPaste"
        title="Paste on right-click"
        description="Hold Shift to skip the paste."
      />
    </>
  );
}

/** Power-user rendering, scrolling, and clipboard options tucked under a clean collapsible section. */
export function TerminalAdvanced(): ReactElement {
  const settings = useTerminalSettings();
  const customized = hasAdvancedTerminalOverrides(settings);
  const [open, setOpen] = useState(false);

  return (
    <SettingsSection
      title="Advanced"
      hint="Rendering, spacing, scrolling, and clipboard details."
    >
      <SettingsCard>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(prev => !prev)}
          className="flex min-h-14 w-full items-center justify-between gap-4 py-3.5 text-left transition-colors hover:text-ink"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="type-small font-medium text-ink">
              Rendering, scrolling &amp; clipboard options
            </span>
            {customized && (
              <span className="rounded-full bg-surface-strong px-2 py-0.5 type-caption text-muted-ink">
                Customized
              </span>
            )}
          </div>
          <ChevronDownIcon
            size={15}
            className={cn(
              'shrink-0 text-muted-ink transition-transform duration-(--duration-fast)',
              open && 'rotate-180',
            )}
          />
        </button>

        {open && (
          <>
            <SettingsRow
              title="Font weight"
              description="Normal and bold text."
            >
              <NumberChoice
                name="fontWeight"
                title="Normal weight"
                values={WEIGHTS}
                automatic="Default"
              />
              <NumberChoice
                name="fontWeightBold"
                title="Bold weight"
                values={WEIGHTS}
              />
            </SettingsRow>
            <SettingsRow
              title="Padding"
              description="Horizontal and vertical space around the terminal."
            >
              <NumberChoice
                name="paddingX"
                title="Horizontal padding"
                values={PADDING}
                unit=" px"
              />
              <NumberChoice
                name="paddingY"
                title="Vertical padding"
                values={PADDING}
                unit=" px"
              />
            </SettingsRow>
            <SettingsRow
              title="Color contrast"
              description="Minimum contrast ratio. Default keeps your terminal's original colors."
            >
              <NumberChoice
                name="minimumContrastRatio"
                title="Color contrast"
                values={[1, 2, 3, 4.5, 7, 10, 21]}
                automatic="Default (Off)"
                labels={{1: 'Off'}}
                unit="∶1"
              />
            </SettingsRow>
            <Toggle
              name="drawBoldTextInBrightColors"
              title="Bold text in bright colors"
            />
            <Toggle
              name="gpuAcceleration"
              title="GPU acceleration"
              description="Use WebGL when available."
            />
            <Toggle
              name="inlineImages"
              title="Inline images"
              description="Show images from programs that use Sixel or iTerm2."
            />
            <SettingsRow
              title="Scroll speed"
              description="Normal speed and speed with Alt or Option held."
            >
              <NumberChoice
                name="scrollSensitivity"
                title="Scroll speed"
                values={[0.5, 1, 1.15, 1.5, 2, 3, 5]}
                unit="×"
              />
              <NumberChoice
                name="fastScrollSensitivity"
                title="Fast scroll speed"
                values={[1, 2, 3, 5, 8, 10, 15, 20]}
                unit="×"
              />
            </SettingsRow>
            <Toggle
              name="scrollOnUserInput"
              title="Scroll to bottom on input"
            />
            <Toggle name="hidePointer" title="Hide pointer while typing" />
            <Toggle
              name="trimGutter"
              title="Trim common indentation"
              description="Remove shared leading spaces from copied lines."
            />
            <Toggle
              name="allowOsc52"
              title="Allow clipboard writes"
              description="Allow terminal programs to copy text with OSC 52, including over SSH."
            />
          </>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
