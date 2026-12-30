import {
  type ImportDelimiter,
  type ImportEncoding,
  ImportUnsupportedMediaTypeError,
  ImportValidationError,
} from '@/lib/imports/schemas';

function containsNullByte(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === 0x00) {
      return true;
    }
  }
  return false;
}

function stripLeadingBomChar(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

export function detectAndDecodeCsvBytes(data: Uint8Array): {
  encoding: ImportEncoding;
  text: string;
} {
  if (data.byteLength === 0) {
    throw new ImportValidationError('empty_file', 'O arquivo enviado está vazio.');
  }

  // UTF-8 BOM: EF BB BF
  if (data.byteLength >= 3 && data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) {
    const payload = data.subarray(3);
    if (containsNullByte(payload)) {
      throw new ImportUnsupportedMediaTypeError(
        'binary_file',
        'O arquivo contém bytes nulos incompatíveis com CSV de texto.',
      );
    }
    try {
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(payload);
      return { encoding: 'utf-8-bom', text: stripLeadingBomChar(decoded) };
    } catch {
      throw new ImportValidationError(
        'invalid_encoding',
        'O arquivo com BOM UTF-8 contém sequências de bytes inválidas.',
      );
    }
  }

  // UTF-16LE BOM: FF FE
  if (data.byteLength >= 2 && data[0] === 0xff && data[1] === 0xfe) {
    const payload = data.subarray(2);
    if (payload.byteLength % 2 !== 0) {
      throw new ImportValidationError(
        'invalid_encoding',
        'O arquivo UTF-16LE possui tamanho de bytes inválido.',
      );
    }
    try {
      const decoded = new TextDecoder('utf-16le', { fatal: true }).decode(payload);
      if (decoded.includes('\u0000')) {
        throw new ImportUnsupportedMediaTypeError(
          'binary_file',
          'Arquivo binário inválido.',
        );
      }
      return { encoding: 'utf-16le', text: stripLeadingBomChar(decoded) };
    } catch (error) {
      if (error instanceof ImportUnsupportedMediaTypeError) {
        throw error;
      }
      throw new ImportValidationError(
        'invalid_encoding',
        'O arquivo UTF-16LE contém sequências de bytes inválidas.',
      );
    }
  }

  // UTF-16BE BOM: FE FF
  if (data.byteLength >= 2 && data[0] === 0xfe && data[1] === 0xff) {
    const payload = data.subarray(2);
    if (payload.byteLength % 2 !== 0) {
      throw new ImportValidationError(
        'invalid_encoding',
        'O arquivo UTF-16BE possui tamanho de bytes inválido.',
      );
    }
    try {
      const decoded = new TextDecoder('utf-16be', { fatal: true }).decode(payload);
      if (decoded.includes('\u0000')) {
        throw new ImportUnsupportedMediaTypeError(
          'binary_file',
          'Arquivo binário inválido.',
        );
      }
      return { encoding: 'utf-16be', text: stripLeadingBomChar(decoded) };
    } catch (error) {
      if (error instanceof ImportUnsupportedMediaTypeError) {
        throw error;
      }
      throw new ImportValidationError(
        'invalid_encoding',
        'O arquivo UTF-16BE contém sequências de bytes inválidas.',
      );
    }
  }

  // Non-UTF-16 files must not contain raw null bytes.
  if (containsNullByte(data)) {
    throw new ImportUnsupportedMediaTypeError(
      'binary_file',
      'O arquivo contém bytes nulos incompatíveis com CSV de texto.',
    );
  }

  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(data);
    return { encoding: 'utf-8', text: stripLeadingBomChar(decoded) };
  } catch {
    const decoded = new TextDecoder('windows-1252').decode(data);
    return { encoding: 'windows-1252', text: stripLeadingBomChar(decoded) };
  }
}

const CANDIDATE_DELIMITERS: readonly ImportDelimiter[] = [',', ';', '\t'];

function countDelimiterPerRecord(text: string, delimiter: ImportDelimiter, maxRecords: number): number[] {
  const counts: number[] = [];
  let inQuotes = false;
  let count = 0;
  let hasContent = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          i += 1;
        } else {
          inQuotes = false;
        }
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      hasContent = true;
      continue;
    }

    if (ch === delimiter) {
      count += 1;
      hasContent = true;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') {
        i += 1;
      }
      if (hasContent) {
        counts.push(count);
        if (counts.length >= maxRecords) {
          return counts;
        }
      }
      count = 0;
      hasContent = false;
      continue;
    }

    if (ch !== ' ' && ch !== '\t') {
      hasContent = true;
    } else if (delimiter === '\t' || ch === ' ') {
      hasContent = true;
    }
  }

  if (hasContent) {
    counts.push(count);
  }

  return counts;
}

export function detectDelimiter(text: string): ImportDelimiter {
  let bestDelimiter: ImportDelimiter = ',';
  let bestConsistent = false;
  let bestMinCols = 1;
  let bestAvgCount = 0;
  let bestVariance = Number.POSITIVE_INFINITY;

  for (const delimiter of CANDIDATE_DELIMITERS) {
    const counts = countDelimiterPerRecord(text, delimiter, 10);
    if (counts.length === 0) {
      continue;
    }

    const minCount = Math.min(...counts);
    const maxCount = Math.max(...counts);
    if (maxCount === 0) {
      continue;
    }

    const sum = counts.reduce((acc, value) => acc + value, 0);
    const avg = sum / counts.length;
    const variance =
      counts.reduce((acc, value) => acc + (value - avg) * (value - avg), 0) / counts.length;
    const consistent = minCount === maxCount && minCount >= 1;
    const minCols = minCount + 1;

    const isBetter =
      (consistent && !bestConsistent) ||
      (consistent === bestConsistent &&
        (minCols > bestMinCols ||
          (minCols === bestMinCols &&
            (variance < bestVariance || (variance === bestVariance && avg > bestAvgCount)))));

    if (isBetter) {
      bestDelimiter = delimiter;
      bestConsistent = consistent;
      bestMinCols = minCols;
      bestAvgCount = avg;
      bestVariance = variance;
    }
  }

  return bestDelimiter;
}
