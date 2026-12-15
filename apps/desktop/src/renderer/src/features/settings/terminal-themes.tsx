import {type ReactElement, useMemo} from 'react';

import {
  SearchSelect,
  type SearchSelectGroup,
  type SearchSelectOption,
} from '@/components/search-select';
import {SettingsRow} from '@/components/settings-group';
import {Switch} from '@/components/ui/switch';
import {
  setTerminalSettings,
  terminalSource,
  useTerminalSettings,
} from '@/lib/terminal-settings';

import {
  isLightTerminal,
  isTerminalTheme,
  presetColors,
  TERMINAL_THEMES,
} from '../../../../shared/terminal-themes';

function themeGroups(
  colors: Record<string, string> | null,
): SearchSelectGroup[] {
  const common: SearchSelectOption[] = [{value: 'loop', label: 'Match Loop'}];
  const dark: SearchSelectOption[] = [];
  const light: SearchSelectOption[] = [];

  for (const value of [...Object.keys(TERMINAL_THEMES), 'auto']) {
    if (!isTerminalTheme(value) || value === 'loop') continue;
    const theme = presetColors(value, colors);
    const group = isLightTerminal(theme.background) ? light : dark;
    const names: Record<string, string> = {
      ghostty: 'Ghostty Dark',
      tango: 'Tango Light',
      auto: 'Automatic',
    };

    const options = value === 'auto' ? common : group;
    options.push({
      value,
      label: names[value] ?? value,
      icon: (
        <span
          className="inline-flex shrink-0 gap-0.5 rounded-sm border border-hairline px-1 py-1.5"
          style={{backgroundColor: theme.background}}
        >
          {[theme.red, theme.green, theme.yellow, theme.blue].map(
            (color, i) => (
              <span
                key={i}
                className="size-2 rounded-[2px]"
                style={{backgroundColor: color}}
              />
            ),
          )}
        </span>
      ),
    });
  }

  return [
    {options: common},
    {label: 'Dark', options: dark},
    {label: 'Light', options: light},
  ];
}

export function TerminalThemes(): ReactElement {
  const {theme, lightTheme, colors} = useTerminalSettings();
  const source = terminalSource();
  const groups = useMemo(() => themeGroups(colors), [colors]);

  const picker = (value: string, light: boolean) => (
    <SearchSelect
      aria-label={light ? 'Light terminal theme' : 'Terminal theme'}
      variant="filled"
      align="end"
      look="command"
      groups={groups}
      value={value}
      searchPlaceholder="Search terminal themes…"
      emptyText="No matching themes."
      onValueChange={name => {
        if (isTerminalTheme(name))
          setTerminalSettings(light ? {lightTheme: name} : {theme: name});
      }}
    />
  );

  return (
    <>
      <SettingsRow
        title={lightTheme ? 'Dark terminal theme' : 'Terminal theme'}
        description={
          theme === 'auto' ? `Using ${source ?? 'Ghostty Dark'}` : undefined
        }
      >
        {picker(theme, false)}
      </SettingsRow>
      <SettingsRow
        title="Separate light theme"
        description="Switch palettes when Loop changes to light mode."
      >
        {lightTheme && picker(lightTheme, true)}
        <Switch
          aria-label="Separate light theme"
          checked={lightTheme !== null}
          onCheckedChange={checked =>
            setTerminalSettings({lightTheme: checked ? 'tango' : null})
          }
        />
      </SettingsRow>
    </>
  );
}
