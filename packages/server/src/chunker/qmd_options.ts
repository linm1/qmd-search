const KNOWN_QMD_OPTIONS = new Set(['label', 'caption', 'eval']);

export interface QmdOptionsResult {
  strippedCode: string;
  options: Record<string, unknown>;
  label: string | null;
  caption: string | null;
  warnings: string[];
}

function parseOptionValue(rawValue: string): unknown {
  if ((rawValue.startsWith('"') && rawValue.endsWith('"')) || (rawValue.startsWith("'") && rawValue.endsWith("'"))) {
    return rawValue.slice(1, -1);
  }

  if (rawValue === 'true') {
    return true;
  }

  if (rawValue === 'false') {
    return false;
  }

  const parsedNumber = Number(rawValue);
  if (rawValue.length > 0 && Number.isFinite(parsedNumber)) {
    return parsedNumber;
  }

  return rawValue;
}

export function parseQmdOptions(code: string): QmdOptionsResult {
  const lines = code.split(/\r?\n/);
  const options: Record<string, unknown> = {};
  const remainingLines: string[] = [];
  const warnings: string[] = [];
  let parsingOptions = true;

  for (const line of lines) {
    const trimmed = line.trim();

    if (parsingOptions && trimmed.startsWith('#|')) {
      const match = trimmed.match(/^#\|\s*(\w[\w-]*):\s*(.+)$/);
      if (!match) {
        warnings.push(`malformed qmd option line: ${line}`);
        parsingOptions = false;
        remainingLines.push(line);
        continue;
      }

      const key = match[1];
      const value = parseOptionValue(match[2].trim());

      if (!KNOWN_QMD_OPTIONS.has(key)) {
        warnings.push(`unknown qmd option: ${key}`);
      }

      options[key] = value;
      continue;
    }

    if (trimmed !== '') {
      parsingOptions = false;
    }

    remainingLines.push(line);
  }

  const label = typeof options.label === 'string' ? options.label : null;
  const caption = typeof options.caption === 'string' ? options.caption : null;

  return {
    strippedCode: remainingLines.join('\n'),
    options,
    label,
    caption,
    warnings,
  };
}
