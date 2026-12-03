export type SnippetLanguage = 'r' | 'python';

export function loadSnippetOptions(filePath: string): Array<{ label: string; lang: SnippetLanguage }> {
  if (/\.rds$/i.test(filePath)) return [{ label: 'R (base::readRDS)', lang: 'r' }];
  if (/\.(json|ndjson)$/i.test(filePath)) return [{ label: 'Python (json)', lang: 'python' }];
  return [{ label: 'R (haven)', lang: 'r' }, { label: 'Python (pyreadstat)', lang: 'python' }];
}

export function buildLoadSnippet(filePath: string, datasetName: string | undefined, lang: SnippetLanguage): string | undefined {
  if (!loadSnippetOptions(filePath).some(option => option.lang === lang)) return;
  const name = datasetName?.toLowerCase().replace(/[^a-z0-9_]/g, '_');
  // A fixed alphabetic prefix avoids keywords, leading digits, and imported module names.
  const variable = name ? `ds_${name}` : 'df';
  const literal = JSON.stringify(filePath);
  if (/\.rds$/i.test(filePath)) return `${variable} <- base::readRDS(${literal})`;
  if (/\.ndjson$/i.test(filePath)) {
    return `import json\nwith open(${literal}, encoding="utf-8-sig") as f:\n    ${variable} = [json.loads(line) for line in f if line.strip()]`;
  }
  if (/\.json$/i.test(filePath)) {
    return `import json\nwith open(${literal}, encoding="utf-8-sig") as f:\n    ${variable} = json.load(f)`;
  }
  const isXpt = /\.(xpt|v8xpt)$/i.test(filePath);
  return lang === 'r'
    ? `${variable} <- haven::${isXpt ? 'read_xpt' : 'read_sas'}(${literal})`
    : `import pyreadstat\n${variable}, meta = pyreadstat.${isXpt ? 'read_xport' : 'read_sas7bdat'}(${literal})`;
}
